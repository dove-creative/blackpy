import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate, setTimeout as pause } from "node:timers/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../src/BlackThunder.BlackPy/wwwroot/", import.meta.url);
const scripts = await Promise.all(["input.js", "text-input.js", "display.js", "layout.js", "cards.js", "palette.js", "app.js"]
    .map(name => readFile(new URL(name, root), "utf8")),);
const project = {
    background: { file: "배경.py", kind: "plain" },
    actors: [{ name: "고양이", file: "고양이.py", kind: "cat" }, { name: "자동차", file: "자동차.py", kind: "car" }],
};

function eventTarget(extra = {}) {
    const listeners = new Map();
    return {
        ...extra,
        addEventListener(name, callback) {
            const callbacks = listeners.get(name) || [];
            callbacks.push(callback);
            listeners.set(name, callbacks);
        },
        emit(name, event = {}) {
            let prevented = false;
            const value = { preventDefault() { prevented = true; }, ...event };
            for (const callback of listeners.get(name) || []) callback(value);
            return prevented;
        },
    };
}

function browser({ clipboardError, definition = project, displayError = false, folded = false, cookieError = false, prepareAssets, actionResponse,
    stateResponse = async () => ({ ok: true }) } = {}) {
    const elements = new Map();
    const requests = [];
    const copied = [];
    const cookies = [];
    const frames = [];
    const captured = new Set();
    const rootClasses = new Set(folded ? ["palette-folded"] : []);
    const document = eventTarget({ hidden: false, activeElement: null, documentElement: { classList: {
        contains: name => rootClasses.has(name),
        toggle: name => !rootClasses.delete(name) && Boolean(rootClasses.add(name)),
    } } });
    Object.defineProperty(document, "cookie", { set(value) {
        if (cookieError) throw new Error("SecurityError");
        cookies.push(value);
    } });
    const element = id => {
        if (!elements.has(id)) {
            const classes = new Set();
            const node = eventTarget({
                textContent: "", dataset: {}, hidden: false, value: "", children: [],
                style: { setProperty() {} },
                classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); } },
                setAttribute(name, value) { this[name] = value; },
                replaceChildren(...children) { this.children = children; },
                appendChild(child) { this.children.push(child); },
                append(...children) { for (const child of children) this.insertBefore(child, null); },
                insertBefore(child, next) {
                    child.remove?.();
                    child.parent = this;
                    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child);
                },
                remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); },
                focus() { document.activeElement = this; this.emit("focus"); },
                select() {},
                setPointerCapture(id) { captured.add(id); },
                hasPointerCapture(id) { return captured.has(id); },
                releasePointerCapture(id) { captured.delete(id); this.emit("lostpointercapture"); },
                getContext: () => new Proxy({}, { get: () => () => {} }),
                getBoundingClientRect: () => ({ left: 10, top: 20, width: 402, height: 302 }),
            },);
            elements.set(id, node);
        }
        return elements.get(id);
    };
    document.getElementById = element;
    document.querySelector = element;
    document.createElement = () => element(Symbol());
    document.createDocumentFragment = () => ({ appendChild() {} });
    let socket;
    class WebSocket {
        constructor() { socket = eventTarget({ close() {} }); return socket; }
    }
    const announcements = [];
    let channel;
    class BroadcastChannel {
        constructor() {
            channel = eventTarget({ postMessage(message) { announcements.push(message); } });
            return channel;
        }
    }
    let closeRequests = 0;
    const window = eventTarget({
        close() { closeRequests += 1; },
        location: { hash: "#token=abc", protocol: "http:", host: "127.0.0.1:1234" },
        requestAnimationFrame(callback) { frames.push(callback); }, devicePixelRatio: 2, setTimeout,
        BlackPySceneRenderer: { draw() {}, drawThumbnail() {}, drawSelection() {} },
        BlackPyColorAssets: { prepare: prepareAssets || (async () => ({
            preparationId: "prepared", project: definition, images: new Map(), dispose() {},
        })) },
    },);
    const context = vm.createContext({
        window, document, WebSocket, BroadcastChannel, URLSearchParams, AbortController, AbortSignal, Error,
        URL: { createObjectURL: blob => "blob:" + blob.name, revokeObjectURL() {} },
        Image: class { async decode() {} },
        setTimeout, clearTimeout, performance,
        navigator: { clipboard: { async writeText(code) {
            if (clipboardError) throw new Error("복사를 허용해 주세요.");
            copied.push(code);
        }, }, },
        getComputedStyle: () => ({
            borderLeftWidth: "1px", borderTopWidth: "1px", borderRightWidth: "1px", borderBottomWidth: "1px",
        }),
        async fetch(url, options) {
            requests.push({ url, body: typeof options.body === "string" ? JSON.parse(options.body) : null });
            if (actionResponse && ["/api/run", "/api/restart", "/api/stop"].includes(url))
                return actionResponse(url);
            if (url === "/api/state") return stateResponse();
            if (url.startsWith("/api/image?") || url.startsWith("/api/color-assets/image?"))
                return { ok: true, status: 200, blob: async () => ({ name: url }) };
            if (url === "/api/display") {
                if (displayError) return { ok: false, status: 400, json: async () => ({ error: "변수 이름만 입력해 주세요." }) };
                const packet = JSON.parse(options.body);
                return { ok: true, status: 200, json: async () => ({ ...definition,
                    displays: definition.displays.map(display => ({ ...display, variable: packet.variable.trim() })),
                }) };
            }
            return { ok: true, status: 200, json: async () =>
                url === "/api/project" || url.startsWith("/api/layout") || url.startsWith("/api/pictures?") ? definition : ({}) };
        },
    },);
    for (const source of scripts) vm.runInContext(source, context);
    socket.emit("open");
    const state = (runId, status = "running", scene = null, output, preparationId = null) => socket.emit("message", {
        data: JSON.stringify({ type: "snapshot", runId, status, scene, output, preparationId }),
    },);
    const inputs = () => requests.filter(request => request.url === "/api/input").map(request => request.body);
    return { frame: () => frames.splice(0).forEach(callback => callback()), message: text => socket.emit("message", { data: text }),
        cookies, document, window, element, requests, state, inputs, copied, captured,
        disconnect: () => socket.emit("close"), connect: () => socket.emit("open"),
        announcements, announce: () => channel.emit("message", { data: "connected" }),
        closeRequests: () => closeRequests, };
}

