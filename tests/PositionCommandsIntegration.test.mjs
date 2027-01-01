import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultProject, pause, TestHost } from "./TestHost.mjs";

function readMarker(host, marker) {
    const prefix = marker + " ";
    const line = host.text().split("\n").find(value => value.startsWith(prefix));
    assert.ok(line, `Missing ${marker}: ${host.text()}`);
    return JSON.parse(line.slice(prefix.length));
}

function assertPosition(actual, x, y) {
    assert.ok(Math.abs(actual[0] - x) < 0.001, `Expected x=${x}, got ${actual[0]}`);
    assert.ok(Math.abs(actual[1] - y) < 0.001, `Expected y=${y}, got ${actual[1]}`);
}

test("position setting accepts both coordinate forms immediately and keeps direction", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        Object.assign(project.actors[0], { physics: "없음", speed: 0.02, heading: 37 });
        project.actors[1].visible = false;
        await host.write(`import json


def 시작했을_때():
    위치_정하기((-270, 135))
    print("TUPLE", json.dumps([위치_가져오기(), 방향_가져오기()]))
    위치_정하기(280, -145)
    print("COORDINATES", json.dumps([위치_가져오기(), 방향_가져오기()]))
`, "", "", project);
        await host.run();
        assert.equal((await host.done(3000)).status, "completed", host.text());
        const tuple = readMarker(host, "TUPLE");
        const coordinates = readMarker(host, "COORDINATES");
        assertPosition(tuple[0], -270, 135);
        assertPosition(coordinates[0], 280, -145);
        assert.equal(tuple[1], 37);
        assert.equal(coordinates[1], 37);
        assertPosition([host.sprite().x, host.sprite().y], 280, -145);
    } finally { await host.close(); }
});

test("the background can place an inactive template before cloning and move a copy independently", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        Object.assign(project.actors[0], { active: false, x: 330, y: 245, physics: "없음" });
        await host.write("", "", `import json


def 시작했을_때():
    원형 = 객체_가져오기("고양이")

    for 횟수 in range(3):
        가로, 세로 = 원형.위치_가져오기()
        원형.위치_정하기(가로 - 45, 세로)
        복사본 = 원형.복제하기()

    복사본.위치_정하기((100, 50))
    print("POSITIONS", json.dumps([원형.위치_가져오기(), 복사본.위치_가져오기()]))
`, project);
        await host.run();
        assert.equal((await host.done()).status, "completed", host.text());
        assert.deepEqual(readMarker(host, "POSITIONS"), [[195, 245], [100, 50]]);
        assert.equal(host.sprite().active, false);
        assertPosition([host.sprite().x, host.sprite().y], 195, 245);
        const copies = host.state.scene.sprites.filter(sprite => sprite.active && sprite.label.startsWith("고양이"));
        assert.deepEqual(copies.map(sprite => [sprite.x, sprite.y]), [[285, 245], [240, 245], [100, 50]]);
    } finally { await host.close(); }
});

test("target moves use speed, keep direction and finish before following statements", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        Object.assign(project.actors[0], { physics: "없음", x: -200, y: -100, heading: 37, speed: 0.5 });
        Object.assign(project.actors[1], { physics: "없음", x: -200, y: 100, heading: 217, speed: 1 });
        await host.write(`import json


def 시작했을_때():
    print("CAT_STARTED")
    위치로_가기((200, -100))
    print("CAT_FINISHED", json.dumps([위치_가져오기(), 방향_가져오기()]))
`, `import json


def 시작했을_때():
    print("CAR_STARTED")
    위치로_가기(200, 100)
    print("CAR_FINISHED", json.dumps([위치_가져오기(), 방향_가져오기()]))
`, "", project);
        await host.run();
        await host.wait(() => host.sprite()?.x > -190 && host.sprite("자동차")?.x > -180, "both target moves begin");
        const cat = host.sprite();
        const car = host.sprite("자동차");
        assert.ok(cat.x < 190 && car.x < 190, "Both moves must pass through intermediate positions");
        assert.ok(Math.abs((car.x + 200) - 2 * (cat.x + 200)) < 20,
            `Speed multipliers must affect progression: cat=${cat.x}, car=${car.x}`);
        assert.equal(cat.heading, 37);
        assert.equal(car.heading, 217);
        assert.doesNotMatch(host.text(), /CAT_FINISHED|CAR_FINISHED/);

        await host.wait(() => host.text().includes("CAR_FINISHED"), "faster actor completes first");
        assert.doesNotMatch(host.text(), /CAT_FINISHED/);
        const carFinished = readMarker(host, "CAR_FINISHED");
        assertPosition(carFinished[0], 200, 100);
        assert.equal(carFinished[1], 217);

        assert.equal((await host.done()).status, "completed", host.text());
        const catFinished = readMarker(host, "CAT_FINISHED");
        assertPosition(catFinished[0], 200, -100);
        assert.equal(catFinished[1], 37);
        assert.ok(host.text().indexOf("CAR_FINISHED") < host.text().indexOf("CAT_FINISHED"));
    } finally { await host.close(); }
});

