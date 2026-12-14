// Ink drawing of the developer's workstation. The terminal is also the portal.
import { writeFileSync } from "node:fs";
const tile = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");
let seed = 92;
const dice = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const stars = [
  [45, 198, 9],
  [88, 79, 15],
  [536, 57, 10],
  [644, 158, 14],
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
    [97 + x * (1 + y * 0.002) - y * 0.99, 0.32 * x + 1000]
      .map((v, k) => Number(k ? y + x * 0.092 : v).toFixed(1))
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
writeFileSync(
  "public/workstation.svg",
  `<svg viewBox="0 0 690 535" xmlns="http://www.w3.org/2000/svg">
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
<!-- Coiled data lead -->
<path d="M157 334C21 307 12 380 85 386S145 357 90 361S33 408 138 416M430 362C627 361 704 431 603 467S377 464 477 436S648 502 494 516" fill="none" stroke-width="11"/>
<path d="M157 332C21 305 12 378 85 384S145 355 90 359S33 406 138 414M430 360C627 359 704 429 603 465S377 462 477 434S648 500 494 514" fill="none" stroke="#fff" stroke-width="1.6"/>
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
${city}
<path d="M0 123L65 95 106 113 136 114 152 118 189 100 267 82 290 117V190H0Z" fill="#060604"/>
<path d="M0 101L30 84V142L72 124 103 114 108 141 144 124L187 129 222 104 290 85M0 124L76 120 132 132M290 121L230 127 184 134" stroke="#eee" stroke-width="1.1" fill="none"/>
<path d="M4 188L145 132 86 190M274 190L160 132 229 190" fill="white"/>
<path d="M25 188L145 132 68 190M251 190L160 132 236 190" fill="black"/>
${tile(46, () => `<path d="M${Math.floor(dice() * 285)} ${Math.floor(140 + dice() * 50)}h${Math.round(dice() * 31)}" stroke="white" stroke-width=".9"/>`)}
<g stroke="white" stroke-width="1.8" fill="#10100e"><path d="M55 166V94q0-16 24-16m150 86V96q0-11-14-11"/><path fill="white" d="M65 80q9-10 21 0zm141 6q10-8 18 0z"/></g>
<g stroke="#fff" stroke-width="1.4"><path d="M70 82L47 141M82 82l22 59M212 90l-20 45m26-45 15 45" opacity=".3"/></g>
<g transform="translate(121 91)" fill="black" stroke="#fff" stroke-width="1.7"><path d="M22 21L11 32 1 85 16 86 19 99H49L55 85H69L57 31 45 19Z"/><circle cx="34" cy="17" r="12"/><path d="M11 36Q33 57 56 35M14 54L8 86M51 51L58 87M19 37L35 44 53 34M25 21L35 25 43 23"/><path d="M16 14Q20-7 28-4L38-2Q47-9 50 13Q78 9 71 16Q35 29-3 15Q-6 8 16 14Z"/><path d="M16 13Q30 19 50 13M20 7Q35 12 48 8"/></g>
<rect width="290" height="190" fill="url(#lines)" opacity=".32"/>
<path d="M11 27V13H25M265 13H279V27M11 163V177H25M265 177H279V163" stroke="white" stroke-width="1.5" fill="none"/>
<text x="26" y="32" font-family="monospace" font-weight="bold" font-size="14">02:13 AM</text>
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
<path d="M10 78L96 -7 426 26 430 40 357 130 9 95Z" fill="url(#shade)"/>
<path d="M9 79L92-9 429 24 357 115Z"/>
<g stroke-width="1.65">${keyboard}</g></g>
<!-- Handset -->
<g transform="translate(482 166) rotate(7)">
<rect x="7" y="1" width="147" height="288" rx="23" fill="url(#shade)"/>
<rect width="145" height="290" rx="22" fill="#111"/>
<rect x="6" y="6" width="133" height="278" rx="18" stroke-width="1.4"/>
<rect x="50" y="12" width="46" height="9" rx="5" fill="#111" stroke="none"/>
<path d="M16 70H128M16 208H128" stroke-width="1.5"/>
<g stroke="none" fill="#111" font-family="monospace">
<text x="17" y="55" font-size="18" font-weight="bold">Activity</text>
<text x="18" y="92" font-size="11">●  TERMINAL</text>
<text x="18" y="119" font-size="16" font-weight="bold">Build failed</text>
<text x="18" y="139" font-size="12">ui.rs  +1 −1</text>
<rect x="16" y="158" width="112" height="32" rx="16"/>
<text x="72" y="179" text-anchor="middle" font-size="13" fill="white">View diff ↗</text>
<text x="18" y="235" font-size="12">✓  All synced</text>
<rect x="46" y="273" height="4" width="56" rx="2"/></g>
</g>
<path d="M632 202l19-20m-13 34 32-11m-31 26 18 1" stroke-width="4"/>
</g></svg>`,
);
