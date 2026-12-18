import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { TestHost, defaultProject, pause } from "./TestHost.mjs";

const host = new TestHost();
before(async () => { await host.open(); });
beforeEach(async () => { await host.stop(); });
after(async () => { await host.close(); });

test("display binding persists, follows two actors, and is locked during a run", async () => {
    const project = defaultProject();
    project.displays = [{ name: "점수판", variable: "", x: 0, y: 200 }];
    project.teacherNote = "preserve";
    const coin = 'def 자신_클릭():\n    전역.동전_수 += 1\n';
    await host.write(coin, coin, '전역.동전_수 = 0\n', project);
    const bind = variable => host.request("/api/display", { name: "점수판", variable });
    assert.equal((await host.request("/api/display", { name: "점수판", variable: "동전_수" }, "bad")).status, 401);
    assert.equal((await bind("동전_수 + 1")).status, 400);
    assert.equal((await host.request("/api/display", { name: "없음", variable: "동전_수" })).status, 404);
    assert.equal((await bind("동전_수")).status, 200);
    const saved = JSON.parse(await readFile(path.join(host.workspace, "project.json"), "utf8"));
    assert.equal(saved.displays[0].variable, "동전_수");
    assert.equal(saved.teacherNote, "preserve");
    assert.equal((await host.request("/api/project")).body.displays[0].variable, "동전_수");
    const value = () => host.state?.scene?.displays?.[0]?.text;
    await host.run();
    await host.wait(() => value() === "0", "initial display value");
    assert.equal((await bind("다른_점수")).status, 409);
    for (const [x, expected] of [[-100, "1"], [150, "2"], [-100, "3"]]) {
        await host.input("pointerdown", { button: "왼쪽", x, y: 0 });
        await host.input("pointerup", { button: "왼쪽", x, y: 0 });
        await host.wait(() => value() === expected, "both actors update the display");
    }
    await host.stop();
    await host.wait(() => host.state.status === "stopped", "stopped display");
    assert.equal(value(), "3");
    assert.equal((await bind("없는_변수")).status, 200);
    await host.run();
    await host.wait(() => value() === "—", "missing variable display");
    await host.stop();
    assert.equal((await bind("동전_수")).status, 200);
    await host.run("/api/restart");
    await host.wait(() => value() === "0", "display resets with the shared variable");
    await host.stop();
    assert.equal((await bind("")).status, 200);
    assert.equal((await host.request("/api/project")).body.displays[0].variable, "");
});

test("stage globals connect two actors and reset on restart", async () => {
    await host.write(
        'def 자신_클릭():\n    전역.점수 += 1\n    말하기(전역.점수, 시간=None)\n',
        'def 시작했을_때():\n    말하기(전역.점수, 시간=None)\n' +
        'def 자신_클릭():\n    말하기(전역.점수, 시간=None)\n',
        '전역.점수 = 0\n',
    );
    await host.run();
    await host.wait(() => host.sprite("자동차")?.speech === "0", "initial shared score");
    for (let index = 0; index < 3; index++) {
        await host.input("pointerdown", { button: "왼쪽", x: -100, y: 0 });
        await host.input("pointerup", { button: "왼쪽" });
        await host.wait(() => host.sprite()?.speech === String(index + 1), "coin click completes");
    }
    await host.input("pointerdown", { button: "왼쪽", x: 150, y: 0 });
    await host.input("pointerup", { button: "왼쪽" });
    await host.wait(() => host.sprite("자동차")?.speech === "3", "shared score is displayed");
    assert.equal(host.state.error, null);
    await host.stop();
    await host.run();
    await host.wait(() => host.sprite("자동차")?.speech === "0", "restarted shared score");
    await host.input("pointerdown", { button: "왼쪽", x: 150, y: 0 });
    await host.input("pointerup", { button: "왼쪽" });
    await host.wait(() => host.sprite("자동차")?.speech === "0", "shared score resets");
    assert.equal(host.state.error, null);
});