const instanceCards = app => Array.from(app.element("instance-cards").children, ({ children: [, text, state] }) =>
    [...text.children.map(line => line.textContent), state.textContent]);

test("project loading fetches every distinct costume image before switching or stamping", async () => {
    const app = browser({ definition: {
        background: { file: "배경.py", kind: "plain", costumes: [{ image: "무대.svg" }, { kind: "city" }] },
        actors: [{ name: "토핑", file: "토핑.py", kind: "ball", image: "기존.svg", costumes: [
            { image: "토마토.svg" }, { image: "치즈.svg" }, { image: "토마토.svg" }, { kind: "star" },
        ] }],
    } });
    app.state(null, "ready");
    await setImmediate();
    const loaded = app.requests.filter(request => request.url.startsWith("/api/image?"))
        .map(request => decodeURIComponent(request.url.split("name=")[1]));
    assert.deepEqual(loaded.sort(), ["무대.svg", "기존.svg", "토마토.svg", "치즈.svg"].sort());
});

test("idle display opens the console, saves a name, and closes on run or cancel", async () => {
    const app = browser({ definition: { ...project, displays: [{ name: "점수판", variable: "", y: 200 }] } });
    app.state(null, "ready");
    await setImmediate();
    const click = () => {
        app.element("stage").emit("pointerdown", { button: 0, pointerId: 1, clientX: 211, clientY: 71 });
        app.window.emit("pointerup", { button: 0, pointerId: 1, clientX: 211, clientY: 71 });
    };
    click();
    const form = app.element("display-input-form");
    const answer = app.element("display-input-answer");
    assert.equal(form.hidden, false);
    assert.equal(app.document.activeElement, answer);
    answer.value = "동전_수";
    app.state(null, "ready");
    assert.equal(answer.value, "동전_수");
    form.emit("submit");
    await setImmediate();
    assert.deepEqual(app.requests.find(request => request.url === "/api/display").body,
        { name: "점수판", variable: "동전_수" });
    assert.equal(form.hidden, true);
    assert.match(app.element("display-feedback").textContent, /동전_수 연결 완료/);
    click();
    assert.equal(answer.value, "동전_수");
    app.element("display-input-cancel").emit("click");
    assert.equal(form.hidden, true);
    click();
    app.state("run", "running");
    assert.equal(form.hidden, true);
    click();
    assert.equal(form.hidden, true);
});

test("a rejected display name stays in the console for correction", async () => {
    const app = browser({ definition: { ...project, displays: [{ name: "점수판", variable: "점수", y: 200 }] },
        displayError: true });
    app.state(null, "ready");
    await setImmediate();
    app.element("stage").emit("pointerdown", { button: 0, pointerId: 1, clientX: 211, clientY: 71 });
    app.window.emit("pointerup", { button: 0, pointerId: 1, clientX: 211, clientY: 71 });
    app.element("display-input-answer").value = "점수 + 1";
    app.element("display-input-form").emit("submit");
    await setImmediate();
    assert.equal(app.element("display-input-form").hidden, false);
    assert.equal(app.element("display-input-answer").value, "점수 + 1");
    assert.equal(app.element("display-input-submit").disabled, false);
    assert.match(app.element("display-input-status").textContent, /변수 이름만/);
});

test("stage keys require focus; repeat, browser shortcuts and Tab are not sent", async () => {
    const app = browser();
    app.state("one");
    const canvas = app.element("stage");
    assert.equal(canvas.emit("keydown", { key: "ArrowLeft", code: "ArrowLeft" }), false);
    canvas.focus();
    assert.equal(canvas.emit("keydown", { key: "Tab", code: "Tab" }), false);
    assert.equal(canvas.emit("keydown", { key: "s", code: "KeyS", ctrlKey: true }), false);
    assert.equal(canvas.emit("keydown", { key: "ArrowLeft", code: "ArrowLeft" }), true);
    assert.equal(canvas.emit("keydown", { key: "ArrowLeft", code: "ArrowLeft", repeat: true }), true);
    app.window.emit("keyup", { key: "ArrowLeft", code: "ArrowLeft" });
    await setImmediate();
    assert.deepEqual(app.inputs().map(packet => packet.kind), ["keydown", "keyup"]);
    assert.equal(app.inputs()[0].key, "왼쪽");
},);

