// Pure-Node checks for FR-029 speculative branches and FR-036 compatible-node
// checkpoint restore.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sealCheckpoint,
} from "../src/checkpoints.mjs";
import { Problem } from "../src/graph.mjs";
import {
  createSpeculativeRun,
  selectSpeculativeWinner,
  restoreOnCompatibleNode,
} from "../src/speculative.mjs";

const NOW = 1_700_000_000_000;
const KEY = new Uint8Array(32).fill(7);
const OTHER_KEY = new Uint8Array(32).fill(9);

function throwsProblem(fn, status, message) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof Problem, "expected a Problem");
    assert.equal(error.status, status);
    if (message) assert.match(error.message, message);
    return true;
  });
}

async function rejectsProblem(fn, status, message) {
  await assert.rejects(fn, (error) => {
    assert.ok(error instanceof Problem, "expected a Problem");
    assert.equal(error.status, status);
    if (message) assert.match(error.message, message);
    return true;
  });
}

const baseline = () => ({
  files: {
    "README.md": "hello",
    "src/app.js": { content: "export const a = 1;", mode: 0o644 },
    "src/nested/config.json": { env: "dev", list: [1, 2, 3] },
    ".env": "DB_PASSWORD=do-not-copy",
    ".ssh/id_ed25519": "private-key-material",
    ".sudoloco/identity.json": '{"device":"private"}',
  },
});

const checkpointOptions = (overrides = {}) => ({
  checkpointId: "ckpt-1",
  machineId: "machine-1",
  policyRevision: "rev-7",
  state: {
    files: {
      "src/app.js": "export const a = 1;",
      ".sudoloco/identity.json": '{"device":"old"}',
    },
    env: { HOME: "/home/guest", API_TOKEN: "tok-live" },
    sessionId: "session-old",
    identityId: "identity-old",
    sessions: ["session-old-2"],
    account: { sessionId: "nested-session", label: "safe" },
    credentials: { id: "cred-old", region: "eu" },
    tasks: [{ id: "task-1", title: "Inspect" }],
    taskIds: ["task-1", "task-2"],
    requirements: {
      arch: "x86_64",
      minCpuCores: 2,
      minMemoryMb: 1024,
    },
  },
  now: NOW,
  ...overrides,
});

const compatibleNode = (overrides = {}) => ({
  id: "node-2",
  enrolled: true,
  eligible: true,
  status: "available",
  arch: "x86_64",
  policyTags: [],
  lastSeen: NOW,
  resources: {
    cpuCores: 4,
    memoryMb: 4096,
    availableMemoryMb: 2048,
    gpus: [],
    operations: ["sha256"],
    arch: "x86_64",
  },
  resourcesExpiresAt: NOW + 60_000,
  ...overrides,
});

// ---------- FR-029: speculative branches ----------

test("FR-029 forks competing branches from one baseline with no early side effects", async () => {
  const source = baseline();
  const run = await createSpeculativeRun(source, {
    runId: "run-1",
    branches: ["a", "b"],
  });

  assert.equal(run.runId, "run-1");
  assert.equal(run.status, "open");
  assert.equal(run.selectedBranchId, null);
  assert.deepEqual([...run.branches.keys()], ["a", "b"]);
  assert.match(run.baselineDigest, /^[0-9a-f]{64}$/);

  const branchA = run.branch("a");
  const branchB = run.branch("b");
  assert.equal(branchA.status, "active");
  assert.equal(branchB.status, "active");
  assert.equal(branchA.sideEffectsEnabled, false);
  assert.equal(branchB.sideEffectsEnabled, false);
  assert.equal(branchA.workspace.baselineDigest, run.baselineDigest);
  assert.equal(branchB.workspace.baselineDigest, run.baselineDigest);
  assert.notEqual(branchA.workspace.files, branchB.workspace.files);

  // Inherited credentials/identity paths are stripped from both branches.
  for (const branch of [branchA, branchB]) {
    assert.equal(branch.workspace.files[".env"], undefined);
    assert.equal(branch.workspace.files[".ssh/id_ed25519"], undefined);
    assert.equal(branch.workspace.files[".sudoloco/identity.json"], undefined);
    assert.ok(branch.workspace.strippedPaths.includes(".env"));
  }

  // Branches edit and record results independently.
  branchA.writeFile("src/app.js", "export const a = 2;");
  branchB.writeFile("src/app.js", "export const a = 3;");
  branchA.recordResult("variant-a-result");
  branchB.recordResult({ ok: true, variant: "b" });
  assert.equal(branchA.workspace.files["src/app.js"], "export const a = 2;");
  assert.equal(branchB.workspace.files["src/app.js"], "export const a = 3;");
  assert.equal(source.files["src/app.js"].content, "export const a = 1;");
  assert.deepEqual(branchA.results, ["variant-a-result"]);
  assert.deepEqual(branchB.results, [{ ok: true, variant: "b" }]);

  // Neither branch may emit external side effects before selection.
  throwsProblem(
    () => branchA.emitSideEffect({ type: "push", ref: "main" }),
    409,
    /not selected/i,
  );
  throwsProblem(
    () => branchB.emitSideEffect({ type: "deploy" }),
    409,
    /not selected/i,
  );
  assert.deepEqual(branchA.sideEffects, []);
  assert.deepEqual(branchB.sideEffects, []);
  assert.deepEqual(run.sideEffects, []);
  assert.equal(run.status, "open");
});