test("object references change only the named actor's score and reset on restart", async () => {
    await host.write(
        '자신.점수 = 0\n\ndef 점수_표시():\n    말하기(자신.점수, 시간=None)\n',
        '자신.점수 = 2\ndef 시작했을_때():\n    대상 = 객체_가져오기("고양이")\n' +
        '    대상.점수 += 자신.점수\n    대상.점수_표시()\n    print("SCORES", 대상.점수, 자신.점수, 전역.점수)\n',
        '전역.점수 = 10\n',
    );
    for (const action of ["/api/run", "/api/restart"]) {
        await host.run(action);
        await host.done();
        assert.equal(host.state.status, "completed", host.text());
        assert.equal(host.sprite().speech, "2");
        assert.match(host.text(), /SCORES 2 2 10/);
    }
});

test("a start loop moves in 0.1 steps until space is held", async () => {
    await host.write('def 시작했을_때():\n    while True:\n        앞으로(0.1)\n' +
        '        if "스페이스" in 누른_키들_가져오기():\n            break\n    말하기("문이 열립니다!", 시간=None)\n',);
    await host.run();
    await host.wait(() => host.sprite()?.x > -99.8, "bus starts moving");
    await host.input("keydown", { key: "a" });
    const movingX = host.sprite().x;
    await host.wait(() => host.sprite().x > movingX + 0.1, "other key lets the bus keep moving");
    await host.input("keydown", { key: "스페이스" });
    await host.done();
    assert.equal(host.state.status, "completed", host.text());
    assert.equal(host.sprite().speech, "문이 열립니다!");
},);

test("background ignores actor functions while actor movement and shared commands still run", async () => {
    const commonSource = 'def 시작했을_때():\n    앞으로(40)\n    왼쪽_돌기(90)\n    말하기("완료", 시간=None)\n';
    const background = 'def 시작했을_때():\n    앞으로(100)\n    오른쪽_돌기(90)\n    위치_정하기(100, 100)\n' +
        "    바라보기(90)\n    속도_변경(2)\n    크기_키우기(1)\n    크기_정하기(2)\n" +
        "    가시성_설정(False)\n    물리_설정(\"물리\")\n    무게_정하기(10)\n    힘_작용하기(90, 10)\n" +
        "    정지하기()\n    이름_정하기(\"다른 배경\")\n" + commonSource.replace("def 시작했을_때():\n", "") +
        "    기다리기(0.05)\n    객체_가져오기(\"자동차\").알리기(\"호출 완료\")\n" +
        'def 닿는_중(목록):\n    raise RuntimeError("실행되면 안 됨")\n' +
        'def 키_누름_중(키):\n    앞으로(1)\n    오른쪽_돌기(90)\n    말하기(*키)\n';
    await host.write(commonSource, 'def 알리기(내용):\n    말하기(내용, 시간=None)\n', background);
    await host.run();
    await host.wait(() => host.sprite()?.speech === "완료" && host.sprite("자동차")?.speech === "호출 완료",
        "actor movement and shared background commands complete",);
    assert.equal(host.state.error, null);
    assert.equal(host.state.scene.message, "완료");
    assert.ok(Math.abs(host.sprite().x + 60) < 0.01);
    assert.ok(Math.abs(host.sprite().heading - 90) < 0.01);
    await host.input("keydown", { key: "오른쪽" });
    await host.wait(() => host.state.scene.message === "오른쪽", "background continuous event continues");
    await host.input("keyup", { key: "오른쪽" });
    assert.ok(Math.abs(host.sprite().x + 60) < 0.01);
    assert.equal(host.state.error, null);
},);

test("held speech stays while the key is held and clears when it is released", async () => {
    const source = 'def 키_누름_중(누른_키들):\n    말하기(*누른_키들, "누르는 중")\n';
    await host.write(source, "", source);
    await host.run();
    await host.input("keydown", { key: "위" });
    await host.wait(() => host.sprite()?.speech === "위 누르는 중" &&
        host.state.scene.message === "위 누르는 중", "held speech on actor and background",);
    // The previous one-second deadline would have cleared the message by now.
    await pause(1500);
    assert.equal(host.sprite().speech, "위 누르는 중");
    assert.equal(host.state.scene.message, "위 누르는 중");
    await host.input("keyup", { key: "위" });
    await host.wait(() => host.sprite()?.speech === "" && host.state.scene.message === "",
        "held speech clears on release", 500,);
    assert.equal(host.state.error, null);
},);

