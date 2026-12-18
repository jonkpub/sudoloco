import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentRevision,
  buildProjectPlan,
  sliceProgressEvents,
} from "../src/planner.mjs";
import {
  Problem,
  createGraph,
  review,
  settle,
} from "../src/graph.mjs";

function throwsProblem(fn, status, message) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof Problem, "expected a Problem");
    assert.equal(error.status, status);
    if (message) assert.match(error.message, message);
    return true;
  });
}

function enrolledNode(id, overrides = {}) {
  const now = Date.now();
  return {
    id,
    enrolled: true,
    status: "available",
    eligible: true,
    costTier: 0,
    lastSeen: now,
    locality: "local",
    policyTags: [],
    resources: {
      cpuCores: 4,
      memoryMb: 4096,
      availableMemoryMb: 3072,
      gpus: [],
      operations: ["sha256"],
      ttlMs: 60_000,
    },
    resourcesExpiresAt: now + 60_000,
    ...overrides,
  };
}

const basePlanOptions = () => ({
  objective: "Update the project landing page",
  agent: "opencode",
  repo: "sudoloco",
  inspectInput: "inspect sample",
  editInput: "edit sample",
  testInput: "test sample",
  select: () => enrolledNode("node-a"),
  now: Date.now(),
});

test("FR-002: builds a validated inspect -> edit -> test DAG on an eligible enrolled pull node", () => {
  const options = basePlanOptions();
  const plan = buildProjectPlan(options);

  assert.equal(plan.objective, options.objective);
  assert.equal(plan.agent, options.agent);
  assert.deepEqual(
    plan.tasks.map((task) => task.id),
    ["inspect", "edit", "test"],
  );
  assert.deepEqual(plan.tasks.map((task) => task.dependsOn), [[], ["inspect"], ["edit"]]);
  assert.deepEqual(plan.tasks.map((task) => task.input), [
    options.inspectInput,
    options.editInput,
    options.testInput,
  ]);
  for (const task of plan.tasks) {
    assert.equal(task.node, "node-a");
    assert.equal(task.operation, "sha256");
    assert.equal(task.approval, true, "pull tasks always require approval");
    assert.match(task.title, /sudoloco/);
    assert.ok(task.title.length <= 160);
  }
  assert.deepEqual(Object.keys(plan).sort(), ["agent", "objective", "tasks"]);
  assert.deepEqual(
    Object.keys(plan.tasks[0]).sort(),
    ["approval", "dependsOn", "id", "input", "node", "operation", "title"],
  );

  // The generated object is directly accepted by the coordinator graph.
  const graph = createGraph("plan-graph", plan, ["node-a"], 1_000);
  assert.equal(graph.tasks.length, 3);
  settle(graph, 1_000);
  assert.equal(graph.status, "approval");
  assert.deepEqual(graph.tasks.map((task) => task.status), [
    "approval",
    "waiting",
    "waiting",
  ]);
});

test("FR-002: selector criteria can pick from enrolled candidates and pass criteria to callbacks", () => {
  const now = Date.now();
  const cheap = enrolledNode("cheap", {
    costTier: 0,
    lastSeen: now,
    resources: {
      cpuCores: 2,
      memoryMb: 1024,
      availableMemoryMb: 512,
      gpus: [],
      operations: ["sha256"],
      ttlMs: 60_000,
    },
    resourcesExpiresAt: now + 60_000,
  });
  const trusted = enrolledNode("trusted", {
    costTier: 5,
    policyTags: ["trusted"],
    resources: {
      cpuCores: 8,
      memoryMb: 8192,
      availableMemoryMb: 8192,
      gpus: [],
      operations: ["sha256"],
      ttlMs: 60_000,
    },
    resourcesExpiresAt: now + 60_000,
  });
  const stale = enrolledNode("stale", { resourcesExpiresAt: now - 1 });

  const defaultPick = buildProjectPlan({
    ...basePlanOptions(),
    select: [stale, cheap, trusted],
    now,
  });
  assert.equal(defaultPick.tasks[0].node, "cheap");

  const filtered = buildProjectPlan({
    ...basePlanOptions(),
    select: {
      candidates: [stale, cheap, trusted],
      requiredPolicyTags: ["trusted"],
      minCpuCores: 4,
      minMemoryMb: 4096,
    },
    now,
  });
  assert.equal(filtered.tasks[1].node, "trusted");

  let observedCriteria;
  const callback = buildProjectPlan({
    ...basePlanOptions(),
    select: (criteria) => {
      observedCriteria = criteria;
      return { selected: trusted };
    },
    now,
  });
  assert.deepEqual(observedCriteria, { operation: "sha256" });
  assert.equal(callback.tasks[2].node, "trusted");

  // A selector may also return a bare node ID or an already-computed result.
  assert.equal(
    buildProjectPlan({ ...basePlanOptions(), select: () => "clean-node" })
      .tasks[0].node,
    "clean-node",
  );
  assert.equal(
    buildProjectPlan({
      ...basePlanOptions(),
      select: { selected: cheap, eligible: [cheap], rejected: [] },
    }).tasks[0].node,
    "cheap",
  );
});

