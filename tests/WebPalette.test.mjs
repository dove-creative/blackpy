import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import vm from "node:vm";
import { DOMMatrix, Path2D, rendererSource } from "./SceneSandbox.mjs";

const require = createRequire(import.meta.url);
const { categories, availableCards, searchCards, copyCode, previewScene } =
    require("../src/BlackThunder.BlackPy/wwwroot/palette.js");

function allCards() {
    return categories.flatMap(category => availableCards(category.id));
}

test("one common palette exposes all commands and marks actor-only cards", () => {
    const cards = allCards();
    const codes = cards.flatMap(card => card.rows.map(row => row.code));
    assert.ok(codes.includes("def 자신_클릭():\n    pass"));
    assert.ok(codes.includes("def 키_누름_끝(누른_키):\n    pass"));
    assert.ok(codes.includes('방송하기("성공")'));
    assert.ok(codes.includes('말하기("안녕!", 시간=3, 기다리기=False)'));
    assert.ok(codes.includes("def 방송_받았을_때(방송):\n    pass"));
    const lookup = availableCards("sensing").find(card => card.title === "객체 가져오기");
    assert.equal(lookup.rows[0].code, '객체_가져오기("고양이")');
    assert.equal(lookup.rows[0].kind, "value");
    assert.match(lookup.note, /깨지기/);
    assert.deepEqual(lookup.rows.slice(1).map(row => row.code),
        ['객체_가져오기("초밥", 태그="연어")', "객체_가져오기(상대)"]);
    const tags = availableCards("sensing").find(card => card.title === "태그");
    assert.deepEqual(tags.rows.map(row => row.code), ["태그_가져오기()", '태그_정하기("연어")', "태그_가져오기(상대)"]);
    const placement = availableCards("sensing", "공").find(card => card.title === "다른 캐릭터의 위치");
    assert.ok(!placement.actor);
    assert.deepEqual(placement.rows.map(row => [row.code, row.kind]), [
        ['대상 = 객체_가져오기("공")', "command"], ["대상.위치_가져오기()", "value"], ["대상.위치_정하기(0, 0)", "command"],
    ]);
    const type = availableCards("sensing").find(card => card.title === "타입");
    assert.deepEqual(type.rows.map(row => [row.code, row.kind]), [
        ["타입_가져오기()", "value"], ['타입_가져오기("고양이")', "value"],
    ],);
    assert.ok(!type.actor);
    assert.match(type.note, /py 파일 이름/);
    assert.ok(codes.includes("def 닿는_중_종료(상대):\n    pass"));
    assert.ok(["위치_가져오기()", "위치_정하기(0, 0)", "위치로_가기(100, 0)",
        "위치로_가기(100, 0, 기다리기=True)",
        "방향_가져오기()", "속도_가져오기()", "크기_가져오기()", "가시성_가져오기()", "속도_변경(1)", "가시성_설정(True)",
        "크기_정하기(1)", "크기_키우기(0.1)",].every(code => codes.includes(code)),);
    assert.ok(codes.every(code => !/^(위치|방향|속도|크기|가시성|배경|물리|무게|중력)\s*=/.test(code)));
    assert.equal(new Set(codes).size, codes.length - 3);
    for (const code of ["앞으로(10)", "정지하기()", "가시성_설정(True)"]) {
        assert.equal(cards.find(card => card.rows.some(row => row.code === code)).actor, true);
    }
    for (const code of ["이름_가져오기()", "기다리기(1)", '말하기("안녕!")', '위치_가져오기("고양이")']) {
        assert.ok(!cards.find(card => card.rows.some(row => row.code === code)).actor);
    }
},);

test("variables expose local and shared data alongside both input forms", () => {
    const variables = availableCards("variables");
    assert.deepEqual(variables.map(card => card.title), ["질문하고 값 입력받기", "자신의 변수", "다른 객체의 변수", "전역 변수"]);
    assert.deepEqual(variables[0].rows.map(row => [row.code, row.kind]), [
        ['값 = int(input("값 입력"))', "command"], ['값 = input("값 입력")', "command"],
    ],);
    assert.ok(variables.every(card => !card.actor));
    assert.deepEqual(variables[1].rows.map(row => row.code), ["자신.점수 = 0", "자신.점수", "자신.점수 += 1"]);
    assert.deepEqual(variables[2].rows.map(row => row.code), ['상어 = 객체_가져오기("상어")', "상어.점수", "상어.점수 += 1"]);
    assert.equal(variables[2].rows[1].kind, "value");
    assert.deepEqual(variables[3].rows.map(row => row.code), ["전역.점수 = 0", "전역.점수", "전역.점수 += 1"]);
    const keys = availableCards("events").flatMap(card => card.rows)
        .find(row => row.code === "누른_키들_가져오기()");
    assert.equal(keys?.kind, "value");
    assert.ok(availableCards("sensing").every(card => !card.rows.some(row => row.code.includes("input("))));
},);