test("left press captures pointer and an outside release uses bounded stage coordinates", async () => {
    const app = browser();
    app.state("one");
    const canvas = app.element("stage");
    assert.equal(canvas.emit("pointerdown", { button: 1, pointerId: 7, clientX: 211, clientY: 171 }), false);
    canvas.emit("pointerdown", { button: 0, buttons: 1, pointerId: 7, clientX: 211, clientY: 171 });
    assert.equal(app.captured.has(7), true);
    canvas.emit("pointermove", { buttons: 1, pointerId: 7, clientX: 411, clientY: 21 });
    canvas.emit("pointerup", { button: 0, buttons: 0, pointerId: 8, clientX: 900, clientY: 900 });
    assert.equal(app.captured.has(7), true);
    canvas.emit("pointerup", { button: 0, buttons: 0, pointerId: 7, clientX: 900, clientY: 900 });
    assert.equal(app.captured.has(7), false);
    await setImmediate();
    assert.deepEqual(app.inputs(), [
        { kind: "pointerdown", button: "왼쪽", x: 0, y: 0, runId: "one" },
        { kind: "pointermove", x: 400, y: 300, runId: "one" },
        { kind: "pointerup", button: "왼쪽", x: 400, y: 300, runId: "one" },
    ],);
},);

test("start and restart move focus to the stage so the first key reaches the new run", async () => {
    const app = browser();
    app.state("one", "completed");
    const canvas = app.element("stage");
    for (const [button, action, runId] of [["start-button", "/api/run", "two"], ["restart-button", "/api/restart", "three"]]) {
        app.document.activeElement = app.element(button);
        app.element(button).emit("click");
        assert.equal(app.document.activeElement, canvas);
        await setImmediate();
        assert.ok(app.requests.some(request => request.url === action));
        app.state(runId);
        assert.equal(canvas.emit("keydown", { key: "ArrowUp", code: "ArrowUp" }), true);
        app.window.emit("keyup", { key: "ArrowUp", code: "ArrowUp" });
        await setImmediate();
        assert.deepEqual(app.inputs().filter(packet => packet.runId === runId).map(packet => packet.kind),
            ["keydown", "keyup"],);
        app.state(runId, "completed");
    }
    assert.equal(app.element("input-hint").textContent, "");
},);

test("run waits for the asset preparation and sends its identity", async () => {
    let finishPreparation;
    const app = browser({ prepareAssets: () => new Promise(resolve => { finishPreparation = resolve; }) });
    app.state(null, "ready");
    await setImmediate();
    app.element("start-button").emit("click");
    await setImmediate();
    assert.ok(!app.requests.some(request => request.url === "/api/run"));
    assert.equal(app.element("start-button").disabled, true);
    assert.equal(app.element("notice").dataset.state, "loading");
    assert.match(app.element("notice-message").textContent, /그림을 불러오는 중/);
    assert.equal(app.element("notice-spinner").hidden, false);
    assert.equal(app.element("loading-overlay").hidden, false);
    assert.equal(app.element(".workspace")["aria-busy"], "true");
    assert.equal(app.element("stage").emit("keydown", { key: "a", code: "KeyA" }), false);
    app.state(null, "ready");
    assert.equal(app.element("notice").dataset.state, "loading");
    finishPreparation({ preparationId: "frozen", project, images: new Map(), dispose() {} });
    await setImmediate();
    assert.deepEqual(app.requests.find(request => request.url === "/api/run").body,
        { preparationId: "frozen", waitForScreen: true });
    const before = app.requests.filter(request => request.url === "/api/project").length;
    app.state("new", "running", null, undefined, "frozen");
    await setImmediate();
    assert.equal(app.requests.filter(request => request.url === "/api/project").length, before);
    assert.equal(app.element("notice").dataset.state, "idle");
    assert.equal(app.element("notice-spinner").hidden, true);
    assert.equal(app.element("loading-overlay").hidden, true);
    assert.equal(app.element(".workspace")["aria-busy"], "false");
});

test("asset preparation failure prevents run and leaves an actionable error", async () => {
    const app = browser({ prepareAssets: async () => { throw new Error("그림을 읽지 못했어요."); } });
    app.state(null, "ready");
    await setImmediate();
    app.element("start-button").emit("click");
    await setImmediate();
    assert.ok(!app.requests.some(request => request.url === "/api/run"));
    assert.match(app.element("notice-message").textContent, /그림을 읽지 못했어요/);
    assert.equal(app.element("notice").dataset.state, "error");
    assert.equal(app.element("notice-spinner").hidden, true);
    assert.equal(app.element("start-button").disabled, false);
    assert.equal(app.element("loading-overlay").hidden, true);
    assert.equal(app.element(".workspace")["aria-busy"], "false");
});

test("restart keeps the overlay through the run request and clears it on rejection", async () => {
    let finishRequest;
    const app = browser({ actionResponse: () => new Promise(resolve => { finishRequest = resolve; }) });
    app.state("previous", "completed");
    await setImmediate();
    app.element("restart-button").emit("click");
    await setImmediate();
    assert.ok(app.requests.some(request => request.url === "/api/restart"));
    assert.match(app.element("notice-message").textContent, /실행을 준비하는 중/);
    assert.equal(app.element("loading-overlay").hidden, false);
    assert.equal(app.element(".workspace")["aria-busy"], "true");
    finishRequest({ ok: false, status: 409, json: async () => ({ error: "실행을 다시 준비해 주세요." }) });
    await setImmediate();
    assert.equal(app.element("notice").dataset.state, "error");
    assert.equal(app.element("loading-overlay").hidden, true);
    assert.equal(app.element(".workspace")["aria-busy"], "false");
    assert.equal(app.element("restart-button").disabled, false);
});