test("updates retarget a moving actor without accumulating trips or overshooting", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        Object.assign(project.actors[0], { physics: "없음", heading: 37, speed: 0.5 });
        project.actors[1].physics = "없음";
        await host.write(`차 = 객체_가져오기("자동차")


def 업데이트될_때():
    위치로_가기(차.위치_가져오기())
`, `def 키_누름(키):
    위치_정하기(-100, 40)
`, "", project);
        await host.run();
        await host.wait(() => host.sprite()?.x > -80, "initial approach");
        await host.input("keydown", { key: "a" });
        await host.input("keyup", { key: "a" });
        await host.wait(() => host.sprite()?.y > 5, "new target");
        assert.ok(host.sprite().x < 0, "The previous leg must not run to completion");
        await host.wait(() => host.sprite()?.y >= 39.999, "target reached");
        await pause(150);
        assertPosition([host.sprite().x, host.sprite().y], -100, 40);
        assert.equal(host.sprite().heading, 37);
    } finally { await host.close(); }
});

test("an update can look at and approach the same position query at the actor speed", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        Object.assign(project.actors[0], { physics: "없음", x: 200, y: 100, speed: 0.5 });
        Object.assign(project.actors[1], { physics: "없음", x: -200, y: 100 });
        await host.write(`import json
import time

전역.시작_시각 = None


def 업데이트될_때():
    차_위치 = 위치_가져오기("자동차")
    바라보기(차_위치)
    위치로_가기(차_위치)

    if 전역.시작_시각 is None:
        전역.시작_시각 = time.perf_counter()
    elif 위치_가져오기()[0] < -50:
        print("APPROACH", json.dumps([위치_가져오기(), 방향_가져오기(), time.perf_counter() - 전역.시작_시각]))
        멈추기()
`, "", "", project);
        await host.run();
        assert.equal((await host.done(6000)).status, "completed", host.text());
        const [position, heading, seconds] = readMarker(host, "APPROACH");
        assert.ok(Math.abs(position[1] - 100) < 0.001);
        assert.equal(heading, 180);
        const rate = (200 - position[0]) / seconds;
        assert.ok(rate > 85 && rate < 115, `Expected about 100 units per second, got ${rate}`);
    } finally { await host.close(); }
});

test("arriving at a watched position keeps the last heading despite rounding residue", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        Object.assign(project.actors[0], { physics: "충돌만", x: 50.7, y: 33.1, speed: 1 });
        project.actors[1].visible = false;
        await host.write(`import json

전역.도착_횟수 = 0


def 업데이트될_때():
    목표 = (-12.3, 7.7)
    바라보기(목표)
    위치로_가기(목표)
    가로, 세로 = 위치_가져오기()

    if abs(가로 + 12.3) < 0.001 and abs(세로 - 7.7) < 0.001:
        전역.도착_횟수 += 1
    if 전역.도착_횟수 == 20:
        print("ARRIVED", json.dumps([위치_가져오기(), 방향_가져오기()]))
        멈추기()
`, "", "", project);
        await host.run();
        assert.equal((await host.done(6000)).status, "completed", host.text());
        const [position, heading] = readMarker(host, "ARRIVED");
        assertPosition(position, -12.3, 7.7);
        assert.ok(Math.abs(heading - 201.96) < 0.1, `Expected the approach heading, got ${heading}`);
        assert.equal(host.sprite().flipVertical, true);
    } finally { await host.close(); }
});

