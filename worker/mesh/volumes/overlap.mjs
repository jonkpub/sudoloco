import { rpc, fresh } from "./remote.mjs";
import assert from "node:assert/strict";
const run = fresh();
const hosts = await rpc(run, "mount");
for (const [host, slot, value] of [
  [0, "shared", "before"],
  [0, "own", "candidate-A"],
  [1, "own", "candidate-B"],
]) {
  const reply = await rpc(run, "write", { host, slot, revision: 0, value });
  assert.equal(reply.status, "committed");
}
const pair = await rpc(run, "overlap");
console.log(JSON.stringify({ run, pair }, null, 2));
assert.deepEqual(pair.map((p) => p.result.status).sort(), [
  "committed",
  "conflict",
]);
const winner = pair.find((p) => p.result.status === "committed");
pair.forEach((p, i) => {
  assert.equal(p.host, hosts[i].id);
  assert.match(p.os, /^Linux /);
  assert.equal(p.initial, "before");
  assert.equal(p.own, i === 0 ? "candidate-A" : "candidate-B");
  assert.equal(p.proposed, p.own);
  assert.equal(p.final, winner.proposed);
});
