// FR-029: run speculative branches in parallel from one shared baseline.
// FR-036: restore encrypted checkpoints on compatible nodes with fresh
// identities and duplicate-work fencing.
import {
  forkWorkspace,
  openCheckpoint,
} from "./checkpoints.mjs";
import { Problem, check } from "./graph.mjs";

const UNSAFE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u;
const IDENTITY_FIELD = /(session|credential|identity)/i;
const TASK_ID_FIELDS = new Set([
  "taskId",
  "taskIds",
  "tasks",
  "executedTaskIds",
  "executedTasks",
  "completedTaskIds",
  "claimedTaskIds",
]);

const plainObject = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function nonEmptyText(value, max = 256) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= max &&
    !UNSAFE.test(value)
  );
}

function text(value, max, message) {
  check(nonEmptyText(value, max), 400, message);
  return value;
}

function cloneValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (value instanceof Date) return new Date(value.getTime());
  if (!plainObject(value)) return structuredClone(value);
  const out = {};
  for (const key of Object.keys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype")
      continue;
    out[key] = cloneValue(value[key]);
  }
  return out;
}

function normalizeRelativePath(value) {
  check(nonEmptyText(value, 1024), 400, "Invalid branch path");
  check(!value.includes("\\") && !value.startsWith("/"), 400, "Invalid branch path");
  const segments = [];
  for (const part of value.split("/")) {
    if (part === "" || part === ".") continue;
    check(part !== "..", 400, "Invalid branch path");
    check(
      part !== "__proto__" && part !== "constructor" && part !== "prototype",
      400,
      "Invalid branch path",
    );
    segments.push(part);
  }
  check(segments.length > 0, 400, "Invalid branch path");
  return segments.join("/");
}

// ---------- FR-029: speculative branches ----------

// Fork the shared baseline into independent writable branches. Branches may
// read/write their own workspace and record results, but cannot emit side
// effects until one is selected as the winner.
export async function createSpeculativeRun(
  baseline,
  { runId, branches = ["a", "b"] } = {},
) {
  text(runId, 128, "Invalid speculative run ID");
  check(
    Array.isArray(branches) && branches.length >= 2 && branches.length <= 16,
    400,
    "Expected at least two speculative branches",
  );
  const branchIds = [];
  const seen = new Set();
  for (const id of branches) {
    text(id, 48, "Invalid speculative branch ID");
    check(!seen.has(id), 400, "Duplicate speculative branch ID");
    seen.add(id);
    branchIds.push(id);
  }

  const forks = await Promise.all(
    branchIds.map((id) =>
      forkWorkspace(baseline, {
        forkId: `speculative:${runId}:${id}`,
        ownerTaskId: `speculative-task:${id}`,
      }),
    ),
  );
  const baselineDigest = forks[0].baselineDigest;
  for (const fork of forks) {
    check(
      fork.baselineDigest === baselineDigest,
      409,
      "Speculative baseline mismatch",
    );
  }

  const run = {
    runId,
    baselineDigest,
    status: "open",
    selectedBranchId: null,
    selectedAt: null,
    selectedBy: null,
    branches: new Map(),
    sideEffects: [],
    branch(id) {
      return run.branches.get(id) ?? null;
    },
    recordResult(branchId, value) {
      return getBranch(run, branchId).recordResult(value);
    },
    emitSideEffect(branchId, effect) {
      return getBranch(run, branchId).emitSideEffect(effect);
    },
  };

  branchIds.forEach((id, index) => {
    const fork = forks[index];
    const record = {
      id,
      status: "active",
      forkId: fork.forkId,
      ownerTaskId: fork.ownerTaskId,
      workspace: fork,
      results: [],
      result: undefined,
      sideEffectsEnabled: false,
      sideEffects: [],
      writeFile(path, content) {
        check(
          record.status === "active" || record.status === "selected",
          409,
          "Speculative branch is retired",
        );
        const normalized = normalizeRelativePath(path);
        record.workspace.files[normalized] = cloneValue(content);
        return normalized;
      },
      recordResult(value) {
        check(
          record.status === "active" || record.status === "selected",
          409,
          "Speculative branch is retired",
        );
        check(value !== undefined, 400, "Missing branch result");
        const stored = cloneValue(value);
        record.results.push(stored);
        record.result = stored;
        return stored;
      },
      emitSideEffect(effect) {
        check(effect !== undefined, 400, "Missing side effect");
        check(
          run.status === "selected" &&
            run.selectedBranchId === record.id &&
            record.status === "selected" &&
            record.sideEffectsEnabled === true,
          409,
          "Branch is not selected for side effects",
        );
        const stored = cloneValue(effect);
        record.sideEffects.push(stored);
        run.sideEffects.push({ branchId: record.id, effect: stored });
        return stored;
      },
    };
    run.branches.set(id, record);
  });

  return run;
}

