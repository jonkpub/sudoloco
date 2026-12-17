// Pure-Node integration tests for the worker fetch router, real CoordinatorDO,
// NodeRegistryDO and TaskDO classes, and in-memory SQLite storage.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { registerHooks } from "node:module";
import { verifyHistoryChain } from "../src/history.mjs";

if (typeof crypto.subtle.timingSafeEqual !== "function") {
  crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(a, b);
}

const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers")
      return {
        url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env;}}",
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { default: worker, CoordinatorDO, NodeRegistryDO, TaskDO } = await import(
  "../src/index.mjs"
).finally(() => loader.deregister());

const origin = "https://mesh.example.invalid";

function makeCtx(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let alarm = null;
  return {
    storage: {
      sql: {
        exec(statement, ...args) {
          const query = db.prepare(statement);
          if (statement.trim().toUpperCase().startsWith("SELECT")) {
            const rows = query.all(...args);
            return { toArray: () => rows, one: () => rows[0] };
          }
          return { rowsWritten: query.run(...args).changes };
        },
      },
      transactionSync(run) {
        db.exec("BEGIN");
        try {
          const result = run();
          db.exec("COMMIT");
          return result;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      },
      async setAlarm(at) {
        alarm = at;
      },
      async deleteAlarm() {
        alarm = null;
      },
      getAlarm() {
        return alarm;
      },
    },
  };
}

function createEnv(t) {
  const ownerKey = randomBytes(32).toString("hex");
  const pullKey = randomBytes(32).toString("hex");
  const coordinators = new Map();
  const tasks = new Map();
  let registryDo;
  const env = {
    MESH_OWNER: ownerKey,
    MESH_NODES: JSON.stringify({ laptop: pullKey }),
    ASSETS: {
      fetch: async () => new Response("Not found", { status: 404 }),
    },
    REGISTRY: {
      getByName(name) {
        assert.equal(name, "workspace");
        return registryDo;
      },
    },
    WORKFLOWS: {
      getByName(id) {
        if (!coordinators.has(id))
          coordinators.set(id, new CoordinatorDO(makeCtx(t), env));
        return coordinators.get(id);
      },
    },
    TASKS: {
      getByName(name) {
        if (!tasks.has(name))
          tasks.set(name, new TaskDO(makeCtx(t), env));
        return tasks.get(name);
      },
    },
  };
  registryDo = new NodeRegistryDO(makeCtx(t), env);
  return { env, ownerKey, pullKey };
}

function call(env, path, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token !== undefined) headers.Authorization = "Bearer " + token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return worker.fetch(
    new Request(origin + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
}

async function createWorkflow(env, ownerKey) {
  const res = await call(env, "/v1/workflows", {
    method: "POST",
    token: ownerKey,
    body: {
      objective: "Router integration workflow",
      agent: "planner",
      tasks: [
        {
          id: "t1",
          title: "Hash integration input",
          node: "laptop",
          operation: "sha256",
          input: "initial-secret",
          approval: true,
        },
      ],
    },
  });
  assert.equal(res.status, 201, await res.clone().text());
  return res.json();
}

test("router integration: pull approval/claim, cancellation ack, history, progress and stale detection", async (t) => {
  const { env, ownerKey, pullKey } = createEnv(t);
  const created = await createWorkflow(env, ownerKey);
  const workflowId = created.id;
  assert.equal(created.status, "approval");
  assert.equal(created.tasks[0].status, "approval");

  // Add an input change so history contains sensitive input/priorInput fields.
  const commentRes = await call(
    env,
    `/v1/workflows/${workflowId}/tasks/t1/comment`,
    {
      method: "POST",
      token: ownerKey,
      body: {
        revision: created.revision,
        comment: "Use the updated input",
        input: "updated-secret",
      },
    },
  );
  assert.equal(commentRes.status, 200, await commentRes.clone().text());
  const changed = await commentRes.json();
  assert.equal(changed.tasks[0].input, "updated-secret");
  assert.equal(changed.status, "approval");

  const approveRes = await call(
    env,
    `/v1/workflows/${workflowId}/tasks/t1/approve`,
    {
      method: "POST",
      token: ownerKey,
      body: { revision: changed.revision },
    },
  );
  assert.equal(approveRes.status, 200, await approveRes.clone().text());
  const approved = await approveRes.json();
  assert.equal(approved.tasks[0].status, "queued");

  const claimRes = await call(env, "/v1/nodes/laptop/claim", {
    method: "POST",
    token: pullKey,
    body: { workflowId },
  });
  assert.equal(claimRes.status, 200, await claimRes.clone().text());
  const claimed = await claimRes.json();
  assert.equal(claimed.workflowId, workflowId);
  assert.equal(claimed.task.id, "t1");
  assert.equal(claimed.task.status, "running");
  assert.equal(typeof claimed.grant.nonce, "string");
  assert.equal(typeof claimed.grant.signature, "string");

  // Paginate progress from cursor 0 with limit 2 using nextCursor.
  const firstProgressRes = await call(
    env,
    `/v1/workflows/${workflowId}/progress?cursor=0&limit=2`,
    { token: ownerKey },
  );
  assert.equal(
    firstProgressRes.status,
    200,
    await firstProgressRes.clone().text(),
  );
  const firstPage = await firstProgressRes.json();
  assert.equal(firstPage.status, "running");
  assert.equal(firstPage.events.length, 2);
  assert.deepEqual(
    firstPage.events.map((event) => event.id),
    [1, 2],
  );
  assert.equal(firstPage.nextCursor, 2);

  const allEvents = [...firstPage.events];
  const pageCursors = [firstPage.nextCursor];
  let cursor = firstPage.nextCursor;
  let lastPage = firstPage;
  while (true) {
    const pageRes = await call(
      env,
      `/v1/workflows/${workflowId}/progress?cursor=${cursor}&limit=2`,
      { token: ownerKey },
    );
    assert.equal(pageRes.status, 200, await pageRes.clone().text());
    const page = await pageRes.json();
    lastPage = page;
    if (!page.events.length) break;
    allEvents.push(...page.events);
    assert.equal(page.nextCursor, page.events.at(-1).id);
    assert.ok(page.nextCursor > cursor);
    cursor = page.nextCursor;
    pageCursors.push(cursor);
  }
  assert.deepEqual(
    allEvents.map((event) => event.id),
    Array.from({ length: lastPage.revision }, (_, index) => index + 1),
  );
  assert.equal(allEvents.at(-1).type, "claimed");
  assert.deepEqual(pageCursors, [2, 4, 6, 7]);

  // A fresh active workflow is not stale with the default window, but a tiny
  // positive window flags the running task. staleAfterMs=0 is rejected by
  // validation (threshold must be a positive integer).
  const freshRes = await call(
    env,
    `/v1/workflows/${workflowId}/progress?cursor=0&limit=2&staleAfterMs=30000`,
    { token: ownerKey },
  );
  assert.equal(freshRes.status, 200);
  assert.equal((await freshRes.json()).stale, false);

  const zeroRes = await call(
    env,
    `/v1/workflows/${workflowId}/progress?cursor=0&limit=2&staleAfterMs=0`,
    { token: ownerKey },
  );
  assert.equal(zeroRes.status, 400);
  assert.match((await zeroRes.json()).error, /staleAfterMs/);

  await new Promise((resolve) => setTimeout(resolve, 5));
  const staleRes = await call(
    env,
    `/v1/workflows/${workflowId}/progress?cursor=0&limit=2&staleAfterMs=1`,
    { token: ownerKey },
  );
  assert.equal(staleRes.status, 200, await staleRes.clone().text());
  const stalePage = await staleRes.json();
  assert.equal(stalePage.stale, true);
  assert.equal(stalePage.status, "running");
  assert.match(stalePage.staleReason, /Running task t1/);

  // Cancel the active workflow and verify the running task is reported as
  // unreachable until the owning pull node acknowledges cancellation.
  const workflowRes = await call(env, `/v1/workflows/${workflowId}`, {
    token: ownerKey,
  });
  assert.equal(workflowRes.status, 200);
  const current = await workflowRes.json();
  const cancelRes = await call(env, `/v1/workflows/${workflowId}/cancel`, {
    method: "POST",
    token: ownerKey,
    body: { revision: current.revision },
  });
  assert.equal(cancelRes.status, 200, await cancelRes.clone().text());
  const cancelled = await cancelRes.json();
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.tasks[0].status, "cancelled");
  assert.equal(cancelled.tasks[0].executionUnconfirmed, true);

  const pendingRes = await call(
    env,
    `/v1/workflows/${workflowId}/cancellations`,
    { token: ownerKey },
  );
  assert.equal(pendingRes.status, 200, await pendingRes.clone().text());
  assert.deepEqual(await pendingRes.json(), {
    cancelledTasks: 1,
    acknowledged: 0,
    unreachableDescendants: ["t1"],
  });

  const ackRes = await call(env, "/v1/nodes/laptop/cancel-ack", {
    method: "POST",
    token: pullKey,
    body: {
      workflowId,
      taskId: "t1",
      detail: { reason: "process exited" },
    },
  });
  assert.equal(ackRes.status, 200, await ackRes.clone().text());
  assert.deepEqual(await ackRes.json(), {
    cancelledTasks: 1,
    acknowledged: 1,
    unreachableDescendants: [],
  });

  const clearedRes = await call(
    env,
    `/v1/workflows/${workflowId}/cancellations`,
    { token: ownerKey },
  );
  assert.equal(clearedRes.status, 200);
  assert.deepEqual(await clearedRes.json(), {
    cancelledTasks: 1,
    acknowledged: 1,
    unreachableDescendants: [],
  });

  // Exported history must remain verifiable while redacting sensitive inputs.
  const historyRes = await call(env, `/v1/workflows/${workflowId}/history`, {
    token: ownerKey,
  });
  assert.equal(historyRes.status, 200, await historyRes.clone().text());
  const history = await historyRes.json();
  assert.equal(history.workflowId, workflowId);
  assert.equal(history.status, "cancelled");
  assert.equal(history.redacted, true);
  assert.equal(history.events.length, lastPage.revision + 2);

  const serialized = JSON.stringify(history);
  assert.equal(serialized.includes("initial-secret"), false);
  assert.equal(serialized.includes("updated-secret"), false);
  const inputChanged = history.events.find(
    (event) => event.type === "input_changed",
  );
  assert.ok(inputChanged);
  assert.equal(inputChanged.input, "[redacted]");
  assert.equal(inputChanged.priorInput, "[redacted]");
  const acknowledged = history.events.find(
    (event) => event.type === "cancellation_acknowledged",
  );
  assert.ok(acknowledged);
  assert.equal(acknowledged.taskId, "t1");
  assert.equal(acknowledged.reason, "process exited");
  assert.ok(history.events.every((event) => event.redacted === true));

  const verified = await verifyHistoryChain(workflowId, history.events);
  assert.deepEqual(verified, {
    ok: true,
    count: history.events.length,
    headHash: history.events.at(-1).eventHash,
  });
});

test("router integration: missing or wrong bearer token gets 401 on history, progress, cancellations and cancel-ack", async (t) => {
  const { env, ownerKey } = createEnv(t);
  const created = await createWorkflow(env, ownerKey);
  const workflowId = created.id;
  const wrongToken = randomBytes(32).toString("hex");

  const protectedRequests = [
    ["GET", `/v1/workflows/${workflowId}/history`],
    ["GET", `/v1/workflows/${workflowId}/progress?cursor=0&limit=2`],
    ["GET", `/v1/workflows/${workflowId}/cancellations`],
    [
      "POST",
      "/v1/nodes/laptop/cancel-ack",
      { workflowId, taskId: "t1" },
    ],
  ];

  for (const [method, path, body] of protectedRequests) {
    for (const token of [undefined, wrongToken]) {
      const res = await call(env, path, { method, token, body });
      assert.equal(
        res.status,
        401,
        `${method} ${path} with ${token ? "wrong" : "missing"} token`,
      );
      const payload = await res.json();
      assert.equal(typeof payload.error, "string");
      assert.ok(payload.error.length > 0);
    }
  }
});