test("FR-002: edit approval is mandatory and non-pull nodes only relax non-edit stages", () => {
  const options = basePlanOptions();
  throwsProblem(
    () => buildProjectPlan({ ...options, editApproval: false }),
    400,
    /approval/i,
  );
  throwsProblem(
    () => buildProjectPlan({ ...options, editApproval: "yes" }),
    400,
    /approval/i,
  );

  const workerPlan = buildProjectPlan({
    ...options,
    select: () => ({ ...enrolledNode("worker-1"), executor: "worker" }),
  });
  assert.deepEqual(workerPlan.tasks.map((task) => task.approval), [
    false,
    true,
    false,
  ]);
});

test("FR-002: rejects invalid inputs, missing selectors, and unusable nodes", () => {
  const options = basePlanOptions();
  throwsProblem(() => buildProjectPlan(null), 400);
  throwsProblem(() => buildProjectPlan([]), 400);

  for (const patch of [
    { objective: "" },
    { objective: "   " },
    { objective: "x".repeat(2049) },
    { objective: "bad\u0000objective" },
    { agent: "" },
    { agent: "bad agent" },
    { agent: "agent/name" },
    { repo: "" },
    { repo: "x".repeat(513) },
    { repo: "bad\u007frepo" },
    { inspectInput: "" },
    { inspectInput: "x".repeat(1025) },
    { inspectInput: "é".repeat(513) },
    { editInput: "bad\u001finput" },
    { editInput: 42 },
    { testInput: null },
    { now: Number.NaN },
  ]) {
    throwsProblem(() => buildProjectPlan({ ...options, ...patch }), 400);
  }

  // Exactly 1024 UTF-8 bytes is allowed.
  assert.doesNotThrow(() =>
    buildProjectPlan({ ...options, inspectInput: "é".repeat(512) }),
  );

  for (const [select, status] of [
    [undefined, 400],
    [null, 400],
    [{}, 400],
    [() => null, 409],
    [() => ({ selected: null }), 409],
    [() => ({ id: "node-a", enrolled: false }), 409],
    [() => ({ id: "node-a", eligible: false }), 409],
    [() => ({ id: "node-a", status: "stale" }), 409],
    [() => ({ id: "bad id", status: "available" }), 400],
    [() => "edge", 400],
    [() => "auto", 400],
    [async () => enrolledNode("node-a"), 400],
  ]) {
    throwsProblem(
      () => buildProjectPlan({ ...options, select }),
      status,
    );
  }

  throwsProblem(() => buildProjectPlan({ ...options, select: [] }), 409);
  throwsProblem(
    () =>
      buildProjectPlan({
        ...options,
        select: () => "node-a",
        editApproval: null,
      }),
    400,
    /approval/i,
  );
  throwsProblem(
    () => buildProjectPlan({ ...options, select: [enrolledNode("stale", { resourcesExpiresAt: 0 })] }),
    409,
    /eligible/i,
  );
  throwsProblem(
    () => buildProjectPlan({ ...options, select: () => ({ selected: null }) }),
    409,
  );
});

