// Run from any directory with node site/motion/check.mjs after npm ci in site.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as T from "three";
import { buildMotion } from "../city/motion.js";
import { buildActor } from "../city/actor.js";

const data = JSON.parse(
  readFileSync(new URL("../public/soma.json", import.meta.url)),
);
const { names, parents, fps, joints } = data;
assert.equal(fps, 30);
assert.equal(names.length, 77);
assert.equal(names[0], "Hips");
assert.equal(parents[0], -1);
assert.equal(parents.length, names.length);
names.forEach((name, i) => {
  assert.equal(joints[name], i, name);
  if (i)
    assert.ok(
      Number.isInteger(parents[i]) && parents[i] >= 0 && parents[i] < i,
      name,
    );
});
const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const boneLengths = new Map();
for (const key of ["walk", "run", "vault", "jump"]) {
  const frames = data.clips[key],
    meta = data.meta[key];
  assert.equal(meta.kind, key === "jump" ? "reference" : "generated");
  assert.equal(meta.frames, frames.length);
  assert.ok(Math.abs((frames.length - 1) / fps - meta.duration) < 0.00001);
  if (meta.kind === "generated")
    assert.equal(
      meta.segments.reduce((a, b) => a + b),
      frames.length,
    );
  const begin = frames[0],
    end = frames.at(-1);
  assert.ok(Math.abs(begin[0]) + Math.abs(begin[2]) + Math.abs(end[0]) < 0.002);
  assert.ok(end[2] < -1 && Math.abs(end[2] + meta.distance) < 0.001);
  assert.ok(Math.abs(-end[2] / meta.duration - meta.speed) < 0.002);
  let clearance = 0;
  for (const [index, frame] of frames.entries()) {
    assert.equal(frame.length, 3 * names.length);
    assert.ok(frame.every(Number.isFinite));
    const get = (name) => frame.slice(joints[name] * 3, joints[name] * 3 + 3);
    assert.ok(get("head")[1] > get("hips")[1] + 0.32, key + " up axis");
    assert.ok(get("leftHip")[0] < get("rightHip")[0], key + " handedness");
    const feet = ["leftAnkle", "rightAnkle", "leftToe", "rightToe"].map(
      (k) => get(k)[1],
    );
    clearance = Math.max(clearance, Math.min(...feet));
    for (const [i, name] of names.entries()) {
      if (!i) continue;
      const pos = get(name);
      const length = distance(pos, get(names[parents[i]]));
      if (!boneLengths.has(name)) boneLengths.set(name, length);
      assert.ok(
        Math.abs(length - boneLengths.get(name)) < 0.004,
        key + " joint spacing " + name,
      );
      if (index)
        assert.ok(
          distance(pos, frames[index - 1].slice(3 * i, 3 * i + 3)) < 0.55,
          key + " discontinuity " + name,
        );
    }
  }
  if (key === "vault" || key === "jump")
    assert.ok(clearance > 0.72, key + " obstacle clearance");
  console.log(
    key,
    frames.length,
    "frames, travel",
    meta.distance,
    "m, foot clearance",
    clearance,
    "m",
  );
}
assert.ok(data.meta.run.speed > data.meta.walk.speed * 2);
const actor = buildActor(new T.Scene());
const origin = new T.Vector3();
for (const key of ["walk", "run", "jump"]) {
  const sample = buildMotion(data);
  const jumping = key === "jump";
  let previous,
    contact = Infinity;
  for (let i = 0; i <= (jumping ? 60 : 360); i++) {
    const pose = sample(key, 1 / 60, data.meta[key].speed, i / 60);
    for (const point of Object.values(pose))
      assert.ok(point.every(Number.isFinite));
    assert.ok(Math.abs(pose.hips[0]) + Math.abs(pose.hips[2]) < 1e-6);
    if (jumping)
      assert.ok(
        Math.abs(pose.hips[1] - 0.96) < 1e-6,
        "Controller applies jump height only once",
      );
    for (const side of ["left", "right"]) {
      const ankle = side + "Ankle";
      contact = Math.min(contact, pose[ankle][1]);
      if (previous)
        assert.ok(
          distance(pose[ankle], previous[ankle]) < 0.15,
          key + " foot continuity",
        );
    }
    const pov = i % 2 === 0;
    actor.update(origin, 0, i / 60, pose, pov, key);
    assert.equal(actor.root.visible, !pov);
    assert.equal(actor.arms.visible, pov);
    const model = pov ? actor.arms : actor.root;
    model.updateMatrixWorld(true);
    model.traverse((o) =>
      assert.ok(
        o.matrixWorld.elements.every(Number.isFinite),
        key + " transform " + o.name,
      ),
    );
    previous = pose;
  }
  if (!jumping)
    assert.ok(contact >= 0.077 && contact < 0.092, key + " sneaker placement");
  assert.equal(sample("idle", 1 / 60, 0, 0), null);
}
const sample = buildMotion(data);
assert.ok(sample("jump", 1 / 60, 0, 1.001));
assert.ok(sample("jump", 1 / 60, 0, -0.001));
console.log(
  "SOMA schema, skeleton, locomotion seams and both Three.js views passed.",
);
