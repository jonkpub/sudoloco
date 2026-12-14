// Street graphics are drawn once onto a single atlas. No external textures.
import * as T from "three";

export const businesses = [
  ["HOTEL", "THE MONTANA", "VACANCY"],
  ["PEEK", "LIVE PEEK SHOWS", "AFTER DARK"],
  ["RX", "NIGHT CLINIC", "24 HRS"],
  ["BAR", "THE FOUR ACES", "POKER"],
  ["TACOS", "TACOS AL PASTOR", "TACOS"],
  ["ALLEY", "CALLEJÓN", "TEQUILA"],
  ["CASH", "LOANS & PAWN", "CASH"],
  ["HOTEL", "SUDOLOCO", "VACANCY"],
  ["JAZZ", "THE BLUE ROOM", "JAZZ"],
  ["DINER", "PHIL’S DINER", "24 HRS"],
  ["CINE", "MIDNIGHT CINEMA", "FILMS"],
  ["BEER", "DEAD LETTER", "OPEN"],
];
export function seed(value = 173) {
  return () => {
    value = (Math.imul(1664525, value) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}
export function canvasMap(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return [texture, canvas.getContext("2d")];
}
export function paintAtlas() {
  const [map, c] = canvasMap(2048, 2048),
    rand = seed();
  const frames = new Map();
  const rect = (x, y, w, h, tone) => {
    c.fillStyle = "rgb(" + tone + " " + tone + " " + tone + ")";
    c.fillRect(x, y, w, h);
  };
  function edge(x, y, w, h, tone, line = 2) {
    c.strokeStyle = "rgb(" + tone + " " + tone + " " + tone + ")";
    c.lineWidth = line;
    c.strokeRect(x, y, w, h);
  }
  function cell(id, x, y, w, h, paint) {
    c.save();
    c.translate(x, y);
    c.beginPath();
    c.rect(0, 0, w, h);
    c.clip();
    rect(0, 0, w, h, 4);
    paint();
    c.restore();
    frames.set(id, [
      (x + 1) / 2048,
      1 - (y + h - 1) / 2048,
      (x + w - 1) / 2048,
      1 - (y + 1) / 2048,
    ]);
  }
  function tube(art, radius = 9) {
    c.save();
    c.strokeStyle = c.fillStyle = "#fff";
    c.lineJoin = "round";
    c.lineCap = "round";
    for (const size of [radius * 2, radius, 0]) {
      c.shadowBlur = size;
      c.shadowColor = "white";
      c.globalAlpha = size ? 0.47 : 1;
      art();
    }
    c.restore();
  }
  function letters(text, x, y, width, fontSize, tone = 250) {
    c.font = "900 " + fontSize + 'px Impact, "Arial Narrow", sans-serif';
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = "rgb(" + tone + " " + tone + " " + tone + ")";
    c.fillText(text, x, y, width);
  }
  function bulbs(x, y, w, h, d) {
    c.save();
    for (let i = x; i <= x + w; i += d) {
      rect(i, y, 4, 4, rand() > 0.08 ? 251 : 83);
      rect(i, y + h, 4, 4, rand() > 0.08 ? 254 : 99);
    }
    for (let j = y + d; j < y + h; j += d) {
      rect(x, j, 4, 4, 250);
      rect(x + w, j, 4, 4, 245);
    }
    c.restore();
  }
  for (let i = 0; i < 12; i++) {
    const [vertical, title, caption] = businesses[i],
      neon = i !== 6;
    cell("title" + i, (i % 4) * 512, Math.floor(i / 4) * 128, 512, 128, () => {
      rect(0, 0, 512, 128, 15);
      edge(2, 3, 508, 122, 97, 3);
      if (i % 3 === 1) bulbs(10, 10, 490, 105, 10);
      else {
        edge(8, 9, 496, 110, 175);
        edge(13, 14, 486, 100, 76);
      }
      c.lineWidth = 2;
      tube(
        () => {
          if (i === 1 || i === 7 || i === 3 || i === 2 || i === 4) {
            c.font = "900 66px Impact, sans-serif";
            c.textAlign = "center";
            c.textBaseline = "middle";
            c.strokeText(title, 256, 68, 442);
          } else letters(title, 256, 68, 442, 66);
        },
        neon ? 6 : 2,
      );
      rect(43, 102, 426, 1, 89);
    });
    cell("blade" + i, i * 128, 384, 128, 512, () => {
      edge(4, 6, 120, 500, 103, 4);
      edge(11, 15, 106, 480, 200, 2);
      const hh = 388 / vertical.length;
      tube(() => {
        for (let j = 0; j < vertical.length; j++)
          letters(
            vertical[j],
            64,
            35 + hh * (0.5 + j),
            77,
            Math.min(110, hh),
            j === 2 && i === 8 ? 118 : 255,
          );
        c.lineWidth = 6;
        c.stroke(new Path2D("M29 440L64 472L99 440M31 428L64 457L97 428"));
      }, 5);
      for (let j = 20; j <= 492; j += 13) {
        rect(4, j, 3, 5, 223);
        rect(120, j, 3, 5, 201);
      }
    });
    cell(
      "shop" + i,
      (i % 4) * 512,
      896 + Math.floor(i / 4) * 256,
      512,
      256,
      () => {
        rect(0, 0, 512, 256, 15);
        for (let y = 0; y < 256; y += 12)
          for (let x = -35; x < 512; x += 36)
            rect(x + (y % 24 ? 18 : 0), y, 35, 11, 18 + rand() * 26);
        const nightclub = [1, 3, 5, 8].includes(i);
        for (const x of [24, 335]) {
          rect(x, 28, 152, 180, 7);
          edge(x, 28, 152, 180, 118, 3);
          const a = c.createLinearGradient(0, 36, 0, 198);
          a.addColorStop(0, nightclub ? "#494949" : "#d2d2d2");
          a.addColorStop(1, "#080808");
          c.fillStyle = a;
          c.fillRect(x + 6, 35, 140, 164);
          if (nightclub || [0, 7].includes(i)) {
            for (let j = 0; j < 48; j++) {
              const xx = j * 3;
              rect(x + 6 + xx, 35, 3, 164, 22 + Math.sin(j * 1.4) * 15);
              rect(x + 6 + xx, 35, 3, 42 + Math.sin(j * 0.067) * 17, 12);
            }
            tube(() => {
              c.lineWidth = 3;
              c.lineJoin = "round";
              if (i === 3) letters(x === 24 ? "♠" : "♦", x + 76, 123, 87, 103);
              else if (i === 8)
                c.stroke(
                  new Path2D(
                    x === 24
                      ? "M82 146V85L119 73V134M82 96L119 84 M82 144a14 10 0 1 1 -1 -2M119 133a14 10 0 1 1 -1 -2"
                      : "M394 155V82L436 69V142M394 95L436 82 M394 155a14 10 0 1 1 -1 -2M436 140a14 10 0 1 1 -1 -2",
                  ),
                );
              else if (i === 0 || i === 7) {
                letters(x === 24 ? "ROOMS" : "BATHS", x + 77, 124, 121, 31);
                edge(x + 12, 99, 128, 50, 220);
              } else if (i === 5) {
                letters(x === 24 ? "TEQUILA" : "MEZCAL", x + 77, 124, 118, 30);
              } else
                c.stroke(
                  new Path2D(
                    x < 100
                      ? "M62 83H128L95 122Z M95 122V159 M74 159H115 M86 101L66 69"
                      : "M366 94Q385 60 390 99Q410 154 446 132L467 156H423L379 107V155H372Q376 122 366 94Z",
                  ),
                );
            });
          } else if ([2, 6, 10].includes(i)) {
            for (let j = 0; j < 20; j++)
              rect(x + 6, 35 + j * 8, 140, 6, i === 6 ? 22 : 51);
            rect(x + 74, 33, 4, 167, 8);
            if (i === 2)
              tube(() => {
                rect(x + 59, 80, 32, 89, 247);
                rect(x + 29, 109, 92, 32, 247);
              });
            if (i === 6)
              tube(() =>
                letters(x === 24 ? "$$$" : "GOLD", x + 75, 129, 109, 46),
              );
            if (i === 10) {
              rect(x + 17, 49, 116, 138, 17);
              edge(x + 17, 49, 116, 138, 141);
              letters("NOW", x + 75, 74, 100, 29);
              letters("SHOWING", x + 75, 99, 110, 21);
              letters(x === 24 ? "NOIR" : "II", x + 75, 150, 97, 47);
            }
          } else if ([4, 9].includes(i)) {
            rect(x + 5, 171, 140, 29, 29);
            for (let m = 0; m < 6; m++) {
              rect(x + 17 + m * 21, 152, 16, 17, 41);
              rect(x + 18 + m * 21, 151, 17, 3, 200);
            }
            tube(() => {
              letters(
                i === 4
                  ? x === 24
                    ? "TACOS"
                    : "$2"
                  : x === 24
                    ? "COFFEE"
                    : "PIE",
                x + 75,
                104,
                112,
                27,
              );
            });
            for (let m = 0; m < 10; m++)
              rect(x + 6 + m * 14, 37, 14, 30, m % 2 ? 24 : 183);
          } else {
            for (let row = 0; row < 3; row++) {
              const bottom = 186 - 43 * row;
              rect(x + 4, bottom, 144, 4, 20);
              for (let m = 0; m < 10; m++) {
                const k = x + 7 + m * 14,
                  h = 9 + rand() * 16,
                  f = rand() * 50;
                rect(k, bottom - h, 10, h, f);
                rect(k + 3, bottom - h - 7, 4, 7, f);
                rect(k + 1, bottom - h + 3, 8, 5, 80 + 99 * rand());
              }
            }
            rect(x + 70, 35, 5, 164, 8);
          }
          rect(x + 5, 55, 141, 4, 7);
          rect(x - 5, 208, 162, 8, 90);
        }
        edge(194, 23, 124, 232, 144, 3);
        rect(198, 26, 116, 234, 7);
        for (let x = 202; x < 300; x += 56) {
          edge(x, 35, 51, 210, 83, 3);
          edge(x + 5, 44, 41, 111, 86, 2);
          edge(x + 5, 165, 41, 69, 65, 2);
          rect(x + 8, 46, 36, 106, nightclub ? 11 : 61);
        }
        rect(244, 121, 4, 32, 211);
        rect(263, 121, 4, 32, 211);
        tube(() => letters(caption, 257, 83, 90, 18), 6);
        rect(0, 0, 512, 16, 7);
      },
    );
  }
  // Repeating masonry, sashes, drawn blinds and emergency exits.
  for (let i = 0; i < 8; i++)
    cell("brick" + i, i * 256, 1664, 256, 384, () => {
      const light = (i % 3) * 10;
      for (let row = 0; row < 39; row++)
        for (let col = -1; col < 13; col++)
          rect(
            col * 23 + (row % 2) * 12,
            row * 10,
            22,
            9,
            light + 18 + 14 * rand(),
          );
      rect(39, 51, 181, 261, 8);
      const lit = [1, 4, 7].includes(i);
      edge(44, 60, 165, 238, 70 + light);
      rect(51, 69, 151, 224, lit ? (i === 7 ? 234 : 116) : 12);
      if (i % 2) {
        const stop = 81 + rand() * 180;
        for (let y = 70; y < stop; y += 8) rect(51, y, 151, 5, lit ? 52 : 4);
        rect(171, 69, 2, 145, 28);
      }
      if (i % 4 === 0)
        for (let x = 53; x < 201; x += 5)
          rect(x, 69, 3, 225, lit ? 105 + 50 * Math.sin(x * 0.24) : 20);
      rect(123, 68, 7, 232, 12);
      rect(51, 173, 151, 10, 8);
      rect(52, 115, 151, 4, 16);
      rect(52, 238, 151, 4, 16);
      rect(24, 47, 208, 13, 89 + light);
      rect(31, 59, 198, 5, 22);
      rect(25, 300, 205, 13, 107 + light);
      if (i === 6) {
        rect(61, 231, 129, 65, 79);
        for (let y = 240; y < 287; y += 5) rect(68, y, 94, 3, 9);
      }
      for (let k = 0; k < 80; k++)
        rect(rand() * 256, rand() * 384, 1.5, rand() * 13, rand() * 40);
    });
  // A glazed water tower, pavement signage, and high rise windows.
  cell("tower", 1536, 384, 256, 512, () => {
    for (let y = 5; y < 512; y += 16)
      for (let x = 6; x < 256; x += 12)
        rect(x, y, 6, 9, rand() > 0.73 ? 84 + rand() * 151 : 15 + rand() * 12);
    for (let m = 2; m < 256; m += 66) rect(m, 0, 2, 512, 38);
  });
  cell("poster", 1792, 384, 256, 512, () => {
    edge(3, 5, 249, 502, 199, 5);
    letters("THE", 128, 66, 176, 53);
    letters("HOUSE", 128, 147, 233, 76);
    letters("♠", 128, 260, 190, 170);
    letters("ALWAYS", 128, 386, 231, 61);
    letters("WINS", 128, 459, 218, 65);
  });
  return { map, frames };
}