test("disconnect during preparation removes the overlay and keeps the connection error visible", async () => {
    let finishPreparation;
    const app = browser({ prepareAssets: () => new Promise(resolve => { finishPreparation = resolve; }) });
    app.state(null, "ready");
    await setImmediate();
    app.element("start-button").emit("click");
    assert.equal(app.element("loading-overlay").hidden, false);
    app.disconnect();
    assert.equal(app.element("loading-overlay").hidden, true);
    assert.equal(app.element("notice-spinner").hidden, true);
    assert.equal(app.element(".workspace")["aria-busy"], "false");
    assert.match(app.element("notice-message").textContent, /연결이 끊어졌어요/);
    app.window.emit("pagehide");
    finishPreparation({ preparationId: "obsolete", project, images: new Map(), dispose() {} });
    await setImmediate();
    assert.ok(!app.requests.some(request => request.url === "/api/run"));
});

test("focus loss resets held input and completed runs accept neither keys nor presses", async () => {
    const app = browser();
    app.state("one");
    const canvas = app.element("stage");
    canvas.focus();
    canvas.emit("keydown", { key: "a", code: "KeyA" });
    app.document.activeElement = app.element("stop-button");
    canvas.emit("blur");
    await setImmediate();
    assert.deepEqual(app.inputs().map(packet => packet.kind), ["keydown", "reset"]);
    app.state("one", "completed");
    canvas.focus();
    assert.equal(canvas.emit("keydown", { key: "a", code: "KeyA" }), false);
    assert.equal(canvas.emit("pointerdown", { button: 0, pointerId: 1, clientX: 20, clientY: 30 }), false);
    assert.equal(canvas.emit("contextmenu"), true);
    await setImmediate();
    assert.equal(app.inputs().length, 2);
},);

test("common palette needs no object selection and does not send runtime input", async () => {
    const app = browser();
    await setImmediate();
    assert.equal(app.element("categories").children.length, 8);
    const html = await readFile(new URL("index.html", root), "utf8");
    assert.doesNotMatch(html, /target-select|target-file|누구의 코드를/);
    assert.match(html, /<link rel="icon" href="favicon\.svg" type="image\/svg\+xml">/);
    assert.equal(app.element("category-description").textContent, "");
    app.element("categories").children[1].emit("click");
    const forward = app.element("command-cards").children.find(card => card.children[0]?.textContent === "이동");
    assert.equal(forward.children[0].children[0].textContent, "캐릭터 전용");
    forward.children[1].emit("click");
    await setImmediate();
    assert.deepEqual(app.copied, ["앞으로(10)"]);
    app.element("categories").children[6].emit("click");
    assert.match(app.element("category-description").textContent, /입력받은 값/);
    const input = app.element("command-cards").children.find(card => card.children[0]?.textContent === "질문하고 값 입력받기");
    input.children[1].emit("click");
    input.children[2].emit("click");
    await setImmediate();
    assert.deepEqual(app.copied, ["앞으로(10)", '값 = int(input("값 입력"))', '값 = input("값 입력")']);
    assert.equal(app.inputs().length, 0);
},);

test("all actor positions and live lookup names update without object selection", async () => {
    const app = browser();
    await setImmediate();
    app.state("one", "running", {
        active: true,
        sprites: [
            { id: "actor-1", label: '고양이 "하나"', x: 15, y: 20, heading: 90 },
            { id: "actor-2", label: '자동차 "둘"', x: 100, y: 40, heading: 0 },
        ],
    },);
    await setImmediate();
    await pause(220);
    assert.equal(app.element("instance-area").hidden, false);
    assert.deepEqual(instanceCards(app), [
        ['고양이 "하나"', "x 15 · y 20 · 90°", "보임"], ['자동차 "둘"', "x 100 · y 40 · 0°", "보임"],
    ]);
    app.element("categories").children[5].emit("click");
    const positionCard = app.element("command-cards").children
        .find(card => card.children[0]?.textContent === "위치 가져오기");
    positionCard.children[1].emit("click");
    await setImmediate();
    assert.deepEqual(app.copied, ['위치_가져오기("고양이 \\"하나\\"")']);
    app.state("two", "running", null);
    await setImmediate();
    await pause(220);
    assert.equal(instanceCards(app)[0][0], "고양이");
    const resetCard = app.element("command-cards").children
        .find(card => card.children[0]?.textContent === "위치 가져오기");
    resetCard.children[1].emit("click");
    await setImmediate();
    assert.equal(app.copied.at(-1), '위치_가져오기("고양이")');
},);

test("each code row copies a complete event template and announces success", async () => {
    const app = browser();
    await setImmediate();
    const cards = app.element("command-cards").children;
    cards[1].children[2].emit("click");
    await setImmediate();
    assert.deepEqual(app.copied, ["def 키_누름_중(누른_키들):\n    pass"]);
    assert.match(app.element("copy-status").textContent, /복사했어요/);
    assert.match(app.element("copy-status").textContent, /Python 파일/);
},);

test("clipboard rejection is reported instead of claiming success", async () => {
    const app = browser({ clipboardError: true });
    await setImmediate();
    app.element("command-cards").children[0].children[1].emit("click");
    await setImmediate();
    assert.equal(app.copied.length, 0);
    assert.match(app.element("copy-status").textContent, /복사하지 못했어요|허용/);
},);