function progressWorkflow(overrides = {}) {
  return {
    id: "wf-progress",
    status: "running",
    revision: 5,
    updatedAt: 500,
    tasks: [
      {
        id: "inspect",
        status: "running",
        revision: 5,
        dependsOn: [],
      },
    ],
    events: [
      { id: 1, at: 100, actor: "owner", type: "workflow_created" },
      { id: 2, at: 200, actor: "owner", type: "task_created", taskId: "inspect" },
      { id: 3, at: 300, actor: "node/n1", type: "claimed", taskId: "inspect" },
      { id: 4, at: 400, actor: "node/n1", type: "progress", taskId: "inspect" },
      { id: 5, at: 500, actor: "node/n1", type: "progress", taskId: "inspect" },
    ],
    ...overrides,
  };
}

test("FR-012: returns incremental event pages with cursor, revision, and status", () => {
  const workflow = progressWorkflow();
  const before = JSON.stringify(workflow);

  const first = sliceProgressEvents(workflow, {
    cursor: 0,
    limit: 2,
    now: 1_000,
  });
  assert.deepEqual(
    first.events.map((event) => event.id),
    [1, 2],
  );
  assert.equal(first.nextCursor, 2);
  assert.equal(first.revision, 5);
  assert.equal(first.status, "running");
  assert.equal(first.stale, false);
  assert.equal(first.staleReason, null);

  const second = sliceProgressEvents(workflow, {
    cursor: first.nextCursor,
    limit: 2,
    now: 1_000,
  });
  assert.deepEqual(
    second.events.map((event) => event.id),
    [3, 4],
  );
  assert.equal(second.nextCursor, 4);

  const last = sliceProgressEvents(workflow, {
    cursor: second.nextCursor,
    limit: 10,
    now: 1_000,
  });
  assert.deepEqual(
    last.events.map((event) => event.id),
    [5],
  );
  assert.equal(last.nextCursor, 5);

  const empty = sliceProgressEvents(workflow, {
    cursor: 5,
    now: 1_000,
  });
  assert.deepEqual(empty.events, []);
  assert.equal(empty.nextCursor, 5);

  // Out-of-order input events still page in ascending ID order.
  const shuffled = progressWorkflow({
    events: [...workflow.events].reverse(),
  });
  const sorted = sliceProgressEvents(shuffled, { cursor: 2, limit: 10, now: 1_000 });
  assert.deepEqual(
    sorted.events.map((event) => event.id),
    [3, 4, 5],
  );
  assert.equal(JSON.stringify(workflow), before, "workflow is not mutated");
});

test("FR-012: marks stale active workflows and stale running tasks clearly", () => {
  const workflow = progressWorkflow();

  const fresh = sliceProgressEvents(workflow, {
    now: 500 + 29_999,
    staleAfterMs: 30_000,
  });
  assert.equal(fresh.stale, false);
  assert.equal(fresh.staleReason, null);

  const atBoundary = sliceProgressEvents(workflow, {
    now: 500 + 30_000,
    staleAfterMs: 30_000,
  });
  assert.equal(atBoundary.stale, true);
  assert.match(atBoundary.staleReason, /Running task inspect/);
  assert.match(atBoundary.staleReason, /30000ms/);

  const queued = progressWorkflow({
    status: "queued",
    tasks: [{ id: "edit", status: "waiting", dependsOn: ["inspect"] }],
  });
  const workflowStale = sliceProgressEvents(queued, {
    now: 500 + 45_000,
    staleAfterMs: 30_000,
  });
  assert.equal(workflowStale.stale, true);
  assert.match(workflowStale.staleReason, /Active workflow queued/);
  assert.match(workflowStale.staleReason, /45000ms/);

  // A different task's recent comment keeps the workflow fresh but does not
  // hide a running task that stopped progressing.
  const stuck = progressWorkflow({
    updatedAt: 30_500,
    events: [
      ...workflow.events,
      {
        id: 6,
        at: 30_500,
        actor: "owner",
        type: "commented",
        taskId: "edit",
        comment: "Still working?",
      },
    ],
    revision: 6,
    tasks: [
      { id: "inspect", status: "running", revision: 5, dependsOn: [] },
      { id: "edit", status: "waiting", dependsOn: ["inspect"] },
    ],
  });
  const taskStale = sliceProgressEvents(stuck, {
    now: 30_501,
    staleAfterMs: 30_000,
  });
  assert.equal(taskStale.stale, true);
  assert.match(taskStale.staleReason, /Running task inspect/);
  assert.match(taskStale.staleReason, /30001ms/);

  // Running task timestamps can also come from the task record.
  const taskClock = progressWorkflow({
    tasks: [
      {
        id: "inspect",
        status: "running",
        updatedAt: 29_900,
        dependsOn: [],
      },
    ],
  });
  const freshFromTask = sliceProgressEvents(taskClock, {
    now: 30_000,
    staleAfterMs: 30_000,
  });
  assert.equal(freshFromTask.stale, false);

  const noTimestamp = progressWorkflow({
    updatedAt: undefined,
    createdAt: undefined,
    events: [{ id: 1, actor: "owner", type: "workflow_created" }],
  });
  const unknownProgress = sliceProgressEvents(noTimestamp, {
    now: 10_000,
  });
  assert.equal(unknownProgress.stale, true);
  assert.match(unknownProgress.staleReason, /no recorded progress/i);
});

