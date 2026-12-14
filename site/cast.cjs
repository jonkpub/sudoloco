// Usage from site/: node cast.cjs [folder containing the original 2720x1530 sheets].
// Only the generated SVGs go to the browser. Keep their paths live for animation.
const sharp = require("sharp");
const { trace } = require("potrace");
const fs = require("node:fs");
const path = require("node:path");
const folder = process.argv[2] || path.join(process.env.HOME, "Downloads");
const paper = "#fff1d6";
const shades = {
  ivory: paper,
  pink: "#ff4e86",
  mint: "#79ff7c",
  gold: "#f6bd57",
  blue: "#8eeefa",
};
const black = "#070507";

// Crop, silhouette, and pivot masks are in sheet pixels. The separate masks
// remove arrows and isolate articulated pieces BEFORE fitting Bezier curves.
const cast = {
  mateo: {
    crop: [3, 285, 219, 435, 710],
    outline: "0,0 326,0 322,201 364,269 399,383 430,552 343,564 351,710 0,710",
    erase: [
      "270,374 301,338 301,349 357,302 390,282 396,295 325,335 290,367 305,362 308,370 270,391",
    ],
    parts: {
      head: "90,0 324,0 317,209 277,218 245,284 218,293 188,292 147,236 148,215 94,208",
    },
    overlay:
      eyes([
        [175, 187, 16, 10],
        [244, 187, 16, 10],
      ]) +
      tear(165, 224) +
      tear(255, 224, 1.8),
    front: '<path d="M353 299l6 10" stroke="' + paper + '" stroke-width="4"/>',
    back: halo(208, 390, "#43e8f4", 136),
  },
  doctor: {
    crop: [4, 534, 215, 570, 745],
    outline:
      "0,200 178,198 207,278 249,250 259,221 235,160 246,0 416,0 408,221 494,277 562,455 555,587 507,745 119,745 123,594 0,544",
    erase: [
      "233,126 244,126 244,158 233,158",
      "156,374 163,364 329,484 319,501",
    ],
    parts: {
      head: "244,0 416,0 402,182 377,205 354,242 301,242 274,210 246,177",
      vial: "0,199 132,201 123,361 104,367 89,392 68,413 44,392 0,365",
    },
    overlay:
      eyes([
        [301, 134, 14, 9],
        [356, 134, 14, 9],
      ]) +
      '<path d="M305 202q23 -6 46 0l-7 5 -33 0Z" fill="' +
      paper +
      '" class="talk"/>',
    back: halo(78, 291, "#ff2961", 110) + halo(418, 393, "#ff2961", 59),
    front:
      '<path d="M107 352l-4 17 -10 13M61 391l10 7 M204 271L246 250M219 394L222 420M266 432L266 457M292 448L288 487" stroke="' +
      paper +
      '" stroke-width="3" fill="none"/><g class="pointer"><path d="M166 373L321 492" stroke="#efc09e" stroke-width="11" stroke-linecap="round"/><path d="M166 373L321 492" stroke="#170b0b" stroke-width="5" stroke-linecap="round"/></g>',
  },
  loco: {
    crop: [2, 458, 220, 600, 865],
    outline:
      "96,0 407,0 420,69 533,95 477,179 370,193 370,231 500,284 504,368 597,452 589,558 532,567 529,624 572,741 573,865 0,865 0,450 77,350 78,269 210,233 210,196 95,154",
    erase: [
      "423,0 460,0 460,78 423,78",
      "328,406 354,384 357,390 352,395 491,362 516,361 511,369 350,406 357,410 355,416 327,410",
      "505,612 524,592 538,591 519,608 544,608 545,620 508,618",
      "524,806 544,781 548,787 540,795 583,772 584,785 546,802 560,804 558,811",
    ],
    parts: {
      head: "80,0 515,0 475,193 369,202 372,254 351,254 337,242 316,269 269,277 248,251 216,254 208,195 84,156",
      lock: "263,369 325,368 325,450 266,450",
    },
    overlay: eyes(
      [
        [267, 172, 12, 5],
        [324, 172, 12, 5],
      ],
      true,
    ),
    back: halo(303, 418, "#ff1258", 96) + halo(45, 751, "#ff1258", 92),
    front:
      '<path d="M497 360L506 376M536 588L532 620M544 779L550 816M-1 756L-14 776Q-20 808 20 830" stroke="' +
      paper +
      '" stroke-width="4" fill="none"/><path d="M401 375l15 58" stroke="#ff5089" stroke-width="5"/>',
  },
  twins: {
    crop: [5, 594, 216, 450, 741],
    outline:
      "78,0 330,0 333,256 357,283 383,368 401,453 432,491 419,565 447,594 450,741 0,741 0,289 58,264",
    parts: {
      head: "86,0 296,0 292,196 259,204 229,238 182,238 148,207 104,182",
    },
    overlay:
      '<g fill="' +
      black +
      '" class="gaze"><circle cx="172" cy="126" r="2.7"/><circle cx="236" cy="126" r="2.7"/></g>',
    back:
      tendrils(282, 275, 1, 1) +
      tendrils(373, 541, 1, 0.83) +
      tendrils(42, 581, -1, 0.65) +
      halo(284, 635, "#5aff57", 110),
    front: tendrils(278, 572, 1, 0.66),
  },
  panic: {
    crop: [3, 2115, 189, 515, 493],
    outline: "79,17 515,17 515,493 78,493",
    parts: { head: "82,12 490,10 475,260 418,297 359,396 277,439 104,402" },
    overlay:
      eyes([
        [209, 245, 18, 9],
        [321, 226, 18, 9],
      ]) +
      tear(212, 351, 0.3) +
      tear(351, 317, 1.3),
    front:
      '<path d="M198 34q40 -24 75 -9l-29 -15q64 -2 101 25Q386 21 412 48" stroke="' +
      paper +
      '" stroke-width="4" fill="none" stroke-linecap="round"/>',
  },
  side: {
    crop: [3, 870, 227, 440, 662],
    outline: "172,0 440,0 440,662 31,662 31,211 126,183",
    parts: {
      head: "160,0 440,0 400,275 310,286 279,289 233,248 205,200 167,176",
    },
    overlay:
      eyes([
        [288, 181, 14, 9],
        [341, 193, 10, 7],
      ]) + tear(261, 223),
    back: halo(343, 408, "#43e8f4", 124),
  },
};

