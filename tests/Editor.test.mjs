import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { toolRoot, wheelPath } from "./TestHost.mjs";

const pyright = path.join(toolRoot, ".cache/editor-tools/node_modules/pyright/index.js");
const copyProject = async (source, directory) => {
    await cp(source, directory, { recursive: true });
    await writeFile(path.join(directory, "pyrightconfig.json"), JSON.stringify({ stubPath: "_blackpy" }));
};
const analyze = (directory, options = {}) => {
    const result = spawnSync(process.execPath,
        [pyright, "--outputjson", "--pythonversion", "3.10",
            ...(options.python ? ["--pythonpath", options.python] : []), directory,], {
            cwd: options.cwd || directory, windowsHide: true, encoding: "utf8", timeout: 30000,
        },);
    assert.ok(result.status === 0 || result.status === 1, result.stderr || String(result.error));
    return JSON.parse(result.stdout);
};

test("installed commands work outside a workspace while ordinary diagnostics and custom stubs remain", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "BlackPy loose editor "));
    const directory = path.join(root, "학생 파일");
    const unrelated = path.join(root, "unrelated");
    const venv = path.join(root, "venv");
    const python = path.join(venv, "Scripts/python.exe");
    const source = path.join(directory, "공.py");
    const valid = "자신.점수 = 0\n전역.점수 = 0\n자신.점수 += 1\n전역.점수 += 1\n" + "def 깨지기():\n    pass\ndef 시작했을_때():\n    객체_가져오기(\"공\").깨지기()\n    물리_설정(\"물리\")\n    무게_정하기(1)\n"
        + "    힘_작용하기(90, 6)\n    정지하기()\n    말하기(\"점수\", 3, 시간=1.5)\n    print(len(\"공\"), int(\"1\"))\n"
        + "    print(누른_키들_가져오기(), 위치_가져오기(\"마우스\"))\n"
        + '    위치_정하기((1, 2))\n    위치_정하기(1, 2)\n    위치로_가기((3, 4))\n    위치로_가기(3, 4)\n'
        + '    위치로_가기((3, 4), 기다리기=False)\n    위치로_가기(3, 4, 기다리기=True)\n'
        + '    공 = 객체_가져오기("공")\n    공.위치_정하기((1, 2))\n    공.위치_정하기(3, 4)\n'
        + '    좌표: tuple[float, float] = 공.위치_가져오기()\n'
        + '    뒤집기("가로")\n    뒤집기("세로", 옵션="물리")\n    뒤집기("가로", 옵션="모양만")\n'
        + '    다음_모양으로()\n    모양_바꾸기(0)\n    도장_찍기()\n    모든_도장_지우기()\n'
        + "    방송하기(\"성공\")\n    활성화_상태_설정하기(True)\n    print(활성화_상태_가져오기())\n"
        + "    진행: bool = 실행_여부_가져오기()\n    대상_진행: bool = 객체_가져오기(\"공\").실행_여부_가져오기()\n"
        + "    복사본 = 객체_가져오기(\"공\").복제하기()\n    if 복사본 is not None:\n"
        + "        복사본.활성화_상태_설정하기(False)\n        print(복사본.활성화_상태_가져오기())\n        복사본.삭제하기()\n"
        + '    멈추기()\ndef 멈췄을_때():\n    말하기("완료", 시간=None)\n';
    const invoke = (executable, args) => execFileSync(executable, args, {
        cwd: unrelated, windowsHide: true, encoding: "utf8", timeout: 120000,
        env: { ...process.env, PYTHONUTF8: "1" },
    },);
    await mkdir(directory);
    await mkdir(unrelated);
    await writeFile(source, valid);
    invoke(process.env.PYTHON_EXE || "python", ["-m", "venv", venv]);
    const inspect = () => analyze(source, { cwd: unrelated, python });
    assert.ok(inspect().generalDiagnostics.some(item => item.rule === "reportUndefinedVariable"));
    const install = ["-m", "pip", "install", "--no-index", "--no-deps", wheelPath];
    invoke(python, install);
    const installed = inspect();
    assert.equal(installed.summary.errorCount, 0, JSON.stringify(installed.generalDiagnostics));
    assert.equal(installed.summary.warningCount, 0, JSON.stringify(installed.generalDiagnostics));
    assert.equal(await readFile(source, "utf8"), valid);
    await assert.rejects(access(path.join(directory, "__builtins__.pyi")), { code: "ENOENT" });
    await assert.rejects(access(path.join(directory, ".vscode")), { code: "ENOENT" });

    await writeFile(source, "말하가(\"오타\")\n무게_정하기(\"무거움\")\nprint(없는_이름)\n");
    const invalid = inspect();
    assert.equal(invalid.summary.errorCount, 3, JSON.stringify(invalid.generalDiagnostics));
    assert.equal(invalid.generalDiagnostics.filter(item => item.rule === "reportUndefinedVariable").length, 2);
    assert.equal(invalid.generalDiagnostics.filter(item => item.rule === "reportArgumentType").length, 1);

    const custom = path.join(venv, "Lib/site-packages/__builtins__.pyi");
    const customSource = "사용자_이름: int\n";
    await writeFile(custom, customSource);
    invoke(python, [...install, "--force-reinstall"]);
    assert.equal(await readFile(custom, "utf8"), customSource);
    await writeFile(source, "print(사용자_이름)\n");
    const customized = inspect();
    assert.equal(customized.summary.errorCount, 0, JSON.stringify(customized.generalDiagnostics));
    invoke(python, ["-m", "pip", "uninstall", "-y", "blackpy"]);
    assert.equal(await readFile(custom, "utf8"), customSource);
    assert.equal(await readFile(source, "utf8"), "print(사용자_이름)\n");
    await assert.rejects(access(path.join(venv, "Lib/site-packages/blackpy/_editor/__builtins__.pyi")),
        { code: "ENOENT" },);
    const paths = JSON.parse(invoke(python, ["-c", "import json, sys; print(json.dumps(sys.path))"]));
    assert.ok(paths.every(entry => !entry.replaceAll("\\", "/").endsWith("blackpy/_editor")));
},);

