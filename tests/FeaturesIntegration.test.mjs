import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { TestHost, defaultProject } from "./TestHost.mjs";

const host = new TestHost();
before(async () => { await host.open(); });
beforeEach(async () => { await host.stop(); });
after(async () => { await host.close(); });

const near = (actual, expected) => Math.abs(actual - expected) < 0.01;
const press = async key => {
    await host.input("keydown", { key });
    await host.input("keyup", { key });
};
const occurrences = text => host.text().split("\n").filter(line => line === text).length;

test("game-running state follows local stop, global stop and UI restart without a manual flag", async () => {
    await host.write(`
초기_상태 = 게임_중

def 시작했을_때():
    print("CAT_START", 게임_중, 초기_상태)
    while 게임_중:
        앞으로(200)
        기다리기(1)
    print("AFTER_LOOP")

def 키_누름(키):
    if 키 == "s":
        멈추기()
        print("AFTER_STOP")

def 멈췄을_때():
    print("CAT_STOP", 게임_중)
    말하기("끝났어요!", 시간=None)
`, `
def 시작했을_때():
    print("CAR_START", 게임_중)

def 멈췄을_때():
    print("CAR_STOP", 게임_중)
`, `
def 키_누름(키):
    if 키 == "p":
        print("STATES", 게임_중, 객체_구하기("고양이").게임_중, 객체_구하기("자동차").게임_중)
    elif 키 == "a":
        모두_멈추기()

def 멈췄을_때():
    print("BACKGROUND_STOP", 게임_중)
`);
    await host.run();
    await host.wait(() => host.sprite()?.x > -80 && occurrences("CAT_START True False") === 1,
        "started state and loop motion");
    assert.equal(occurrences("CAR_START True"), 1);
    await press("s");
    await host.wait(() => occurrences("CAT_STOP False") === 1 && host.sprite()?.speech === "끝났어요!",
        "local stop updates state before cleanup");
    await press("p");
    await host.wait(() => occurrences("STATES True False True") === 1, "only the stopped actor is false");
    assert.doesNotMatch(host.text(), /AFTER_LOOP|AFTER_STOP/);
    await host.input("keydown", { key: "a" });
    await host.done();
    assert.equal(occurrences("CAT_STOP False"), 1);
    assert.equal(occurrences("CAR_STOP False"), 1);
    assert.equal(occurrences("BACKGROUND_STOP False"), 1);
    assert.equal(host.state.error, null);
    await host.run("/api/restart");
    await host.wait(() => occurrences("CAT_START True False") === 1, "fresh initial state after restart");
    await host.stop();
    await host.wait(() => occurrences("CAT_STOP False") === 1 && occurrences("CAR_STOP False") === 1
        && occurrences("BACKGROUND_STOP False") === 1, "UI stop updates every state");
    assert.equal(host.state.error, null);
});

