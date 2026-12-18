import { rpc, fresh } from "./remote.mjs";
import assert from "node:assert/strict";
const result = await rpc(fresh(), "machine");
console.log(JSON.stringify(result, null, 2));
assert.ok(result.reattached && result.policy.readerWriteDenied);
assert.equal(result.shells.length, 2);
assert.deepEqual(
  result.processes.slice(1).map((p) => p.pid),
  result.shells.map((p) => p.pid),
);
assert.equal(result.files[0].path, "/root/Desktop/hello.txt");
assert.equal(result.files[0].bytes, 0);