test("implicit commands are recognized while misspellings and wrong argument types remain errors", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    await writeFile(path.join(directory, "test.py"),
        'def 시작했을_때():\n    말하기("안녕")\n    앞으로(100)\n    바라보기(90)\n    바라보기(1, 2)\n    바라보기((1, 2))\n    바라보기([1, 2])\n    바라보기(위치_가져오기("마우스"))\n'
        + "    왼쪽_돌기(10)\n    오른쪽_돌기(10)\n    물리_설정(\"물리\")\n    무게_정하기(10)\n"
        + "    힘_작용하기(90, 10)\n    정지하기()\n    중력_설정하기(0.5)\n    이름_정하기(\"새 고양이\")\n"
        + "    print(len(이름_가져오기()), 타입_가져오기(), 타입_가져오기(\"고양이\").strip(), 위치_가져오기(\"고양이\"), 물리_설정_가져오기(), 무게_가져오기(), 중력_가져오기(), 닿은_객체들_가져오기())\n"
        + '    키들: list[str] = 누른_키들_가져오기()\n'
        + '    태그_정하기("연어")\n    초밥 = 객체_가져오기("초밥", 태그="연어")\n'
        + '    초밥.태그_정하기("새우")\n    print(태그_가져오기(), 태그_가져오기("초밥"), 초밥.태그_가져오기())\n'
        + "    마우스: tuple[float, float] = 위치_가져오기(\"마우스\")\n"
        + '    위치_정하기(마우스)\n    위치_정하기(1, 2)\n    위치로_가기([3, 4])\n    위치로_가기(3, 4)\n'
        + '    다음_모양으로()\n    모양_바꾸기(0)\n    도장_찍기()\n    모든_도장_지우기()\n'
        + '    멈추기()\n'
        + "    객체_가져오기(\"고양이\").인사하기()\n"
        + 'def 키_누름(누른_키):\n    말하기(누른_키, "키를 눌렀구나!")\n'
        + '    말하기("점수", 3, True, None, 시간=0.5, 기다리기=False)\n    말하기()\n'
        + 'def 멈췄을_때():\n    말하기("끝", 시간=None)\n',);
    const valid = analyze(directory);
    assert.equal(valid.summary.errorCount, 0, JSON.stringify(valid.generalDiagnostics));
    assert.equal(valid.summary.warningCount, 0, JSON.stringify(valid.generalDiagnostics));
    await writeFile(path.join(directory, "test.py"),
        'def 시작했을_때():\n    말하가("오타")\n    말하기("키", 시간="1")\n' +
        '    말하기("키", 없는_옵션=1)\n    말하기("키", 기다리기="False")\n',);
    const invalid = analyze(directory);
    assert.equal(invalid.summary.errorCount, 4, JSON.stringify(invalid.generalDiagnostics));
    assert.ok(invalid.generalDiagnostics.some(item => item.rule === "reportUndefinedVariable"));
    assert.ok(invalid.generalDiagnostics.some(item => item.rule === "reportArgumentType"));
},);

