import { runShift } from "./city/shift.js";
import assert from "node:assert/strict";
for (const [crew, decision, bill] of [
  [0, 0, 4],
  [1, 0, 4206969],
  [1, 1, 0],
  [0, 1, 0],
]) {
  const path = [1, 0, 1, 1, 1, 0, 1, 0, crew, decision];
  const stops = [],
    results = [];
  const total = await runShift(
    {
      arrive(i) {
        stops.push(i);
        return null;
      },
      ask(text, sample, labels) {
        const action = path.shift();
        assert.ok(labels[action], text);
        return action;
      },
      report(text, sample, kind) {
        results.push([sample, kind]);
        return null;
      },
    },
    AbortSignal.timeout(3000),
  );
  assert.deepEqual(stops, [0, 1, 2, 3, 4, 5]);
  assert.equal(path.length, 0);
  assert.equal(total, bill);
  assert.ok(results.some(([s]) => s.includes("3/3 layouts passed")));
  assert.equal(results.at(-1)[1], bill > 5 ? "debt" : "safe");
}
const c = new AbortController();
const blocked = runShift(
  {
    arrive() {
      return new Promise(() => {});
    },
    ask: assert.fail,
    report: assert.fail,
  },
  c.signal,
);
setTimeout(() => c.abort(), 5);
await assert.rejects(blocked, { name: "AbortError" });
console.log(
  "Psychoscript PASS · six stops, retry, patch repair, replay, all release outcomes and cancellation",
);
