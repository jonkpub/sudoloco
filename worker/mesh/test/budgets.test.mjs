// Exercise workflow spending and resource budgets (FR-027) and budget-aware
// GPU node selection (FR-028).
import test from "node:test";
import assert from "node:assert/strict";
import {
  approveBudgetIncrease,
  checkAllocation,
  createBudgetLedger,
  recordSpend,
  selectGpuNodeWithBudget,
} from "../src/budgets.mjs";

const NOW = 1_750_000_000_000;

function ledger(overrides = {}) {
  return createBudgetLedger({
    workflowId: "wf-budget",
    maxSpend: 10,
    maxTasks: 4,
    maxCpuMinutes: 10,
    ...overrides,
  });
}

function enrolledNode(id, overrides = {}) {
  const {
    costTier = 0,
    policyTags = ["trusted"],
    locality = "home-lan",
    gpus = [],
    operations = ["infer", "sha256"],
    cpuCores = 8,
    memoryMb = 16_384,
    availableMemoryMb = 8_192,
    expiresAt = NOW + 60_000,
    lastSeen = NOW,
  } = overrides;
  return {
    id,
    enrolled: true,
    status: "available",
    eligible: true,
    lastSeen,
    costTier,
    policyTags,
    locality,
    resourcesExpiresAt: expiresAt,
    resources: {
      cpuCores,
      memoryMb,
      availableMemoryMb,
      gpus,
      operations,
    },
  };
}

const freeGpu = () =>
  enrolledNode("local-gpu", {
    gpus: [{ name: "RTX 4090", memoryMb: 24_576 }],
  });

const paidGpu = (overrides = {}) =>
  enrolledNode("cloud-gpu", {
    costTier: 5,
    locality: "us-east",
    gpus: [{ name: "L40S", memoryMb: 49_152 }],
    ...overrides,
  });

test("FR-027: ledger creation validates caps, defaults limits and starts empty", () => {
  const created = createBudgetLedger({
    workflowId: "wf-defaults",
    maxSpend: 25,
  });
  assert.equal(created.workflowId, "wf-defaults");
  assert.equal(created.maxSpend, 25);
  assert.equal(created.maxTasks, 32);
  assert.equal(created.maxCpuMinutes, 60);
  assert.equal(created.allowPaidFallback, false);
  assert.equal(created.spent, 0);
  assert.equal(created.cpuMinutes, 0);
  assert.equal(created.revision, 0);
  assert.deepEqual(created.tasks, []);
  assert.deepEqual(created.approvals, []);

  assert.throws(() => createBudgetLedger({ workflowId: "", maxSpend: 1 }), (e) => e.status === 400);
  assert.throws(() => createBudgetLedger({ workflowId: "wf", maxSpend: -1 }), (e) => e.status === 400);
  assert.throws(
    () => createBudgetLedger({ workflowId: "wf", maxSpend: 1, allowPaidFallback: "yes" }),
    (e) => e.status === 400,
  );
  assert.throws(
    () => createBudgetLedger({ workflowId: "wf", maxSpend: 1, maxTasks: 0 }),
    (e) => e.status === 400,
  );
});

test("FR-027: checkAllocation allows within budget and blocks over-budget spend, CPU and task caps", () => {
  const l = ledger({ maxSpend: 10, maxCpuMinutes: 5, maxTasks: 2 });

  assert.deepEqual(
    checkAllocation(l, { estimatedSpend: 4, estimatedCpuMinutes: 2, node: freeGpu() }),
    { allowed: true, reason: "allowed", requiresApproval: false },
  );
  // Allocation checks are pure and do not reserve budget.
  assert.equal(l.spent, 0);
  assert.equal(l.cpuMinutes, 0);
  assert.equal(l.tasks.length, 0);

  assert.deepEqual(
    checkAllocation(l, { estimatedSpend: 10.01, estimatedCpuMinutes: 0, node: freeGpu() }),
    { allowed: false, reason: "budget_exceeded", requiresApproval: true },
  );
  assert.deepEqual(
    checkAllocation(l, { estimatedSpend: 1, estimatedCpuMinutes: 8, node: freeGpu() }),
    { allowed: false, reason: "cpu_budget_exceeded", requiresApproval: true },
  );

  recordSpend(l, { taskId: "t1", spend: 6, cpuMinutes: 2, at: NOW });
  recordSpend(l, { taskId: "t2", spend: 4, cpuMinutes: 3, at: NOW + 1 });
  assert.equal(l.spent, 10);
  assert.equal(l.cpuMinutes, 5);

  const taskBlocked = checkAllocation(l, {
    estimatedSpend: 0,
    estimatedCpuMinutes: 0,
    node: freeGpu(),
  });
  assert.equal(taskBlocked.allowed, false);
  assert.equal(taskBlocked.requiresApproval, true);
  assert.equal(taskBlocked.reason, "task_budget_exceeded");
});