test("position command overloads reject malformed coordinates", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy position editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    await writeFile(path.join(directory, "test.py"),
        'def 시작했을_때():\n    위치_정하기(1)\n    위치로_가기((1, 2, 3))\n'
        + '    위치_정하기("가로", 2)\n    위치로_가기(1, "세로")\n'
        + '    객체_가져오기("공").위치_정하기(1)\n    객체_가져오기("공").위치_정하기(1, "세로")\n'
        + '    객체_가져오기("공").위치_가져오기("마우스")\n'
        + '    위치로_가기((1, 2), 기다리기="True")\n    위치로_가기(1, 2, False)\n'
        + '    바라보기((1, 2, 3))\n    바라보기("위")\n',);
    const result = analyze(directory);
    assert.ok(result.summary.errorCount >= 11, JSON.stringify(result.generalDiagnostics));
    for (let line = 1; line <= 11; line++) {
        assert.ok(result.generalDiagnostics.some(item => item.range.start.line === line));
    }
},);

test("physics mode choices and command argument types remain checked", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy physics editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    await writeFile(path.join(directory, "test.py"),
        "def 시작했을_때():\n    물리_설정(\"다른\")\n    무게_정하기(\"무거움\")\n    힘_작용하기(\"위\", 10)\n    중력_설정하기(\"절반\")\n",);
    const result = analyze(directory);
    assert.equal(result.summary.errorCount, 4, JSON.stringify(result.generalDiagnostics));
    assert.ok(result.generalDiagnostics.every(item => item.rule === "reportArgumentType"));
},);

test("contact getters retain string-list types and parameterless calls inside an update handler", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy contact query editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    const filename = path.join(directory, "test.py");
    await writeFile(filename, [
        "from typing import Callable", "", "def 업데이트될_때() -> None:",
        "    객체들: list[str] = 닿은_객체들_가져오기()",
        "    색들: list[str] = 닿은_색들_가져오기()",
        '    if "#5B3A29" in 색들:', "        위치_정하기(0, 0)",
        "    print([이름.upper() for 이름 in 객체들])", "",
        "반복: Callable[[], None] = 업데이트될_때", "",
    ].join("\n"));
    const valid = analyze(directory);
    assert.equal(valid.summary.errorCount, 0, JSON.stringify(valid.generalDiagnostics));
    assert.equal(valid.summary.warningCount, 0, JSON.stringify(valid.generalDiagnostics));

    await writeFile(filename, [
        "def 업데이트될_때():",
        "    객체들: list[int] = 닿은_객체들_가져오기()",
        "    색들: list[int] = 닿은_색들_가져오기()",
        '    닿은_객체들_가져오기("물고기")',
        '    닿은_색들_가져오기("#5B3A29")', "",
    ].join("\n"));
    const invalid = analyze(directory);
    assert.equal(invalid.summary.errorCount, 4, JSON.stringify(invalid.generalDiagnostics));
    assert.equal(invalid.generalDiagnostics.filter(item => item.rule === "reportAssignmentType").length, 2);
    assert.equal(invalid.generalDiagnostics.filter(item => item.rule === "reportCallIssue").length, 2);
    assert.ok(invalid.generalDiagnostics.every(item => item.rule !== "reportUndefinedVariable"));
});

