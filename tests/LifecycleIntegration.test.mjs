import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { TestHost, defaultProject, pause } from "./TestHost.mjs";

const host = new TestHost();
before(async () => { await host.open(); });
beforeEach(async () => { await host.stop(); });
after(async () => { await host.close(); });

const press = async key => {
    await host.input("keydown", { key });
    await host.input("keyup", { key });
};
const count = text => host.text().split("\n").filter(line => line === text).length;
const near = (first, second) => Math.abs(first - second) < .01;
const clone = () => host.sprite("새물고기");

test("background startup creates the first fish without rerunning shared initialization", async () => {
    const project = defaultProject();
    Object.assign(project.actors[0], { name: "물고기", active: false, physics: "없음" });
    Object.assign(project.actors[1], { active: false, physics: "없음" });
    await host.write(`
_ = print("INITIALIZED")

def 시작했을_때():
    이름_정하기("새물고기")
    print("FIRST_START")

def 활성화됐을_때():
    print("ACTIVATED")

def 방송_받았을_때(방송):
    말하기(방송, 시간=None)
`, "", `
def 시작했을_때():
    물고기 = 객체_가져오기("물고기")
    물고기.복제하기()
    기다리기(0.1)
    방송하기("준비 완료")
`, project);
    await host.run();
    await host.wait(() => clone()?.speech === "준비 완료", "first startup clone receives broadcast");
    assert.equal(count("INITIALIZED"), 1);
    assert.equal(count("FIRST_START"), 1);
    assert.equal(count("ACTIVATED"), 1);
    assert.equal(host.sprite("물고기").visible, false);
    assert.equal(host.state.scene.sprites.length, 3);
    assert.equal(host.state.error, null);
});