test("physics contains modes and forces while sensing contains contact events", () => {
    assert.deepEqual(categories.map(category => category.label), ["이벤트", "움직임", "물리", "형태", "계산", "주변", "변수", "객체"]);
    const physics = availableCards("physics").flatMap(card => card.rows);
    assert.deepEqual(physics.slice(0, 2).map(row => [row.code, row.kind]), [
        ["물리_설정_가져오기()", "value"], ['물리_설정("물리")', "command"],
    ],);
    assert.ok(["무게_가져오기()", "무게_정하기(10)", "힘_작용하기(90, 10)", "정지하기()"]
        .every(code => physics.some(row => row.code === code)),);
    const gravityIndex = physics.findIndex(row => row.code === "정지하기()") + 1;
    assert.deepEqual(physics.slice(gravityIndex).map(row => [row.code, row.kind]), [
        ["중력_가져오기()", "value"], ["중력_설정하기(1)", "command"],
    ],);
    assert.equal(physics.filter(row => row.kind === "event").length, 0);
    assert.ok(physics.every(row => row.code !== "닿은_객체_리스트"));
    const contacts = availableCards("sensing").find(card => card.title.startsWith("충돌"));
    assert.equal(contacts.actor, true);
    assert.deepEqual(contacts.rows.map(row => [row.code, row.kind]), [
        ["닿은_객체들_가져오기()", "value"], ["닿은_색들_가져오기()", "value"],
        ["def 닿았을_때(상대):\n    pass", "event"],
        ["def 닿는_중(상대_리스트):\n    pass", "event"], ["def 닿는_중_종료(상대):\n    pass", "event"],
    ]);
    const motion = availableCards("motion").flatMap(card => card.rows.map(row => row.code));
    assert.ok(["왼쪽_돌기(10)", "오른쪽_돌기(10)", "바라보기(0)", "바라보기(10, 0)"].every(code => motion.includes(code)));
    assert.equal(motion.at(-1), "기다리기(1)");
    assert.ok(availableCards("events").every(card => !card.rows.some(row => row.code === "기다리기(1)")));
},);

test("object palette repeats the same lifecycle handlers and exposes activation, clone and delete", () => {
    assert.equal(categories.at(-1).id, "objects");
    assert.equal(categories.at(-1).color, "#e76900");
    const events = availableCards("events");
    assert.equal(events[0].title, "생애주기");
    assert.deepEqual(events[0].rows.map(row => row.code), [
        "def 시작했을_때():\n    pass", "def 활성화됐을_때():\n    pass",
        "def 업데이트될_때():\n    pass",
        "def 비활성화됐을_때():\n    pass", "def 삭제됐을_때():\n    pass",
    ]);
    const objects = availableCards("objects");
    assert.deepEqual(objects.map(card => card.title), ["활성화", "복제와 삭제"]);
    assert.ok(objects.every(card => card.actor));
    assert.deepEqual(objects[0].rows.slice(0, 2).map(row => [row.code, row.kind]), [
        ["활성화_상태_가져오기()", "value"], ["활성화_상태_설정하기(True)", "command"],
    ]);
    assert.deepEqual(objects[1].rows.slice(0, 2).map(row => row.code), ["복제하기()", "삭제하기()"]);
    const objectHandlers = objects.flatMap(card => card.rows).filter(row => row.kind === "event");
    assert.deepEqual(objectHandlers, events[0].rows.slice(1).filter(row => !row.code.includes("업데이트될_때")));
    assert.ok(allCards().flatMap(card => card.rows).every(row => !row.code.includes("색에_닿았을_때")));
    assert.ok(allCards().flatMap(card => card.rows).every(row => row.code !== "닿은_객체_리스트"));
    assert.ok(allCards().flatMap(card => card.rows).every(row => !row.code.includes("복제본")));
    assert.ok(events.every(card => card.rows.every(row => !row.code.includes("자신_우클릭"))));
    assert.ok(events.some(card => card.rows.some(row => row.code === "def 멈췄을_때():\n    pass")));
});

