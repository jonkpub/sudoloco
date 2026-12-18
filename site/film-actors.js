// Pose the traced pieces directly at the film clock. No animation timers or
// random values, so seeking and frame-by-frame rendering agree.
import mateo from "./public/mateo.svg";
import side from "./public/side.svg";
import doctor from "./public/doctor.svg";
import panic from "./public/panic.svg";
import twins from "./public/twins.svg";
import loco from "./public/loco.svg";

const { sin, cos, abs, PI } = Math;
const n = (x) => +x.toFixed(3);
const pulse = (time, period, offset, width) =>
  Math.exp(
    -1 *
      ((Math.sin(((time - offset) * PI) / period) * period) / (PI * width)) **
        2,
  );
const rotate = (angle, x, y) => `rotate(${n(angle)} ${x} ${y})`;
const move = (x, y) => `translate(${n(x)} ${n(y)})`;
const ink = "#090608";
const bone = "#fff1d6";

// Neck pivot, mouth anchor/width/rest angle, eyebrow start and end points.
// A second hinge on the torso allows the hands to move without rotating the
// sleeves and phone around the origin of the whole portrait.
const matte = {
  mateo:
    "M206 22Q88 27 108 157L143 230L47 340L12 499L97 557L92 710H337L331 546L412 518L373 316L274 236L301 139Q307 20 206 22Z",
  side: "M271 44Q139 53 160 170L72 195L37 473L78 668H288L301 524L396 452L315 414L243 271L282 289L352 170Q391 31 271 44Z",
  doctor:
    "M324 38Q253 34 279 164L300 223L185 285L146 414L86 297L36 328L148 522L205 477L209 745H471L463 484L529 446L492 309L382 238L393 109Q383 27 324 38Z",
  loco: "M113 125Q114 79 243 74Q300-20 356 74Q552 101 424 162L360 174L350 246L465 286L568 507L454 540L483 740H119L156 484L101 674L17 643L117 307L225 240L233 169Z",
  panic: "M265 46Q30 47 123 217L182 353L254 440L519 460L385 280Q500 30 265 46Z",
  twins:
    "M199 22Q91 38 152 191L164 241L80 292L27 612L69 680L113 495L107 741H290L300 461L353 696L373 552L323 292L259 245Q327 25 199 22Z",
};
const rig = {
  mateo: {
    svg: mateo,
    pivot: [210, 267],
    mouth: [211, 254, 48, 0],
    brows: [
      [157, 157, 197, 139],
      [224, 139, 267, 156],
    ],
    arm: "M99 444L144 417L166 414L166 393H255L255 414L281 423L320 450L319 531L87 532Z",
    hinge: [209, 501],
  },
  side: {
    svg: side,
    pivot: [256, 249],
    mouth: [293, 249, 36, 7],
    brows: [
      [265, 151, 311, 143],
      [337, 153, 359, 166],
    ],
    arm: "M218 445L263 410L328 402L340 378L411 382L405 500L344 520L224 514Z",
    hinge: [231, 472],
  },
  doctor: {
    svg: doctor,
    pivot: [329, 221],
    mouth: [328, 201, 44, 0],
    brows: [
      [293, 117, 317, 113],
      [338, 113, 365, 116],
    ],
  },
  panic: {
    svg: panic,
    pivot: [304, 392],
    mouth: [292, 358, 74, -5],
    brows: [
      [187, 214, 216, 197],
      [284, 198, 343, 200],
    ],
  },
  twins: {
    svg: twins,
    pivot: [204, 213],
    mouth: [204, 184, 62, 0],
    brows: [
      [151, 107, 184, 104],
      [219, 103, 251, 109],
    ],
  },
  loco: {
    svg: loco,
    pivot: [296, 249],
    mouth: [296, 227, 57, -4],
    brows: [
      [247, 157, 281, 164],
      [307, 164, 343, 156],
    ],
    arm: "M-27 737L31 697L29 667L107 649L150 629L135 745L55 851L-26 849Z",
    hinge: [66, 661],
  },
};