function eyes(points, wink = false) {
  return points
    .map(
      ([x, y, w, h], i) =>
        '<g transform="translate(' +
        x +
        " " +
        y +
        ')"><g class="' +
        (wink && i ? "wink" : "blink") +
        '"><ellipse rx="' +
        w +
        '" ry="' +
        h +
        '" fill="' +
        black +
        '"/><path d="M-' +
        w +
        " 0Q0 6 " +
        w +
        ' 0" stroke="' +
        paper +
        '" stroke-width="2.8" fill="none"/></g></g>',
    )
    .join("");
}
function tear(x, y, delay = 0) {
  return (
    '<g transform="translate(' +
    x +
    " " +
    y +
    ')"><path class="tear" style="animation-delay:-' +
    delay +
    's" d="M0 0Q-7 18 0 17Q7 18 0 0Z" fill="#83e4f3"/></g>'
  );
}
function halo(x, y, color, r) {
  return (
    '<g transform="translate(' +
    x +
    " " +
    y +
    ')"><defs><radialGradient id="g' +
    x +
    '"><stop stop-color="' +
    color +
    '" stop-opacity=".5"/><stop offset="1" stop-color="' +
    color +
    '" stop-opacity="0"/></radialGradient></defs><circle r="' +
    r +
    '" fill="url(#g' +
    x +
    ')" class="pulse"/></g>'
  );
}
function tendrils(x, y, s, scale = 1) {
  return (
    '<g transform="translate(' +
    x +
    " " +
    y +
    ") scale(" +
    s * scale +
    " " +
    scale +
    ')" fill="' +
    black +
    '" stroke="#74ff65" stroke-width="4" stroke-linecap="round"><g class="writhe"><path d="M0 5C45 29 108 13 101 -52C96 -104 172 -109 170 -61C168 -35 146 -31 127 -46C149 -16 183 -36 180 -69C176 -129 76 -122 83 -52C87 -10 42 1 0 -14"/><path d="M-4 1Q27 -4 42 20T93 41Q126 34 123 71Q113 47 87 55Q57 61 34 30T-4 18"/><circle cx="31" cy="4" r="4"/><circle cx="53" cy="6" r="3"/></g></g>'
  );
}

