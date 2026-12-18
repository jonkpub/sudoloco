// Project planning (FR-002), resumable live progress (FR-012), and
// human-directed agent revisions (FR-014).
import { Problem, check, validId } from "./graph.mjs";
import { selectEligibleNode } from "./nodes.mjs";

const encoder = new TextEncoder();
const UNSAFE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u;
const TERMINAL_TASK = new Set([
  "completed",
  "cancelled",
  "denied",
  "failed",
  "disconnected",
]);
const REVISABLE_TASK = new Set(["waiting", "approval", "queued"]);

const clean = (value) => typeof value === "string" && !UNSAFE.test(value);

function label(value, max, field) {
  check(
    clean(value) && value.trim() && value.length <= max,
    400,
    `Invalid ${field}`,
  );
  return value;
}

function inputValue(value, field) {
  check(
    clean(value) &&
      value.trim() &&
      encoder.encode(value).length <= 1024,
    400,
    `${field} must be 1 to 1024 UTF-8 bytes`,
  );
  return value;
}

function taskTitle(action, repo) {
  const prefix = action + " ";
  const room = Math.max(0, 160 - prefix.length);
  return (prefix + repo).slice(0, prefix.length + room);
}

// Accept a selector callback, a raw candidate array, a criteria wrapper, or
// an already-computed selectEligibleNode result. Every selected node must be
// an available enrolled node.
function selectedNode(result) {
  if (
    result &&
    typeof result === "object" &&
    !Array.isArray(result) &&
    Object.hasOwn(result, "selected")
  )
    result = result.selected;
  check(result !== null && result !== undefined, 409, "No eligible enrolled node available");
  if (typeof result === "string") {
    check(
      validId(result) && result !== "edge" && result !== "auto",
      400,
      "Invalid selected node ID",
    );
    return {
      id: result,
      enrolled: true,
      eligible: true,
      status: "available",
      executor: "pull",
    };
  }
  check(
    result && typeof result === "object" && !Array.isArray(result),
    400,
    "Invalid node selection result",
  );
  check(
    validId(result.id) && result.id !== "edge" && result.id !== "auto",
    400,
    "Invalid selected node ID",
  );
  check(result.enrolled !== false, 409, "Selected node is not enrolled");
  check(result.eligible !== false, 409, "Selected node is not eligible");
  if (result.status !== undefined)
    check(result.status === "available", 409, "Selected node is not available");
  return result;
}

function criteriaFromSelector(select) {
  let criteria = { operation: "sha256" };
  if (select && typeof select === "object") {
    const source =
      select.criteria &&
      typeof select.criteria === "object" &&
      !Array.isArray(select.criteria)
        ? select.criteria
        : Object.fromEntries(
            Object.entries(select).filter(
              ([key]) =>
                !["candidates", "nodes", "criteria", "selected", "now"].includes(
                  key,
                ),
            ),
          );
    criteria = { ...criteria, ...source };
  }
  check(criteria.operation === "sha256", 400, "Only sha256 is enabled");
  return criteria;
}

function resolveNode(select, now) {
  if (typeof select === "function") {
    const criteria = { operation: "sha256" };
    const result = select(criteria);
    check(
      !(result && typeof result.then === "function"),
      400,
      "Node selector must be synchronous",
    );
    return selectedNode(result);
  }
  if (Array.isArray(select)) {
    check(select.length > 0, 409, "No eligible enrolled node available");
    return selectedNode(
      selectEligibleNode(select, { operation: "sha256" }, now),
    );
  }
  check(
    select && typeof select === "object" && !Array.isArray(select),
    400,
    "Missing node selector",
  );
  if (Object.hasOwn(select, "selected")) return selectedNode(select);
  const candidates = select.candidates ?? select.nodes;
  if (Array.isArray(candidates)) {
    check(candidates.length > 0, 409, "No eligible enrolled node available");
    return selectedNode(
      selectEligibleNode(
        candidates,
        criteriaFromSelector(select),
        select.now ?? now,
      ),
    );
  }
  if (Object.hasOwn(select, "id")) return selectedNode(select);
  throw new Problem(400, "Missing node selector");
}

function validateDag(tasks) {
  const seen = new Set();
  for (const task of tasks) {
    check(validId(task.id) && !seen.has(task.id), 400, "Invalid task ID");
    check(
      Array.isArray(task.dependsOn) &&
        new Set(task.dependsOn).size === task.dependsOn.length,
      400,
      "Invalid dependencies",
    );
    for (const dependency of task.dependsOn)
      check(seen.has(dependency), 400, "Dependency order is invalid");
    seen.add(task.id);
  }
}