test("stop group shows the running state before commands and copies it as a value", async () => {
    const stop = availableCards("events").find(card => card.title === "멈추기");
    assert.deepEqual(stop.rows.map(row => [row.code, row.kind]), [
        ["실행_여부_가져오기()", "value"], ["멈추기()", "command"],
        ["def 멈췄을_때():\n    pass", "event"],
    ]);
    assert.ok(!stop.actor);
    let copied;
    await copyCode(stop.rows[0].code, { async writeText(value) { copied = value; } });
    assert.equal(copied, "실행_여부_가져오기()");
    assert.equal(allCards().flatMap(card => card.rows).filter(row => row.code === "실행_여부_가져오기()").length, 1);
});

test("every copyable row is valid Python including complete event bodies", () => {
    const snippets = allCards().flatMap(card => card.rows.map(row => row.code));
    const result = spawnSync(process.env.PYTHON_EXE || "python", ["-c",
        "import ast,json,sys; [ast.parse(source) for source in json.loads(sys.stdin.buffer.read().decode('utf-8'))]",], {
        input: JSON.stringify(snippets), encoding: "utf8",
    },);
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.ok(snippets.filter(code => code.startsWith("def ")).every(code => code.endsWith("\n    pass")));
},);

test("flip is an actor command immediately after right turn and copies the horizontal example", async () => {
    const motion = availableCards("motion");
    const flip = motion.find(card => card.title === "방향");
    assert.equal(flip.actor, true);
    let copied;
    await copyCode(flip.rows[3].code, { async writeText(value) { copied = value; } });
    assert.equal(copied, '뒤집기("가로")');
    await copyCode(flip.rows[4].code, { async writeText(value) { copied = value; } });
    assert.equal(copied, '뒤집기("가로", 옵션="모양만")');
},);

test("lookup snippets use a real project name and safely quote unusual names", () => {
    const cards = availableCards("sensing", '고양이 "하나"');
    const code = cards.find(card => card.title === "위치 가져오기").rows[0].code;
    assert.equal(code, '위치_가져오기("고양이 \\"하나\\"")');
},);

test("copy operation resolves only after the clipboard accepts the exact source", async () => {
    let received;
    const source = "def 시작했을_때():\n    pass";
    await copyCode(source, { async writeText(value) { received = value; } });
    assert.equal(received, source);
    await assert.rejects(copyCode(source, undefined), /복사 기능/);
    await assert.rejects(copyCode(source, { async writeText() { throw new Error("denied"); } }), /denied/);
},);

test("preview reflects configured actor order, scale, heading and visibility before a run", () => {
    const scene = previewScene({
        background: { kind: "city" },
        actors: [
            { name: "자동차", kind: "car", x: -100, y: 20, heading: 90, scale: 2, visible: false },
            { name: "고양이", kind: "cat" },
            { name: "물고기", kind: "ball", active: false, visible: true },
        ],
    },);
    assert.equal(scene.background, "city");
    assert.deepEqual(scene.sprites.map(sprite => sprite.label), ["자동차", "고양이", "물고기"]);
    assert.equal(scene.sprites[0].width, 240);
    assert.equal(scene.sprites[0].heading, 90);
    assert.equal(scene.sprites[0].visible, false);
    assert.equal(scene.sprites[1].x, 0);
    assert.equal(scene.sprites[1].flipHorizontal, false);
    assert.equal(scene.sprites[1].flipVertical, false);
    assert.equal(scene.sprites[1].drawingHeadingOffset, 0);
    assert.equal(scene.sprites[1].active, true);
    assert.equal(scene.sprites[2].active, false);
    assert.equal(scene.sprites[2].visible, false);
},);

test("preview keeps an actor upright when its configured heading points left", () => {
    const headings = [0, 90, 135, 180, -180, 270, 540];
    const scene = previewScene({ actors: headings.map(heading => ({ name: "자동차", kind: "car", heading })) });
    assert.deepEqual(scene.sprites.map(sprite => sprite.heading), headings);
    assert.deepEqual(scene.sprites.map(sprite => sprite.flipVertical), [false, false, true, true, true, false, true]);
},);