test("inactive prototypes clone, broadcast, reactivate and delete through object references", async () => {
    const project = defaultProject();
    Object.assign(project.actors[0], {
        name: "물고기", active: false, x: 0, y: 0, physics: "없음", image: "물고기.svg",
    });
    Object.assign(project.actors[1], { active: false, physics: "없음" });
    await writeFile(path.join(host.workspace, "물고기.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 86 96"><rect width="86" height="96" fill="orange"/></svg>');
    await host.write(`
def 시작했을_때():
    이름_정하기("새물고기")
    print("START")

def 활성화됐을_때():
    print("ON")

def 비활성화됐을_때():
    print("OFF")

def 삭제됐을_때():
    print("DELETED")

def 방송_받았을_때(방송):
    print("FISH", 방송)

def 자신_클릭():
    print("FISH_CLICK")

def 키_누름(키):
    if 키 == "m":
        앞으로(200)
        print("MOTION_FINISHED")
`, "", `
복사본 = None

def 시작했을_때():
    print("PROTOTYPE", 객체_가져오기("물고기").활성화_상태_가져오기())

def 키_누름(키):
    global 복사본
    if 키 == "c":
        복사본 = 객체_가져오기("물고기").복제하기()
    elif 키 == "d":
        복사본.활성화_상태_설정하기(False)
    elif 키 == "e":
        복사본.활성화_상태_설정하기(True)
    elif 키 == "x":
        복사본.삭제하기()
    elif 키 == "b":
        방송하기("성공")
        print("SENT")

def 방송_받았을_때(방송):
    print("BACKGROUND", 방송)

def 자신_클릭():
    print("BACKGROUND_CLICK")
`, project);
    await host.run();
    await host.wait(() => count("PROTOTYPE False") === 1, "inactive prototype is addressable");
    assert.equal(count("START"), 0);
    assert.equal(host.sprite("물고기").visible, false);

    await press("c");
    await host.wait(() => clone()?.visible && count("START") === 1 && count("ON") === 1,
        "active clone starts once");
    assert.equal(host.state.scene.sprites.length, 3);
    assert.equal(clone().image, "물고기.svg");
    assert.equal(host.sprite("물고기").visible, false);
    const firstIdentity = clone().id;

    await press("b");
    await host.wait(() => count("FISH 성공") === 1 && count("BACKGROUND 성공") === 1 && count("SENT") === 1,
        "broadcast reaches sender and active clone");
    await host.input("pointerdown", { button: "왼쪽", x: 0, y: 0 });
    await host.input("pointerup", { button: "왼쪽", x: 0, y: 0 });
    await host.wait(() => count("FISH_CLICK") === 1, "clone receives pointer events");

    await press("m");
    await host.wait(() => clone()?.x > 20, "clone motion started");
    await press("d");
    await host.wait(() => !clone()?.visible && count("OFF") === 1, "disabled clone is hidden");
    const disabledX = clone().x;
    await press("b");
    await host.input("pointerdown", { button: "왼쪽", x: disabledX, y: 0 });
    await host.input("pointerup", { button: "왼쪽", x: disabledX, y: 0 });
    await host.wait(() => count("BACKGROUND 성공") === 2 && count("BACKGROUND_CLICK") === 1,
        "inactive clone ignores broadcasts and hit testing");
    await pause(250);
    assert.ok(near(clone().x, disabledX));
    assert.equal(count("FISH 성공"), 1);
    assert.equal(count("MOTION_FINISHED"), 0);

    await press("e");
    await host.wait(() => clone()?.visible && count("ON") === 2, "reactivation");
    assert.equal(count("START"), 1);
    await press("m");
    await host.wait(() => clone()?.x > disabledX + 20, "reactivated clone can start new motion");
    await press("x");
    await host.wait(() => !clone() && count("DELETED") === 1, "active clone deleted");
    assert.equal(count("OFF"), 2);
    assert.ok(host.text().lastIndexOf("OFF") < host.text().indexOf("DELETED"));
    assert.equal(host.state.scene.sprites.length, 2);
    assert.equal(host.state.error, null);

    await press("c");
    await host.wait(() => clone()?.visible && count("START") === 2, "prototype remains reusable");
    assert.notEqual(clone().id, firstIdentity);
    await host.run("/api/restart");
    await host.wait(() => count("PROTOTYPE False") === 1, "fresh run");
    assert.equal(host.state.scene.sprites.length, 2);
    assert.equal(count("START"), 0);
    assert.equal(host.state.error, null);
});

test("clones participate in real physics contacts and can delete during movement", async () => {
    const project = defaultProject();
    Object.assign(project.actors[0], {
        name: "물고기", active: false, kind: "ball", x: -140, y: 0,
        physics: "물리", gravity: 0, trigger: true,
    });
    Object.assign(project.actors[1], {
        name: "상어", kind: "ball", x: 80, y: 0, physics: "충돌만", trigger: true,
    });
    await host.write(`
def 시작했을_때():
    힘_작용하기(0, 3)
    기다리기(5)
    print("STALE_WORK")

def 닿았을_때(상대):
    if 상대 == "상어":
        print("EATEN")
        삭제하기()
        print("AFTER_DELETE")

def 삭제됐을_때():
    print("REMOVED")
`, `
def 닿는_중_종료(상대):
    print("CONTACT_EXIT")
`, `
def 키_누름(키):
    if 키 == "c":
        객체_가져오기("물고기").복제하기()
`, project);
    await host.run();
    await host.wait(() => host.state.scene.sprites.length === 2, "prototype scene ready");
    for (let index = 1; index <= 3; index++) {
        await press("c");
        await host.wait(() => count("EATEN") === index && count("REMOVED") === index
            && host.state.scene.sprites.length === 2, "physics clone consumed " + index);
        await host.wait(() => count("CONTACT_EXIT") === index, "retained actor receives contact exit");
    }
    assert.doesNotMatch(host.text(), /STALE_WORK|AFTER_DELETE/);
    assert.equal(host.state.error, null);
    assert.equal(host.sprite("물고기").visible, false);
    assert.equal(host.sprite("상어").visible, true);
});

test("actors sharing one file keep their own variables and report the file type", async () => {
    const project = defaultProject();
    Object.assign(project.actors[0], { name: "초밥", tag: "연어", physics: "없음" });
    Object.assign(project.actors[1], { name: "초밥", tag: "새우", file: "고양이.py", physics: "없음" });
    await host.write(`
자신.집음 = False

def 시작했을_때():
    print("TYPE", 이름_가져오기(), 태그_가져오기(), 타입_가져오기(), 타입_가져오기("왼쪽_벽"), 자신.집음)

def 자신_클릭():
    if 자신.집음 == False:
        새_초밥 = 복제하기()
        새_초밥.집음 = True
`, "", `
def 시작했을_때():
    print("BACKGROUND", 타입_가져오기(), 타입_가져오기("초밥"), 객체_가져오기("초밥", 태그="새우").태그_가져오기())
`, project);
    await host.run();
    await host.wait(() => count("BACKGROUND 배경 고양이 새우") === 1 && count("TYPE 초밥 새우 고양이 벽 False") === 1,
        "shared file startup");
    assert.equal(count("TYPE 초밥 연어 고양이 벽 False"), 1);
    await host.input("pointerdown", { button: "왼쪽", x: 150, y: 0 });
    await host.input("pointerup", { button: "왼쪽", x: 150, y: 0 });
    await host.wait(() => count("TYPE 초밥 새우 고양이 벽 True") === 1, "clone of a shared file actor");
    await host.wait(() => host.state.scene.sprites.some(sprite => sprite.id === "clone-1"), "clone in the scene");
    assert.ok(host.state.scene.sprites.every(sprite => sprite.label === "초밥"));
    assert.equal(new Set(host.state.scene.sprites.map(sprite => sprite.id)).size, 3);
    assert.equal(host.state.scene.sprites.length, 3);
    assert.equal(host.state.error, null);
});
