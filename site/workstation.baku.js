const scene = C.scene;
scene.render.engine = "CYCLES";
scene.cycles.samples = 10;
scene.cycles.use_denoising = true;
scene.render.resolution_x = 1500;
scene.render.resolution_y = 1200;
scene.render.resolution_percentage = 100;
scene.render.film_transparent = true;
scene.render.image_settings.color_mode = "RGBA";
scene.world = D.worlds.new("Studio");
scene.world.color = [0.43, 0.41, 0.38];
function mat(n, c, metal = 0, rough = 0.36) {
  const m = D.materials.new(n);
  m.use_nodes = true;
  const bs = m.node_tree.nodes.get("Principled BSDF");
  bs.inputs.get("Base Color").default_value = [...c, 1];
  bs.inputs.get("Metallic").default_value = metal;
  bs.inputs.get("Roughness").default_value = rough;
  return m;
}
const shell = mat("Oat ABS", [0.78, 0.713, 0.57]),
  edge = mat("Ivory", [0.94, 0.885, 0.75]),
  rear = mat("Putty", [0.49, 0.43, 0.34]),
  black = mat("Bakelite", [0.033, 0.031, 0.028]),
  ink = mat("Ink", [0.008, 0.007, 0.006]),
  crt = mat("Phosphor", [0.008, 0.013, 0.014], 0.25, 0.19),
  amber = mat("Persimmon", [0.93, 0.184, 0.041]),
  key = mat("Almond", [0.79, 0.73, 0.61]),
  brass = mat("Brass", [0.82, 0.51, 0.15], 0.72, 0.2);
const link = (o) => scene.collection.objects.link(o);
function block(n, x, y, z, w, h, d, r, m) {
  const v = [],
    f = [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ];
  for (const c of [-1, 1])
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ])
      v.push([(a * w) / 2, (b * h) / 2, (c * d) / 2]);
  const mesh = D.meshes.new(n);
  mesh.from_pydata(v, [], f);
  mesh.update();
  mesh.materials.append(m);
  const ob = D.objects.new(n, mesh);
  link(ob);
  ob.location = [x, y, z];
  if (r) {
    const be = ob.modifiers.new("Rolled edges", "BEVEL");
    be.width = r;
    be.segments = 5;
    be.harden_normals = true;
    ob.modifiers.new("Weighted", "WEIGHTED_NORMAL");
  }
  return ob;
}
function label(str, x, y, z, size, m, angle = 0) {
  const c = D.curves.new(str, "FONT");
  c.body = str;
  c.size = size;
  c.align_x = "CENTER";
  c.align_y = "CENTER";
  c.extrude = 0.002;
  c.materials.append(m);
  const ob = D.objects.new("Legend", c);
  link(ob);
  ob.location = [x, y, z];
  ob.rotation_euler = [angle, 0, 0];
}
function cable(pts, r, m) {
  const c = D.curves.new("Cord", "CURVE");
  c.dimensions = "3D";
  c.bevel_depth = r;
  c.bevel_resolution = 4;
  const s = c.splines.new("BEZIER");
  s.bezier_points.add(pts.length - 1);
  for (let i = 0; i < pts.length; i++) {
    const p = s.bezier_points[i];
    p.co = pts[i];
    p.handle_left_type = "AUTO";
    p.handle_right_type = "AUTO";
  }
  const ob = D.objects.new("Cable", c);
  link(ob);
  c.materials.append(m);
}
const X = -1.03;
block("Chassis", X, 0.49, -1.2, 7.04, 6.21, 4.13, 0.38, shell);
block("Seam", X, 0.5, 0.67, 7.047, 6.21, 0.15, 0.06, black);
block("Face", X, 0.5, 1.14, 7.11, 6.24, 0.88, 0.27, shell);
block("Pedestal", X, -2.72, -0.67, 6.46, 0.51, 4.02, 0.16, rear);
block("Foot", X, -2.975, -0.67, 6.12, 0.16, 3.8, 0.06, black);
for (let i = 0; i < 17; i++) {
  block(
    "Cooling slot",
    X + 3.52,
    2.12,
    0.29 - i * 0.173,
    0.028,
    1.56,
    0.089,
    0.013,
    black,
  );
  block(
    "Top slot",
    X + 1.9,
    3.596,
    0.26 - i * 0.173,
    1.72,
    0.018,
    0.084,
    0.007,
    black,
  );
}
for (let i = 0; i < 8; i++)
  block(
    "Grille",
    X + 3.52,
    -1.2 - i * 0.115,
    -1.37,
    0.021,
    0.066,
    2.19,
    0.01,
    black,
  );
