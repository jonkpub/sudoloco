import { anchor } from "./workspace.js";
import { buildGrip } from "./desk.js";
import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

// The handset moves in camera space. Screen ink is drawn locally, with
// no connection to the separate paired Linux demo.
export function buildPhone(camera, post) {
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
  const hand = new T.Group();
  rig.add(hand);
  hand.scale.setScalar(1.88);
  hand.position.z = 0.009;
  buildGrip(hand);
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
    [19.88, 24.38, "post"],
    [40.23, 43, "SUDOLOCO", "Label scanned", "Open setup", "↗"],
    [55.3, 57.3, "ACTIVITY", "Build failed", "ui.rs", "1 change"],
    [57.3, 59.95, "QUICK SHELL", "$ git diff", "− bottom", "+ safe area"],
    [60.27, 63.31, "LIVE PEEK", "$ cargo test", "12 passed", "Build fixed ✓"],
    [77.36, 78.28, "INVOICE", "Anthropic", "$4,206,969", "Due immediately"],
  ];
  let last;
  return function (t, active) {
    const cue = active && cues.find(([a, b]) => t >= a && t < b);
    const reading = cue?.[2] === "post";
    post.hidden = !reading;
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
      if (reading) drawPost(c);
      else {
        c.fillText(title, 20, 161);
        c.font = "bold 44px Arial";
        text.forEach((line, i) => c.fillText(line, 42, 290 + i * 68, 300));
      }
      c.fillRect(130, 702, 124, 6);
      map.needsUpdate = true;
    }
    const lift = Math.min(1, (t - a) * 3.6, (b - t) * 4);
    rig.position.set(
      0.015 + 0.008 * Math.sin(4 * t),
      (reading ? 0.006 : -0.027) - 0.42 * (1 - lift) ** 2 + 0.006 * Math.cos(5 * t),
      reading ? -0.333 : -0.38,
    );
    rig.rotation.set(-0.18, -0.1, 0.09 + 0.03 * Math.sin(3 * t));
    if (reading) {
      // Use camera-local coordinates even while the player is running.
      camera.updateMatrixWorld();
      anchor(post, face, camera, innerWidth, innerHeight);
    }
    return true;
  };
}

// Snapshot of X's oEmbed text. Keep the original reply readable offline
// and depth-tested behind the fingers, without loading a third-party script.
function drawPost(c) {
  c.fillStyle = "#080808";
  c.fillRect(0, 66, 384, 625);
  c.fillStyle = "#fff";
  c.font = "bold 33px Arial";
  c.fillText("←    Post", 24, 119);
  c.fillText("𝕏", 324, 119);
  c.fillStyle = "#444";
  for (const y of [144, 544]) c.fillRect(0, y, 384, 2);
  c.beginPath();
  c.arc(62, 210, 38, 0, 2 * Math.PI);
  c.fillStyle = "#eee";
  c.fill();
  c.fillStyle = "#111";
  c.font = "bold 48px Arial";
  c.fillText("d", 47, 226);
  c.fillStyle = "#fff";
  c.font = "bold 34px Arial";
  c.fillText("dax", 119, 205);
  c.fillStyle = "#ccc";
  c.font = "27px Arial";
  c.fillText("@thdxr", 119, 238);
  c.font = "23px Arial";
  c.fillText("Replying to @RhysSullivan", 28, 287, 326);
  c.fillText("and @anomalyco", 28, 316);
  c.fillStyle = "#fff";
  c.font = "bold 42px Arial";
  ["huhhhh this", "isn’t remotely", "ready lol"].forEach((line, i) =>
    c.fillText(line, 42, 393 + i * 55, 298),
  );
  c.fillStyle = "#ccc";
  c.font = "24px Arial";
  c.fillText("Dec 5, 2026", 28, 588);
  c.fillStyle = "#fff";
  c.beginPath();
  c.roundRect(26, 616, 332, 64, 32);
  c.fill();
  c.fillStyle = "#101010";
  c.font = "bold 28px Arial";
  c.fillText("View on X  ↗", 108, 658);
}