test("text questions release game keys, keep typing across frames and send an answer instead of game input", async () => {
    const app = browser();
    app.state("one");
    const canvas = app.element("stage");
    canvas.focus();
    canvas.emit("keydown", { key: "ArrowLeft", code: "ArrowLeft" });
    const scene = { active: true, sprites: [], textInput: { id: 1, message: "이름은?", actor: "고양이" } };
    app.state("one", "running", scene);
    const answer = app.element("text-input-answer");
    assert.equal(app.document.activeElement, answer);
    assert.equal(app.element("text-input-form").hidden, false);
    answer.value = "  한글 이름  ";
    app.state("one", "running", scene);
    assert.equal(answer.value, "  한글 이름  ");
    assert.equal(app.element("stop-button").disabled, false);
    assert.equal(app.element("restart-button").disabled, false);
    answer.emit("keydown", { key: "ArrowLeft", code: "ArrowLeft" });
    app.window.emit("keyup", { key: "ArrowLeft", code: "ArrowLeft" });
    app.element("text-input-form").emit("submit");
    await setImmediate();
    assert.deepEqual(app.inputs().filter(packet => packet.kind !== "answer").map(packet => packet.kind),
        ["keydown", "reset"],);
    assert.deepEqual(app.inputs().find(packet => packet.kind === "answer"), {
        runId: "one", promptId: 1, kind: "answer", text: "  한글 이름  ",
    },);
    app.state("one", "completed", scene);
    assert.equal(app.element("text-input-form").hidden, true);
    assert.equal(answer.value, "");
},);

test("console input hides the empty placeholder and scrolls only when a new prompt opens", () => {
    const app = browser();
    const consoleArea = app.element(".console-area");
    consoleArea.scrollHeight = 1000;
    consoleArea.clientHeight = 134;
    consoleArea.scrollTop = 0;
    app.state("one", "running", null, []);
    assert.equal(app.element("output-placeholder").hidden, false);
    const scene = { active: true, sprites: [], textInput: { id: 1, message: "숫자: ", actor: "고양이" } };
    app.state("one", "running", scene);
    assert.equal(app.element("output-placeholder").hidden, true);
    assert.equal(consoleArea.scrollTop, 1000);
    app.element("text-input-answer").value = "12";
    consoleArea.scrollTop = 0;
    app.state("one", "running", scene);
    assert.equal(consoleArea.scrollTop, 0);
    assert.equal(app.element("text-input-answer").value, "12");
    app.state("one", "running", null, [{ stream: "stdout", text: "숫자: 12" }]);
    assert.equal(app.element("text-input-form").hidden, true);
    assert.equal(app.element("output-placeholder").hidden, true);
    assert.equal(consoleArea.scrollTop, 0);
    app.state("two", "running", null, []);
    assert.equal(app.element("output-placeholder").hidden, false);
},);

test("a connected stage announces itself and ignores announcements from other stages", async () => {
    const app = browser({ stateResponse: async () => ({ ok: false, status: 401 }) });
    app.state(null, "ready");
    assert.deepEqual(app.announcements, ["connected"]);
    app.announce();
    await setImmediate();
    assert.equal(app.closeRequests(), 0);
    assert.ok(!app.requests.some(request => request.url === "/api/state"));
});

for (const [reason, stateResponse] of [
    ["rejects its token", async () => ({ ok: false, status: 401 })],
    ["is already gone", async () => { throw new TypeError("Failed to fetch"); }],
]) {
    test(`a disconnected tab closes when another stage connects and the runtime ${reason}`, async () => {
        const app = browser({ stateResponse });
        app.state(null, "ready");
        app.disconnect();
        assert.equal(app.closeRequests(), 0);
        app.announce();
        await setImmediate();
        assert.equal(app.closeRequests(), 1);
        // A browser that keeps the tab open leaves this notice, and a late socket event must not replace it.
        app.disconnect();
        assert.match(app.element("notice-message").textContent, /이 창은 닫아도 돼요/);
        assert.equal(app.element("connection-label").textContent, "연결 끊김");
        assert.equal(app.element("start-button").disabled, true);
        app.window.emit("pagehide");
    });
}

test("a briefly disconnected tab of the running stage stays open", async () => {
    const app = browser();
    app.state(null, "ready");
    app.disconnect();
    app.announce();
    await setImmediate();
    assert.equal(app.closeRequests(), 0);
    assert.match(app.element("notice-message").textContent, /다시 연결하고 있어요/);
    app.window.emit("pagehide");
});

test("a tab that reconnects while its token is checked stays open", async () => {
    let finishCheck;
    const app = browser({ stateResponse: () => new Promise(resolve => { finishCheck = resolve; }) });
    app.state(null, "ready");
    app.disconnect();
    app.announce();
    app.connect();
    finishCheck({ ok: false, status: 503 });
    await setImmediate();
    assert.equal(app.closeRequests(), 0);
    app.window.emit("pagehide");
});

test("block search shows results from every category and clearing it restores the chosen one", async () => {
    const app = browser();
    await setImmediate();
    const search = app.element("palette-search");
    const cards = app.element("command-cards");
    const pressed = () => app.element("categories").children.map(button => button["aria-pressed"]);
    const type = value => { search.value = value; search.emit("input"); };
    app.element("categories").children[1].emit("click");
    const motion = cards.children.length;
    app.element(".card-area").scrollTop = 200;

    type(" 크기 ");
    assert.equal(cards.children.length, 1);
    assert.equal(cards.children[0].children[0].textContent, "크기");
    assert.deepEqual(cards.children[0].children[0].children.map(badge => badge.textContent), ["캐릭터 전용", "형태"]);
    assert.equal(app.element("category-description").textContent, "‘크기’ 검색 결과 3개");
    assert.equal(app.element(".card-area").scrollTop, 0);
    assert.ok(pressed().every(value => value === "false"));
    cards.children[0].children[3].emit("click");
    await setImmediate();
    assert.deepEqual(app.copied, ["크기_정하기(1)"]);

    type("없는말");
    assert.equal(cards.children.length, 0);
    assert.match(app.element("category-description").textContent, /찾지 못했어요/);
    type("");
    assert.equal(cards.children.length, motion);
    assert.equal(pressed()[1], "true");
    assert.equal(app.inputs().length, 0);
});