test("FR-027: recordSpend validates entries, rejects duplicates and preserves records", () => {
  const l = ledger();
  recordSpend(l, { taskId: "task-1", spend: 2.5, cpuMinutes: 1.5, at: NOW });
  assert.equal(l.spent, 2.5);
  assert.equal(l.cpuMinutes, 1.5);
  assert.equal(l.tasks.length, 1);
  assert.deepEqual(l.tasks[0], {
    taskId: "task-1",
    spend: 2.5,
    cpuMinutes: 1.5,
    at: NOW,
  });
  assert.equal(l.updatedAt, NOW);

  assert.throws(
    () => recordSpend(l, { taskId: "task-1", spend: 1, cpuMinutes: 1, at: NOW + 1 }),
    (e) => e.status === 409,
  );
  assert.throws(
    () => recordSpend(l, { taskId: "bad id", spend: 1, cpuMinutes: 1, at: NOW }),
    (e) => e.status === 400,
  );
  assert.throws(
    () => recordSpend(l, { taskId: "task-2", spend: -1, cpuMinutes: 1, at: NOW }),
    (e) => e.status === 400,
  );
  assert.throws(
    () => recordSpend(l, { taskId: "task-2", spend: 1, cpuMinutes: Number.NaN, at: NOW }),
    (e) => e.status === 400,
  );
});

