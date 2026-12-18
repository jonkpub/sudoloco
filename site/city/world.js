import * as T from "three";
import { paintAtlas, seed, canvasMap } from "./world-art.js";
import { pavement } from "./world-road.js";

const grey = (v) => new T.Color(v * 0x010101);
const box = new T.BoxGeometry(),
  pole = new T.CylinderGeometry(0.5, 0.5, 1, 10),
  globe = new T.SphereGeometry(0.5, 10, 6);
const down = new T.Vector3(0, 1, 0);
function kit(root) {
  const categories = new Map();
  function part(geo, x, y, z, w, h, d, v, rot, emissive) {
    let list = categories.get(geo);
    if (!list) categories.set(geo, (list = [[], []]));
    list[+!!emissive].push([
      new T.Matrix4().compose(
        new T.Vector3(x, y, z),
        rot || new T.Quaternion(),
        new T.Vector3(w, h, d),
      ),
      grey(v),
    ]);
  }
  const add = (x, y, z, w, h, d, v, r = 0, em = false) =>
    part(
      box,
      x,
      y,
      z,
      w,
      h,
      d,
      v,
      r ? new T.Quaternion().setFromAxisAngle(down, r) : null,
      em,
    );
  const pipe = (x, y, z, X, Y, Z, r, v, em = false) => {
    const dir = new T.Vector3(X - x, Y - y, Z - z);
    part(
      pole,
      (x + X) / 2,
      (y + Y) / 2,
      (z + Z) / 2,
      2 * r,
      dir.length(),
      2 * r,
      v,
      new T.Quaternion().setFromUnitVectors(down, dir.normalize()),
      em,
    );
  };
  const ball = (x, y, z, w, h, d, v, em) =>
    part(globe, x, y, z, w, h, d, v, null, em);
  function finish() {
    categories.forEach((list, geo) =>
      list.forEach((parts, i) => {
        if (!parts.length) return;
        const mesh = new T.InstancedMesh(
          geo,
          i ? new T.MeshBasicMaterial() : new T.MeshLambertMaterial(),
          parts.length,
        );
        parts.forEach(([matrix, color], j) => {
          mesh.setMatrixAt(j, matrix);
          mesh.setColorAt(j, color);
        });
        root.add(mesh);
      }),
    );
  }
  return { add, pipe, ball, finish };
}
function graphics(root) {
  const { map, frames } = paintAtlas(),
    pos = [],
    uv = [],
    idx = [];
  function face(key, x, y, z, w, h, angle) {
    const [left, bottom, right, top] = frames.get(key),
      dx = Math.cos(angle) * w * 0.5,
      dz = -Math.sin(angle) * w * 0.5;
    const k = pos.length / 3;
    pos.push(
      x - dx,
      y - h / 2,
      z - dz,
      x + dx,
      y - h / 2,
      z + dz,
      x + dx,
      y + h / 2,
      z + dz,
      x - dx,
      y + h / 2,
      z - dz,
    );
    uv.push(left, bottom, right, bottom, right, top, left, top);
    idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  function finish() {
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    root.add(new T.Mesh(g, new T.MeshBasicMaterial({ map })));
  }
  return { face, finish };
}

function lighting(root) {
  const [map, c] = canvasMap(128, 128),
    grad = c.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [d, a] of [
    [0, 1],
    [0.09, 0.6],
    [0.25, 0.21],
    [0.6, 0.04],
    [1, 0],
  ])
    grad.addColorStop(d, "rgba(255,255,255," + a + ")");
  c.fillStyle = grad;
  c.fillRect(0, 0, 128, 128);
  const sources = [],
    beams = [];
  function glow(x, y, z, w, h, a = 1) {
    sources.push([x, y, z, w, h, a]);
  }
  function cone(x, y, z) {
    beams.push([x, y, z]);
  }
  function finish() {
    for (const [i, items] of [sources, beams].entries()) {
      const geom = i
        ? new T.ConeGeometry(1.8, 5.5, 13, 1, true)
        : new T.PlaneGeometry();
      const material = new T.ShaderMaterial({
        uniforms: { aura: { value: map } },
        transparent: true,
        depthWrite: false,
        blending: T.AdditiveBlending,
        vertexShader: `varying vec2 v; varying float strength;
     void main(){v=uv; strength=instanceMatrix[2][2]; vec4 pt=modelViewMatrix*instanceMatrix[3];
     ${i ? "pt=modelViewMatrix*instanceMatrix*vec4(position,1.0);" : "pt.xy+=position.xy*vec2(instanceMatrix[0][0],instanceMatrix[1][1]);"}
     gl_Position=projectionMatrix*pt;}`,
        fragmentShader: `uniform sampler2D aura;varying vec2 v;varying float strength;
     void main(){gl_FragColor=vec4(1.,1.,1.,${i ? "pow(v.y,2.)*.125" : "strength*texture2D(aura,v).a"});}`,
      });
      const mesh = new T.InstancedMesh(geom, material, items.length);
      items.forEach(([x, y, z, w = 1, h = 1, a = 1], j) =>
        mesh.setMatrixAt(
          j,
          new T.Matrix4().makeScale(w, h, a).setPosition(x, y, z),
        ),
      );
      mesh.frustumCulled = false;
      root.add(mesh);
    }
  }
  return { glow, cone, finish };
}

