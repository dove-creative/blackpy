import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import { DOMMatrix, Path2D, rendererSource } from "./SceneSandbox.mjs";

const require = createRequire(import.meta.url);
const { previewScene } = require("../src/BlackThunder.BlackPy/wwwroot/palette.js");
const kinds = ["car", "cat", "rabbit", "ball", "bat", "ghost", "star", "basket", "paddle", "rocket", "flag", "planet"];

function load() {
    const layers = [];
    const fakeContext = calls => new Proxy({ globalAlpha: 1 }, {
        get: (state, name) => name in state ? state[name] : (...values) => { calls.push([name, ...values]); },
        set: (state, name, value) => {
            state[name] = value;
            calls.push([`${name}=`, value]);
            return true;
        },
    });
    const context = vm.createContext({
        window: {}, Path2D, DOMMatrix,
        document: { createElement: () => {
            const calls = [];
            const layer = { calls, getContext: () => fakeContext(calls) };
            layers.push(layer);
            return layer;
        }, },
    });
    vm.runInContext(rendererSource, context);
    const calls = [];
    return { characters: context.window.BlackPyCharacters, context: fakeContext(calls), calls, layers };
}

test("every built-in character fills the same nominal box as its actor", () => {
    const view = load();

    for (const kind of kinds) {
        const [sprite] = previewScene({ actors: [{ name: kind, kind }] }).sprites;
        assert.ok(view.characters.has(kind));
        assert.equal(view.characters.detail(kind, sprite.width, sprite.height), 1, kind);
        view.characters.paint(view.context, kind, null, sprite.width, sprite.height);
        // Each side keeps its own scale, so a wrong width or height cannot hide behind the other one.
        assert.deepEqual(view.calls.find(call => call[0] === "scale"), ["scale", 1, 1], kind);
        assert.equal(view.calls.filter(call => call[0] === "save").length,
            view.calls.filter(call => call[0] === "restore").length, kind);
        assert.ok(view.calls.every(call => call.slice(1).every(value => !Number.isNaN(value))), kind);
        assert.ok(view.calls.every(call => typeof call[1] !== "string" || !/NaN|undefined/.test(call[1])), kind);
        view.calls.length = 0;
    }

    for (const kind of ["", "dog", "toString", undefined]) assert.equal(view.characters.has(kind), false);
});

test("a prepared character picture is reused until its look or resolution changes", () => {
    const view = load();
    const drawn = () => view.calls.filter(call => call[0] === "drawImage").at(-1)[1];
    view.characters.draw(view.context, "cat", "#ffbb55", 100, 100, 1.5);
    const first = drawn();
    view.characters.draw(view.context, "cat", "#ffbb55", 100, 100, 2);
    assert.equal(drawn(), first);
    view.characters.draw(view.context, "cat", "#ffbb55", 100, 100, 2.1);
    assert.notEqual(drawn(), first);
    view.characters.draw(view.context, "cat", "#335577", 100, 100, 2);
    assert.notEqual(drawn(), first);
    view.characters.draw(view.context, "paddle", null, 100, 100, 1000);
    assert.ok(drawn().width <= 2048 && drawn().height <= 2048);
    view.characters.draw(view.context, "cat", "#ffbb55", 100, 100, 0);
    assert.ok(drawn().width > 0 && drawn().height > 0);
    assert.equal(view.layers.length, 5);
});