test("duplicate functions warn in the console without stopping the run and clear after a fix", async () => {
    const last = 'def 시작했을_때():\n    print("LAST_EVENT")\n';
    await host.write('def 시작했을_때():\n    print("FIRST_EVENT")\n\n' + last,
        'def 시작했을_때():\n    print("OTHER_ACTOR")\n',);
    await host.run();
    const result = await host.done();
    assert.equal(result.status, "completed", host.text());
    assert.equal(result.error, null);
    assert.match(host.text(), /경고 · 고양이\.py 4번째 줄\n'시작했을_때' 함수가 1번째 줄에도 있어요/);
    assert.match(host.text(), /한 함수로 합쳐 보세요/);
    assert.doesNotMatch(host.text(), /FIRST_EVENT|자동차\.py/);
    assert.match(host.text(), /LAST_EVENT/);
    assert.match(host.text(), /OTHER_ACTOR/);
    assert.ok(result.output.every(line => line.stream === "stdout"));

    await host.write(last);
    await host.run("/api/restart");
    assert.equal((await host.done()).status, "completed");
    assert.match(host.text(), /LAST_EVENT/);
    assert.doesNotMatch(host.text(), /경고/);
},);

test("top-level commands are skipped while assignments and events run", async () => {
    await host.write("초기_설정 = 위치_정하기((40, 50))\n말하기(\"함수 밖\", 시간=None)\n앞으로(100)\nprint(\"TOP_LEVEL\")\n" +
        'def 시작했을_때():\n    print("START_RAN")\n    말하기("시작", 시간=None)\n',);
    await host.run();
    await host.wait(() => host.sprite()?.speech === "시작", "start event runs");
    assert.equal(host.state.error, null);
    assert.match(host.text(), /START_RAN/);
    assert.doesNotMatch(host.text(), /TOP_LEVEL/);
    assert.ok(Math.abs(host.sprite().x - 40) < 0.01 && Math.abs(host.sprite().y - 50) < 0.01);
},);

test("key event speech joins the pressed key with its message", async () => {
    const source = 'def 키_누름(누른_키):\n    말하기(누른_키, "키를 눌렀구나!")\n';
    await host.write(source, "", source);
    await host.run();
    for (const key of ["오른쪽", "왼쪽"]) {
        await host.input("keydown", { key });
        await host.wait(() => host.sprite()?.speech === `${key} 키를 눌렀구나!` &&
            host.state.scene.message === `${key} 키를 눌렀구나!`, "key speech on actor and background",);
        await host.input("keyup", { key });
        assert.equal(host.state.error, null);
    }
},);

test("timed speech accepts mixed values, waits for its caller and leaves other actors running", async () => {
    await host.write('def 시작했을_때():\n    말하기("점수", 3, 시간=0.5)\n    print("SPEECH_DONE")\n',
        'def 시작했을_때():\n    바라보기(0)\n    앞으로(100)\n',
        'def 시작했을_때():\n    말하기("준비", 1.5, 시간=0.25)\n',);
    await host.run();
    await host.wait(() => host.sprite()?.speech === "점수 3" && host.sprite("자동차")?.x > 155,
        "other actor moves while speech is waiting",);
    assert.doesNotMatch(host.text(), /SPEECH_DONE/);
    await host.done();
    assert.equal(host.state.status, "completed", host.text());
    assert.equal(host.sprite().speech, "");
    assert.equal(host.state.scene.message, "");
    assert.ok(Math.abs(host.sprite("자동차").x - 250) < 0.01);
    assert.match(host.text(), /SPEECH_DONE/);
},);

test("a broadcast handler can show the final speech and immediately stop the stage", async () => {
    await host.write('def 방송_받았을_때(방송):\n    말하기(방송, 기다리기=False)\n' +
        '    멈추기()\n    print("AFTER_STOP")\n', "",
        'def 시작했을_때():\n    방송하기("성공")\n    기다리기(0.5)\n    방송하기("실패")\n',);
    await host.run();
    await host.done();
    assert.equal(host.state.status, "completed", host.text());
    assert.equal(host.sprite().speech, "성공");
    assert.doesNotMatch(host.text(), /AFTER_STOP/);
},);

