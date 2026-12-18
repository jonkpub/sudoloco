// Ink drawing of the developer's workstation. The terminal is also the portal.
import { writeFileSync } from "node:fs";
const tile = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");
let seed = 92;
const dice = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const stars = [
  [45, 198, 9],
  [88, 79, 15],
  [536, 57, 10],
  [601, 107, 6],
  [70, 308, 6],
  [28, 138, 4],
  [559, 139, 4],
  [131, 47, 5],
  [658, 373, 7],
];
const city = tile(21, (i) => {
  const x = i * 15 - 8,
    y = Math.round(43 + dice() * 72),
    w = Math.round(18 + dice() * 17);
  return `<path fill="black" d="M${x} 180V${y}h${w}V180Z"/><path stroke="black" d="M${x + 7} ${y}v-12"/>${tile(6, (j) => tile(4, (k) => (dice() > 0.54 ? `<rect x="${x + k * 5 + 3}" y="${y + 5 + j * 8}" width="2" height="4"/>` : "")))}`;
});
const keyboard = tile(5, (j) => {
  let n = 17 - (j % 2);
  const heights = [0, 13, 27, 42, 59, 78];
  const pt = (x, y) =>
    [97 + x * (1 + y * 0.002) - y * 0.99, y + x * 0.092]
      .map((v) => v.toFixed(1))
      .join(",");
  return tile(n, (i) => {
    const s = 313 / n,
      x = i * s,
      w = (j === 4 && i === 4 ? 7 : 1) * s - 2,
      y = heights[j],
      h = heights[j + 1] - y - 2;
    if (j === 4 && i > 4 && i < 11) return "";
    const poly = (t) =>
      [
        pt(x, y + t),
        pt(x + w, y + t),
        pt(x + w, y + h + t),
        pt(x, y + h + t),
      ].join(" ");
    return `<polygon points="${poly(4)}" fill="#111"/><polygon points="${poly(0)}"/><path d="M${pt(x + 3, y + 4)}l3 .3" stroke-width="1.1"/>`;
  });
});
const drawing = `<svg viewBox="0 0 690 535" xmlns="http://www.w3.org/2000/svg">
<defs>
<pattern id="dots" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M1 1h1m1 2h.8" stroke="black" stroke-width="1.5"/></pattern>
<pattern id="shade" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M-1 1L1 -1M-1 5L5 -1M3 5L5 3" stroke="black" stroke-width="1.5"/></pattern>
<pattern id="lines" width="3" height="3" patternUnits="userSpaceOnUse"><path d="M0 0h3" stroke="black" stroke-width="1"/></pattern>
<clipPath id="crt"><rect width="290" height="190" rx="20"/></clipPath>
<path id="spark" d="M0 -1Q.08 -.05 .82 0Q.08 .05 0 1Q-.08 .05 -.82 0Q-.08 -.05 0 -1"/>
</defs>
<g fill="#151511">${stars.map(([x, y, r]) => `<use href="#spark" transform="translate(${x} ${y}) scale(${r})"/>`).join("")}</g>
<g stroke="#11110e" stroke-width="3.7" stroke-linecap="round" stroke-linejoin="round" fill="#faf9f4">
<path d="M19 412L321 369 686 422 435 522 12 476Z" fill="url(#dots)" stroke="none"/>
<path d="M35 475l233-81 393 28-227 90Z" fill="#111"/>
<!-- CRT desktop computer shell -->
<path d="M121 78L232 29Q244 25 260 26L489 49Q510 51 512 65L534 336Q534 354 510 367L431 413 125 365Z"/>
<path d="M123 78L234 30Q242 26 257 26L495 50 401 88Z" fill="url(#lines)" stroke-width="2"/>
<path d="M407 83L496 51Q509 49 512 69L535 344 426 413Z" fill="url(#shade)" stroke-width="2"/>
${tile(17, (i) => `<path d="M${438 + i * 4} ${108 - i * 1.55}l6 85" stroke-width="2.6"/>`)}
<g transform="matrix(1 .047 .03 1 112 68)">
<rect width="318" height="305" rx="15"/>
<rect x="6" y="5" width="306" height="293" rx="11" stroke-width="1.4"/>
<rect x="14" y="17" width="290" height="207" rx="17" fill="url(#dots)"/>
<path d="M19 212V29Q20 20 39 20L291 21 277 36 43 41Z" fill="#171715" stroke-width="1.6"/>
<g transform="translate(24 30) scale(.94 .96)" clip-path="url(#crt)" fill="#fff" stroke="none">
<path fill="#090908" d="M0 0H290V190H0Z"/>
<path d="M5 139L82 63 207 29 287 123V169H0Z" fill="url(#dots)"/>
<circle cx="179" cy="66" r="43"/>
<g opacity=".87">${tile(108, () => `<circle cx="${Math.floor(dice() * 290)}" cy="${Math.floor(dice() * 90)}" r="${dice() > 0.8 ? 1.2 : 0.65}"/>`)}</g>
<g class="city">${city}</g>
<g class="rain" stroke="white" opacity=".35">${tile(26, (i) => `<path d="M${i * 12} ${(i * 41) % 125}l-4 10"/>`)}</g>
<path d="M16 72v-6l2-2 2 2h4l2-2v7h-9q-6-1-5-6" stroke="white" fill="#111"/>
<path d="M0 123L65 95 106 113 136 114 152 118 189 100 267 82 290 117V190H0Z" fill="#060604"/>
<path d="M0 101L30 84V142L72 124 103 114 108 141 144 124L187 129 222 104 290 85M0 124L76 120 132 132M290 121L230 127 184 134" stroke="#eee" stroke-width="1.1" fill="none"/>
<path d="M4 188L145 132 86 190M274 190L160 132 229 190" fill="white"/>
<path d="M25 188L145 132 68 190M251 190L160 132 236 190" fill="black"/>
${tile(46, () => `<path d="M${Math.floor(dice() * 285)} ${Math.floor(140 + dice() * 50)}h${Math.round(dice() * 31)}" stroke="white" stroke-width=".9"/>`)}
<g stroke="white" stroke-width="1.8" fill="#10100e"><path d="M55 166V94q0-16 24-16m150 86V96q0-11-14-11"/><path fill="white" d="M65 80q9-10 21 0zm141 6q10-8 18 0z"/></g>
<g stroke="#fff" stroke-width="1.4"><path d="M70 82L47 141M82 82l22 59M212 90l-20 45m26-45 15 45" opacity=".3"/></g>
<g class="lamps" fill="#ffdc92"><circle cx="10" cy="147" r="2"/><circle cx="22" cy="147" r="2"/></g>
<g transform="translate(121 91)" fill="black" stroke="#fff" stroke-width="1.7"><path d="M22 21L11 32 1 85 16 86 19 99H49L55 85H69L57 31 45 19Z"/><circle cx="34" cy="17" r="12"/><path d="M11 36Q33 57 56 35M14 54L8 86M51 51L58 87M19 37L35 44 53 34M25 21L35 25 43 23"/><g class="hat"><path d="M16 14Q20-7 28-4L38-2Q47-9 50 13Q78 9 71 16Q35 29-3 15Q-6 8 16 14Z"/><path d="M16 13Q30 19 50 13M20 7Q35 12 48 8"/></g></g>
<rect width="290" height="190" fill="url(#lines)" opacity=".32"/>
<path d="M11 27V13H25M265 13H279V27M11 163V177H25M265 177H279V163" stroke="white" stroke-width="1.5" fill="none"/>

</g>
<rect x="23" y="249" rx="4" width="40" height="28" stroke-width="2"/>
<path d="M32 256l7 6-7 7m11 0h10" fill="none"/>
<path d="M165 258H285" stroke-width="9"/><path d="M167 256H284" stroke="#aaa" stroke-width="1"/>
<circle cx="282" cy="279" r="4" fill="black"/>
<path d="M31 306V329L292 340V303Z" fill="url(#shade)"/>
<path d="M59 311L268 317M61 319L268 326" stroke-width="2"/>
</g>
<!-- Keyboard -->
<g transform="translate(19 384) rotate(-1)">
<path d="M10 78L96 -7 429 24 430 40 391 130 9 95Z" fill="url(#shade)"/>
<path d="M9 79L92-9 429 24 391 115Z"/>
<g class="keys" stroke-width="1.65">${keyboard}</g></g>
<!-- Phone cradle. The real, accessible Rune capture sits above it in HTML. -->
<path d="M505 383L484 471L594 482L620 451L581 381Z" fill="url(#shade)"/>
<path d="M449 467L475 449L631 466L602 489L449 475Z" fill="url(#shade)"/>
<path d="M449 467L475 449L631 466L603 481Z"/>
<path d="M603 481V489"/>
<path d="M647 172l16-18m-13 32 24-8m-26 23 18 2" stroke-width="4"/>
<!-- Anchor the arrow to the glass at all viewport widths. -->
<path class="pen" d="M514 37Q431 34 383 120M383 120l3-28m-3 28 27-12" fill="none" stroke="#faf9f4" stroke-width="8"/>
<path class="pen" d="M514 37Q431 34 383 120M383 120l3-28m-3 28 27-12" fill="none" stroke-width="3.2"/>
</g></svg>`;

