import fs from "node:fs";
import { boot } from "./guest.mjs";
import { rpc, fresh } from "./remote.mjs";
import assert from "node:assert/strict";
const kernel = new WebAssembly.Module(fs.readFileSync("./unkernel.wasm"));
const run = fresh();
await rpc(run, "mount");
const guests = await Promise.all(
  [0, 1].map((host) =>
    boot(kernel, async (slot) => (await rpc(run, "read", { slot }))[host]),
  ),
);
const results = [];
for (const revision of [0, 1]) {
  const value = "revision-" + (revision + 1);
  const result = await rpc(run, "write", {
    slot: "shared",
    host: revision,
    revision,
    value,
  });
  assert.equal(result.status, "committed");
  const reads = await Promise.all(guests.map((g) => g.read("shared")));
  console.log({ value, reads });
  assert.deepEqual(reads, [value, value]);
  results.push(reads);
}
console.log(guests.map((g) => g.os));
process.exit(0);
