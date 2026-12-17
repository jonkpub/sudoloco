// Local disposable Worker only. Both owner and reviewer keys are test credentials.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const base = "http://127.0.0.1:" + Number(process.env.MESH_TEST_PORT || 8792);
const cli = fileURLToPath(new URL("../../../scripts/mesh/", import.meta.url));
const proof = fileURLToPath(new URL("prove.mjs", import.meta.url));
process.chdir(mkdtempSync(join(tmpdir(), "mesh-local-check-")));
const auth = process.env.MESH_OWNER;
const cred = JSON.parse(process.env.MESH_NODES);
const invoke = (script, argv, env, input) =>
  JSON.parse(
    execFileSync("python3", [cli + script + ".py", ...argv], {
      input,
      env: {
        PATH: process.env.PATH,
        HOME: process.cwd(),
        MESH_URL: base,
        ...env,
      },
    }),
  );
const input = "Hello SudoLoco!\n";
const plan = {
  objective: "Public transfer test",
  agent: "integration",
  tasks: [
    {
      id: "demo",
      node: "linux",
      operation: "sha256",
      input,
      title: "Hash the fixture",
      approval: true,
    },
  ],
};
const initial = invoke(
  "mesh",
  ["submit"],
  { MESH_OWNER: auth },
  JSON.stringify(plan),
);
const path = base + "/v1/workflows/" + initial.id;
async function api(s = "", body = null, key = auth) {
  const res = await fetch(path + s, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: "Bearer " + key,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : null,
  });
  const result = await res.json();
  assert.equal(res.status, 200, JSON.stringify(result.error));
  return result;
}
await api("/tasks/demo/approve", { revision: initial.revision });
const hash = createHash("sha256").update(input).digest("hex");
const result = invoke(
  "mesh",
  [
    "run",
    "--once",
    "--workflow",
    initial.id,
    "--node",
    "linux",
    "--ledger",
    "./adapter-test.sqlite",
    "--expect-sha256",
    hash,
  ],
  { MESH_NODE_SECRET: cred.linux },
);
assert.equal(result.output, hash);
const request = await api("/transfers", {
  revision: (await api()).revision,
  taskId: "demo",
  source: "linux",
  destination: "browser",
  sha256: hash,
  bytes: Buffer.byteLength(input),
});
const id = request.transfer.id;
console.log("test workflow ID", initial.id, "transfer ID", id);
{
  await api(
    "/transfers/" + id + "/approve",
    { revision: request.revision },
    process.env.MESH_REVIEWER,
  );
  writeFileSync("demo-" + id, input);
  const args = [
    "--workflow",
    initial.id,
    "--transfer",
    id,
    "--task",
    "demo",
    "--sha256",
    hash,
    "--bytes",
    String(Buffer.byteLength(input)),
    "--ledger",
    "./adapter-test.sqlite",
  ];
  const upload = invoke(
    "transfer",
    [
      "send",
      "--node",
      "linux",
      "--peer",
      "browser",
      "--file",
      "demo-" + id,
      ...args,
    ],
    { MESH_NODE_SECRET: cred.linux },
  );
  const params = {
    transferId: id,
    source: "linux",
    taskId: "demo",
    sha256: hash,
    bytes: Buffer.byteLength(input),
  };
  const result = execFileSync("node", [proof], {
    env: {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      MESH_TRANSFER: JSON.stringify(params),
      MESH_WORKFLOW: initial.id,
      MESH_URL: base,
      MESH_NODE_SECRET: cred.browser,
    },
  });
  console.log(result.toString());
  const current = await api();
  assert.equal(current.transfers[0].status, "consumed");
  assert.match(result.toString(), /Receipt accepted/);
  const res = await fetch(base + "/v1/nodes/browser/transfer/claim", {
    method: "POST",
    headers: {
      authorization: "Bearer " + cred.browser,
      "content-type": "application/json",
    },
    body: JSON.stringify({ workflowId: initial.id, transferId: id }),
  });
  assert.equal(res.status, 409);
  console.log("PASS replay rejected");
}
