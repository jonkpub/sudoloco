// Repeat the non-provisioning part of the hosted preview. The user makes all
// decisions on the PWA. Never pass owner or reviewer keys to an executor.
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const url = "https://sudoloco-mesh-preview.newbpwn.workers.dev";
const home = homedir();
const dir = mkdtempSync(join(tmpdir(), "sudoloco-proof-"));
const script = (name) =>
  fileURLToPath(
    new URL("../../../scripts/mesh/" + name + ".py", import.meta.url),
  );
const proof = fileURLToPath(new URL("prove.mjs", import.meta.url));
const payload = "SudoLoco release proof 2026-12-16";
const sha256 = createHash("sha256").update(payload).digest("hex");
const data = Buffer.from(payload);
const common = { PATH: process.env.PATH, HOME: home, LANG: "en_US.UTF-8" };
const invoke = (cmd, args, env = {}) =>
  execFileSync(cmd, args, {
    env: { ...common, ...env },
    encoding: "utf8",
    cwd: dir,
    timeout: 160000,
  });
const nodes = ["edge", "edge2", "edge3", "mac", "browser"];
const agent = process.argv[2] || "opencode-codex";
assert(
  ["opencode-codex", "codex"].includes(agent),
  "Use a configured subscription planner",
);
console.log("Planning a five-node SHA-256 check with", agent);
const plan = JSON.parse(
  invoke("python3", [
    script("mesh"),
    "plan",
    "--agent",
    agent,
    "--nodes",
    nodes.join(","),
    "--objective",
    "Verify public release bytes independently. Compute an edge baseline then check it in parallel on each remaining node.",
    "--input",
    payload,
  ]),
);
assert.deepEqual(plan.tasks.map((t) => t.node).sort(), [...nodes].sort());
for (const t of plan.tasks)
  assert(
    t.input === payload &&
      t.operation === "sha256" &&
      (t.approval || t.node === "edge"),
  );
const config = parseEnv(
  readFileSync(join(home, ".config/sudoloco/mesh-preview/preview.env"), "utf8"),
);
const keys = JSON.parse(config.MESH_NODES);
const endpoint = (node) => ({ MESH_URL: url, MESH_NODE_SECRET: keys[node] });
async function api(route, body) {
  const r = await fetch(url + "/v1/workflows" + route, {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + config.MESH_OWNER,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw Error("Coordinator HTTP " + r.status);
  return r.json();
}
const first = await api("", plan);
const path = "/" + first.id;
console.log(
  "Workflow",
  first.id,
  "\nReview each task on",
  url + "/app/?tasks=1",
);
let revision = -1;
async function wait(check, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const w = await api(path);
    if (w.revision !== revision) {
      revision = w.revision;
      console.log(
        "Revision",
        revision,
        w.tasks.map((t) => t.id + " " + t.status).join(" · "),
      );
    }
    if (check(w)) return w;
    await new Promise((r) => setTimeout(r, 4000));
  }
  throw Error("Waiting deadline reached. Inspect the workflow in Tasks.");
}
try {
  await wait((w) => {
    for (const t of w.tasks) {
      if (
        ["denied", "cancelled", "expired", "disconnected", "failed"].includes(
          t.status,
        )
      )
        throw Error(t.id + " " + t.status);
      assert(t.input === payload && t.operation === "sha256");
      if (t.status === "completed") assert.equal(t.output, sha256);
    }
    const queued = w.tasks.find(
      (t) => t.status === "queued" && ["mac", "browser"].includes(t.node),
    );
    if (queued?.node === "mac")
      invoke(
        "python3",
        [
          script("mesh"),
          "run",
          "--workflow",
          first.id,
          "--node",
          "mac",
          "--once",
          "--expect-sha256",
          sha256,
        ],
        endpoint("mac"),
      );
    if (queued?.node === "browser")
      console.log(
        invoke(process.execPath, [proof], {
          ...endpoint("browser"),
          MESH_WORKFLOW: first.id,
        }),
      );
    return w.status === "completed";
  }, 600000);
  const meta = {
    source: "mac",
    destination: "browser",
    taskId: "mac",
    bytes: data.length,
    sha256,
  };
  const { transfer } = await api(path + "/transfers", { ...meta, revision });
  console.log("Review the Mac → browser transfer within five minutes.");
  await wait((w) => {
    const t = w.transfers.find((x) => x.id === transfer.id);
    if (t.status !== "approval" && t.status !== "approved")
      throw Error("Transfer " + t.status);
    return t.status === "approved";
  }, 300000);
  writeFileSync(join(dir, "release.txt"), data, { flag: "wx", mode: 0o600 });
  invoke(
    "python3",
    [
      script("transfer"),
      "send",
      "--node",
      "mac",
      "--peer",
      "browser",
      "--task",
      "mac",
      "--file",
      "release.txt",
      "--workflow",
      first.id,
      "--transfer",
      transfer.id,
      "--sha256",
      sha256,
      "--bytes",
      String(data.length),
    ],
    endpoint("mac"),
  );
  console.log(
    invoke(process.execPath, [proof], {
      ...endpoint("browser"),
      MESH_WORKFLOW: first.id,
      MESH_TRANSFER: JSON.stringify({ ...meta, transferId: transfer.id }),
    }),
  );
  const done = await api(path);
  assert.equal(
    done.transfers.find((t) => t.id === transfer.id).status,
    "consumed",
  );
  console.log("Complete. All digests match. Transfer consumed.");
} catch (e) {
  const w = await api(path);
  const tx = w.transfers?.find((t) =>
    ["approval", "approved", "offered", "ready", "claimed"].includes(t.status),
  );
  if (tx)
    await api(path + "/transfers/" + tx.id + "/revoke", {
      revision: w.revision,
    });
  else if (
    w.tasks.some((t) =>
      ["waiting", "approval", "queued", "running"].includes(t.status),
    )
  )
    await api(path + "/cancel", { revision: w.revision });
  throw e;
}
