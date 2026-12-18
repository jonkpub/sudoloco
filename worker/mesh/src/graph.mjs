// Only this module changes a workflow. Call it synchronously in one SQLite
// transaction so concurrent requests cannot redeem a grant twice.
const encoder = new TextEncoder();
export const LEASE_MS = 120_000;
const terminal = new Set([
  "completed",
  "cancelled",
  "denied",
  "failed",
  "disconnected",
]);
const idPattern = /^[A-Za-z0-9_-]{1,48}$/;
export const validId = (value) =>
  typeof value === "string" && idPattern.test(value);
const clean = (value) =>
  typeof value === "string" &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u.test(value);
export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(ok, status, message) {
  if (!ok) throw new Problem(status, message);
}
function label(value, max) {
  check(
    clean(value) && value.trim() && value.length <= max,
    400,
    "Invalid or missing text",
  );
  return value;
}
function input(value) {
  check(
    clean(value) && encoder.encode(value).length <= 1024,
    400,
    "Expected at most 1024 UTF-8 bytes",
  );
  return value;
}
export function event(w, task, at, actor, type, detail = {}) {
  const item = { id: ++w.revision, at, actor, type, ...detail };
  if (task) {
    item.taskId = task.id;
    task.revision = item.id;
  }
  w.events.push(item);
  w.updatedAt = at;
}
export function createGraph(id, plan, nodes, at, workers = [], verifiedAgent) {
  const { objective, agent, tasks } = plan;
  check(
    Array.isArray(tasks) && tasks.length >= 1 && tasks.length <= 32,
    400,
    "Expected 1 to 32 tasks",
  );
  const ids = new Set();
  const w = {
    id,
    objective: label(objective, 2048),
    agent: label(agent, 80),
    createdAt: at,
    status: "waiting",
    revision: 0,
    events: [],
    tasks: [],
  };
  if (verifiedAgent) {
    check(
      verifiedAgent.agent === agent &&
        verifiedAgent.expires > at &&
        verifiedAgent.expires <= at + 660000 &&
        tasks.length === 1 &&
        tasks[0]?.node === "edge" &&
        tasks[0]?.approval === true,
      403,
      "Invalid agent request",
    );
    w.verifiedAgent = verifiedAgent;
  }
  const creator = verifiedAgent ? "agent/" + agent : "owner";
  event(w, null, at, creator, "workflow_created");
  for (const item of tasks) {
    check(
      item && validId(item.id) && !ids.has(item.id),
      400,
      "Invalid or duplicate task ID",
    );
    const { id, title, node, operation, dependsOn = [], approval } = item;
    ids.add(id);
    const executor =
      node === "edge" ? "edge" : workers.includes(node) ? "worker" : "pull";
    check(nodes.includes(node) || executor !== "pull", 400, "Unknown node");
    check(operation === "sha256", 400, "Only sha256 is enabled");
    check(
      typeof approval === "boolean" && (executor !== "pull" || approval),
      400,
      "Explicit approval required for execution nodes",
    );
    check(
      Array.isArray(dependsOn) &&
        dependsOn.length < tasks.length &&
        new Set(dependsOn).size === dependsOn.length,
      400,
      "Invalid dependencies",
    );
    const task = {
      id,
      title: label(title, 160),
      node,
      operation,
      input: input(item.input),
      dependsOn,
      approval,
      executor,
      status: "waiting",
    };
    w.tasks.push(task);
    event(w, task, at, creator, "task_created");
  }
  const byId = new Map(w.tasks.map((t) => [t.id, t]));
  const active = new Set(),
    done = new Set();
  function visit(id) {
    check(byId.has(id) && !active.has(id), 400, "Unknown or cyclic dependency");
    if (done.has(id)) return;
    active.add(id);
    byId.get(id).dependsOn.forEach(visit);
    active.delete(id);
    done.add(id);
  }
  w.tasks.forEach((t) => visit(t.id));
  return w;
}
function stop(w, t, at, actor, status) {
  const prior = t.status;
  delete t.claim;
  delete t.expiresAt;
  t.status = status;
  if (prior === "running") t.executionUnconfirmed = true;
  event(w, t, at, actor, status, { prior });
}
export function settle(w, at) {
  for (const t of w.tasks) {
    if (
      w.verifiedAgent?.expires <= at &&
      !terminal.has(t.status) &&
      t.status !== "running"
    )
      stop(w, t, at, "coordinator", "cancelled");
    if (t.status === "running" && t.expiresAt <= at)
      stop(w, t, at, "coordinator", "disconnected");
  }
  const byId = new Map(w.tasks.map((t) => [t.id, t]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const t of w.tasks) {
      if (t.status !== "waiting") continue;
      const dependencies = t.dependsOn.map((id) => byId.get(id));
      if (
        dependencies.some(
          (d) => terminal.has(d.status) && d.status !== "completed",
        )
      ) {
        stop(w, t, at, "coordinator", "cancelled");
      } else if (dependencies.every((d) => d.status === "completed")) {
        t.status = t.approval ? "approval" : "queued";
        event(
          w,
          t,
          at,
          "coordinator",
          t.status === "approval" ? "approval_requested" : "queued",
        );
      } else continue;
      changed = true;
    }
  }
  const statuses = new Set(w.tasks.map((t) => t.status));
  w.status = [
    "approval",
    "running",
    "queued",
    "waiting",
    "disconnected",
    "failed",
    "denied",
    "cancelled",
    "completed",
  ].find((s) => statuses.has(s));
}
export function review(
  w,
  taskId,
  action,
  body,
  actor,
  at,
  transferring = false,
  passkey = false,
) {
  check(
    body.revision === w.revision,
    409,
    "Workflow changed. Review the latest revision",
  );
  const task = w.tasks.find((t) => t.id === taskId);
  if (!taskId && action === "cancel") {
    const live = w.tasks.filter((t) => !terminal.has(t.status));
    check(live.length || transferring, 409, "Workflow closed");
    w.cancelledAt = at;
    for (const t of live) stop(w, t, at, actor, "cancelled");
    return;
  }
  check(task, 404, "Unknown task");
  check(!terminal.has(task.status), 409, "Task closed");
  if (action === "cancel") return stop(w, task, at, actor, "cancelled");
  if (action === "comment") {
    check(w.events.length < 400, 409, "Comment history full");
    const comment = label(body.comment, 1024);
    const revise = Object.hasOwn(body, "input");
    if (revise) {
      check(
        task.status !== "running",
        409,
        "An executing operation cannot be edited",
      );
      check(actor === "owner", 403, "Only the owner can change the input");
      check(!w.verifiedAgent, 403, "Signed requests cannot be edited");
      const priorInput = task.input;
      task.input = input(body.input);
      task.approval = true;
      event(w, task, at, actor, "input_changed", {
        priorInput,
        input: task.input,
      });
    }
    event(w, task, at, actor, "commented", { comment });
    if (task.status === "queued") {
      task.status = "approval";
      event(w, task, at, "coordinator", "approval_invalidated");
    }
    return;
  }
  check(task.status === "approval", 409, "No approval pending");
  if (action === "deny") return stop(w, task, at, actor, "denied");
  check(action === "approve", 400, "Unsupported action");
  if (w.verifiedAgent) {
    check(
      passkey === true && w.verifiedAgent.expires > at,
      403,
      "Fresh passkey approval required",
    );
    actor = "reviewer/passkey";
  }
  task.status = "queued";
  event(w, task, at, actor, "approved");
}
export function publicTask(t) {
  const { claim, ...visible } = t;
  return visible;
}
export function claim(w, node, at, executor = "edge") {
  const task = w.tasks.find(
    (t) =>
      t.node === node &&
      t.status === "queued" &&
      (t.executor ?? (node === "edge" ? "edge" : "pull")) === executor,
  );
  if (!task) return { task: null };
  check(
    !w.verifiedAgent || w.verifiedAgent.expires > at,
    403,
    "Request expired",
  );
  task.status = "running";
  task.expiresAt = Math.min(
    at + LEASE_MS,
    w.verifiedAgent?.expires ?? Infinity,
  );
  task.claim = { nonce: crypto.randomUUID(), expiresAt: task.expiresAt };
  event(w, task, at, "node/" + node, "claimed", { expiresAt: task.expiresAt });
  return { workflowId: w.id, task: publicTask(task), grant: task.claim };
}
export function active(w, node, grant, at) {
  const task = w.tasks.find(
    (t) =>
      t.node === node &&
      t.status === "running" &&
      t.claim?.nonce === grant?.nonce,
  );
  check(
    task && grant.expiresAt === task.expiresAt && task.expiresAt > at,
    409,
    "Grant expired, invalid or already consumed",
  );
  return task;
}
const cancellationDetailReserved = new Set([
  "id",
  "at",
  "actor",
  "type",
  "taskId",
  "prevHash",
  "detailDigest",
  "eventHash",
  "redacted",
]);
export function acknowledgeCancellation(w, node, taskId, at, detail = {}) {
  const task = w.tasks.find((t) => t.id === taskId);
  check(task, 404, "Unknown task");
  check(task.status === "cancelled", 409, "Task not cancelled");
  check(task.node === node, 403, "Node does not own task");
  check(
    detail && typeof detail === "object" && !Array.isArray(detail),
    400,
    "Invalid cancellation detail",
  );
  if (task.cancelAckAt !== undefined) return task;
  task.executionUnconfirmed = false;
  task.cancelAckAt = at;
  const extra = {};
  for (const [key, value] of Object.entries(detail)) {
    if (!cancellationDetailReserved.has(key) && value !== undefined)
      extra[key] = value;
  }
  event(w, task, at, "node/" + node, "cancellation_acknowledged", extra);
  return task;
}
export function getCancellationReport(w) {
  const cancelled = w.tasks.filter((t) => t.status === "cancelled");
  return {
    cancelledTasks: cancelled.length,
    acknowledged: cancelled.filter((t) => t.cancelAckAt !== undefined).length,
    unreachableDescendants: cancelled
      .filter((t) => t.executionUnconfirmed === true)
      .map((t) => t.id),
  };
}
export function complete(w, node, body, at) {
  const task = active(w, node, body.grant, at);
  check(typeof body.ok === "boolean", 400, "Missing completion status");
  if (body.unconfirmed === true)
    return stop(w, task, at, "coordinator", "disconnected");
  task.status = body.ok ? "completed" : "failed";
  if (body.ok) task.output = body.output;
  delete task.claim;
  delete task.expiresAt;
  event(w, task, at, "node/" + node, task.status, {
    receipt: {
      nonce: body.grant.nonce,
      output: task.output ?? null,
      verified: body.ok,
      ...(body.receipt ? { signature: body.receipt } : {}),
    },
  });
}
