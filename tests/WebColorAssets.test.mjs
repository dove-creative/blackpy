import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { prepare, encodeRgba } = require("../src/BlackThunder.BlackPy/wwwroot/color-assets.js");
const rendererSource = await readFile(new URL("../src/BlackThunder.BlackPy/wwwroot/scene.js", import.meta.url), "utf8");

test("asset preparation uploads decoded RGBA before returning the frozen project and images", async () => {
    const requests = [];
    const rendered = [];
    const released = [];
    const project = { actors: [], background: { file: "배경.py" } };
    const assets = [
        { key: "background:plain", kind: "background", name: "plain" },
        { key: "image:미로.svg", kind: "image", image: "미로.svg" },
    ];
    const image = { name: "frozen" };
    const prepared = await prepare("token", {
        fetch: async (url, options) => {
            requests.push({ url, options });
            return {
                ok: true, blob: async () => ({ name: "미로.svg" }),
                json: async () => url.endsWith("prepare") ? { preparationId: "one", project, assets } : { ok: true },
            };
        },
        decodeImage: async blob => {
            assert.equal(blob.name, "미로.svg");
            return { image, url: "blob:frozen" };
        },
        releaseUrl: url => released.push(url),
        renderer: { rasterizeAsset: (asset, decoded) => {
            rendered.push({ asset, decoded });
            return { width: 2, height: 1, minX: -0.5, minY: -0.5, maxX: 0.5, maxY: 0.5,
                rgba: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0]) };
        } },
    });
    assert.deepEqual(requests.map(request => request.url.split("?")[0]), [
        "/api/color-assets/prepare", "/api/color-assets/upload", "/api/color-assets/image", "/api/color-assets/upload",
    ]);
    assert.equal(rendered[0].decoded, null);
    assert.equal(rendered[1].decoded, image);
    const query = new URL(requests[2].url, "http://localhost").searchParams;
    assert.equal(query.get("preparationId"), "one");
    assert.equal(query.get("name"), "미로.svg");
    const upload = JSON.parse(requests.at(-1).options.body);
    assert.equal(upload.preparationId, "one");
    assert.equal(upload.key, "image:미로.svg");
    assert.deepEqual([...Buffer.from(upload.rgba, "base64")], [255, 0, 0, 255, 0, 0, 0, 0]);
    assert.equal(prepared.project, project);
    assert.equal(prepared.images.get("미로.svg").image, image);
    assert.deepEqual(released, []);
    prepared.dispose();
    assert.deepEqual(released, ["blob:frozen"]);
    assert.equal(prepared.images.size, 0);
});

test("failed upload releases decoded images and never reports preparation as complete", async () => {
    const released = [];
    await assert.rejects(prepare("token", {
        fetch: async url => ({
            ok: !url.endsWith("upload"), blob: async () => ({}),
            json: async () => url.endsWith("prepare") ? {
                preparationId: "one", project: {}, assets: [{ key: "image:a.png", kind: "image", image: "a.png" }],
            } : { error: "준비가 바뀌었습니다." },
        }),
        decodeImage: async () => ({ image: {}, url: "blob:a" }),
        releaseUrl: url => released.push(url),
        renderer: { rasterizeAsset: () => ({ rgba: new Uint8ClampedArray([0, 0, 0, 0]) }) },
    }), /준비가 바뀌었습니다/);
    assert.deepEqual(released, ["blob:a"]);
});

test("RGBA encoding handles arrays larger than a function argument limit", () => {
    const bytes = Uint8Array.from({ length: 200000 }, (_, index) => index % 256);
    assert.deepEqual(new Uint8Array(Buffer.from(encodeRgba(bytes), "base64")), bytes);
});

function assetRenderer() {
    const calls = [];
    const layers = [];
    const context = () => new Proxy({
        createLinearGradient: () => ({ addColorStop() {} }),
        drawImage: (...values) => calls.push(["drawImage", ...values]),
        translate: (...values) => calls.push(["translate", ...values]),
        scale: (...values) => calls.push(["scale", ...values]),
        fillText: value => calls.push(["text", value]),
        getImageData: (x, y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    }, { get: (target, key) => key in target ? target[key] : () => {} });
    const sandbox = vm.createContext({ window: {}, Path2D: class {}, document: {
        createElement: () => {
            const layer = { getContext: context };
            layers.push(layer);
            return layer;
        },
    } });
    vm.runInContext(rendererSource, sandbox);
    return { rasterize: sandbox.window.BlackPySceneRenderer.rasterizeAsset, calls, layers };
}

test("sprite rasterization preserves padding and excludes labels and speech", () => {
    const view = assetRenderer();
    const result = view.rasterize({ kind: "sprite", name: "car" });
    assert.equal(result.width, 512);
    assert.equal(result.height, 512);
    assert.equal(result.minX, -0.54);
    assert.equal(result.maxY, 0.54);
    assert.equal(result.rgba.length, 512 * 512 * 4);
    assert.deepEqual(view.calls.slice(0, 2), [["translate", 256, 256], ["scale", 512 / 108, 512 / 108]]);
    assert.ok(view.calls.every(call => call[0] !== "text"));
});

test("background and image rasters use stable logical dimensions and bounded source resolution", () => {
    const view = assetRenderer();
    const background = view.rasterize({ kind: "background", name: "plain" });
    assert.deepEqual([background.width, background.height, background.minX, background.maxY], [800, 600, -0.5, 0.5]);
    const image = { naturalWidth: 4096, naturalHeight: 2048 };
    const raster = view.rasterize({ kind: "image" }, image);
    assert.deepEqual([raster.width, raster.height], [2048, 1024]);
    assert.deepEqual(view.calls.at(-1), ["drawImage", image, 0, 0, 2048, 1024]);
    assert.throws(() => view.rasterize({ kind: "image" }, { naturalWidth: 0, naturalHeight: 0 }), /준비하지 못했어요/);
});