function auto() {
  const car = new T.Group();
  const { add, ball, pipe, finish } = kit(car);
  // A '40s fastback with split windshield, fender skirts and whitewalls.
  add(0, 0.51, 0, 1.75, 0.56, 4.32, 19);
  add(0, 0.89, 0.23, 1.55, 0.34, 3.69, 37);
  add(0, 1.18, -0.39, 1.48, 0.51, 2.17, 9);
  ball(0, 1.435, -0.4, 1.68, 0.34, 2.56, 45);
  for (const s of [-1, 1]) {
    add(0.88 * s, 0.57, 0, 0.06, 0.056, 4.25, 160);
    add(0.76 * s, 1.015, -0.4, 0.044, 0.04, 2.27, 144);
    for (const d of [-1, 1]) {
      const z = d * 1.4;
      ball(0.736 * s, 0.784, z, 0.51, 0.6, 1.71, 26);
      pipe(0.76 * s, 0.392, z, 0.962 * s, 0.392, z, 0.388, 8);
      pipe(0.962 * s, 0.392, z, 0.976 * s, 0.392, z, 0.308, 175);
      pipe(0.978 * s, 0.392, z, 0.986 * s, 0.392, z, 0.251, 20);
      ball(0.99 * s, 0.392, z, 0.053, 0.4, 0.4, 148);
      pipe(
        0.739 * s,
        1.03,
        d * 1.1 - 0.39,
        0.688 * s,
        1.44,
        d * 0.82 - 0.39,
        0.034,
        143,
      );
      add(0.751 * s, 1.23, d * 0.019 - 0.34, 0.026, 0.41, 0.036, 83);
      add(0.757 * s, 0.935, d * 0.32 - 0.4, 0.032, 0.037, 0.15, 189);
      pipe(
        0.716 * s,
        1.41,
        d * 0.826 - 0.39,
        -0.716 * s,
        1.41,
        d * 0.826 - 0.39,
        0.026,
        157,
      );
      add(0, 0.377, d * 2.196, 1.94, 0.122, 0.085, 179);
    }
    ball(s * 0.715, 0.816, 2.128, 0.326, 0.293, 0.233, 243, true);
    ball(s * 0.71, 0.799, -2.177, 0.19, 0.134, 0.108, 205, true);
    add(s * 0.289, 1.243, 0.705, 0.55, 0.335, 0.025, 33);
  }
  for (let i = -5; i <= 5; i++)
    add(i * 0.067, 0.77, 2.16, 0.03, 0.487, 0.055, 190);
  add(0, 0.472, 2.25, 0.413, 0.14, 0.043, 31);
  add(0, 0.575, -2.183, 0.47, 0.159, 0.057, 167);
  add(0, 0.814, -2.177, 1.456, 0.053, 0.011, 110);
  add(0, 1.239, -1.497, 1.25, 0.324, 0.03, 42);
  add(0, 1.23, -1.531, 0.028, 0.391, 0.044, 178);
  add(0, 1.024, 1.28, 0.028, 0.052, 1.5, 160);
  finish();
  return car;
}

