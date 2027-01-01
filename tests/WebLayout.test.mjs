import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { hitSprite, stagePosition } = require("../src/BlackThunder.BlackPy/wwwroot/layout.js");
const { previewScene } = require("../src/BlackThunder.BlackPy/wwwroot/palette.js");

test("a press finds the front character inside its turned picture box", () => {
    const { sprites } = previewScene({ actors: [
        { name: "뒤", width: 64, height: 64 },
        { name: "앞", width: 64, height: 10, heading: 90 },
        { name: "칸", width: 64, height: 64, active: false },
    ] });
    assert.equal(hitSprite(sprites, { x: 0, y: 30 }), 1);
    assert.equal(hitSprite(sprites, { x: 30, y: 0 }), 0);
    assert.equal(hitSprite(sprites, { x: 40, y: 0 }), -1);
});

test("picture boxes keep their ratio with scale and thin pictures stay drawable", () => {
    const [bee, line] = previewScene({ actors: [
        { name: "벌", width: 64, height: 32, scale: 2 }, { name: "줄", width: 64, height: 1, scale: 0.5 },
    ] }).sprites;
    assert.deepEqual([bee.width, bee.height, line.width, line.height], [128, 64, 32, 1]);
    assert.deepEqual(stagePosition({ x: 400.4, y: -999 }), { x: 400, y: -300 });
});