function getBranch(run, branchId) {
  check(
    run && typeof run === "object" && run.branches instanceof Map,
    400,
    "Invalid speculative run",
  );
  check(nonEmptyText(branchId, 48), 400, "Invalid speculative branch ID");
  const branch = run.branches.get(branchId);
  check(branch, 404, "Unknown speculative branch");
  return branch;
}

function clearRetiredState(branch) {
  const files = branch.workspace?.files;
  if (plainObject(files)) {
    for (const key of Object.keys(files)) delete files[key];
  }
  if (branch.workspace) branch.workspace.files = Object.freeze({});

  if (Array.isArray(branch.results)) branch.results.length = 0;
  branch.results = Object.freeze([]);
  branch.result = undefined;

  if (Array.isArray(branch.sideEffects)) branch.sideEffects.length = 0;
  branch.sideEffects = Object.freeze([]);
}

// Select exactly one branch. Every other branch is retired, its mutable state
// is cleared, and further writes, results or side effects are rejected.
export function selectSpeculativeWinner(
  run,
  winnerBranchId,
  { actor, at } = {},
) {
  check(
    run && typeof run === "object" && run.branches instanceof Map,
    400,
    "Invalid speculative run",
  );
  check(run.status === "open", 409, "Speculative run already resolved");
  check(nonEmptyText(actor, 80), 400, "Invalid selection actor");
  check(
    Number.isSafeInteger(at) && at >= 0,
    400,
    "Invalid selection time",
  );
  text(winnerBranchId, 48, "Invalid speculative branch ID");
  const winner = getBranch(run, winnerBranchId);
  check(winner.status === "active", 409, "Speculative branch is not active");

  const retired = [];
  for (const branch of run.branches.values()) {
    if (branch.id === winner.id) continue;
    branch.status = "retired";
    branch.retiredAt = at;
    branch.retiredBy = actor;
    branch.sideEffectsEnabled = false;
    clearRetiredState(branch);
    retired.push(branch.id);
  }

  winner.status = "selected";
  winner.sideEffectsEnabled = true;
  winner.selectedAt = at;
  winner.selectedBy = actor;
  run.status = "selected";
  run.selectedBranchId = winner.id;
  run.selectedAt = at;
  run.selectedBy = actor;

  return {
    winner: winner.id,
    retired,
    baselineDigest: run.baselineDigest,
  };
}

// ---------- FR-036: compatible-node restore ----------

function firstRequirement(state, names) {
  const containers = [
    state.requirements,
    state.nodeRequirements,
    state.compatibility,
    plainObject(state.compatibility) ? state.compatibility?.requirements : null,
    state,
  ];
  for (const container of containers) {
    if (!plainObject(container)) continue;
    for (const name of names) {
      if (own(container, name) && container[name] !== undefined)
        return container[name];
    }
  }
  return undefined;
}

function normalizeArch(value) {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  if (lower === "x86_64" || lower === "amd64" || lower === "x64")
    return "x86_64";
  if (lower === "aarch64" || lower === "arm64") return "arm64";
  if (lower === "armv7l" || lower === "armhf") return "arm";
  return lower;
}

function checkpointRequirements(state) {
  const arch = firstRequirement(state, ["arch", "architecture"]);
  if (arch !== undefined && !nonEmptyText(arch, 64))
    throw new Problem(400, "Invalid checkpoint architecture requirement");
  const minCpuCores = firstRequirement(state, ["minCpuCores"]);
  if (
    minCpuCores !== undefined &&
    !(
      typeof minCpuCores === "number" &&
      Number.isFinite(minCpuCores) &&
      minCpuCores >= 0 &&
      minCpuCores <= 1024
    )
  )
    throw new Problem(400, "Invalid checkpoint CPU requirement");
  const minMemoryMb = firstRequirement(state, ["minMemoryMb"]);
  if (
    minMemoryMb !== undefined &&
    !(Number.isSafeInteger(minMemoryMb) && minMemoryMb >= 0)
  )
    throw new Problem(400, "Invalid checkpoint memory requirement");
  return {
    arch: arch === undefined ? null : normalizeArch(arch),
    minCpuCores: minCpuCores ?? 0,
    minMemoryMb: minMemoryMb ?? 0,
  };
}

