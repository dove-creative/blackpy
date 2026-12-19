import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { defaultProject, TestHost, pause } from "./TestHost.mjs";

const backgroundPixels = [255, 0, 0, 255, 0, 255, 0, 255];
const spritePixels = [255, 255, 255, 255];

function raster(manifest, asset, pixels = asset.kind === "background" ? backgroundPixels : spritePixels) {
    return {
        shape: { preparationId: manifest.preparationId, key: asset.key, width: pixels.length / 4, height: 1,
            minX: -.5, minY: -.5, maxX: .5, maxY: .5 },
        pixels,
    };
}

async function upload(host, { shape, pixels }) {
    const response = await fetch(`${host.address}/api/color-assets/upload?${new URLSearchParams(shape)}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Playground-Token": host.token },
        body: Uint8Array.from(pixels), signal: AbortSignal.timeout(15000),
    },);
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
}

function reuse(host, { shape, pixels }) {
    const digest = createHash("sha256").update(Uint8Array.from(pixels)).digest("hex");
    return host.request("/api/color-assets/reuse", { ...shape, digest });
}

async function prepare(host) {
    const response = await host.request("/api/color-assets/prepare");
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const manifest = response.body;
    for (const asset of manifest.assets) {
        const result = await upload(host, raster(manifest, asset));
        assert.equal(result.status, 200, JSON.stringify(result.body));
    }
    return manifest;
}

async function startPrepared(host, manifest, action = "/api/run") {
    const result = await host.request(action, { preparationId: manifest.preparationId });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    await host.wait(() => host.state?.runId === result.body.runId, "prepared run snapshot");
    assert.equal(host.state.preparationId, manifest.preparationId);
}

test("color lookup follows applied movement and updates run without browser frame messages", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].x = -300;
        project.actors[0].physics = "없음";
        project.actors[1].visible = false;
        await host.write(`검사_수 = 0
def 업데이트될_때():
    global 검사_수
    검사_수 += 1
    위치_정하기(-300, 0)
    print("LEFT", 닿은_색들_가져오기())
    위치_정하기(300, 0)
    print("RIGHT", 닿은_색들_가져오기())
    if 검사_수 == 3:
        멈추기()
`, "", "", project);
        await startPrepared(host, await prepare(host));
        const result = await host.done();
        assert.equal(result.status, "completed", host.text());
        assert.equal((host.text().match(/LEFT \['#FF0000'\]/g) || []).length, 3, host.text());
        assert.equal((host.text().match(/RIGHT \['#00FF00'\]/g) || []).length, 3, host.text());
    } finally { await host.close(); }
});

test("single-flight update keeps rate through waits and removes it when condition becomes false", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].physics = "없음";
        project.actors[1].visible = false;
        await host.write(`반복_수 = 0
def 업데이트될_때():
    global 반복_수
    반복_수 += 1
    print("UPDATE", 반복_수)
    if 반복_수 == 1:
        앞으로(0.5)
        기다리기(0.3)
    elif 반복_수 == 2:
        print("POSITION", 위치_가져오기())

def 키_누름(키):
    print("KEY", 키)
`, "", "", project);
        await host.run();
        await host.wait(() => host.text().includes("UPDATE 1"), "first update");
        await host.input("keydown", { key: "a" });
        await host.wait(() => host.text().includes("KEY a"), "key while update waits");
        assert.ok(!host.text().includes("UPDATE 2"), host.text());
        await host.wait(() => host.text().includes("UPDATE 3"), "next updates");
        const stoppedX = host.sprite().x;
        assert.ok(stoppedX > -85 && stoppedX < -45, `movement during wait: ${stoppedX}`);
        await pause(150);
        assert.ok(Math.abs(host.sprite().x - stoppedX) < 2, "false condition must release update rate");
        await host.input("keyup", { key: "a" });
        await host.stop();
    } finally { await host.close(); }
});

test("prepared sources and image bytes stay frozen and stale preparation cannot start", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.background.image = "stage.svg";
        const originalImage = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>';
        await writeFile(path.join(host.workspace, "stage.svg"), originalImage);
        await host.write('def 시작했을_때():\n    print("FROZEN SOURCE")\n', "", "", project);
        const stale = (await host.request("/api/color-assets/prepare")).body;
        const manifest = await prepare(host);
        assert.equal((await host.request("/api/run", { preparationId: stale.preparationId })).status, 409);
        await writeFile(path.join(host.workspace, "stage.svg"), originalImage.replace("red", "blue"));
        await writeFile(path.join(host.workspace, "고양이.py"), 'raise RuntimeError("CHANGED SOURCE")');
        await startPrepared(host, manifest);
        assert.equal((await host.done()).status, "completed", host.text());
        assert.match(host.text(), /FROZEN SOURCE/);
        const image = await fetch(`${host.address}/api/color-assets/image?preparationId=${manifest.preparationId}&name=stage.svg`, {
            headers: { "X-Playground-Token": host.token },
        });
        assert.equal(image.status, 200);
        assert.equal(await image.text(), originalImage);
        assert.equal((await host.request("/api/run", { preparationId: manifest.preparationId })).status, 409);
    } finally { await host.close(); }
});

test("later preparations reuse identical rasters of the previous run and upload changed ones", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].physics = "없음";
        project.actors[1].visible = false;
        await host.write(`def 시작했을_때():
    위치_정하기(-300, 0)
    print("LEFT", 닿은_색들_가져오기())
`, "", "", project);
        const fresh = (await host.request("/api/color-assets/prepare")).body;
        const unknown = await reuse(host, raster(fresh, fresh.assets[0]));
        assert.equal(unknown.status, 200, JSON.stringify(unknown.body));
        assert.equal(unknown.body.reused, false);
        const first = await prepare(host);
        await startPrepared(host, first);
        assert.equal((await host.done()).status, "completed", host.text());

        const second = (await host.request("/api/color-assets/prepare")).body;
        const changed = second.assets.find(asset => asset.key === "background:plain");
        const repainted = raster(second, changed, [0, 0, 255, 255, 0, 255, 0, 255]);
        assert.equal((await reuse(host, repainted)).body.reused, false);
        const moved = raster(second, changed);
        moved.shape.maxX = .6;
        assert.equal((await reuse(host, moved)).body.reused, false);
        assert.equal((await upload(host, repainted)).status, 200);
        for (const asset of second.assets.filter(asset => asset !== changed)) {
            const result = await reuse(host, raster(second, asset));
            assert.equal(result.status, 200, JSON.stringify(result.body));
            assert.equal(result.body.reused, true, asset.key);
        }
        assert.equal((await reuse(host, raster(first, first.assets[0]))).status, 409);
        await startPrepared(host, second);
        assert.equal((await host.done()).status, "completed", host.text());
        assert.match(host.text(), /LEFT \['#0000FF'\]/);
    } finally { await host.close(); }
});

test("unprepared color lookup fails clearly and incomplete upload never starts Python", async () => {
    const host = await new TestHost().open();
    try {
        await host.write('def 시작했을_때():\n    print(닿은_색들_가져오기())\n');
        const manifest = (await host.request("/api/color-assets/prepare")).body;
        assert.equal((await host.request("/api/run", { preparationId: manifest.preparationId })).status, 409);
        await host.run();
        assert.equal((await host.done()).status, "error");
        assert.match(host.text(), /색 판정용 그림이 준비되지/);
    } finally { await host.close(); }
});

test("object getter uses current names and wall names after teleport", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].trigger = true;
        project.actors[1].trigger = true;
        await host.write(`def 시작했을_때():
    대상 = 객체_가져오기("자동차")
    대상.이름_바꾸기()
    위치_정하기(150, 0)
    print("OBJECT", 닿은_객체들_가져오기())
    위치_정하기(357, 0)
    print("WALL", 닿은_객체들_가져오기())
` , 'def 이름_바꾸기():\n    이름_정하기("새 자동차")\n', "", project);
        await host.run();
        assert.equal((await host.done()).status, "completed", host.text());
        assert.match(host.text(), /OBJECT \['새 자동차'\]/);
        assert.match(host.text(), /WALL \['오른쪽_벽'\]/);
    } finally { await host.close(); }
});

test("update rates and callbacks follow deactivation, cloning, deletion and restart", async () => {
    const host = await new TestHost().open();
    try {
        const project = defaultProject();
        project.actors[0].physics = "없음";
        project.actors[1].visible = false;
        await host.write(`def 업데이트될_때():
    앞으로(0.25)
    기다리기(0.12)

def 끝내기():
    멈추기()
`, "", `복사 = None
def 키_누름(키):
    global 복사
    대상 = 객체_가져오기("고양이")
    if 키 == "d":
        대상.활성화_상태_설정하기(False)
    elif 키 == "e":
        대상.활성화_상태_설정하기(True)
    elif 키 == "c":
        복사 = 대상.복제하기()
    elif 키 == "x":
        복사.삭제하기()
    elif 키 == "s":
        대상.끝내기()
`, project);
        const press = async key => {
            await host.input("keydown", { key });
            await host.input("keyup", { key });
        };
        await host.run();
        await host.wait(() => host.sprite()?.x > -95, "initial update movement");
        await press("d");
        await host.wait(() => host.sprite()?.active === false, "update deactivation");
        const disabledX = host.sprite().x;
        await pause(180);
        assert.ok(Math.abs(host.sprite().x - disabledX) < .01, "inactive update rate remains stopped");
        await press("e");
        await host.wait(() => host.sprite()?.active === true && host.sprite().x > disabledX + 3,
            "reactivated update movement");
        await press("c");
        await host.wait(() => host.state.scene.sprites.length === 3, "new clone");
        const clone = host.state.scene.sprites.find(sprite => sprite.id === "clone-1");
        assert.equal(clone.label, "고양이");
        const cloneX = clone.x;
        await host.wait(() => host.state.scene.sprites.find(sprite => sprite.id === clone.id)?.x > cloneX + 3,
            "clone owns its update callback");
        await press("x");
        await host.wait(() => !host.state.scene.sprites.some(sprite => sprite.id === clone.id), "clone deletion");
        await press("s");
        await pause(100);
        const stoppedX = host.sprite().x;
        await pause(180);
        assert.ok(Math.abs(host.sprite().x - stoppedX) < .01, "stopped update rate remains stopped");
        await host.run("/api/restart");
        await host.wait(() => host.sprite()?.x > -98 && host.sprite().x < -85, "fresh update after restart");
        assert.equal(host.state.scene.sprites.length, 2);
        assert.equal(host.state.status, "running", host.text());
    } finally { await host.close(); }
});