test("FR-027: budget increases require owner/reviewer, current revision and strictly higher caps", () => {
  const l = ledger({ maxSpend: 10 });
  recordSpend(l, { taskId: "t1", spend: 8, cpuMinutes: 1, at: NOW });
  const blocked = checkAllocation(l, {
    estimatedSpend: 5,
    estimatedCpuMinutes: 1,
    node: freeGpu(),
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "budget_exceeded");
  assert.equal(blocked.requiresApproval, true);

  // Agents, unsigned/unknown actors and non-owner/reviewer actors cannot increase.
  for (const actor of ["agent", "coordinator", "node/local-gpu", undefined]) {
    assert.throws(
      () =>
        approveBudgetIncrease(l, {
          newMaxSpend: 20,
          actor,
          revision: l.revision,
          at: NOW,
        }),
      (e) => e.status === 403,
    );
  }
  // Stale revision is rejected.
  assert.throws(
    () =>
      approveBudgetIncrease(l, {
        newMaxSpend: 20,
        actor: "owner",
        revision: l.revision + 1,
        at: NOW,
      }),
    (e) => e.status === 409,
  );
  // Equal or lower cap is rejected; strict monotonicity is required.
  assert.throws(
    () =>
      approveBudgetIncrease(l, {
        newMaxSpend: 10,
        actor: "owner",
        revision: l.revision,
        at: NOW,
      }),
    (e) => e.status === 400,
  );
  assert.throws(
    () =>
      approveBudgetIncrease(l, {
        newMaxSpend: 5,
        actor: "reviewer",
        revision: l.revision,
        at: NOW,
      }),
    (e) => e.status === 400,
  );
  assert.throws(
    () =>
      approveBudgetIncrease(l, {
        newMaxSpend: 20,
        actor: "reviewer",
        revision: l.revision,
        at: NOW,
        newMaxCpuMinutes: 1,
      }),
    (e) => e.status === 400,
  );

  const approved = approveBudgetIncrease(l, {
    newMaxSpend: 20,
    actor: "reviewer",
    revision: 0,
    at: NOW + 5,
  });
  assert.equal(approved, l);
  assert.equal(l.maxSpend, 20);
  assert.equal(l.revision, 1);
  assert.equal(l.updatedAt, NOW + 5);
  assert.equal(l.approvals.length, 1);
  assert.equal(l.approvals[0].actor, "reviewer");
  assert.equal(l.approvals[0].priorMaxSpend, 10);
  assert.equal(l.approvals[0].newMaxSpend, 20);
  assert.equal(l.approvals[0].revision, 1);

  // Old revision cannot be replayed after the approval increments it.
  assert.throws(
    () =>
      approveBudgetIncrease(l, {
        newMaxSpend: 30,
        actor: "owner",
        revision: 0,
        at: NOW + 6,
      }),
    (e) => e.status === 409,
  );

  const allowed = checkAllocation(l, {
    estimatedSpend: 5,
    estimatedCpuMinutes: 1,
    node: freeGpu(),
  });
  assert.equal(allowed.allowed, true);
});

test("FR-028: paid fallback nodes are rejected without explicit approval or allowPaidFallback", () => {
  const paid = paidGpu();
  const l = ledger();

  assert.deepEqual(
    checkAllocation(l, { estimatedSpend: 1, estimatedCpuMinutes: 1, node: paid }),
    { allowed: false, reason: "paid_fallback_requires_approval", requiresApproval: true },
  );
  assert.deepEqual(
    checkAllocation(l, {
      estimatedSpend: 1,
      estimatedCpuMinutes: 1,
      node: paid,
      paidApproval: false,
    }),
    { allowed: false, reason: "paid_fallback_requires_approval", requiresApproval: true },
  );
  // Explicit per-allocation approval allows this paid fallback.
  assert.deepEqual(
    checkAllocation(l, {
      estimatedSpend: 1,
      estimatedCpuMinutes: 1,
      node: paid,
      paidApproval: true,
    }),
    { allowed: true, reason: "allowed", requiresApproval: false },
  );
  // Free nodes never need paid approval.
  assert.equal(
    checkAllocation(l, { estimatedSpend: 1, estimatedCpuMinutes: 1, node: freeGpu() }).allowed,
    true,
  );

  // A ledger explicitly configured to allow paid fallback does not require per-call approval.
  const paidLedger = ledger({ allowPaidFallback: true });
  assert.equal(
    checkAllocation(paidLedger, {
      estimatedSpend: 1,
      estimatedCpuMinutes: 1,
      node: paid,
    }).allowed,
    true,
  );
  // Over-budget paid nodes are still blocked even when fallback is allowed.
  assert.deepEqual(
    checkAllocation(paidLedger, {
      estimatedSpend: 11,
      estimatedCpuMinutes: 1,
      node: paid,
    }),
    { allowed: false, reason: "budget_exceeded", requiresApproval: true },
  );
});

test("FR-028: selectGpuNodeWithBudget matches GPU count, VRAM, policy and freshness", () => {
  const l = ledger({ maxSpend: 10 });
  const staleGpu = enrolledNode("stale-gpu", {
    expiresAt: NOW - 1,
    gpus: [{ name: "A100", memoryMb: 81_920 }],
  });
  const smallGpu = enrolledNode("small-gpu", {
    gpus: [{ name: "RTX 3060", memoryMb: 8_192 }],
  });
  const untrustedGpu = enrolledNode("untrusted-gpu", {
    policyTags: ["public"],
    gpus: [
      { name: "A100", memoryMb: 81_920 },
      { name: "A100", memoryMb: 81_920 },
    ],
  });
  const singleGpu = enrolledNode("single-gpu", {
    gpus: [{ name: "L4", memoryMb: 24_576 }],
  });
  const dualGpu = enrolledNode("dual-gpu", {
    cpuCores: 16,
    availableMemoryMb: 32_768,
    gpus: [
      { name: "L4", memoryMb: 24_576 },
      { name: "L4", memoryMb: 24_576 },
    ],
  });

  const result = selectGpuNodeWithBudget(
    [staleGpu, smallGpu, untrustedGpu, singleGpu, dualGpu],
    {
      operation: "infer",
      minGpuCount: 2,
      minGpuMemoryMb: 20_000,
      requiredPolicyTags: ["trusted"],
      maxCostTier: 10,
      estimatedSpend: 2,
      estimatedCpuMinutes: 2,
    },
    l,
    NOW,
  );

  assert.equal(result.selected?.id, "dual-gpu");
  assert.equal(result.allocation.allowed, true);
  assert.ok(result.rejected.some((r) => r.id === "stale-gpu" && r.reason === "stale"));
  assert.ok(result.rejected.some((r) => r.id === "small-gpu" && r.reason === "insufficient_gpu"));
  assert.ok(result.rejected.some((r) => r.id === "single-gpu" && r.reason === "insufficient_gpu"));
  assert.ok(
    result.rejected.some(
      (r) => r.id === "untrusted-gpu" && r.reason === "policy_mismatch",
    ),
  );

  // No candidate satisfies freshness/policy constraints.
  const none = selectGpuNodeWithBudget(
    [staleGpu, untrustedGpu],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 40_000,
      requiredPolicyTags: ["trusted"],
    },
    l,
    NOW,
  );
  assert.equal(none.selected, null);
  assert.equal(none.reason, "no_eligible_node");
  assert.equal(none.requiresApproval, false);
});