test("held keys combine, releasing one keeps the other moving, and release ends new calls", async () => {
    await host.write('def 키_누름(누른_키):\n    print("DOWN", 누른_키)\n' +
        "\ndef 키_누름_중(누른_키들):\n    if \"오른쪽\" in 누른_키들:\n        바라보기(0)\n" +
        "        앞으로(0.5)\n    if \"위\" in 누른_키들:\n        바라보기(90)\n        앞으로(0.5)\n" +
        "\ndef 키_누름_끝(누른_키):\n    print(\"UP\", 누른_키, 위치_가져오기()[0], 위치_가져오기()[1])\n",);
    await host.run();
    await host.wait(() => host.sprite(), "initial scene");
    await host.input("keydown", { key: "오른쪽" });
    await host.input("keydown", { key: "위" });
    await host.wait(() => host.sprite().x > -75 && host.sprite().y > 25, "both held keys moved");
    await host.input("keyup", { key: "오른쪽" });
    await host.wait(() => host.text().includes("UP 오른쪽"), "right key release");
    const rightRelease = host.text().match(/^UP 오른쪽 (\S+) (\S+)$/m);
    assert.ok(rightRelease, host.text());
    const releasedX = Number(rightRelease[1]);
    const releasedY = Number(rightRelease[2]);
    await host.wait(() => host.sprite().y > releasedY + 10, "up key continues after right release");
    assert.ok(Math.abs(host.sprite().x - releasedX) < 1e-9, "Released right key must stop horizontal movement");

    await host.input("keyup", { key: "위" });
    await host.wait(() => host.text().includes("UP 위"), "key releases");
    const upRelease = host.text().match(/^UP 위 (\S+) (\S+)$/m);
    assert.ok(upRelease, host.text());
    await host.wait(() => Math.abs(host.sprite().x - Number(upRelease[1])) < 1e-9 &&
        Math.abs(host.sprite().y - Number(upRelease[2])) < 1e-9, "released position reaches the scene",);
    const { x, y } = host.sprite();
    await pause(150);
    assert.equal(host.sprite().x, x);
    assert.equal(host.sprite().y, y);
    assert.equal(host.text().match(/DOWN 오른쪽/g)?.length, 1);
},);

test("continuous calls overlap, finish after release and do not block ordinary end events", async () => {
    await host.write('def 키_누름_중(누른_키들):\n    print("BEGIN")\n    기다리기(0.3)\n    print("END")\n' +
        '\ndef 키_누름_끝(누른_키):\n    print("RELEASE")\n',);
    await host.run();
    await host.wait(() => host.sprite(), "initial scene");
    await host.input("keydown", { key: "오른쪽" });
    await host.wait(() => (host.text().match(/BEGIN/g)?.length || 0) >= 4, "overlapping callbacks");
    assert.doesNotMatch(host.text(), /END/);
    await host.input("keyup", { key: "오른쪽" });
    await host.wait(() => host.text().includes("RELEASE"), "release event");
    await pause(400);
    const text = host.text();
    assert.equal(text.match(/BEGIN/g)?.length, text.match(/END/g)?.length);
},);

test("click ownership stays captured and background only receives empty-space presses", async () => {
    await host.write('def 자신_클릭():\n    print("CAT_DOWN")\n' +
        '\ndef 자신_클릭_중():\n    print("CAT_HELD")\n' +
        '\ndef 자신_클릭_끝():\n    print("CAT_UP")\n', "",
        'def 자신_클릭():\n    print("BACKGROUND")\n',);
    await host.run();
    await host.wait(() => host.sprite(), "initial scene");
    await host.input("pointerdown", { button: "왼쪽", x: -100 });
    await host.input("pointermove", { x: 350, y: 250 });
    await pause(80);
    await host.input("pointerup", { button: "왼쪽", x: 350, y: 250 });
    await host.wait(() => host.text().includes("CAT_UP"), "captured release");
    assert.match(host.text(), /CAT_DOWN/);
    assert.match(host.text(), /CAT_HELD/);
    assert.doesNotMatch(host.text(), /BACKGROUND/);
    await host.input("pointerdown", { button: "왼쪽", x: 350, y: 250 });
    await host.input("pointerup", { button: "왼쪽", x: 350, y: 250 });
    await host.wait(() => host.text().includes("BACKGROUND"), "background click");
},);