function verifyCompatibleNode(targetNode, requirements, now) {
  check(plainObject(targetNode), 400, "Invalid target node");
  check(nonEmptyText(targetNode.id, 128), 400, "Invalid target node ID");
  check(targetNode.enrolled === true, 409, "Target node is not enrolled");
  check(targetNode.status === "available", 409, "Target node is not available");
  check(targetNode.eligible !== false, 409, "Target node is not eligible");
  check(targetNode.stale !== true, 409, "Target node resources are stale");
  if (
    targetNode.resourcesExpiresAt !== undefined &&
    targetNode.resourcesExpiresAt !== null
  ) {
    check(
      typeof targetNode.resourcesExpiresAt === "number" &&
        targetNode.resourcesExpiresAt > now,
      409,
      "Target node resources are stale",
    );
  }

  if (requirements.arch !== null) {
    const resources = plainObject(targetNode.resources)
      ? targetNode.resources
      : {};
    const nodeArch =
      targetNode.arch ??
      targetNode.architecture ??
      targetNode.cpuArch ??
      resources.arch ??
      resources.architecture ??
      resources.cpuArch;
    check(
      normalizeArch(nodeArch) === requirements.arch,
      409,
      "Target node architecture mismatch",
    );
  }

  if (requirements.minCpuCores > 0 || requirements.minMemoryMb > 0) {
    const resources = targetNode.resources;
    check(plainObject(resources), 409, "Target node missing resources");
    if (requirements.minCpuCores > 0) {
      check(
        typeof resources.cpuCores === "number" &&
          Number.isFinite(resources.cpuCores) &&
          resources.cpuCores >= requirements.minCpuCores,
        409,
        "Target node has insufficient CPU",
      );
    }
    if (requirements.minMemoryMb > 0) {
      const memoryMb = resources.availableMemoryMb ?? resources.memoryMb;
      check(
        typeof memoryMb === "number" &&
          Number.isFinite(memoryMb) &&
          memoryMb >= requirements.minMemoryMb,
        409,
        "Target node has insufficient memory",
      );
    }
  }
}

function taskIdSet(value) {
  if (value === undefined) return new Set();
  if (value instanceof Set) {
    for (const id of value) {
      check(nonEmptyText(id, 128), 400, "Invalid executed task ID");
    }
    return new Set(value);
  }
  if (Array.isArray(value)) {
    const out = new Set();
    for (const id of value) {
      check(nonEmptyText(id, 128), 400, "Invalid executed task ID");
      out.add(id);
    }
    return out;
  }
  throw new Problem(400, "Invalid executed task IDs");
}

function addTaskId(out, value) {
  if (typeof value === "string" && value.length > 0) out.add(value);
}

function collectFromTasks(out, value) {
  if (typeof value === "string") {
    addTaskId(out, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") addTaskId(out, item);
      else if (plainObject(item)) {
        addTaskId(out, item.id);
        addTaskId(out, item.taskId);
      }
    }
    return;
  }
  if (value instanceof Set) {
    collectFromTasks(out, [...value]);
    return;
  }
  if (plainObject(value)) {
    addTaskId(out, value.id);
    addTaskId(out, value.taskId);
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "boolean" && item === true) addTaskId(out, key);
    }
  }
}