test("FR-029 rejects invalid run and branch configuration", async () => {
  await assert.rejects(() =>
    createSpeculativeRun(baseline(), { runId: "", branches: ["a", "b"] }),
  );
  await assert.rejects(() =>
    createSpeculativeRun(baseline(), { runId: "run-1", branches: ["a"] }),
  );
  await assert.rejects(() =>
    createSpeculativeRun(baseline(), { runId: "run-1", branches: ["a", "a"] }),
  );
  await assert.rejects(() =>
    createSpeculativeRun(baseline(), { runId: "run-1", branches: ["a", ""] }),
  );
  await assert.rejects(() =>
    createSpeculativeRun({ "../escape": "x" }, { runId: "run-1" }),
  );
});

test("FR-029 rejects prototype-key paths in speculative writes and baselines", async () => {
  const run = await createSpeculativeRun(baseline(), { runId: "run-proto" });
  const branch = run.branch("a");
  for (const path of [
    "__proto__",
    "constructor",
    "prototype",
    "src/__proto__",
    "src/constructor",
  ]) {
    throwsProblem(() => branch.writeFile(path, { polluted: true }), 400, /path/i);
  }
  assert.equal(Object.hasOwn(branch.workspace.files, "__proto__"), false);
  assert.equal(Object.getPrototypeOf(branch.workspace.files), Object.prototype);
  assert.equal(branch.workspace.files.polluted, undefined);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  await assert.rejects(() =>
    createSpeculativeRun(
      { files: { ["__proto__"]: "x" } },
      { runId: "run-bad-baseline" },
    ),
  );
});

test("FR-029 selects a winner, retires losers and blocks all loser writes/side effects", async () => {
  const run = await createSpeculativeRun(baseline(), { runId: "run-1" });
  const branchA = run.branch("a");
  const branchB = run.branch("b");
  branchA.writeFile("src/app.js", "winner-content");
  branchB.writeFile("src/app.js", "loser-content");
  branchA.recordResult({ score: 0.9 });
  branchB.recordResult({ score: 0.4 });

  const loserFiles = branchB.workspace.files;
  const loserResults = branchB.results;

  // Unknown branches and invalid metadata fail without resolving the run.
  throwsProblem(
    () => selectSpeculativeWinner(run, "missing", { actor: "owner", at: NOW }),
    404,
    /unknown/i,
  );
  throwsProblem(
    () => selectSpeculativeWinner(run, "a", { actor: "", at: NOW }),
    400,
  );
  throwsProblem(
    () => selectSpeculativeWinner(run, "a", { actor: "owner", at: -1 }),
    400,
  );
  assert.equal(run.status, "open");
  assert.equal(branchA.status, "active");
  assert.equal(branchB.status, "active");

  const selected = selectSpeculativeWinner(run, "a", {
    actor: "owner",
    at: NOW + 100,
  });
  assert.deepEqual(selected, {
    winner: "a",
    retired: ["b"],
    baselineDigest: run.baselineDigest,
  });
  assert.equal(selected.baselineDigest, branchA.workspace.baselineDigest);

  assert.equal(run.status, "selected");
  assert.equal(run.selectedBranchId, "a");
  assert.equal(run.selectedAt, NOW + 100);
  assert.equal(run.selectedBy, "owner");
  assert.equal(branchA.status, "selected");
  assert.equal(branchA.sideEffectsEnabled, true);
  assert.equal(branchB.status, "retired");
  assert.equal(branchB.sideEffectsEnabled, false);
  assert.equal(branchB.retiredAt, NOW + 100);

  // Loser mutable state is cleared in place.
  assert.deepEqual(branchB.workspace.files, {});
  assert.deepEqual(Object.keys(loserFiles), []);
  assert.deepEqual(branchB.results, []);
  assert.deepEqual(loserResults, []);
  assert.equal(branchB.result, undefined);
  assert.deepEqual(branchB.sideEffects, []);

  // Loser can no longer write, record results or cause side effects.
  throwsProblem(
    () => branchB.writeFile("src/app.js", "after-retire"),
    409,
    /retired/i,
  );
  throwsProblem(() => branchB.recordResult("late"), 409, /retired/i);
  throwsProblem(
    () => branchB.emitSideEffect({ type: "deploy" }),
    409,
    /not selected/i,
  );
  throwsProblem(
    () => run.emitSideEffect("b", { type: "deploy" }),
    409,
    /not selected/i,
  );
  assert.deepEqual(branchB.workspace.files, {});
  assert.deepEqual(run.sideEffects, []);

  // A second winner selection is rejected and cannot resurrect the loser.
  throwsProblem(
    () => selectSpeculativeWinner(run, "b", { actor: "owner", at: NOW + 200 }),
    409,
    /already resolved/i,
  );
  assert.equal(run.selectedBranchId, "a");
  assert.equal(branchB.status, "retired");

  // Only the selected winner may emit side effects.
  branchA.writeFile("src/app.js", "winner-after-select");
  assert.equal(branchA.workspace.files["src/app.js"], "winner-after-select");
  const effect = branchA.emitSideEffect({ type: "push", ref: "main" });
  assert.deepEqual(effect, { type: "push", ref: "main" });
  assert.deepEqual(branchA.sideEffects, [{ type: "push", ref: "main" }]);
  assert.deepEqual(run.sideEffects, [
    { branchId: "a", effect: { type: "push", ref: "main" } },
  ]);
});

