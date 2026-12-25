import { readFile } from "node:fs/promises";

const web = new URL("../src/BlackThunder.BlackPy/wwwroot/", import.meta.url);

// The page loads the character drawings before the stage renderer that uses them.
export const rendererSource = (await Promise.all(["characters.js", "scene.js"]
    .map(name => readFile(new URL(name, web), "utf8")))).join("\n");

// Node has no canvas geometry, so shapes only accept the calls that build them.
export class Path2D {
    constructor() {
        return new Proxy(this, { get: () => () => {} });
    }
}

export class DOMMatrix {}
