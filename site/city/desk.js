// A seated insert set. Units are metres, with +Z toward the viewer. The two
// addressable screens remain independent meshes so that native HTML can be
// attached to their projected corners without racing the WebGL render loop.
import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { canvasMap, seed } from "./world-art.js";

const { sin, cos, PI } = Math;
const vec = (...p) => new T.Vector3(...p);
const up = vec(0, 1, 0);
function group(parent, x = 0, y = 0, z = 0) {
  const g = new T.Group();
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
function mesh(parent, shape, material, x = 0, y = 0, z = 0) {
  const m = new T.Mesh(shape, material);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
function panel(parent, x, y, z, w, h, map = null) {
  return mesh(
    parent,
    new T.PlaneGeometry(w, h),
    new T.MeshBasicMaterial(map ? { map } : { color: 0x080808 }),
    x,
    y,
    z,
  );
}

// All solid parts belonging to one moving joint share a draw call.
function sculpt(parent, draw) {
  const parts = [];
  function add(geometry, p, value, rotation) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    if (rotation) g.applyQuaternion(rotation);
    g.translate(...p);
    const rgb = new Float32Array(3 * g.attributes.position.count).fill(
      new T.Color(0x010101 * value).g,
    );
    g.setAttribute("color", new T.BufferAttribute(rgb, 3));
    parts.push(g);
  }
  const box = (p, w, h, d, v, r = 0) =>
    add(
      r ? new RoundedBoxGeometry(w, h, d, 2, r) : new T.BoxGeometry(w, h, d),
      p,
      v,
    );
  const ball = (p, w, h, d, v) =>
    add(new T.SphereGeometry(1, 16, 10).scale(w, h, d), p, v);
  const line = (points, r, v) =>
    add(
      new T.TubeGeometry(
        new T.CatmullRomCurve3(points.map((p) => vec(...p))),
        points.length * 3,
        r,
        8,
      ),
      [0, 0, 0],
      v,
    );
  function rod(a, b, r, v, r2 = r, sides = 16) {
    const dir = vec(...b).sub(vec(...a));
    add(
      new T.CylinderGeometry(r2, r, dir.length(), sides),
      vec(...a)
        .lerp(vec(...b), 0.5)
        .toArray(),
      v,
      new T.Quaternion().setFromUnitVectors(up, dir.normalize()),
    );
  }
  // Hand-carved palm and finger sections, with separate pads and nails.
  function loft(rows, v) {
    const xyz = [],
      tri = [],
      segments = 16;
    for (const [j, [x, y, z, rx, rz]] of rows.entries())
      for (let i = 0; i < segments; i++) {
        const a = (i * 2 * PI) / segments,
          k = j * segments + i,
          l = j * segments + ((i + 1) % segments);
        xyz.push(x + rx * sin(a), y, z + rz * cos(a));
        if (j) tri.push(k - segments, l - segments, l, k - segments, l, k);
      }
    const geom = new T.BufferGeometry();
    geom.setAttribute("position", new T.Float32BufferAttribute(xyz, 3));
    geom.setIndex(tri);
    geom.computeVertexNormals();
    geom.setAttribute(
      "uv",
      new T.Float32BufferAttribute(new Float32Array((xyz.length / 3) * 2), 2),
    );
    add(geom, [0, 0, 0], v);
  }
  draw({ box, rod, line, ball, add, loft });
  const mat = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.66,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `
    float angle=1.-abs(dot(normal,normalize(vViewPosition)));
    float scratch=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.0671,.00584))));
    float shade=smoothstep(.74,.99,fract((gl_FragCoord.x+gl_FragCoord.y)*.083 + scratch*.13));
    outgoingLight=(outgoingLight+.045*diffuseColor.rgb)*(1.-.15*shade)+vec3(.31*pow(max(0.,angle),4.));
    #include <opaque_fragment>`,
    );
  };
  return mesh(parent, mergeGeometries(parts), mat);
}