// FR-002: turn a project objective into the ordered inspect -> edit -> test
// graph. The selected executor must be an available enrolled node. Edit and
// every pull task always require fresh explicit approval.
export function buildProjectPlan(options) {
  check(
    options && typeof options === "object" && !Array.isArray(options),
    400,
    "Expected plan options",
  );
  const {
    objective,
    agent,
    repo,
    inspectInput,
    editInput,
    testInput,
    select,
    editApproval = true,
    now = Date.now(),
  } = options;

  label(objective, 2048, "objective");
  check(validId(agent), 400, "Invalid agent");
  label(repo, 512, "repo");
  inputValue(inspectInput, "inspectInput");
  inputValue(editInput, "editInput");
  inputValue(testInput, "testInput");
  check(
    typeof editApproval === "boolean" && editApproval === true,
    400,
    "Edit tasks require explicit approval",
  );
  check(
    typeof now === "number" && Number.isFinite(now) && now >= 0,
    400,
    "Invalid planner clock",
  );

  const node = resolveNode(select, now);
  const nodeId = node.id;
  const executor = node.executor ?? (nodeId === "edge" ? "edge" : "pull");
  const pull = executor === "pull";

  const tasks = [
    {
      id: "inspect",
      title: taskTitle("Inspect", repo),
      node: nodeId,
      operation: "sha256",
      input: inspectInput,
      dependsOn: [],
      approval: pull,
    },
    {
      id: "edit",
      title: taskTitle("Edit", repo),
      node: nodeId,
      operation: "sha256",
      input: editInput,
      dependsOn: ["inspect"],
      approval: true,
    },
    {
      id: "test",
      title: taskTitle("Test", repo),
      node: nodeId,
      operation: "sha256",
      input: testInput,
      dependsOn: ["edit"],
      approval: pull,
    },
  ];
  validateDag(tasks);
  return { objective, agent, tasks };
}

function eventAt(item) {
  return typeof item?.at === "number" && Number.isFinite(item.at)
    ? item.at
    : null;
}

function latestAt(values) {
  let latest = null;
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value))
      latest = latest === null ? value : Math.max(latest, value);
  }
  return latest;
}

// FR-012: return a page of durable events after the caller's cursor and label
// any active workflow or running task that has stopped making progress.
export function sliceProgressEvents(workflow, options = {}) {
  check(
    workflow && typeof workflow === "object" && !Array.isArray(workflow),
    400,
    "Invalid workflow",
  );
  check(Array.isArray(workflow.events), 400, "Invalid workflow events");
  check(
    options && typeof options === "object" && !Array.isArray(options),
    400,
    "Invalid progress options",
  );
  const {
    cursor = 0,
    limit = 100,
    now = Date.now(),
    staleAfterMs = 30_000,
  } = options;
  check(
    Number.isSafeInteger(cursor) && cursor >= 0,
    400,
    "Invalid progress cursor",
  );
  check(
    Number.isSafeInteger(limit) && limit >= 1 && limit <= 1000,
    400,
    "Invalid progress limit",
  );
  check(
    typeof now === "number" && Number.isFinite(now) && now >= 0,
    400,
    "Invalid progress clock",
  );
  check(
    Number.isSafeInteger(staleAfterMs) && staleAfterMs > 0,
    400,
    "Invalid staleAfterMs",
  );
  check(
    typeof workflow.status === "string" &&
      workflow.status.length > 0 &&
      workflow.status.length <= 32,
    400,
    "Invalid workflow status",
  );
  const tasks = workflow.tasks ?? [];
  check(Array.isArray(tasks), 400, "Invalid workflow tasks");
  for (const task of tasks)
    check(
      task && typeof task === "object" && !Array.isArray(task),
      400,
      "Invalid workflow task",
    );
  for (const item of workflow.events)
    check(
      item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        Number.isSafeInteger(item.id) &&
        item.id >= 1,
      400,
      "Invalid workflow event",
    );

  const maxEventId = workflow.events.reduce(
    (max, item) => Math.max(max, item.id),
    0,
  );
  let revision;
  if (workflow.revision === undefined) revision = maxEventId;
  else {
    check(
      Number.isSafeInteger(workflow.revision) && workflow.revision >= 0,
      400,
      "Invalid workflow revision",
    );
    revision = workflow.revision;
  }

  const pending = workflow.events
    .filter((item) => item.id > cursor)
    .sort((a, b) => a.id - b.id);
  const events = pending.slice(0, limit);
  const nextCursor = events.length ? events[events.length - 1].id : cursor;

  const workflowLastAt = latestAt([
    workflow.updatedAt,
    workflow.createdAt,
    ...workflow.events.map(eventAt),
  ]);

  const running = tasks.filter((task) => task.status === "running");
  let stale = false;
  let staleReason = null;

  if (running.length) {
    const staleTasks = running
      .map((task) => {
        const taskEvents = workflow.events.filter(
          (item) => item.taskId === task.id,
        );
        const lastAt = latestAt([
          task.updatedAt,
          task.lastProgressAt,
          task.startedAt,
          task.claimedAt,
          ...taskEvents.map(eventAt),
        ]);
        const effectiveLast = lastAt ?? workflowLastAt;
        return { task, lastAt: effectiveLast };
      })
      .filter(
        ({ lastAt }) =>
          lastAt === null || Math.max(0, now - lastAt) >= staleAfterMs,
      )
      .sort((a, b) => (a.lastAt ?? -Infinity) - (b.lastAt ?? -Infinity));
    if (staleTasks.length) {
      const { task, lastAt } = staleTasks[0];
      stale = true;
      staleReason =
        lastAt === null
          ? `Running task ${task.id} has no recorded progress`
          : `Running task ${task.id} has not progressed for ${Math.max(0, now - lastAt)}ms (stale after ${staleAfterMs}ms)`;
    }
  }

  if (!stale && !TERMINAL_TASK.has(workflow.status)) {
    if (
      workflowLastAt === null ||
      Math.max(0, now - workflowLastAt) >= staleAfterMs
    ) {
      stale = true;
      staleReason =
        workflowLastAt === null
          ? `Active workflow ${workflow.status} has no recorded progress`
          : `Active workflow ${workflow.status} has not progressed for ${Math.max(0, now - workflowLastAt)}ms (stale after ${staleAfterMs}ms)`;
    }
  }

  return { events, nextCursor, revision, status: workflow.status, stale, staleReason };
}