test("FR-012: terminal workflows are not stale and malformed progress requests are rejected", () => {
  const terminal = progressWorkflow({
    status: "completed",
    tasks: [{ id: "inspect", status: "completed", dependsOn: [] }],
  });
  const old = sliceProgressEvents(terminal, {
    now: 10_000_000,
    staleAfterMs: 30_000,
  });
  assert.equal(old.stale, false);
  assert.equal(old.staleReason, null);
  assert.equal(old.status, "completed");

  // An old terminal workflow never becomes stale, but a running task still
  // exposes its own stalled progress.
  const inconsistent = progressWorkflow({ status: "completed" });
  const stalled = sliceProgressEvents(inconsistent, {
    now: 10_000_000,
    staleAfterMs: 30_000,
  });
  assert.equal(stalled.stale, true);
  assert.match(stalled.staleReason, /Running task inspect/);

  const workflow = progressWorkflow();
  throwsProblem(() => sliceProgressEvents(null), 400);
  throwsProblem(() => sliceProgressEvents({ ...workflow, events: null }), 400);
  throwsProblem(() => sliceProgressEvents({ ...workflow, status: "" }), 400);
  throwsProblem(() => sliceProgressEvents({ ...workflow, tasks: {} }), 400);
  throwsProblem(
    () => sliceProgressEvents({ ...workflow, events: [{ id: 0, at: 1 }] }),
    400,
  );
  throwsProblem(
    () => sliceProgressEvents({ ...workflow, revision: -1 }),
    400,
  );
  throwsProblem(() => sliceProgressEvents(workflow, { cursor: -1 }), 400);
  throwsProblem(() => sliceProgressEvents(workflow, { cursor: 1.5 }), 400);
  throwsProblem(() => sliceProgressEvents(workflow, { limit: 0 }), 400);
  throwsProblem(() => sliceProgressEvents(workflow, { limit: 1001 }), 400);
  throwsProblem(() => sliceProgressEvents(workflow, { now: Number.NaN }), 400);
  throwsProblem(
    () => sliceProgressEvents(workflow, { staleAfterMs: 0 }),
    400,
  );
  throwsProblem(
    () => sliceProgressEvents(workflow, { staleAfterMs: 1.5 }),
    400,
  );

  // Revision can be derived from events when omitted.
  const derived = progressWorkflow({ revision: undefined });
  assert.equal(
    sliceProgressEvents(derived, { now: 1_000 }).revision,
    5,
  );
});