function windowView(scene, random) {
  const [map, c] = canvasMap(2048, 1024);
  const sky = c.createLinearGradient(0, 0, 0, 1024);
  sky.addColorStop(0, "#111");
  sky.addColorStop(0.45, "#898989");
  sky.addColorStop(1, "#181818");
  c.fillStyle = sky;
  c.fillRect(0, 0, 2048, 1024);
  const grey = (v) => "rgb(" + v + " " + v + " " + v + ")";
  for (let layer = 0; layer < 3; layer++) {
    let x = -15;
    while (x < 2048) {
      const w = Math.floor(58 + random() * 119 + layer * 26);
      const y = Math.floor(20 + random() * 361 + layer * 171);
      c.fillStyle = grey(Math.round(65 - 29 * layer + random() * 16));
      c.fillRect(x, y, w, 1024);
      c.fillRect(x + 13, y - 29, w * 0.6, 37);
      c.fillRect(x + w * 0.33, y - 75, 3, 78);
      c.fillRect(x + 18, y - 45, w / 3, 2);
      c.fillStyle = "#ddd";
      c.fillRect(x + w * 0.33, y - 77, 4, 3);
      for (let j = y + 9; j < 1024; j += 16 + layer * 8) {
        for (let i = x + 5; i < x + w - 9; i += 12 + layer * 5) {
          const v = random();
          c.fillStyle = grey(
            v > 0.66
              ? Math.floor(130 + 125 * random())
              : Math.floor(23 + 39 * random() - layer * 8),
          );
          c.fillRect(i, j, 5 + layer * 3, 9 + layer * 6);
        }
      }
      x += w + 6;
    }
  }
  for (let i = 0; i < 5; i++) {
    c.strokeStyle = "#090909";
    c.lineWidth = 2 + i;
    c.beginPath();
    c.moveTo(0, 76 + i * 51);
    c.quadraticCurveTo(1123, 902 - i * 68, 2048, 109 + i * 26);
    c.stroke();
  }
  // Beaded water on the glass, with the street reflected on its lower edges.
  for (let j = 0; j < 3400; j++) {
    const x = random() * 2048,
      y = random() * 1024,
      w = 0.7 + random() * 3;
    c.fillStyle = "rgba(0,0,0,.57)";
    c.beginPath();
    c.ellipse(x, y, w, 1.26 * w, 0, 0, 2 * PI);
    c.fill();
    c.fillStyle = "rgba(255,255,255,.7)";
    c.fillRect(x - w * 0.58, y + w * 0.5, w * 0.9, 1.6);
  }
  panel(scene, 0, 0.091, -0.57, 1.68, 0.84, map);
  const drops = new Float32Array(680 * 6);
  for (let i = 0; i < drops.length; i += 6) {
    drops[i] = random() * 1.66 - 0.83;
    drops[i + 1] = random() * 0.86 - 0.35;
    drops[i + 2] = drops[i + 5] = -0.562;
    drops[i + 3] = drops[i] + 0.004;
    drops[i + 4] = drops[i + 1] + 0.019;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute(
    "position",
    new T.BufferAttribute(drops, 3).setUsage(T.DynamicDrawUsage),
  );
  scene.add(
    new T.LineSegments(
      geo,
      new T.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.49,
      }),
    ),
  );
  const initial = drops.slice();
  return (t) => {
    for (let i = 0; i < drops.length; i += 6) {
      const y = initial[i + 1] - t * (0.43 + 0.19 * (i % 7));
      drops[i + 1] = y - Math.floor((y + 0.35) / 0.86) * 0.86;
      drops[i + 4] = drops[i + 1] + 0.019;
    }
    geo.attributes.position.needsUpdate = true;
  };
}
function furnishings(scene) {
  // Venetian blinds, braided cords and a sprung task lamp.
  sculpt(scene, ({ box, rod, line, ball, add }) => {
    for (const x of [-0.573, -0.182, 0.216, 0.595])
      box([x, 0.189, -0.433], 0.018, 0.78, 0.045, 47);
    for (const y of [0.018, 0.365]) box([0, y, -0.415], 1.7, 0.041, 0.053, 91);
    for (let j = 0; j < 7; j++)
      add(
        new T.BoxGeometry(1.68, 0.0025, 0.047).rotateX(0.37),
        [0, 0.282 + j * 0.041, -0.37],
        25,
      );
    for (const x of [-0.491, 0.065, 0.436])
      rod([x, 0.279, -0.356], [x, 0.71, -0.356], 0.0017, 125);
    rod([0.437, 0.277, -0.357], [0.437, 0.141, -0.357], 0.0014, 171);
    ball([0.437, 0.135, -0.357], 0.004, 0.009, 0.004, 182);
    box([0, 0.012, -0.367], 1.65, 0.029, 0.099, 70);
    rod([-0.41, 0, -0.09], [-0.41, 0.018, -0.09], 0.075, 71, 0.066);
    for (const dx of [0, 0.014]) {
      rod(
        [-0.414 + dx, 0.012, -0.095],
        [-0.535 + dx, 0.257, -0.135],
        0.005,
        68,
      );
      rod(
        [-0.535 + dx, 0.257, -0.135],
        [-0.362 + dx, 0.386, -0.086],
        0.005,
        93,
      );
    }
    ball([-0.527, 0.257, -0.135], 0.017, 0.017, 0.015, 160);
    rod([-0.36, 0.39, -0.087], [-0.348, 0.357, -0.084], 0.022, 63);
    rod([-0.348, 0.358, -0.084], [-0.317, 0.288, -0.08], 0.032, 19, 0.082, 36);
    rod([-0.317, 0.288, -0.08], [-0.315, 0.283, -0.08], 0.082, 229, 0.081, 36);
    line(
      [
        [-0.414, 0.024, -0.093],
        [-0.551, 0.263, -0.138],
        [-0.464, 0.309, -0.102],
        [-0.36, 0.391, -0.086],
      ],
      0.0027,
      15,
    );
    // Thick mug with a black coffee surface and a ring handle.
    rod([-0.337, 0.002, 0.025], [-0.337, 0.101, 0.025], 0.038, 41, 0.043, 32);
    rod([-0.337, 0.101, 0.025], [-0.337, 0.103, 0.025], 0.043, 202, 0.043, 32);
    rod([-0.337, 0.103, 0.025], [-0.337, 0.104, 0.025], 0.039, 12, 0.039, 32);
    line(
      [
        [-0.374, 0.084, 0.027],
        [-0.403, 0.078, 0.022],
        [-0.405, 0.045, 0.027],
        [-0.371, 0.022, 0.024],
      ],
      0.006,
      133,
    );
    // Stacked documents and a turned pencil, woven power cable and wall speaker.
    for (let j = 0; j < 7; j++)
      add(
        new T.BoxGeometry(0.156, 0.001, 0.196).rotateY(0.23 + j * 0.036),
        [0.211, 0.002 + j * 0.001, 0.105],
        171 - j * 10,
      );
    rod([0.193, 0.014, 0.018], [0.245, 0.014, 0.191], 0.0042, 34);
    rod([0.245, 0.014, 0.191], [0.25, 0.014, 0.206], 0.004, 202, 0.0004);
    box([0.317, 0.109, -0.104], 0.134, 0.214, 0.103, 38, 0.008);
    for (const [y, r] of [
      [0.067, 0.048],
      [0.162, 0.03],
    ]) {
      rod([0.317, y, -0.056], [0.317, y, -0.044], r, 113, r, 32);
      rod([0.317, y, -0.044], [0.317, y, -0.038], r * 0.93, 18, r * 0.88, 32);
      ball([0.317, y, -0.038], r * 0.43, r * 0.43, 0.009, 53);
    }
    line(
      [
        [0.087, 0.011, 0.035],
        [0.114, 0.008, 0.042],
        [0.153, 0.008, -0.036],
        [0.065, 0.008, -0.083],
        [0.095, 0.01, -0.16],
        [0.251, 0.01, -0.147],
      ],
      0.003,
      31,
    );
  });
  const [grain, c] = canvasMap(1024, 512),
    random = seed(54);
  c.fillStyle = "#242424";
  c.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 3200; i++) {
    c.fillStyle = "rgba(210,210,210," + random() * 0.18 + ")";
    c.fillRect(
      random() * 1080 - 66,
      random() * 512,
      8 + random() * 122,
      random() * 1.8,
    );
  }
  for (let i = 0; i < 6; i++) {
    c.fillStyle = "#080808";
    c.fillRect(0, i * 87, 1024, 2);
  }
  const tabletop = mesh(
    scene,
    new T.PlaneGeometry(1.75, 1),
    new T.MeshStandardMaterial({ map: grain, roughness: 0.45 }),
  );
  tabletop.rotation.x = -PI / 2;
  const [shadow, ink] = canvasMap(128, 128);
  const grad = ink.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(0,0,0,.98)");
  grad.addColorStop(0.7, "rgba(0,0,0,.8)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ink.fillStyle = grad;
  ink.fillRect(0, 0, 128, 128);
  for (const [x, z, w, d] of [
    [-0.337, 0.03, 0.139, 0.151],
    [-0.09, 0.115, 0.558, 0.328],
    [0.317, -0.102, 0.21, 0.18],
  ]) {
    const sh = panel(scene, x, 0.00045, z, w, d, shadow);
    sh.rotation.x = -PI / 2;
    sh.material.transparent = true;
    sh.material.depthWrite = false;
  }
}