function hingedTorso(markup, r, name) {
  if (!r.arm) return markup;
  const id = "joint-" + name;
  // Include the second contour of the bottle in the moving hand.
  const bottle = markup.match(/<path d="M497 360[^>]+\/>/)?.[0];
  let edge = "";
  if (bottle) {
    markup = markup.replace(bottle, bottle.replace(/M-1 756[^"]+/, ""));
    edge =
      '<path d="M-1 756L-14 776Q-20 808 20 830" stroke="#fff1d6" stroke-width="4" fill="none"/>';
  }
  return markup.replace(
    /<g class="torso">([\s\S]*?)<\/g>(?=<g class="(?:head|lock)">)/,
    (_, drawing) => `<defs>
  <g id="${id}">${drawing}</g>
  <clipPath id="${id}-sel"><path d="${r.arm}"/></clipPath>
  <clipPath id="${id}-rest"><path d="M-100 -100H1000V1000H-100Z ${r.arm}" clip-rule="evenodd"/></clipPath>
  </defs>
  <use href="#${id}" clip-path="url(#${id}-rest)"/>
  <g class="arm"><use href="#${id}" clip-path="url(#${id}-sel)"/>${edge}</g>`,
  );
}

for (const [name, r] of Object.entries(rig)) {
  const [x, y, w, h] = r.svg
    .match(/viewBox="([^"]+)"/)[1]
    .split(" ")
    .map(Number);
  r.frame = [x - 13, y - 17, w + 26, h + 25].join(" ");
  const art = r.svg
    .split('<g id="still"/>')[1]
    .replace("</svg>", "")
    .replace(/<path [^>]+class="talk"\/>/, "")
    .replace(/<path class="tear" style="[^"]*"/g, '<path class="tear"');
  // The top edge of the hair on the close-up was restored outside its original
  // path in the atlas. Move that edge onto the head before turning it.
  r.art = hingedTorso(
    art.replace(/<\/g>(<path d="M198 34[^>]+\/>)/, "$1</g>"),
    r,
    name,
  ).replace(
    /(<g class="head">[\s\S]*?)(?=<g (?:transform="translate|fill="#070507" class="gaze"))/,
    "$1@EXPRESSION@",
  );
}

function expression(name, r, t, speaking, stress, jaw) {
  const [x, y, w, angle] = r.mouth;
  const thrill = speaking ? stress : 0;
  const browLift =
    (speaking ? 2 : 0) + thrill * 5 + 4 * pulse(t, 4.3, 1.4, 0.42);
  let art = "";
  for (const [index, [a, b, c, d]] of r.brows.entries()) {
    const up = n(browLift * (index === 0 ? 1 : 0.63) + sin(3 * t + index));
    art += `<path d="M${a} ${b} Q${(a + c) / 2} ${n((b + d) / 2 - 6 - up)} ${c} ${n(d - up / 3)}" stroke="${bone}" stroke-width="3" stroke-linecap="round" fill="none"/>`;
  }
  if (!speaking) return art;
  // Vary both aperture and rounding, with a visible tooth line on vowels.
  const open =
    jaw ??
    0.12 +
      0.88 *
        abs(sin(13 * t + sin(8.1 * t) + 0.4 * sin(21 * t))) *
        (0.51 + 0.49 * stress);
  const form = 0.6 + 0.4 * abs(sin(6.7 * t + sin(2 * t)));
  const h = n(open * w * 0.34);
  const a = n(form * w * 0.49);
  const z = n(w * 0.07);
  const smile = name === "loco" || name === "twins" ? 4 : -3;
  return (
    art +
    `<g transform="${move(x, y)} rotate(${angle})">
  <ellipse rx="${w * 0.56}" ry="${n(w * 0.18)}" fill="${ink}"/>
  <path d="M-${a} 1 Q0 ${n(smile - h * 0.55)} ${a} -1 Q0 ${n(smile + h * 1.55)} -${a} 1Z" fill="#290812" stroke="${bone}" stroke-width="2.8"/>
  <path d="M-${n(a * 0.77)} 0Q0 ${n(smile - h * 0.4)} ${n(a * 0.77)} 0Q0 ${n(smile + z)} -${n(a * 0.77)} 0" fill="${bone}"/>
  <path d="M-${n(a * 0.35)} ${n(h * 0.46)} q${n(a * 0.35)} -${n(h * 0.3)} ${n(a * 0.65)} 0" opacity="${n(open)}" stroke="#ff6396" stroke-width="2" fill="none"/>
 </g>`
  );
}

export function actor(name, t, speaking = false, bones = {}) {
  const r = rig[name];
  if (!r) throw new Error("Unknown cast member " + name);
  const stress = 0.5 + 0.5 * sin(9.3 * t + cos(4.6 * t));
  const breath = sin(2.5 * t + 0.25 * sin(3 * t));
  const emphasis = speaking ? stress - 0.4 : 0;
  const jerk = name === "panic" ? sin(32 * t) * 0.85 : 0;
  const look = sin(t * 1.72) + 0.4 * sin(t * 3.33);
  const turn =
    name === "twins" ? 7 * Math.tanh(4 * sin(2.5 * t)) : look * 2.4 + jerk;
  const nod = bones.head ?? n(turn + emphasis * 3.4);
  const beat = pulse(t, 3.7, 0.76, 0.07) + pulse(t, 4.8, 2.56, 0.08);
  const gesture = speaking ? 1 : 0.46;
  const sway =
    move(sin(t * 1.9) * 3 + jerk, breath * 3 - emphasis * 6) +
    " " +
    rotate(bones.body ?? 0, r.pivot[0], name === "panic" ? 452 : 652);
  let limb = 0,
    drop = 0;
  const art = r.art
    .replace(
      "@EXPRESSION@",
      expression(name, r, t, speaking, stress, bones.jaw),
    )
    .replace(
      /class="(head|blink|wink|tear|pointer|vial|gaze|writhe|lock|pulse|arm|pink|mint)"/g,
      (_, k) => {
        let pose = "",
          opacity = 1;
        switch (k) {
          case "head":
            pose = move(0, emphasis * 3 + jerk) + " " + rotate(nod, ...r.pivot);
            break;
          case "arm": {
            const angle =
              name === "loco"
                ? 10 * sin(2.7 * t) - 6 * emphasis
                : name === "side"
                  ? -5 + 5 * look
                  : -2.3 * sin(2 * t);
            // Two-handed poses transmit less of the arm swing to a gripped phone.
            const grip = name === "mateo" ? 0.43 : name === "side" ? 0.64 : 1;
            const swing = bones.arm == null ? angle : bones.arm * grip;
            pose =
              move(0, grip * (5 * breath - 4 * emphasis)) +
              " " +
              rotate(swing, ...r.hinge);
            break;
          }
          case "pulse":
            opacity = 0.77 + 0.16 * sin(t * 3) + 0.07 * cos(t * 10);
            break;
          case "pink":
          case "mint":
            opacity = 0.93 + 0.07 * sin(t * 8);
            break;
          case "vial":
            pose = rotate(
              gesture *
                (sin(4 * t) * 6 + sin(19 * t) * 7 * pulse(t, 3, 1.6, 0.34)),
              79,
              387,
            );
            break;
          case "pointer":
            pose = rotate(
              bones.arm ?? (16 * sin(3 * t) - 10 - 11 * stress) * gesture,
              321,
              492,
            );
            break;
          case "lock":
            pose = rotate(10 * sin(3 * t + 0.75) + emphasis * 5, 296, 373);
            break;
          case "gaze":
            pose = move(2 * Math.tanh(6 * sin(4 * t)), sin(3 * t));
            break;
          case "writhe": {
            const phase = 3.6 * t + limb++ * 1.87;
            pose =
              rotate(26 * sin(phase), 0, 0) +
              " skewY(" +
              n(cos(phase * 1.8) * 16) +
              ") scale(" +
              n(0.91 + 0.15 * cos(phase)) +
              " " +
              n(0.9 + 0.2 * sin(phase)) +
              ")";
            break;
          }
          case "wink":
          case "blink": {
            const blink = Math.min(
              1,
              beat + (k === "wink" ? pulse(t, 4.2, 1.8, 0.19) : 0),
            );
            pose = "scale(1 " + n(blink) + ")";
            opacity = blink;
            break;
          }
          case "tear": {
            const phase = ((t + drop++ * 1.52) % 3) / 3;
            pose = move(2 * sin(phase * 21), 155 * phase * phase);
            opacity = Math.max(0, Math.min(phase * 18, 1, 2 - 3 * phase));
            break;
          }
        }
        return (
          'opacity="' +
          n(opacity) +
          '"' +
          (pose ? ' transform="' + pose + '"' : "")
        );
      },
    );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" preserveAspectRatio="xMidYMax meet" viewBox="${r.frame}"><g transform="${sway}"><path d="${matte[name]}" fill="#090609"/>${art}</g></svg>`;
}
