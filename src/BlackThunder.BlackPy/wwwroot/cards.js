"use strict";

// Shows one card for every object on the stage, clones included.
(() => {
    const interval = 200;
    const number = value => {
        const rounded = Math.round(value);
        return String(Object.is(rounded, -0) ? 0 : rounded);
    };
    const direction = heading => number(((heading % 360) + 360) % 360 >= 359.5 ? 0 : ((heading % 360) + 360) % 360);
    const condition = sprite => sprite.active === false ? "꺼짐" : sprite.visible === false ? "숨김" : "보임";

    /**
     * The host supplies sprites(), run() (null before a run), selected(), select(id), thumbnailKey(sprite) and thumbnail(canvas, sprite).
     */
    class InstanceCards {
        constructor(list, empty, host) {
            this.list = list;
            this.empty = empty;
            this.host = host;
            this.cards = new Map();
            this.numbers = new Map();
            this.run = undefined;
            this.updated = -Infinity;
            this.timer = null;
        }

        // The stage may ask sixty times a second; the cards follow about five times.
        request() {
            if (this.timer !== null) return;
            const wait = this.updated + interval - performance.now();
            if (wait <= 0) this.update();
            else this.timer = window.setTimeout(() => { this.timer = null; this.update(); }, wait);
        }

        update() {
            this.updated = performance.now();
            const sprites = this.host.sprites();
            const selected = this.host.selected();
            // Before a run nothing is cloned, and an edit renumbers the characters themselves.
            if (this.host.run() === null || this.run !== this.host.run()) {
                this.run = this.host.run();
                this.numbers.clear();
            }

            const sharing = new Map();
            for (const sprite of sprites) sharing.set(sprite.label, (sharing.get(sprite.label) || 0) + 1);

            const present = new Set();
            sprites.forEach((sprite, index) => {
                present.add(sprite.id);
                let card = this.cards.get(sprite.id);
                if (!card) this.cards.set(sprite.id, card = this.create(sprite.id));
                this.fill(card, sprite, this.title(sprite, sharing.get(sprite.label)), sprite.id === selected);
                // Cards already in place keep their focus and the scroll position.
                if (this.list.children[index] !== card.button)
                    this.list.insertBefore(card.button, this.list.children[index] || null);
            });

            for (const [id, card] of this.cards) {
                if (present.has(id)) continue;
                card.button.remove();
                this.cards.delete(id);
            }

            this.empty.hidden = sprites.length > 0;
        }

        // A number stays with its object for the whole run, even after others disappear.
        title(sprite, sharing) {
            let known = this.numbers.get(sprite.label);
            if (!known) this.numbers.set(sprite.label, known = new Map());
            if (!known.has(sprite.id)) known.set(sprite.id, known.size + 1);
            const order = known.get(sprite.id);
            return sharing > 1 || order > 1 ? `${sprite.label} ${order}` : sprite.label;
        }

        create(id) {
            const make = (tag, className) => {
                const element = document.createElement(tag);
                element.className = className;
                return element;
            };
            const button = make("button", "instance-card");
            button.type = "button";
            const picture = make("canvas", "instance-picture");
            picture.width = picture.height = 72;
            const text = make("span", "instance-text");
            const name = make("strong", "instance-name");
            const place = make("span", "instance-place");
            const state = make("span", "instance-state");
            text.append(name, place);
            button.append(picture, text, state);
            // Keys keep reaching the running stage after a card is pressed.
            button.addEventListener("mousedown", event => event.preventDefault());
            button.addEventListener("click", () => this.host.select(this.host.selected() === id ? null : id));
            return { button, picture, name, place, state, shown: {} };
        }

        fill(card, sprite, title, selected) {
            const { shown } = card;
            const change = (key, value, apply) => {
                if (shown[key] === value) return;
                shown[key] = value;
                apply(value);
            };
            change("name", title, value => { card.name.textContent = value; card.button.title = value; });
            change("place", `x ${number(sprite.x)} · y ${number(sprite.y)} · ${direction(sprite.heading)}°`,
                value => { card.place.textContent = value; });
            change("state", condition(sprite), value => {
                card.state.textContent = value;
                card.button.dataset.state = { 보임: "visible", 숨김: "hidden", 꺼짐: "inactive" }[value];
            });
            change("selected", String(selected), value => card.button.setAttribute("aria-pressed", value));
            change("picture", this.host.thumbnailKey(sprite), () => this.host.thumbnail(card.picture, {
                ...sprite, heading: 0, drawingHeadingOffset: 0, flipHorizontal: false, flipVertical: false, opacity: 1,
            }));
        }
    }

    const api = Object.freeze({ InstanceCards });
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.BlackPyCards = api;
})();
