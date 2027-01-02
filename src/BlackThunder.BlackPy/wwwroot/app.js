"use strict";

(() => {
    const logicalWidth = 800;
    const logicalHeight = 600;
    const maximumReconnectAttempts = 10;
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    const canvas = document.getElementById("stage");
    const context = canvas.getContext("2d");
    const connectionStatus = document.getElementById("connection-status");
    const connectionLabel = document.getElementById("connection-label");
    const runStatus = document.getElementById("run-status");
    const notice = document.getElementById("notice");
    const noticeMessage = document.getElementById("notice-message");
    const noticeSpinner = document.getElementById("notice-spinner");
    const loadingOverlay = document.getElementById("loading-overlay");
    const playground = document.querySelector(".playground");
    const workspace = document.querySelector(".workspace");
    const startButton = document.getElementById("start-button");
    const stopButton = document.getElementById("stop-button");
    const restartButton = document.getElementById("restart-button");
    const resetButton = document.getElementById("reset-button");
    const sceneMessage = document.getElementById("scene-message");
    const inputHint = document.getElementById("input-hint");
    const categories = document.getElementById("categories");
    const paletteSearch = document.getElementById("palette-search");
    const paletteToggle = document.getElementById("palette-toggle");
    const cardArea = document.querySelector(".card-area");
    const commandCards = document.getElementById("command-cards");
    const categoryDescription = document.getElementById("category-description");
    const copyStatus = document.getElementById("copy-status");
    const outputLines = document.getElementById("output-lines");
    const outputPlaceholder = document.getElementById("output-placeholder");
    const consoleArea = document.querySelector(".console-area");
    const displayFeedback = document.getElementById("display-feedback");
    const statusLabels = {
        ready: "시작할 준비가 됐어요",
        running: "코드를 실행하고 있어요",
        completed: "실행을 마쳤어요",
        stopped: "실행을 멈췄어요",
        error: "코드를 확인해 주세요",
    };

    let state = { status: "ready", runId: null, preparationId: null, error: null, scene: null };
    let socket = null;
    let connected = false;
    let receivedSnapshot = false;
    let requestPending = false;
    let reconnectAttempts = 0;
    let reconnectTimer = null;
    let leavingPage = false;
    let drawRequested = false;
    let pixelRatio = 1;
    let connectionNotice = "";
    let actionNotice = "";
    let progressNotice = "";
    // The run this page asked for, until its first state arrives.
    let requestedRunId = null;
    // Student code waits until this page has drawn the run, so its first moments are never missed.
    const firstScene = { runId: null, startedHere: false, draws: 0, timer: null, reported: null };
    // A delayed state followed by newer ones is skipped instead of drawn late.
    const lateState = { text: null, output: null, timer: null };
    let inputRunId = null;
    let capturedPointer = null;
    let project = null;
    let projectImages = new Map();
    let preparedAssets = null;
    let selectedCategory = "events";
    let lookupName = "고양이";
    let projectRequest = 0;
    let outputCount = 0;
    let pointerPosition = { x: 0, y: 0 };
    let displayPrompt = 0;
    // The last frame of a finished run stays on the stage until the student asks for the layout.
    let showingLayout = false;
    let selectedId = null;
    // Quick key presses wait for the one before them instead of being lost.
    let layoutEdits = Promise.resolve();
    const heldKeys = new Map();
    const heldPointerButtons = new Set();
    const ignoredPointerButtons = new Set();
    const pointerButtons = [
        { mask: 1, name: "왼쪽" },
        { mask: 2, name: "오른쪽" },
    ];
    const stageChannel = new BroadcastChannel("blackpy-stage");
    const inputQueue = new window.BlackPyInput.InputQueue(sendInput, message => {
        heldKeys.clear();
        clearPointerCapture();
        actionNotice = message;
        updateControls();
    },);
    const textInput = new window.BlackPyTextInput.TextInput({
        form: document.getElementById("text-input-form"),
        label: document.getElementById("text-input-label"),
        answer: document.getElementById("text-input-answer"),
        submit: document.getElementById("text-input-submit"),
        status: document.getElementById("text-input-status"),
    }, sendAnswer, () => {
        releaseInput();
        outputPlaceholder.hidden = true;
        consoleArea.scrollTop = consoleArea.scrollHeight;
    },);

    const displayInput = new window.BlackPyTextInput.TextInput({
        form: document.getElementById("display-input-form"),
        label: document.getElementById("display-input-label"),
        answer: document.getElementById("display-input-answer"),
        submit: document.getElementById("display-input-submit"),
        status: document.getElementById("display-input-status"),
    }, sendDisplayBinding, () => {
        outputPlaceholder.hidden = true;
        consoleArea.scrollTop = consoleArea.scrollHeight;
    });

    const layout = new window.BlackPyLayout.StageLayout({
        stage: canvas,
        tray: document.getElementById("picture-tray"),
        items: document.getElementById("tray-items"),
        empty: document.getElementById("tray-empty"),
        ghost: document.getElementById("drag-ghost"),
        sample: document.getElementById("display-sample"),
        resources: document.getElementById("resources-panel"),
        resourceItems: document.getElementById("resource-items"),
        resourcesHelp: document.getElementById("resources-help"),
        resourcesEmpty: document.getElementById("resources-empty"),
    }, {
        ready: canArrange,
        sprites: () => window.BlackPyPalette.previewScene(project).sprites,
        point: pointerPoint,
        place: request => changeLayout("/api/layout", "application/json", JSON.stringify(request)),
        addPicture: (file, request) => changeLayout("/api/pictures?" + new URLSearchParams({
            name: file.name.normalize("NFC"), x: request.x, y: request.y, active: request.active,
        }), "application/octet-stream", file),
        addCopy: async (name, position) => {
            await changeLayout("/api/layout/copy", "application/json", JSON.stringify({ name, ...position }));
            select(`actor-${project.actors.length}`);
        },
        addDisplay: async position => {
            await changeLayout("/api/layout/display", "application/json", JSON.stringify(position));
            const added = window.BlackPyPalette.previewScene(project).displays.at(-1);
            select(window.BlackPyLayout.displayId(added));
            openDisplay(added);
        },
        placeDisplay: (name, position) => changeLayout("/api/layout/display/place", "application/json",
            JSON.stringify({ name, ...position })),
        openDisplay,
        displayThumbnail: window.BlackPyDisplay.drawThumbnail,
        showLayout,
        redraw: () => { updateTray(); requestDraw(); },
        notify: message => { actionNotice = message; updateControls(); },
        selected: () => selectedId,
        select,
        thumbnail: (target, sprite) => window.BlackPySceneRenderer.drawThumbnail(
            target, sprite, projectImages.get(sprite.image)?.image || null),
    });

    const cards = new window.BlackPyCards.InstanceCards(
        document.getElementById("instance-cards"), document.getElementById("instance-area"), {
            sprites: () => visibleScene().sprites.filter(sprite => sprite.id !== window.BlackPyLayout.placingId),
            run: () => layoutVisible() ? null : state.runId,
            selected: () => selectedId,
            select,
            thumbnailKey: sprite => [sprite.kind, sprite.image, sprite.tint, sprite.hue,
                projectImages.get(sprite.image)?.url].join("|"),
            thumbnail: (target, sprite) => window.BlackPySceneRenderer.drawThumbnail(
                target, sprite, projectImages.get(sprite.image)?.image || null),
        },);

    function layoutVisible() {
        return showingLayout || !state.scene?.active;
    }

    function select(id) {
        if (selectedId === id) return;
        selectedId = id;
        updateTray();
        cards.update();
        requestDraw();
    }

    // Characters are counted again after every edit, so the choice follows its name.
    function keepSelection(previous) {
        // Objects of one name cannot be told apart once their number changes.
        const index = !previous || previous.repeated && previous.total !== project.actors.length ? -1
            : project.actors.findIndex((actor, order) => actor.name === previous.label
                && (previous.repeated ? `actor-${order + 1}` === selectedId : true));
        if (!selectedDisplay()) selectedId = index < 0 ? null : `actor-${index + 1}`;
    }

    function selectedDisplay() {
        return window.BlackPyPalette.previewScene(project).displays
            .find(display => window.BlackPyLayout.displayId(display) === selectedId);
    }

    function selectedActor() {
        const sprites = window.BlackPyPalette.previewScene(project).sprites;
        const sprite = sprites.find(item => item.id === selectedId);
        return sprite && { index: sprites.indexOf(sprite), label: sprite.label, total: sprites.length,
            repeated: sprites.filter(item => item.label === sprite.label).length > 1 };
    }

    function editLayout(edit) {
        layoutEdits = layoutEdits.then(async () => {
            if (!canArrange() || layout.drag) return;
            try { await edit(); } catch (error) {
                actionNotice = error instanceof Error ? error.message : "배치를 바꾸지 못했어요.";
                updateControls();
            }
        });
    }

    function removeSelected() {
        const display = layoutVisible() ? selectedDisplay() : null;
        if (display) return changeLayout("/api/layout/display/remove", "application/json",
            JSON.stringify({ name: display.name }));
        const actor = layoutVisible() ? selectedActor() : null;
        if (!actor) throw new Error("캐릭터나 점수판을 눌러 고른 뒤 Delete를 눌러요. 배경은 지울 수 없어요.");
        return changeLayout("/api/layout/remove", "application/json",
            JSON.stringify({ index: actor.index, name: actor.label }));
    }

    function pressEditKey(event) {
        // Typing in the console or the block search keeps its own keys.
        if (event.defaultPrevented || event.isComposing || state.status === "running"
            || event.target?.closest?.("input, textarea, select, [contenteditable]")) return;
        const command = (event.ctrlKey || event.metaKey) && !event.altKey;
        // The physical key works in the Korean input mode too.
        const history = !command ? null : event.code === "KeyZ" ? (event.shiftKey ? "redo" : "undo")
            : event.code === "KeyY" ? "redo" : null;

        if (history) {
            event.preventDefault();
            editLayout(() => changeLayout(`/api/layout/${history}`, "application/json", "{}"));
        } else if (event.code === "Delete" && !command && !event.altKey && !event.shiftKey && !event.repeat) {
            event.preventDefault();
            editLayout(removeSelected);
        }
    }

    function canArrange() {
        return connected && receivedSnapshot && !requestPending && project !== null && state.status !== "running";
    }

    function showLayout() {
        showingLayout = true;
        displayInput.update(null, null);
        cards.request();
        updateControls();
        requestDraw();
    }

    async function changeLayout(path, contentType, body) {
        requestPending = true;
        updateControls();
        try {
            const response = await fetch(path, {
                method: "POST", headers: { "Content-Type": contentType, "X-Playground-Token": token },
                body, signal: AbortSignal.timeout(15000),
            });
            const value = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(value.error || "배치를 저장하지 못했어요. 다시 옮겨 주세요.");
            const request = ++projectRequest;
            const previous = selectedActor();
            project = value;
            keepSelection(previous);
            displayFeedback.textContent = "";
            if (!value.displays?.some(display => display.name === displayInput.current?.runId))
                displayInput.update(null, null);
            actionNotice = "";
            updateLookupName();
            cards.request();
            // Only these edits can bring a picture, which may reuse the name of an old one.
            if (/^\/api\/(pictures|layout\/(undo|redo)$)/.test(path)) await loadImages(value, request);
        } finally {
            requestPending = false;
            updateControls();
            requestDraw();
        }
    }

    function updateTray() {
        const pictures = (project?.actors || []).map(actor =>
            [actor.name, actor.active !== false, actor.image, projectImages.get(actor.image)?.url]);
        layout.render(JSON.stringify([pictures, selectedId]), state.status === "running");
    }

    function visibleScene() {
        const preview = window.BlackPyPalette.previewScene(project);
        if (state.scene?.active && !showingLayout) return state.scene;
        return { ...preview, sprites: layout.preview(preview.sprites),
            displays: layout.previewDisplays(preview.displays) };
    }

    function openDisplay(display) {
        displayFeedback.textContent = "";
        displayInput.update(display.name, {
            id: ++displayPrompt, message: `${display.name}에 연결할 변수 이름 (비우면 연결 해제):`,
        });
        displayInput.elements.answer.value = display.variable;
        displayInput.elements.answer.select();
    }

    async function sendDisplayBinding(packet, signal) {
        requestPending = true;
        updateControls();
        try {
            const response = await fetch("/api/display", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Playground-Token": token },
                body: JSON.stringify({ name: packet.runId, variable: packet.text }),
                signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
            });
            const body = await response.json();
            if (!response.ok) throw new Error(body.error || "변수를 연결하지 못했어요. 다시 눌러 주세요.");
            if (signal.aborted) return;
            projectRequest++;
            project = body;
            displayInput.update(null, null);
            const variable = body.displays.find(display => display.name === packet.runId)?.variable;
            displayFeedback.textContent = variable
                ? `${packet.runId} → ${variable} 연결 완료. 시작하면 값을 보여 줘요.`
                : `${packet.runId}의 변수 연결을 해제했어요.`;
            requestDraw();
        } finally {
            requestPending = false;
            updateControls();
        }
    }

    function updateLookupName() {
        const name = state.scene?.sprites[0]?.label || project?.actors[0]?.name || "고양이";
        if (lookupName === name) return;
        lookupName = name;
        renderPalette();
    }

    async function loadProject() {
        if (!token) return;
        const request = ++projectRequest;

        try {
            const response = await fetch("/api/project", { headers: { "X-Playground-Token": token } });
            const body = await response.json();
            if (!response.ok) throw new Error(body.error || "프로젝트 설정을 읽지 못했어요.");
            if (request !== projectRequest) return;
            if (!body.background?.file || !Array.isArray(body.actors)) {
                throw new Error("프로젝트의 배경과 캐릭터 설정을 확인해 주세요.");
            }

            project = body;
            updateLookupName();
            cards.request();
            updateControls();
            requestDraw();
            void loadImages(body, request, state.preparationId);
        } catch (error) {
            if (request !== projectRequest) return;
            actionNotice = error instanceof Error ? error.message : "프로젝트를 확인해 주세요.";
            updateControls();
        }
    }

    async function loadImages(definition, request, preparationId = null) {
        const objects = [definition.background, ...definition.actors];
        const names = [...new Set(objects.flatMap(object => [
            object?.image, ...(object?.costumes || []).map(costume => costume.image),
        ]).filter(name => typeof name === "string" && name.length > 0)),];
        const loaded = new Map();

        await Promise.all(names.map(async name => {
            try {
                const query = new URLSearchParams({ name });
                if (preparationId) query.set("preparationId", preparationId);
                const route = preparationId ? "/api/color-assets/image" : "/api/image";
                const response = await fetch(`${route}?${query}`,
                    { headers: { "X-Playground-Token": token } },);
                if (!response.ok) {
                    const body = await response.json().catch(() => ({}));
                    throw new Error(body.error || `이미지를 불러오지 못했어요: ${name}`);
                }
                const url = URL.createObjectURL(await response.blob());
                const image = new Image();
                image.src = url;
                loaded.set(name, { image, url });
                await image.decode();
            } catch (error) {
                actionNotice = error instanceof Error ? error.message : `이미지를 확인해 주세요: ${name}`;
                updateControls();
            }
        },),);

        if (request !== projectRequest) {
            for (const entry of loaded.values()) URL.revokeObjectURL(entry.url);
            return;
        }

        for (const entry of projectImages.values()) URL.revokeObjectURL(entry.url);
        projectImages = loaded;
        firstScene.runId = state.runId;
        updateTray();
        requestDraw();
    }

    function stageImages() {
        const actors = new Map();
        (project?.actors || []).forEach((actor, index) => {
            const entry = projectImages.get(actor.image);
            if (entry) actors.set(`actor-${index + 1}`, entry.image);
        },);
        return {
            byName: new Map([...projectImages].map(([name, entry]) => [name, entry.image])),
            backgroundKind: project?.background?.kind || "plain",
            background: projectImages.get(project?.background?.image)?.image || null,
            actors,
        };
    }

    function adoptPreparedAssets() {
        if (!preparedAssets || preparedAssets.preparationId !== state.preparationId) return false;
        projectRequest++;
        for (const entry of projectImages.values()) URL.revokeObjectURL(entry.url);
        project = preparedAssets.project;
        projectImages = preparedAssets.images;
        preparedAssets = null;
        firstScene.runId = state.runId;
        firstScene.startedHere = true;
        return true;
    }

    function renderPalette() {
        const visibleCategories = window.BlackPyPalette.categories
            .filter(item => window.BlackPyPalette.availableCards(item.id).length > 0);

        const query = paletteSearch.value.trim();

        if (!visibleCategories.some(item => item.id === selectedCategory)) {
            selectedCategory = "events";
        }

        categories.replaceChildren(...visibleCategories.map(category => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "category-button";
            button.style.setProperty("--category-color", category.color);
            button.setAttribute("aria-pressed", String(!query && category.id === selectedCategory));
            const dot = document.createElement("span");
            dot.className = "category-dot";
            dot.setAttribute("aria-hidden", "true");
            const label = document.createElement("span");
            label.textContent = category.label;
            button.append(dot, label);
            button.addEventListener("click", () => {
                selectedCategory = category.id;
                paletteSearch.value = "";
                renderPalette();
            });
            return button;
        },),);

        const descriptions = {
            motion: "일반 함수의 숫자는 거리·각도예요. ‘중’ 함수에서는 초당 이동량·회전량이고, 속도 배율도 곱해져요.",
            physics: "캐릭터의 무게와 중력을 정하고, 힘을 주거나 어떤 캐릭터에 닿았는지 확인해요.",
            looks: "캐릭터의 모습과 말을 바꿔요. 배경의 말하기는 무대 안내를 표시해요.",
            math: "숫자를 계산하고 조건을 만들어요.",
            sensing: "이름과 캐릭터의 위치를 알아봐요. 조회할 캐릭터 이름을 괄호 안에 넣어요.",
            variables: "질문해서 입력받은 값에 변수 이름표를 붙여요. 콘솔에서 답을 입력해요.",
        };
        const cards = query ? window.BlackPyPalette.searchCards(query, lookupName)
            : window.BlackPyPalette.availableCards(selectedCategory, lookupName);

        if (!query) {
            categoryDescription.textContent = descriptions[selectedCategory] ?? "";
        } else if (cards.length > 0) {
            const count = cards.reduce((total, card) => total + card.rows.length, 0);
            categoryDescription.textContent = `‘${query}’ 검색 결과 ${count}개`;
        } else {
            categoryDescription.textContent = `‘${query}’ 블록을 찾지 못했어요. 더 짧은 낱말로 찾아봐요.`;
        }

        commandCards.replaceChildren(...cards.flatMap(card => {
            const category = visibleCategories.find(item => item.id === card.category);
            const article = document.createElement("article");
            article.className = "command-card";
            article.style.setProperty("--category-color", category.color);
            const title = document.createElement("h3");
            title.textContent = card.title;
            if (card.actor) {
                const badge = document.createElement("span");
                badge.className = "actor-badge";
                badge.textContent = "캐릭터 전용";
                title.appendChild(badge);
            }
            if (query) {
                const badge = document.createElement("span");
                badge.className = "category-badge";
                badge.textContent = category.label;
                title.appendChild(badge);
            }
            article.appendChild(title);

            for (const row of card.rows) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "code-row";
                button.setAttribute("aria-label", `${row.label} 코드 복사`);
                const kind = document.createElement("span");
                kind.className = "code-kind";
                kind.textContent = { value: "값", command: "명령", event: "이벤트" }[row.kind];
                kind.setAttribute("aria-hidden", "true");
                const code = document.createElement("code");
                code.textContent = row.label;
                button.append(kind, code);
                button.addEventListener("click", () => copySnippet(row.code));
                article.appendChild(button);
            }

            if (card.note) {
                const note = document.createElement("p");
                note.className = "card-note";
                note.textContent = card.note;
                article.appendChild(note);
            }

            if (card.sectionStart && !query) {
                const divider = document.createElement("hr");
                divider.className = "command-divider";
                return [divider, article];
            }

            return [article];
        },),);
    }

    async function copySnippet(code) {
        try {
            await window.BlackPyPalette.copyCode(code, navigator.clipboard);
            copyStatus.classList.toggle("error", false);
            copyStatus.textContent = "복사했어요! 코드를 쓸 Python 파일에 붙여넣어요.";
        } catch (error) {
            copyStatus.classList.toggle("error", true);
            copyStatus.textContent = error instanceof Error ? error.message : "복사하지 못했어요. 다시 눌러 주세요.";
        }
    }

    function updateControls() {
        const available = connected && receivedSnapshot && !requestPending;
        startButton.disabled = !available || state.status === "running";
        stopButton.disabled = !available || state.status !== "running";
        restartButton.disabled = !available;
        resetButton.disabled = !available || state.status !== "running" && layoutVisible();
        connectionStatus.classList.toggle("connected", connected && receivedSnapshot);
        connectionStatus.classList.toggle("disconnected", !connected && reconnectAttempts > 0);
        let connectionText = connected && receivedSnapshot ? "연결됐어요" : "연결 중";

        if (reconnectAttempts >= maximumReconnectAttempts && !connected) {
            connectionText = "연결 끊김";
        }

        if (!token) {
            connectionText = "연결 필요";
        }

        if (connectionLabel.textContent !== connectionText) {
            connectionLabel.textContent = connectionText;
        }

        const statusText = requestPending ? "잠시 기다려 주세요" : statusLabels[state.status];
        const label = receivedSnapshot ? statusText : "준비 중이에요";

        if (runStatus.textContent !== label) {
            runStatus.textContent = label;
        }

        runStatus.dataset.status = state.status;
        const progress = progressNotice
            || (requestedRunId || (state.waiting && state.status === "running") ? "실행을 준비하는 중입니다." : "");
        const message = connectionNotice || actionNotice || progress || state.error || "";
        const loading = Boolean(progress) && !connectionNotice && !actionNotice;

        if (noticeMessage.textContent !== message) {
            noticeMessage.textContent = message;
            notice.title = message;
        }

        notice.dataset.state = message ? (loading ? "loading" : "error") : "idle";
        noticeSpinner.hidden = !loading;
        loadingOverlay.hidden = !loading;
        playground.classList.toggle("is-loading", loading);
        workspace.setAttribute("aria-busy", String(loading));
        updateInput();
        updateTray();
        const answerRunId = connected && receivedSnapshot && state.status === "running" ? state.runId : null;
        textInput.update(answerRunId, state.scene?.textInput, requestPending);
        if (!connected || !receivedSnapshot || state.status === "running") displayInput.update(null, null);
        displayInput.disabled = requestPending;
        displayInput.renderControls();
        outputPlaceholder.hidden = outputCount > 0 || textInput.current !== null || displayInput.current !== null;
    }

    function updateInput() {
        const runId = connected && receivedSnapshot && !requestPending && state.status === "running"
            ? state.runId : null;

        if (runId !== inputRunId) {
            heldKeys.clear();
            clearPointerCapture();
            pointerPosition = { x: 0, y: 0 };
            inputRunId = runId;
            inputQueue.setRun(runId);
        }

        canvas.dataset.inputActive = String(runId !== null);
        const focused = document.activeElement === canvas;
        inputHint.textContent = runId
            ? (focused ? "무대에 입력하고 있어요. 마우스나 키보드로 놀아요."
                : "무대를 누른 뒤 마우스나 키보드로 놀아요.")
            : (state.scene?.active && !showingLayout
                ? "캐릭터를 옮기려면 ‘처음으로’를 눌러요. 코드를 바꾼 뒤 다시 시작해요."
                : "");
    }

    async function sendInput(packet, signal) {
        const response = await fetch("/api/input", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Playground-Token": token },
            body: JSON.stringify(packet),
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
            keepalive: true,
        },);

        // A completed or replaced run can reject an input already on the wire.
        if (response.status === 409) return;

        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(response.status === 429
                ? "입력이 너무 많아요. 키를 놓고 잠시 기다려 주세요."
                : body.error || "무대 입력을 보내지 못했어요. 다시 시작해 주세요.",);
        }
    }

    async function sendAnswer(packet, signal) {
        const response = await fetch("/api/input", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Playground-Token": token },
            body: JSON.stringify(packet),
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        },);

        // Another tab or a replaced run may have already completed this question.
        if (response.status === 409) return;

        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(body.error || "답을 보내지 못했어요. 다시 눌러 주세요.");
        }
    }

    function pointerPoint(event) {
        const bounds = canvas.getBoundingClientRect();
        const style = getComputedStyle(canvas);
        const left = parseFloat(style.borderLeftWidth) || 0;
        const top = parseFloat(style.borderTopWidth) || 0;
        const right = parseFloat(style.borderRightWidth) || 0;
        const bottom = parseFloat(style.borderBottomWidth) || 0;
        return window.BlackPyInput.stagePoint(event.clientX, event.clientY, {
            left: bounds.left + left,
            top: bounds.top + top,
            width: bounds.width - left - right,
            height: bounds.height - top - bottom,
        }, logicalWidth, logicalHeight,);
    }

    function pressPointer(event) {
        canvas.focus({ preventScroll: true });
        if (!inputRunId && event.button === 0 && connected && receivedSnapshot && !requestPending
            && state.status !== "running") {
            const point = pointerPoint(event);
            const display = point && window.BlackPyDisplay.hit(visibleScene().displays || [], point);
            if (display) {
                if (canArrange() && layoutVisible()) layout.pressDisplay(event, display);
                else {
                    event.preventDefault();
                    openDisplay(display);
                }
            } else if (canArrange() && layoutVisible()) layout.press(event);
            return;
        }
        if (!inputRunId || (event.button !== 0 && event.button !== 2) || capturedPointer !== null) return;
        const point = pointerPoint(event);
        if (!point) return;

        event.preventDefault();
        pointerPosition = point;
        capturedPointer = event.pointerId;
        canvas.setPointerCapture(event.pointerId);
        updatePointerButtons(event);
    }

    function updatePointerButtons(event, allowPress = true) {
        // Chorded mouse presses/releases arrive as pointermove while another button is held.
        for (const button of pointerButtons) {
            const down = (event.buttons & button.mask) !== 0;
            if (!down) ignoredPointerButtons.delete(button.name);
            else if (ignoredPointerButtons.has(button.name)) continue;
            if (down === heldPointerButtons.has(button.name)) continue;

            if (down && !allowPress) {
                ignoredPointerButtons.add(button.name);
                continue;
            }

            const kind = down ? "pointerdown" : "pointerup";
            if (!inputQueue.enqueue({ kind, button: button.name, ...pointerPosition })) {
                clearPointerCapture();
                return;
            }

            if (down) heldPointerButtons.add(button.name);
            else heldPointerButtons.delete(button.name);
        }

        if (!heldPointerButtons.size) clearPointerCapture();
    }

    function releasePointer(event) {
        if (capturedPointer === null || capturedPointer !== event.pointerId) return;
        event.preventDefault();
        pointerPosition = pointerPoint(event) || pointerPosition;
        updatePointerButtons(event);
        clearPointerCapture();
    }

    function clearPointerCapture() {
        const pointer = capturedPointer;
        capturedPointer = null;
        heldPointerButtons.clear();
        ignoredPointerButtons.clear();
        if (pointer !== null && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    }

    function pressKey(event) {
        if (!inputRunId || document.activeElement !== canvas || event.isComposing
            || event.ctrlKey || event.metaKey || event.altKey) return;
        const key = window.BlackPyInput.normalizeKey(event.key);
        if (!key) return;

        event.preventDefault();
        const physicalKey = event.code || event.key;
        if (event.repeat || heldKeys.has(physicalKey)) return;

        if (inputQueue.enqueue({ kind: "keydown", key, ...pointerPosition })) {
            heldKeys.set(physicalKey, key);
        }
    }

    function releaseKey(event) {
        const physicalKey = event.code || event.key;
        const key = heldKeys.get(physicalKey);
        if (!key) return;

        heldKeys.delete(physicalKey);
        event.preventDefault();
        inputQueue.enqueue({ kind: "keyup", key, ...pointerPosition });
    }

    function releaseInput() {
        heldKeys.clear();
        clearPointerCapture();
        inputQueue.enqueue({ kind: "reset", ...pointerPosition });
    }

    function applyState(message) {
        if (!message || !Object.hasOwn(statusLabels, message.status)) {
            return;
        }

        const newRun = message.runId !== state.runId;
        state = {
            status: message.status,
            runId: message.runId,
            preparationId: message.preparationId || null,
            waiting: message.waiting === true,
            error: typeof message.error === "string" ? message.error : null,
            scene: message.scene?.active === true ? message.scene : null,
        };

        receivedSnapshot = true;
        reconnectAttempts = 0;
        connectionNotice = "";

        if (newRun) {
            actionNotice = "";
            clearTimeout(firstScene.timer);
            Object.assign(firstScene, { runId: null, startedHere: false, draws: 0, timer: null });
        }
        if (requestedRunId === state.runId) requestedRunId = null;
        if (newRun || state.status === "running") {
            showingLayout = false;
            layout.cancel();
            if (newRun) selectedId = null;
        }

        if (Array.isArray(message.output)) {
            renderOutput(message.output, newRun);
        }

        const adoptedAssets = newRun && adoptPreparedAssets();
        updateLookupName();
        cards.request();
        sceneMessage.hidden = state.scene === null || !state.scene.message;

        const sceneText = state.scene?.message || "";
        if (sceneMessage.textContent !== sceneText) {
            sceneMessage.textContent = sceneText;
        }

        canvas.setAttribute("aria-label", state.scene
            ? `움직이는 놀이 무대. ${sceneText}`
            : "캐릭터를 움직이는 무대. 가운데가 원점이며 오른쪽과 위쪽이 양수입니다.",);
        if (newRun && !adoptedAssets) void loadProject();
        if (state.waiting && state.scene) watchFirstScene();
        updateControls();
        requestDraw();
    }

    // Hidden pages draw nothing, and a page that only watches leaves the report to the one that started the run.
    function watchFirstScene() {
        if (firstScene.startedHere && document.hidden) reportFirstScene();
        else firstScene.timer ??= window.setTimeout(reportFirstScene, firstScene.startedHere ? 10000 : 3000);
    }

    function reportFirstScene() {
        if (!state.waiting || firstScene.reported === state.runId) return;
        firstScene.reported = state.runId;
        // The executor continues on its own when this report is lost.
        fetch("/api/shown", {
            method: "POST", headers: { "Content-Type": "application/json", "X-Playground-Token": token },
            body: JSON.stringify({ runId: state.runId }),
        }).catch(() => {});
    }

    function receiveState(text) {
        const late = Date.now() - Number(/^\{"type":"\w+","sent":(\d+)/.exec(text)?.[1]) > 100;

        if (!late && lateState.timer === null) {
            applyMessage(text);
            return;
        }

        // Only a snapshot carries the console, so the latest one is kept beside the latest scene.
        lateState.text = text;
        if (text.startsWith('{"type":"snapshot"')) lateState.output = text;
        lateState.timer ??= window.setTimeout(() => {
            const { text: latest, output } = lateState;
            Object.assign(lateState, { text: null, output: null, timer: null });
            if (output !== null && output !== latest) applyMessage(output);
            applyMessage(latest);
        }, 0);
    }

    function applyMessage(text) {
        try {
            const message = JSON.parse(text);
            if (!receivedSnapshot && message.type !== "snapshot") return;
            if (message.type === "snapshot" || message.type === "state") applyState(message);
        } catch {
            actionNotice = "화면 정보를 읽지 못했어요. 새로고침해 주세요.";
            updateControls();
        }
    }

    function renderOutput(lines, newRun) {
        const followOutput = newRun
            || consoleArea.scrollHeight - consoleArea.clientHeight - consoleArea.scrollTop < 48;
        const fragment = document.createDocumentFragment();

        for (const line of lines.slice(-1000)) {
            const element = document.createElement("div");
            element.className = line.stream === "stderr" ? "output-line stderr" : "output-line";
            element.textContent = typeof line.text === "string" ? line.text : "";
            fragment.appendChild(element);
        }

        outputLines.replaceChildren(fragment);
        outputCount = lines.length;
        outputPlaceholder.hidden = outputCount > 0 || textInput.current !== null;

        if (followOutput) {
            consoleArea.scrollTop = consoleArea.scrollHeight;
        }
    }

    async function sendAction(action) {
        if (!connected || !receivedSnapshot || requestPending) {
            return;
        }

        requestPending = true;
        displayInput.update(null, null);
        displayFeedback.textContent = "";
        actionNotice = "";
        updateControls();

        try {
            let requestBody;
            if (action === "run" || action === "restart") {
                progressNotice = "그림을 불러오는 중입니다.";
                updateControls();
                preparedAssets?.dispose();
                preparedAssets = await window.BlackPyColorAssets.prepare(token);
                if (leavingPage || !connected || !receivedSnapshot)
                    throw new Error("웹 화면 연결을 확인한 뒤 다시 시작해 주세요.");
                requestBody = JSON.stringify({ preparationId: preparedAssets.preparationId, waitForScreen: true });
                progressNotice = "실행을 준비하는 중입니다.";
                updateControls();
            }
            const response = await fetch(`/api/${action}`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Playground-Token": token },
                body: requestBody,
            },);
            const body = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(body.error || "실행 요청을 보내지 못했어요. 다시 눌러 주세요.");
            }

            if (body.status) {
                applyState(body);
            }
            // Keeps the notice steady until the run itself reports that it is waiting.
            if (body.runId && body.runId !== state.runId) requestedRunId = body.runId;

            if (body.runId === state.runId && body.preparationId === state.preparationId)
                adoptPreparedAssets();
            actionNotice = "";
        } catch (error) {
            preparedAssets?.dispose();
            preparedAssets = null;
            actionNotice = error instanceof Error ? error.message : "연결을 확인해 주세요.";
        } finally {
            progressNotice = "";
            requestPending = false;
            updateControls();
        }
    }

    function connect() {
        if (!token || leavingPage) {
            return;
        }

        clearTimeout(reconnectTimer);
        receivedSnapshot = false;
        const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const socketUrl = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
        const currentSocket = new WebSocket(socketUrl);
        socket = currentSocket;

        currentSocket.addEventListener("open", () => {
            if (socket !== currentSocket) return;
            connected = true;
            updateControls();
            stageChannel.postMessage("connected");
        },);

        currentSocket.addEventListener("message", event => {
            if (socket !== currentSocket) return;

            receiveState(event.data);
        },);

        currentSocket.addEventListener("close", () => {
            if (socket !== currentSocket || leavingPage) return;
            connected = false;
            receivedSnapshot = false;
            requestedRunId = null;
            clearTimeout(lateState.timer);
            Object.assign(lateState, { text: null, output: null, timer: null });
            reconnectAttempts += 1;

            if (reconnectAttempts < maximumReconnectAttempts) {
                connectionNotice = "연결이 끊어졌어요. 다시 연결하고 있어요.";
                reconnectTimer = window.setTimeout(connect, 1000);
            } else {
                connectionNotice = "실행 프로그램이 꺼졌어요. Python 파일을 다시 실행해 주세요.";
            }

            updateControls();
        },);

        currentSocket.addEventListener("error", () => {
            if (socket !== currentSocket) return;
            connected = false;
            updateControls();
        },);
    }

    // Another stage has connected. A disconnected tab whose token no longer works belongs to an earlier runtime.
    async function closeReplacedTab() {
        if (!token || connected || leavingPage) return;
        const usable = await fetch("/api/state", { headers: { "X-Playground-Token": token } })
            .then(response => response.ok, () => false);
        if (usable || connected || leavingPage) return;

        clearTimeout(reconnectTimer);
        socket?.close();
        socket = null;
        reconnectAttempts = maximumReconnectAttempts;
        connectionNotice = "새 창이 열렸어요. 이 창은 닫아도 돼요.";
        updateControls();
        // The notice stays when the browser refuses, such as after visiting other pages in this tab.
        window.close();
    }

    function resizeCanvas() {
        pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = logicalWidth * pixelRatio;
        canvas.height = logicalHeight * pixelRatio;
        requestDraw();
    }

    function requestDraw() {
        cards.request();
        if (drawRequested) return;
        drawRequested = true;

        window.requestAnimationFrame(() => {
            drawRequested = false;
            drawStage();
        },);
    }

    function drawStage() {
        context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        context.clearRect(0, 0, logicalWidth, logicalHeight);
        const scene = visibleScene();
        window.BlackPySceneRenderer.draw(context, scene, stageImages(), { showLabels: project?.showLabels !== false });
        const selected = selectedId && scene.sprites.find(sprite => sprite.id === selectedId);
        if (selected && selected.active !== false)
            window.BlackPySceneRenderer.drawSelection(context, selected);
        const board = selectedId && layoutVisible()
            && scene.displays.find(display => window.BlackPyLayout.displayId(display) === selectedId);
        if (board) window.BlackPySceneRenderer.drawSelection(context, { x: board.x, y: board.y, heading: 0,
            width: window.BlackPyDisplay.width * board.scale, height: window.BlackPyDisplay.height * board.scale });
        // Several drawn scenes show that the whole path to the screen is running, not only its first step.
        if (state.waiting && state.scene && firstScene.runId === state.runId && ++firstScene.draws >= 3)
            reportFirstScene();
    }

    const paletteTabs = [
        { tab: document.getElementById("blocks-tab"), panel: document.getElementById("blocks-panel"),
            title: "블록 모음", badge: "클릭해서 복사" },
        { tab: document.getElementById("resources-tab"), panel: document.getElementById("resources-panel"),
            title: "리소스", badge: "끌어서 놓기" },
    ];

    function showPaletteTab(selected) {
        for (const { tab, panel } of paletteTabs) {
            const shown = tab === selected.tab;
            tab.setAttribute("aria-selected", String(shown));
            tab.tabIndex = shown ? 0 : -1;
            panel.hidden = !shown;
        }
        document.getElementById("palette-title").textContent = selected.title;
        document.getElementById("palette-badge").textContent = selected.badge;
    }

    function movePaletteTab(event) {
        const current = paletteTabs.findIndex(({ tab }) => tab === event.target);
        const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: paletteTabs.length - 1 }[event.key];
        if (current < 0 || next === undefined) return;
        event.preventDefault();
        const selected = paletteTabs[(next + paletteTabs.length) % paletteTabs.length];
        showPaletteTab(selected);
        selected.tab.focus();
    }

    function showPaletteToggle() {
        const open = !document.documentElement.classList.contains("palette-folded");
        paletteToggle.setAttribute("aria-expanded", String(open));
        paletteToggle.setAttribute("aria-label", open ? "블록 모음 접기" : "블록 모음 펴기");
    }

    function togglePalette() {
        const folded = document.documentElement.classList.toggle("palette-folded");
        showPaletteToggle();
        // Every run has its own port, which cookies ignore unlike the other browser storage.
        try {
            document.cookie = `blackpy-palette=${folded ? "folded" : "open"}; Max-Age=31536000; Path=/; SameSite=Strict`;
        } catch { /* Folding works even when it cannot be remembered. */ }
    }

    // Moving focus before the request lets the first key press reach the new run.
    startButton.addEventListener("click", () => {
        canvas.focus({ preventScroll: true });
        void sendAction("run");
    },);
    stopButton.addEventListener("click", () => sendAction("stop"));
    resetButton.addEventListener("click", () => sendAction("reset"));
    restartButton.addEventListener("click", () => {
        canvas.focus({ preventScroll: true });
        void sendAction("restart");
    },);
    paletteToggle.addEventListener("click", togglePalette);
    for (const item of paletteTabs) {
        item.tab.addEventListener("click", () => showPaletteTab(item));
        item.tab.addEventListener("keydown", movePaletteTab);
    }
    paletteSearch.addEventListener("input", () => {
        renderPalette();
        cardArea.scrollTop = 0;
    });
    canvas.addEventListener("pointerdown", pressPointer);
    window.addEventListener("pointermove", event => layout.move(event));
    window.addEventListener("pointerup", event => layout.release(event));
    window.addEventListener("pointercancel", () => layout.cancel());
    window.addEventListener("dragover", event => layout.dragOver(event));
    window.addEventListener("dragleave", () => layout.endDragOver());
    window.addEventListener("drop", event => { void layout.drop(event); });
    // The chosen scoreboard stays chosen, so Delete works right after closing its input.
    const closeDisplayInput = () => {
        if (requestPending) return;
        displayInput.update(null, null);
        updateControls();
        canvas.focus({ preventScroll: true });
    };
    document.getElementById("display-input-cancel").addEventListener("click", closeDisplayInput);
    displayInput.elements.answer.addEventListener("keydown", event => {
        if (event.key === "Escape" && !event.isComposing) closeDisplayInput();
    });
    canvas.addEventListener("pointerup", releasePointer);
    canvas.addEventListener("pointercancel", releaseInput);
    canvas.addEventListener("lostpointercapture", () => {
        if (capturedPointer !== null) releaseInput();
    },);
    canvas.addEventListener("contextmenu", event => event.preventDefault());
    canvas.addEventListener("pointermove", event => {
        if (!inputRunId) return;
        const point = pointerPoint(event);

        if (point) {
            pointerPosition = point;
            inputQueue.enqueue({ kind: "pointermove", ...point });
        }

        if (capturedPointer === event.pointerId) updatePointerButtons(event, Boolean(point));
    },);
    canvas.addEventListener("keydown", pressKey);
    canvas.addEventListener("focus", updateInput);
    canvas.addEventListener("blur", () => {
        releaseInput();
        updateInput();
    },);
    window.addEventListener("keyup", releaseKey);
    window.addEventListener("keydown", pressEditKey);
    window.addEventListener("blur", releaseInput);
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) releaseInput();
        if (state.waiting && state.scene) watchFirstScene();
    },);
    window.addEventListener("resize", resizeCanvas);
    stageChannel.addEventListener("message", () => { void closeReplacedTab(); });
    window.addEventListener("pagehide", () => {
        releaseInput();
        textInput.update(null, null);
        displayInput.update(null, null);
        leavingPage = true;
        preparedAssets?.dispose();
        preparedAssets = null;
        clearTimeout(reconnectTimer);
        socket?.close();
    },);

    if (!token) {
        connectionNotice = "VS Code에서 Python 파일을 실행해 이 화면을 다시 열어 주세요.";
    }

    window.BlackPyDisplay.drawThumbnail(document.getElementById("display-sample-picture"),
        { name: "점수판", variable: "", text: "—" });
    showPaletteToggle();
    resizeCanvas();
    renderPalette();
    updateControls();
    connect();
    void loadProject();
})();
