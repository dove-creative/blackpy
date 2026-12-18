"use strict";

(() => {
    async function digestRgba(bytes) {
        // Without Web Crypto the pixels are still uploaded every time; only the reuse is skipped.
        const subtle = globalThis.crypto?.subtle;
        if (!subtle) return null;
        try {
            const hash = new Uint8Array(await subtle.digest("SHA-256", bytes));
            return Array.from(hash, value => value.toString(16).padStart(2, "0")).join("");
        } catch {
            return null;
        }
    }

    async function decodeImage(blob) {
        const url = URL.createObjectURL(blob);
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
            return { image, url };
        } catch (error) {
            URL.revokeObjectURL(url);
            throw error;
        }
    }

    async function prepare(token, options = {}) {
        const request = options.fetch || fetch;
        const renderer = options.renderer || window.BlackPySceneRenderer;
        const loadImage = options.decodeImage || decodeImage;
        const releaseUrl = options.releaseUrl || (url => URL.revokeObjectURL(url));
        const digest = options.digest || digestRgba;
        const images = new Map();
        const dispose = () => {
            for (const entry of images.values()) releaseUrl(entry.url);
            images.clear();
        };

        async function send(path, contentType, body) {
            const response = await request(path, {
                method: "POST", headers: { "Content-Type": contentType, "X-Playground-Token": token }, body,
            });
            const value = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(value.error || "그림을 준비하지 못했어요. 다시 시작해 주세요.");
            return value;
        }

        const post = (path, body) => send(path, "application/json", JSON.stringify(body));

        try {
            const manifest = await post("/api/color-assets/prepare", {});
            if (!manifest.preparationId || !manifest.project || !Array.isArray(manifest.assets))
                throw new Error("그림 준비 정보를 읽지 못했어요. 다시 시작해 주세요.");

            for (const asset of manifest.assets) {
                let image = null;
                if (asset.kind === "image") {
                    let entry = images.get(asset.image);
                    if (!entry) {
                        const query = new URLSearchParams({ preparationId: manifest.preparationId, name: asset.image });
                        const response = await request(`/api/color-assets/image?${query}`,
                            { headers: { "X-Playground-Token": token } },);
                        if (!response.ok) {
                            const value = await response.json().catch(() => ({}));
                            throw new Error(value.error || `이미지를 불러오지 못했어요: ${asset.image}`);
                        }
                        try {
                            entry = await loadImage(await response.blob());
                        } catch {
                            throw new Error(`이미지를 읽지 못했어요. 그림 파일을 확인해 주세요: ${asset.image}`);
                        }
                        images.set(asset.image, entry);
                    }
                    image = entry.image;
                }

                const raster = renderer.rasterizeAsset(asset, image);
                const shape = {
                    preparationId: manifest.preparationId, key: asset.key, width: raster.width, height: raster.height,
                    minX: raster.minX, minY: raster.minY, maxX: raster.maxX, maxY: raster.maxY,
                };
                // The executor keeps the pixels of the previous run, so unchanged pictures need no upload.
                const hash = await digest(raster.rgba);
                if (hash && (await post("/api/color-assets/reuse", { ...shape, digest: hash })).reused === true)
                    continue;
                const query = new URLSearchParams(Object.entries(shape).map(([name, value]) => [name, String(value)]));
                await send(`/api/color-assets/upload?${query}`, "application/octet-stream", raster.rgba);
            }

            return { preparationId: manifest.preparationId, project: manifest.project, images, dispose };
        } catch (error) {
            dispose();
            throw error;
        }
    }

    const api = Object.freeze({ prepare, digestRgba });
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.BlackPyColorAssets = api;
})();