function notebook(rig) {
  const w = 0.354,
    h = w / 1.6;
  sculpt(rig, ({ box, ball, rod }) => {
    box([0, 0.138, -0.007], w + 0.017, h + 0.031, 0.011, 164, 0.004);
    box([0, 0.138, -0.002], w + 0.013, h + 0.026, 0.005, 19, 0.002);
    ball([0, 0.254, 0.001], 0.0024, 0.0024, 0.0009, 68);
    rod([-0.154, 0.015, 0], [0.154, 0.015, 0], 0.0072, 80);
    box([0, 0.006, 0.119], 0.373, 0.012, 0.236, 101, 0.005);
    box([0, 0.012, 0.081], 0.336, 0.002, 0.124, 12, 0.001);
    box([0, 0.012, 0.195], 0.137, 0.001, 0.07, 76);
    for (const x of [-0.175, 0.175])
      box([x, 0.012, 0.08], 0.009, 0.0009, 0.12, 23);
  });
  const keyboard = group(rig, 0, 0.014, 0.023);
  const [glyphs, ctx] = canvasMap(1536, 576);
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, 1536, 576);
  const rows = [
    "ESC 1 2 3 4 5 6 7 8 9 0 − = ⌫",
    "TAB Q W E R T Y U I O P [ ] ∖",
    "CAPS A S D F G H J K L : “ ENTER",
    "SHIFT Z X C V B N M , . / ↑ SHIFT",
    "FN CTRL ALT CMD _ CMD ALT ← ↓ →",
  ];
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.font = "bold 25px monospace";
  rows.forEach((row, j) => {
    const labels = row.split(" "),
      weights = labels.map((ch) =>
        ch === "_" ? 5.6 : ch.length > 1 ? 1.39 : 1,
      );
    const unit = 1528 / weights.reduce((a, b) => a + b, 0);
    let x = 4;
    labels.forEach((ch, i) => {
      const w = unit * weights[i];
      ctx.fillStyle = "#858585";
      ctx.fillRect(x + 4, j * 114 + 5, w - 9, 106);
      ctx.fillStyle = "#1a1a1a";
      ctx.fillRect(x + 5, j * 114 + 9, w - 11, 101);
      ctx.fillStyle = "#fff";
      ctx.fillText(ch === "_" ? "" : ch, x + w * 0.5, j * 114 + 57, w - 19);
      x += w;
    });
  });
  const keys = panel(keyboard, 0, 0.002, 0.057, 0.327, 0.113, glyphs);
  keys.rotation.x = -PI / 2;
  return panel(rig, 0, 0.139, 0.0014, w, h);
}

