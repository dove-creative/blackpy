import assert from "node:assert/strict";
import { test } from "node:test";
import { TestHost, defaultProject } from "./TestHost.mjs";

test("state functions, ordinary names and picture effects survive the real host boundary", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].physics = "없음";
        await host.write(`위치 = "일반 변수"
def 시작했을_때():
    크기 = 99
    print("VARIABLE", 위치, 크기, 크기_가져오기())
    위치_정하기(20, 30)
    색_정하기("#FF8080")
    불투명도_정하기(0.5)
    색조_정하기(120)
    도장_찍기()
    print("STATE", 위치_가져오기(), 색_가져오기(), 불투명도_가져오기(), 색조_가져오기())
    색_정하기("#FFFFFF")
    print("RUNNING", 실행_여부_가져오기(), 객체_가져오기("고양이").활성화_상태_가져오기())
`, "", "", project);
        await host.run();
        const result = await host.done();
        assert.equal(result.status, "completed", host.text());
        assert.match(host.text(), /VARIABLE 일반 변수 99 1.0/);
        assert.match(host.text(), /STATE \(20.0, 30.0\) #FF8080 0.5 120.0/);
        assert.match(host.text(), /RUNNING True True/);
        assert.equal(result.scene.stamps[0].tint, "#FF8080");
        assert.equal(result.scene.stamps[0].opacity, 0.5);
        assert.equal(result.scene.stamps[0].hue, 120);
        assert.equal(host.sprite().tint, "#FFFFFF");
        assert.equal(host.sprite().opacity, 0.5);
        assert.equal(host.sprite().hue, 120);
        await host.write('def 시작했을_때():\n    print(크기)\n');
        await host.run("/api/restart");
        assert.equal((await host.done()).status, "error");
        assert.match(host.text(), /NameError/);
    } finally { await host.close(); }
});