test("choosing a category leaves the search, while a live name change keeps it", async () => {
    const app = browser();
    await setImmediate();
    const search = app.element("palette-search");
    const cards = app.element("command-cards");
    search.value = "다른 캐릭터의 방향";
    search.emit("input");
    app.state("one", "running", { active: true, sprites: [{ id: "actor-1", label: "상어", x: 0, y: 0, heading: 0 }] });
    assert.equal(search.value, "다른 캐릭터의 방향");
    cards.children[0].children[1].emit("click");
    await setImmediate();
    assert.deepEqual(app.copied, ['방향_가져오기("상어")']);

    app.element("categories").children[4].emit("click");
    assert.equal(search.value, "");
    assert.equal(app.element("categories").children[4]["aria-pressed"], "true");
    assert.match(app.element("category-description").textContent, /숫자를 계산/);
});

const pictures = { background: { file: "배경.py" }, actors: [
    { name: "비행기", file: "비행기.py", kind: "ball", image: "그림/비행기.png", width: 64, height: 32 },
    { name: "벌", file: "벌.py", kind: "ball", image: "그림/벌.png", width: 64, height: 64, active: false },
] };
const pointer = (x, y) => ({ button: 0, pointerId: 1, clientX: 211 + x / 2, clientY: 171 - y / 2, detail: 1 });

function arranging(options) {
    const app = browser({ definition: structuredClone(pictures), ...options });
    app.element("picture-tray").getBoundingClientRect = () => ({ left: 10, top: 330, width: 402, height: 80 });
    return app;
}

test("dragging moves a character, sends it to the tray, and takes one out", async () => {
    const app = arranging();
    app.state(null, "ready");
    await setImmediate();
    const canvas = app.element("stage");
    const layouts = () => app.requests.filter(request => request.url === "/api/layout").map(request => request.body);

    canvas.emit("pointerdown", pointer(0, 0));
    app.window.emit("pointerup", pointer(0, 0));
    assert.equal(layouts().length, 0);

    canvas.emit("pointerdown", pointer(10, 0));
    app.window.emit("pointermove", pointer(60, 40));
    app.window.emit("pointerup", pointer(110, 80));
    await setImmediate();
    assert.deepEqual(layouts()[0], { index: 0, name: "비행기", x: 100, y: 80, active: true });

    canvas.emit("pointerdown", pointer(0, 0));
    app.window.emit("pointerup", { ...pointer(0, 0), clientY: 350 });
    await setImmediate();
    assert.deepEqual(layouts()[1], { index: 0, name: "비행기", x: 0, y: 0, active: false });

    const [item] = app.element("tray-items").children;
    item.emit("pointerdown", { ...pointer(0, 0), clientY: 350 });
    app.window.emit("pointerup", pointer(-120, 60));
    await setImmediate();
    assert.deepEqual(layouts()[2], { index: 1, name: "벌", x: -120, y: 60, active: true });
});

test("a finished scene stays until the reset button, and a running stage cannot be arranged", async () => {
    const app = arranging();
    const scene = { active: true, sprites: [] };
    app.state("one", "running", scene);
    await setImmediate();
    const button = app.element("reset-button");
    assert.match(app.element("input-hint").textContent, /^무대를 누른 뒤/);
    app.element("stage").emit("pointerdown", pointer(0, 0));
    app.window.emit("pointerup", pointer(100, 0));
    assert.equal(button.disabled, false);
    app.state("one", "completed", scene);
    assert.equal(button.disabled, false);
    app.element("stage").emit("pointerdown", pointer(0, 0));
    app.window.emit("pointerup", pointer(100, 0));
    assert.match(app.element("input-hint").textContent, /처음으로/);
    button.emit("click");
    await setImmediate();
    assert.ok(app.requests.some(request => request.url === "/api/reset"));
    assert.ok(!app.requests.some(request => request.url === "/api/color-assets/prepare"));
    app.state("one", "ready");
    await setImmediate();
    assert.equal(button.disabled, true);
    assert.equal(app.element("input-hint").textContent, "");
    assert.ok(!app.requests.some(request => request.url === "/api/layout"));
    app.element("stage").emit("pointerdown", pointer(0, 0));
    app.window.emit("pointerup", pointer(100, 0));
    await setImmediate();
    assert.equal(app.requests.filter(request => request.url === "/api/layout").length, 1);
});

test("dropped pictures go where they land and large files are explained", async () => {
    const app = arranging();
    app.state(null, "ready");
    await setImmediate();
    const drop = (position, files) => app.window.emit("drop", {
        ...position, dataTransfer: { types: ["Files"], files },
    });
    const uploads = () => app.requests.filter(request => request.url.startsWith("/api/pictures?"))
        .map(request => Object.fromEntries(new URLSearchParams(request.url.split("?")[1])));
    assert.equal(drop(pointer(100, -50), [{ name: "총알.png", size: 10 }, { name: "별.png", size: 10 }]), true);
    for (let i = 0; i < 20; i++) await setImmediate();
    drop({ clientX: 50, clientY: 350 }, [{ name: "대장.png", size: 10 }]);
    for (let i = 0; i < 20; i++) await setImmediate();
    assert.deepEqual(uploads(), [
        { name: "총알.png", x: "100", y: "-50", active: "true" },
        { name: "별.png", x: "140", y: "-50", active: "true" },
        { name: "대장.png", x: "0", y: "0", active: "false" },
    ]);
    drop(pointer(0, 0), [{ name: "사진.png", size: 6 * 1024 * 1024 }]);
    await setImmediate();
    assert.equal(uploads().length, 3);
    assert.match(app.element("notice-message").textContent, /5MB.*사진.png/);
});