test("same-key callbacks are suppressed while other keys and sequential object calls proceed", async () => {
    await host.write('def 키_누름(누른_키):\n    print("KEY", 누른_키)\n' +
        '    if 누른_키 == "오른쪽" or 누른_키 == "위":\n        앞으로(60)\n' +
        '\ndef 받기(내용):\n    print("CALL", 내용)\n    기다리기(0.3)\n', "",
        "def 자신_클릭():\n    객체_가져오기(\"고양이\").받기(\"A\")\n    객체_가져오기(\"고양이\").받기(\"A\")\n    객체_가져오기(\"고양이\").받기(\"B\")\n",);
    await host.run();
    await host.wait(() => host.sprite(), "initial scene");
    for (const key of ["오른쪽", "오른쪽", "위"]) {
        await host.input("keydown", { key });
        await host.input("keyup", { key });
    }
    await host.input("pointerdown", { button: "왼쪽", x: 350, y: 250 });
    await host.input("pointerup", { button: "왼쪽", x: 350, y: 250 });
    await host.wait(() => host.text().includes("CALL B"), "sequential object calls");
    await host.wait(() => Math.abs(host.sprite()?.x - 20) < 0.1, "both relative moves finish");
    assert.equal(host.text().match(/KEY 오른쪽/g)?.length, 1);
    assert.equal(host.text().match(/KEY 위/g)?.length, 1);
    assert.equal(host.text().match(/CALL A/g)?.length, 2);
    assert.ok(Math.abs(host.sprite().x - 20) < 0.1, "Two relative moves must add 120 units");
},);

test("mouse buttons share key events and queries while self click ownership stays independent", async () => {
    const source = `import json


def 시작했을_때():
    print("MOUSE_READY", 이름_가져오기())


def 키_누름(키):
    print("MOUSE_DOWN", 이름_가져오기(), 키)


def 키_누름_중(키들):
    print("MOUSE_HELD", 이름_가져오기(), json.dumps([키들, 누른_키들_가져오기()], ensure_ascii=False))


def 키_누름_끝(키):
    print("MOUSE_UP", 이름_가져오기(), 키)


def 자신_클릭():
    print("SELF_LEFT", 이름_가져오기())


def 자신_클릭_중():
    print("SELF_HELD", 이름_가져오기())


def 자신_클릭_끝():
    print("SELF_UP", 이름_가져오기())
`;
    await host.write(source, source, source);
    await host.run();
    await host.wait(() => ["배경", "고양이", "자동차"].every(name => host.text().includes(`MOUSE_READY ${name}`)),
        "all mouse test actors finish startup",);
    const count = line => host.text().split("\n").filter(value => value === line).length;
    const held = (name, keys) => host.text().split("\n").some(line => {
        const prefix = `MOUSE_HELD ${name} `;
        if (!line.startsWith(prefix)) return false;
        const [eventKeys, queryKeys] = JSON.parse(line.slice(prefix.length));
        return JSON.stringify(eventKeys) === JSON.stringify(keys) &&
            JSON.stringify(queryKeys) === JSON.stringify(keys);
    });
    await host.input("keydown", { key: "a" });
    await host.input("pointerdown", { button: "왼쪽", x: -100 });
    await host.input("pointerdown", { button: "오른쪽", x: 150 });
    await host.input("pointerdown", { button: "왼쪽", x: 150 });
    await host.input("pointerdown", { button: "오른쪽", x: -100 });
    const keys = ["a", "마우스_오른쪽", "마우스_왼쪽"];
    await host.wait(() => ["배경", "고양이", "자동차"].every(name => held(name, keys)), "combined mouse and keyboard list");
    for (const name of ["배경", "고양이", "자동차"]) {
        for (const key of keys) assert.equal(count(`MOUSE_DOWN ${name} ${key}`), 1);
    }
    assert.equal(count("SELF_LEFT 고양이"), 1, host.text());
    assert.equal(count("SELF_LEFT 자동차"), 0);
    assert.ok(count("SELF_HELD 고양이") > 0);
    await host.input("pointerup", { button: "왼쪽", x: 350, y: 250 });
    await host.wait(() => held("고양이", ["a", "마우스_오른쪽"]) && count("SELF_UP 고양이") === 1,
        "left release keeps the right mouse key",);
    await host.input("reset");
    await host.wait(() => count("MOUSE_UP 고양이 마우스_오른쪽") === 1 && count("MOUSE_UP 고양이 a") === 1,
        "focus reset releases remaining inputs",);
    const heldCount = host.text().split("\n").filter(line => line.startsWith("MOUSE_HELD ")).length;
    await host.input("pointerup", { button: "오른쪽" });
    await host.input("reset");
    await pause(100);
    assert.equal(count("MOUSE_UP 고양이 마우스_왼쪽"), 1);
    assert.equal(count("MOUSE_UP 고양이 마우스_오른쪽"), 1);
    assert.equal(host.text().split("\n").filter(line => line.startsWith("MOUSE_HELD ")).length, heldCount);

    await host.run("/api/restart");
    await host.wait(() => ["배경", "고양이", "자동차"].every(name => host.text().includes(`MOUSE_READY ${name}`)),
        "mouse test actors restart without held inputs",);
    await pause(80);
    assert.doesNotMatch(host.text(), /MOUSE_HELD|SELF_HELD/);
    await host.input("pointerdown", { button: "오른쪽", x: 350, y: 250 });
    await host.wait(() => count("MOUSE_DOWN 배경 마우스_오른쪽") === 1 && held("고양이", ["마우스_오른쪽"]),
        "empty-space right click broadcasts the key after restart",);
    await host.input("pointerup", { button: "오른쪽" });
},);

