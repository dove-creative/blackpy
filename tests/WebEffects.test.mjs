import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const sandbox = vm.createContext({ window: {} });
vm.runInContext(await readFile(new URL("../src/BlackThunder.BlackPy/wwwroot/scene.js", import.meta.url), "utf8"), sandbox);
const transform = (...args) => Array.from(sandbox.window.BlackPySceneRenderer.transformColor(...args));

test("picture tint multiplies RGB before cyclic HSV hue rotation", () => {
    assert.deepEqual(transform(255, 255, 255, [1, 0, 0], 120), [0, 255, 0]);
    assert.deepEqual(transform(255, 0, 0, [1, 1, 1], 240), [0, 0, 255]);
    assert.deepEqual(transform(255, 0, 0, [1, 1, 1], 360), [255, 0, 0]);
    assert.deepEqual(transform(80, 120, 200, [1, 1, 1], 0), [80, 120, 200]);
    assert.deepEqual(transform(80, 80, 80, [1, 1, 1], 120), [80, 80, 80]);
    assert.deepEqual(transform(80, 120, 200, [0, 0, 0], 120), [0, 0, 0]);
});