test("explicit wait in an update completes consecutive trips in order", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].physics = "없음";
        await host.write(`import json


def 업데이트될_때():
    위치로_가기(-100, 40, 기다리기=True)
    print("TOP", json.dumps(위치_가져오기()))
    위치로_가기((-100, -40), 기다리기=True)
    print("BOTTOM", json.dumps(위치_가져오기()))
    멈추기()
`, "", "", project);
        await host.run();
        assert.equal((await host.done()).status, "completed", host.text());
        assertPosition(readMarker(host, "TOP"), -100, 40);
        assertPosition(readMarker(host, "BOTTOM"), -100, -40);
    } finally { await host.close(); }
});

test("nonblocking start runs its next line and finishes only after movement", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].physics = "없음";
        await host.write(`import json


def 시작했을_때():
    위치로_가기(-100, 70, 기다리기=False)
    print("IMMEDIATE", json.dumps(위치_가져오기()))
`, "", "", project);
        await host.run();
        assert.equal((await host.done()).status, "completed", host.text());
        assertPosition(readMarker(host, "IMMEDIATE"), -100, 0);
        assertPosition([host.sprite().x, host.sprite().y], -100, 70);
    } finally { await host.close(); }
});

test("target motion cancels on deactivation while another actor finishes its blocked travel", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        Object.assign(project.actors[0], { physics: "없음", x: -200, y: -100, heading: 37 });
        Object.assign(project.actors[1], {
            kind: "ball", scale: 0.5, physics: "충돌만", x: 300, y: 100, heading: 90, speed: 1,
        });
        await host.write(`def 시작했을_때():
    위치로_가기((350, -100))
    print("CANCELLED_MOVE_REACHED_END")


def 키_누름(키):
    if 키 == "q":
        활성화_상태_설정하기(False)


def 비활성화됐을_때():
    print("CAT_STOPPED")
`, `import json
import time


def 시작했을_때():
    시작_시각 = time.perf_counter()
    위치로_가기(600, 100)
    print("BLOCKED_FINISHED", json.dumps([위치_가져오기(), 방향_가져오기(), time.perf_counter() - 시작_시각]))
    멈추기()


def 닿았을_때(상대):
    if 상대 == "오른쪽_벽":
        print("CAR_WALL_ENTER", json.dumps(위치_가져오기()))
`, "", project);
        await host.run();
        await host.wait(() => host.sprite()?.x > -180, "cancellable target move begins");
        await host.input("keydown", { key: "q" });
        await host.input("keyup", { key: "q" });
        await host.wait(() => host.text().includes("CAT_STOPPED"), "target move is stopped");
        const stoppedX = host.sprite().x;
        assert.ok(stoppedX < 300, "Stopping must not teleport to the target");

        await host.wait(() => host.text().includes("CAR_WALL_ENTER"), "other actor touches the right wall");
        assert.doesNotMatch(host.text(), /BLOCKED_FINISHED/);
        const [blockedX] = readMarker(host, "CAR_WALL_ENTER");
        assert.ok(blockedX > 383 && blockedX < 385, `Expected a wall contact near x=384, got ${blockedX}`);
        await pause(200);
        assert.ok(Math.abs(host.sprite().x - stoppedX) < 0.001, "Stopped target motion must stay cancelled");
        assert.ok(Math.abs(host.sprite("자동차").x - blockedX) < 2, "The wall must block movement");
        assert.doesNotMatch(host.text(), /CANCELLED_MOVE_REACHED_END|BLOCKED_FINISHED/);

        assert.equal((await host.done()).status, "completed", host.text());
        assert.doesNotMatch(host.text(), /CANCELLED_MOVE_REACHED_END/);
        const finished = readMarker(host, "BLOCKED_FINISHED");
        assert.ok(finished[0][0] > 375 && finished[0][0] < 390, "Completion must preserve the blocked position");
        assert.ok(Math.abs(finished[0][1] - 100) < 0.001);
        assert.equal(finished[1], 90);
        assert.ok(finished[2] >= 1.35, `Expected the 1.5 second travel duration, got ${finished[2]}`);
    } finally { await host.close(); }
});