function revisionWorkflow(overrides = {}) {
  return {
    id: "wf-revise",
    objective: "Update documentation",
    agent: "opencode",
    status: "approval",
    revision: 6,
    tasks: [
      {
        id: "edit",
        title: "Edit docs",
        node: "node-a",
        operation: "sha256",
        input: "old input",
        dependsOn: ["inspect"],
        approval: false,
        status: "approval",
        revision: 6,
      },
    ],
    events: [
      { id: 1, at: 100, actor: "owner", type: "workflow_created" },
      { id: 2, at: 101, actor: "owner", type: "task_created", taskId: "edit" },
      {
        id: 3,
        at: 102,
        actor: "owner",
        type: "commented",
        taskId: "edit",
        comment: "Use a safer sample input",
      },
      {
        id: 4,
        at: 103,
        actor: "reviewer",
        type: "commented",
        taskId: "edit",
        comment: "Keep the output short",
      },
    ],
    ...overrides,
  };
}

test("FR-014: builds a validated revision payload from a human comment that requires fresh approval", () => {
  const workflow = revisionWorkflow();
  const before = JSON.stringify(workflow);
  const payload = buildAgentRevision(workflow, "edit", {
    commentEventId: 3,
    newInput: "safer sample",
    rationale: "Apply the owner's comment",
    agent: "opencode",
  });

  assert.equal(payload.workflowId, "wf-revise");
  assert.equal(payload.taskId, "edit");
  assert.equal(payload.revision, 6);
  assert.equal(payload.commentEventId, 3);
  assert.equal(payload.agent, "opencode");
  assert.equal(payload.input, "safer sample");
  assert.equal(payload.newInput, "safer sample");
  assert.equal(payload.priorInput, "old input");
  assert.equal(payload.rationale, "Apply the owner's comment");
  assert.equal(payload.comment, "Apply the owner's comment");
  assert.equal(payload.approval, true);
  assert.equal(payload.requiresApproval, true);
  assert.equal(JSON.stringify(workflow), before, "workflow is not mutated");

  // Both owner and reviewer comments are human comments.
  assert.doesNotThrow(() =>
    buildAgentRevision(workflow, "edit", {
      commentEventId: 4,
      newInput: "reviewer sample",
      rationale: "Use reviewer suggestion",
      agent: "opencode",
    }),
  );

  // Waiting and queued tasks are also revisable.
  for (const status of ["waiting", "queued"]) {
    const open = revisionWorkflow({
      status,
      tasks: [{ ...workflow.tasks[0], status }],
    });
    assert.equal(
      buildAgentRevision(open, "edit", {
        commentEventId: 3,
        newInput: "updated",
        rationale: "Still before execution",
        agent: "opencode",
      }).approval,
      true,
    );
  }
});

test("FR-014: integrates with durable graph comments and raises the task back to approval", () => {
  const graph = createGraph(
    "graph-revision",
    {
      objective: "Update a sample",
      agent: "opencode",
      tasks: [
        {
          id: "edit",
          title: "Edit sample",
          node: "node-a",
          operation: "sha256",
          input: "old",
          approval: true,
        },
      ],
    },
    ["node-a"],
    1_000,
  );
  settle(graph, 1_000);
  review(
    graph,
    "edit",
    "comment",
    { revision: graph.revision, comment: "Change the input before running" },
    "owner",
    1_001,
  );
  const commentId = graph.events.at(-1).id;
  assert.equal(graph.events.at(-1).type, "commented");

  const payload = buildAgentRevision(graph, "edit", {
    commentEventId: commentId,
    newInput: "new value",
    rationale: "Owner requested a different sample",
    agent: "opencode",
  });
  assert.equal(payload.revision, graph.revision);
  assert.equal(payload.input, "new value");
  assert.equal(payload.approval, true);
  assert.equal(payload.requiresApproval, true);

  // Applying the payload through the existing owner comment path records the
  // input change and keeps a fresh approval pending.
  review(
    graph,
    "edit",
    "comment",
    { revision: payload.revision, comment: payload.comment, input: payload.input },
    "owner",
    1_002,
  );
  const task = graph.tasks.find((item) => item.id === "edit");
  assert.equal(task.input, "new value");
  assert.equal(task.approval, true);
  assert.equal(task.status, "approval");
  assert.equal(graph.events.at(-2).type, "input_changed");
});