test("renderer mirrors each local artwork axis without mirroring labels or speech", async () => {
    const scales = [];
    const rotations = [];
    const textCalls = [];
    let transforms = [];
    const stack = [];
    const fakeContext = () => new Proxy({
        measureText: text => ({ width: [...text].length * 10 }),
        createLinearGradient: () => ({ addColorStop() {} }),
    }, { get(target, name) { return name in target ? target[name] : () => {}; } },);
    const drawing = fakeContext();
    Object.assign(drawing, {
        save() { stack.push([...transforms]); },
        restore() { transforms = stack.pop(); },
        translate(x, y) { transforms.push(["translate", x, y]); },
        rotate(angle) { rotations.push(angle); transforms.push(["rotate", angle]); },
        scale(x, y) { scales.push([x, y]); transforms.push(["scale", x, y]); },
        fillText(text) { textCalls.push({ text, transforms: [...transforms] }); },
    },);
    const context = vm.createContext({
        window: {}, Path2D, DOMMatrix,
        document: { createElement: () => ({ getContext: fakeContext }) },
    },);
    vm.runInContext(rendererSource, context);
    for (const [horizontal, vertical, expected, drawingHeadingOffset] of [
        [false, false, [0.8, 0.6]], [true, false, [-0.8, 0.6]],
        [false, true, [0.8, -0.6]], [true, true, [-0.8, -0.6]],
        [false, true, [0.8, -0.6], 120],
    ]) {
        scales.length = 0;
        rotations.length = 0;
        textCalls.length = 0;
        context.window.BlackPySceneRenderer.draw(drawing, {
            background: "plain",
            sprites: [{ x: 20, y: 30, width: 80, height: 60, heading: 90, kind: "cat", visible: true,
                label: "고양이", speech: "안녕!", flipHorizontal: horizontal, flipVertical: vertical,
                drawingHeadingOffset, },],
        },);
        assert.deepEqual(scales[0], expected);
        assert.ok(Math.abs(rotations[0] - (drawingHeadingOffset ? -7 * Math.PI / 6 : -Math.PI / 2)) < 1e-12);
        assert.deepEqual(textCalls.map(call => call.text), ["고양이", "안녕!"]);
        assert.ok(textCalls.every(call => call.transforms.length === 0));
        assert.equal(stack.length, 0);
    }
},);

