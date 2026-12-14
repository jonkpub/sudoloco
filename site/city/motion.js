// SOMA absolute joint positions are in metres. Remove only the travel vector:
// the controller owns the path, while vertical bounce and joint offsets survive.
const lerp = (a, b, t) => a + (b - a) * t;
const names = [
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "jaw",
  ...["left", "right"].flatMap((s) =>
    [
      "Shoulder",
      "Arm",
      "Elbow",
      "Wrist",
      "Hip",
      "Knee",
      "Ankle",
      "Toe",
      "Hand",
      "Eye",
    ].map((j) => s + j),
  ),
];
export function buildMotion(data) {
  if (
    data.up !== "+Y" ||
    data.forward !== "-Z" ||
    data.units !== "m" ||
    data.fps !== 30
  )
    throw Error("Invalid SOMA basis");
  const ids = data.joints,
    clips = {};
  for (const name of ["walk", "run", "vault", "jump"]) {
    const frames = data.clips[name];
    const samples = frames.map((f) =>
      Object.fromEntries(
        names.map((key) => {
          const i = ids[key] * 3;
          if (!Number.isFinite(f[i] + f[i + 1] + f[i + 2]))
            throw Error("Missing SOMA joint " + key);
          return [key, [f[i] - f[0], f[i + 1], f[i + 2] - f[2]]];
        }),
      ),
    );
    let first = 0,
      last = frames.length - 1;
    if (["run", "walk"].includes(name)) {
      // Select a stride with matched foot phase and velocity at the seam.
      let best = Infinity;
      const period = data.fps * (name === "run" ? 0.68 : 1.03);
      for (let i = 0; i < frames.length - 2; i++)
        for (
          let j = i + Math.round(period * 0.72);
          j < Math.min(i + period * 1.36, frames.length - 1);
          j++
        ) {
          let error = 0.3 * ((j - i) / period - 1) ** 2;
          for (const k of [
            "leftAnkle",
            "rightAnkle",
            "leftWrist",
            "rightWrist",
            "hips",
          ]) {
            for (let a = 0; a < 3; a++) {
              const d = samples[i][k][a] - samples[j][k][a];
              error +=
                d * d +
                5 * (samples[i + 1][k][a] - samples[j + 1][k][a] - d) ** 2;
            }
          }
          if (error < best) {
            best = error;
            first = i;
            last = j;
          }
        }
    }
    // Fit the selected stride to Mateo's sneaker sole. The ankle is .078 m
    // above the pavement and the neutral toe sits .057 m below the ankle.
    const floor = Math.min(
      ...samples
        .slice(first, last + 1)
        .flatMap((s) => [
          s.leftAnkle[1] - 0.078,
          s.rightAnkle[1] - 0.078,
          s.leftToe[1] - 0.021,
          s.rightToe[1] - 0.021,
        ]),
    );
    for (const s of samples) for (const p of Object.values(s)) p[1] -= floor;
    const strideSpeed =
      ((frames[first][2] - frames[last][2]) * data.fps) / (last - first);
    clips[name] = { samples, first, last, strideSpeed };
  }
  let previous,
    phase = 0;
  return function sample(action, dt, speed, air = 0) {
    if (action === "idle") {
      previous = null;
      return null;
    }
    const jumping = action === "jump",
      key = jumping ? "vault" : action;
    const { samples, first, last, strideSpeed } = clips[key];
    if (!jumping)
      phase =
        (phase +
          (dt * data.fps * Math.max(0.6, Math.min(1.55, speed / strideSpeed))) /
            (last - first)) %
        1;
    const frame = lerp(
      first,
      last,
      jumping ? Math.max(0, Math.min(1, air)) : phase,
    );
    const a = Math.floor(frame),
      b = Math.min(last, a + 1);
    const out = {};
    for (const k of names) {
      out[k] = samples[a][k].map((v, i) => {
        let value = lerp(v, samples[b][k][i], frame - a);
        if (jumping && i === 1)
          value -=
            lerp(samples[a].hips[1], samples[b].hips[1], frame - a) - 0.96;
        return previous
          ? lerp(previous[k][i], value, 1 - Math.exp(-dt * 32))
          : value;
      });
    }
    previous = out;
    return out;
  };
}