test("Delete removes the chosen character and history keys follow in order", async () => {
    const app = arranging();
    app.state(null, "ready");
    await setImmediate();
    const edits = () => app.requests.filter(request => request.url.startsWith("/api/layout"))
        .map(request => [request.url, request.body]);
    const key = (code, extra = {}) => app.window.emit("keydown", { code, target: {}, ...extra });
    const settle = async () => { for (let i = 0; i < 20; i++) await setImmediate(); };

    assert.equal(key("Delete"), true);
    await settle();
    assert.equal(edits().length, 0);
    assert.match(app.element("notice-message").textContent, /눌러 고른 뒤 Delete/);

    app.element("stage").emit("pointerdown", pointer(0, 0));
    app.window.emit("pointerup", pointer(0, 0));
    key("Delete");
    // The Korean input mode reports another character for the same physical key.
    key("KeyZ", { ctrlKey: true, key: "ㅋ" });
    key("KeyY", { ctrlKey: true, key: "ㅛ" });
    key("KeyZ", { ctrlKey: true, shiftKey: true });
    await settle();
    assert.deepEqual(edits(), [["/api/layout/remove", { index: 0, name: "비행기" }],
        ["/api/layout/undo", {}], ["/api/layout/redo", {}], ["/api/layout/redo", {}]]);

    const typing = { closest: () => ({}) };
    assert.equal(key("Delete", { target: typing }), false);
    assert.equal(key("KeyZ", { ctrlKey: true, target: typing }), false);
    assert.equal(key("KeyZ", { ctrlKey: true, isComposing: true }), false);
    app.state("one", "running", { active: true, sprites: [] });
    assert.equal(key("KeyZ", { ctrlKey: true }), false);
    await settle();
    assert.equal(edits().length, 4);
});

test("the sample makes scoreboards that move, open on a press, and leave with Delete", async () => {
    const definition = { ...structuredClone(pictures), displays: [{ name: "점수판", variable: "점수", x: 200, y: 200 }] };
    const app = arranging({ definition });
    app.state(null, "ready");
    await setImmediate();
    const edits = () => app.requests.filter(request => request.url.startsWith("/api/layout"))
        .map(request => [request.url, request.body]);
    const settle = async () => { for (let i = 0; i < 20; i++) await setImmediate(); };
    const form = app.element("display-input-form"), stage = app.element("stage");

    app.element("display-sample").emit("pointerdown", { ...pointer(0, 0), clientY: 350 });
    app.window.emit("pointerup", { ...pointer(20, 0), clientY: 350 });
    await settle();
    assert.equal(edits().length, 0);
    app.element("display-sample").emit("pointerdown", { ...pointer(0, 0), clientY: 350 });
    app.window.emit("pointerup", pointer(-100, 150));
    await settle();
    assert.deepEqual(edits().pop(), ["/api/layout/display", { x: -100, y: 150 }]);
    assert.equal(form.hidden, false);
    app.element("display-sample").emit("click", { detail: 0 });
    await settle();
    assert.deepEqual(edits().pop(), ["/api/layout/display", { x: 0, y: 0 }]);

    app.element("display-input-answer").emit("keydown", { key: "Escape" });
    assert.equal(form.hidden, true);
    assert.equal(app.document.activeElement, stage);
    stage.emit("pointerdown", pointer(210, 200));
    app.window.emit("pointerup", pointer(110, 100));
    await settle();
    assert.deepEqual(edits().pop(), ["/api/layout/display/place", { name: "점수판", x: 100, y: 100 }]);
    assert.equal(form.hidden, true);

    stage.emit("pointerdown", pointer(200, 200));
    assert.equal(form.hidden, true);
    app.window.emit("pointerup", pointer(200, 200));
    assert.equal(form.hidden, false);
    app.element("display-input-cancel").emit("click");
    app.window.emit("keydown", { code: "Delete", target: {} });
    await settle();
    assert.deepEqual(edits().pop(), ["/api/layout/display/remove", { name: "점수판" }]);

    const before = edits().length;
    app.state("one", "running", { active: true, sprites: [] });
    app.element("display-sample").emit("click", { detail: 0 });
    app.element("display-sample").emit("pointerdown", { ...pointer(0, 0), clientY: 350 });
    app.window.emit("pointerup", pointer(0, 0));
    await settle();
    assert.equal(edits().length, before);
});

test("the palette folds, keeps its focus, and remembers its state without depending on cookies", async () => {
    const app = browser();
    app.state("one");
    const toggle = app.element("palette-toggle");
    const shown = () => [toggle["aria-expanded"], toggle["aria-label"]];
    assert.deepEqual(shown(), ["true", "블록 모음 접기"]);
    toggle.focus();
    toggle.emit("click");
    assert.deepEqual(shown(), ["false", "블록 모음 펴기"]);
    assert.equal(app.document.activeElement, toggle);
    assert.match(app.cookies[0], /^blackpy-palette=folded; Max-Age=31536000; Path=\/; SameSite=Strict$/);
    toggle.emit("click");
    assert.deepEqual(shown(), ["true", "블록 모음 접기"]);
    assert.match(app.cookies[1], /^blackpy-palette=open;/);
    assert.ok(!app.requests.some(request => request.url === "/api/stop"));

    assert.equal(browser({ folded: true }).element("palette-toggle")["aria-expanded"], "false");
    const blocked = browser({ cookieError: true });
    blocked.element("palette-toggle").emit("click");
    assert.equal(blocked.element("palette-toggle")["aria-expanded"], "false");
});

