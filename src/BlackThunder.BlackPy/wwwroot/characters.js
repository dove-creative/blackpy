"use strict";

// BlackPy's built-in characters, soft shapes with a thin outline.
// Each one is drawn at its stage size around (0, 0) and faces right.
// Every part is painted by soft(): a lit base, one crescent of shade and a thin outline in a dark
// tone of the character (light always comes from the upper left), so the twelve drawings read as one family.
(() => {
    const INK = "#41303f";
    const CREAM = "#fff4e1";
    const BLUSH = "#ff8f8a";
    const GLASS = "#c9ecf5";

    // Color --------------------

    const parse = (color) => {
        let hex = String(color).trim().replace("#", "");
        if (hex.length === 3) hex = [...hex].map((digit) => digit + digit).join("");
        const value = Number.parseInt(hex.slice(0, 6), 16);
        return Number.isNaN(value) ? [200, 200, 200] : [value >> 16 & 255, value >> 8 & 255, value & 255];
    };
    const text = (rgb) => `rgb(${rgb.map((part) => Math.round(Math.max(0, Math.min(255, part)))).join(",")})`;
    const toRgb = (color) => Array.isArray(color) ? color :
        color.startsWith("rgb") ? color.match(/\d+/g).map(Number) : parse(color);
    const mix = (a, b, amount) => {
        const from = toRgb(a), to = toRgb(b);
        return text(from.map((part, index) => part + (to[index] - part) * amount));
    };
    // Multiplying a color by itself keeps shadows warm and saturated instead of gray.
    const SHADOW_TINT = [0.82, 0.7, 0.86];
    const deep = (color, amount) => text(toRgb(color).map((part, index) => {
        const mixed = part + (part * part / 255 - part) * amount;
        return mixed * (1 + (SHADOW_TINT[index] - 1) * amount);
    }));
    // The factor a shadow multiplies by, so markings under it keep their own hue.
    const veil = (color, amount) => {
        const base = toRgb(color), dark = toRgb(deep(color, amount));
        return text(base.map((part, index) => 255 * dark[index] / Math.max(part, 1)));
    };
    const lit = (color, amount) => mix(color, "#fffaf0", amount);

    // One outline color per character, a dark tone of its main color.
    const outlineOf = (color) => {
        const [red, green, blue] = toRgb(color).map((part) => part / 255);
        const high = Math.max(red, green, blue), low = Math.min(red, green, blue), range = high - low,
            light = (high + low) / 2;
        if (!range) return "#5c5260";
        const saturation = range / (1 - Math.abs(2 * light - 1));
        let hue = 60 * (high === red ? ((green - blue) / range + 6) % 6 : high === green ? (blue - red) / range + 2 :
            (red - green) / range + 4);
        if (hue > 25 && hue < 70) hue -= (hue - 20) * 0.38;
        return light > 0.86 ? `hsl(${hue} 27% 43%)` : `hsl(${hue} ${Math.min(62, saturation * 72)}% 32%)`;
    };
    const OUTLINE = 1.9;
    let edge = "#5c5260";

    // Shapes --------------------

    const path = (data) => new Path2D(data);
    const oval = (x, y, rx, ry = rx, angle = 0) => {
        const shape = new Path2D();
        shape.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
        return shape;
    };
    const box = (x, y, width, height, radius) => {
        const shape = new Path2D();
        shape.roundRect(x, y, width, height, radius);
        return shape;
    };
    const rounded = (points, radius) => {
        const shape = new Path2D();
        const last = points[points.length - 1], first = points[0];
        shape.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
        points.forEach((point, index) => {
            const next = points[(index + 1) % points.length];
            shape.arcTo(point[0], point[1], next[0], next[1], Array.isArray(radius) ? radius[index % radius.length] :
                radius);
        });
        shape.closePath();
        return shape;
    };
    // A soft tube along a cubic curve; the half width eases from one end to the other.
    const tube = (p0, p1, p2, p3, startWidth, endWidth, middleWidth = (startWidth + endWidth) / 2) => {
        const steps = 28, left = [], right = [];
        let angle = 0, startAngle = 0;
        for (let index = 0; index <= steps; index++) {
            const t = index / steps, u = 1 - t;
            const at = (axis) =>
                u * u * u * p0[axis] + 3 * u * u * t * p1[axis] + 3 * u * t * t * p2[axis] + t * t * t * p3[axis];
            const slope = (axis) =>
                u * u * (p1[axis] - p0[axis]) + 2 * u * t * (p2[axis] - p1[axis]) + t * t * (p3[axis] - p2[axis]);
            angle = Math.atan2(slope(1), slope(0));
            if (index === 0) startAngle = angle;
            const ease = t * t * (3 - 2 * t), bulge = middleWidth - (startWidth + endWidth) / 2;
            const half = (startWidth + (endWidth - startWidth) * ease + bulge * Math.sin(Math.PI * t) ** 1.2) / 2;
            left.push([at(0) + Math.sin(angle) * half, at(1) - Math.cos(angle) * half]);
            right.push([at(0) - Math.sin(angle) * half, at(1) + Math.cos(angle) * half]);
        }
        const shape = new Path2D();
        left.forEach(([x, y]) => shape.lineTo(x, y));
        shape.arc(p3[0], p3[1], endWidth / 2, angle - Math.PI / 2, angle + Math.PI / 2);
        right.reverse().forEach(([x, y]) => shape.lineTo(x, y));
        shape.arc(p0[0], p0[1], startWidth / 2, startAngle + Math.PI / 2, startAngle + Math.PI * 1.5);
        shape.closePath();
        return shape;
    };
    const limb = (x1, y1, x2, y2, startWidth, endWidth = startWidth) =>
        tube([x1, y1], [x1 + (x2 - x1) / 3, y1 + (y2 - y1) / 3], [x1 + (x2 - x1) * 2 / 3, y1 + (y2 - y1) * 2 / 3],
            [x2, y2], startWidth, endWidth);

    // Painting --------------------

    const fill = (context, shape, color, alpha = 1) => {
        context.save();
        context.globalAlpha *= alpha;
        context.fillStyle = color;
        context.fill(shape);
        context.restore();
    };
    const line = (context, shape, color, width) => {
        context.save();
        context.lineCap = context.lineJoin = "round";
        context.strokeStyle = color;
        context.lineWidth = width;
        context.stroke(shape);
        context.restore();
    };
    // details() draws markings clipped to the part, under the shade and the rim.
    const soft = (context, shape, color, { shift = [3, 4], rim = OUTLINE, shade = 0.34, details } = {}) => {
        context.save();
        context.fillStyle = deep(color, shade);
        context.fill(shape);
        context.clip(shape);
        context.fillStyle = color;
        context.fill(shape);
        if (details) details(context);
        // Shade: everything of the part that the shifted copy does not cover.
        const crescent = new Path2D();
        crescent.rect(-200, -200, 400, 400);
        crescent.addPath(shape, new DOMMatrix([1, 0, 0, 1, -shift[0], -shift[1]]));
        context.globalCompositeOperation = "multiply";
        context.fillStyle = veil(color, shade);
        context.fill(crescent, "evenodd");
        context.globalCompositeOperation = "source-over";
        context.restore();
        line(context, shape, edge, rim);
    };
    // A shadow cast by one part on another; call it from details().
    const cast = (context, shape, color, amount) => {
        context.save();
        context.globalCompositeOperation = "multiply";
        fill(context, shape, veil(color, amount));
        context.restore();
    };
    const inside = (context, shape, draw) => {
        context.save();
        context.clip(shape);
        draw(context);
        context.restore();
    };

    // Faces --------------------

    const eye = (context, x, y, size = 1) => {
        fill(context, oval(x, y, 3.1 * size, 3.9 * size), INK);
        fill(context, oval(x - 0.9 * size, y - 1.5 * size, 1.15 * size), "#fff");
    };
    const blush = (context, x, y, size = 1) => fill(context, oval(x, y, 4.6 * size, 3 * size), BLUSH, 0.55);
    const smile = (context, x, y, width) =>
        line(context, path(`M${x - width / 2} ${y}Q${x} ${y + width * 0.55} ${x + width / 2} ${y}`), INK, 1.7);
    const laugh = (context, x, y, width) => {
        const half = width / 2;
        const left = x - half, right = x + half, low = y + width * 0.8;
        const mouth = path(`M${left} ${y}Q${x} ${y + 1.6} ${right} ${y}C${right} ${low} ${left} ${low} ${left} ${y}Z`);
        fill(context, mouth, INK);
        line(context, mouth, INK, 1.2);
        inside(context, mouth, () => fill(context, oval(x, y + width * 0.66, half * 0.75, width * 0.26), "#ff8d8d"));
    };
    // Nose and the two small curves of an animal mouth.
    const muzzle = (context, x, y, color) => {
        fill(context, rounded([[x - 3.4, y - 1.9], [x + 3.4, y - 1.9], [x, y + 2.6]], 1.4), color);
        for (const side of [-1, 1]) {
            line(context, path(`M${x} ${y + 2}Q${x + side * 0.6} ${y + 5.4} ${x + side * 4.4} ${y + 4.6}`), INK, 1.4);
        }
    };

    // Characters --------------------

    const cat = (context, color) => {
        const far = deep(color, 0.36), stripe = deep(color, 0.6), pink = "#ffb3a6";
        const head = path("M-20-10C-20-19-15.8-23-15-29C-14.4-34-14.4-39.5-13.6-43.5C-12.8-47.6-9.2-48.4-6-46" +
            "C-2-43 1.4-38 5.8-36.6C10.5-37.4 15.5-37.4 20.2-36.6C24.6-38 27-43 30-45.8" +
                "C33.2-48.4 36.6-47.2 37.2-43.2C37.8-39 38-34 37.6-28.6C37.8-23.4 43-18.6 43-10" +
                    "C43 5 31 13.5 12 13.5C-8 13.5-20 5-20-10Z");
        const body = path("M-12 3C-26 3-34 10-34.5 21C-34.8 27-37 32-39 37.5C-41 43.5-38.5 47.4-34 47.4" +
            "L-27.5 47.4C-24 47.4-22.6 45-22 42.5C-21 38-18.5 35.5-14 35.5C-9 37-5 37 0 36.6" +
                "C6 36.4 8 38.6 8.6 42.5C8.8 45.6 10.4 47.4 13.4 47.4L21.5 47.4C26 47.4 27 44 26 40.5" +
                    "C25 36 25.6 32 27.5 27C32 14 18 3-12 3Z");

        soft(context, tube([-28, 18], [-41, 19], [-42, 3], [-34.5, -11], 10, 10), color, {
            details: () => { fill(context, oval(-33.5, -14, 8.5, 8), CREAM); line(context, path("M-46 3.4" +
                "L-30 6.6"), stripe, 3.4); },
        });
        const paw = (x, y) => () => fill(context, oval(x, y, 8, 5), deep(CREAM, 0.32));
        soft(context, limb(-17, 29, -7.5, 41.4, 14, 11), far, { shift: [2, 2], details: paw(-6, 47) });
        // The far front leg reaches forward so the walk clearly heads right.
        soft(context, tube([17, 22], [24, 29], [30, 33], [35, 40], 15, 11.4), far, { shift: [2, 2], details: paw(37,
            45.4) });
        soft(context, body, color, {
            details: () => {
                fill(context, oval(26, 17, 11, 12), CREAM);
                fill(context, oval(-32, 48, 11, 7), CREAM);
                fill(context, oval(18, 48, 12, 7), CREAM);
                line(context, path("M-29 1L-25.4 13M-20-2L-17.6 12"), stripe, 3.6);
                cast(context, oval(11, 1, 30, 16.5), color, 0.5);
            },
        });
        soft(context, head, color, {
            details: () => {
                fill(context, rounded([[-10.8, -43], [0.4, -33.6], [-10.4, -28.6]], 2.4), pink);
                fill(context, rounded([[34, -43], [25.4, -34], [34.4, -28.6]], 2.4), pink);
                line(context, path("M8.6-39L10.8-30.4M16-40L16.6-27.4M23.2-39L22-30.4"), stripe, 3.4);
                line(context, path("M-24-13.4L-13.4-11.4M-23-3.6L-13-4.4"), stripe, 3.2);
                fill(context, path("M8.5 6C8.5-3 17-6.4 24.5-6.4C32-6.4 41-3 41 6C41 16 8.5 16 8.5 6Z"), CREAM);
                blush(context, 3.6, 0.4);
                blush(context, 40.6, 0.4, 0.85);
            },
        });
        eye(context, 12, -9.6, 1.14);
        eye(context, 34.4, -9.6, 1.04);
        muzzle(context, 24.6, -1.6, "#e8707a");
    };

    const rabbit = (context, color) => {
        const far = deep(color, 0.24), pink = "#ffb9c4", white = "#ffffff";
        const head = path("M-13.5 0C-13.5-14-2-23 14-23C30-23 40.8-13 40.8 1C40.8 14 30 21 14 21" +
            "C-3 21-13.5 13-13.5 0Z");
        const body = path("M-6 13C-22 11-33 20-34 32C-34.3 36-36 38.4-38 41C-41 45.4-38.8 49-34.4 49L-13 49" +
            "C-8 49-6.6 45.4-8 42.4C-4 43-2 42.8 1.4 42.2C5.6 41.4 7.4 42.6 8.2 45C9.2 47.8 11 49 13.6 49L21.6 49" +
                "C26.4 49 27.4 45.6 26 42C24.4 37.6 25 33 26.4 28C29 17 12 14-6 13Z");

        soft(context, oval(-32.4, 25, 8.4), lit(color, 0.5), { shift: [2, 3], shade: 0.44 });
        soft(context, tube([20, -12], [21, -25], [18, -36], [10, -43.6], 11, 9.6, 14), far, { shift: [2, 3], shade:
            0.44 });
        soft(context, tube([16, 25], [23, 32], [29, 36], [34, 42], 14, 11), far, { shift: [2, 2], shade: 0.44 });
        soft(context, body, color, {
            shade: 0.44,
            details: () => {
                fill(context, oval(25, 24, 11, 12), white, 0.75);
                cast(context, oval(12, 9, 27, 16.5), color, 0.26);
                line(context, path("M-12 20.4C-3.6 23-0.4 30.4-4.6 37"), deep(color, 0.26), 2.2);
            },
        });
        soft(context, tube([5, -12], [4.6, -25], [-1.6, -35], [-11.4, -42], 12, 10.6, 16), color, {
            shade: 0.44,
            details: () => fill(context, tube([5, -12], [4.2, -25], [-1.8, -34.4], [-10.8, -41], 6, 4.4, 8.4), pink),
        });
        soft(context, head, color, {
            shade: 0.44,
            details: () => {
                fill(context, oval(23.4, 11, 15, 10.4), white, 0.8);
                blush(context, 3.4, 8);
                blush(context, 38.6, 8, 0.85);
            },
        });
        eye(context, 11, -2, 1.14);
        eye(context, 33, -2, 1.04);
        muzzle(context, 23.4, 5.6, "#f0808f");
    };

    const car = (context, color) => {
        const tire = "#4b4052";
        const body = path("M-59 8C-60-3-58-9-50-11.5C-47-25-41-34-27-34L1-34C14-34 20-27 28-13C44-12 57-8 59 4" +
            "L59.5 14C59.5 21 57 24 52 24L-52 24C-57.5 24-58.8 19-59 8Z");
        soft(context, body, color, {
            shift: [1.5, 5],
            details: () => {
                line(context, path("M-9-12L-9 26"), deep(color, 0.3), 1.6);
                fill(context, box(-62, 12, 124, 14, 0), deep(color, 0.3));
                fill(context, box(47, 11, 16, 7, 3.5), CREAM);
                fill(context, box(-64, 11, 14, 7, 3.5), CREAM);
                fill(context, oval(56, 0, 7, 5.5), "#ffe48a");
                fill(context, oval(-59, -1, 5, 5.5), "#d8434e");
                line(context, path("M-36-30Q-33-31-27-31L-6-31"), lit(color, 0.55), 2.4);
                fill(context, oval(-32, 21, 17), deep(color, 0.75));
                fill(context, oval(33, 21, 17), deep(color, 0.75));
            },
        });
        const rear = path("M-41-12C-39-21-35-27-27-27L-14-27Q-12-27-12-25L-12-12Q-12-10-14-10L-39-10Q-41.4-10-41-12Z");
        const front = path("M-6-25Q-6-27-4-27L0-27C9-27 14-21 19-12.5Q20-10 17.5-10L-4-10Q-6-10-6-12Z");
        for (const glass of [rear, front]) {
            soft(context, glass, GLASS, { shift: [2, 2], rim: 1.5 });
        }
        inside(context, rear, () => line(context, path("M-33-8L-21-30"), "#ffffff", 4));
        inside(context, front, () => line(context, path("M2-8L12-28"), "#ffffff", 4));
        line(context, path("M-20-3.4L-14-3.4M12-3.4L18-3.4"), deep(color, 0.6), 2.6);
        for (const x of [-32, 33]) {
            soft(context, oval(x, 21.2, 13.3), tire, { shift: [2, 2] });
            soft(context, oval(x, 21.2, 6.6), CREAM, { shift: [1.4, 1.6], rim: 1 });
            fill(context, oval(x, 21.2, 2), deep(CREAM, 0.9));
        }
    };

    const rocket = (context, color) => {
        const body = path("M-27-12C-20-20 0-22 14-19C30-15.5 41-7 45 0C41 7 30 15.5 14 19C0 22-20 20-27 12" +
            "C-29 5-29-5-27-12Z");
        const wing = deep(color, 0.5);
        soft(context, path("M-24-10C-34-11-41-6-45 0C-41 6-34 11-24 10Z"), "#ffb13d", { shift: [0, 0] });
        fill(context, path("M-24-6C-31-6-35-3-38 0C-35 3-31 6-24 6Z"), "#ffe58a");
        for (const side of [1, -1]) {
            const fin = new Path2D();
            fin.moveTo(4, side * 15);
            fin.bezierCurveTo(-4, side * 27, -18, side * 33, -31, side * 31.5);
            fin.bezierCurveTo(-35, side * 31, -35.5, side * 28, -33.5, side * 25);
            fin.bezierCurveTo(-30, side * 20, -29, side * 14, -27, side * 8);
            fin.closePath();
            soft(context, fin, wing, { shift: [2, 2] });
        }
        soft(context, body, color, {
            shift: [2, 5],
            details: () => {
                fill(context, path("M24-24C29-8 29 8 24 24L50 24L50-24Z"), CREAM);
                line(context, path("M-19-24C-22-8-22 8-19 24"), wing, 4);
                line(context, path("M-10-15.4Q2-17.4 13-15"), lit(color, 0.55), 2.6);
            },
        });
        soft(context, oval(8, 0, 11), CREAM, { shift: [1.4, 1.6], rim: 1.6 });
        soft(context, oval(8, 0, 7.6), GLASS, { shift: [-1.6, -1.8], rim: 1 });
        fill(context, oval(5.4, -2.8, 2.4, 1.7, -0.7), "#fff");
    };

    const ball = (context, color) => {
        const seam = mix(deep(color, 0.8), INK, 0.35);
        const shape = oval(0, 0, 31.8);
        soft(context, shape, color, {
            shift: [5, 6],
            details: () => {
                context.save();
                context.rotate(-0.32);
                line(context, path("M0-33L0 33M-33 0L33 0M-23-26C-10-12-10 12-23 26M23-26" +
                    "C10-12 10 12 23 26"), seam, 2.5);
                context.restore();
            },
        });
        fill(context, oval(-14, -19, 7, 3.6, -0.65), "#fff", 0.55);
    };

    const star = (context, color) => {
        const points = [];
        for (let index = 0; index < 10; index++) {
            const radius = index % 2 ? 22.4 : 43, angle = -Math.PI / 2 + index * Math.PI / 5;
            points.push([Math.cos(angle) * radius, 3.4 + Math.sin(angle) * radius]);
        }
        soft(context, rounded(points, [8, 9]), color, { shift: [3, 4] });
        line(context, path("M-7.4-14.4L-3-24.4"), lit(color, 0.75), 2.8);
        blush(context, -15.4, 6.6, 0.85);
        blush(context, 15.4, 6.6, 0.85);
        eye(context, -8.6, 0.6, 1.1);
        eye(context, 8.6, 0.6, 1.1);
        smile(context, 0, 6, 8);
    };

    const bat = (context, color) => {
        const wing = deep(color, 0.45);
        for (const side of [1, -1]) {
            context.save();
            context.scale(side, 1);
            soft(context, path("M12-4C18-18 30-27 44-27C50-27 55-25 58.6-21C61-18 60-15 58-12C55-6 55 2 57 9" +
                "C58 14 55 16 51.5 14C46 11 41 12 38 17C36 20 33 20 31 17.5C27 13 21 14 16 20Z"), wing, {
                shift: [side * 2, 4],
                details: () => line(context, path("M14-2C26-16 38-21 52-20M16 1C30-14 46-10 54 12M17 4" +
                    "C25-4 33 0 35 17"), deep(color, 0.75), 1.8),
            });
            soft(context, path("M4-22C6-29 11-34 16-35C20-35.5 21.5-32 21.5-28C21.5-20 20-13 17-8Z"), color, {
                shift: [side * 2, 2],
                details: () => fill(context, path("M10-20C11-26 14-29.5 17-30.5C18-25 17-18 15-13Z"), "#f4a9c4"),
            });
            soft(context, oval(8, 31, 5.5, 3.8), wing, { shift: [1, 1] });
            context.restore();
        }
        soft(context, path("M0-23C15-23 25-12 25 4C25 21 15 32 0 32C-15 32-25 21-25 4C-25-12-15-23 0-23Z"), color, {
            shift: [3, 4],
            details: () => fill(context, oval(0, 27, 15, 13), lit(color, 0.5)),
        });
        blush(context, -17, 5.5, 0.9);
        blush(context, 17, 5.5, 0.9);
        eye(context, -9.5, -2.4, 1.3);
        eye(context, 9.5, -2.4, 1.3);
        laugh(context, 0, 5.5, 10);
        fill(context, path("M-3.8 5.8L-1.2 6.2L-2.6 9.4ZM3.8 5.8L1.2 6.2L2.6 9.4Z"), "#fff");
    };

    const ghost = (context, color) => {
        const shape = path("M0-42C19.5-42 30.5-28 30.5-8C30.5 6 30.5 18 31.5 31C32.2 40.5 24.6 43.6 19.4 38.4" +
            "C16 35 13.4 35 10.6 38.4C5.6 43.6-3.6 43.6-8.4 38.4C-11.2 35-13.8 35-17 38.4" +
                "C-22.4 43.6-32 40.5-31.5 31C-30.5 18-30.5 6-30.5-8C-30.5-28-19.5-42 0-42Z");
        // Little arms stay behind the body, raised as if to say boo.
        soft(context, limb(-26, 13, -30.6, 5.4, 12, 10), deep(color, 0.14), { shift: [1, 2], shade: 0.44 });
        soft(context, limb(26, 13, 30.6, 5.4, 12, 10), deep(color, 0.14), { shift: [1, 2], shade: 0.44 });
        soft(context, shape, color, { shift: [5, 5], shade: 0.44 });
        fill(context, oval(-15, -27.6, 7, 4, -0.75), "#fff", 0.8);
        blush(context, -17.4, 0.6, 1.15);
        blush(context, 17.4, 0.6, 1.15);
        eye(context, -10, -8.4, 1.45);
        eye(context, 10, -8.4, 1.45);
        laugh(context, 0, 0.4, 12);
    };

    const basket = (context, color) => {
        const gap = deep(color, 0.55), light = lit(color, 0.34);
        const body = path("M-49-20L49-20L41 20C40 26 36 27.4 30 28.4C12 30.6-12 30.6-30 28.4C-36 27.4-40 26-41 20Z");
        soft(context, body, color, {
            shift: [4, 3],
            details: () => {
                fill(context, box(-60, -30, 120, 70, 0), gap);
                // Over-and-under weave: stakes and strips trade places from cell to cell.
                for (const over of [false, true]) {
                    for (let row = 0; row < 3; row++) {
                        for (let column = -4; column <= 4; column++) {
                            if (((row + column) % 2 === 0) !== over) continue;
                            const x = column * (13.6 - row * 0.9), sag = 5 * (1 - (column / 4) ** 2);
                            context.save();
                            context.translate(x, -6.6 + row * 12.4 + sag);
                            context.rotate(-column * 0.045);
                            fill(context, over ? box(-9, -5.2, 18, 10.4, 4.4) : box(-4.4, -8.4, 8.8, 16.8, 3.4),
                                over ? mix(color, light, 0.75) : color);
                            context.restore();
                        }
                    }
                }
                fill(context, oval(0, -17, 56, 13), gap, 0.45);
            },
        });
        soft(context, oval(0, -19, 55, 11), light, { shift: [1, 3] });
        fill(context, oval(0, -20.6, 47.4, 6.6), deep(color, 0.85));
        line(context, oval(0, -20.6, 47.4, 6.6), edge, 1.4);
        inside(context, oval(0, -20.6, 47.4, 6.6), () => fill(context, oval(0, -16, 46, 6.4), deep(color, 0.6)));
    };

    const paddle = (context, color) => {
        soft(context, box(-69.5, -11.5, 139, 23, 8), color, {
            shift: [0, 5],
            details: () => {
                fill(context, box(-72, -14, 14, 28, 0), deep(color, 0.4));
                fill(context, box(58, -14, 14, 28, 0), deep(color, 0.4));
            },
        });
        line(context, path("M-50-6.5L50-6.5"), lit(color, 0.5), 2.8);
    };

    const flag = (context, color) => {
        const wood = "#c39770";
        soft(context, path("M-25 36.5C-25 30-18.5 27.5-11.8 27.5C-5 27.5 1.5 30 1.5 36.5C1.5 39.6-1 40-3.5 40" +
            "L-20 40C-22.5 40-25 39.6-25 36.5Z"), deep(color, 0.42), { shift: [2, 3] });
        soft(context, box(-14.6, -34, 5.6, 67, 2.8), wood, { shift: [2, 0], rim: 1.5 });
        soft(context, path("M-10.4-34C-3-38.4 6-37.6 12-34C16-31.6 19.4-31.6 22.4-33C24.6-34 25.7-32.6 25.2-30.6" +
            "C23-22 23-12 25.2-2.4C25.7-0.4 24.8 0.8 22.8 1.4C17.4 3.2 13 2.4 8 0C2.6-2.6-4-2.6-10.4 1Z"), color, {
            shift: [2, 4],
            details: () => {
                fill(context, path("M7-42C11-28 11-12 5 6L15 6C20-12 20-28 17-42Z"), deep(color, 0.26), 0.6);
                line(context, path("M-6.4-30.4Q-1-33.4 4.6-32.6"), lit(color, 0.6), 2.2);
            },
        });
        soft(context, oval(-11.8, -35.8, 4.2), "#ffd25e", { shift: [1, 1], rim: 1.5 });
    };

    const planet = (context, color) => {
        const land = "#8ecb7c";
        const shape = oval(0, 0, 44.6);
        soft(context, shape, color, {
            shift: [7, 8],
            details: () => {
                fill(context, path("M-40-20C-36-34-22-44-8-43C0-42 2-37-3-33C-7-30-3-27 1-26C7-24 5-17-2-16" +
                    "C-9-15-9-9-14-6C-18-4-19-9-24-9C-31-9-42-12-40-20Z"), land);
                fill(context, path("M-10 3C-4-1 5 1 11 6C18 11 17 18 11 22C6 26 5 34-1 38C-6 40-8 33-8 27" +
                    "C-8 20-16 10-10 3Z"), land);
                fill(context, path("M27-29C34-31 47-22 47-8C47 2 41 6 36 2C31-2 33-8 28-12C22-17 20-27 27-29Z"), land);
                fill(context, path("M-34 16C-35 12-30 10-27 12C-25 7-17 8-16 13C-11 12-9 19-14 20L-31 20" +
                    "C-34 20-35 18-34 16Z"), "#fff", 0.92);
                fill(context, path("M9-17C8-21 13-23 16-21C18-26 26-25 27-20C32-21 34-14 29-13L12-13" +
                    "C9-13 8-15 9-17Z"), "#fff", 0.92);
            },
        });
    };

    // Stage --------------------

    const characters = {
        car: { drawing: car, width: 120, height: 70, color: "#ef7857" },
        cat: { drawing: cat, width: 86, height: 96, color: "#ffbb55" },
        rabbit: { drawing: rabbit, width: 82, height: 100, color: "#f0e9ff" },
        ball: { drawing: ball, width: 64, height: 64, color: "#f78d38" },
        bat: { drawing: bat, width: 120, height: 70, color: "#9a85d9" },
        ghost: { drawing: ghost, width: 72, height: 84, color: "#ddd9ff" },
        star: { drawing: star, width: 64, height: 64, color: "#ffd65a" },
        basket: { drawing: basket, width: 110, height: 60, color: "#c88d50" },
        paddle: { drawing: paddle, width: 140, height: 24, color: "#479cb3" },
        rocket: { drawing: rocket, width: 90, height: 64, color: "#e5846c" },
        flag: { drawing: flag, width: 50, height: 80, color: "#76bc73" },
        planet: { drawing: planet, width: 90, height: 90, color: "#6aa7d5" },
    };
    const MARGIN = 3;
    const MAXIMUM_LAYER_SIZE = 2048;
    const layers = new Map();

    function has(kind) {
        return Object.hasOwn(characters, kind);
    }

    // How many times larger than its own size the character appears in a width by height box.
    function detail(kind, width, height) {
        return Math.max(width / characters[kind].width, height / characters[kind].height);
    }

    // Draws the character so that its nominal size fills a width by height box around (0, 0).
    function paint(context, kind, color, width, height) {
        const character = characters[kind];
        context.save();
        context.scale(width / character.width, height / character.height);
        context.lineJoin = context.lineCap = "round";
        edge = outlineOf(color || character.color);
        character.drawing(context, color || character.color);
        context.restore();
    }

    // Draws a ready-made picture, which keeps frames short and overlapping parts hidden at any opacity.
    // The pixel scale is how many layer pixels the character needs for one unit of its own size.
    function draw(context, kind, color, width, height, pixelScale) {
        const character = characters[kind];
        const boxWidth = character.width + MARGIN * 2, boxHeight = character.height + MARGIN * 2;
        const largest = MAXIMUM_LAYER_SIZE / Math.max(boxWidth, boxHeight);
        // Powers of two let a growing or shrinking character reuse the same few pictures.
        const scale = Math.min(largest, 2 ** Math.ceil(Math.log2(Math.max(pixelScale, 0.25))));
        const key = `${kind}|${color || character.color}|${scale}`;
        let layer = layers.get(key);

        if (!layer) {
            layer = document.createElement("canvas");
            layer.width = Math.ceil(boxWidth * scale);
            layer.height = Math.ceil(boxHeight * scale);
            const pixels = layer.getContext("2d");
            pixels.scale(layer.width / boxWidth, layer.height / boxHeight);
            pixels.translate(boxWidth / 2, boxHeight / 2);
            paint(pixels, kind, color, character.width, character.height);
            if (layers.size >= 64) layers.clear();
            layers.set(key, layer);
        }

        const drawnWidth = boxWidth * width / character.width, drawnHeight = boxHeight * height / character.height;
        context.imageSmoothingQuality = "high";
        context.drawImage(layer, -drawnWidth / 2, -drawnHeight / 2, drawnWidth, drawnHeight);
    }

    window.BlackPyCharacters = Object.freeze({ has, detail, paint, draw });
})();