block("Lip", X, 0.93, 1.58, 6.48, 4.74, 0.158, 0.078, rear);
block("Mask", X, 0.93, 1.66, 6.27, 4.55, 0.151, 0.074, black);
block("Tube", X, 0.93, 1.738, 6.01, 4.29, 0.158, 0.078, crt);
block("Badge", X - 2.63, -1.935, 1.61, 0.81, 0.55, 0.115, 0.054, black);
label(">_", X - 2.63, -1.91, 1.675, 0.42, edge);
label("sudo l o c o", X - 1.44, -1.945, 1.587, 0.219, black);
block("Disk drive", X + 1.7, -1.87, 1.596, 2.5, 0.17, 0.08, 0.037, black);
block("Disk", X + 1.65, -1.873, 1.627, 2.14, 0.064, 0.055, 0.025, ink);
block("Eject", X + 2.58, -2.15, 1.61, 0.59, 0.16, 0.16, 0.039, amber);
block("LED", X + 0.6, -2.15, 1.606, 0.17, 0.063, 0.054, 0.02, brass);
cable(
  [
    [-3, -2.91, -2],
    [-5.37, -2.92, -1],
    [-5.58, -2.92, 1.81],
    [-4.59, -2.92, 2.32],
    [-3.7, -2.92, 1.73],
    [-3.44, -2.92, 2.32],
  ],
  0.071,
  black,
);
const base = block(
  "Keyboard",
  -0.77,
  -2.799,
  3.51,
  7.21,
  0.429,
  2.69,
  0.15,
  shell,
);
const tilt = 0.129;
base.rotation_euler = [tilt, 0, 0];
const kb = block(
  "Switch bed",
  -0.77,
  -2.58,
  3.51,
  6.93,
  0.11,
  2.41,
  0.051,
  black,
);
kb.rotation_euler = [tilt, 0, 0];
const rows = [
  "~1234567890-+=",
  " QWERTYUIOP[] ",
  " ASDFGHJKL;   ",
  " ZXCVBNM,./   ",
  "              ",
];
for (let j = 0; j < 5; j++) {
  let z = 2.61 + j * 0.452,
    y = -2.38 - (z - 3.51) * 0.13;
  for (let i = 0; i < 14; i++) {
    let count =
      j === 4 && i === 3
        ? 7
        : j === 2 && i === 11
          ? 3
          : j === 3 && i === 11
            ? 2
            : 1;
    let x = -3.9 + 0.481 * (i + (count - 1) / 2),
      tone =
        (i === 0 && j === 0) || (j === 2 && i === 11)
          ? amber
          : i === 0 || i >= 12 || (j === 4 && count === 1)
            ? rear
            : key;
    let cap = block(
      "Switch",
      x,
      y,
      z,
      0.481 * count - 0.032,
      0.25,
      0.421,
      0.057,
      tone,
    );
    cap.rotation_euler = [tilt, 0, 0];
    let l = rows[j][i];
    if (j === 2 && i === 11) l = "RETURN";
    if (j === 0 && i === 0) l = "ESC";
    if (l !== " ")
      label(
        l,
        x,
        y + 0.133,
        z + 0.017,
        l.length > 1 ? 0.111 : 0.162,
        ink,
        tilt - Math.PI / 2,
      );
    i += count - 1;
  }
}
const camdata = D.cameras.new("Orthographic");
camdata.type = "ORTHO";
camdata.ortho_scale = 12.97;
const cam = D.objects.new("Camera", camdata);
link(cam);
scene.camera = cam;
for (const [name, pos, power, size, col] of [
  ["Window", [-5, 8, 7], 1450, 6, [1, 0.94, 0.83]],
  ["Sky", [6, 5, -4], 950, 4, [0.82, 0.9, 1]],
  ["Fill", [4, 2, 8], 400, 5, [1, 0.98, 0.94]],
]) {
  const l = D.lights.new(name, "AREA");
  l.energy = power;
  l.size = size;
  l.color = col;
  const o = D.objects.new(name, l);
  link(o);
  o.location = pos;
  o.rotation_euler = Vector([0, 0, 0])
    .sub(o.location)
    .to_track_quat("-Z", "Y")
    .to_euler();
}
cam.rotation_euler = [
  -Math.atan(7.3 / Math.hypot(6, 22)),
  Math.atan(6 / 22),
  0,
];
cam.location = [5.5, 6.98, 22];
for (const o of D.objects) {
  if (
    o.name.startsWith("Switch") ||
    o.name === "Keyboard" ||
    (o.name.startsWith("Legend") && o.location.z > 2)
  ) {
    o.location.z += 0.56;
    o.location.y -= 0.18;
  }
  if (o.name === "Seam") {
    o.scale.x = 0.991;
    o.scale.y = 0.99;
  }
}
for (const [i, m] of [amber, brass, black].entries())
  block(
    "Stripe",
    X - 0.78 + i * 0.073,
    -1.94,
    1.592,
    0.052,
    0.17,
    0.014,
    0.005,
    m,
  );
scene.cycles.samples = 20;
await ba.session.save({ path: params.blend });
return await ba.render.frame({ path: params.png, percentage: params.percent });