function handset(rig) {
  const w = 0.072,
    h = 0.148;
  sculpt(rig, ({ box, ball, rod, line, loft }) => {
    // Black enamel, brushed rail, volume controls.
    box([0, 0, -0.005], 0.081, 0.16, 0.011, 185, 0.005);
    box([0, 0, 0], 0.079, 0.158, 0.003, 16, 0.0015);
    for (const y of [0.014, 0.032])
      box([-0.041, y, -0.005], 0.002, 0.012, 0.004, 183, 0.0005);
    box([0.041, 0.031, -0.005], 0.002, 0.019, 0.004, 212, 0.0005);
    box([-0.002, 0.076, 0.0018], 0.014, 0.0012, 0.0008, 97);
    // Fingers wrap around the far rail. Knuckles are separate from fingertips.
    ball([0.018, -0.039, -0.028], 0.059, 0.063, 0.023, 116);
    for (let j = 0; j < 4; j++) {
      const y = 0.02 - j * 0.0205;
      const x = -0.0475 + 0.0002 * j;
      rod([-0.019, y - 0.009, -0.028], [x, y, -0.013], 0.0104, 121);
      ball([x, y, -0.011], 0.0105, 0.0108, 0.0123, 126);
      rod([x, y, -0.012], [x + 0.001, y, 0.002], 0.0106, 143, 0.009);
      ball([x + 0.0003, y, 0.002], 0.0091, 0.0094, 0.008, 132);
      ball([x - 0.001, y + 0.001, 0.007], 0.007, 0.0063, 0.0027, 191);
      line(
        [
          [x - 0.007, y - 0.004, 0.007],
          [x - 0.002, y - 0.006, 0.009],
          [x + 0.004, y - 0.005, 0.0085],
        ],
        0.00051,
        48,
      );
    }
    loft(
      [
        [0.094, -0.138, 0.024, 0.043, 0.036],
        [0.079, -0.112, 0.009, 0.035, 0.033],
        [0.066, -0.093, -0.004, 0.029, 0.029],
        [0.063, -0.077, -0.014, 0.026, 0.032],
        [0.06, -0.059, -0.015, 0.025, 0.034],
        [0.058, -0.042, -0.013, 0.022, 0.032],
        [0.054, -0.023, -0.013, 0.019, 0.026],
        [0.052, -0.013, -0.015, 0.015, 0.021],
        [0.045, -0.004, -0.011, 0.016, 0.014],
        [0.043, 0.007, -0.012, 0.004, 0.004],
      ],
      124,
    );
    loft(
      [
        [0.062, -0.063, 0.012, 0.014, 0.018],
        [0.059, -0.047, 0.019, 0.017, 0.017],
        [0.056, -0.032, 0.019, 0.015, 0.016],
        [0.055, -0.02, 0.019, 0.012, 0.012],
        [0.053, -0.011, 0.018, 0.0124, 0.012],
        [0.051, 0.002, 0.017, 0.011, 0.012],
        [0.05, 0.009, 0.016, 0.0101, 0.01],
        [0.05, 0.013, 0.016, 0.007, 0.007],
        [0.05, 0.015, 0.016, 0.001, 0.001],
      ],
      143,
    );
    ball([0.0508, 0.002, 0.028], 0.0074, 0.0098, 0.0018, 202);
    line(
      [
        [0.043, -0.014, 0.023],
        [0.052, -0.016, 0.0315],
        [0.062, -0.013, 0.025],
      ],
      0.00053,
      53,
    );
    line(
      [
        [0.046, -0.016, 0.028],
        [0.049, -0.018, 0.0305],
        [0.055, -0.018, 0.0307],
      ],
      0.00036,
      91,
    );
    line(
      [
        [0.05, -0.055, 0.021],
        [0.057, -0.075, 0.017],
        [0.069, -0.089, 0.023],
      ],
      0.00061,
      84,
    );
    rod([0.065, -0.107, 0.014], [0.167, -0.202, 0.105], 0.045, 28, 0.071);
    rod([0.065, -0.108, 0.014], [0.075, -0.117, 0.023], 0.0457, 55, 0.047);
    rod([0.074, -0.117, 0.023], [0.076, -0.119, 0.025], 0.0478, 94, 0.0478);
  });
  return panel(rig, 0, 0, 0.002, w, h);
}

