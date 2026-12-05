import assert from "node:assert/strict";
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
const projectAt = (x, y, physics = "충돌만") => {
    const project = defaultProject();
    Object.assign(project.actors[0], { kind: "ball", x, y, physics, gravity: 0 });
    Object.assign(project.actors[1], { active: false, physics: "없음" });
    return project;
};

test("wall contact reflects the remaining finite move with the ordinary contact callback", async () => {
    await host.write(`
def 시작했을_때():
    앞으로(200)
    print("FINISHED", 위치_가져오기()[0], 방향_가져오기())

def 닿았을_때(상대):
    print("ENTER", 상대)
    if 상대 in ["왼쪽_벽", "오른쪽_벽"]:
        뒤집기("가로")
    elif 상대 in ["위쪽_벽", "아래쪽_벽"]:
        뒤집기("세로")

def 닿는_중_종료(상대):
    print("EXIT", 상대)
`, "", "", projectAt(300, 0));
    await host.run();
    await host.wait(() => host.text().includes("FINISHED"), "reflected move finishes");
    assert.equal(count("ENTER 오른쪽_벽"), 1);
    await host.wait(() => count("EXIT 오른쪽_벽") === 1, "wall exit after reflection");
    assert.equal(host.sprite().heading, 180);
    assert.ok(host.sprite().x > 190 && host.sprite().x < 290, JSON.stringify(host.sprite()));
    assert.equal(host.state.error, null);
});

test("a corner reports each wall once, lists both while touching and emits scalar exits", async () => {
    await host.write(`
def 닿았을_때(상대):
    print("ENTER", 상대)

def 닿는_중(상대_리스트):
    if "오른쪽_벽" in 상대_리스트 and "위쪽_벽" in 닿은_객체_리스트_가져오기():
        print("BOTH")

def 닿는_중_종료(상대):
    print("EXIT", 상대)

def 키_누름(키):
    위치_정하기((0, 0))
`, "", "", projectAt(368, 268));
    await host.run();
    await host.wait(() => count("BOTH") >= 3, "both corner contacts in held lists");
    await pause(150);
    assert.equal(count("ENTER 오른쪽_벽"), 1);
    assert.equal(count("ENTER 위쪽_벽"), 1);
    await press("r");
    await host.wait(() => count("EXIT 오른쪽_벽") === 1 && count("EXIT 위쪽_벽") === 1, "corner exits");
    assert.equal(host.state.error, null);
});

test("visual-only reflection preserves motion while the default reflects physical velocity", async () => {
    await host.write(`
def 시작했을_때():
    힘_작용하기(0, 2)

def 키_누름(키):
    if 키 == "f":
        뒤집기("가로", 옵션="모양만")
        print("VISUAL", 방향_가져오기())
    elif 키 == "p":
        뒤집기("가로")
        print("PHYSICAL", 방향_가져오기())
`, "", "", projectAt(-140, 0, "물리"));
    await host.run();
    await host.wait(() => host.sprite()?.x > -120, "physical movement starts");
    await press("f");
    await host.wait(() => /^VISUAL 0(?:\.0)?$/m.test(host.text()), "visual flip keeps heading");
    const visual = { ...host.sprite() };
    await pause(180);
    assert.ok(host.sprite().x > visual.x + 20, "visual flip must keep physical velocity");
    assert.equal(host.sprite().heading, 0);
    assert.ok(host.sprite().drawingHeadingOffset !== 0 || host.sprite().flipHorizontal
        || host.sprite().flipVertical, "visual transformation reaches the renderer");
    await press("p");
    await host.wait(() => host.sprite().heading === 180, "physical flip updates heading");
    const reflectedX = host.sprite().x;
    await pause(180);
    assert.ok(host.sprite().x < reflectedX - 20, "physical flip must reverse physical velocity");
    assert.equal(host.state.error, null);
});

test("a dynamic body bounces from a wall instead of losing its incoming velocity", async () => {
    await host.write(`
def 시작했을_때():
    힘_작용하기(0, 3)

def 닿았을_때(상대):
    if 상대 == "오른쪽_벽":
        뒤집기("가로")
        print("BOUNCED")
`, "", "", projectAt(280, 0, "물리"));
    await host.run();
    await host.wait(() => count("BOUNCED") === 1, "dynamic wall hit");
    await host.wait(() => host.sprite().x < 280, "physical velocity moves away from wall");
    assert.equal(host.sprite().heading, 180);
    assert.equal(count("BOUNCED"), 1);
    assert.equal(host.state.error, null);
});