test("costume indices and parameterless stamp and stop commands retain argument diagnostics", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy feature editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    await writeFile(path.join(directory, "test.py"), [
        "def 시작했을_때():", '    모양_바꾸기("첫번째")', "    도장_찍기(1)", "    멈추기(True)",
    ].join("\n"));
    const result = analyze(directory);
    assert.equal(result.summary.errorCount, 3, JSON.stringify(result.generalDiagnostics));
    assert.ok(result.generalDiagnostics.some(item => item.rule === "reportArgumentType"));
    assert.ok(result.generalDiagnostics.every(item => item.rule !== "reportUndefinedVariable"));
});

test("removed stop alias is an undefined command", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy removed stop editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    await writeFile(path.join(directory, "test.py"), "def 시작했을_때():\n    모두_멈추기()\n");
    const result = analyze(directory);
    assert.equal(result.summary.errorCount, 1, JSON.stringify(result.generalDiagnostics));
    assert.equal(result.generalDiagnostics[0].rule, "reportUndefinedVariable");
});

test("lifecycle commands and object references retain argument diagnostics", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy lifecycle editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    await writeFile(path.join(directory, "test.py"), [
        "def 시작했을_때():", '    방송하기(123)', '    활성화_상태_설정하기("켜기")',
        "    복제하기(True)", '    객체_가져오기("물고기").활성화_상태_설정하기("켜기")',
        '    객체_가져오기("물고기").삭제하기(True)',
    ].join("\n"));
    const result = analyze(directory);
    assert.equal(result.summary.errorCount, 5, JSON.stringify(result.generalDiagnostics));
    assert.ok(result.generalDiagnostics.every(item => item.rule !== "reportUndefinedVariable"));
});

test("flip axis and visual-only option are checked by the editor", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy flip editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    await writeFile(path.join(directory, "test.py"), [
        "def 시작했을_때():", '    뒤집기("대각선")', '    뒤집기("가로", 옵션="없음")',
        '    뒤집기("세로", 옵션=True)',
    ].join("\n"));
    const result = analyze(directory);
    assert.equal(result.summary.errorCount, 3, JSON.stringify(result.generalDiagnostics));
    assert.ok(result.generalDiagnostics.every(item => item.rule === "reportArgumentType"));
});

// 07-display shares a variable across files, which ordinary Pyright does not connect (Usage: shared variables).
for (const name of ["01-movement", "02-keyboard", "03-click", "04-object-calls", "05-contact", "06-physics",
    "08-stamp"]) {
    test(`${name} has no unknown BlackPy command diagnostics`, async () => {
        const directory = await mkdtemp(path.join(tmpdir(), "BlackPy sample editor "));
        await copyProject(path.join(toolRoot, "samples", name), directory);
        const result = analyze(directory);
        assert.equal(result.summary.errorCount, 0, JSON.stringify(result.generalDiagnostics));
        assert.equal(result.summary.warningCount, 0, JSON.stringify(result.generalDiagnostics));
    },);
}


test("actor and stage variables work without global while ordinary scope errors remain", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "BlackPy variable editor "));
    await copyProject(path.join(toolRoot, "distribution/project"), directory);
    const filename = path.join(directory, "test.py");
    await writeFile(filename, [
        "자신.점수 = 0", "전역.점수 = 0", "", "def 자신_클릭():",
        "    자신.점수 += 1", "    전역.점수 += 1", "    자신.목록 = [전역.점수]",
        "    자신.목록.append(자신.점수)", "    print(자신.목록, 전역.점수)",
        '    상어 = 객체_가져오기("상어")', "    상어.점수 = 1", "    상어.점수 += 1",
        "    결과: int = 상어.점수", "    상어.점수_표시()", "    print(결과)", "",
    ].join("\n"));
    const valid = analyze(directory);
    assert.equal(valid.summary.filesAnalyzed > 0, true);
    assert.equal(valid.summary.errorCount, 0, JSON.stringify(valid.generalDiagnostics));
    assert.equal(valid.summary.warningCount, 0, JSON.stringify(valid.generalDiagnostics));
    await writeFile(filename, ["점수 = 0", "def 자신_클릭():", "    점수 += 1", "    print(없는_이름)", ""].join("\n"));
    const invalid = analyze(directory);
    assert.ok(invalid.generalDiagnostics.some(item => item.rule === "reportUnboundVariable"));
    assert.ok(invalid.generalDiagnostics.some(item => item.rule === "reportUndefinedVariable"));
});