export function buildWorld(scene) {
  const obstacles = [],
    cars = [],
    rand = seed(4211),
    pi = Math.PI;
  const { add, ball, pipe, finish } = kit(scene),
    signs = graphics(scene),
    fx = lighting(scene);
  const { face } = signs;
  function escape(s, z, floors) {
    const x = 5.91 * s;
    for (let f = 0; f < floors; f++) {
      const y = 4.92 + f * 3.44;
      add(6.405 * s, y, z, 1.1, 0.11, 3.69, 39);
      for (const h of [0.24, 0.91]) add(x, y + h, z, 0.047, 0.036, 3.69, 158);
      for (let j = -7; j <= 7; j++)
        add(x, y + 0.48, z + j * 0.25, 0.028, 0.95, 0.028, 66);
      for (const j of [-1, 1]) {
        add(6.43 * s, y + 0.91, z + j * 1.825, 1.04, 0.04, 0.04, 115);
        pipe(
          6.93 * s,
          y - 0.88,
          z + j * 1.6,
          5.96 * s,
          y,
          z + j * 1.6,
          0.048,
          81,
        );
      }
      if (f > 0) {
        const stair = f % 2 ? 1 : -1;
        for (const off of [-0.31, 0.31])
          pipe(
            x + s * (0.53 + off),
            y,
            z + stair * 1.33,
            x + s * (0.53 + off),
            y - 3.44,
            z - stair * 1.33,
            0.046,
            160,
          );
        for (let j = 1; j < 13; j++)
          add(
            x + s * 0.53,
            y - (j * 3.44) / 13,
            z + stair * (1.33 - (2.66 * j) / 13),
            0.68,
            0.053,
            0.207,
            85,
          );
      }
    }
  }
  function store(s, z, len, id, i) {
    const a = (-s * pi) / 2;
    const stories = 4 + Math.floor(rand() * 5),
      height = 4.3 + stories * 3.44;
    add(s * 10.5, height / 2, z, 7, height, len, 33);
    face("shop" + id, s * 6.987, 1.661, z, len - 0.31, 3.29, a);
    const bays = Math.round(len / 2.07),
      unit = len / bays;
    for (let f = 0; f < stories; f++) {
      const y = 4.32 + f * 3.44;
      add(s * 6.94, y, z, 0.19, 0.105, len, 91);
      for (let j = 0; j < bays; j++) {
        const col = z - len * 0.5 + (j + 0.5) * unit;
        face(
          "brick" + Math.floor(rand() * 8),
          s * 6.99,
          y + 1.714,
          col,
          unit - 0.012,
          3.421,
          a,
        );
        add(s * 6.889, y + 0.7, col, 0.24, 0.083, unit * 0.78, 96);
      }
    }
    add(s * 6.896, height + 0.3, z, 0.65, 0.384, len, 99);
    for (const v of [-1, 1]) {
      const e = z + v * (len / 2 - 0.17);
      add(s * 6.896, height * 0.5, e, 0.231, height, 0.234, 62);
      add(s * 6.79, 2.08, e, 0.463, 4.16, 0.338, 41);
    }
    add(s * 6.9, height + 0.114, z, 0.55, 0.22, len, 28);
    if (i % 2) {
      pipe(s * 9, height, z, s * 9, height + 2, z, 1.4, 25);
      pipe(s * 9, height + 2, z, s * 9, height + 4.6, z, 1.37, 54);
      pipe(s * 9, height + 4.58, z, s * 9, height + 4.91, z, 1.48, 122);
      pipe(s * 8, height, z - 1, s * 8, height + 6.71, z - 1, 0.034, 120);
    }
    // Backlit canopy and blade, visible looking both up and down the street.
    const club = id === 1;
    const awning = club ? 1.8 : id === 7 ? 1.66 : i % 2 === 0 ? 0.54 : 0.32;
    const b = 7 - awning;
    const canopy =
      club || id === 7 || id === 2 || id === 4
        ? Math.min(6.92, len - 0.42)
        : len - 0.42;
    add(s * (7 - awning / 2), 3.39, z, awning, 0.41, canopy, 14);
    add(
      s * (7 - awning / 2),
      3.157,
      z,
      awning,
      0.04,
      canopy - 0.06,
      club ? 77 : 24,
      0,
      true,
    );
    face("title" + id, s * (b - 0.029), 3.665, z, canopy - 0.05, 1.03, a);
    add(s * (b + 0.049), 3.665, z, 0.127, 1.09, canopy, 11);
    if (i % 2 === 0 || club || id === 7 || id === 2 || id === 4) {
      const bz = z + len * 0.306;
      for (const k of [5.17, 8.92])
        add(s * 6.12, k, bz, 1.69, 0.104, 0.12, 107);
      add(s * 5.654, 6.95, bz, 1.269, 5.32, 0.314, 42);
      for (const k of [-1, 1]) {
        face(
          "blade" + id,
          s * 5.654,
          6.95,
          bz + k * 0.164,
          1.244,
          5.283,
          k > 0 ? 0 : pi,
        );
        add(s * (5.65 + 0.623 * k), 6.95, bz, 0.034, 5.33, 0.335, 172, 0, true);
      }
      for (const y of [5.6, 7.3, 8.5])
        fx.glow(s * 5.59, y, bz + 0.27, 2.9, 3, 0.29);
    }
    fx.glow(s * (b - 0.14), 3.51, z, 5.6, 2, 0.29);
    for (let j = -3; j <= 3; j++)
      add(
        s * (b + 0.19),
        3.091,
        z + j * 0.71,
        0.093,
        0.078,
        0.093,
        255,
        0,
        true,
      );
    if (club || id === 7 || id === 2 || id === 4) {
      for (let j = -1; j <= 1; j += 2) {
        add(s * 5.137, 3.69, z + j * 3.65, 2.61, 1.05, 0.11, 17);
        face(
          "title" + id,
          s * 5.137,
          3.69,
          z + j * 3.59,
          2.61,
          1,
          j > 0 ? pi : 0,
        );
        add(s * 5.137, 3.125, z + j * 3.61, 2.69, 0.098, 0.152, 44);
        face(
          "title" + id,
          s * 5.137,
          3.69,
          z + j * 3.72,
          2.61,
          1,
          j > 0 ? 0 : pi,
        );
        for (let q = 0; q < 12; q++)
          add(
            s * (3.941 + 0.217 * q),
            3.065,
            z + j * 3.62,
            0.092,
            0.099,
            0.09,
            255,
            0,
            true,
          );
      }
    }
    if (i % 2 === 0 || id === 1)
      escape(s, z - len * 0.19, Math.min(5, stories));
    if (i % 3 === 1 && id === 3)
      face("poster", s * 6.963, 1.51, z - len * 0.42, 0.92, 1.92, a);
  }
  // Block stations are placed at the story's actual walk distances.
  const stops = [
    [14, 0],
    [5, 9],
    [-4, 3],
    [-12, 1],
    [-21, 0],
    [-30, 2],
    [-39, 6],
    [-47, 8],
    [-54, 4],
    [-63, 11],
    [-72, 5],
    [-81, 10],
    [-90, 3],
    [-100, 7],
    [-110, 8],
    [-119, 0],
  ];
  for (const s of [-1, 1])
    stops.forEach(([z, id], i) => {
      const front = i ? (z + stops[i - 1][0]) / 2 : z + 4.5;
      const back = i < stops.length - 1 ? (z + stops[i + 1][0]) / 2 : z - 4.5;
      store(
        s,
        (front + back) / 2,
        front - back - 0.006,
        s < 0 ? [2, 11, 8, 10, 6, 9, 0, 3, 11, 9, 0, 6, 8, 10, 9, 3][i] : id,
        i,
      );
    });
  // Stair-step tower rising past the final junction.
  for (let j = 0; j < 5; j++) {
    const width = 10.9 - j * 1.88,
      top = 19 + j * 3.2;
    add(0.1, top / 2, -118, width, top, width, 43);
    face("tower", 0.1, top / 2, -118 + width / 2 + 0.021, width, top, 0);
    for (const side of [-1, 1])
      add(
        0.1 + side * (width / 2 - 0.2),
        top - 1.4,
        -118 + width / 2 + 0.061,
        0.13,
        3.1,
        0.123,
        168,
        0,
        true,
      );
    add(0.1, top, -118, width + 0.31, 0.211, width + 0.31, 201, 0, true);
  }
  pipe(0.1, 29, -118, 0.1, 43, -118, 0.072, 182, true);
  function streetlight(s, z) {
    const x = s * 3.764;
    pipe(x, 0, z, x, 5.46, z, 0.063, 65);
    pipe(x, 0, z, x, 0.75, z, 0.128, 34);
    for (const h of [0.08, 0.69, 4.69, 5.344])
      pipe(x, h, z, x, h + 0.074, z, 0.152, 112);
    pipe(x, 4.68, z, x - s * 0.89, 5.34, z, 0.035, 119);
    pipe(x, 5.344, z, x - s * 0.98, 5.344, z, 0.051, 110);
    ball(x - s * 0.98, 5.288, z, 0.77, 0.297, 0.611, 42);
    ball(x - s * 0.98, 5.178, z, 0.529, 0.147, 0.389, 255, true);
    fx.glow(x - s * 0.98, 5.095, z, 3.75, 3.75, 0.88);
    fx.cone(x - s * 0.98, 2.42, z);
    obstacles.push({ x, z, w: 0.26, d: 0.26, h: 5.4 });
  }
  for (const s of [-1, 1]) {
    for (let j = 0; j < 10; j++)
      streetlight(s, 11 - j * 14 + (s === 1 ? 0 : 7));
    for (let j = 0; j < 70; j++)
      add(s * 3.57, -0.043, 14 - j * 2, 0.14, 0.096, 1.975, 119);
    for (let j = 0; j < 12; j++) {
      const z = 9 - j * 11.8 - (j === 1 ? 1.3 : 0),
        x = s * 4.07;
      if (j % 3) {
        pipe(x, 0, z, x, 0.86, z, 0.32, 46);
        pipe(x, 0.82, z, x, 0.91, z, 0.34, 114);
        for (let k = 0; k < 12; k++)
          add(
            x + 0.317 * Math.sin(k * 0.524),
            0.42,
            z + 0.317 * Math.cos(k * 0.524),
            0.027,
            0.72,
            0.027,
            91,
          );
        obstacles.push({ x, z, w: 0.7, d: 0.7, h: 0.92 });
      } else {
        pipe(x, 0, z, x, 0.78, z, 0.158, 122);
        ball(x, 0.77, z, 0.34, 0.222, 0.34, 142);
        pipe(x - 0.24, 0.454, z, x + 0.24, 0.454, z, 0.099, 101);
        obstacles.push({ x, z, w: 0.52, d: 0.38, h: 0.87 });
      }
    }
  }
  for (const z of [-6, -24, -46, -60, -85, -105]) {
    const x = z === -46 || z === -85 ? 5.68 : 4.87;
    add(x, 0.503, z, 1.62, 0.27, 0.124, 43);
    for (let m = -3; m <= 3; m++)
      add(x + m * 0.211, 0.503, z, 0.115, 0.277, 0.14, 204, 0.0, true);
    for (const k of [-1, 1]) {
      add(x + k * 0.631, 0.337, z, 0.084, 0.68, 0.103, 84);
      add(x + k * 0.631, 0.047, z, 0.137, 0.094, 0.64, 90);
      ball(x + k * 0.631, 0.744, z, 0.141, 0.168, 0.14, 242, true);
    }
    obstacles.push({ x, z, w: 1.67, d: 0.56, h: 0.74 });
  }
  for (let k = 0; k < 9; k++) {
    const z = 1 - k * 14.32;
    for (let i = 0; i < 3; i++) {
      const y = 10 + rand() * 5 + i * 0.36;
      for (let p = 0; p < 6; p++) {
        const point = (j) => [
          j * 2.33 - 7,
          y - 1.72 * Math.sin((j * pi) / 6),
          z + 0.37 * i + 0.24 * j,
        ];
        pipe(...point(p), ...point(p + 1), 0.021, 8);
      }
    }
  }
  for (let i = 0; i < 45; i++) {
    const x = rand() * 115 - 57.5,
      z = -126 - 48 * rand(),
      w = 5 + rand() * 6,
      h = 16 + rand() * 48;
    add(x, h / 2, z, w, h, w, 18);
    face("tower", x, h / 2, z + w / 2 + 0.018, w, h, 0);
    add(x, h + 1.74, z, w * 0.72, 3.5, w * 0.72, 39);
    add(x, h + 4.6, z, w * 0.46, 2.24, w * 0.46, 68);
    pipe(x, h + 5, z, x, h + 12, z, 0.038, 152);
  }
  // Moving headlight halos share a sprite geometry and the same car transforms.
  const [halo, ctx] = canvasMap(96, 96);
  const g = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  for (const [stop, alpha] of [
    [0, 1],
    [0.15, 0.5],
    [0.27, 0.23],
    [1, 0],
  ])
    g.addColorStop(stop, "rgba(255,255,255," + alpha + ")");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 96, 96);
  const mat = new T.SpriteMaterial({
    map: halo,
    depthWrite: false,
    blending: T.AdditiveBlending,
    opacity: 0.66,
  });
  const car = auto();
  for (const sign of [-1, 1]) {
    const light = new T.Sprite(mat);
    light.scale.set(1.4, 1.15, 1);
    light.position.set(sign * 0.715, 0.81, 2.25);
    car.add(light);
  }
  for (let j = 0; j < 6; j++) {
    const mesh = j ? car.clone() : car;
    const dir = j % 2 === 0 ? 1 : -1;
    mesh.rotation.y = dir === 1 ? 0 : pi;
    mesh.position.set(-1.697 * dir, -0.09, -8 - j * 23);
    cars.push({ mesh, halfWidth: 0.98, halfLength: 2.29, dir });
    scene.add(mesh);
  }
  finish();
  signs.finish();
  fx.finish();
  const roads = pavement(scene, cars);
  function update(t, dt, playerPosition) {
    cars.forEach(({ mesh, dir }, i) => {
      const step = t * (dir === 1 ? 9.8 : 12.4) * dir;
      mesh.position.z =
        20 -
        ((((51 * Math.floor(i / 2) + (dir === 1 ? 29 : 17) - step) % 154) +
          154) %
          154);
    });
    roads(t, playerPosition);
  }
  update(0, 0);
  return { update, cars, obstacles };
}
