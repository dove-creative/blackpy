"use strict";

(() => {
    const categories = [
        { id: "events", label: "이벤트", color: "#31a354" },
        { id: "motion", label: "움직임", color: "#9954dc" },
        { id: "physics", label: "물리", color: "#4079ed" },
        { id: "looks", label: "형태", color: "#e84d76" },
        { id: "math", label: "계산", color: "#da9a13" },
        { id: "sensing", label: "주변", color: "#119bb8" },
        { id: "variables", label: "변수", color: "#d957d4" },
        { id: "objects", label: "객체", color: "#e76900" },
    ];
    const event = (name, argumentsText = "") => `def ${name}(${argumentsText}):\n    pass`;
    const value = code => ({ code, kind: "value" });
    const rows = (...codes) => codes.map(item => {
        const row = typeof item === "string"
            ? { code: item, kind: item.startsWith("def ") ? "event" : "command" } : item;
        return { ...row, label: row.code.split("\n")[0] };
    },);
    const cards = [
        { category: "events", title: "생애주기", rows: rows(
            event("시작했을_때"), event("활성화됐을_때"), event("업데이트될_때"),
            event("비활성화됐을_때"), event("삭제됐을_때"),), },
        { category: "events", title: "키 · 눌렀을 때 / 누르는 중 / 놓았을 때", rows: rows(
            event("키_누름", "누른_키"), event("키_누름_중", "누른_키들"), event("키_누름_끝", "누른_키"),
            value("누른_키들_가져오기()"),),
            note: "마우스 버튼도 마우스_왼쪽·마우스_오른쪽으로 받아요. 누른 순간 한 번은 키_누름을 써요.", },
        { category: "events", title: "자신 클릭 · 시작 / 누르는 중 / 끝", rows: rows(
            event("자신_클릭"), event("자신_클릭_중"), event("자신_클릭_끝"),), },
        { category: "events", title: "자신 우클릭", rows: rows(event("자신_우클릭")),
            note: "마우스 오른쪽 버튼으로 자신을 누른 순간 실행해요.", },
        { category: "events", title: "방송", sectionStart: true,
            rows: rows('방송하기("성공")', event("방송_받았을_때", "방송")),
            note: "방송을 보내면 활성화된 객체들이 함께 받아요.", },
        { category: "events", title: "멈추기", sectionStart: true,
            rows: rows(value("게임_중"), "멈추기()", "모두_멈추기()", event("멈췄을_때")),
            note: "게임_중으로 실행 상태를 확인해요. 멈추기는 이 객체를, 모두 멈추기는 무대 전체를 끝내요.", },
        { category: "motion", title: "속도 배율 · 읽기 / 더하기", actor: true,
            rows: rows(value("속도"), "속도_변경(1)"), },
        { category: "motion", title: "위치", actor: true, sectionStart: true,
            rows: rows(value("위치"), "위치_정하기((0, 0))", "위치로_가기((100, 0))"),
            note: "정하기는 즉시 놓고, 가기는 현재 속도로 이동해요. (가로, 세로) 하나 또는 가로, 세로 두 값으로 써요.", },
        { category: "motion", title: "방향", actor: true, rows: rows(value("방향")) },
        { category: "motion", title: "앞으로", actor: true, rows: rows("앞으로(100)"),
            note: "업데이트될 때와 ‘중’ 이벤트에서는 속도예요. 앞으로(1)은 1초에 200만큼 가요.", },
        { category: "motion", title: "왼쪽으로 돌기", actor: true, rows: rows("왼쪽_돌기(90)") },
        { category: "motion", title: "오른쪽으로 돌기", actor: true, rows: rows("오른쪽_돌기(90)") },
        { category: "motion", title: "뒤집기", actor: true,
            rows: rows('뒤집기("가로")', '뒤집기("가로", 옵션="모양만")'),
            note: "기본은 모양·이동 방향·물리 속도를 함께 뒤집어요. ‘모양만’은 그림만 뒤집어요.", },
        { category: "motion", title: "좌표로 바로 가기", actor: true, rows: rows("좌표로(0, 0)") },
        { category: "motion", title: "방향 보기 · 각도", actor: true, rows: rows("바라보기(0)") },
        { category: "motion", title: "방향 보기 · 위치", actor: true, rows: rows("바라보기(10, 0)") },
        { category: "motion", title: "기다리기 · 초", sectionStart: true,
            rows: rows("기다리기(1)"), },
        { category: "physics", title: "물리 객체", actor: true,
            rows: rows(value("물리"), '물리_설정("물리")', '물리_설정("충돌만")', '물리_설정("충돌만", 트리거=True)'),
            note: "‘없음’, ‘충돌만’, ‘물리’ 중 하나를 선택해요. ‘물리’에서는 중력이 작용해요.", },
        { category: "physics", title: "무게", actor: true, sectionStart: true,
            rows: rows(value("무게"), "무게_설정(10)"), },
        { category: "physics", title: "힘", actor: true, rows: rows("힘_작용(90, 10)", "정지()"),
            note: "각도 방향으로 한 번 밀어요. 정지는 현재 물리 속도를 0으로 만들며, 중력은 계속 작용해요.", },
        { category: "physics", title: "중력", actor: true, rows: rows(value("중력"), "중력_설정(1)"),
            note: "이 캐릭터가 받는 중력을 정해요. 1은 기본 중력, 0.5는 절반, 0은 무중력이에요.", },
        { category: "looks", title: "말하기", rows: rows('말하기("안녕!")') },
        { category: "looks", title: "보임 / 숨김 상태", actor: true, sectionStart: true,
            rows: rows(value("가시성"), "가시성_설정(True)"), },
        { category: "looks", title: "크기", actor: true, sectionStart: true, rows: rows(value("크기")) },
        { category: "looks", title: "크기 바꾸기 · 현재 값에 더하기", actor: true, rows: rows("크기_바꾸기(2)") },
        { category: "looks", title: "크기 정하기 · 절대 배율", actor: true, rows: rows("크기_정하기(1)") },
        { category: "looks", title: "형태 바꾸기", sectionStart: true,
            rows: rows("다음_모양으로()", "모양_바꾸기(0)"),
            note: "등록한 모양의 인덱스는 0부터 시작해요. 마지막 다음에는 첫 모양으로 돌아와요.", },
        { category: "looks", title: "도장", sectionStart: true,
            rows: rows("도장_찍기()", "모든_도장_지우기()"),
            note: "도장 찍기는 캐릭터의 현재 모습을 남겨요. 모든 도장 지우기는 무대의 도장을 모두 지워요.", },
        { category: "math", title: "x가 2의 배수인가", rows: rows(value("x % 2 == 0")) },
        { category: "math", title: "무작위 정수 · 양끝 포함", rows: rows(value("랜덤(0, 10)")) },
        { category: "math", title: "가로·세로 방향을 각도로", rows: rows(value("각도로(10, 10)")) },
        { category: "sensing", title: "이름", rows: rows(value("이름")) },
        { category: "sensing", title: "객체 구하기", rows: rows(value('객체_구하기("고양이")')),
            note: '객체_구하기("블록").깨지기()처럼 그 객체의 파일에 만든 함수를 불러요.', },
        { category: "sensing", title: "이름 정하기", actor: true, rows: rows('이름_정하기("새이름")') },
        { category: "sensing", title: "위치 구하기",
            rows: rows(value('위치_구하기("고양이")'), value('위치_구하기("마우스")')), },
        { category: "sensing", title: "다른 캐릭터의 방향", rows: rows(value('방향_구하기("고양이")')) },
        { category: "sensing", title: "충돌 · 시작 / 닿는 중 / 떨어졌을 때", actor: true, sectionStart: true,
            rows: rows(value("닿은_객체_리스트_가져오기()"), value("닿은_색_리스트_가져오기()"),
                event("닿았을_때", "상대"),
                event("닿는_중", "상대_리스트"), event("닿는_중_종료", "상대"),),
            note: "닿거나 떨어질 때는 상대 이름 하나, 닿는 중에는 이름 목록을 받아요. 벽도 같은 이벤트로 받아요.", },
        { category: "variables", title: "질문하고 값 입력받기",
            rows: rows('값 = int(input("값 입력"))', '값 = input("값 입력")'),
            note: "int(input(...))은 입력한 값을 숫자로, input(...)은 문자로 받아요.", },
        { category: "objects", title: "활성화", actor: true,
            rows: rows(value("활성화_상태"), "활성화_설정하기(True)",
                event("활성화됐을_때"), event("비활성화됐을_때"),),
            note: "비활성화하면 화면에서 사라지고 실행·입력·충돌에 참여하지 않아요.", },
        { category: "objects", title: "복제와 삭제", actor: true, sectionStart: true,
            rows: rows("복제하기()", "삭제하기()", event("삭제됐을_때")),
            note: "복제한 객체는 활성화되어 시작해요. 삭제한 객체는 다시 시작할 때까지 사라져요.", },
    ];

    function availableCards(category, targetName = "고양이") {
        return cards.filter(card => card.category === category).map(card => ({
                ...card,
                rows: card.rows.map(row => {
                    const code = row.code.replaceAll('"고양이"', JSON.stringify(targetName));
                    return { ...row, code, label: code.split("\n")[0] };
                },),
            }),);
    }

    async function copyCode(code, clipboard) {
        if (!clipboard?.writeText) throw new Error("복사 기능을 사용할 수 없어요. 코드를 선택해 복사해 주세요.");
        await clipboard.writeText(code);
    }

    function previewScene(project) {
        const sizes = {
            car: [120, 70], cat: [86, 96], rabbit: [82, 100], ball: [64, 64], bat: [120, 70],
            ghost: [72, 84], star: [64, 64], basket: [110, 60], paddle: [140, 24],
            rocket: [90, 64], flag: [50, 80], planet: [90, 90],
        };
        const firstCostume = definition => definition?.costumes?.[0] ?? definition ?? {};
        const stage = firstCostume(project?.background);
        return {
            active: true,
            background: stage.kind ?? project?.background?.kind ?? "plain",
            backgroundImage: stage.image ?? null,
            stamps: [],
            message: "",
            displays: (project?.displays || []).map(display => ({
                ...display, x: display.x ?? 0, y: display.y ?? 0, scale: display.scale ?? 1, text: "—",
            })),
            sprites: (project?.actors || []).map((actor, index) => {
                const costume = firstCostume(actor);
                const kind = costume.kind ?? actor.kind ?? "cat";
                const size = sizes[kind] || sizes.cat;
                return {
                    id: `actor-${index + 1}`, label: actor.name, kind, image: costume.image ?? null,
                    x: actor.x ?? 0, y: actor.y ?? 0,
                    heading: actor.heading ?? 0, drawingHeadingOffset: 0, width: size[0] * (actor.scale ?? 1),
                    height: size[1] * (actor.scale ?? 1), active: actor.active !== false,
                    visible: actor.active !== false && actor.visible !== false, speech: "",
                    flipHorizontal: false, flipVertical: false,
                };
            },),
        };
    }

    const api = Object.freeze({ categories, availableCards, copyCode, previewScene });
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.BlackPyPalette = api;
})();
