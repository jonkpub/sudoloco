// Mateo. Joint coordinates are in metres in a Y-up frame looking down -Z.
// The skin is assembled once, baking thread, cuffs and ink into each moving
// part. A pose only changes the pivots and segment lengths.
import * as T from "three";

const { sin, cos, PI } = Math;
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const ink = 0x090909,
  denim = 0x212121,
  shell = 0x252525,
  fold = 0x121212,
  trim = 0x686868,
  paper = 0xeeeeee,
  skin = 0x7b7b7b;
function raincloth() {
  const m = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.64,
    metalness: 0.05,
  });
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `
    float dryBrush = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(.0671,.00584))));
    float edge = pow(1.-clamp(dot(normal, normalize(vViewPosition)),0.,1.), 3.7);
    float printValue = dot(outgoingLight,vec3(.299,.587,.114));
    printValue = printValue * 1.17 + diffuseColor.g*.18 + .001;
    float hatching = smoothstep(.69, .87, fract((gl_FragCoord.x*.4+gl_FragCoord.y)*.29 + dryBrush*.18));
    printValue *= 1.-.46*hatching*(1.-smoothstep(.1,.49,printValue));
    printValue += (.014 + .19 * edge) * (dryBrush-.5);
    printValue += smoothstep(.06, .92,edge)*.38 + step(.61,edge)*.48;
    outgoingLight = vec3(max(0.,printValue));
    #include <opaque_fragment>`,
    );
  };
  return m;
}

