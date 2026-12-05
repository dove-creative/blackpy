import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { categories, availableCards, previewScene } =
    require("../src/BlackThunder.BlackPy/wwwroot/palette.js");
const source = await readFile(new URL("../src/BlackThunder.BlackPy/wwwroot/scene.js", import.meta.url), "utf8");

test("new event and appearance commands are discoverable in their agreed groups", () => {
    const events = availableCards("events");
    assert.equal(events[0].rows[0].code, "def 시작했을_때():\n    pass");
    assert.equal(events[1].rows.at(-1).code, "누른_키들_가져오기()");
    assert.equal(events[1].rows.at(-1).kind, "value");
    assert.deepEqual(events.at(-1).rows.map(row => row.code), [
        "게임_중", "멈추기()", "모두_멈추기()", "def 멈췄을_때():\n    pass",
    ]);
    assert.equal(events.at(-1).rows[0].kind, "value");
    const locations = availableCards("sensing", "토핑").find(card => card.title === "위치 구하기");
    assert.deepEqual(locations.rows.map(row => [row.code, row.kind]), [
        ['위치_구하기("토핑")', "value"], ['위치_구하기("마우스")', "value"],
    ]);
    assert.ok(!availableCards("sensing").some(card => card.rows.some(row => row.code.includes("누른_키들"))));
    assert.equal(categories.find(category => category.id === "looks").label, "형태");
    const looks = availableCards("looks").flatMap(card => card.rows.map(row => row.code));
    for (const command of ["다음_모양으로()", "모양_바꾸기(0)", "도장_찍기()", "모든_도장_지우기()"])
        assert.ok(looks.includes(command));
});

test("preview uses each first costume and does not inherit an omitted costume image", () => {
    const scene = previewScene({
        background: { kind: "plain", image: "old-stage.svg", costumes: [{ kind: "city", image: "new-stage.svg" }] },
        actors: [
            { name: "토핑", kind: "cat", image: "old.svg", scale: 2, costumes: [{ kind: "ball" }] },
            { name: "그림", kind: "star", costumes: [{ image: "star.svg" }] },
            { name: "기존", kind: "car", image: "car.svg" },
        ],
    });
    assert.equal(scene.background, "city");
    assert.equal(scene.backgroundImage, "new-stage.svg");
    assert.equal(scene.sprites[0].kind, "ball");
    assert.equal(scene.sprites[0].width, 128);
    assert.equal(scene.sprites[0].image, null);
    assert.equal(scene.sprites[1].kind, "star");
    assert.equal(scene.sprites[1].image, "star.svg");
    assert.equal(scene.sprites[2].image, "car.svg");
    assert.deepEqual(scene.stamps, []);
});

function renderer() {
    const drawn = [];
    const text = [];
    const transformations = [];
    const fakeContext = () => new Proxy({
        measureText: value => ({ width: value.length * 10 }),
        fillText: value => text.push(value),
        createLinearGradient: () => ({ addColorStop() {} }),
        drawImage: (image, ...box) => drawn.push({ image, box }),
        translate: (...values) => transformations.push(["translate", ...values]),
        rotate: value => transformations.push(["rotate", value]),
        scale: (...values) => transformations.push(["scale", ...values]),
    }, { get: (target, key) => key in target ? target[key] : () => {} });
    const sandbox = vm.createContext({
        window: {}, Path2D: class {}, document: { createElement: () => ({ getContext: fakeContext }) },
    });
    vm.runInContext(source, sandbox);
    return { draw: sandbox.window.BlackPySceneRenderer.draw, context: fakeContext(), drawn, text, transformations };
}

test("stamps render between the background and actors using their own stored image and transform", () => {
    const view = renderer();
    const stage = { name: "stage" };
    const first = { name: "first" };
    const second = { name: "second" };
    const live = { name: "live" };
    const sprite = { kind: "ball", visible: true, x: 0, y: 0, width: 64, height: 64, heading: 0 };
    view.draw(view.context, {
        background: "plain", backgroundImage: "stage.svg",
        stamps: [
            { ...sprite, id: "stamp-0", image: "first.svg", x: 50, y: 30, heading: 90, drawingHeadingOffset: 30,
                width: 120, height: 80, flipVertical: true, label: "도장 이름", speech: "도장 말풍선" },
            { ...sprite, id: "stamp-1", image: "second.svg", x: -50 },
        ],
        sprites: [{ ...sprite, id: "actor-1", image: "live.svg", label: "현재 토핑", speech: "완성" }],
    }, { byName: new Map([["stage.svg", stage], ["first.svg", first], ["second.svg", second], ["live.svg", live]]) });
    assert.deepEqual(view.drawn.map(call => call.image), [stage, first, second, live]);
    assert.deepEqual(view.text, ["현재 토핑", "완성"]);
    assert.deepEqual(view.transformations.slice(0, 3), [
        ["translate", 450, 270], ["rotate", -2 * Math.PI / 3], ["scale", 1.2, -0.8],
    ]);
});

test("explicit built-in costumes never reuse the previous project image", () => {
    const view = renderer();
    const stale = { name: "old image" };
    view.draw(view.context, {
        background: "plain", backgroundImage: null,
        sprites: [{ id: "actor-1", kind: "ball", image: null, visible: true,
            x: 0, y: 0, width: 64, height: 64, heading: 0 }],
    }, { background: stale, backgroundKind: "plain", actors: new Map([["actor-1", stale]]) });
    assert.ok(view.drawn.every(call => call.image !== stale));
});