const motion = `<style>
.head,.lock,.vial,.pointer,.writhe,.blink,.wink,.pulse,.gaze,.talk{transform-box:fill-box}
.head{transform-origin:50% 95%;animation:nod 5.1s ease-in-out infinite alternate}
.panic .head{animation-duration:1.3s}
.twins .head{animation-duration:7s}
.loco .head{animation-duration:3.3s}
.lock{transform-origin:50% 0;animation:sway 2s ease-in-out infinite alternate}
.vial{transform-origin:60% 97%;animation:shake 4s ease-in-out infinite}
.pointer{transform-origin:99% 99%;animation:point 4s ease-in-out infinite}
.mint,.pink{animation:neon 5s infinite}
.pulse{animation:glare 2s infinite alternate}
.blink,.wink{transform-origin:center;animation:blink 4.5s infinite}
.wink{animation:wink 4.5s infinite}
.tear{animation:tear 3.8s infinite}
.talk{transform-origin:center;animation:talk 2.3s linear infinite}
.gaze{animation:dart 3.7s infinite}
.writhe{transform-origin:2% 60%;animation:wave 2.4s ease-in-out infinite alternate}
@keyframes wave{from{transform:rotate(-26deg) skewY(-9deg) scaleX(.72)}to{transform:rotate(25deg) skewY(12deg) scaleX(1.14)}}
@keyframes dart{0%,22%,71%,100%{transform:none}24%,41%{transform:translateX(2px)}43%,69%{transform:translateX(-2px)}}
@keyframes shake{0%,31%,55%,100%{transform:none}36%,45%{transform:rotate(-6deg)}42%,51%{transform:rotate(4deg)}}
@keyframes point{0%,38%,74%,100%{transform:none}50%,65%{transform:rotate(12deg)}58%{transform:rotate(7deg)}}
@keyframes nod{0%{transform:rotate(-1.4deg)}57%{transform:translateY(2px) rotate(.7deg)}100%{transform:translateY(-2px) rotate(1.8deg)}}
@keyframes sway{from{transform:rotate(-6deg)}to{transform:rotate(6deg)}}
@keyframes glare{from{opacity:.42}to{opacity:1}}
@keyframes neon{0%,27%,31%,34%,100%{opacity:1}29%,33%{opacity:.6}}
@keyframes blink{0%,60%,64%,100%{transform:scaleY(0)}62%{transform:scaleY(1)}}
@keyframes wink{0%,57%,76%,100%{transform:scaleY(0)}60%,73%{transform:scaleY(1)}}
@keyframes talk{0%,19%,28%,43%,52%,65%,100%{transform:scaleY(0)}23%,36%,45%,59%{transform:scaleY(1.4)}}
@keyframes tear{0%{opacity:0;transform:translateY(-8px)}16%{opacity:1;transform:none}36%{opacity:0;transform:translateY(81px)}100%{opacity:0}}
#still:target ~ g, #still:target ~ g *{animation:none!important}#still:target ~ g :is(.wink,.blink,.talk,.tear){display:none}
@media(prefers-reduced-motion:reduce){*{animation:none!important}.wink,.blink,.talk,.tear{display:none}}
</style>`;

// Return a mask lookup, rasterized a single time per sheet.
async function silhouette(width, height, shapes) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '">' +
    shapes
      .map(
        ([points, fill]) =>
          '<polygon points="' + points + '" fill="' + fill + '"/>',
      )
      .join("") +
    "</svg>";
  return sharp(Buffer.from(svg)).extractChannel("alpha").raw().toBuffer();
}
async function outline(mask, width, height, color) {
  const png = await sharp(mask, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();
  const svg = await new Promise((ok, no) =>
    trace(
      png,
      { color, threshold: 128, turdSize: 5, optTolerance: 0.48 },
      (e, r) => (e ? no(e) : ok(r)),
    ),
  );
  return svg.match(/<path[^>]+>/)[0].replace(/(\d+\.\d{1})\d+/g, "$1");
}
async function build([
  name,
  {
    crop: [id, left, top, width, height],
    outline: body,
    erase = [],
    parts,
    back = "",
    overlay = "",
    front = "",
  },
]) {
  const pixels = await sharp(
    path.join(
      folder,
      "Gemini_Generated_Image_l6fr1fl6fr1fl6fr-" + id + ".jpeg",
    ),
  )
    .extract({ left, top, width, height })
    .raw()
    .toBuffer();
  const keep = await silhouette(width, height, [[body, "white"]]);
  const remove = await silhouette(
    width,
    height,
    erase.map((p) => [p, "white"]),
  );
  const layers = [];
  for (const [key, poly] of Object.entries(parts))
    layers.push({
      key,
      region: await silhouette(width, height, [[poly, "white"]]),
    });
  layers.push({ key: "torso", region: keep });
  for (const layer of layers) layer.masks = {};
  for (let i = 0; i < keep.length; i++) {
    if (!keep[i] || remove[i]) continue;
    const r = pixels[i * 3],
      g = pixels[i * 3 + 1],
      b = pixels[i * 3 + 2];
    const ink =
      g > r * 1.45 && g > b * 1.2
        ? "mint"
        : b > r * 1.23
          ? "blue"
          : r > g * 1.4 && b > g * 0.87
            ? "pink"
            : r > b * 1.55
              ? "gold"
              : "ivory";
    if (Math.max(r, g, b) <= (ink === "ivory" ? 117 : 146)) continue;
    const { masks } = layers.find((layer) => layer.region[i]);
    masks[ink] ??= Buffer.alloc(keep.length, 255);
    masks[ink][i] = 0;
  }
  let paths = "";
  for (const { key, masks } of layers.reverse()) {
    paths += '<g class="' + key + '">';
    for (const [ink, mask] of Object.entries(masks))
      paths +=
        '<g class="' +
        ink +
        '">' +
        (await outline(mask, width, height, shades[ink])) +
        "</g>";
    paths += (key === "head" ? overlay : "") + "</g>";
  }
  const frame =
    name === "twins"
      ? "-140 -6 755 746"
      : name === "loco"
        ? "-30 -6 630 871"
        : "0 -6 " + width + " " + (height + 6);
  fs.writeFileSync(
    path.join(__dirname, "public", name + ".svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
      frame +
      '" class="' +
      name +
      '">' +
      motion +
      '<g id="still"/>' +
      back +
      paths +
      front +
      "</svg>",
  );
}
(async () => {
  for (const pair of Object.entries(cast)) await build(pair);
})();
