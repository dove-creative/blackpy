"use strict";

// Arranges the characters before a run: dragging on the stage, the tray below it and dropped picture files.
(() => {
    const maximumFileBytes = 5 * 1024 * 1024;
    const minimumGrab = 24;
    const droppedGap = 40;
    const limit = (value, edge) => Math.round(Math.max(-edge, Math.min(edge, value)));
    const stagePosition = point => ({ x: limit(point.x, 400), y: limit(point.y, 300) });

    /** Finds the front character under a stage point, using the turned box that the run also uses. */
    function hitSprite(sprites, point) {
        for (let index = sprites.length - 1; index >= 0; index--) {
            const sprite = sprites[index];
            if (sprite.active === false || sprite.visible === false) continue;
            const angle = sprite.heading * Math.PI / 180;
            const dx = point.x - sprite.x, dy = point.y - sprite.y;
            const along = dx * Math.cos(angle) + dy * Math.sin(angle);
            const across = dy * Math.cos(angle) - dx * Math.sin(angle);
            if (Math.abs(along) <= Math.max(sprite.width, minimumGrab) / 2
                && Math.abs(across) <= Math.max(sprite.height, minimumGrab) / 2) return index;
        }
        return -1;
    }

    // Stands for an object that is still being dragged out of the resources.
    const placingId = "placing";
    const displayId = display => `display:${display.name}`;
    // Looks like the scoreboard the executor will add.
    const newDisplay = Object.freeze({ name: "점수판", variable: "", text: "—", x: 0, y: 0, scale: 0.8 });

    const inside = (element, event) => {
        const box = element.getBoundingClientRect();
        return event.clientX >= box.left && event.clientX <= box.left + box.width
            && event.clientY >= box.top && event.clientY <= box.top + box.height;
    };

    const carriesFiles = event => [...(event.dataTransfer?.types || [])].includes("Files");

    /**
     * The host supplies the project view: ready(), sprites(), point(event), place(request), addPicture(file, request),
     * showLayout(), redraw(), notify(message), selected(), select(id) and thumbnail(canvas, sprite).
     * For more objects of a character it supplies addCopy(name, position). For scoreboards it supplies addDisplay(position), placeDisplay(name, position), openDisplay(display)
     * and displayThumbnail(canvas, display).
     */
    class StageLayout {
        constructor(elements, host) {
            this.elements = elements;
            this.host = host;
            this.drag = null;
            this.rendered = null;
            const { sample } = elements;
            sample.addEventListener("pointerdown", event => {
                if (event.button !== 0 || !host.ready()) return;
                event.preventDefault();
                host.showLayout();
                this.beginDisplay(event, sample, newDisplay, { x: 0, y: 0 }, true);
            });
            sample.addEventListener("click", event => {
                if (event.detail !== 0 || !host.ready()) return;
                host.showLayout();
                void this.finish(() => host.addDisplay({ x: 0, y: 0 }));
            });
        }

        // Where the dragged character is shown until the executor has saved it.
        preview(sprites) {
            const drag = this.drag;
            if (!drag?.moved || drag.display) return sprites;
            if (drag.adds) return drag.onStage
                ? [...sprites, { ...drag.sprite, ...drag.position, id: placingId, active: true, visible: true }] : sprites;
            return sprites.map((sprite, index) => index !== drag.index ? sprite : {
                ...sprite, ...drag.position, active: drag.onStage, visible: drag.onStage && drag.shown,
            });
        }

        previewDisplays(displays) {
            const drag = this.drag;
            if (!drag?.moved || !drag.display) return displays;
            const others = drag.adds ? displays : displays.filter(display => display.name !== drag.display.name);
            return drag.onStage ? [...others, { ...drag.display, ...drag.position }] : others;
        }

        render(signature, disabled) {
            const { tray, items, empty, resources, resourceItems, resourcesHelp, resourcesEmpty } = this.elements;
            tray.classList.toggle("is-disabled", disabled);
            resources.classList.toggle("is-disabled", disabled);
            // Rebuilding the list would drop the pointer capture of the item being dragged.
            if (this.drag || this.rendered === signature) return;
            this.rendered = signature;
            const waiting = this.host.sprites().map((sprite, index) => ({ sprite, index }))
                .filter(({ sprite }) => sprite.active === false);
            empty.hidden = waiting.length > 0;
            items.replaceChildren(...waiting.map(({ sprite, index }) => this.createItem(sprite, index)));

            const characters = new Map();
            for (const sprite of this.host.sprites()) {
                if (!characters.has(sprite.label)) characters.set(sprite.label, { sprite, count: 0 });
                if (sprite.active !== false) characters.get(sprite.label).count++;
            }
            resourceItems.replaceChildren(...[...characters.values()].map(({ sprite, count }) =>
                this.createResource(sprite, count)));
            resourcesHelp.hidden = characters.size === 0;
            resourcesEmpty.hidden = characters.size > 0;
        }

        createResource(sprite, count) {
            const button = this.createCard(sprite, `${sprite.label}, 무대에 ${count}개. 누르면 무대 가운데에 하나 더 놓아요.`);
            const amount = document.createElement("span");
            amount.className = "resource-count";
            amount.textContent = `무대에 ${count}개`;
            button.append(amount);
            button.addEventListener("pointerdown", event => {
                if (event.button !== 0 || !this.host.ready()) return;
                event.preventDefault();
                this.host.showLayout();
                this.hold(event, button, { x: 0, y: 0 }, {
                    sprite, adds: true, onStage: false, position: { x: 0, y: 0 },
                });
            });
            button.addEventListener("click", event => {
                if (event.detail !== 0 || !this.host.ready()) return;
                this.host.showLayout();
                void this.finish(() => this.host.addCopy(sprite.label, { x: 0, y: 0 }));
            });
            return button;
        }

        createCard(sprite, description) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "tray-item";
            button.setAttribute("aria-label", description);
            const picture = document.createElement("canvas");
            picture.width = picture.height = 96;
            this.host.thumbnail(picture, sprite);
            const label = document.createElement("span");
            label.textContent = sprite.label;
            button.append(picture, label);
            return button;
        }

        createItem(sprite, index) {
            const button = this.createCard(sprite, `${sprite.label}, 숨겨 둔 재료. 누르면 무대에 꺼내요.`);
            button.setAttribute("aria-pressed", String(sprite.id === this.host.selected()));
            button.addEventListener("pointerdown", event => {
                if (event.button !== 0 || !this.host.ready()) return;
                event.preventDefault();
                this.host.showLayout();
                this.begin(event, button, index, { x: 0, y: 0 });
                this.host.select(sprite.id);
            });
            // Only a key press arrives without a preceding pointer.
            button.addEventListener("click", event => {
                if (event.detail === 0 && this.host.ready()) void this.save(index, sprite, true);
            });
            return button;
        }

        // Dragging a character
        press(event) {
            const point = this.host.point(event);
            const sprites = this.host.sprites();
            const index = point ? hitSprite(sprites, point) : -1;
            if (index < 0) {
                this.host.select(null);
                return false;
            }
            event.preventDefault();
            this.begin(event, this.elements.stage, index,
                { x: sprites[index].x - point.x, y: sprites[index].y - point.y });
            this.host.select(sprites[index].id);
            return true;
        }

        /** Starts moving a scoreboard. A press that never moves opens it on release. */
        pressDisplay(event, display) {
            const point = this.host.point(event);
            event.preventDefault();
            this.beginDisplay(event, this.elements.stage, display,
                { x: display.x - point.x, y: display.y - point.y }, false);
            this.host.select(displayId(display));
        }

        begin(event, source, index, offset) {
            const sprite = this.host.sprites()[index];
            this.hold(event, source, offset, {
                index, sprite, onStage: sprite.active !== false,
                shown: sprite.active === false || sprite.visible !== false, position: { x: sprite.x, y: sprite.y },
            });
        }

        beginDisplay(event, source, display, offset, adds) {
            this.hold(event, source, offset, {
                display, adds, onStage: !adds, position: { x: display.x, y: display.y },
            });
        }

        hold(event, source, offset, subject) {
            this.cancel();
            this.drag = {
                ...subject, source, offset, pointer: event.pointerId, moved: false,
                startX: event.clientX, startY: event.clientY,
            };
            source.setPointerCapture(event.pointerId);
        }

        move(event) {
            const drag = this.drag;
            if (!drag || drag.pointer !== event.pointerId) return;
            if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;

            drag.moved = true;
            const point = this.host.point(event);
            drag.onStage = point !== null;
            if (point) drag.position = stagePosition({ x: point.x + drag.offset.x, y: point.y + drag.offset.y });
            const { ghost, tray } = this.elements;
            tray.classList.toggle("is-target", !drag.display && !drag.adds && !drag.sprite.placed
                && !point && inside(tray, event));
            // The stage itself draws the subject while the pointer is over it.
            if (ghost.hidden && !point) {
                ghost.classList.toggle("is-display", Boolean(drag.display));
                ghost.width = drag.display ? 220 : 96;
                ghost.height = drag.display ? 110 : 96;
                if (drag.display) this.host.displayThumbnail(ghost, drag.display);
                else this.host.thumbnail(ghost, drag.sprite);
            }
            ghost.hidden = point !== null;
            ghost.style.left = `${event.clientX}px`;
            ghost.style.top = `${event.clientY}px`;
            this.host.redraw();
        }

        release(event) {
            const drag = this.drag;
            if (!drag || drag.pointer !== event.pointerId) return;
            this.move(event);
            if (drag.display) return this.releaseDisplay(drag);
            if (drag.adds) {
                if (!drag.moved || !drag.onStage) return this.cancel();
                this.settle(drag);
                return void this.finish(() => this.host.addCopy(drag.sprite.label, drag.position));
            }
            const { moved, onStage, position, sprite, index } = drag;
            const toTray = !onStage && inside(this.elements.tray, event);
            if (!moved || (!onStage && !toTray) || (toTray && sprite.active === false)) return this.cancel();
            if (toTray && sprite.placed) {
                this.cancel();
                return this.host.notify("더 놓은 캐릭터는 재료 칸에 넣을 수 없어요. 지우려면 고른 뒤 Delete를 눌러요.");
            }

            this.settle(drag);
            // A character that goes to the tray keeps its place on the stage for its clones.
            void this.save(index, toTray ? sprite : { ...sprite, ...position }, onStage);
        }

        releaseDisplay(drag) {
            if (!drag.moved || !drag.onStage) {
                this.cancel();
                if (!drag.moved && !drag.adds) this.host.openDisplay(drag.display);
                return;
            }

            this.settle(drag);
            void this.finish(() => drag.adds ? this.host.addDisplay(drag.position)
                : this.host.placeDisplay(drag.display.name, drag.position));
        }

        // The subject stays where it was dropped while saving, and the pointer no longer moves it.
        settle(drag) {
            this.releaseCapture(drag);
            drag.pointer = null;
        }

        save(index, sprite, active) {
            return this.finish(() =>
                this.host.place({ index, name: sprite.label, x: sprite.x, y: sprite.y, active }));
        }

        async finish(change) {
            try {
                await change();
            } catch (error) {
                this.host.notify(error instanceof Error ? error.message : "배치를 저장하지 못했어요.");
            } finally {
                this.cancel();
            }
        }

        cancel() {
            const drag = this.drag;
            this.drag = null;
            this.elements.ghost.hidden = true;
            this.elements.tray.classList.toggle("is-target", false);
            if (!drag) return;
            this.releaseCapture(drag);
            this.host.redraw();
        }

        releaseCapture({ source, pointer }) {
            if (pointer !== null && source.hasPointerCapture(pointer)) source.releasePointerCapture(pointer);
        }

        // Dropping picture files
        dragOver(event) {
            if (!carriesFiles(event)) return;
            // Without this the browser would leave the stage and open the picture.
            event.preventDefault();
            const { stage, tray } = this.elements;
            const onStage = inside(stage, event);
            const allowed = this.host.ready() && (onStage || inside(tray, event));
            event.dataTransfer.dropEffect = allowed ? "copy" : "none";
            stage.classList.toggle("is-target", allowed && onStage);
            tray.classList.toggle("is-target", allowed && !onStage);
        }

        endDragOver() {
            this.elements.stage.classList.toggle("is-target", false);
            this.elements.tray.classList.toggle("is-target", false);
        }

        async drop(event) {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            this.endDragOver();
            const files = [...event.dataTransfer.files];
            const point = inside(this.elements.stage, event) ? this.host.point(event) : null;
            if (!this.host.ready()) return this.host.notify("중지한 뒤 그림을 넣어 주세요.");
            if (!point && !inside(this.elements.tray, event))
                return this.host.notify("그림을 무대나 재료 칸에 놓아 주세요.");

            this.host.showLayout();
            const problems = [];
            for (const [order, file] of files.entries()) {
                try {
                    if (file.size > maximumFileBytes)
                        throw new Error(`이미지는 5MB 이하의 파일을 사용해 주세요: ${file.name}`);
                    const position = point
                        ? stagePosition({ x: point.x + order * droppedGap, y: point.y }) : { x: 0, y: 0 };
                    await this.host.addPicture(file, { ...position, active: point !== null });
                } catch (error) {
                    problems.push(error instanceof Error ? error.message : `그림을 넣지 못했어요: ${file.name}`);
                }
            }
            if (problems.length > 0) this.host.notify(problems.join(" "));
        }
    }

    const api = Object.freeze({ StageLayout, displayId, placingId, hitSprite, stagePosition });
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.BlackPyLayout = api;
})();
