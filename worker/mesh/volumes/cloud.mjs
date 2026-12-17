import { rpc, fresh } from "./remote.mjs";
import assert from "node:assert/strict";
const run = fresh();
const hosts = await rpc(run, "mount");
await rpc(run, "write", {
  host: 0,
  slot: "shared",
  revision: 0,
  value: "shared-v1",
});
for (const host of [0, 1]) {
  await rpc(run, "write", {
    host,
    slot: "own",
    revision: 0,
    value: "only-" + host,
  });
  const result = await rpc(run, "linux", { host });
  console.log(JSON.stringify(result));
  assert.match(result.os, /^Linux /);
  assert.equal(result.shared, "shared-v1");
  assert.equal(result.own, "only-" + host);
}
