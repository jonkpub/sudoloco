// Reuse the app's Rune Icon bodies. Fail the site build if a source mark
// changes shape rather than silently shipping a blank animation.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const read = (name) =>
  readFileSync("../crates/app/src/ui/" + name + ".rs", "utf8");
const peek = read("peek"),
  status = read("status"),
  safe = read("safe"),
  pour = read("pour");
function icon(src, name) {
  const part = src
    .split("static " + name + ": Icon = Icon {")[1]
    ?.split("\n};")[0];
  const body = part?.match(/body:\s*r(#+)"([\s\S]*?)"\1,/);
  if (!body) throw Error("Missing app icon " + name);
  return body[2];
}
const sign = peek.split("static SIGN:")[1].split("static OPEN:")[0];
const neon = (src) => {
  const d = src.match(/neon!\(\s*"([^"]+)"/)[1];
  return ["#fc184f", "#ff425e", "#ffda9c"]
    .map(
      (stroke, i) =>
        '<path fill="none" stroke="' +
        stroke +
        '" stroke-linecap="round" opacity="' +
        (i ? 1 : 0.24) +
        '" stroke-width="' +
        [6.8, 3.4, 1.4][i] +
        '" d="' +
        d +
        '"/>',
    )
    .join("");
};
const put = (x, y, body, extra = "") =>
  '<g transform="translate(' +
  x +
  " " +
  y +
  ')" ' +
  extra +
  ">" +
  body +
  "</g>";
const mark = (name) => icon(peek, name);
const face = (name) =>
  '<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" class="face-' +
  name +
  '" d="' +
  status
    .split("expression!(")
    .find((s) => s.trimStart().startsWith(name + ","))
    .split('"')[1] +
  '"/>';
const art = {
  street:
    put(0, -79, mark("FLOOR"), 'opacity=".48"') +
    mark("STREET") +
    mark("LIGHT") +
    put(
      40,
      117,
      sign.split('translate(0 140)">')[1].split('"##')[0] +
        neon(sign) +
        '<g class="tube">' +
        neon(peek.split("static TUBE:")[1]) +
        "</g>",
    ) +
    put(45, 205, mark("LOUNGE")) +
    put(164, 195, mark("OPEN")) +
    put(75, 46, mark("EYES") + '<g class="gaze">' + mark("PUPILS") + "</g>") +
    '<svg x="89" y="195" width="64" height="95" overflow="hidden">' +
    mark("DRAPE") +
    '<g transform="translate(64 0) scale(-1 1)">' +
    mark("DRAPE") +
    "</g></svg>",
  serve:
    put(15, 88, icon(status, "TRUCK")) +
    put(
      246,
      88,
      icon(status, "PAPI") +
        '<g color="#ffc354">' +
        icon(status, "GOLD") +
        "</g>" +
        ["OPEN", "BITE", "HAPPY"].map(face).join(""),
    ) +
    put(95, 125, icon(status, "PACKET"), 'class="packet"'),
  vault:
    icon(safe, "CASE") +
    put(
      3.5,
      9,
      icon(safe, "DOOR") + put(4, 9, icon(safe, "DIAL"), 'class="dial"'),
      'class="door"',
    ),
  pour:
    put(81, 26, pour.split('r##"')[1].split('"##')[0], 'class="bottle"') +
    '<path class="stream" stroke="#ffbe5d" stroke-width="3" stroke-linecap="round" d="M125 60Q139 66 139 115"/><g transform="translate(112 105) scale(2.3)"><path class="fill" fill="#f2ad45" d="M5 7h14l-1.5 12q-6 3-11 0Z"/>' +
    icon(pour, "GLASS") +
    "</g>",
};
mkdirSync("target", { recursive: true });
writeFileSync("target/marks.js", "export default " + JSON.stringify(art));

const app = read("marks");
const controls = Object.fromEntries(
  [...app.matchAll(/mark!\(\s*(\w+),\s*r#"(.*?)"#/gs)].map(([, key, path]) => [
    key,
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' +
      path +
      "</svg>",
  ]),
);
for (const key of [
  "TERMINAL_ICON",
  "EYES",
  "KINGS",
  "COMPUTERS",
  "RECEIPT",
  "MIXER",
  "SAFE",
  "SAUCE",
  "FACE_ID",
])
  if (!controls[key]) throw Error(key);
controls.BACK = icon(app, "BACK");
controls.TABLE = icon(app, "TABLE");
writeFileSync(
  "target/controls.js",
  "export default " + JSON.stringify(controls),
);