test("renderer draws project images in place of the matching background and actor drawings", async () => {
    const drawn = [];
    const fakeContext = () => new Proxy({
        measureText: text => ({ width: [...text].length * 10 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        drawImage: (image, ...box) => drawn.push({ image, box }),
    }, { get(target, name) { return name in target ? target[name] : () => {}; } },);
    const context = vm.createContext({
        window: {}, Path2D, DOMMatrix,
        document: { createElement: () => ({ getContext: fakeContext }) },
    },);
    vm.runInContext(rendererSource, context);
    const stage = { name: "stage" };
    const rocket = { name: "rocket" };
    const sprites = [
        { id: "actor-1", x: 0, y: 0, width: 90, height: 64, heading: 90, kind: "rocket", visible: true, label: "", speech: "" },
        { id: "actor-2", x: 50, y: 0, width: 86, height: 96, heading: 0, kind: "cat", visible: true, label: "", speech: "" },
    ];
    const images = { backgroundKind: "plain", background: stage, actors: new Map([["actor-1", rocket]]) };

    context.window.BlackPySceneRenderer.draw(fakeContext(), { background: "plain", sprites }, images);
    assert.equal(drawn[0].image, stage);
    assert.deepEqual(drawn[0].box, [0, 0, 800, 600]);
    assert.deepEqual(drawn.filter(call => call.image === rocket).map(call => call.box), [[-50, -50, 100, 100]]);
    // The cat has no project image, so only its prepared built-in picture follows the rocket.
    assert.equal(drawn.length, 3);
    assert.equal(drawn[1].image, rocket);

    // Runtime clones reuse registered artwork without a configured actor ID.
    images.byName = new Map([["로켓.png", rocket]]);
    sprites.push({ ...sprites[0], id: "clone-1", image: "로켓.png", active: true });
    sprites.push({ ...sprites[0], id: "clone-2", image: "로켓.png", active: false });
    drawn.length = 0;
    context.window.BlackPySceneRenderer.draw(fakeContext(), { background: "plain", sprites }, images);
    assert.equal(drawn.filter(call => call.image === rocket).length, 2);

    drawn.length = 0;
    context.window.BlackPySceneRenderer.draw(fakeContext(), { background: "city", sprites }, images);
    assert.notEqual(drawn[0].image, stage);
    assert.ok(drawn.some(call => call.image === rocket));

    drawn.length = 0;
    context.window.BlackPySceneRenderer.draw(fakeContext(), { background: "plain", sprites });
    assert.ok(drawn.every(call => call.image !== stage && call.image !== rocket));
},);

test("renderer wraps speech inside stage edges and omits hidden actor speech", async () => {
    const textCalls = [];
    const fakeContext = () => new Proxy({
        measureText: text => ({ width: [...text].length * 10 }),
        fillText: (text, x, y) => textCalls.push({ text, x, y }),
        createLinearGradient: () => ({ addColorStop() {} }),
    }, { get(target, name) { return name in target ? target[name] : () => {}; } },);
    const context = vm.createContext({
        window: {}, Path2D, DOMMatrix,
        document: { createElement: () => ({ getContext: fakeContext }) },
    },);
    vm.runInContext(rendererSource, context);
    context.window.BlackPySceneRenderer.draw(fakeContext(), {
        background: "plain",
        sprites: [
            { x: 400, y: 300, width: 80, height: 80, heading: 0, kind: "cat", visible: true,
                speech: "가".repeat(60), label: "", },
            { x: 0, y: 0, width: 80, height: 80, heading: 0, kind: "cat", visible: false,
                speech: "숨긴 말", label: "", },
            { x: 0, y: 0, width: 80, height: 80, heading: 0, kind: "cat", visible: true, active: false,
                speech: "비활성 말", label: "비활성 객체", },
        ],
    },);
    const speech = textCalls.filter(call => call.text.startsWith("가"));
    assert.equal(speech.length, 3);
    assert.equal(speech.map(call => call.text).join(""), "가".repeat(60));
    assert.ok(speech.every(call => call.x >= 0 && call.x + call.text.length * 10 <= 800 && call.y > 0));
    assert.ok(textCalls.every(call => call.text !== "숨긴 말"));
    assert.ok(textCalls.every(call => !call.text.startsWith("비활성")));
},);

const found = (query, name) => searchCards(query, name).flatMap(card => card.rows.map(row => row.label));

test("block search covers every category and keeps only the matching rows", () => {
    assert.deepEqual(found("크기"), ["크기_가져오기()", "크기_키우기(0.1)", "크기_정하기(1)"]);
    assert.deepEqual(found("불투명도"), ["불투명도_가져오기()", "불투명도_정하기(0.5)"]);
    for (const query of ["크기_정하기", "크기 정하기", "크기정하기", "정하기 크기"])
        assert.deepEqual(found(query), ["크기_정하기(1)"], query);
    assert.deepEqual(found("DEF 방송"), ["def 방송_받았을_때(방송):"]);
    assert.ok(found("활성화").includes("활성화_상태_가져오기()"));
    assert.deepEqual(searchCards("활성화됐을_때").map(card => card.category), ["events", "objects"]);
    const events = searchCards("이벤트").filter(card => card.category === "events");
    assert.deepEqual(events.map(card => card.title), availableCards("events").map(card => card.title));
},);

test("block search puts names before explanations", () => {
    const mouse = searchCards("마우스");
    assert.deepEqual(mouse.map(card => card.category), ["sensing", "events"]);
    assert.deepEqual(mouse[0].rows.map(row => row.label), ['위치_가져오기("마우스")']);
    assert.equal(mouse[1].rows.length, 4);
    assert.equal(searchCards("중력")[0].title, "중력");
},);

test("block search follows Korean syllables while they are being typed", () => {
    const size = found("크기");
    for (const typing of ["큭", "크기"]) assert.deepEqual(found(typing), size, typing);
    for (const typing of ["ㅋ", "크"]) assert.ok(size.every(label => found(typing).includes(label)), typing);
    for (const typing of ["방", "방ㅅ", "방소", "방송"])
        assert.ok(found(typing).includes('방송하기("성공")'), typing);
    assert.deepEqual(found("크기".normalize("NFD")), size);
    // Complete syllables win, so '공' does not list every '고양이'.
    assert.deepEqual(found("공"), ['방송하기("성공")']);
},);

test("block search uses the live character name and returns nothing for blank or unknown words", () => {
    assert.deepEqual(found("상어 방향", "상어"), ['방향_가져오기("상어")']);
    for (const query of ["", "  ", "_", "없는말", "크기 없는말"]) assert.deepEqual(searchCards(query), [], query);
    assert.deepEqual(availableCards("looks").find(card => card.title === "크기").rows.length, 3);
},);