test("contact enter, every-frame stay and exit carry the matching names", async () => {
    const project = defaultProject();
    project.actors[0].x = 0;
    project.actors[1].x = 0;
    await host.write('def 닿았을_때(상대):\n    print("ENTER", 상대)\n' +
        '\ndef 닿는_중(이름_리스트):\n    print("STAY", 이름_리스트)\n' +
        '\ndef 닿는_중_종료(상대):\n    print("EXIT", 상대)\n',
        "def 키_누름(누른_키):\n    가시성_설정(False)\n", "", project,);
    await host.run();
    await host.wait(() => (host.text().match(/STAY/g)?.length || 0) >= 3, "contact stay");
    assert.match(host.text(), /^ENTER 자동차$/m);
    await host.input("keydown", { key: "스페이스" });
    await host.wait(() => host.text().includes("EXIT"), "contact exit");
    assert.match(host.text(), /^EXIT 자동차$/m);
    assert.equal(host.text().match(/ENTER/g)?.length, 1);
    assert.equal(host.text().match(/EXIT/g)?.length, 1);
},);

test("focus reset emits releases and removes held input", async () => {
    await host.write('def 키_누름_중(누른_키들):\n    앞으로(0.5)\n' +
        "\ndef 키_누름_끝(누른_키):\n    print(\"RESET_KEY\", 위치_가져오기()[0], 위치_가져오기()[1])\n" +
        '\ndef 자신_클릭_끝():\n    print("RESET_POINTER")\n',);
    await host.run();
    await host.wait(() => host.sprite(), "initial scene");
    await host.input("pointerdown", { button: "왼쪽", x: -100 });
    await host.input("keydown", { key: "오른쪽" });
    await pause(100);
    await host.input("reset");
    await host.wait(() => host.text().includes("RESET_KEY") && host.text().includes("RESET_POINTER"), "reset releases");
    const release = host.text().match(/^RESET_KEY (\S+) (\S+)$/m);
    assert.ok(release, host.text());
    await host.wait(() => Math.abs(host.sprite().x - Number(release[1])) < 1e-9 &&
        Math.abs(host.sprite().y - Number(release[2])) < 1e-9, "reset position reaches the scene",);
    const { x, y } = host.sprite();
    await pause(150);
    assert.equal(host.sprite().x, x);
    assert.equal(host.sprite().y, y);
},);
