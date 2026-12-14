import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

// The handset moves in camera space. Screen ink is drawn locally, with
// no connection to the separate paired Linux demo.
export function buildPhone(camera) {
  const rig = new T.Group();
  camera.add(rig);
  const box = (w, h, d, r, color, x, y, z) => {
    const m = new T.Mesh(
      new RoundedBoxGeometry(w, h, d, 3, r),
      new T.MeshStandardMaterial({ color }),
    );
    m.position.set(x, y, z);
    rig.add(m);
  };
  box(0.152, 0.301, 0.02, 0.01, 0x888888, 0, 0, 0);
  box(0.15, 0.299, 0.014, 0.007, 0x111111, 0, 0, 0.005);
  box(0.046, 0.006, 0.003, 0.001, 0x777777, 0, 0.141, 0.012);
  for (let i = 0; i < 4; i++)
    box(0.04, 0.025, 0.039, 0.012, 0x474747, -0.073, -0.027 * i, 0.002);
  box(0.042, 0.102, 0.046, 0.02, 0x555555, 0.075, -0.069, 0);
  box(0.117, 0.2, 0.102, 0.044, 0x191919, 0.038, -0.197, -0.04);
  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 740;
  const c = canvas.getContext("2d"),
    map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  const face = new T.Mesh(
    new T.PlaneGeometry(0.138, 0.266),
    new T.MeshBasicMaterial({ map }),
  );
  face.position.z = 0.013;
  rig.add(face);
  const cues = [
    [6.54, 9.24, "TERMINAL", "[sudo]", "Password: _", "Request timed out"],
    [
      19.88,
      24.38,
      "DAX  /  PARODY",
      "deadbolt isn’t",
      "even close",
      "to ready.",
    ],
    [40.23, 43, "SUDOLOCO", "Label scanned", "Open setup", "↗"],
    [55.3, 57.3, "ACTIVITY", "Build failed", "ui.rs", "1 change"],
    [57.3, 59.95, "QUICK SHELL", "$ git diff", "− bottom", "+ safe area"],
    [60.27, 63.31, "LIVE PEEK", "$ cargo test", "12 passed", "Build fixed ✓"],
    [77.36, 78.28, "INVOICE", "Anthropic", "$4,206,969", "Due immediately"],
  ];
  let last;
  return function (t, active) {
    const cue = active && cues.find(([a, b]) => t >= a && t < b);
    rig.visible = !!cue;
    if (!cue) return false;
    const [a, b, title, ...text] = cue;
    if (last !== a) {
      last = a;
      c.fillStyle = "#111";
      c.fillRect(0, 0, 384, 740);
      c.fillStyle = "white";
      c.font = "bold 29px monospace";
      c.fillText("02:13         ▮▮▮", 22, 50);
      c.fillRect(21, 85, 342, 3);
      c.fillRect(21, 605, 342, 3);
      c.fillText(title, 20, 161);
      c.font = "bold 44px Arial";
      text.forEach((line, i) => c.fillText(line, 42, 290 + i * 68, 300));
      c.fillRect(130, 702, 124, 6);
      map.needsUpdate = true;
    }
    const lift = Math.min(1, (t - a) * 3.6, (b - t) * 4);
    rig.position.set(
      0.015 + 0.008 * Math.sin(4 * t),
      -0.027 - 0.42 * (1 - lift) ** 2 + 0.006 * Math.cos(5 * t),
      -0.38,
    );
    rig.rotation.set(-0.18, -0.1, 0.09 + 0.03 * Math.sin(3 * t));
    return true;
  };
}
