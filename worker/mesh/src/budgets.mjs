// Workflow resource and spending budgets (FR-027) and budget-aware GPU node
// selection (FR-028).
//
// The ledger is an in-memory, caller-owned record. Allocation checks are pure:
// they fail closed without reserving budget. Paid cloud/GPU nodes are rejected
// unless the ledger explicitly allows paid fallback or the caller supplies an
// explicit paidApproval for that allocation. Increasing a cap requires an
// owner or reviewer approval bound to the current ledger revision.
import { check, validId } from "./graph.mjs";
import { selectEligibleNode } from "./nodes.mjs";

const MAX_TASKS_LIMIT = 1000;
const MAX_CAP = 1_000_000_000;
const EPSILON = 1e-9;

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function nonNegativeNumber(value, field) {
  check(
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_CAP,
    400,
    `Invalid ${field}`,
  );
  return value;
}

function clock(value, field = "at") {
  if (value === undefined) return Date.now();
  check(
    typeof value === "number" && Number.isFinite(value) && value >= 0,
    400,
    `Invalid ${field}`,
  );
  return value;
}

function allowed() {
  return { allowed: true, reason: "allowed", requiresApproval: false };
}

function blocked(reason) {
  return { allowed: false, reason, requiresApproval: true };
}

function validateLedger(ledger) {
  check(isPlainObject(ledger), 400, "Invalid budget ledger");
  check(validId(ledger.workflowId), 400, "Invalid budget workflowId");
  nonNegativeNumber(ledger.maxSpend, "maxSpend");
  check(
    Number.isSafeInteger(ledger.maxTasks) &&
      ledger.maxTasks >= 1 &&
      ledger.maxTasks <= MAX_TASKS_LIMIT,
    400,
    "Invalid maxTasks",
  );
  nonNegativeNumber(ledger.maxCpuMinutes, "maxCpuMinutes");
  check(typeof ledger.allowPaidFallback === "boolean", 400, "Invalid allowPaidFallback");
  nonNegativeNumber(ledger.spent, "spent");
  nonNegativeNumber(ledger.cpuMinutes, "cpuMinutes");
  check(Array.isArray(ledger.tasks), 400, "Invalid ledger tasks");
  check(Array.isArray(ledger.approvals), 400, "Invalid ledger approvals");
  check(
    Number.isSafeInteger(ledger.revision) && ledger.revision >= 0,
    400,
    "Invalid budget revision",
  );
  return ledger;
}

// FR-027: initialize a bounded per-workflow budget ledger.
export function createBudgetLedger(options) {
  check(isPlainObject(options), 400, "Expected budget options");
  const {
    workflowId,
    maxSpend,
    maxTasks = 32,
    maxCpuMinutes = 60,
    allowPaidFallback = false,
  } = options;
  check(validId(workflowId), 400, "Invalid workflowId");
  nonNegativeNumber(maxSpend, "maxSpend");
  check(
    Number.isSafeInteger(maxTasks) && maxTasks >= 1 && maxTasks <= MAX_TASKS_LIMIT,
    400,
    "Invalid maxTasks",
  );
  nonNegativeNumber(maxCpuMinutes, "maxCpuMinutes");
  check(typeof allowPaidFallback === "boolean", 400, "Invalid allowPaidFallback");
  return {
    workflowId,
    maxSpend,
    maxTasks,
    maxCpuMinutes,
    allowPaidFallback,
    spent: 0,
    cpuMinutes: 0,
    tasks: [],
    approvals: [],
    revision: 0,
    updatedAt: null,
  };
}

function nodeCostTier(node) {
  const costTier = node.costTier ?? 0;
  check(
    typeof costTier === "number" && Number.isFinite(costTier) && costTier >= 0,
    400,
    "Invalid node costTier",
  );
  return costTier;
}

// FR-027 & FR-028: check whether an allocation fits the ledger and whether a
// paid fallback node is permitted. Never mutates the ledger.
export function checkAllocation(ledger, allocation) {
  validateLedger(ledger);
  check(isPlainObject(allocation), 400, "Invalid allocation");
  const {
    estimatedSpend,
    estimatedCpuMinutes = 1,
    node,
    paidApproval = false,
  } = allocation;
  check(isPlainObject(node), 400, "Invalid allocation node");
  nonNegativeNumber(estimatedSpend, "estimatedSpend");
  nonNegativeNumber(estimatedCpuMinutes, "estimatedCpuMinutes");
  check(typeof paidApproval === "boolean", 400, "Invalid paidApproval");

  const paidNode = nodeCostTier(node) > 0;
  if (paidNode && !ledger.allowPaidFallback && paidApproval !== true) {
    return blocked("paid_fallback_requires_approval");
  }

  if (ledger.tasks.length >= ledger.maxTasks) {
    return blocked("task_budget_exceeded");
  }
  if (
    ledger.spent + estimatedSpend >
    ledger.maxSpend + EPSILON
  ) {
    return blocked("budget_exceeded");
  }
  if (
    ledger.cpuMinutes + estimatedCpuMinutes >
    ledger.maxCpuMinutes + EPSILON
  ) {
    return blocked("cpu_budget_exceeded");
  }
  return allowed();
}

