"use strict";

// Original canvas drawings for BlackPy's movement and game activities.
(() => {
    const width = 800;
    const height = 600;
    const outline = "#294b4b";
    const backgroundCache = new Map();
    const characters = window.BlackPyCharacters;

    function path(context, commands, fill, stroke = null, lineWidth = 3) {
        const shape = new Path2D(commands);
        context.fillStyle = fill;
        context.fill(shape);

        if (stroke) {
            context.strokeStyle = stroke;
            context.lineWidth = lineWidth;
            context.stroke(shape);
        }
    }

    function ellipse(context, x, y, radiusX, radiusY, fill, stroke = null, lineWidth = 3) {
        context.beginPath();
        context.ellipse(x, y, radiusX, radiusY, 0, 0, Math.PI * 2);
        context.fillStyle = fill;
        context.fill();

        if (stroke) {
            context.lineWidth = lineWidth;
            context.strokeStyle = stroke;
            context.stroke();
        }
    }

    function rounded(context, x, y, boxWidth, boxHeight, radius, fill, stroke = null) {
        context.beginPath();
        context.roundRect(x, y, boxWidth, boxHeight, radius);
        context.fillStyle = fill;
        context.fill();

        if (stroke) {
            context.lineWidth = 3;
            context.strokeStyle = stroke;
            context.stroke();
        }
    }

    function line(context, points, color, lineWidth = 3) {
        context.beginPath();
        context.moveTo(points[0][0], points[0][1]);

        for (const point of points.slice(1)) {
            context.lineTo(point[0], point[1]);
        }

        context.strokeStyle = color;
        context.lineWidth = lineWidth;
        context.stroke();
    }

    function cloud(context, x, y, scale = 1) {
        context.save();
        context.translate(x, y);
        context.scale(scale, scale);
        ellipse(context, -24, 7, 28, 17, "#ffffffd9");
        ellipse(context, 0, -4, 28, 25, "#ffffffd9");
        ellipse(context, 28, 7, 31, 17, "#ffffffd9");
        context.restore();
    }

    function tree(context, x, y, scale, leaves) {
        context.save();
        context.translate(x, y);
        context.scale(scale, scale);
        rounded(context, -9, -7, 18, 74, 7, "#b38462");
        ellipse(context, -26, -20, 35, 38, leaves);
        ellipse(context, 24, -20, 36, 38, leaves);
        ellipse(context, 0, -51, 39, 43, leaves);
        line(context, [[0, 10], [0, 48]], "#93694e", 3);
        context.restore();
    }

    function sky(context, top, bottom) {
        const gradient = context.createLinearGradient(0, 0, 0, height);
        gradient.addColorStop(0, top);
        gradient.addColorStop(1, bottom);
        context.fillStyle = gradient;
        context.fillRect(0, 0, width, height);
    }

    function drawCity(context) {
        sky(context, "#d7edf2", "#f5f8ed");
        ellipse(context, 678, 77, 39, 39, "#f5d879");
        cloud(context, 135, 78, 1.05);
        cloud(context, 422, 105, 0.75);
        const buildings = [
            [25, 151, 109, "#9bb9c6"], [146, 119, 95, "#e4b19d"],
            [254, 179, 118, "#b5c6ac"], [418, 137, 104, "#c0bad5"],
            [539, 185, 87, "#e7cd95"], [672, 150, 105, "#9eb9bd"],
        ];

        for (const [x, y, buildingWidth, color] of buildings) {
            rounded(context, x, y, buildingWidth, 295 - y, 8, color);

            for (let windowY = y + 20; windowY < 267; windowY += 35) {
                for (let windowX = x + 17; windowX < x + buildingWidth - 15; windowX += 30) {
                    rounded(context, windowX, windowY, 15, 19, 3, "#f9f5db");
                }
            }
        }

        context.fillStyle = "#b4c997";
        context.fillRect(0, 280, width, 37);
        context.fillStyle = "#e7dfcb";
        context.fillRect(0, 310, width, 24);
        context.fillStyle = "#879aa3";
        context.fillRect(0, 334, width, 186);
        context.fillStyle = "#f8e7ac";

        for (let x = 10; x < width; x += 105) {
            context.fillRect(x, 423, 57, 8);
        }

        context.fillStyle = "#d7ddc4";
        context.fillRect(0, 520, width, 80);
        tree(context, 395, 261, 0.5, "#71a88b");
        tree(context, 642, 267, 0.45, "#71a88b");
    }

    function drawDance(context) {
        sky(context, "#d8d9ef", "#f4dce8");
        path(context, "M100 0L270 480H30Z", "#fff7c640");
        path(context, "M700 0L770 480H530Z", "#c8f4f140");
        line(context, [[0, 44], [180, 70], [400, 83], [620, 70], [800, 44]], "#8a86ab", 3);
        const lightColors = ["#f3bf81", "#a9cec1", "#d9a6bc", "#f1d38d", "#a6c1df"];

        for (let index = 0; index < 9; index++) {
            ellipse(context, 40 + index * 90, 56 + Math.sin(index / 8 * Math.PI) * 28,
                10, 14, lightColors[index % lightColors.length],);
        }

        rounded(context, 49, 146, 702, 355, 40, "#ffffff32", "#ffffff65");
        ellipse(context, 400, 514, 345, 63, "#a89dbb");
        ellipse(context, 400, 490, 345, 65, "#e4bbcf", "#fff3ea");
        line(context, [[100, 491], [700, 491]], "#c29dbb", 2);
        line(context, [[400, 429], [400, 549]], "#c29dbb", 2);
        path(context, "M71 190V240Q50 235 50 249Q54 261 73 253V209L99 201V231Q78 227 79 241"
            + "Q82 252 101 244V179Z", "#8f8db650",);
        path(context, "M705 193V243Q684 238 684 252Q688 264 707 256V212L733 204V234"
            + "Q712 230 713 244Q716 255 735 247V182Z", "#8f8db650",);
    }

    function drawTrack(context) {
        sky(context, "#d9eef1", "#f0f6e8");
        cloud(context, 135, 65, 0.85);
        cloud(context, 542, 80, 1);
        context.fillStyle = "#b9d4a9";
        context.fillRect(0, 135, width, 465);
        rounded(context, 19, 163, 762, 371, 55, "#d8a08d");
        rounded(context, 31, 174, 738, 348, 46, "#c98e7e");

        for (const y of [196, 270, 344, 418, 492]) {
            line(context, [[42, y], [758, y]], "#f6e8d7", 3);
        }

        for (let row = 0; row < 10; row++) {
            for (let column = 0; column < 2; column++) {
                context.fillStyle = (row + column) % 2 === 0 ? "#fbf4e7" : "#576c67";
                context.fillRect(660 + column * 16, 181 + row * 33, 16, 33);
            }
        }

        line(context, [[99, 179], [99, 513]], "#f6e8d7", 4);
        context.font = '600 28px "Malgun Gothic", sans-serif';
        context.textAlign = "center";
        context.fillStyle = outline;
        context.fillText("도착", 676, 151);
        tree(context, 747, 93, 0.53, "#7cac8a");
    }

    function drawCourt(context) {
        sky(context, "#e9eadf", "#fff4dc");
        context.fillStyle = "#d4ddd3";
        context.fillRect(0, 0, width, 270);

        for (const x of [60, 303, 546]) {
            rounded(context, x, 41, 192, 130, 9, "#b1ced2", "#f7f9e9");
            line(context, [[x + 96, 43], [x + 96, 170]], "#f7f9e9", 6);
        }

        context.fillStyle = "#e2bd89";
        context.fillRect(0, 270, width, 330);

        for (let y = 300; y < 600; y += 48) {
            line(context, [[0, y], [800, y]], "#d4ab78", 2);
        }

        line(context, [[42, 326], [758, 326], [758, 555], [42, 555], [42, 326]], "#fff5de", 4);
        ellipse(context, 400, 440, 85, 65, "#e2bd89", "#fff5de", 4);
        line(context, [[400, 326], [400, 555]], "#fff5de", 4);
        rounded(context, 628, 148, 115, 80, 5, "#f5f4e7", "#7d9b9c");
        rounded(context, 663, 178, 45, 35, 2, "#f5f4e7", "#d78e70");
        path(context, "M649 230L661 268H712L724 230", "#ffffff75", "#e3e4d8", 3);
        ellipse(context, 686, 229, 38, 8, "#ffffff30", "#cb785b", 5);
    }

    function drawForest(context) {
        sky(context, "#334862", "#849997");
        ellipse(context, 627, 83, 39, 39, "#f5e6b2");
        ellipse(context, 641, 72, 35, 35, "#3e5268");

        for (let index = 0; index < 32; index++) {
            const x = (index * 139 + 39) % width;
            const y = (index * 61 + 23) % 240;
            ellipse(context, x, y, index % 3 === 0 ? 2.7 : 1.5, 1.8, "#fff3c5");
        }

        path(context, "M0 400Q190 282 400 389Q610 304 800 382V600H0Z", "#4b786d");
        path(context, "M0 490Q200 410 440 472Q650 429 800 470V600H0Z", "#779885");
        path(context, "M286 600Q447 506 442 439Q428 413 385 404"
            + "Q463 416 476 443Q512 517 476 600Z", "#b7b9a0",);
        tree(context, 45, 305, 1.5, "#345d5b");
        tree(context, 142, 272, 0.8, "#426e64");
        tree(context, 756, 328, 1.5, "#345d5b");
        tree(context, 660, 287, 0.8, "#426e64");

        for (const [x, y] of [[70, 491], [199, 531], [594, 507], [716, 552]]) {
            ellipse(context, x, y, 5, 5, "#f1dc8b");
            ellipse(context, x, y, 12, 12, "#f1dc8b16");
        }
    }

    function background(name) {
        const supported = ["plain", "city", "dance", "track", "court", "forest"];
        const key = supported.includes(name) ? name : "plain";
        if (backgroundCache.has(key)) return backgroundCache.get(key);

        const layer = document.createElement("canvas");
        layer.width = width;
        layer.height = height;
        const context = layer.getContext("2d");
        context.lineCap = "round";
        context.lineJoin = "round";
        const painters = { city: drawCity, dance: drawDance, track: drawTrack, court: drawCourt, forest: drawForest };

        if (painters[key]) {
            painters[key](context);
        } else {
            sky(context, "#f0f7f0", "#fbf8ed");
            ellipse(context, 400, 499, 330, 48, "#dbe8db");
        }

        backgroundCache.set(key, layer);
        return layer;
    }

    const effectCache = new Map();

    function effectImage(sprite, image) {
        const key = JSON.stringify([sprite.image, sprite.kind, sprite.tint, sprite.hue]);
        const cached = effectCache.get(key);
        if (cached && cached.source === image) return cached;
        const raster = rasterizeAsset(image ? { kind: "image" } : { kind: "sprite", name: sprite.kind }, image);
        const layer = document.createElement("canvas");
        layer.width = raster.width;
        layer.height = raster.height;
        const pixels = layer.getContext("2d");
        const data = pixels.createImageData(layer.width, layer.height);
        data.data.set(raster.rgba);
        const tint = sprite.tint || "#FFFFFF";
        const factors = [1, 3, 5].map(index => parseInt(tint.slice(index, index + 2), 16) / 255);
        for (let i = 0; i < data.data.length; i += 4) {
            const rgb = transformColor(data.data[i], data.data[i + 1], data.data[i + 2], factors, sprite.hue || 0);
            data.data[i] = rgb[0];
            data.data[i + 1] = rgb[1];
            data.data[i + 2] = rgb[2];
        }
        pixels.putImageData(data, 0, 0);
        const result = { layer, raster, source: image };
        if (effectCache.size >= 32) effectCache.clear();
        effectCache.set(key, result);
        return result;
    }

    function transformColor(red, green, blue, tint, angle) {
        const r = red * tint[0], g = green * tint[1], b = blue * tint[2];
        const maximum = Math.max(r, g, b), minimum = Math.min(r, g, b);
        const delta = maximum - minimum;
        if (delta === 0) return [r, g, b].map(Math.round);
        let hue = maximum === r ? (g - b) / delta : maximum === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
        hue = ((hue + angle / 60) % 6 + 6) % 6;
        const x = delta * (1 - Math.abs(hue % 2 - 1));
        const channels = hue < 1 ? [delta, x, 0] : hue < 2 ? [x, delta, 0] : hue < 3 ? [0, delta, x]
            : hue < 4 ? [0, x, delta] : hue < 5 ? [x, 0, delta] : [delta, 0, x];
        return channels.map(value => Math.round(value + minimum));
    }

    function drawSprite(context, sprite, image = null, showLabels = true) {
        if (sprite.active === false || !sprite.visible) return;
        const kind = characters.has(sprite.kind) ? sprite.kind : "cat";
        const x = width / 2 + sprite.x;
        const y = height / 2 - sprite.y;

        context.save();
        context.translate(x, y);
        context.rotate(-(sprite.heading + (sprite.drawingHeadingOffset ?? 0)) * Math.PI / 180);
        context.scale(sprite.width / 100 * (sprite.flipHorizontal ? -1 : 1),
            sprite.height / 100 * (sprite.flipVertical ? -1 : 1),);
        context.globalAlpha = sprite.opacity ?? 1;
        if ((sprite.tint && sprite.tint.toUpperCase() !== "#FFFFFF") || sprite.hue) {
            const { layer, raster } = effectImage(sprite, image);
            context.drawImage(layer, raster.minX * 100, raster.minY * 100,
                (raster.maxX - raster.minX) * 100, (raster.maxY - raster.minY) * 100);
        } else if (image) {
            // A project image fills the same box as the built-in drawing of its kind.
            context.drawImage(image, -50, -50, 100, 100);
        } else {
            // The stage canvas holds at most two pixels for one stage unit.
            const detail = characters.detail(kind, sprite.width, sprite.height) * 2;
            characters.draw(context, kind, sprite.color, 100, 100, detail);
        }
        context.restore();

        if (showLabels && sprite.label) {
            context.save();
            context.font = '600 20px "Malgun Gothic", sans-serif';
            context.textAlign = "center";
            context.textBaseline = "middle";
            const textWidth = context.measureText(sprite.label).width;
            const labelY = y + sprite.height / 2 + 25;
            rounded(context, x - textWidth / 2 - 12, labelY - 21, textWidth + 24, 42, 12, "#fffdf3ed");
            context.fillStyle = outline;
            context.fillText(sprite.label, x, labelY);
            context.restore();
        }
    }

    function drawSpeech(context, sprite) {
        if (sprite.active === false || !sprite.visible || !sprite.speech) return;
        context.save();
        context.font = '20px "Malgun Gothic", sans-serif';
        context.textAlign = "left";
        context.textBaseline = "middle";
        const lines = [];
        let line = "";

        for (const character of sprite.speech) {
            if (character === "\n" || (line && context.measureText(line + character).width > 240)) {
                lines.push(line);
                line = character === "\n" ? "" : character;
            } else {
                line += character;
            }
        }

        lines.push(line);
        const boxWidth = Math.max(45, ...lines.map(text => context.measureText(text).width + 28));
        const boxHeight = lines.length * 26 + 18;
        const x = Math.max(8, Math.min(width - boxWidth - 8, width / 2 + sprite.x - boxWidth / 2));
        const y = Math.max(8, Math.min(height - boxHeight - 8,
            height / 2 - sprite.y - sprite.height / 2 - boxHeight - 14,),);
        rounded(context, x, y, boxWidth, boxHeight, 12, "#fffef7", "#bacbb9");
        context.fillStyle = outline;
        lines.forEach((text, index) => context.fillText(text, x + 14, y + 22 + index * 26));
        context.restore();
    }

    function draw(context, scene, images = {}, options = {}) {
        const backgroundImage = "backgroundImage" in scene
            ? images.byName?.get(scene.backgroundImage) || null
            : images.background && scene.background === images.backgroundKind ? images.background : null;
        context.drawImage(backgroundImage || background(scene.background), 0, 0, width, height);

        for (const stamp of scene.stamps || []) {
            drawSprite(context, stamp, images.byName?.get(stamp.image) || null, false);
        }

        for (const sprite of scene.sprites) {
            const image = "image" in sprite
                ? images.byName?.get(sprite.image) || null : images.actors?.get(sprite.id) || null;
            drawSprite(context, sprite, image, options.showLabels !== false);
        }

        for (const sprite of scene.sprites) {
            drawSpeech(context, sprite);
        }

        for (const display of scene.displays || []) {
            window.BlackPyDisplay.draw(context, display);
        }
    }

    function rasterizeAsset(asset, image = null) {
        const layer = document.createElement("canvas");
        const padding = 0.54;
        let bounds = { minX: -0.5, minY: -0.5, maxX: 0.5, maxY: 0.5 };

        if (asset.kind === "background") {
            layer.width = width;
            layer.height = height;
        } else if (asset.kind === "sprite") {
            layer.width = layer.height = 512;
            bounds = { minX: -padding, minY: -padding, maxX: padding, maxY: padding };
        } else if (asset.kind === "image" && image?.naturalWidth > 0 && image?.naturalHeight > 0) {
            const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
            layer.width = Math.max(1, Math.round(image.naturalWidth * scale));
            layer.height = Math.max(1, Math.round(image.naturalHeight * scale));
        } else {
            throw new Error("색을 확인할 그림을 준비하지 못했어요.");
        }

        const pixels = layer.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
        if (!pixels) throw new Error("이 브라우저에서 그림의 색을 읽을 수 없어요.");

        if (asset.kind === "background") {
            pixels.drawImage(background(asset.name), 0, 0, width, height);
        } else if (asset.kind === "sprite") {
            if (!characters.has(asset.name)) throw new Error("준비된 캐릭터 그림을 사용해 주세요.");
            // Keep the nominal sprite box and the strokes outside it in the same coordinate system.
            pixels.translate(layer.width / 2, layer.height / 2);
            pixels.scale(layer.width / (padding * 200), layer.height / (padding * 200));
            characters.paint(pixels, asset.name, null, 100, 100);
        } else {
            pixels.drawImage(image, 0, 0, layer.width, layer.height);
        }

        return {
            width: layer.width, height: layer.height, ...bounds,
            rgba: pixels.getImageData(0, 0, layer.width, layer.height).data,
        };
    }

    // Draws one character alone in the middle of a small square canvas.
    function drawThumbnail(canvas, sprite, image = null) {
        const context = canvas.getContext("2d");
        const scale = canvas.width / Math.max(sprite.width, sprite.height) * 0.9;
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.setTransform(scale, 0, 0, scale,
            canvas.width / 2 - width / 2 * scale, canvas.height / 2 - height / 2 * scale);
        drawSprite(context, { ...sprite, x: 0, y: 0, active: true, visible: true }, image, false);
    }

    // Frames the chosen object, also where a hidden one is standing.
    function drawSelection(context, sprite) {
        const gap = 7;
        context.save();
        context.translate(width / 2 + sprite.x, height / 2 - sprite.y);
        context.rotate(-sprite.heading * Math.PI / 180);
        context.beginPath();
        context.roundRect(-sprite.width / 2 - gap, -sprite.height / 2 - gap,
            sprite.width + gap * 2, sprite.height + gap * 2, 9);
        // A light line under the colored one keeps the frame clear on any background.
        context.strokeStyle = "#ffffff";
        context.lineWidth = 7;
        context.stroke();
        context.strokeStyle = "#2267cb";
        context.lineWidth = 3;
        context.stroke();
        context.restore();
    }

    window.BlackPySceneRenderer = Object.freeze({ draw, drawThumbnail, drawSelection, rasterizeAsset, transformColor });
})();
