import { actor } from "../film-actors.js";
import { background } from "./background.js";
import poses from "./poses.json";
import club from "../public/club.svg";
import QRCode from "qrcode";
const code = QRCode.create(process.env.DEMO_URL || "https://sudolo.co/#demo").modules;
import fs from "node:fs";
const cream = "#fff2d5",
  pink = "#ff195d",
  black = "#080509",
  gold = "#ffc345",
  green = "#7dff8c";
const { sin, cos, PI } = Math;
const clamp = (x) => Math.min(1, Math.max(x, 0)),
  ease = (x) => 1 - (1 - clamp(x)) ** 3;
const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");
const g = (x, y, r, scale, body) =>
  `<g transform="translate(${x} ${y}) rotate(${r}) scale(${scale})">${body}</g>`;
const text = (x, y, size, str, color = cream) =>
  `<text font-family="Impact" x="${x}" y="${y}" text-anchor="middle" font-size="${size}" fill="${color}">${str}</text>`;
const rect = (x, y, w, h, fill, stroke = "none", rx = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="4" rx="${rx}"/>`;
const phone = (l1, l2, c) =>
  rect(-148, -257, 296, 514, black, cream, 32) +
  rect(-53, -240, 106, 13, cream, "none", 7) +
  text(0, -119, 23, "02:13 AM", cream) +
  text(0, -36, 39, l1, c) +
  text(0, 18, 36, l2) +
  rect(-94, 95, 188, 58, c, "none", 22) +
  text(0, 135, 32, "SUDO", black);
const taco =
  '<path d="M-62 17Q-53-72 43-23L69 16Z" fill="#5b2117" stroke="#ffd373" stroke-width="6"/><path d="M-50 10L-38-20L-20-15L-3-41L20-22L40-23L61 12" fill="none" stroke="#7dd544" stroke-width="11"/><path d="M-66 25C-61-42 42-44 60 25Z" fill="#ce7034" stroke="#ffdc81" stroke-width="5"/><path d="M-28 8h10M0-4h7M28 15h11" stroke="#522318" stroke-width="6"/>';
const bottle =
  '<path d="M-33-193H33L38-86Q97-71 97-41V167Q97 194 72 194H-72Q-97 194-97 167V-41Q-97-71-38-86Z" stroke="#ffdd9e" stroke-width="7" fill="#813609"/>' +
  rect(-38, -211, 76, 37, gold, cream, 5) +
  rect(-92, -42, 184, 186, black, gold) +
  text(0, 3, 38, "SUDOLOCO") +
  text(0, 30, 22, "TEQUILA", pink) +
  rect(-68, 36, 136, 136, cream) +
  repeat(code.size ** 2, (i) => {
    const d = 108 / code.size;
    return code.data[i]
      ? rect(
          -54 + (i % code.size) * d,
          50 + Math.floor(i / code.size) * d,
          d + 0.12,
          d + 0.12,
          black,
        )
      : "";
  });
const cards = repeat(5, (i) =>
  g(
    120 * i - 240,
    15 * Math.abs(i - 2),
    8 * i - 16,
    1,
    rect(-80, -112, 160, 224, cream, black, 11) +
      text(-44, -43, 55, i === 4 ? "K" : "A", i % 2 ? black : pink) +
      text(0, 51, 62, ["♥", "♠", "♦", "♣", "♠"][i], i % 2 ? black : pink),
  ),
);
const clubArt = club.slice(club.indexOf("<defs>"), club.lastIndexOf("</svg>"));
export function frame(shot, j) {
  const { name, n, who, levels } = shot,
    t = j / 24,
    u = j / n,
    a = sin(t * 3),
    b = cos(t * 4),
    voice = levels[j - 4] || 0;
  let svg = "",
    bg = "street",
    outside = true;
  const cast = (
    id,
    x,
    y,
    h,
    talking = false,
    r = 0,
    flip = false,
    delay = 0,
  ) => {
    const raw = poses[(j + delay) % 96],
      pose = { ...raw, jaw: Math.min(1, voice * (0.8 + raw.jaw / 24)) };
    const data = actor(id, t + delay / 24, talking, pose)
      .replace(
        'width="100%" height="100%"',
        `x="-${h / 2}" width="${h}" height="${h}"`,
      )
      .replaceAll("href=", "xlink:href=");
    return g(x, y, r, flip ? "-1 1" : 1, data);
  };
  const clubScene = ["club", "deal", "fire", "glory"].includes(name);
  if (clubScene) {
    bg = null;
    outside = false;
    svg += g(
      69,
      -27,
      0,
      1.1,
      clubArt
        .replace('class="woman"', `transform="rotate(${a * 4} 150 450)"`)
        .replace('class="beam"', `transform="rotate(${b * 11})"`)
        .replaceAll(
          'class="bang"',
          `opacity="${name === "fire" && sin(14 * t) > 0.3 ? 1 : 0}"`,
        ),
    );
  }
  switch (name) {
    case "street":
      svg += cast(
        "side",
        -160 + u * 1000,
        102 + 8 * sin(10 * t) - u * 65,
        650 + 150 * u,
        false,
        a * 2,
      );
      break;
    case "phone":
      svg +=
        cast("mateo", 840, -26 - 65 * u, 1120 + 310 * u, true) +
        g(280 + 12 * a, 384, 9 + 2 * b, 0.92, phone("SUDO", "TIMED OUT", pink));
      break;
    case "clinic":
      bg = "clinic";
      outside = false;
      svg +=
        cast("doctor", 810 - 90 * u, 65 - u * 70, 800 + 240 * u, true) +
        cast("side", 115, 258, 785, false, 7);
      break;
    case "shrug":
      bg = "clinic";
      outside = false;
      svg += cast(
        "mateo",
        638,
        24 - 48 * Math.abs(a),
        931,
        true,
        5 * sin(t * 6),
      );
      break;
    case "tweet":
      svg +=
        cast("panic", 934, 50, 780 + 90 * u) +
        g(
          340,
          800 - 470 * ease(t * 2),
          -6 + 2 * a,
          1,
          rect(-270, -158, 540, 316, black, pink, 10) +
            text(0, -78, 32, "DAX   /   PARODY TWEET", pink) +
            text(0, 0, 49, "DEADBOLT ISN’T EVEN") +
            text(0, 66, 49, "CLOSE TO READY."),
        );
      break;
    case "run":
      bg = "truck";
      svg +=
        cast(
          "side",
          80 + u * 1140,
          50 + 45 * Math.abs(sin(t * 7)),
          745,
          false,
          13 + 3 * b,
        ) +
        repeat(9, (i) =>
          g(
            1240 - ((t * 430 + 181 * i) % 1440),
            365 + 272 * sin(i + 4 * t),
            i * 93 + t * 288,
            0.6 + (i % 4) * 0.22,
            taco,
          ),
        );
      break;
    case "alley":
      bg = "alley";
      svg +=
        cast("loco", 860 - u * 188, 10, 830 + 160 * u, true) +
        cast("mateo", 120, 357, 644, false, 8);
      break;
    case "drink":
      bg = "alley";
      svg += cast("panic", 655, -22, 909 + 92 * u, true, -5);
      break;
    case "bottle":
      bg = "alley";
      svg +=
        cast("loco", 407, 22, 935, true) +
        g(
          503 + 490 * ease(t),
          580 - 232 * ease(t) - 200 * ease(t - 1.8),
          -24 + 23 * ease(t) + 2 * b,
          0.33 + 1.32 * ease(t) + 0.98 * ease(t - 1.8),
          bottle,
        );
      break;
    case "desktop":
      bg = "office";
      outside = false;
      svg +=
        cast("side", 810, 86, 773, true) +
        rect(0, 0, 1280, 720, `rgba(255,247,229,${1 - ease(t * 3)})`);
      break;
    case "setup":
    case "verify": {
      bg = "office";
      outside = false;
      const idx = Math.min(287, (name === "setup" ? j : 153 + j) + 1);
      const pic = fs
        .readFileSync("target/demo/" + String(idx).padStart(3, "0") + ".jpg")
        .toString("base64");
      svg +=
        rect(0, 0, 1280, 720, "#080609") +
        cast("side", 352, 48, 770, false, -4) +
        rect(777, 24, 318, 664, black, gold, 24) +
        `<image x="786" y="32" width="300" height="648" xlink:href="data:image/jpeg;base64,${pic}"/>` +
        rect(105, 499, 529, 78, black, pink, 8) +
        text(369, 547, 29, "PWA RECORDING   /   PAIRING SCREEN");
      break;
    }
    case "truck":
      bg = "truck";
      svg +=
        cast("side", 930 - 200 * u, 60, 760, true, -5) +
        g(280, 467 + 17 * b, 22 * a, 1.88, taco) +
        g(160, 487 + 32 * a, 8, 0.85, bottle);
      break;
    case "club":
      svg += cast("side", 630, 150, 669 + 84 * u, false, 3 * a);
      break;
    case "deal":
      svg += g(640, 890 - ease(t * 1.7) * 540, 7 * a, 1.2, cards);
      break;
    case "fire":
      svg +=
        cast("panic", 640, 124 + 110 * Math.abs(a), 596, true, a * 3) +
        g(630, 661 + 34 * b, -7, 1, cards) +
        g(1160 - 1020 * u, 290 + 120 * b, 264 * t, 1.6, taco);
      break;
    case "glory":
    case "flash":
      svg +=
        cast("side", 655, 92 + 45 * a, 675, false, 6 * a) +
        repeat(11, (i) =>
          g(
            120 * i,
            683 + 57 * sin(t * 6 + i * 3),
            i * 7,
            1,
            '<circle r="77" fill="#070509" stroke="#fff2d4" stroke-width="3"/>',
          ),
        ) +
        repeat(90, (i) =>
          g(
            (i * 137) % 1280,
            ((i * 251 + t * 280) % 800) - 40,
            40 * i + t * 263,
            1,
            rect(0, 0, 6, 20, [gold, pink, cream][i % 3]),
          ),
        ) +
        g(
          640,
          185 + 15 * a,
          -6,
          1,
          rect(-380, -103, 760, 140, black, pink) +
            text(0, 0, 93, "16,384 AGENTS!", pink),
        );
      break;
    case "bill":
      bg = "office";
      outside = false;
      svg +=
        cast("panic", 855, -10, 928, true, 3 * a) +
        g(
          312,
          790 - ease(t * 0.74) * 480,
          -8 + 2 * b,
          1,
          rect(-269, -296, 538, 870, cream) +
            text(0, -172, 58, "ANTHROPIC", black) +
            text(0, -91, 35, "AMOUNT DUE", black) +
            text(0, 18, 82, "$4,206,969", pink) +
            repeat(12, (i) =>
              rect(-206, 86 + i * 36, 225 + ((41 * i) % 181), 7, black),
            ),
        );
      break;
    case "knock":
    case "repo":
    case "lime": {
      bg = "office";
      outside = false;
      svg +=
        cast(
          "twins",
          438 - 56 * u,
          64 + 8 * a,
          790 + 144 * u,
          who === "c",
          -4,
          false,
          0,
        ) +
        cast(
          "twins",
          882 + 56 * u,
          74 - 8 * a,
          774 + 144 * u,
          false,
          5,
          true,
          14,
        );
      if (name !== "knock")
        svg += repeat(
          6,
          (i) =>
            `<path d="M${i % 2 ? 905 : 330} 455 q${220 * sin(t + i)} ${380 * cos(t + i)} ${355 * a} -247 T${i * 245} ${350 + 274 * sin(i + 4 * t)}" stroke="#89ff53" stroke-width="${6 + i * 2}" fill="none"/>`,
        );
      if (name === "repo")
        svg +=
          g(
            1430 - 1800 * u,
            457 + 140 * a,
            32 * b,
            1,
            rect(-160, -114, 320, 228, black, cream, 6) +
              text(0, 0, 38, "REPOSSESSED", pink) +
              rect(-42, 114, 84, 70, black, cream),
          ) + g(1540 - 1330 * u, 390 + 215 * b, 339 * u, 1.5, taco);
      if (name === "lime")
        svg += g(
          665,
          742 - ease(t) * 370,
          30 * a,
          1,
          '<circle r="85" fill="#82d336" stroke="#eeeeb4" stroke-width="11"/>' +
            repeat(8, (i) => g(0, 0, i * 45, 1, rect(0, 0, 3, 81, cream))),
        );
      break;
    }
    case "end":
      bg = "alley";
      svg +=
        cast("loco", 895, 44 - 83 * u, 981 + 207 * u, true, 2 * a) +
        g(
          285,
          278,
          -6,
          ease(t * 0.85),
          text(0, -45, 89, "ALWAYS") +
            text(0, 50, 104, "AUTH", pink) +
            text(0, 135, 77, "RESPONSIBLY.") +
            text(0, 217, 42, "SUDOLO.CO", pink),
        );
      break;
  }
  const rain = outside
    ? repeat(130, (i) => {
        const y = (i * 137 + t * (420 + (i % 5) * 60)) % 810,
          x = ((i * 317) % 1540) - y * 0.32;
        return `<path d="M${x} ${y}l-11 36" stroke="#fff3e5" opacity=".22"/>`;
      })
    : "";
  const fade = Math.min(1, j / 6, (n - j) / (name === "end" ? 24 : 6));
  return `<svg width="1280" height="720" viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${rect(0, 0, 1280, 720, black)}${bg ? background(bg, t) : ""}${svg}${rain}<rect width="1280" height="720" opacity="${1 - fade}" fill="black"/></svg>`;
}
