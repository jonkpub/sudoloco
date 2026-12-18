// Baku / Blender. Unit = 1 cm. Origin on display, camera looks down -Z.
// The cutout lets the browser composite a live Rune screen under the glass.
const scene = C.scene,
  tilt = 0.225;
scene.render.engine = "CYCLES";
scene.cycles.samples = 24;
scene.cycles.use_denoising = true;
scene.render.resolution_x = 960;
scene.render.resolution_y = 1920;
scene.render.resolution_percentage = 100;
scene.render.film_transparent = true;
scene.render.image_settings.file_format = "PNG";
scene.render.image_settings.color_mode = "RGBA";
scene.world = D.worlds.new("Softbox studio");
scene.world.color = [0.26, 0.26, 0.28];
const rig = D.objects.new("Handset", null);
scene.collection.objects.link(rig);
rig.rotation_euler = [0, tilt, 0];
function material(name, c, metal, rough) {
  const m = D.materials.new(name);
  m.use_nodes = true;
  const bs = m.node_tree.nodes.get("Principled BSDF");
  bs.inputs.get("Base Color").default_value = [...c, 1];
  bs.inputs.get("Roughness").default_value = rough;
  bs.inputs.get("Metallic").default_value = metal;
  return m;
}
const titanium = material("Satin titanium", [0.43, 0.39, 0.34], 0.93, 0.29);
const polish = material("Diamond cut", [0.72, 0.68, 0.6], 0.96, 0.12);
const seal = material("Gasket", [0.001, 0.001, 0.001], 0.2, 0.48);
const black = material("Obsidian", [0.006, 0.006, 0.007], 0.48, 0.14);
const sensor = material("Sapphire", [0.013, 0.032, 0.075], 0.6, 0.14);
const glint = material("Lens highlight", [0.23, 0.42, 0.7], 0.6, 0.11);
const band = material("Antenna ceramic", [0.085, 0.076, 0.067], 0, 0.5);
function contour(w, h, r, z) {
  const pts = [];
  for (let i = 0; i < 4; i++) {
    const x = (i === 0 || i === 3 ? 1 : -1) * (w / 2 - r),
      y = (i < 2 ? 1 : -1) * (h / 2 - r);
    for (let j = 0; j <= 24; j++) {
      const a = ((i + j / 24) * Math.PI) / 2;
      pts.push([x + r * Math.cos(a), y + r * Math.sin(a), z]);
    }
  }
  return pts;
}
function shell(name, loops, mats, location = [0, 0, 0], closed = false) {
  const vertices = [],
    faces = [],
    N = 100;
  for (const loop of loops) vertices.push(...contour(...loop));
  for (let j = 1; j < loops.length; j++)
    for (let i = 0; i < N; i++) {
      const k = (j - 1) * N + i,
        l = (j - 1) * N + ((i + 1) % N);
      faces.push([k, l, l + N, k + N]);
    }
  if (closed)
    faces.push(Array.from({ length: N }, (_, i) => vertices.length - N + i));
  const data = D.meshes.new(name);
  data.from_pydata(vertices, [], faces);
  data.update();
  for (const m of mats) data.materials.append(m);
  for (const p of data.polygons)
    p.material_index = Math.min(mats.length - 1, Math.floor(p.index / N));
  const o = D.objects.new(name, data);
  scene.collection.objects.link(o);
  o.parent = rig;
  o.location = location;
  return o;
}
shell(
  "Milled chassis",
  [
    [7.23, 15.41, 1.02, -0.835],
    [7.38, 15.56, 1.095, -0.81],
    [7.45, 15.63, 1.13, -0.77],
    [7.49, 15.67, 1.15, -0.71],
    [7.49, 15.67, 1.15, -0.145],
    [7.475, 15.655, 1.1425, -0.102],
    [7.44, 15.62, 1.125, -0.067],
    [7.39, 15.57, 1.1, -0.049],
    [7.33, 15.51, 1.07, -0.049],
    [7.3, 15.48, 1.055, -0.038],
    [7.25, 15.43, 1.03, -0.012],
    [7.16, 15.34, 0.985, 0],
    [7, 15.18, 0.905, 0],
  ],
  [
    polish,
    titanium,
    titanium,
    titanium,
    titanium,
    polish,
    polish,
    titanium,
    seal,
    black,
    black,
    black,
  ],
);
function capsule(name, w, h, depth, pos, m, bevel = 0.008) {
  const r = Math.min(w, h) * 0.499;
  return shell(
    name,
    [
      [w, h, r, 0],
      [w, h, r, depth - bevel],
      [w - bevel * 2, h - bevel * 2, r - bevel, depth],
    ],
    [m, m, m],
    pos,
    true,
  );
}
for (const [name, y, h, side] of [
  ["Action", 5.15, 0.68, -1],
  ["Volume up", 3.48, 1.2, -1],
  ["Volume down", 1.93, 1.2, -1],
  ["Wake", 2.55, 1.94, 1],
]) {
  const border = capsule(
    name + " recess",
    0.37,
    h + 0.09,
    0.022,
    [3.742 * side, y, -0.42],
    seal,
  );
  border.rotation_euler = [0, (side * Math.PI) / 2, 0];
  const key = capsule(
    name,
    0.3,
    h,
    0.095,
    [3.747 * side, y, -0.42],
    titanium,
    0.034,
  );
  key.rotation_euler = [0, (side * Math.PI) / 2, 0];
}
for (const side of [-1, 1])
  for (const y of [-6.13, 6.13]) {
    const strip = capsule(
      "Antenna",
      0.628,
      0.105,
      0.012,
      [3.736 * side, y, -0.43],
      band,
      0.003,
    );
    strip.rotation_euler = [0, (side * Math.PI) / 2, 0];
  }