function leftArm(g) {
  sculpt(g, ({ rod, ball, line }) => {
    rod([-0.127, -0.033, 0.14], [-0.033, -0.002, 0.038], 0.048, 25, 0.036);
    rod([-0.046, -0.006, 0.056], [-0.035, -0.002, 0.042], 0.039, 63, 0.04);
    ball([-0.035, -0.002, 0.042], 0.039, 0.028, 0.034, 85);
    ball([0, 0, 0], 0.043, 0.019, 0.05, 129);
    for (let i = 0; i < 4; i++) {
      const x = (i - 1.5) * 0.019,
        z = -0.073 + Math.abs(2 - i) * 0.008;
      rod(
        [x, 0.007, -0.017],
        [x + 0.006, 0.013, z + 0.022],
        0.0093,
        136,
        0.009,
      );
      ball([x + 0.006, 0.013, z + 0.022], 0.009, 0.009, 0.009, 127);
      rod(
        [x + 0.006, 0.013, z + 0.022],
        [x + 0.01, -0.015, z],
        0.009,
        132,
        0.0072,
      );
      ball([x + 0.01, -0.015, z], 0.0077, 0.0077, 0.008, 142);
      line(
        [
          [x + 0.003, 0.014, z + 0.013],
          [x + 0.006, 0.014, z + 0.017],
          [x + 0.01, 0.013, z + 0.016],
        ],
        0.00041,
        76,
      );
    }
    rod([0.024, -0.003, 0.018], [0.062, -0.012, -0.006], 0.0131, 129, 0.011);
    ball([0.062, -0.012, -0.006], 0.011, 0.011, 0.011, 145);
  });
}
export function buildDesk() {
  const scene = new T.Scene();
  scene.background = new T.Color(0x131313);
  const camera = new T.PerspectiveCamera(33, 16 / 9, 0.012, 4);
  const rain = windowView(scene, seed(411));
  furnishings(scene);
  const base = group(scene),
    grip = group(scene),
    wrist = group(scene);
  const laptop = notebook(base),
    phone = handset(grip);
  leftArm(wrist);
  const lamp = new T.PointLight(0xffffff, 0.24, 1, 1.6);
  lamp.position.set(-0.312, 0.263, -0.08);
  const moon = new T.DirectionalLight(0xffffff, 2.65);
  moon.position.set(-1, 2, -3);
  const screen = new T.PointLight(0xffffff, 0.079, 0.49, 1.65);
  screen.position.set(0.02, 0.118, 0.092);
  scene.add(
    lamp,
    moon,
    screen,
    new T.HemisphereLight(0xffffff, 0x303030, 0.67),
  );
  function update(t, aspect) {
    const ratio = Math.max(1, Math.min(1.25, (aspect * 9) / 16));
    const fit = Math.max(1, 1.735 / aspect);
    camera.aspect = aspect;
    camera.fov = (360 / PI) * Math.atan(Math.tan((33 * PI) / 360) * fit);
    camera.position.set(
      0.002 * sin(0.73 * t),
      0.236 + 0.0018 * cos(1.67 * t),
      0.61 + 0.002 * cos(t * 0.67),
    );
    camera.rotation.set(
      -0.184 + 0.0024 * sin(t * 1.27),
      0.003 * sin(0.61 * t),
      0,
      "YXZ",
    );
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    base.position.set(-0.09 * ratio, 0, 0);
    grip.position.set(
      0.119 * ratio + 0.0016 * cos(t * 2.4),
      0.159 + 0.001 * sin(t * 2.1),
      0.245 + 0.003 * sin(t * 1.7),
    );
    grip.rotation.set(
      -0.038 + 0.008 * sin(t * 2),
      -0.087 + 0.013 * cos(t * 1.9),
      -0.029 + 0.008 * sin(t * 1.37),
    );
    wrist.position.set(
      base.position.x - 0.084 + 0.003 * sin(t * 3),
      0.037 + 0.001 * cos(11 * t),
      0.163 + 0.003 * cos(2.6 * t),
    );
    wrist.rotation.set(-0.035 + 0.034 * sin(10 * t), -0.41, 0.046);
    scene.updateMatrixWorld(true);
  }
  update(0, 16 / 9);
  return { scene, camera, update, laptop, phone };
}
