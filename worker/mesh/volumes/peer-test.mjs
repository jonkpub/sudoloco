import { rpc, fresh } from "./remote.mjs";
import assert from "node:assert/strict";
const run = fresh();
await rpc(run, "mount");
const pair = await rpc(run, "peer");
console.log(JSON.stringify(pair, null, 2));
assert.deepEqual(
  pair.map((p) => p.seen),
  ["hello", "ack"],
);
assert.equal(pair[0].peer, pair[1].id);
assert.equal(pair[1].peer, pair[0].id);
