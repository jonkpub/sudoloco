// Voice-locked camera blocking. Times are absolute so that a seek reproduces
// the same shot. Off-screen transitions are jump cuts between locations.
// Each mark is [start, end, eye view, x0,z0, x1,z1, yaw0,yaw1, pitch0,pitch1].
// Street marks between the traffic lanes stay on the painted center line.
const shots = [
  [0, 3.28, false, 4.5, 6, 4.98, 0.1, -0.06, 0.02, 0.04, 0.01],
  [3.28, 6.54, false, 4.98, 0.1, 5.14, -13, 0.02, -0.05, 0.01, 0.03],
  [6.54, 9.24, true, 5.14, -13, 5.09, -17.6, -0.05, 0.24, -0.31, 0.22],
  [9.24, 11.92, false, 5.09, -17.6, 5.19, -27.1, 0.07, -0.17, 0.12, 0.06],
  [11.92, 16.8, true, 0, -25, 0, -28.8, -0.86, -1.37, 0.21, 0.26],
  [16.8, 19.88, false, 4.92, -30.4, 5.05, -35.8, -0.16, 0.03, 0.04, 0.09],
  [19.88, 24.38, true, 5.05, -35.8, 4.99, -38.5, 0.03, 0.12, -0.27, 0.09],
  [24.38, 27.13, false, 4.99, -38.5, 5.38, -55.8, -0.05, 0.04, 0.02, 0.03],
  [27.13, 29.85, true, 5.38, -55.8, 5.09, -69.9, 0.11, -0.17, 0.02, 0.18],
  [29.85, 34.1, false, 5.09, -69.9, 5.07, -71.1, -0.24, -1.09, 0.09, 0.12],
  [34.1, 40.23, true, 5.07, -71.1, 5.32, -71.6, -1.09, -1.32, 0.11, -0.2],
  [40.23, 43.08, true, 5.32, -71.6, 5.32, -71.6, -1.32, -1.35, -0.2, -0.48],
  [43.08, 55.15, true, 0, -50, 0, -50, -1, -1, 0.2, 0.2],
  [55.15, 60.15, true, 0, -50, 0, -53.35, -0.85, -1.49, 0.28, 0.05],
  [60.15, 63.35, true, 0.04, -8.6, 0, -11.4, -0.92, -1.48, 0.11, 0.19],
  [63.35, 65.57, false, 4.71, -11, 4.71, -11.4, -1.37, -1.16, 0.13, -0.17],
  [65.57, 69.8, false, 4.81, -11.4, 5.12, -36.1, -0.1, 0.03, 0.07, 0.02],
  [69.8, 74.19, false, 0.02, -36, -0.01, -62.5, 0.07, -0.03, 0.04, 0.18],
  [74.19, 77.36, false, 0, -62.5, 0, -77.7, -0.03, 0, 0.12, 0.03],
  [77.36, 78.28, true, 0, -77.7, 0, -78.5, 0, 0, -0.33, 0.46],
  // Face the hanging invoice from the center stripe. Pass beneath it
  // before tilting back up to the eyes on the collections crew.
  [78.28, 84.62, true, 0, -78.5, 0, -82.2, 0, 0, 0.46, 0.67],
  [84.62, 86.63, false, 0, -82.2, 0, -90.6, 0, 0.06, 0.15, 0.17],
  [86.63, 89.03, true, 0, -90.6, 0, -91.8, 0.52, -0.65, 0.24, 0.67],
  [89.03, 91.48, true, 0, -91.8, 0, -92.3, -0.65, 0.41, 0.67, 0.91],
  [91.48, 94.41, false, 0, -92.3, 0, -99.55, 0.24, -0.23, 0.28, 0.26],
  [94.41, 96.61, true, 0, -99.55, 0, -99.55, 0.22, -1.28, 0.36, 0.22],
  [96.61, 103.3, true, 0, -97.25, 0, -99.45, -1.14, -1.5, 0.24, 0.31],
];

// Arc centers are the instants at which the runner crosses a barrier.
const jumps = [
  [4.798, 0.87, 1.14],
  [11.045, 0.94, 1.2],
  [25.57, 0.84, 1.09],
  [27.94, 0.9, 1.2],
  [67.73, 0.95, 1.2],
  [71.13, 0.85, 1.08],
  [75.9, 0.94, 1.18],
  [85.55, 0.85, 1.07],
];
export function direct(time) {
  const t = Math.max(0, Math.min(103.3, time));
  const [start, end, first, x0, z0, x1, z1, a, b, p, q] =
    shots.find((s) => t < s[1]) ?? shots.at(-1);
  const u = (t - start) / (end - start),
    curve = u * u * (3 - 2 * u);
  const speed = Math.hypot(z1 - z0, x1 - x0) / (end - start);
  const x = x0 + (x1 - x0) * u,
    z = z0 + (z1 - z0) * u;
  let air = 0,
    y = 0;
  for (const [center, duration, height] of jumps) {
    const phase = (t - center) / duration + 0.5;
    if (phase > 0 && phase < 1) {
      air = phase;
      y = 4 * height * phase * (1 - phase);
      break;
    }
  }
  const yaw = a + (b - a) * curve;
  const pitch = p + (q - p) * curve;
  const action = air
    ? "jump"
    : speed > 3
      ? "run"
      : speed > 0.68
        ? "walk"
        : "idle";
  return { x, y, z, yaw, pitch, first, action, air, speed };
}