test("FR-028: selectGpuNodeWithBudget prefers an eligible free GPU and rejects paid fallback without approval", () => {
  const l = ledger({ maxSpend: 10 });
  const paid = paidGpu();
  const free = freeGpu();

  const paidOnly = selectGpuNodeWithBudget(
    [paid],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 24_576,
      requiredPolicyTags: ["trusted"],
      estimatedSpend: 1,
      estimatedCpuMinutes: 1,
    },
    l,
    NOW,
  );
  assert.equal(paidOnly.selected, null);
  assert.equal(paidOnly.allocation.allowed, false);
  assert.equal(paidOnly.allocation.reason, "paid_fallback_requires_approval");
  assert.equal(paidOnly.allocation.requiresApproval, true);
  assert.equal(paidOnly.reason, "paid_fallback_requires_approval");
  assert.equal(paidOnly.requiresApproval, true);
  assert.ok(
    paidOnly.rejected.some(
      (r) => r.id === "cloud-gpu" && r.reason === "paid_fallback_requires_approval",
    ),
  );

  // Explicit paid approval lets the cloud GPU run.
  const paidApproved = selectGpuNodeWithBudget(
    [paid],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 24_576,
      requiredPolicyTags: ["trusted"],
      estimatedSpend: 1,
      estimatedCpuMinutes: 1,
      paidApproval: true,
    },
    l,
    NOW,
  );
  assert.equal(paidApproved.selected?.id, "cloud-gpu");
  assert.equal(paidApproved.allocation.allowed, true);

  // With a free local GPU available, the normalized selector ranks it first.
  const mixed = selectGpuNodeWithBudget(
    [paid, free],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 20_000,
      requiredPolicyTags: ["trusted"],
      estimatedSpend: 1,
      estimatedCpuMinutes: 1,
    },
    l,
    NOW,
  );
  assert.equal(mixed.selected?.id, "local-gpu");

  // If preferred locality ranks a paid node first, the gate still falls back
  // to an eligible free node rather than approving the paid one.
  const preferredPaid = selectGpuNodeWithBudget(
    [paid, free],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 20_000,
      requiredPolicyTags: ["trusted"],
      preferredLocality: "us-east",
      estimatedSpend: 1,
      estimatedCpuMinutes: 1,
    },
    l,
    NOW,
  );
  assert.equal(preferredPaid.selected?.id, "local-gpu");
  assert.ok(
    preferredPaid.rejected.some(
      (r) => r.id === "cloud-gpu" && r.reason === "paid_fallback_requires_approval",
    ),
  );
});

test("FR-028: selectGpuNodeWithBudget enforces spend and CPU budgets before approving selection", () => {
  const l = ledger({ maxSpend: 10, maxCpuMinutes: 4 });
  recordSpend(l, { taskId: "t1", spend: 9, cpuMinutes: 3, at: NOW });

  const overSpend = selectGpuNodeWithBudget(
    [freeGpu()],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 20_000,
      estimatedSpend: 2,
      estimatedCpuMinutes: 2,
    },
    l,
    NOW,
  );
  assert.equal(overSpend.selected, null);
  assert.equal(overSpend.allocation.allowed, false);
  assert.equal(overSpend.allocation.reason, "budget_exceeded");
  assert.equal(overSpend.allocation.requiresApproval, true);
  assert.equal(overSpend.requiresApproval, true);

  const overCpu = selectGpuNodeWithBudget(
    [freeGpu()],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 20_000,
      estimatedSpend: 0.5,
      estimatedCpuMinutes: 2,
    },
    l,
    NOW,
  );
  assert.equal(overCpu.selected, null);
  assert.equal(overCpu.allocation.reason, "cpu_budget_exceeded");

  const within = selectGpuNodeWithBudget(
    [freeGpu()],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 20_000,
      estimatedSpend: 0.5,
      estimatedCpuMinutes: 1,
    },
    l,
    NOW,
  );
  assert.equal(within.selected?.id, "local-gpu");
  assert.equal(within.allocation.allowed, true);

  // Approving an increased cap unblocks the previously rejected allocation.
  approveBudgetIncrease(l, {
    newMaxSpend: 20,
    actor: "owner",
    revision: l.revision,
    at: NOW + 10,
  });
  const unblocked = selectGpuNodeWithBudget(
    [freeGpu()],
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 20_000,
      estimatedSpend: 2,
      estimatedCpuMinutes: 1,
    },
    l,
    NOW + 11,
  );
  assert.equal(unblocked.selected?.id, "local-gpu");
});
