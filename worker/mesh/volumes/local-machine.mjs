import fs from "node:fs";
import assert from "node:assert/strict";
import { machineProof } from "./machine.mjs";
const kernel = new WebAssembly.Module(
  fs.readFileSync(process.argv[2] || "./unkernel.wasm"),
);
await assert.rejects(machineProof("url"), /precompiled/);
const result = await machineProof(kernel);
assert.ok(result.reattached && result.policy.readerWriteDenied);
assert.equal(result.shells.length, 2);
assert.deepEqual(
  result.processes.slice(1).map((x) => x.pid),
  result.shells.map((x) => x.pid),
);
assert.deepEqual(result.files, [
  { path: "/root/Desktop/hello.txt", type: "regular empty file", bytes: 0 },
]);
console.log(JSON.stringify(result));