function collectTaskIds(value, out = new Set(), seen = new Set()) {
  if (value === null || typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (const item of value) collectTaskIds(item, out, seen);
      return out;
    }
    if (!plainObject(value)) return out;
    for (const [key, item] of Object.entries(value)) {
      if (TASK_ID_FIELDS.has(key)) {
        if (key === "taskId") addTaskId(out, item);
        else collectFromTasks(out, item);
      }
      if (key === "files") continue;
      if (item !== null && typeof item === "object")
        collectTaskIds(item, out, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function collectSessionStrings(value, out = new Set(), seen = new Set()) {
  if (value === null || typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (const item of value) collectSessionStrings(item, out, seen);
      return out;
    }
    if (!plainObject(value)) return out;
    for (const [key, item] of Object.entries(value)) {
      if (IDENTITY_FIELD.test(key)) {
        if (typeof item === "string") out.add(item);
        else if (Array.isArray(item)) {
          for (const entry of item)
            if (typeof entry === "string") out.add(entry);
        }
      }
      if (item !== null && typeof item === "object")
        collectSessionStrings(item, out, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function isIdentityFilePath(path) {
  const lower = path.toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1];
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (segments.includes(".ssh")) return true;
  if (
    base.startsWith("id_ed25519") ||
    base.startsWith("id_rsa") ||
    base.startsWith("id_ecdsa") ||
    base.startsWith("id_dsa")
  )
    return true;
  if (base === ".netrc" || base === ".git-credentials") return true;
  if (base.endsWith(".pem") || base.endsWith(".key")) return true;
  if (base.includes("token") || base.includes("secret")) return true;
  if (lower.includes(".sudoloco/identity")) return true;
  return segments.includes("session") || segments.includes("credential");
}

function stripIdentityFields(value, path, stripped, seen) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) throw new Problem(400, "Cyclic checkpoint state");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item, index) =>
        stripIdentityFields(item, `${path}[${index}]`, stripped, seen),
      );
    }
    if (value instanceof Uint8Array) return new Uint8Array(value);
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (value instanceof Date) return new Date(value.getTime());
    if (!plainObject(value))
      throw new Problem(400, "Unsupported checkpoint state value");
    const out = {};
    const fileMap = path === "files";
    for (const key of Object.keys(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        throw new Problem(400, "Invalid checkpoint state key");
      const itemPath = path ? `${path}.${key}` : key;
      if (fileMap ? isIdentityFilePath(key) : IDENTITY_FIELD.test(key)) {
        stripped.push(itemPath);
        continue;
      }
      out[key] = stripIdentityFields(value[key], itemPath, stripped, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

// Restore a sealed checkpoint onto a compatible available node. The encrypted
// envelope stays bound to its source machine and policy revision; the restored
// session receives a fresh identity and prior session/credential IDs are
// removed. Any task already executed on the target fences the restore.
export async function restoreOnCompatibleNode(
  keyBytes,
  sealedCheckpoint,
  {
    targetNode,
    expectedPolicyRevision,
    executedTaskIds = new Set(),
    sourceMachineId,
    taskId,
    now = Date.now(),
  } = {},
) {
  check(
    plainObject(sealedCheckpoint),
    400,
    "Invalid sealed checkpoint",
  );
  check(Number.isSafeInteger(now) && now >= 0, 400, "Invalid restore time");
  check(
    plainObject(targetNode),
    400,
    "Invalid target node",
  );
  const executed = taskIdSet(executedTaskIds);
  if (taskId !== undefined) {
    check(nonEmptyText(taskId, 128), 400, "Invalid task ID");
    check(
      !executed.has(taskId),
      409,
      `Task ${taskId} was already executed on the target node`,
    );
  }

  // Verify the target node before opening any checkpoint state.
  const expectedMachineId =
    sourceMachineId === undefined ? sealedCheckpoint.machineId : sourceMachineId;
  check(nonEmptyText(expectedMachineId, 256), 400, "Invalid source machine ID");
  verifyCompatibleNode(
    targetNode,
    checkpointRequirements(sealedCheckpoint.state ?? {}),
    now,
  );

  const opened = await openCheckpoint(keyBytes, sealedCheckpoint, {
    expectedMachineId,
    expectedPolicyRevision,
  });
  check(
    plainObject(opened.state),
    400,
    "Invalid checkpoint state",
  );

  const requirements = checkpointRequirements(opened.state);
  // Re-check after decryption in case the envelope hid a requirement.
  verifyCompatibleNode(targetNode, requirements, now);

  const taskIds = collectTaskIds(opened.state);
  for (const id of taskIds) {
    check(
      !executed.has(id),
      409,
      `Task ${id} was already executed on the target node`,
    );
  }

  const previousSessionIds = collectSessionStrings(opened.state);
  let restoredSessionId = crypto.randomUUID();
  while (previousSessionIds.has(restoredSessionId)) {
    restoredSessionId = crypto.randomUUID();
  }

  const strippedIdentityKeys = [];
  const state = stripIdentityFields(
    opened.state,
    "",
    strippedIdentityKeys,
    new Set(),
  );
  state.sessionId = restoredSessionId;

  return {
    checkpointId: opened.checkpointId,
    sourceMachineId: opened.machineId,
    targetNodeId: targetNode.id,
    policyRevision: opened.policyRevision,
    restoredAt: now,
    restoredSessionId,
    state,
    strippedIdentityKeys: strippedIdentityKeys.sort(),
    strippedKeys: [...opened.strippedKeys],
    taskIds: [...taskIds].sort(),
  };
}