// FR-027: record actual spending and CPU time for a task. Accounting is
// append-only per task ID; over-budget allocations are blocked before running,
// while actual recorded spend remains visible even if it reaches the cap.
export function recordSpend(ledger, entry) {
  validateLedger(ledger);
  check(isPlainObject(entry), 400, "Invalid spend entry");
  const { taskId, spend, cpuMinutes = 0, at } = entry;
  check(validId(taskId), 400, "Invalid taskId");
  nonNegativeNumber(spend, "spend");
  nonNegativeNumber(cpuMinutes, "cpuMinutes");
  const recordedAt = clock(at);
  check(
    !ledger.tasks.some((task) => task.taskId === taskId),
    409,
    "Task spend already recorded",
  );
  check(
    ledger.tasks.length < ledger.maxTasks,
    409,
    "Task budget exceeded",
  );
  const record = { taskId, spend, cpuMinutes, at: recordedAt };
  ledger.tasks.push(record);
  ledger.spent += spend;
  ledger.cpuMinutes += cpuMinutes;
  ledger.updatedAt = recordedAt;
  return ledger;
}

// FR-027: increase the spending cap only with an owner/reviewer approval bound
// to the current revision. The new cap must be strictly greater than the
// current cap.
export function approveBudgetIncrease(ledger, approval) {
  validateLedger(ledger);
  check(isPlainObject(approval), 400, "Invalid budget approval");
  const {
    newMaxSpend,
    actor,
    revision,
    at,
    newMaxCpuMinutes,
    newMaxTasks,
  } = approval;
  check(
    actor === "owner" || actor === "reviewer",
    403,
    "Only owner or reviewer can approve a budget increase",
  );
  check(
    Number.isSafeInteger(revision) && revision === ledger.revision,
    409,
    "Budget revision conflict",
  );
  nonNegativeNumber(newMaxSpend, "newMaxSpend");
  check(
    newMaxSpend > ledger.maxSpend,
    400,
    "Budget increase must strictly increase maxSpend",
  );
  const approvedAt = clock(at);

  let nextMaxCpuMinutes = ledger.maxCpuMinutes;
  if (newMaxCpuMinutes !== undefined) {
    nonNegativeNumber(newMaxCpuMinutes, "newMaxCpuMinutes");
    check(
      newMaxCpuMinutes > ledger.maxCpuMinutes,
      400,
      "Budget increase must strictly increase maxCpuMinutes",
    );
    nextMaxCpuMinutes = newMaxCpuMinutes;
  }

  let nextMaxTasks = ledger.maxTasks;
  if (newMaxTasks !== undefined) {
    check(
      Number.isSafeInteger(newMaxTasks) &&
        newMaxTasks >= 1 &&
        newMaxTasks <= MAX_TASKS_LIMIT,
      400,
      "Invalid newMaxTasks",
    );
    check(
      newMaxTasks > ledger.maxTasks,
      400,
      "Budget increase must strictly increase maxTasks",
    );
    nextMaxTasks = newMaxTasks;
  }

  const priorMaxSpend = ledger.maxSpend;
  const priorMaxCpuMinutes = ledger.maxCpuMinutes;
  const priorMaxTasks = ledger.maxTasks;
  const nextRevision = ledger.revision + 1;
  ledger.maxSpend = newMaxSpend;
  ledger.maxCpuMinutes = nextMaxCpuMinutes;
  ledger.maxTasks = nextMaxTasks;
  ledger.revision = nextRevision;
  ledger.updatedAt = approvedAt;
  ledger.approvals.push({
    actor,
    at: approvedAt,
    revision: nextRevision,
    priorRevision: revision,
    priorMaxSpend,
    newMaxSpend,
    ...(newMaxCpuMinutes === undefined
      ? {}
      : { priorMaxCpuMinutes, newMaxCpuMinutes }),
    ...(newMaxTasks === undefined ? {} : { priorMaxTasks, newMaxTasks }),
  });
  return ledger;
}

// FR-028: select a GPU node matching count/VRAM/policy/freshness criteria and
// enforce the budget and paid-fallback gates before approving the selection.
// Budget estimates and paidApproval may be supplied on criteria.
export function selectGpuNodeWithBudget(
  candidates,
  criteria = {},
  ledger,
  now = Date.now(),
) {
  validateLedger(ledger);
  check(Array.isArray(candidates), 400, "Invalid candidates");
  check(isPlainObject(criteria), 400, "Invalid selection criteria");
  check(
    typeof now === "number" && Number.isFinite(now) && now >= 0,
    400,
    "Invalid selection clock",
  );
  const {
    estimatedSpend = 0,
    estimatedCpuMinutes = 1,
    paidApproval = false,
    ...selectionCriteria
  } = criteria;
  nonNegativeNumber(estimatedSpend, "estimatedSpend");
  nonNegativeNumber(estimatedCpuMinutes, "estimatedCpuMinutes");
  check(typeof paidApproval === "boolean", 400, "Invalid paidApproval");

  const result = selectEligibleNode(candidates, selectionCriteria, now);
  const rejected = [...result.rejected];
  if (!result.selected) {
    return {
      selected: null,
      eligible: result.eligible,
      rejected,
      allocation: null,
      reason: "no_eligible_node",
      requiresApproval: false,
    };
  }

  let lastBlocked = null;
  for (const node of result.eligible) {
    const allocation = checkAllocation(ledger, {
      estimatedSpend,
      estimatedCpuMinutes,
      node,
      paidApproval,
    });
    if (allocation.allowed) {
      return {
        selected: node,
        eligible: result.eligible,
        rejected,
        allocation,
      };
    }
    lastBlocked = allocation;
    rejected.push({ id: node.id, reason: allocation.reason });
  }

  return {
    selected: null,
    eligible: result.eligible,
    rejected,
    allocation: lastBlocked ?? blocked("budget_exceeded"),
    reason: lastBlocked?.reason ?? "budget_exceeded",
    requiresApproval: true,
  };
}
