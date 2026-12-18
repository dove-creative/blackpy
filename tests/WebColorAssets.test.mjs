import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { prepare, digestRgba } = require("../src/BlackThunder.BlackPy/wwwroot/color-assets.js");
const rendererSource = await readFile(new URL("../src/BlackThunder.BlackPy/wwwroot/scene.js", import.meta.url), "utf8");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

test("asset preparation reuses unchanged rasters and uploads raw RGBA for the rest", async () => {
    const requests = [];
    const rendered = [];
    const released = [];
    const project = { actors: [], background: { file: "배경.py" } };
    const assets = [
        { key: "background:plain", kind: "background", name: "plain" },
        { key: "image:미로.svg", kind: "image", image: "미로.svg" },
    ];
    const image = { name: "frozen" };
    const pixels = { "background:plain": [1, 2, 3, 255, 4, 5, 6, 255], "image:미로.svg": [255, 0, 0, 255, 0, 0, 0, 0] };
    const prepared = await prepare("token", {
        fetch: async (url, options) => {
            requests.push({ url, options });
            const path = url.split("?")[0];
            const body = path.endsWith("reuse") ? JSON.parse(options.body) : null;
            return {
                ok: true, blob: async () => ({ name: "미로.svg" }),
                json: async () => path.endsWith("prepare") ? { preparationId: "one", project, assets }
                    : body ? { reused: body.key === "background:plain" } : { ok: true },
            };
        },
        decodeImage: async blob => {
            assert.equal(blob.name, "미로.svg");
            return { image, url: "blob:frozen" };
        },
        releaseUrl: url => released.push(url),
        renderer: { rasterizeAsset: (asset, decoded) => {
            rendered.push({ asset, decoded });
            return { width: 2, height: 1, minX: -0.5, minY: -0.5, maxX: 0.54, maxY: 0.5,
                rgba: new Uint8ClampedArray(pixels[asset.key]) };
        } },
    });
    assert.deepEqual(requests.map(request => request.url.split("?")[0]), [
        "/api/color-assets/prepare", "/api/color-assets/reuse", "/api/color-assets/image",
        "/api/color-assets/reuse", "/api/color-assets/upload",
    ]);
    assert.equal(rendered[0].decoded, null);
    assert.equal(rendered[1].decoded, image);
    const imageQuery = new URL(requests[2].url, "http://localhost").searchParams;
    assert.equal(imageQuery.get("preparationId"), "one");
    assert.equal(imageQuery.get("name"), "미로.svg");
    assert.deepEqual(JSON.parse(requests[1].options.body), {
        preparationId: "one", key: "background:plain", width: 2, height: 1,
        minX: -0.5, minY: -0.5, maxX: 0.54, maxY: 0.5, digest: sha256(Uint8Array.from(pixels["background:plain"])),
    });
    const upload = requests.at(-1);
    const query = new URL(upload.url, "http://localhost").searchParams;
    assert.deepEqual(Object.fromEntries(query), {
        preparationId: "one", key: "image:미로.svg", width: "2", height: "1",
        minX: "-0.5", minY: "-0.5", maxX: "0.54", maxY: "0.5",
    });
    assert.equal(upload.options.headers["Content-Type"], "application/octet-stream");
    assert.equal(upload.options.headers["X-Playground-Token"], "token");
    assert.deepEqual([...upload.options.body], pixels["image:미로.svg"]);
    assert.equal(prepared.project, project);
    assert.equal(prepared.images.get("미로.svg").image, image);
    assert.deepEqual(released, []);
    prepared.dispose();
    assert.deepEqual(released, ["blob:frozen"]);
    assert.equal(prepared.images.size, 0);
});

test("pictures are uploaded without asking for reuse when no digest is available", async () => {
    const paths = [];
    await prepare("token", {
        fetch: async url => {
            paths.push(url.split("?")[0]);
            const assets = [{ key: "background:plain", kind: "background", name: "plain" }];
            return {
                ok: true, json: async () => url.endsWith("prepare") ? { preparationId: "one", project: {}, assets } : {},
            };
        },
        digest: async () => null,
        renderer: { rasterizeAsset: () => ({ width: 1, height: 1, rgba: new Uint8ClampedArray(4) }) },
    });
    assert.deepEqual(paths, ["/api/color-assets/prepare", "/api/color-assets/upload"]);
});

test("failed upload releases decoded images and never reports preparation as complete", async () => {
    const released = [];
    await assert.rejects(prepare("token", {
        fetch: async url => ({
            ok: !url.includes("/upload?"), blob: async () => ({}),
            json: async () => url.endsWith("prepare") ? {
                preparationId: "one", project: {}, assets: [{ key: "image:a.png", kind: "image", image: "a.png" }],
            } : url.endsWith("reuse") ? { reused: false } : { error: "준비가 바뀌었습니다." },
        }),
        decodeImage: async () => ({ image: {}, url: "blob:a" }),
        releaseUrl: url => released.push(url),
        renderer: { rasterizeAsset: () => ({ rgba: new Uint8ClampedArray([0, 0, 0, 0]) }) },
    }), /준비가 바뀌었습니다/);
    assert.deepEqual(released, ["blob:a"]);
});

test("RGBA digest is the lowercase SHA-256 of the pixel bytes", async () => {
    const bytes = Uint8ClampedArray.from({ length: 200000 }, (_, index) => index % 256);
    assert.equal(await digestRgba(bytes), sha256(bytes));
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