test("FR-014: rejects non-comments, agent-authored comments, closed tasks, and locked workflows", () => {
  const workflow = revisionWorkflow();
  const options = {
    commentEventId: 3,
    newInput: "new value",
    rationale: "Reason",
    agent: "opencode",
  };

  throwsProblem(() => buildAgentRevision(null, "edit", options), 400);
  throwsProblem(
    () => buildAgentRevision({ ...workflow, events: null }, "edit", options),
    400,
  );
  throwsProblem(
    () => buildAgentRevision({ ...workflow, tasks: null }, "edit", options),
    400,
  );
  throwsProblem(() => buildAgentRevision(workflow, "bad/id", options), 400);
  throwsProblem(() => buildAgentRevision(workflow, "missing", options), 404);
  throwsProblem(
    () => buildAgentRevision(workflow, "edit", { ...options, commentEventId: 0 }),
    400,
  );
  throwsProblem(
    () => buildAgentRevision(workflow, "edit", { ...options, commentEventId: 99 }),
    404,
  );
  throwsProblem(
    () => buildAgentRevision(workflow, "edit", { ...options, commentEventId: 1 }),
    409,
    /comment/i,
  );
  throwsProblem(
    () => buildAgentRevision(workflow, "edit", { ...options, commentEventId: 2 }),
    409,
    /comment/i,
  );
  throwsProblem(
    () =>
      buildAgentRevision(
        revisionWorkflow({
          events: [
            ...workflow.events,
            {
              id: 5,
              at: 104,
              actor: "reviewer",
              type: "commented",
              taskId: "inspect",
              comment: "Other task",
            },
          ],
          tasks: [
            ...workflow.tasks,
            { id: "inspect", status: "waiting", input: "old" },
          ],
        }),
        "edit",
        { ...options, commentEventId: 5 },
      ),
    409,
    /different task/i,
  );

  for (const actor of ["agent/opencode", "agent", "node/node-a", "coordinator", "system", "service/worker"]) {
    const machine = revisionWorkflow({
      events: [
        ...workflow.events,
        {
          id: 5,
          at: 105,
          actor,
          type: "commented",
          taskId: "edit",
          comment: "Not a human",
        },
      ],
    });
    throwsProblem(
      () =>
        buildAgentRevision(machine, "edit", {
          ...options,
          commentEventId: 5,
        }),
      403,
      /human/i,
    );
  }

  const running = revisionWorkflow({
    status: "running",
    tasks: [{ ...workflow.tasks[0], status: "running" }],
  });
  throwsProblem(
    () => buildAgentRevision(running, "edit", options),
    409,
    /executing|edited/i,
  );

  for (const status of [
    "completed",
    "cancelled",
    "denied",
    "failed",
    "disconnected",
  ]) {
    const closed = revisionWorkflow({
      status,
      tasks: [{ ...workflow.tasks[0], status }],
    });
    throwsProblem(
      () => buildAgentRevision(closed, "edit", options),
      409,
    );
  }

  // A closed workflow also refuses a still-open task record.
  throwsProblem(
    () =>
      buildAgentRevision(
        revisionWorkflow({ status: "cancelled" }),
        "edit",
        options,
      ),
    409,
    /closed/i,
  );

  const locked = revisionWorkflow({
    agent: "opencode",
    verifiedAgent: {
      agent: "opencode",
      expires: 9_999_999,
      keyId: "a".repeat(64),
    },
    tasks: [{ ...workflow.tasks[0], status: "approval" }],
  });
  throwsProblem(
    () => buildAgentRevision(locked, "edit", options),
    403,
    /signed/i,
  );

  for (const patch of [
    { newInput: "" },
    { newInput: "x".repeat(1025) },
    { newInput: "bad\u0000input" },
    { rationale: "" },
    { rationale: "   " },
    { rationale: "x".repeat(1025) },
    { rationale: "bad\u007frationale" },
    { rationale: 42 },
    { agent: "" },
    { agent: "bad agent" },
  ]) {
    throwsProblem(
      () => buildAgentRevision(workflow, "edit", { ...options, ...patch }),
      400,
    );
  }
});
