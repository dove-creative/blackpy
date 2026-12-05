"use strict";

(() => {
    function encodeRgba(bytes) {
        const chunks = [];
        for (let offset = 0; offset < bytes.length; offset += 32768)
            chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
        return btoa(chunks.join(""));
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
        const images = new Map();
        const headers = { "Content-Type": "application/json", "X-Playground-Token": token };
        const dispose = () => {
            for (const entry of images.values()) releaseUrl(entry.url);
            images.clear();
        };

        async function post(path, body) {
            const response = await request(path, { method: "POST", headers, body: JSON.stringify(body) });
            const value = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(value.error || "그림을 준비하지 못했어요. 다시 시작해 주세요.");
            return value;
        }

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
                await post("/api/color-assets/upload", {
                    preparationId: manifest.preparationId, key: asset.key, ...raster,
                    rgba: encodeRgba(raster.rgba),
                });
            }

            return { preparationId: manifest.preparationId, project: manifest.project, images, dispose };
        } catch (error) {
            dispose();
            throw error;
        }
    }

    const api = Object.freeze({ prepare, encodeRgba });
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.BlackPyColorAssets = api;
})();