const animation = `<style>
@media (prefers-reduced-motion:no-preference) {
.city rect:nth-child(7n){animation:windows 7s steps(1) infinite}
.city rect:nth-child(11n){animation:windows 11s -4s steps(1) infinite}
@keyframes windows{30%,60%{opacity:.1}50%,80%{opacity:1;fill:#ffd788}}
.pen{stroke-dasharray:240;animation:draw 1s ease-out both}
@keyframes draw{from{stroke-dashoffset:240}}
.hat{transform-origin:34px 16px;animation:nod 12s infinite}
@keyframes nod{40%,50%{transform:rotate(0)}45%{transform:rotate(-9deg)}}
.lamps{animation:pass 17s linear infinite}
@keyframes pass{0%,65%{opacity:0}66%{opacity:1;transform:translateX(-20px)}79%,100%{transform:translateX(300px)}}
.rain{animation:rain 8s linear infinite}
@keyframes rain{0%,74%,100%{opacity:0}75%{transform:translateY(-100px)}85%,95%{opacity:.32}100%{transform:translate(-45px,125px)}}
.keys polygon:nth-child(32),.keys polygon:nth-child(98){animation:press 10s infinite}
.keys polygon:nth-child(98){animation-delay:.25s}
@keyframes press{19%,22%{transform:none}20%{transform:translateY(3px);fill:#ccc}}
}
</style>`;
writeFileSync(
  "public/still.svg",
  drawing.replace('class="rain"', 'class="rain" visibility="hidden"'),
);
writeFileSync(
  "public/workstation.svg",
  drawing.replace("<defs>", animation + "<defs>"),
);
