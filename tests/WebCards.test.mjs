import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { setTimeout as pause } from "node:timers/promises";
import { test } from "node:test";

const { InstanceCards } = createRequire(import.meta.url)("../src/BlackThunder.BlackPy/wwwroot/cards.js");

class Element {
    constructor() { this.children = []; this.dataset = {}; this.listeners = {}; this.writes = 0; }
    set textContent(value) { this.text = value; this.writes++; }
    get textContent() { return this.text; }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    append(...children) { this.children.push(...children); }
    insertBefore(child, next) {
        child.remove();
        child.parent = this;
        this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child);
    }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
}
globalThis.document = { createElement: () => new Element() };
globalThis.window = { setTimeout };

function setup() {
    const host = { list: [], chosen: null, runId: "one", drawn: 0, asked: 0 };
    const list = new Element(), area = new Element();
    const cards = new InstanceCards(list, area, {
        sprites: () => { host.asked++; return host.list; }, run: () => host.runId, selected: () => host.chosen,
        select: id => { host.chosen = id; cards.update(); },
        thumbnailKey: sprite => sprite.image, thumbnail: () => { host.drawn++; },
    });
    const names = () => list.children.map(card => card.children[1].children[0].textContent);
    return { host, list, area, cards, names };
}
const bee = (id, extra = {}) => ({ id, label: "벌", image: "벌.png", x: 0, y: 0, heading: 0, ...extra });

test("every clone has a card whose number stays while others disappear", () => {
    const { host, list, area, cards, names } = setup();
    cards.update();
    assert.equal(area.hidden, true);
    host.list = [bee("actor-1")];
    cards.update();
    assert.deepEqual(names(), ["벌"]);
    assert.equal(area.hidden, false);
    host.list = [bee("actor-1", { active: false }), bee("clone-1", { visible: false }), bee("clone-2", { x: -0.2, heading: -90 })];
    cards.update();
    assert.deepEqual(names(), ["벌 1", "벌 2", "벌 3"]);
    assert.deepEqual(list.children.map(card => card.children[2].textContent), ["꺼짐", "숨김", "보임"]);
    assert.equal(list.children[2].children[1].children[1].textContent, "x 0 · y 0 · 270°");
    const last = list.children[2];
    host.list = [host.list[0], host.list[2], bee("clone-3")];
    cards.update();
    assert.deepEqual(names(), ["벌 1", "벌 3", "벌 4"]);
    assert.equal(list.children[1], last);
    host.runId = "two";
    cards.update();
    assert.deepEqual(names(), ["벌 1", "벌 2", "벌 3"]);
    host.runId = null;
    host.list = [bee("actor-2")];
    cards.update();
    host.list = [bee("actor-1")];
    cards.update();
    assert.deepEqual(names(), ["벌"]);
});

test("pressing a card chooses its object and presses again to let go", () => {
    const { host, list, cards } = setup();
    host.list = [bee("actor-1"), bee("clone-1")];
    cards.update();
    list.children[1].listeners.click();
    assert.equal(host.chosen, "clone-1");
    assert.deepEqual(list.children.map(card => card["aria-pressed"]), ["false", "true"]);
    list.children[1].listeners.click();
    assert.equal(host.chosen, null);
});

test("sixty requests a second write about five times and only what changed", async () => {
    const { host, list, cards } = setup();
    host.list = Array.from({ length: 256 }, (_, index) => bee(`clone-${index}`));
    const end = performance.now() + 1000;
    while (performance.now() < end) { host.list[0].x++; cards.request(); await pause(8); }
    assert.ok(host.asked >= 4 && host.asked <= 6, String(host.asked));
    assert.equal(host.drawn, 256);
    assert.equal(list.children[5].children[1].children[1].writes, 1);
});