test("mouse following, selected images, fixed stamps, clearing and restart work through the real host", async () => {
    for (const [name, color] of [["처음.svg", "red"], ["다음.svg", "blue"],
        ["무대.svg", "white"], ["기존.svg", "black"]]) {
        await writeFile(path.join(host.workspace, name),
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${color}"/></svg>`);
    }
    const project = defaultProject();
    Object.assign(project.background, { image: "기존.svg", costumes: [
        { kind: "forest", image: "무대.svg" }, { kind: "city" },
    ] });
    Object.assign(project.actors[0], { physics: "없음", image: "기존.svg", costumes: [
        { kind: "ball", image: "처음.svg" }, { kind: "star", image: "다음.svg" },
    ] });
    Object.assign(project.actors[1], { x: 300, y: -200, physics: "없음" });
    await host.write([
        "def 시작했을_때():",
        "    while True:",
        "        위치 = 위치_구하기('마우스')",
        "        기다리기(0.01)",
        "",
        "def 자신_클릭():",
        "    도장_찍기()",
        "",
        "def 키_누름(키):",
        "    if 키 == 's':",
        "        방향 = 90",
        "        크기_정하기(1.5)",
        "        뒤집기('가로')",
        "    elif 키 == 'n':",
        "        다음_모양으로()",
        "        방향 = 0",
        "        크기_정하기(0.75)",
    ].join("\n"), "", [
        "def 키_누름(키):",
        "    if 키 == 'c':",
        "        모든_도장_지우기()",
        "    elif 키 == 'b':",
        "        다음_모양으로()",
    ].join("\n"), project);
    await host.run();
    await host.wait(() => host.sprite()?.image === "처음.svg" && near(host.sprite().x, 0), "first costume and initial mouse");
    assert.equal(host.sprite().kind, "ball");
    assert.equal(host.state.scene.background, "forest");
    assert.equal(host.state.scene.backgroundImage, "무대.svg");
    const response = await fetch(host.address + "/api/image?name=" + encodeURIComponent("다음.svg"), {
        headers: { "X-Playground-Token": host.token },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /image\/svg\+xml/);

    await host.input("pointermove", { x: 120, y: 80 });
    await host.wait(() => near(host.sprite()?.x, 120) && near(host.sprite()?.y, 80), "unclicked pointer following");
    assert.equal(host.state.scene.stamps.length, 0);
    await press("s");
    await host.wait(() => host.sprite()?.width === 96 && host.sprite()?.flipVertical, "stamp pose");
    await host.input("pointerdown", { button: "왼쪽", x: 120, y: 80 });
    await host.input("pointerup", { button: "왼쪽", x: 120, y: 80 });
    await host.wait(() => host.state.scene.stamps.length === 1, "first stamp");
    const stamp = structuredClone(host.state.scene.stamps[0]);
    assert.equal(stamp.kind, "ball");
    assert.equal(stamp.image, "처음.svg");
    assert.equal(stamp.width, 96);
    assert.equal(stamp.height, 96);
    assert.equal(stamp.heading, 90);
    assert.equal(stamp.flipVertical, true);
    assert.equal(stamp.label, "");
    assert.equal(stamp.speech, "");
    assert.ok(near(stamp.x, 120) && near(stamp.y, 80));

    await press("n");
    await host.input("pointermove", { x: -80, y: 20 });
    await host.wait(() => host.sprite()?.image === "다음.svg" && host.sprite()?.width === 48
        && near(host.sprite()?.x, -80), "changed costume and moved actor");
    assert.deepEqual(host.state.scene.stamps[0], stamp);
    await press("b");
    await host.wait(() => host.state.scene.background === "city", "background costume change");
    assert.equal(host.state.scene.backgroundImage, null);
    assert.deepEqual(host.state.scene.stamps[0], stamp);
    await press("c");
    await host.wait(() => host.state.scene.stamps.length === 0, "background clears all stamps");
    await host.input("pointerdown", { button: "왼쪽", x: -80, y: 20 });
    await host.input("pointerup", { button: "왼쪽", x: -80, y: 20 });
    await host.wait(() => host.state.scene.stamps.length === 1, "stamp after clearing");
    assert.equal(host.state.scene.stamps[0].image, "다음.svg");

    await host.run("/api/restart");
    await host.wait(() => host.sprite()?.image === "처음.svg" && near(host.sprite()?.x, 0), "restart initial state");
    assert.equal(host.sprite().width, 64);
    assert.equal(host.sprite().flipVertical, false);
    assert.equal(host.state.scene.backgroundImage, "무대.svg");
    assert.deepEqual(host.state.scene.stamps, []);
    assert.equal(host.state.error, null);
});

test("local stop freezes its motion and physics while others continue, then global stop cleans each once", async () => {
    const project = defaultProject();
    Object.assign(project.actors[0], { y: 100, physics: "물리", gravity: 0.5 });
    Object.assign(project.actors[1], { x: -100, y: -150, heading: 0, physics: "없음" });
    await host.write([
        "def 시작했을_때():",
        "    앞으로(1000)",
        "    print('CAT_MOTION_FINISHED')",
        "",
        "def 키_누름(키):",
        "    if 키 == 'x':",
        "        멈추기()",
        "        print('CAT_AFTER_STOP')",
        "",
        "def 멈췄을_때():",
        "    print('CAT_STOP')",
        "    멈추기()",
        "    말하기('고양이 종료', 시간=None)",
    ].join("\n"), [
        "def 시작했을_때():",
        "    while True:",
        "        앞으로(40)",
        "",
        "def 키_누름(키):",
        "    if 키 == 'r':",
        "        print('CAR_RUNNING')",
        "",
        "def 멈췄을_때():",
        "    print('CAR_STOP')",
        "    말하기('자동차 종료', 시간=None)",
    ].join("\n"), [
        "def 키_누름(키):",
        "    if 키 == 'g':",
        "        모두_멈추기()",
        "        print('BG_AFTER_STOP')",
        "",
        "def 멈췄을_때():",
        "    print('BG_STOP')",
        "    모두_멈추기()",
        "    말하기('모두 종료', 시간=None)",
    ].join("\n"), project);
    await host.run();
    await host.wait(() => host.sprite()?.x > -60 && host.sprite()?.y < 100, "moving physics actor");
    await press("x");
    await host.wait(() => host.sprite()?.speech === "고양이 종료", "local stop cleanup");
    const stoppedPose = { x: host.sprite().x, y: host.sprite().y, heading: host.sprite().heading };
    const otherPosition = host.sprite("자동차").x;
    await press("r");
    await host.wait(() => occurrences("CAR_RUNNING") === 1 && host.sprite("자동차")?.x > otherPosition + 30,
        "other actor keeps moving and accepting events");
    assert.ok(near(host.sprite().x, stoppedPose.x));
    assert.ok(near(host.sprite().y, stoppedPose.y));
    assert.equal(host.sprite().heading, stoppedPose.heading);
    assert.equal(occurrences("CAT_STOP"), 1);
    assert.doesNotMatch(host.text(), /CAT_AFTER_STOP|CAT_MOTION_FINISHED/);
    assert.equal(host.state.status, "running");

    await host.input("keydown", { key: "g" });
    await host.done();
    assert.equal(host.state.status, "completed");
    for (const message of ["CAT_STOP", "CAR_STOP", "BG_STOP"])
        assert.equal(occurrences(message), 1, host.text());
    assert.doesNotMatch(host.text(), /BG_AFTER_STOP|Traceback/);
    assert.equal(host.state.scene.message, "모두 종료");
    assert.equal(host.state.error, null);
});

test("UI stop waits for final cleanup text and preserves results without reporting an error", async () => {
    const project = defaultProject();
    project.actors.forEach(actor => { actor.physics = "없음"; });
    const actor = [
        "def 시작했을_때():",
        "    while True:",
        "        앞으로(20)",
        "",
        "def 멈췄을_때():",
        "    기다리기(0.05)",
        "    말하기('정리 완료', 시간=None)",
        "    print(이름, 'CLEANED')",
    ].join("\n");
    await host.write(actor, actor, [
        "def 시작했을_때():",
        "    기다리기(100)",
        "",
        "def 멈췄을_때():",
        "    기다리기(0.05)",
        "    말하기('최종 결과', 시간=None)",
        "    print('UI_CLEANED')",
    ].join("\n"), project);
    await host.run();
    await host.wait(() => host.sprite()?.x > -80, "active run before UI stop");
    const response = await host.request("/api/stop");
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    const final = (await host.request("/api/state")).body;
    assert.equal(final.status, "stopped");
    assert.equal(final.error, null);
    assert.equal(final.scene.message, "최종 결과");
    assert.ok(final.scene.sprites.every(sprite => sprite.speech === "정리 완료"));
    const output = final.output.map(line => line.text).join("\n");
    for (const message of ["고양이 CLEANED", "자동차 CLEANED", "UI_CLEANED"])
        assert.equal(output.split("\n").filter(line => line === message).length, 1, output);
    assert.doesNotMatch(output, /Traceback|2초 안/);
});