capsule("Receiver", 1.4, 0.039, 0.009, [0, 7.678, 0.001], seal, 0.003);
capsule("Sensor island", 2.09, 0.585, 0.012, [0, 7.135, 0.004], seal);
for (const [name, x, y, d, z, m] of [
  ["Lens ring", 0.73, 7.135, 0.343, 0.017, black],
  ["Lens", 0.73, 7.135, 0.239, 0.031, sensor],
  ["Aperture", 0.73, 7.135, 0.159, 0.044, black],
  ["Catchlight", 0.692, 7.18, 0.046, 0.057, glint],
  ["IR", -0.72, 7.135, 0.196, 0.017, black],
]) {
  capsule(name, d, d, 0.01, [x, y, z], m, 0.003);
}
bpy.ops.object.camera_add({ location: [0, 0, 32] });
const camera = C.object;
camera.data.type = "ORTHO";
camera.data.ortho_scale = 16.2;
scene.camera = camera;
function light(name, loc, target, w, h, power, color) {
  const data = D.lights.new(name, "AREA");
  data.shape = "RECTANGLE";
  data.size = w;
  data.size_y = h;
  data.energy = power;
  data.color = color;
  const o = D.objects.new(name, data);
  scene.collection.objects.link(o);
  o.location = loc;
  o.rotation_euler = Vector(target)
    .sub(o.location)
    .to_track_quat("-Z", "Y")
    .to_euler();
}
light("Tall silk", [-7, 6, 10], [0, 2, 0], 3, 13, 1150, [1, 0.96, 0.9]);
light("Top edge", [3, 12, 3], [0, 0, 0], 12, 3, 950, [0.92, 0.95, 1]);
light("Left strip", [-9, 2, -6], [-3, 2, 0], 3, 5, 410, [1, 0.98, 0.96]);
light("Kicker", [-9, -6, -4], [-3, -5, 0], 4, 2, 340, [0.86, 0.92, 1]);
light("Right card", [8, -2, 6], [0, -1, 0], 2, 12, 730, [1, 0.97, 0.94]);
rig.rotation_euler = [0, 0, 0];
bpy.ops.object.select_all({ action: "DESELECT" });
rig.select_set(true);
for (const ob of rig.children) ob.select_set(true);
bpy.ops.export_scene.gltf({
  filepath: params.glb,
  export_format: "GLB",
  export_yup: false,
  use_selection: true,
  export_cameras: false,
  export_lights: false,
});
rig.rotation_euler = [0, tilt, 0];
await ba.session.save({ path: params.blend });
return await ba.render.frame({ path: params.png });