function humanActor(actor) {
  return (
    typeof actor === "string" &&
    actor.length > 0 &&
    actor.length <= 80 &&
    actor !== "agent" &&
    actor !== "coordinator" &&
    actor !== "system" &&
    !actor.startsWith("node/") &&
    !actor.startsWith("agent/") &&
    !actor.startsWith("service/")
  );
}

// FR-014: translate a durable human comment into a bounded revision proposal.
// Running or closed tasks, and signed/verified-agent workflows, cannot be
// revised. The returned input always demands a fresh approval.
export function buildAgentRevision(workflow, taskId, options) {
  check(
    workflow && typeof workflow === "object" && !Array.isArray(workflow),
    400,
    "Invalid workflow",
  );
  check(Array.isArray(workflow.events), 400, "Invalid workflow events");
  check(Array.isArray(workflow.tasks), 400, "Invalid workflow tasks");
  check(validId(taskId), 400, "Invalid task ID");
  check(
    options && typeof options === "object" && !Array.isArray(options),
    400,
    "Expected revision options",
  );
  const { commentEventId, newInput, rationale, agent } = options;
  check(
    Number.isSafeInteger(commentEventId) && commentEventId >= 1,
    400,
    "Invalid commentEventId",
  );
  inputValue(newInput, "newInput");
  label(rationale, 1024, "rationale");
  check(validId(agent), 400, "Invalid agent");

  const task = workflow.tasks.find((item) => item && item.id === taskId);
  check(task, 404, "Unknown task");
  const comment = workflow.events.find(
    (item) => item && item.id === commentEventId,
  );
  check(comment, 404, "Unknown comment event");
  check(comment.taskId === taskId, 409, "Comment belongs to a different task");
  check(comment.type === "commented", 409, "Event is not a comment");
  check(
    humanActor(comment.actor),
    403,
    "Agent revision requires a human comment",
  );

  if (workflow.status !== undefined)
    check(
      typeof workflow.status === "string" &&
        !TERMINAL_TASK.has(workflow.status),
      409,
      "Workflow closed",
    );
  check(task.status !== "running", 409, "An executing operation cannot be edited");
  check(!TERMINAL_TASK.has(task.status), 409, "Task closed");
  check(
    REVISABLE_TASK.has(task.status),
    409,
    "Task cannot be revised in its current state",
  );
  check(
    workflow.verifiedAgent === undefined || workflow.verifiedAgent === null,
    403,
    "Signed requests cannot be edited",
  );

  const maxEventId = workflow.events.reduce(
    (max, item) =>
      Number.isSafeInteger(item?.id) ? Math.max(max, item.id) : max,
    0,
  );
  let revision;
  if (workflow.revision === undefined) revision = maxEventId;
  else {
    check(
      Number.isSafeInteger(workflow.revision) && workflow.revision >= 0,
      400,
      "Invalid workflow revision",
    );
    revision = workflow.revision;
  }

  return {
    workflowId: typeof workflow.id === "string" ? workflow.id : null,
    taskId,
    revision,
    commentEventId,
    agent,
    input: newInput,
    newInput,
    priorInput: task.input,
    rationale,
    comment: rationale,
    approval: true,
    requiresApproval: true,
  };
}
