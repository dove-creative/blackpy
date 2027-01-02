import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";
import { TestHost } from "./TestHost.mjs";

const host = new TestHost();
const reopened = new TestHost();
after(async () => { await host.close(); await reopened.close(); });

const picture = (width, height) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%"/></svg>`;
const add = async (name, body, query = {}) => {
    const response = await fetch(`${host.address}/api/pictures?${new URLSearchParams({ name, ...query })}`, {
        method: "POST", headers: { "X-Playground-Token": host.token }, body,
    });
    return { status: response.status, body: await response.json() };
};

test("dropped pictures are placed, shot down from the tray, and remembered after reopening", async () => {
    await host.open();
    const support = path.join(host.workspace, "_blackpy");
    await mkdir(support);
    await mkdir(path.join(host.workspace, "그림 재료"));
    await writeFile(path.join(host.workspace, "그림 재료", "예비.svg"), picture(1, 1));
    await writeFile(path.join(support, "우주.svg"), picture(8, 6));
    await writeFile(path.join(support, "project.json"), JSON.stringify({
        background: { file: "배경.py", kind: "plain", image: "우주.svg" }, actors: [],
        displays: [{ name: "점수판", variable: "점수", x: -290, y: 250, scale: 0.8 }],
    }));
    await writeFile(path.join(host.workspace, "배경.py"), [
        "def 시작했을_때():", "    전역.점수 = 0", "    객체_가져오기('벌').복제하기()",
        "    객체_가져오기('대장').활성화_상태_설정하기(True)",
    ].join("\n"));

    await host.run();
    assert.equal((await add("벌.svg", picture(2, 1))).status, 409);
    await host.stop();
    assert.ok(!(await readdir(host.workspace)).includes("그림"));

    assert.equal((await add("비행기.svg", picture(2, 1), { x: -300, y: 0 })).status, 200);
    assert.equal((await add("총알.svg", picture(4, 1), { active: false })).status, 200);
    assert.equal((await add("벌.svg", picture(1, 1), { active: false })).status, 200);
    const last = await add("대장.svg", picture(1, 2), { x: 100, y: 200 });
    assert.deepEqual(last.body.actors.map(actor => actor.name), ["대장", "벌", "비행기", "총알"]);
    assert.equal((await add("벌.png", picture(1, 1))).status, 409);
    assert.equal((await add("큰그림.svg", "a".repeat(5 * 1024 * 1024 + 1)).catch(() => ({ status: 400 }))).status, 400);
    assert.equal((await host.request("/api/layout",
        { index: 0, name: "대장", x: 100, y: 200, active: false })).status, 200);
    const bee = await host.request("/api/layout", { index: 1, name: "벌", x: 200, y: 0, active: false });
    assert.equal(bee.body.actors[1].x, 200);

    const names = response => response.body.actors.map(actor => actor.name);
    assert.deepEqual(names(await host.request("/api/layout/remove", { index: 3, name: "총알" })), ["대장", "벌", "비행기"]);
    assert.deepEqual(await readdir(path.join(host.workspace, "그림", "지운 그림")), ["총알.svg"]);
    assert.deepEqual(names(await host.request("/api/layout/undo", {})), ["대장", "벌", "비행기", "총알"]);
    assert.equal((await host.request("/api/layout/undo", {})).body.actors[1].x, 0);
    assert.equal((await host.request("/api/layout/redo", {})).body.actors[1].x, 200);

    const boards = response => response.body.displays.map(({ name, variable, x, y }) => [name, variable, x, y]);
    const original = ["점수판", "점수", -290, 250];
    const added = await host.request("/api/layout/display", { x: 10, y: 20 });
    assert.deepEqual(boards(added), [original, ["점수판 2", "", 10, 20]]);
    await host.request("/api/display", { name: "점수판 2", variable: "시간" });
    await host.request("/api/layout/display/place", { name: "점수판 2", x: 30, y: 40 });
    assert.deepEqual(boards(await host.request("/api/layout/display/remove", { name: "점수판" })),
        [["점수판 2", "시간", 30, 40]]);
    assert.deepEqual(boards(await host.request("/api/layout/undo", {})), [original, ["점수판 2", "시간", 30, 40]]);
    for (let i = 0; i < 3; i++) await host.request("/api/layout/undo", {});
    assert.deepEqual(boards(await host.request("/api/project")), [original]);

    await writeFile(path.join(host.workspace, "비행기.py"), [
        "def 키_누름(키):", "    if 키 == 'z':", "        총알 = 객체_가져오기('총알').복제하기()",
        "        총알.위치_정하기(위치_가져오기())", "        총알.날아가기()",
    ].join("\n"));
    await writeFile(path.join(host.workspace, "총알.py"), "def 날아가기():\n    앞으로(700)\n    삭제하기()\n");
    await writeFile(path.join(host.workspace, "벌.py"),
        "def 닿았을_때(상대):\n    if 상대 == '총알':\n        전역.점수 += 1\n        삭제하기()\n");

    await host.run();
    const bees = () => host.state.scene.sprites.filter(sprite => sprite.label === "벌" && sprite.active);
    await host.wait(() => bees().length === 1 && host.sprite("대장")?.active, "characters taken out of the tray");
    assert.deepEqual([bees()[0].x, bees()[0].width, bees()[0].height], [200, 64, 64]);
    assert.deepEqual([host.sprite("대장").width, host.sprite("대장").height], [32, 64]);
    assert.equal(host.state.scene.backgroundImage, "우주.svg");
    assert.equal((await host.request("/api/layout",
        { index: 0, name: "대장", x: 0, y: 0, active: true })).status, 409);
    assert.equal((await host.request("/api/layout/undo", {})).status, 409);
    assert.equal((await host.request("/api/layout/display", { x: 0, y: 0 })).status, 409);
    await host.input("keydown", { key: "z" });
    await host.input("keyup", { key: "z" });
    await host.wait(() => bees().length === 0 && host.state.scene.displays[0].text === "1", "bee shot down");
    assert.equal(host.state.error, null);
    await host.stop();

    await reopened.open({ workspace: host.workspace });
    const project = (await reopened.request("/api/project")).body;
    assert.deepEqual(project.actors.map(actor => [actor.name, actor.x, actor.y, actor.active]), [
        ["대장", 100, 200, false], ["벌", 200, 0, false], ["비행기", -300, 0, true], ["총알", 0, 0, false],
    ]);
    assert.equal(project.background.image, "우주.svg");
    const saved = JSON.parse(await readFile(path.join(support, "project.json"), "utf8"));
    assert.deepEqual(saved.actors, []);
    assert.deepEqual(saved.displays, [{ name: "점수판", variable: "점수", x: -290, y: 250, scale: 0.8 }]);
});