// Tapered oval cross sections, each [height, half width, depth, depth
// offset, lateral offset]. Skew fabric rings very slightly around the seams.
function cut(rows, wrinkles = 0, count = 20) {
  const p = [],
    idx = [];
  rows.forEach(([y, w, d = w, z = 0, x = 0], j) => {
    for (let i = 0; i < count; i++) {
      const a = (i * 2 * PI) / count,
        r = 1 + wrinkles * 0.024 * sin(5 * a + 0.7 * j);
      p.push(
        x + sin(a) * w * r,
        y + wrinkles * 0.004 * sin(2 * a + j * 0.4),
        z + cos(a) * d * r,
      );
      if (j) {
        const k = (j - 1) * count + i,
          l = (j - 1) * count + ((i + 1) % count);
        idx.push(k, l, l + count, k, l + count, k + count);
      }
    }
  });
  const last = (rows.length - 1) * count;
  for (let i = 1; i < count - 1; i++)
    idx.push(0, i + 1, i, last, last + i, last + i + 1);
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(p, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function sculpt(parent, name, material, build) {
  const verts = [],
    normals = [],
    colors = [],
    indices = [];
  function add(g, color, pos = [0, 0, 0], rot = [0, 0, 0]) {
    const base = verts.length / 3,
      c = new T.Color(color);
    g.rotateX(rot[0])
      .rotateY(rot[1])
      .rotateZ(rot[2])
      .translate(...pos);
    const { position, normal } = g.attributes;
    for (let i = 0; i < position.count; i++) {
      verts.push(position.getX(i), position.getY(i), position.getZ(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(c.r, c.g, c.b);
    }
    if (g.index) for (const i of g.index.array) indices.push(base + i);
    else for (let i = 0; i < position.count; i++) indices.push(base + i);
    g.dispose();
  }
  const oval = (color, p, size, rot) =>
    add(new T.SphereGeometry(1, 12, 8).scale(...size), color, p, rot);
  function thread(color, width, points) {
    const curve = new T.CatmullRomCurve3(points.map((p) => V(...p)));
    add(
      new T.TubeGeometry(
        curve,
        Math.max(4, points.length * 2),
        width,
        5,
        false,
      ),
      color,
    );
  }
  build(add, oval, thread);
  const geom = new T.BufferGeometry();
  for (const [key, data] of [
    ["position", verts],
    ["normal", normals],
    ["color", colors],
  ])
    geom.setAttribute(key, new T.Float32BufferAttribute(data, 3));
  geom.setIndex(indices);
  const model = new T.Mesh(geom, material);
  model.castShadow = model.receiveShadow = true;
  model.name = name;
  parent.add(model);
  return model;
}

function jacket(add, oval, line) {
  add(
    cut(
      [
        [-0.053, 0.164, 0.113],
        [0.013, 0.185, 0.136],
        [0.062, 0.205, 0.143],
        [0.096, 0.188, 0.136],
        [0.113, 0.198, 0.138],
        [0.17, 0.178, 0.125],
        [0.28, 0.18, 0.132],
        [0.374, 0.214, 0.148],
        [0.478, 0.246, 0.128],
        [0.526, 0.209, 0.114],
        [0.574, 0.09, 0.093],
      ],
      1,
    ),
    shell,
  );
  add(
    cut(
      [
        [-0.059, 0.167, 0.122],
        [-0.016, 0.182, 0.134],
        [-0.009, 0.182, 0.133],
      ],
      0.32,
    ),
    fold,
  );
  add(
    cut(
      [
        [-0.056, 0.171, 0.126],
        [-0.05, 0.173, 0.128],
      ],
      0.5,
    ),
    trim,
  );
  // Hood gathered at nape and cascading in deep folds over the shoulder blades.
  oval(fold, [0, 0.519, 0.067], [0.176, 0.084, 0.108]);
  add(
    cut(
      [
        [0.512, 0.145, 0.122],
        [0.565, 0.142, 0.107],
        [0.601, 0.129, 0.085],
        [0.61, 0.114, 0.079],
      ],
      1.6,
    ),
    fold,
  );
  for (let j = 0; j < 4; j++) {
    const p = [];
    for (let k = 0; k <= 16; k++) {
      const a = ((k - 8) * PI) / 12;
      p.push([
        0.158 * sin(a),
        0.488 +
          0.031 * j -
          0.059 * cos(a) +
          0.017 * sin(3 * a + 0.4 * j) -
          0.085 * Math.max(0, Math.abs(a) - 1.45),
        0.035 + 0.144 * cos(a),
      ]);
    }
    line([fold, 0x393939, 0x434343, denim][j], 0.029 - j * 0.002, p);
  }
  line(trim, 0.003, [
    [0.157, 0.566, 0.083],
    [0.099, 0.505, 0.174],
    [0.016, 0.487, 0.205],
    [-0.08, 0.49, 0.179],
    [-0.157, 0.543, 0.091],
  ]);
  for (const s of [-1, 1]) {
    line(fold, 0.005, [
      [s * 0.168, 0.069, 0.081],
      [s * 0.133, 0.074, 0.111],
      [s * 0.06, 0.129, 0.133],
    ]);
    line(0x484848, 0.003, [
      [s * 0.169, 0.081, 0.078],
      [s * 0.137, 0.089, 0.108],
      [s * 0.09, 0.122, 0.126],
    ]);
    line(fold, 0.004, [
      [s * 0.194, 0.343, 0.068],
      [s * 0.147, 0.399, 0.099],
      [s * 0.108, 0.434, 0.121],
    ]);
  }
  line(ink, 0.006, [
    [0, -0.03, -0.135],
    [0, 0.066, -0.149],
    [0, 0.178, -0.13],
    [0, 0.36, -0.151],
    [0, 0.53, -0.12],
  ]);
  for (const s of [-1, 1]) {
    line(trim, 0.002, [
      [0.19 * s, 0.06, 0.038],
      [0.163 * s, 0.22, 0.066],
      [0.193 * s, 0.41, 0.068],
      [0.192 * s, 0.517, 0.036],
    ]);
    line(trim, 0.003, [
      [0.143 * s, 0.073, -0.099],
      [0.12 * s, 0.136, -0.104],
      [0.074 * s, 0.202, -0.118],
    ]);
    line(0xb0b0b0, 0.0035, [
      [0.077 * s, 0.555, -0.095],
      [0.084 * s, 0.453, -0.137],
      [0.07 * s, 0.355, -0.151],
      [0.077 * s, 0.29, -0.145],
    ]);
    oval(paper, [0.077 * s, 0.289, -0.145], [0.004, 0.013, 0.005]);
  }
  // Screen-printed sombrero on the back, with a terminal prompt below.
  line(paper, 0.004, [
    [-0.108, 0.309, 0.121],
    [0, 0.285, 0.143],
    [0.108, 0.309, 0.121],
    [0.072, 0.267, 0.127],
    [0, 0.249, 0.138],
    [-0.072, 0.267, 0.127],
    [-0.108, 0.309, 0.121],
  ]);
  for (let i = -3; i < 4; i++) {
    const a = i * 0.021;
    line(0xc4c4c4, 0.002, [
      [a - 0.01, 0.29 + (0.04 * i * i) / 25, 0.147 - (0.015 * i * i) / 12],
      [a, 0.257 + (0.019 * i * i) / 9, 0.143 - (0.013 * i * i) / 10],
      [a + 0.01, 0.29 + (0.04 * i * i) / 25, 0.147 - (0.015 * i * i) / 12],
    ]);
  }
  line(0xcdcdcd, 0.005, [
    [-0.056, 0.296, 0.138],
    [-0.038, 0.365, 0.149],
    [0, 0.354, 0.158],
    [0.038, 0.365, 0.149],
    [0.056, 0.296, 0.138],
  ]);
  line(paper, 0.006, [
    [-0.045, 0.219, 0.132],
    [-0.017, 0.198, 0.137],
    [-0.045, 0.176, 0.13],
  ]);
  line(paper, 0.005, [
    [0.006, 0.176, 0.133],
    [0.042, 0.176, 0.132],
  ]);
}

function portrait(add, oval, line) {
  add(
    cut([
      [-0.119, 0.028, 0.047, -0.044],
      [-0.102, 0.056, 0.062, -0.032],
      [-0.071, 0.08, 0.078, -0.013],
      [-0.018, 0.093, 0.095, -0.004],
      [0.066, 0.093, 0.096],
      [0.104, 0.072, 0.077],
    ]),
    skin,
  );
  oval(ink, [0, 0.064, 0.023], [0.111, 0.1, 0.109]);
  oval(ink, [0, 0.017, 0.068], [0.093, 0.092, 0.054]);
  // Overlapping locks sweep from a side part, then break into wet tips.
  for (let i = 0; i < 29; i++) {
    const a = (i * 2 * PI) / 29,
      h = 0.053 + 0.018 * sin(7 * a);
    add(
      cut(
        [
          [-h, 0.001, 0.001, 0.047, 0.014],
          [-0.022, 0.021, 0.013, 0.027, 0.009],
          [0.016, 0.028, 0.023, 0.016],
          [0.049, 0.017, 0.015],
        ],
        0,
        8,
      ),
      i % 4 === 1 ? 0x232323 : 0x151515,
      [
        0.084 * sin(a),
        0.046 - 0.061 * cos(a) + 0.017 * sin(a * 4),
        0.089 * cos(a),
      ],
      [0.06, a, 0.24 * sin(3 * a)],
    );
    if (cos(a) > 0) {
      const x = 0.09 * sin(a),
        z = 0.119 * cos(a);
      line(i % 4 === 1 ? trim : ink, 0.0019, [
        [0.56 * x, 0.13, 0.58 * z],
        [x, 0.082, z],
        [x + 0.009, 0.025, z + 0.012],
        [x + 0.023, -0.028, z + 0.004],
      ]);
    }
  }
  for (let i = -4; i <= 4; i++) {
    const z = 0.021 * i;
    const h = 0.151 - 0.005 * Math.abs(i) + 0.021 * sin(i * 4);
    add(
      cut(
        [
          [-0.071, 0.019, 0.02],
          [-0.046, 0.057, 0.023, 0, -0.007],
          [0, 0.05, 0.019, 0, -0.026],
          [0.017, 0.024, 0.013, 0.006, -0.073],
          [0.025, 0.002, 0.002, 0.01, -0.114],
        ],
        0,
        8,
      ),
      i % 2 ? denim : fold,
      [0.015, h, z],
      [0.15, 0.22 + 0.11 * i, 0.18 * sin(i)],
    );
  }
  for (const s of [-1, 1]) {
    oval(skin, [0.092 * s, -0.015, 0.004], [0.016, 0.029, 0.019]);
    oval(ink, [0.042 * s, -0.008, -0.093], [0.034, 0.018, 0.012]);
    oval(paper, [0.042 * s, -0.005, -0.104], [0.016, 0.004, 0.003]);
    oval(ink, [0.042 * s, -0.004, -0.108], [0.003, 0.005, 0.002]);
    const rim = [
      [0.006, 0.014],
      [0.059, 0.02],
      [0.083, 0.015],
      [0.074, -0.032],
      [0.024, -0.037],
      [0.006, 0.014],
    ].map(([x, y]) => [x * s, y, -0.112 + 0.075 * x]);
    line(ink, 0.006, rim);
    line(
      paper,
      0.0025,
      rim.map(([x, y, z]) => [x, y, z - 0.005]),
    );
    line(trim, 0.004, [
      [0.082 * s, 0.014, -0.102],
      [0.095 * s, 0.008, -0.056],
      [0.094 * s, 0, 0.018],
    ]);
    line(ink, 0.005, [
      [0.019 * s, 0.031, -0.096],
      [0.038 * s, 0.022, -0.092],
      [0.063 * s, 0.024, -0.078],
    ]);
  }
  line(trim, 0.004, [
    [-0.01, 0.005, -0.111],
    [0.01, 0.005, -0.111],
  ]);
  line(fold, 0.003, [
    [-0.024, -0.085, -0.092],
    [0, -0.079, -0.097],
    [0.024, -0.085, -0.092],
  ]);
  add(
    cut([
      [-0.055, 0.011, 0.01, -0.099],
      [-0.044, 0.014, 0.015, -0.102],
      [0.004, 0.005, 0.006, -0.093],
    ]),
    skin,
  );
}

function sleeve(lower, side) {
  return (add, oval, line) => {
    const radius = lower ? 0.069 : 0.082;
    const rings = lower
      ? [
          [-0.045, 0.035],
          [0.007, 0.073],
          [0.062, 0.077],
          [0.108, 0.069],
          [0.145, 0.06],
          [0.19, 0.056],
          [0.212, 0.065],
          [0.225, 0.056],
          [0.236, 0.057],
          [0.25, 0.046],
        ]
      : [
          [-0.081, 0.006],
          [-0.071, 0.049],
          [-0.046, 0.074],
          [0, 0.087],
          [0.073, 0.084],
          [0.171, 0.069],
          [0.214, 0.074],
          [0.232, 0.061],
          [0.249, 0.072],
          [0.274, 0.068],
          [0.31, 0.073],
          [0.345, 0.022],
        ];
    add(cut(rings, 1), shell);
    line(
      trim,
      0.002,
      rings.slice(1, -1).map(([y, r]) => [side * r * 0.94, y, r * 0.35]),
    );
    const bend = lower ? 0.194 : 0.215;
    line(fold, 0.003, [
      [side * radius * 0.8, bend, -0.028],
      [side * 0.021, bend + 0.019, -radius * 0.88],
      [-side * 0.023, bend + 0.035, -radius * 0.77],
    ]);
    if (lower) {
      add(
        cut(
          [
            [0.221, 0.056],
            [0.232, 0.058],
            [0.238, 0.048],
            [0.274, 0.046],
          ],
          0.18,
        ),
        fold,
      );
      add(
        cut([
          [0.259, 0.047],
          [0.264, 0.047],
        ]),
        trim,
      );
      if (side === -1) {
        add(
          cut([
            [0.226, 0.059],
            [0.255, 0.059],
          ]),
          ink,
        );
        oval(trim, [-0.058, 0.241, 0.002], [0.01, 0.025, 0.025]);
        oval(ink, [-0.063, 0.241, 0.002], [0.007, 0.022, 0.022]);
        line(paper, 0.0018, [
          [-0.07, 0.23, -0.008],
          [-0.071, 0.241, 0.002],
          [-0.071, 0.247, -0.003],
        ]);
      }
      // Worn elbow patch and contrast hand stitching.
      oval(fold, [0, 0.04, 0.059], [0.046, 0.067, 0.017]);
      for (let i = -4; i <= 4; i++) {
        const a = i * 0.31;
        line(0x969696, 0.0018, [
          [0.045 * sin(a), 0.04 + 0.065 * cos(a), 0.066],
          [0.04 * sin(a), 0.04 + 0.056 * cos(a), 0.071],
        ]);
      }
    }
  };
}

// Wrist is the origin. +Y follows the forearm, +Z is the thumb edge.
// Sweep individual digits along flexed joints with narrowing fingertips.
function fist(side) {
  return (add, oval, line) => {
    const m = (x, y, z) => [x * side, y, z];
    const digit = (points, radii, color) => {
      const path = new T.CatmullRomCurve3(points.map((p) => V(...p)));
      const segments = (points.length - 1) * 4;
      const g = new T.TubeGeometry(path, segments, 1, 10);
      const pos = g.attributes.position;
      for (let i = 0; i <= segments; i++) {
        const t = i / segments,
          center = path.getPointAt(t);
        const k = path.getUtoTmapping(t) * (points.length - 1);
        const j = Math.min(radii.length - 2, Math.floor(k));
        const r = T.MathUtils.lerp(radii[j], radii[j + 1], k - j);
        for (let u = 0; u <= 10; u++) {
          const n = i * 11 + u;
          const point = V()
            .fromBufferAttribute(pos, n)
            .sub(center)
            .multiplyScalar(r)
            .add(center);
          pos.setXYZ(n, point.x, point.y, point.z);
        }
      }
      g.computeVertexNormals();
      add(g, color);
    };
    add(
      cut([
        [-0.029, 0.023, 0.032],
        [0.006, 0.024, 0.034],
        [0.032, 0.026, 0.04],
        [0.056, 0.023, 0.043],
        [0.073, 0.02, 0.041, 0.004],
        [0.083, 0.014, 0.03, 0.009],
      ]),
      skin,
    );
    for (let i = 0; i < 4; i++) {
      const z = [0.031, 0.01, -0.011, -0.03][i];
      const y = [0.075, 0.08, 0.074, 0.064][i];
      const r = [0.0115, 0.0116, 0.011, 0.0097][i];
      const length = [0.034, 0.037, 0.034, 0.028][i];
      digit(
        [
          m(0.009, y - 0.021, z),
          m(0.011, y, z),
          m(-0.003, y + length, z),
          m(-0.026, y + length - 0.003, z),
          m(-0.034, y + 0.009, z),
          m(-0.031, y + 0.002, z),
        ],
        [r * 1.12, r * 1.08, r, r * 0.92, r * 0.78, 0.0001],
        0x929292,
      );
      // Extensor tendons converge toward the sleeve.
      line(0x575757, 0.00085, [
        m(0.017, y, z),
        m(0.024 - 0.006 * Math.abs(z / 0.03), 0.052, z * 0.89),
        m(0.023, 0.019, z * 0.43),
      ]);
      line(0x4d4d4d, 0.001, [
        m(-0.006, y + length + r * 0.87, z - 0.005),
        m(-0.004, y + length + r, z),
        m(-0.005, y + length + r * 0.9, z + 0.005),
      ]);
    }
    oval(
      skin,
      m(-0.016, 0.035, 0.022),
      [0.019, 0.034, 0.022],
      [0.2, 0, 0.29 * side],
    );
    digit(
      [
        m(-0.008, 0.017, 0.019),
        m(-0.021, 0.038, 0.036),
        m(-0.033, 0.068, 0.036),
        m(-0.043, 0.083, 0.015),
        m(-0.044, 0.083, 0.007),
      ],
      [0.019, 0.017, 0.014, 0.011, 0.0001],
      0x989898,
    );
    oval(0xc6c6c6, m(-0.053, 0.08, 0.019), [0.0018, 0.006, 0.008], [0.6, 0, 0]);
  };
}

function leg(lower, side) {
  return (add, oval, line) => {
    const rings = lower
      ? [
          [-0.047, 0.024],
          [0, 0.067],
          [0.032, 0.074],
          [0.062, 0.06],
          [0.102, 0.073],
          [0.179, 0.07, 0.077, 0.011],
          [0.259, 0.062],
          [0.34, 0.049],
          [0.36, 0.059],
          [0.388, 0.051],
          [0.406, 0.057],
          [0.43, 0.044],
        ]
      : [
          [-0.054, 0.066],
          [0, 0.095, 0.114],
          [0.089, 0.096, 0.106],
          [0.21, 0.084, 0.09],
          [0.313, 0.074],
          [0.36, 0.08],
          [0.38, 0.07],
          [0.415, 0.07],
          [0.449, 0.048],
        ];
    add(cut(rings, 1.1), denim);
    line(
      trim,
      0.002,
      rings.slice(1, -1).map(([y, r]) => [side * r, y, 0]),
    );
    if (!lower)
      line(ink, 0.004, [
        [side * 0.066, 0.045, 0.079],
        [side * 0.039, 0.138, 0.098],
        [-side * 0.032, 0.126, 0.095],
      ]);
  };
}

function shoe(add, oval, line) {
  const sole = [
    [-0.077, 0.063, 0.133, -0.058],
    [-0.071, 0.068, 0.138, -0.058],
    [-0.05, 0.069, 0.139, -0.058],
  ];
  add(cut(sole), 0xc6c6c6);
  add(
    cut([
      [-0.05, 0.068, 0.136, -0.058],
      [-0.025, 0.068, 0.132, -0.058],
      [-0.009, 0.063, 0.124, -0.053],
      [0.023, 0.056, 0.069, -0.008],
      [0.073, 0.059, 0.062, 0],
    ]),
    fold,
  );
  for (const s of [-1, 1]) {
    line(paper, 0.004, [
      [s * 0.057, 0.026, 0],
      [s * 0.065, -0.022, -0.056],
      [s * 0.058, -0.017, -0.11],
    ]);
    line(ink, 0.0025, [
      [s * 0.059, -0.067, 0.01],
      [s * 0.069, -0.067, -0.055],
      [s * 0.06, -0.067, -0.12],
    ]);
  }
  for (let i = 0; i < 4; i++)
    line(0xc7c7c7, 0.003, [
      [-0.032, 0.016 - 0.006 * i, -0.065 - 0.013 * i],
      [0, 0.024 - 0.006 * i, -0.079 - 0.013 * i],
      [0.032, 0.016 - 0.006 * i, -0.065 - 0.013 * i],
    ]);
}

// Frame a bone with its local Y pointing down the segment and a stable
// lateral axis. Constrains forearm twist when the stride reverses.
const xAxis = V(),
  yAxis = V(),
  zAxis = V(),
  basis = new T.Matrix4();
function span(mesh, a, b, rest, tangent) {
  yAxis.subVectors(b, a);
  const length = yAxis.length();
  if (length < 0.00001) return;
  yAxis.multiplyScalar(1 / length);
  zAxis.crossVectors(tangent, yAxis);
  if (zAxis.lengthSq() < 0.001) zAxis.set(0, 0, 1);
  zAxis.normalize();
  xAxis.crossVectors(yAxis, zAxis).normalize();
  mesh.position.copy(a);
  mesh.quaternion.setFromRotationMatrix(basis.makeBasis(xAxis, yAxis, zAxis));
  mesh.scale.y = length / rest;
}

function stride(t, action) {
  const run = action === "run",
    leap = action === "jump";
  const speed = run ? 1 : action === "walk" ? 0.55 : 0;
  const theta = t * (run ? 10.6 : 6.7);
  const pulse = 0.005 * sin(2.6 * t);
  const h = leap ? 1.01 : 0.919 + pulse + 0.031 * speed * cos(2 * theta);
  const lean = leap ? 0.136 : speed * 0.118;
  const pose = {
    hips: V(0, h, 0),
    neck: V(0, h + 0.572, -lean),
    head: V(0, h + 0.716, -lean - 0.055),
  };
  for (const s of [-1, 1]) {
    const n = s < 0 ? "left" : "right",
      swing = sin(theta) * s;
    const travel = speed * swing;
    const hi = (pose[n + "Hip"] = V(0.094 * s, h, -0.033 * travel));
    const lift = Math.max(0, -s * cos(theta));
    const ankle = (pose[n + "Ankle"] = V(
      0.107 * s,
      leap ? 0.36 - s * 0.115 : 0.078 + speed * 0.225 * lift * lift,
      leap ? 0.132 + s * 0.205 : -0.39 * travel + 0.12 * speed * lift,
    ));
    const delta = ankle.clone().sub(hi);
    // Equal-length two-link IK. The forward perpendicular keeps the knee
    // pointing down the street when the trailing foot rises.
    const depth = Math.sqrt(Math.max(0.001, 0.423 ** 2 - delta.lengthSq() / 4));
    pose[n + "Knee"] = hi
      .clone()
      .lerp(ankle, 0.5)
      .addScaledVector(V(0, -delta.z, delta.y).normalize(), depth);
    const shoulder = (pose[n + "Shoulder"] = V(
      s * 0.217,
      h + 0.49 + pulse,
      -lean + 0.048 * travel,
    ));
    const elbow = (pose[n + "Elbow"] = shoulder
      .clone()
      .add(V(s * 0.056, -0.283 + 0.075 * speed, 0.06 + 0.191 * travel)));
    pose[n + "Wrist"] = elbow
      .clone()
      .add(
        V(
          -s * 0.01,
          -0.245 + 0.193 * speed + 0.12 * travel,
          -0.11 - 0.113 * speed + 0.05 * travel,
        ),
      );
    if (leap) {
      elbow.y += 0.167;
      elbow.z += 0.185 * s;
      pose[n + "Wrist"] = elbow.clone().add(V(0.08 * s, 0.043, -0.236));
    }
    pose[n + "Toe"] = ankle
      .clone()
      .add(V(0.012 * s, -0.056 - 0.069 * speed * lift, -0.172));
  }
  return pose;
}

export function buildActor(scene) {
  const root = new T.Group(),
    arms = new T.Group(),
    cloth = raincloth();
  scene.add(root);
  root.name = "Mateo";
  arms.name = "Mateo POV";
  arms.visible = false;
  const part = (name, build) => sculpt(root, name, cloth, build);
  const body = part("Zip hoodie", jacket);
  const pelvis = part("Belt", (add) =>
    add(
      cut([
        [-0.117, 0.125, 0.096],
        [-0.077, 0.17, 0.122],
        [0.06, 0.177, 0.117],
      ]),
      denim,
    ),
  );
  const neck = part("Neck", (add) =>
    add(
      cut([
        [-0.018, 0.073],
        [0.21, 0.063],
      ]),
      skin,
    ),
  );
  const head = part("Mateo • portrait", portrait);
  const pair = [-1, 1].map((s) => {
    const key = s < 0 ? "left" : "right";
    const fore = part(key + " forearm", sleeve(true, s));
    const hand = part(key + " knuckles", fist(s));
    const povArm = fore.clone(),
      povHand = hand.clone();
    arms.add(povArm, povHand);
    return {
      s,
      key,
      fore,
      hand,
      povArm,
      povHand,
      upper: part(key + " upper sleeve", sleeve(false, s)),
      thigh: part(key + " thigh", leg(false, s)),
      shin: part(key + " shin", leg(true, s)),
      shoe: part(key + " sneaker", shoe),
    };
  });
  const side = V(1, 0, 0),
    hipAxis = V(1, 0, 0),
    up = V(0, 1, 0);
  const poseCache = new Map();
  let lastTime = -1,
    lastAction = null,
    changedAt = -1;
  function update(position, yaw, t, joints, firstPerson, action = "idle") {
    root.position.copy(position);
    root.rotation.y = yaw;
    root.visible = !firstPerson;
    arms.visible = !!firstPerson;
    const compact = T.MathUtils.clamp(
      (1 - (arms.parent?.aspect ?? 1)) / 0.54,
      0,
      1,
    );
    if (firstPerson) arms.position.z = -0.1 * compact;
    const dt = t - lastTime;
    if (lastAction !== action) changedAt = t;
    lastTime = t;
    lastAction = action;
    const blend =
      dt > 0 && dt < 0.16 && t - changedAt < 0.19 ? 1 - Math.exp(-dt * 26) : 1;
    let fallback;
    const joint = (key) => {
      const p = joints?.[key];
      if (p && Number.isFinite(p[0] + p[1] + p[2])) return V(...p);
      fallback ??= stride(t, action);
      return fallback[key].clone();
    };
    // Blend joint centres at action boundaries, after retargeting to Mateo's
    // jacket. The motion controller handles interpolation between clip frames.
    function ease(name, v) {
      const previous = poseCache.get(name);
      if (!previous) poseCache.set(name, v.clone());
      else {
        v.lerp(previous, 1 - blend);
        previous.copy(v);
      }
      return v;
    }
    const hips = joint("hips"),
      collar = joint("neck"),
      face = joint("head");
    if (joints?.leftEye && joints?.rightEye) {
      const eyes = joint("leftEye").lerp(joint("rightEye"), 0.5);
      face.y = eyes.y;
      face.z = eyes.z + 0.078;
    }
    // SOMA Shoulder is the clavicle. Arm is the shoulder socket.
    const attachment = joints?.rightArm && joints?.leftArm ? "Arm" : "Shoulder";
    if (attachment === "Arm") {
      hips.y -= 0.054;
      collar.y += 0.041;
    }
    ease("hem", hips);
    ease("collar", collar);
    ease("head", face);
    side
      .subVectors(joint("right" + attachment), joint("left" + attachment))
      .normalize();
    if (side.x < 0) side.negate();
    hipAxis.subVectors(joint("rightHip"), joint("leftHip")).normalize();
    if (hipAxis.x < 0) hipAxis.negate();
    span(body, hips, collar, 0.572, side);
    pelvis.position.copy(hips);
    pelvis.rotation.y = -Math.atan2(hipAxis.z, hipAxis.x);
    span(neck, collar.clone().addScaledVector(up, -0.05), face, 0.21, side);
    head.position.copy(face);
    head.rotation.set(
      -0.09 + 0.026 * sin(t * 3),
      body.rotation.y * 0.28 + 0.045 * sin(t * 1.65),
      0.012 * sin(t * 3),
    );
    for (const limb of pair) {
      const { s, key, upper, fore, hand, thigh, shin, shoe, povArm, povHand } =
        limb;
      const shoulder = joint(key + attachment),
        elbow = joint(key + "Elbow"),
        wrist = joint(key + "Wrist");
      if (attachment === "Arm") shoulder.addScaledVector(side, 0.033 * s);
      ease(key + "Shoulder", shoulder);
      ease(key + "Elbow", elbow);
      ease(key + "Wrist", wrist);
      const legJoint = (name) => ease(key + name, joint(key + name));
      const hip = legJoint("Hip"),
        knee = legJoint("Knee"),
        ankle = legJoint("Ankle"),
        toe = legJoint("Toe");
      span(upper, shoulder, elbow, 0.309, side);
      span(fore, elbow, wrist, 0.267, side);
      hand.position.copy(wrist);
      hand.quaternion.copy(fore.quaternion);
      hand.rotateY(0.25 * s);
      span(thigh, hip, knee, 0.419, hipAxis);
      span(shin, knee, ankle, 0.429, hipAxis);
      shoe.position.copy(ankle);
      shoe.position.y = Math.max(0.078, ankle.y);
      shoe.rotation.order = "YXZ";
      shoe.rotation.y = -Math.atan2(
        toe.x - ankle.x,
        Math.max(0.03, ankle.z - toe.z),
      );
      shoe.rotation.x = T.MathUtils.clamp(
        Math.atan2(toe.y - ankle.y + 0.057, 0.17),
        -Math.min(1.1, (shoe.position.y - 0.078) * 6),
        0.51,
      );
      // Pivot about the lowest corner of the sole as the heel lifts.
      const angle = shoe.rotation.x;
      shoe.position.y = Math.max(
        shoe.position.y,
        0.077 * cos(angle) + (angle > 0 ? 0.08 : -0.196) * sin(angle),
      );
      if (firstPerson) {
        const amount =
          action === "run"
            ? 1
            : action === "walk"
              ? 0.55
              : action === "jump"
                ? 0.89
                : 0;
        const swing = T.MathUtils.clamp(
          (joint(s === 1 ? "leftWrist" : "rightWrist").z - wrist.z) * 2.9,
          -1,
          1,
        );
        const lift =
          action === "jump" ? 0.108 : amount * (0.04 + 0.088 * swing);
        const reach = 0.37 + 0.107 * amount * swing;
        const from = V(
          (0.297 - compact * 0.142) * s,
          -0.377 + 0.047 * amount,
          -0.095,
        );
        const to = V(
          (0.217 - compact * 0.104 - 0.057 * amount * swing) * s,
          -0.27 -
            0.029 * compact -
            0.15 * (1 - amount) +
            lift +
            0.008 * sin(2.5 * t + s),
          -reach,
        );
        span(povArm, from, to, 0.266, V(1, 0, 0));
        povHand.position.copy(to);
        povHand.quaternion.copy(povArm.quaternion);
        povHand.rotateX(0.09 + swing * amount * 0.08);
        povHand.rotateY(s * (0.34 + 0.14 * amount * swing));
      }
    }
  }
  update(V(), 0, 0, null, false);
  return { root, arms, update };
}