// ---------- FR-036: compatible-node restore ----------

test("FR-036 restores on a compatible node with a fresh rotated identity", async () => {
  const sealed = await sealCheckpoint(KEY, checkpointOptions());

  const first = await restoreOnCompatibleNode(KEY, sealed, {
    targetNode: compatibleNode(),
    expectedPolicyRevision: "rev-7",
    executedTaskIds: new Set(["unrelated-task"]),
    now: NOW + 5_000,
  });

  assert.equal(first.checkpointId, "ckpt-1");
  assert.equal(first.sourceMachineId, "machine-1");
  assert.equal(first.targetNodeId, "node-2");
  assert.equal(first.policyRevision, "rev-7");
  assert.equal(first.restoredAt, NOW + 5_000);
  assert.match(
    first.restoredSessionId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  assert.notEqual(first.restoredSessionId, "session-old");
  assert.equal(first.state.sessionId, first.restoredSessionId);
  assert.equal(first.state.account.label, "safe");
  assert.equal(first.state.env.HOME, "/home/guest");
  assert.equal(first.state.files["src/app.js"], "export const a = 1;");

  // Prior identity/session/credential/secret material is stripped.
  for (const key of [
    "sessionId",
    "identityId",
    "sessions",
    "account.sessionId",
    "files..sudoloco/identity.json",
  ]) {
    assert.ok(first.strippedIdentityKeys.includes(key), key);
  }
  const restoredText = JSON.stringify(first.state);
  for (const secret of [
    "session-old",
    "identity-old",
    "nested-session",
    "cred-old",
    "tok-live",
  ]) {
    assert.equal(restoredText.includes(secret), false, secret);
  }
  assert.equal(first.state.env.API_TOKEN, undefined);
  assert.equal(first.state.credentials, undefined);
  assert.ok(first.strippedKeys.includes("credentials"));
  assert.ok(first.strippedKeys.includes("env.API_TOKEN"));

  // Restoring again yields a different fresh session identity.
  const second = await restoreOnCompatibleNode(KEY, sealed, {
    targetNode: compatibleNode({ id: "node-3", arch: "amd64" }),
    expectedPolicyRevision: "rev-7",
    executedTaskIds: new Set(),
    sourceMachineId: "machine-1",
    now: NOW + 6_000,
  });
  assert.notEqual(second.restoredSessionId, first.restoredSessionId);
  assert.notEqual(second.restoredSessionId, "session-old");
  assert.equal(second.targetNodeId, "node-3");

  // Explicit source machine must match the sealed binding.
  await assert.rejects(() =>
    restoreOnCompatibleNode(KEY, sealed, {
      targetNode: compatibleNode(),
      expectedPolicyRevision: "rev-7",
      sourceMachineId: "machine-other",
      now: NOW + 5_000,
    }),
  );
  await assert.rejects(() =>
    restoreOnCompatibleNode(OTHER_KEY, sealed, {
      targetNode: compatibleNode(),
      expectedPolicyRevision: "rev-7",
      now: NOW + 5_000,
    }),
  );
  await assert.rejects(() =>
    restoreOnCompatibleNode(KEY, sealed, {
      targetNode: compatibleNode(),
      expectedPolicyRevision: "rev-8",
      now: NOW + 5_000,
    }),
  );
});

test("FR-036 rejects incompatible or unavailable target nodes", async () => {
  const sealed = await sealCheckpoint(KEY, checkpointOptions());
  const restore = (targetNode, extra = {}) =>
    restoreOnCompatibleNode(KEY, sealed, {
      targetNode,
      expectedPolicyRevision: "rev-7",
      now: NOW + 5_000,
      ...extra,
    });

  const cases = [
    [
      compatibleNode({ id: "node-offline", status: "offline" }),
      409,
      /not available/i,
    ],
    [
      compatibleNode({ id: "node-stale", status: "stale" }),
      409,
      /not available/i,
    ],
    [
      compatibleNode({ id: "node-revoked", status: "revoked" }),
      409,
      /not available/i,
    ],
    [
      compatibleNode({ id: "node-unknown-enrollment", enrolled: false }),
      409,
      /not enrolled/i,
    ],
    [
      compatibleNode({ id: "node-expired", resourcesExpiresAt: NOW }),
      409,
      /stale/i,
    ],
    [
      compatibleNode({ id: "node-arch", arch: "arm64", resources: {
        cpuCores: 8,
        memoryMb: 8192,
        availableMemoryMb: 8192,
        arch: "arm64",
      } }),
      409,
      /architecture/i,
    ],
    [
      compatibleNode({
        id: "node-cpu",
        resources: {
          cpuCores: 1,
          memoryMb: 4096,
          availableMemoryMb: 4096,
          arch: "x86_64",
        },
      }),
      409,
      /CPU/i,
    ],
    [
      compatibleNode({
        id: "node-memory",
        resources: {
          cpuCores: 8,
          memoryMb: 512,
          availableMemoryMb: 512,
          arch: "x86_64",
        },
      }),
      409,
      /memory/i,
    ],
    [
      compatibleNode({ id: "node-no-resources", resources: null }),
      409,
      /resources/i,
    ],
    [null, 400, /target node/i],
  ];

  for (const [node, status, message] of cases) {
    await rejectsProblem(() => restore(node), status, message);
  }

  // Tampered checkpoint still fails closed on a compatible node.
  const tampered = {
    ...sealed,
    ciphertext: sealed.ciphertext.slice(0, -4) + "AAAA",
  };
  await assert.rejects(() =>
    restoreOnCompatibleNode(KEY, tampered, {
      targetNode: compatibleNode(),
      expectedPolicyRevision: "rev-7",
      now: NOW + 5_000,
    }),
  );
});

test("FR-036 fences duplicate work already executed on the target node", async () => {
  const sealed = await sealCheckpoint(KEY, checkpointOptions());
  const options = (executedTaskIds, extra = {}) => ({
    targetNode: compatibleNode(),
    expectedPolicyRevision: "rev-7",
    executedTaskIds,
    now: NOW + 5_000,
    ...extra,
  });

  // Any checkpoint taskId present in executedTaskIds blocks restore.
  await rejectsProblem(
    () =>
      restoreOnCompatibleNode(
        KEY,
        sealed,
        options(new Set(["task-other", "task-2"])),
      ),
    409,
    /task-2/,
  );
  await rejectsProblem(
    () => restoreOnCompatibleNode(KEY, sealed, options(["task-1"])),
    409,
    /task-1/,
  );
  await rejectsProblem(
    () =>
      restoreOnCompatibleNode(
        KEY,
        sealed,
        options(new Set(["task-1"]), { taskId: "task-1" }),
      ),
    409,
    /task-1/,
  );
  await rejectsProblem(
    () =>
      restoreOnCompatibleNode(
        KEY,
        sealed,
        options(new Set(), { taskId: "task-1", now: -1 }),
      ),
    400,
  );

  // Invalid executedTaskIds shape fails closed.
  await rejectsProblem(
    () => restoreOnCompatibleNode(KEY, sealed, options("task-1")),
    400,
    /executed task/i,
  );
  await rejectsProblem(
    () => restoreOnCompatibleNode(KEY, sealed, options(new Set([""]))),
    400,
    /executed task/i,
  );

  // No overlap lets the restore proceed and reports fenced checkpoint task IDs.
  const restored = await restoreOnCompatibleNode(
    KEY,
    sealed,
    options(new Set(["task-other"]), { taskId: "task-new" }),
  );
  assert.deepEqual(restored.taskIds, ["task-1", "task-2"]);
  assert.equal(restored.state.sessionId, restored.restoredSessionId);
});