const shownRuns = app => app.requests.filter(request => request.url === "/api/shown").map(request => request.body.runId);
const waitingState = (runId, extra = {}) => JSON.stringify({ type: "snapshot", sent: Date.now(), runId,
    status: "running", preparationId: "prepared", waiting: true, output: [],
    scene: { active: true, background: "plain", sprites: [], stamps: [], displays: [], message: "" }, ...extra });

test("a started run is reported after its scene was drawn several times", async () => {
    const app = browser({ actionResponse: async () => ({ ok: true, json: async () => ({ runId: "one" }) }) });
    app.state(null, "ready");
    await setImmediate();
    app.element("start-button").emit("click");
    for (let i = 0; i < 10; i++) await setImmediate();
    // The notice stays between the answer and the first state of the run.
    assert.equal(app.element("loading-overlay").hidden, false);
    app.message(waitingState("one", { scene: null }));
    app.frame();
    assert.match(app.element("notice-message").textContent, /실행을 준비하는 중/);
    for (let i = 0; i < 2; i++) { app.message(waitingState("one")); app.frame(); }
    assert.deepEqual(shownRuns(app), []);
    for (let i = 0; i < 3; i++) { app.message(waitingState("one")); app.frame(); }
    assert.deepEqual(shownRuns(app), ["one"]);
    app.message(waitingState("one", { waiting: false }));
    assert.equal(app.element("loading-overlay").hidden, true);
});

test("a hidden page that started a run reports it without drawing", async () => {
    const app = browser();
    app.state(null, "ready");
    await setImmediate();
    app.element("start-button").emit("click");
    for (let i = 0; i < 10; i++) await setImmediate();
    app.document.hidden = true;
    app.message(waitingState("one"));
    assert.deepEqual(shownRuns(app), ["one"]);
});

test("delayed states are skipped up to the latest one while the console is kept", async () => {
    const app = browser();
    app.state("one", "running", { active: true, sprites: [] });
    const scene = x => ({ active: true, sprites: [{ id: "actor-1", label: "공", x, y: 0, heading: 0 }], message: `장면 ${x}` });
    const late = (type, x, extra = {}) => app.message(JSON.stringify({ type, sent: Date.now() - 500, runId: "one",
        status: "running", scene: scene(x), ...extra }));
    late("snapshot", 1, { output: [{ stream: "stdout", text: "하나" }] });
    for (let x = 2; x <= 9; x++) late("state", x);
    assert.equal(app.element("scene-message").textContent, "");
    await pause(20);
    assert.equal(app.element("scene-message").textContent, "장면 9");
    assert.equal(app.element("output-placeholder").hidden, true);
});

test("the resource tab lists each character once and places more objects of it", async () => {
    const definition = structuredClone(pictures);
    definition.actors.push({ ...definition.actors[1], active: true, copy: 0, x: 200 });
    const app = arranging({ definition });
    app.state(null, "ready");
    await setImmediate();
    const blocks = app.element("blocks-tab"), resources = app.element("resources-tab");
    blocks.emit("keydown", { key: "ArrowRight", target: blocks });
    assert.equal(app.document.activeElement, resources);
    assert.deepEqual([resources["aria-selected"], resources.tabIndex, blocks.tabIndex], ["true", 0, -1]);
    assert.deepEqual([app.element("blocks-panel").hidden, app.element("resources-panel").hidden], [true, false]);
    assert.equal(app.element("palette-title").textContent, "리소스");

    const items = () => app.element("resource-items").children;
    assert.deepEqual(Array.from(items(), item => item.children.slice(1).map(span => span.textContent)),
        [["비행기", "무대에 1개"], ["벌", "무대에 1개"]]);
    const edits = () => app.requests.filter(request => request.url.startsWith("/api/layout"))
        .map(request => [request.url, request.body]);
    const settle = async () => { for (let i = 0; i < 20; i++) await setImmediate(); };
    const outside = { ...pointer(0, 0), clientX: 900 };

    items()[1].emit("pointerdown", outside);
    app.window.emit("pointerup", { ...outside, clientX: 950 });
    await settle();
    assert.equal(edits().length, 0);
    items()[1].emit("pointerdown", outside);
    app.window.emit("pointerup", pointer(-60, 40));
    await settle();
    items()[0].emit("click", { detail: 0 });
    await settle();
    assert.deepEqual(edits(), [["/api/layout/copy", { name: "벌", x: -60, y: 40 }],
        ["/api/layout/copy", { name: "비행기", x: 0, y: 0 }]]);

    // A placed copy returns to its place instead of entering the tray.
    app.element("stage").emit("pointerdown", pointer(200, 0));
    app.window.emit("pointerup", { ...pointer(0, 0), clientY: 350 });
    await settle();
    assert.equal(edits().length, 2);
    assert.match(app.element("notice-message").textContent, /재료 칸에 넣을 수 없어요/);
    app.window.emit("keydown", { code: "Delete", target: {} });
    await settle();
    assert.deepEqual(edits().pop(), ["/api/layout/remove", { index: 2, name: "벌" }]);
});