test("placed copies run by themselves beside the template, and a reset returns to the layout", async () => {
    await host.close();
    const stage = await new TestHost().open();
    try {
        await writeFile(path.join(stage.workspace, "project.json"),
            JSON.stringify({ background: { file: "배경.py" }, actors: [] }));
        await writeFile(path.join(stage.workspace, "배경.py"), [
            "def 시작했을_때():", "    객체_가져오기('벌').복제하기()", "    print('찾음', 객체_가져오기('벌').위치_가져오기())",
        ].join("\n"));
        await mkdir(path.join(stage.workspace, "그림"));
        await writeFile(path.join(stage.workspace, "그림", "벌.svg"), picture(1, 1));
        await writeFile(path.join(stage.workspace, "벌.py"), [
            "def 시작했을_때():", "    자신.처음 = 위치_가져오기()[0]", "    위치_정하기(자신.처음, 100)", "    기다리기(30)",
        ].join("\n"));
        await stage.request("/api/layout", { index: 0, name: "벌", x: -200, y: 0, active: false });
        for (const x of [50, 150]) await stage.request("/api/layout/copy", { name: "벌", x, y: 0 });
        const saved = await readFile(path.join(stage.workspace, "project.json"), "utf8");

        await stage.run();
        const bees = () => stage.state.scene.sprites.map(({ id, x, y, active }) => [id, x, y, active]);
        await stage.wait(() => stage.state.scene?.sprites?.length === 4
            && stage.state.scene.sprites.filter(sprite => sprite.y === 100).length === 3, "every bee started");
        assert.deepEqual(bees(), [["actor-1", -200, 0, false], ["actor-2", 50, 100, true], ["actor-3", 150, 100, true],
            ["clone-1", -200, 100, true]]);
        assert.match(stage.text(), /찾음 \(-200(\.0)?, 0(\.0)?\)/);

        for (const action of ["/api/run", null]) {
            assert.equal((await stage.request("/api/reset", {})).status, 200);
            const state = (await stage.request("/api/state")).body;
            assert.deepEqual([state.status, state.scene.active, state.error], ["ready", false, null]);
            if (action) await stage.request(action, { waitForScreen: true });
        }
        assert.equal(await readFile(path.join(stage.workspace, "project.json"), "utf8"), saved);
    } finally { await stage.close(); }
});
