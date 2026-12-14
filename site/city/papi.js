import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { canvasMap, seed } from "./world-art.js";

const V = (...a) => new T.Vector3(...a),
  { sin, cos, PI } = Math;
const milk = 248,
  edge = 147,
  ink = 9;
function node(parent, x = 0, y = 0, z = 0) {
  const g = new T.Group();
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
// Bake each independently posed piece into one mesh including its linework.
function piece(parent, make) {
  const parts = [];
  function add(geo, tone, xyz = [0, 0, 0], rot = null) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (rot) g.applyQuaternion(rot);
    g.translate(...xyz);
    const col = new T.Color(0x010101 * tone);
    const rgb = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < rgb.length; i += 3) col.toArray(rgb, i);
    g.setAttribute("color", new T.BufferAttribute(rgb, 3));
    parts.push(g);
  }
  function ball(at, x, y, z, c) {
    add(new T.SphereGeometry(1, 14, 9).scale(x, y, z), c, at);
  }
  function rod(a, b, r, c, to = r, segments = 9) {
    const dir = V(...b).sub(V(...a));
    const g = new T.CylinderGeometry(to, r, dir.length(), segments);
    add(
      g,
      c,
      V(...a)
        .lerp(V(...b), 0.5)
        .toArray(),
      new T.Quaternion().setFromUnitVectors(V(0, 1, 0), dir.normalize()),
    );
  }
  function line(points, r, c) {
    add(
      new T.TubeGeometry(
        new T.CatmullRomCurve3(points.map((p) => V(...p))),
        points.length * 2,
        r,
        5,
      ),
      c,
    );
  }
  function box(at, w, h, d, c) {
    add(new T.BoxGeometry(w, h, d), c, at);
  }
  make({ ball, rod, line, box, add });
  const mat = new T.MeshLambertMaterial({
    vertexColors: true,
    side: T.DoubleSide,
  });
  mat.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      "#include <opaque_fragment>",
      `
 float rim=1.-abs(dot(normal,normalize(vViewPosition)));
 outgoingLight=outgoingLight*.87+diffuseColor.rgb*.61+vec3(.6*smoothstep(.62,1.,rim));
 #include <opaque_fragment>`,
    );
  };
  parent.add(new T.Mesh(mergeGeometries(parts), mat));
}
function bottle(parent) {
  const spin = node(parent, 0.014, 0.015, 0.029);
  piece(spin, ({ rod, line }) => {
    for (const [lo, hi, r, R, c] of [
      [-0.14, 0.075, 0.083, 0.081, 25],
      [0.075, 0.118, 0.081, 0.031, 63],
      [0.118, 0.21, 0.031, 0.025, 19],
      [0.21, 0.232, 0.035, 0.035, 206],
      [0.232, 0.271, 0.031, 0.032, 111],
      [-0.14, -0.121, 0.084, 0.083, 189],
    ]) {
      rod([0, lo, 0], [0, hi, 0], r, c, R, 20);
    }
    for (const k of [-1, 1])
      line(
        [
          [k * 0.079, -0.112, 0.02],
          [k * 0.079, 0.057, 0.021],
          [k * 0.032, 0.12, 0.008],
        ],
        0.0028,
        217,
      );
  });
  const [map, c] = canvasMap(384, 384);
  c.fillStyle = "#111";
  c.fillRect(0, 0, 384, 384);
  c.strokeStyle = c.fillStyle = "white";
  c.lineWidth = 7;
  c.strokeRect(14, 14, 356, 356);
  c.textAlign = "center";
  c.font = "900 64px Impact, sans-serif";
  c.fillText("SUDOLOCO", 192, 201, 334);
  c.font = "bold 40px sans-serif";
  c.fillText("TEQUILA", 192, 248);
  c.stroke(
    new Path2D(
      "M99 92Q196 118 285 92C270 143 129 138 99 92M147 96L174 46H209L237 96",
    ),
  );
  for (let x = 61; x < 326; x += 7) c.fillRect(x, 276, 2 + ((x * 29) % 5), 54);
  const label = new T.Mesh(
    new T.CylinderGeometry(0.084, 0.085, 0.156, 32, 1, true, -1.08, 2.16),
    new T.MeshBasicMaterial({ map }),
  );
  label.position.y = -0.017;
  spin.add(label);
  return spin;
}
export function buildPapi(scene) {
  const root = node(scene),
    torso = node(root),
    head = node(torso, 0, 1.735, 0.008);
  piece(torso, ({ ball, rod, box, line }) => {
    rod([0, 0.47, 0], [0, 1.46, 0], 0.31, 21, 0.222, 14);
    ball([0, 1.434, 0], 0.325, 0.146, 0.181, 19);
    rod([0, 1.49, 0], [0, 1.692, 0], 0.09, 79);
    for (const s of [-1, 1]) {
      rod([s * 0.147, 0.07, 0], [s * 0.12, 0.99, 0], 0.087, 29, 0.105);
      ball([s * 0.15, 0.07, 0.056], 0.101, 0.069, 0.162, 23);
      line(
        [
          [s * 0.084, 1.56, 0.095],
          [s * 0.279, 1.406, 0.132],
          [s * 0.193, 1.365, 0.164],
          [s * 0.264, 1.305, 0.151],
          [s * 0.052, 1.01, 0.277],
          [s * 0.154, 0.5, 0.263],
        ],
        0.006,
        199,
      );
      line(
        [
          [s * 0.14, 1.54, 0.103],
          [s * 0.101, 1.458, 0.208],
          [0, 1.303, 0.275],
        ],
        0.009,
        232,
      );
      for (let i = 0; i < 9; i++)
        ball(
          [s * 0.102 * (1 - i / 9), 1.455 - i * 0.017, 0.211 + i * 0.008],
          0.012,
          0.013,
          0.012,
          157,
        );
      for (let i = 0; i < 4; i++)
        ball(
          [s * 0.105, 1.118 - i * 0.135, 0.243 + i * 0.011],
          0.013,
          0.013,
          0.012,
          156,
        );
    }
    box([0, 1.25, 0.27], 0.087, 0.074, 0.033, 208);
    line(
      [
        [-0.031, 1.284, 0.273],
        [-0.026, 1.316, 0.272],
        [0, 1.328, 0.272],
        [0.026, 1.316, 0.272],
        [0.031, 1.284, 0.273],
      ],
      0.006,
      milk,
    );
    ball([0, 1.25, 0.289], 0.008, 0.017, 0.006, ink);
    rod([0.236, 1.475, 0], [0.327, 1.14, 0.069], 0.105, 22, 0.076);
    rod([0.327, 1.14, 0.069], [0.179, 1.15, 0.235], 0.077, 25, 0.058);
    ball([0.16, 1.16, 0.231], 0.054, 0.061, 0.043, 73);
    for (let i = 0; i < 4; i++) {
      const y = 1.193 - i * 0.023;
      rod(
        [0.18, y, 0.26],
        [0.114 + i * 0.007, y + 0.008, 0.267],
        0.012,
        143,
        0.01,
      );
    }
    rod([0.18, 1.192, 0.267], [0.139, 1.21, 0.24], 0.016, 108, 0.014);
    line(
      [
        [-0.178, 1.461, 0.156],
        [0, 1.331, 0.221],
        [0.179, 1.46, 0.16],
      ],
      0.003,
      77,
    );
    for (const s of [-1, 1]) {
      line(
        [
          [s * 0.207, 1.08, 0.133],
          [s * 0.167, 0.891, 0.21],
          [s * 0.222, 0.616, 0.206],
        ],
        0.002,
        106,
      );
      line(
        [
          [s * 0.046, 0.987, 0.271],
          [s * 0.132, 0.924, 0.23],
          [s * 0.213, 0.919, 0.181],
        ],
        0.003,
        125,
      );
      line(
        [
          [s * 0.233, 1.51, 0.109],
          [s * 0.286, 1.51, 0.03],
          [s * 0.324, 1.422, 0.058],
        ],
        0.003,
        211,
      );
    }
    rod([-0.228, 1.426, 0], [-0.303, 1.165, 0.155], 0.114, 19, 0.081);
    ball([-0.303, 1.165, 0.155], 0.079, 0.081, 0.079, 20);
  });
  const elbow = node(torso, -0.303, 1.165, 0.155);
  piece(elbow, ({ rod, line }) => {
    rod([0, 0, 0], [0, 0, 0.316], 0.08, 20, 0.064);
    rod([0, 0, 0.294], [0, 0, 0.311], 0.069, 173);
    line(
      [
        [-0.073, 0, 0],
        [-0.071, 0.018, 0.15],
        [-0.063, 0.014, 0.293],
      ],
      0.003,
      202,
    );
  });
  const hand = node(elbow, 0, 0, 0.37);
  // Keep the finger pads just outside the glass and rotate the wrist and
  // bottle as one rigid grip. The thumb opposes the fingers on the far side.
  piece(hand, ({ ball, rod, line }) => {
    ball([-0.043, -0.003, -0.042], 0.055, 0.065, 0.031, 92);
    rod([-0.006, -0.016, -0.069], [-0.056, -0.012, -0.044], 0.044, 92, 0.049);
    rod([-0.04, 0.022, -0.047], [0.021, 0.046, -0.065], 0.024, 101, 0.018);
    rod([0.021, 0.046, -0.065], [0.064, 0.074, -0.046], 0.018, 120, 0.014);
    ball([0.064, 0.074, -0.046], 0.014, 0.014, 0.014, 120);
    for (let i = 0; i < 4; i++) {
      const y = 0.04 - i * 0.027,
        r = 0.014 - i * 0.00065;
      const path = [
        [-0.068, y, -0.029],
        [-0.085, y + 0.002, 0.019],
        [-0.074, y + 0.007, 0.071],
        [-0.047 - i * 0.003, y + 0.012, 0.104 - i * 0.002],
        [-0.027 - i * 0.006, y + 0.013, 0.116 - i * 0.003],
      ];
      for (let k = 0; k < path.length; k++) {
        const radius = r * (1.17 - k * 0.085);
        ball(path[k], radius, radius, radius, 126);
        if (k) rod(path[k - 1], path[k], radius + r * 0.085, 126, radius);
      }
      const [x, h, z] = path[4];
      ball([x - 0.004, h, z + 0.008], 0.009, 0.006, 0.003, 178);
      line(
        [
          [-0.077, y + 0.001, 0.081],
          [-0.08, y + 0.007, 0.082],
          [-0.077, y + 0.014, 0.081],
        ],
        0.0014,
        57,
      );
    }
  });
  bottle(hand);
  piece(head, ({ ball, rod, line, add }) => {
    ball([0, 0, 0], 0.135, 0.181, 0.136, 96);
    ball([0, -0.072, 0.026], 0.116, 0.113, 0.113, 80);
    ball([0, -0.143, 0.07], 0.073, 0.043, 0.063, 70);
    for (const s of [-1, 1]) {
      ball([s * 0.127, -0.015, 0.006], 0.026, 0.043, 0.029, 135);
      line(
        [
          [s * 0.147, -0.038, 0.009],
          [s * 0.147, -0.093, 0.01],
          [s * 0.162, -0.093, 0.01],
        ],
        0.005,
        245,
      );
      ball([s * 0.053, 0.004, 0.124], 0.054, 0.024, 0.019, ink);
      line(
        [
          [s * 0.022, 0.005, 0.142],
          [s * 0.057, 0.009, 0.146],
          [s * 0.088, 0.014, 0.13],
        ],
        0.005,
        milk,
      );
      ball([s * 0.053, 0.006, 0.148], 0.007, 0.008, 0.004, ink);
      line(
        [
          [s * 0.012, 0.023, 0.133],
          [s * 0.073, 0.044, 0.132],
          [s * 0.108, 0.032, 0.109],
        ],
        0.011,
        8,
      );
      line(
        [
          [s * 0.041, -0.009, 0.144],
          [s * 0.075, -0.022, 0.127],
          [s * 0.102, -0.014, 0.101],
        ],
        0.0025,
        209,
      );
      line(
        [
          [s * 0.009, -0.061, 0.144],
          [s * 0.046, -0.071, 0.143],
          [s * 0.077, -0.093, 0.122],
        ],
        0.009,
        13,
      );
      line(
        [
          [s * 0.115, -0.043, 0.088],
          [s * 0.085, -0.126, 0.104],
          [s * 0.051, -0.164, 0.114],
        ],
        0.003,
        191,
      );
    }
    rod([0, 0.036, 0.133], [0, -0.044, 0.161], 0.008, 145, 0.021);
    line(
      [
        [-0.034, -0.048, 0.146],
        [0, -0.057, 0.163],
        [0.031, -0.048, 0.146],
      ],
      0.004,
      33,
    );
    const rand = seed(98);
    for (let i = 0; i < 116; i++) {
      const x = rand() * 0.176 - 0.088,
        y = -0.082 - rand() * 0.085;
      if (Math.abs(x) < 0.067 && y > -0.114) continue;
      const z = Math.max(
        0.026 +
          0.114 *
            Math.sqrt(
              Math.max(0, 1 - (x / 0.116) ** 2 - ((y + 0.072) / 0.113) ** 2),
            ),
        0.07 +
          0.063 *
            Math.sqrt(
              Math.max(0, 1 - (x / 0.073) ** 2 - ((y + 0.143) / 0.043) ** 2),
            ),
      );
      rod(
        [x, y, z],
        [x * 0.98, y - 0.006, z + 0.003],
        0.0019,
        i % 2 ? 216 : 14,
        0.001,
        4,
      );
    }
    // Stiff felt brim with raised piping and a braided double border.
    const rows = [
      [0, 0.099],
      [0.158, 0.095],
      [0.282, 0.083],
      [0.372, 0.102],
      [0.425, 0.142],
      [0.438, 0.164],
      [0.432, 0.17],
      [0.37, 0.117],
      [0.159, 0.126],
      [0.124, 0.258],
      [0.092, 0.292],
      [0, 0.274],
    ];
    add(
      new T.LatheGeometry(
        rows.map((p) => new T.Vector2(...p)),
        64,
      ),
      13,
    );
    for (const [r, y, b] of [
      [0.436, 0.165, 0.006],
      [0.397, 0.12, 0.004],
      [0.155, 0.133, 0.007],
      [0.148, 0.168, 0.004],
    ]) {
      add(new T.TorusGeometry(r, b, 6, 72).rotateX(PI / 2), 223, [0, y, 0]);
    }
    const braid = Array.from({ length: 193 }, (_, i) => {
      const a = (i * PI) / 96,
        r = 0.417 + 0.016 * sin(a * 32);
      return [r * sin(a), 0.137 + 0.017 * sin(a * 32), r * cos(a)];
    });
    line(braid, 0.0034, 210);
  });
  const lips = node(head, 0, -0.089, 0.139);
  piece(lips, ({ line }) => {
    line(
      [
        [-0.047, -0.003, -0.006],
        [-0.016, -0.009, 0],
        [0.019, -0.008, 0],
        [0.063, 0.006, -0.011],
      ],
      0.006,
      14,
    );
    line(
      [
        [-0.042, -0.003, -0.002],
        [-0.011, -0.009, 0.005],
        [0.025, -0.006, 0.004],
        [0.057, 0.005, -0.007],
      ],
      0.0027,
      250,
    );
  });
  return (t, position, mode) => {
    const finale = mode === "film" && t >= 96.61;
    root.visible = finale || Math.abs(position.z + 72) < 19;
    if (!root.visible) return;
    root.position.set(6.36, 0, finale ? -100 : -71.99);
    root.rotation.y = Math.atan2(
      position.x - root.position.x,
      position.z - root.position.z,
    );
    const talk =
      mode === "film" &&
      ((t > 29.87 && t < 34.1) ||
        (t > 36 && t < 39.8) ||
        (t > 96.6 && t < 100.9));
    torso.position.y = 0.007 * sin(3 * t);
    head.rotation.set(
      0.046 * sin(t * 4),
      0.09 * cos(1.7 * t),
      0.036 * sin(t * 1.4),
    );
    lips.scale.y = talk ? 1 + 1.6 * Math.abs(sin(14 * t)) : 1;
    const offer =
      mode === "film"
        ? T.MathUtils.smoothstep(t, 34, 37)
        : 0.45 + 0.4 * sin(t * 2);
    elbow.rotation.x = -0.38 - offer * 0.32 + 0.062 * sin(t * 3);
    elbow.rotation.y = 0.15 + 0.17 * offer;
    hand.quaternion.copy(elbow.quaternion).invert();
    hand.rotateZ(0.075 * sin(t * 2));
  };
}
