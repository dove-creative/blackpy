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
    const initials = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"];
    const vowels = ["ㅏ", "ㅐ", "ㅑ", "ㅒ", "ㅓ", "ㅔ", "ㅕ", "ㅖ", "ㅗ", "ㅗㅏ", "ㅗㅐ", "ㅗㅣ", "ㅛ", "ㅜ", "ㅜㅓ", "ㅜㅔ",
        "ㅜㅣ", "ㅠ", "ㅡ", "ㅡㅣ", "ㅣ"];
    const finals = ["", "ㄱ", "ㄲ", "ㄱㅅ", "ㄴ", "ㄴㅈ", "ㄴㅎ", "ㄷ", "ㄹ", "ㄹㄱ", "ㄹㅁ", "ㄹㅂ", "ㄹㅅ", "ㄹㅌ", "ㄹㅍ", "ㄹㅎ",
        "ㅁ", "ㅂ", "ㅂㅅ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];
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
        { category: "events", title: "방송", sectionStart: true,
            rows: rows('방송하기("성공")', event("방송_받았을_때", "방송")),
            note: "방송을 보내면 활성화된 객체들이 함께 받아요.", },
        { category: "events", title: "멈추기", sectionStart: true,
            rows: rows(value("실행_여부_가져오기()"), "멈추기()", event("멈췄을_때")),
            note: "실행_여부_가져오기로 실행 상태를 확인해요. 멈추기는 무대 전체의 실행을 끝내요.", },
        { category: "motion", title: "속도 배율 · 읽기 / 더하기", actor: true,
            rows: rows(value("속도_가져오기()"), "속도_변경(1)", "속도_정하기(1)"), },
        { category: "motion", title: "위치", actor: true, sectionStart: true,
            rows: rows(value("위치_가져오기()"), "위치_정하기(0, 0)", "위치로_가기(100, 0)",
                "위치로_가기(100, 0, 기다리기=True)"),
            note: "정하기는 즉시 놓고, 가기는 현재 속도로 이동해요. 업데이트와 ‘중’ 이벤트에서 도착을 기다리려면 기다리기=True를 써요.", },
        { category: "motion", title: "이동", actor: true, rows: rows("앞으로(10)"),
            note: "업데이트될 때와 ‘중’ 이벤트에서는 속도예요. 앞으로(1)은 1초에 200만큼 가요.", },
        { category: "motion", title: "방향", actor: true,
            rows: rows(value("방향_가져오기()"), "왼쪽_돌기(10)", "오른쪽_돌기(10)",
                '뒤집기("가로")', '뒤집기("가로", 옵션="모양만")', "바라보기(0)", "바라보기(10, 0)"),
            note: "뒤집기의 기본은 모양·이동 방향·물리 속도를 함께 뒤집어요. ‘모양만’은 그림만 뒤집어요.", },
        { category: "motion", title: "기다리기 · 초", sectionStart: true,
            rows: rows("기다리기(1)"), },
        { category: "physics", title: "물리 객체", actor: true,
            rows: rows(value("물리_설정_가져오기()"), '물리_설정("물리")', '물리_설정("충돌만")', '물리_설정("충돌만", 트리거=True)'),
            note: "‘없음’, ‘충돌만’, ‘물리’ 중 하나를 선택해요. ‘물리’에서는 중력이 작용해요.", },
        { category: "physics", title: "무게", actor: true, sectionStart: true,
            rows: rows(value("무게_가져오기()"), "무게_정하기(10)"), },
        { category: "physics", title: "힘", actor: true, rows: rows("힘_작용하기(90, 10)", "정지하기()"),
            note: "각도 방향으로 한 번 밀어요. 정지는 현재 물리 속도를 0으로 만들며, 중력은 계속 작용해요.", },
        { category: "physics", title: "중력", actor: true, rows: rows(value("중력_가져오기()"), "중력_설정하기(1)"),
            note: "이 캐릭터가 받는 중력을 정해요. 1은 기본 중력, 0.5는 절반, 0은 무중력이에요.", },
        { category: "looks", title: "말하기",
            rows: rows('말하기("안녕!")', '말하기("안녕!", 시간=3, 기다리기=False)'),
            note: "시간은 말이 보이는 초 수예요. 기다리기=False를 쓰면 바로 다음 줄로 가요.", },
        { category: "looks", title: "보임 / 숨김 상태", actor: true, sectionStart: true,
            rows: rows(value("가시성_가져오기()"), "가시성_설정(True)"), },
        { category: "looks", title: "크기", actor: true, sectionStart: true, rows: rows(value("크기_가져오기()"), "크기_키우기(0.1)", "크기_정하기(1)") },
        { category: "looks", title: "색", actor: true, sectionStart: true,
            rows: rows(value("색_가져오기()"), value("불투명도_가져오기()"), value("색조_가져오기()"),
                '색_정하기("#FFFFFF")', "불투명도_정하기(0.5)", "색조_정하기(0)"),
            note: "색은 원본 그림에 곱해요. 흰색은 원본 색, 불투명도 0은 투명, 색조는 도 단위예요.", },
        { category: "looks", title: "형태 바꾸기", sectionStart: true,
            rows: rows("다음_모양으로()", "모양_바꾸기(0)"),
            note: "등록한 모양의 인덱스는 0부터 시작해요. 마지막 다음에는 첫 모양으로 돌아와요.", },
        { category: "looks", title: "도장", sectionStart: true,
            rows: rows("도장_찍기()", "모든_도장_지우기()"),
            note: "도장 찍기는 캐릭터의 현재 모습을 남겨요. 모든 도장 지우기는 무대의 도장을 모두 지워요.", },
        { category: "math", title: "x가 2의 배수인가", rows: rows(value("x % 2 == 0")) },
        { category: "math", title: "무작위 정수 · 양끝 포함", rows: rows(value("랜덤(0, 10)")) },
        { category: "math", title: "가로·세로 방향을 각도로", rows: rows(value("각도로(10, 10)")) },
        { category: "sensing", title: "이름", rows: rows(value("이름_가져오기()"), '이름_정하기("새이름")') },
        { category: "sensing", title: "태그",
            rows: rows(value("태그_가져오기()"), '태그_정하기("연어")', value("태그_가져오기(상대)")),
            note: "같은 이름의 캐릭터를 구분할 때만 붙여요. 복제본도 같은 이름과 태그로 시작해요. 상대는 닿았을 때 함수에서 써요.", },
        { category: "sensing", title: "타입", rows: rows(value("타입_가져오기()"), value('타입_가져오기("고양이")')),
            note: "타입은 py 파일 이름이에요. 같은 파일을 쓰는 캐릭터와 복제본은 타입이 같고 벽은 \"벽\"이에요. 닿았을 때는 타입_가져오기(상대)로 써요.", },
        { category: "sensing", title: "객체 가져오기",
            rows: rows(value('객체_가져오기("고양이")'), value('객체_가져오기("초밥", 태그="연어")'), value("객체_가져오기(상대)")),
            note: '이름으로는 원형을 먼저 찾아요. 닿은 캐릭터는 객체_가져오기(상대)로 찾아요. 객체_가져오기("블록").깨지기()처럼 함수를 불러요.', },
        { category: "sensing", title: "위치 가져오기",
            rows: rows(value('위치_가져오기("고양이")'), value('위치_가져오기("마우스")')), },
        { category: "sensing", title: "다른 캐릭터의 위치",
            rows: rows('대상 = 객체_가져오기("고양이")', value("대상.위치_가져오기()"), "대상.위치_정하기(0, 0)"),
            note: "배경에서도 쓸 수 있어요. 복제한 캐릭터의 위치를 알고 싶으면 복제하기()로 받은 객체를 써요.", },
        { category: "sensing", title: "다른 캐릭터의 방향", rows: rows(value('방향_가져오기("고양이")')) },
        { category: "sensing", title: "충돌 · 시작 / 닿는 중 / 떨어졌을 때", actor: true, sectionStart: true,
            rows: rows(value("닿은_객체들_가져오기()"), value("닿은_색들_가져오기()"),
                event("닿았을_때", "상대"),
                event("닿는_중", "상대_리스트"), event("닿는_중_종료", "상대"),),
            note: "닿거나 떨어질 때는 상대 이름 하나, 닿는 중에는 이름 목록을 받아요. 벽도 같은 이벤트로 받아요.", },
        { category: "variables", title: "질문하고 값 입력받기",
            rows: rows('값 = int(input("값 입력"))', '값 = input("값 입력")'),
            note: "int(input(...))은 입력한 값을 숫자로, input(...)은 문자로 받아요.", },
        { category: "variables", title: "자신의 변수",
            rows: rows("자신.점수 = 0", value("자신.점수"), "자신.점수 += 1"),
            note: "객체마다 따로 기억해요. 읽거나 더하기 전에 먼저 값을 정해요.", },
        { category: "variables", title: "다른 객체의 변수",
            rows: rows('상어 = 객체_가져오기("상어")', value("상어.점수"), "상어.점수 += 1"),
            note: "상어가 자신.점수에 먼저 값을 넣으면 다른 객체도 상어.점수를 읽고 바꿀 수 있어요.", },
        { category: "variables", title: "전역 변수",
            rows: rows("전역.점수 = 0", value("전역.점수"), "전역.점수 += 1"),
            note: "배경과 모든 객체가 함께 써요. 초기값은 배경에서 한 번 정해요.", },
        { category: "objects", title: "활성화", actor: true,
            rows: rows(value("활성화_상태_가져오기()"), "활성화_상태_설정하기(True)",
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

    // Students type '크기 정하기' for 크기_정하기, so spaces and underscores do not matter.
    function searchText(value) {
        return value.normalize("NFC").toLowerCase().replace(/[\s_]+/g, "");
    }

    function typedLetters(value) {
        return searchText(value).replace(/[가-힣]/g, syllable => {
            const index = syllable.charCodeAt(0) - 0xAC00;
            return initials[Math.floor(index / 588)] + vowels[Math.floor(index % 588 / 28)] + finals[index % 28];
        });
    }

    function searchCards(query, targetName = "고양이") {
        const find = normalize => {
            const words = query.split(/[\s_]+/).map(normalize).filter(Boolean);
            if (words.length === 0) return [];
            const matches = (...texts) => {
                const target = texts.map(normalize).join("\n");
                return words.every(word => target.includes(word));
            };
            const named = [];
            const explained = [];

            for (const { id, label } of categories) {
                for (const card of availableCards(id, targetName)) {
                    const found = matches(label, card.title) ? card.rows
                        : card.rows.filter(row => matches(label, card.title, row.label));
                    if (found.length > 0) named.push({ ...card, rows: found });
                    else if (matches(label, card.title, ...card.rows.map(row => row.label), card.note ?? ""))
                        explained.push(card);
                }
            }

            return [...named, ...explained];
        };

        // Typing '크기' passes through '큭', which only matches letter by letter.
        const exact = find(searchText);
        return exact.length > 0 ? exact : find(typedLetters);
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
                const size = actor.width && actor.height ? [actor.width, actor.height] : sizes[kind] || sizes.cat;
                const direction = ((actor.heading ?? 0) % 360 + 360) % 360;
                return {
                    id: `actor-${index + 1}`, label: actor.name, placed: (actor.copy ?? null) !== null, kind, image: costume.image ?? null,
                    x: actor.x ?? 0, y: actor.y ?? 0,
                    heading: actor.heading ?? 0, drawingHeadingOffset: 0, width: Math.max(1, size[0] * (actor.scale ?? 1)),
                    height: Math.max(1, size[1] * (actor.scale ?? 1)), active: actor.active !== false,
                    visible: actor.active !== false && actor.visible !== false, speech: "",
                    // Matches the upright pose the runtime gives an actor that starts facing left.
                    flipHorizontal: false, flipVertical: direction > 90 && direction < 270,
                };
            },),
        };
    }

    const api = Object.freeze({ categories, availableCards, searchCards, copyCode, previewScene });
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.BlackPyPalette = api;
})();
