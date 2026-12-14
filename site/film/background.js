// Set paintings for the 1280 x 720 film camera. Every motion is in shot time.
// Keep the silhouettes and interiors ink-heavy so the actors read over them.
const { sin, cos } = Math;
const black = "#080609",
  pink = "#ff1858",
  rose = "#af2450",
  pale = "#ffdaa3",
  white = "#ffefd0",
  rust = "#8a5a4c",
  teal = "#57d6cd";
const n = (x) => Math.round(x * 10) / 10;
const noise = (i) => {
  const q = Math.sin(i * 11.123 + 38) * 39122;
  return q - Math.floor(q);
};
const rep = (count, fn) =>
  Array.from({ length: count }, (_, i) => fn(i)).join("");
const group = (tr, body, alpha = 1) =>
  `<g transform="${tr}" opacity="${alpha}">${body}</g>`;
const at = (x, y, body, a = 1) =>
  group("translate(" + n(x) + " " + n(y) + ")", body, a);
const path = (d, stroke = rust, w = 2, fill = "none", a = 1) =>
  `<path d="${d}" stroke="${stroke}" stroke-width="${w}" fill="${fill}" opacity="${a}"/>`;
const box = (x, y, w, h, fill, stroke = "none", sw = 1, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
const dot = (x, y, r, c) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`;
const glow = (x, y, w, h, id = "red", a = 1) =>
  `<ellipse cx="${x}" cy="${y}" rx="${w}" ry="${h}" fill="url(#bg-${id})" opacity="${a}"/>`;
const sign = (x, y, words, size, color = white) =>
  `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-family="Impact,Arial Narrow,Helvetica,sans-serif" font-weight="900" text-anchor="middle" letter-spacing="2">${words}</text>`;
const neon = (d, c = pink) =>
  path(d, c, 12, "none", 0.16) + path(d, c, 5) + path(d, white, 1.1);
const defs = `<defs>
<linearGradient id="bg-sky" x2="0" y2="1"><stop stop-color="#08050c"/><stop offset=".57" stop-color="#5e2431"/><stop offset=".72" stop-color="#b36254"/><stop offset="1" stop-color="#130812"/></linearGradient>
<linearGradient id="bg-road" x2="0" y2="1"><stop stop-color="#522433"/><stop offset=".5" stop-color="#1a0d15"/><stop offset="1" stop-color="#080508"/></linearGradient>
<pattern id="bg-dots" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1.25" fill="#000" opacity=".53"/></pattern>
<pattern id="bg-brick" width="104" height="46" patternUnits="userSpaceOnUse"><path stroke="#75334c" opacity=".32" stroke-width="1.7" d="M0 1H104M0 24H104M3 0V24M55 24V46"/></pattern>
${[
  ["red", "#fc185a"],
  ["gold", "#ffc469"],
  ["blue", "#54d8d1"],
  ["shade", "#000"],
]
  .map(
    ([id, c]) =>
      `<radialGradient id="bg-${id}"><stop stop-color="${c}" stop-opacity=".8"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`,
  )
  .join("")}
<radialGradient id="bg-rim"><stop offset=".5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#020104" stop-opacity=".64"/></radialGradient>
<clipPath id="bg-window"><rect x="39" y="55" width="668" height="366"/></clipPath></defs>`;
const skyline = (count, base, step, seed) =>
  rep(count, (i) => {
    const k = i + seed,
      h = 80 + Math.floor(noise(k) * 305),
      w = step - 3;
    return at(
      i * step,
      base - h,
      box(0, 0, w, h, "#140911", "#733542") +
        path("M8 0v-16h30V0M19 -14V-48M14 -36h19M2 4H" + w, rose, 1.4, black) +
        dot(19, -48, 1.9, pink) +
        rep(Math.floor(h / 23), (j) =>
          rep(Math.floor(w / 16), (m) =>
            noise(j * k + m * 9 + k) > 0.58
              ? box(
                  m * 16 + 6,
                  j * 22 + 10,
                  7,
                  11,
                  noise(k * j * 13 + m) > 0.5 ? "#8b4b43" : "#e1a962",
                )
              : "",
          ),
        ),
    );
  });
const far = skyline(27, 489, 58, 34),
  near = skyline(18, 503, 104, 16);
const wet =
  box(0, 496, 1280, 224, "url(#bg-road)") +
  rep(280, (i) => {
    const z = noise(i + 532),
      x = noise(i) * 1330,
      y = 496 + z * z * 224;
    const hue =
      Math.sin(x / 53) > 0.18 ? pink : Math.cos(x / 80) > 0.4 ? pale : black;
    return path(
      `M${n(x)} ${n(y)}l${n(4 + noise(i + 13) * 94 * z)} ${n(noise(i + 100) * 4 - 2)}`,
      hue,
      n(1 + noise(i) * 4),
      "none",
      n(0.1 + noise(i + 100) * 0.65),
    );
  }) +
  rep(8, (i) => path(`M${375 + i * 86} 497L${-630 + i * 355} 720`, black, 4));
const cables =
  rep(6, (i) =>
    path(
      `M-24 ${-65 + i * 32} Q491 ${204 + i * 50} 1370 ${32 - i * 8}`,
      black,
      i === 0 ? 10 : 3,
    ),
  ) +
  path(
    "M-22 100L185 108L775 -18M1170 -40Q811 204 353 88M318 14V156M335 5V139",
    black,
    4,
  );
const arch = (w, h) =>
  path(`M0 ${h}V39Q${w / 2} -39 ${w} 39V${h}Z`, rust, 3, black) +
  path(
    `M6 ${h}V42Q${w / 2} -27 ${w - 6} 42V${h}M6 52H${w - 6}M${w / 2} 14V${h}`,
    "#56313d",
    2,
  );
function wing(alley) {
  const x = alley ? 464 : 295;
  return (
    path(`M-100 -120H${x - 6}L${x} 495L-100 713Z`, rust, 2, "#100810") +
    path(
      `M-100 -120H${x - 6}L${x} 495L-100 713Z`,
      "none",
      0,
      "url(#bg-brick)",
    ) +
    group(
      "matrix(1 -.24 0 1 0 105)",
      rep(3, (i) =>
        at(i * 118 - 7, 97, arch(88, 179) + at(0, 230, arch(88, 169))),
      ),
    ) +
    rep(2, (i) =>
      at(
        0,
        i * 191,
        path(
          "M-60 185L333 121V213L-60 294ZM-60 200L333 136M0 287L320 216L237 427M207 428L290 227",
          black,
          10,
        ) +
          rep(20, (j) =>
            path(
              "M" + (13 + j * 16) + " " + (173 - j * 2.55) + "v92",
              "#5d3340",
              3,
            ),
          ) +
          path("M-20 180L336 121M-9 286L338 211", rust, 3),
      ),
    ) +
    path("M87 -26V225L41 264V682M103 -26V234L55 273V682", "#9a4652", 3) +
    path(`M-26 691L${x + 48} 503V515L76 718`, rust, 3, black) +
    rep(8, (i) =>
      path("M" + (x - i * 36) + " " + (523 + i * 12) + "l-27 2", rose, 2),
    )
  );
}
const buildings = [wing(false), wing(true)];
function marquee(x, y, text, t) {
  const on = Math.sin(t * 11) > 0.97 ? 0.58 : 1;
  return at(
    x,
    y,
    glow(0, 118, 201, 358, "red", on * 0.73) +
      box(-42, -46, 84, 80 + text.length * 51, "#290914", rose, 4, 8) +
      box(-35, -39, 70, 66 + text.length * 51, "none", pink, 2, 5) +
      rep(text.length, (i) =>
        at(
          0,
          i * 53,
          sign(0, 12, text[i], 48, pink) + sign(0, 10, text[i], 41, "#ffa98a"),
          i === 1 ? on : 1,
        ),
      ) +
      neon("M-25 " + (text.length * 52 - 3) + " l25 25 25 -25"),
  );
}
const lamp =
  path(
    "M-20 629V52Q-17 2 106 22L124 41H77L93 22M-33 629V53Q-30 -5 122 17",
    rust,
    5,
    black,
  ) +
  path("M77 44L-80 552H282L125 44Z", "none", 0, "#ffc278", 0.06) +
  glow(101, 48, 71, 54, "gold") +
  dot(101, 45, 8, white);
function street(t, alley = false) {
  const pan = alley ? 10 * Math.sin(t * 0.34) : 84 * Math.sin(t * 0.23);
  const wing = buildings[Number(alley)];
  return (
    box(0, 0, 1280, 720, "url(#bg-sky)") +
    glow(832, 187, 274, 165, "gold", 0.4) +
    dot(832, 187, 76, "#edbd96") +
    at(-91 + pan * 0.28, 0, far, 0.46) +
    at(-166 + pan * 0.61, 29, near, 0.85) +
    wet +
    at(-29 + pan * 0.44, 0, wing) +
    group("translate(" + (1310 + pan * 0.5) + " 0) scale(-1 1)", wing) +
    at(pan * 0.35, 0, cables) +
    marquee(
      (alley ? 392 : 231) + pan * 0.42,
      103,
      alley ? "ROOMS" : "HOTEL",
      t,
    ) +
    marquee(
      (alley ? 919 : 1098) + pan * 0.52,
      137,
      alley ? "BAR" : "SLOTS",
      t + 1,
    ) +
    at((alley ? 437 : 349) + pan * 0.7, 62, lamp) +
    glow(823, 489, 142, 29, "red", 0.36 + 0.18 * Math.sin(3 * t)) +
    (alley
      ? at(
          18,
          502,
          rep(2, (i) =>
            at(
              i * 163,
              0,
              box(0, 3, 152, 192, "#0e080d", rust, 3, 14) +
                box(-4, -5, 163, 28, black, rust, 4, 10) +
                rep(6, (k) =>
                  path("M" + (k * 21 + 19) + " 44v132", "#643a3b", 4),
                ),
            ),
          ),
        )
      : "")
  );
}

const desk =
  path("M-8 537L1290 483V725H-8Z", "#58303a", 4, "#170d12") +
  rep(45, (i) =>
    path(
      "M" +
        n(noise(i) * 1260) +
        " " +
        n(552 + noise(i + 5) * 174) +
        "l" +
        n(noise(i + 22) * 160) +
        " -11",
      rust,
      1,
      "none",
      0.43,
    ),
  );
const blind =
  rep(11, (i) =>
    path("M22 " + (51 + i * 34) + "h708l-17 27H10Z", "#563744", 1, black, 0.88),
  ) + path("M102 16V440M602 16V435", "#7d6250", 3);
function windowView(t) {
  return (
    '<g clip-path="url(#bg-window)">' +
    group("translate(-48 -42) scale(.89)", street(t)) +
    blind +
    "</g>" +
    box(32, 47, 682, 379, "none", rust, 8) +
    path("M371 48V422M23 431H733", black, 13) +
    rep(9, (i) =>
      path(
        "M0 " +
          (733 - i * 39) +
          "L761 " +
          (538 - i * 40) +
          "l33 14L-5 " +
          (755 - i * 39),
        "none",
        0,
        pale,
        0.06,
      ),
    )
  );
}
const heartbeat = neon(
  "M4 56H44L57 34L75 105L98 6L111 58H138L151 45L167 56H259",
  teal,
);
const wall =
  box(0, 0, 1280, 720, "#180e16") +
  box(0, 0, 1280, 720, "url(#bg-brick)") +
  glow(775, 327, 872, 640, "red", 0.23);
function clinic(t) {
  return (
    wall +
    windowView(t) +
    at(
      855,
      57,
      box(-11, -9, 317, 364, black, pale, 3) +
        box(0, 0, 295, 335, "#28161e", rust, 2) +
        sign(149, 45, "RX   404", 35) +
        path(
          "M20 60H276M19 264H277M28 282H201M28 297H265M28 313H119",
          rust,
          4,
        ) +
        at(
          147,
          161,
          glow(0, 0, 131, 110, "red", 0.67) +
            group(
              "scale(" + n(1 + 0.07 * Math.sin(8 * t)) + ")",
              neon(
                "M-9 -36 C-45 -104 -115 -18 -34 41L-5 70Q95 17 59 -44Q28 -74 -9 -36Z",
              ) + path("M-59 5H-25L-17 -18L-5 32L10 -12L19 3H54", white, 3),
            ),
        ),
    ) +
    at(
      61,
      326,
      box(-10, -9, 314, 215, black, white, 3, 21) +
        box(0, 0, 291, 190, "#092426", rust, 2, 16) +
        at(13, 22, heartbeat) +
        path("M18 157H252", teal, 3) +
        dot(18 + ((t * 137) % 232), 157, 5, white),
    ) +
    desk +
    rep(3, (i) =>
      at(
        878 + i * 100,
        485 + 17 * i,
        box(0, 0, 88, 127, "#32121b", rose, 4, 18) +
          box(2, -10, 84, 26, "#2b1822", pale, 3, 7) +
          box(0, 38, 88, 61, black, rust, 2) +
          sign(44, 84, "Rx", 32, pink),
      ),
    )
  );
}
function office(t) {
  const terminal =
    box(-11, -11, 474, 317, black, rust, 4, 10) +
    box(0, 0, 452, 293, "#07171c", teal, 2, 7) +
    sign(216, 47, "[sudo] password:", 27, teal) +
    rep(9, (i) =>
      at(
        21,
        69 + i * 19,
        box(0, 0, 66, 5, "#4b696a") +
          box(71, 0, n(61 + noise(i) * 247), 5, i === 8 ? pink : "#276b70"),
      ),
    ) +
    box(23, 245, 15, 24, pink) +
    path("M175 305L156 361H322L289 305", rust, 4, black);
  return (
    wall +
    windowView(t) +
    glow(968, 357, 448, 430, "blue", 0.37) +
    group("matrix(.98 -.035 .02 1 744 106)", terminal) +
    desk +
    at(
      814,
      542,
      path("M14 0H317L395 75H-14Z", rust, 3, black) +
        rep(4, (j) =>
          rep(13, (i) =>
            box(i * 24 + 12 + j * 4, j * 15 + 8, 20, 9, "#36232d", "#805355"),
          ),
        ),
    ) +
    at(
      132,
      472,
      path(
        "M111 13Q189 -10 161 59L111 73M0 0H117L110 104Q57 119 10 104Z",
        pale,
        4,
        black,
      ) +
        sign(61, 66, "#!", 37, pink) +
        rep(3, (i) =>
          path(
            "M" +
              (31 + i * 19) +
              " -5q" +
              n(40 * Math.sin(t * 1.7 + i)) +
              " -31 0 -58t0 -72",
            pale,
            2,
            "none",
            0.52,
          ),
        ),
    ) +
    at(1030, 267, dot(0, 0, 8, Math.sin(t * 6) > 0 ? pink : black))
  );
}
const wheel =
  dot(0, 0, 101, black) +
  dot(0, 0, 77, rust) +
  dot(0, 0, 72, black) +
  dot(0, 0, 47, "#472533") +
  dot(0, 0, 37, black) +
  rep(6, (i) => dot(n(27 * cos(i * 1.047)), n(27 * sin(i * 1.047)), 4, pale));
function truck(t) {
  return (
    street(t) +
    path(
      "M-30 42H821L848 125H1050L1132 337L1267 376V595L-30 624Z",
      rust,
      7,
      "#26121b",
    ) +
    path("M894 155H1027L1096 335H879ZM870 362H1128V503H870Z", rust, 4, black) +
    path(
      "M897 188L952 304M931 179L982 281M1164 480H1259M892 395H945",
      pale,
      4,
    ) +
    box(2, 475, 861, 52, "#6d152c", pink, 3) +
    box(31, 177, 773, 284, black, pale, 3, 5) +
    box(35, 180, 759, 263, "#35121b") +
    glow(347, 184, 555, 283, "gold", 0.32) +
    rep(16, (i) =>
      at(
        i * 49 + 34,
        182,
        path("M0 0H50V32Q25 73 0 32Z", rust, 2, i % 2 ? "#b44354" : "#c29669"),
      ),
    ) +
    rep(14, (i) =>
      at(
        69 + 52 * i,
        253,
        dot(0, 0, 8, pale) +
          glow(0, 0, 41, 47, "gold", 0.57 + 0.2 * sin(i + t * 2)),
      ),
    ) +
    rep(10, (i) =>
      at(
        68 + i * 65,
        348 + 17 * noise(i),
        path(
          "M0 89V34L11 28V2H26V28L36 34V89Z",
          i % 2 ? rose : rust,
          2,
          black,
        ) + box(4, 41, 27, 23, i % 3 ? "#b72c4e" : "#ba784b"),
      ),
    ) +
    box(13, 438, 817, 25, black, pale, 4) +
    at(
      430,
      92,
      glow(0, 15, 521, 143, "red", 0.71) +
        box(-392, -66, 774, 132, black, rose, 6, 22) +
        box(-380, -56, 750, 112, "none", pink, 4, 18) +
        sign(0, 29, "TACOS   AL   PASTOR", 68, pink) +
        sign(0, 26, "TACOS   AL   PASTOR", 65, white),
      0.94 + 0.06 * sin(t * 12),
    ) +
    at(193, 601, wheel) +
    at(1027, 597, wheel) +
    glow(1218, 420, 119, 56, "gold") +
    box(1180, 399, 73, 31, pale, pink, 3, 10)
  );
}
const sets = { street, alley: (t) => street(t, true), truck, office, clinic };
export function background(name, t) {
  const paint = sets[name];
  if (!paint) throw new Error("Unknown set " + name);
  return (
    defs +
    '<g stroke-linecap="round" stroke-linejoin="round">' +
    paint(t) +
    box(0, 0, 1280, 720, "url(#bg-dots)") +
    box(0, 0, 1280, 720, "url(#bg-rim)") +
    "</g>"
  );
}
