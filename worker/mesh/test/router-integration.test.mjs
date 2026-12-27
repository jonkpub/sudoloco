// Pure-Node integration tests for the worker fetch router, real CoordinatorDO,
// NodeRegistryDO and TaskDO classes, and in-memory SQLite storage.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  generateKeyPairSync,
  randomBytes,
  sign,
  timingSafeEqual,
} from "node:crypto";
import { registerHooks } from "node:module";
import { verifyHistoryChain } from "../src/history.mjs";
import { canonicalBundleJson } from "../src/governance.mjs";
import { digest } from "../src/crypto.mjs";
import { enrollStatement, requestStatement } from "../src/nodes.mjs";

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

function createEnv(t, extraEnv = {}) {
  const ownerKey = randomBytes(32).toString("hex");
  const pullKey = randomBytes(32).toString("hex");
  const coordinators = new Map();
  const tasks = new Map();
  let registryDo;
  const env = {
    ...extraEnv,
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

async function createWorkflow(env, ownerKey, extra = {}) {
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
      ...extra,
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

test("router integration: mesh topology, link registration and revocation", async (t) => {
  const { env, ownerKey } = createEnv(t);
  const unauthenticated = await call(env, "/v1/mesh/topology");
  assert.equal(unauthenticated.status, 401);

  const initialRes = await call(env, "/v1/mesh/topology", { token: ownerKey });
  assert.equal(initialRes.status, 200, await initialRes.clone().text());
  const initial = await initialRes.json();
  assert.ok(initial.nodes.some((node) => node.id === "laptop"));
  assert.deepEqual(initial.links, []);
  assert.deepEqual(initial.activeLinks, []);

  const expiresAt = Date.now() + 60_000;
  const registerRes = await call(env, "/v1/mesh/links", {
    method: "POST",
    token: ownerKey,
    body: {
      linkId: "link-1",
      sourceNode: "laptop",
      targetNode: "gpu-node",
      purpose: "stream model output",
      progress: 25,
      expiresAt,
      grantId: "grant-1",
      token: "RAW_SECRET_TOKEN",
    },
  });
  assert.equal(registerRes.status, 201, await registerRes.clone().text());
  const link = await registerRes.json();
  assert.equal(link.linkId, "link-1");
  assert.equal(link.status, "active");
  assert.equal(JSON.stringify(link).includes("RAW_SECRET_TOKEN"), false);

  const withLink = await (
    await call(env, "/v1/mesh/topology", { token: ownerKey })
  ).json();
  assert.equal(withLink.activeLinks.length, 1);
  assert.equal(withLink.links[0].progress, 25);
  assert.equal(JSON.stringify(withLink).includes("RAW_SECRET_TOKEN"), false);

  const revokeUnauthenticated = await call(
    env,
    "/v1/mesh/links/link-1/revoke",
    { method: "POST", body: {} },
  );
  assert.equal(revokeUnauthenticated.status, 401);

  const revokeRes = await call(env, "/v1/mesh/links/link-1/revoke", {
    method: "POST",
    token: ownerKey,
    body: { reason: "compromised" },
  });
  assert.equal(revokeRes.status, 200, await revokeRes.clone().text());
  const revoked = await revokeRes.json();
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.revokedBy, "owner");

  const after = await (
    await call(env, "/v1/mesh/topology", { token: ownerKey })
  ).json();
  assert.equal(after.activeLinks.length, 0);
  assert.equal(after.revokedLinks.length, 1);
  assert.equal(after.revokedLinks[0].linkId, "link-1");

  const missingRes = await call(env, "/v1/mesh/links/missing-link/revoke", {
    method: "POST",
    token: ownerKey,
    body: {},
  });
  assert.equal(missingRes.status, 404);
});

test("router integration: hardware attestation challenge binding and replay fencing", async (t) => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const trustedHardwareKeyHex = spki
    .subarray(spki.length - 32)
    .toString("hex");
  const measurement = "sha256:" + "c".repeat(64);
  const reviewerKey = randomBytes(32).toString("hex");
  const { env, ownerKey, pullKey } = createEnv(t, {
    MESH_REVIEWER: reviewerKey,
    MESH_HARDWARE_KEYS: JSON.stringify({
      laptop: { trustedHardwareKeyHex, approvedMeasurements: [measurement] },
    }),
  });

  const unauthenticated = await call(
    env,
    "/v1/nodes/laptop/attest-challenge",
    { method: "POST", body: {} },
  );
  assert.equal(unauthenticated.status, 401);

  const challengeRes = await call(
    env,
    "/v1/nodes/laptop/attest-challenge",
    { method: "POST", token: pullKey, body: { ttlMs: 30_000 } },
  );
  assert.equal(challengeRes.status, 200, await challengeRes.clone().text());
  const challenge = await challengeRes.json();
  assert.equal(challenge.nodeId, "laptop");
  assert.match(challenge.challengeNonce, /^[0-9a-f]{64}$/);
  assert.ok(challenge.expiresAt > challenge.issuedAt);

  const issuedAt = Date.now();
  const expiresAt = issuedAt + 30_000;
  const quote = {
    nodeId: "laptop",
    challengeNonce: challenge.challengeNonce,
    measurement,
    hardwareModel: "Secure Enclave / TPM 2.0",
    issuedAt,
    expiresAt,
  };
  const statement = JSON.stringify([
    "sudoloco-attest-v1",
    quote.nodeId,
    quote.challengeNonce,
    quote.measurement,
    quote.hardwareModel,
    quote.issuedAt,
    quote.expiresAt,
  ]);
  const signature = sign(
    null,
    Buffer.from(statement),
    privateKey,
  ).toString("hex");
  // Trust anchors come from server config only; body-supplied ones are ignored.
  const attestBody = { quote, signature };

  // Reviewer tokens must not call node attestation.
  const reviewerRes = await call(env, "/v1/nodes/laptop/attest", {
    method: "POST",
    token: reviewerKey,
    body: attestBody,
  });
  assert.equal(reviewerRes.status, 401);

  // A structured challenge binds verification to the route node ID.
  const wrongNodeRes = await call(env, "/v1/nodes/other-node/attest", {
    method: "POST",
    token: ownerKey,
    body: attestBody,
  });
  assert.equal(wrongNodeRes.status, 403);

  const attestRes = await call(env, "/v1/nodes/laptop/attest", {
    method: "POST",
    token: pullKey,
    body: attestBody,
  });
  assert.equal(attestRes.status, 200, await attestRes.clone().text());
  const verified = await attestRes.json();
  assert.equal(verified.verified, true);
  assert.equal(verified.nodeId, "laptop");
  assert.equal(verified.measurement, measurement);
  assert.equal(verified.challengeNonce, challenge.challengeNonce);

  // Replaying the consumed challenge/quote is rejected.
  const replayRes = await call(env, "/v1/nodes/laptop/attest", {
    method: "POST",
    token: pullKey,
    body: attestBody,
  });
  assert.equal(replayRes.status, 409, await replayRes.clone().text());

  // An unapproved measurement fails closed even with a valid signature.
  const challenge2Res = await call(
    env,
    "/v1/nodes/laptop/attest-challenge",
    { method: "POST", token: pullKey, body: {} },
  );
  assert.equal(challenge2Res.status, 200);
  const challenge2 = await challenge2Res.json();
  const quote2 = {
    ...quote,
    challengeNonce: challenge2.challengeNonce,
    measurement: "sha256:unapproved",
  };
  const statement2 = JSON.stringify([
    "sudoloco-attest-v1",
    quote2.nodeId,
    quote2.challengeNonce,
    quote2.measurement,
    quote2.hardwareModel,
    quote2.issuedAt,
    quote2.expiresAt,
  ]);
  const signature2 = sign(
    null,
    Buffer.from(statement2),
    privateKey,
  ).toString("hex");
  const unapprovedRes = await call(env, "/v1/nodes/laptop/attest", {
    method: "POST",
    token: pullKey,
    body: {
      quote: quote2,
      signature: signature2,
      // Attacker-supplied anchors must not widen the server-pinned measurements.
      approvedMeasurements: ["sha256:unapproved"],
    },
  });
  assert.equal(unapprovedRes.status, 403);
});

test("router integration: workflow budget read and revision-bound approval", async (t) => {
  const { env, ownerKey } = createEnv(t);
  const created = await createWorkflow(env, ownerKey, {
    budget: { maxSpend: 10, maxTasks: 4, maxCpuMinutes: 10 },
  });
  const workflowId = created.id;

  const missingAuth = await call(env, `/v1/workflows/${workflowId}/budget`);
  assert.equal(missingAuth.status, 401);

  const budgetRes = await call(
    env,
    `/v1/workflows/${workflowId}/budget`,
    { token: ownerKey },
  );
  assert.equal(budgetRes.status, 200, await budgetRes.clone().text());
  const budget = await budgetRes.json();
  assert.equal(budget.workflowId, workflowId);
  assert.equal(budget.maxSpend, 10);
  assert.equal(budget.maxTasks, 4);
  assert.equal(budget.maxCpuMinutes, 10);
  assert.equal(budget.spent, 0);
  assert.equal(budget.revision, 0);

  const approveRes = await call(
    env,
    `/v1/workflows/${workflowId}/budget/approve`,
    {
      method: "POST",
      token: ownerKey,
      body: { newMaxSpend: 20, revision: 0 },
    },
  );
  assert.equal(approveRes.status, 200, await approveRes.clone().text());
  const approved = await approveRes.json();
  assert.equal(approved.maxSpend, 20);
  assert.equal(approved.revision, 1);
  assert.equal(approved.approvals.length, 1);
  assert.equal(approved.approvals[0].actor, "owner");
  assert.equal(approved.approvals[0].priorMaxSpend, 10);
  assert.equal(approved.approvals[0].newMaxSpend, 20);

  const staleRes = await call(
    env,
    `/v1/workflows/${workflowId}/budget/approve`,
    {
      method: "POST",
      token: ownerKey,
      body: { newMaxSpend: 30, revision: 0 },
    },
  );
  assert.equal(staleRes.status, 409);

  const wrongMethod = await call(
    env,
    `/v1/workflows/${workflowId}/budget`,
    { method: "POST", token: ownerKey, body: {} },
  );
  assert.equal(wrongMethod.status, 405);

  // Workflows created without an explicit budget get a bounded default ledger.
  const plain = await createWorkflow(env, ownerKey);
  const defaultRes = await call(env, `/v1/workflows/${plain.id}/budget`, {
    token: ownerKey,
  });
  assert.equal(defaultRes.status, 200);
  const defaultBudget = await defaultRes.json();
  assert.equal(defaultBudget.workflowId, plain.id);
  assert.equal(defaultBudget.maxSpend, 0);
  assert.equal(defaultBudget.revision, 0);
});

test("router integration: signed policy bundle load, readback and downgrade rejection", async (t) => {
  const publisher = generateKeyPairSync("ed25519");
  const publicKey = publisher.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const { env, ownerKey } = createEnv(t, {
    MESH_POLICY_PUBLISHERS: JSON.stringify({ acme: publicKey }),
  });
  const signBundle = (bundle) =>
    sign(
      null,
      Buffer.from(canonicalBundleJson(bundle), "utf8"),
      publisher.privateKey,
    ).toString("hex");

  const unauth = await call(env, "/v1/policy/bundles");
  assert.equal(unauth.status, 401);

  const emptyRes = await call(env, "/v1/policy/bundles", {
    token: ownerKey,
  });
  assert.equal(emptyRes.status, 200, await emptyRes.clone().text());
  const empty = await emptyRes.json();
  assert.equal(empty.active, null);
  assert.equal(empty.pinnedVersion, null);

  const bundle = {
    version: "2.0.0",
    publisherId: "acme",
    policyRevision: "rev-2",
    rules: [
      {
        decision: "allow",
        reason: "reads allowed",
        match: { operation: "read" },
      },
    ],
  };
  const loadRes = await call(env, "/v1/policy/bundles", {
    method: "POST",
    token: ownerKey,
    body: { bundle, signature: signBundle(bundle) },
  });
  assert.equal(loadRes.status, 200, await loadRes.clone().text());
  const loaded = await loadRes.json();
  assert.equal(loaded.ok, true);
  assert.equal(loaded.reason, "loaded");
  assert.equal(loaded.version, "2.0.0");
  assert.match(loaded.digest, /^[0-9a-f]{64}$/);

  const state = await (
    await call(env, "/v1/policy/bundles", { token: ownerKey })
  ).json();
  assert.equal(state.active.version, "2.0.0");
  assert.equal(state.active.policyRevision, "rev-2");
  assert.equal(state.activeDigest, loaded.digest);
  assert.equal(state.history.length, 1);

  const downgrade = {
    version: "1.0.0",
    publisherId: "acme",
    policyRevision: "rev-1",
    rules: [{ decision: "deny", reason: "downgraded" }],
  };
  const downgradeRes = await call(env, "/v1/policy/bundles", {
    method: "POST",
    token: ownerKey,
    body: { bundle: downgrade, signature: signBundle(downgrade) },
  });
  assert.equal(downgradeRes.status, 409, await downgradeRes.clone().text());
  const downgraded = await downgradeRes.json();
  assert.equal(downgraded.reason, "version-downgrade");
  assert.equal(downgraded.error, "version-downgrade");

  const after = await (
    await call(env, "/v1/policy/bundles", { token: ownerKey })
  ).json();
  assert.equal(after.active.version, "2.0.0");
  assert.equal(after.history.length, 1);

  const untrusted = { ...downgrade, version: "3.0.0", publisherId: "unknown" };
  const untrustedRes = await call(env, "/v1/policy/bundles", {
    method: "POST",
    token: ownerKey,
    body: { bundle: untrusted, signature: signBundle(untrusted) },
  });
  assert.equal(untrustedRes.status, 403);

  const tampered = { ...bundle, version: "3.0.0" };
  const tamperedRes = await call(env, "/v1/policy/bundles", {
    method: "POST",
    token: ownerKey,
    body: { bundle: tampered, signature: signBundle(bundle) },
  });
  assert.equal(tamperedRes.status, 403);
  const finalState = await (
    await call(env, "/v1/policy/bundles", { token: ownerKey })
  ).json();
  assert.equal(finalState.active.version, "2.0.0");
});

test("router integration: attestation fails closed without server-configured trust anchors", async (t) => {
  const { env, pullKey } = createEnv(t);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const trustedHardwareKeyHex = spki.subarray(spki.length - 32).toString("hex");
  const ch = await (
    await call(env, "/v1/nodes/laptop/attest-challenge", { method: "POST", token: pullKey, body: {} })
  ).json();
  const quote = {
    nodeId: "laptop",
    challengeNonce: ch.challengeNonce,
    measurement: "sha256:" + "d".repeat(64),
    hardwareModel: "TPM",
    issuedAt: Date.now(),
    expiresAt: Date.now() + 30_000,
  };
  const signature = sign(
    null,
    Buffer.from(
      JSON.stringify([
        "sudoloco-attest-v1",
        quote.nodeId,
        quote.challengeNonce,
        quote.measurement,
        quote.hardwareModel,
        quote.issuedAt,
        quote.expiresAt,
      ]),
    ),
    privateKey,
  ).toString("hex");
  const res = await call(env, "/v1/nodes/laptop/attest", {
    method: "POST",
    token: pullKey,
    body: {
      quote,
      signature,
      trustedHardwareKeyHex,
      approvedMeasurements: [quote.measurement],
    },
  });
  assert.equal(res.status, 503, await res.clone().text());
});

function makeNodeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const endpointId = spki.subarray(spki.length - 32).toString("hex");
  return {
    endpointId,
    signBytes: (msg) => sign(null, Buffer.from(msg), privateKey).toString("hex"),
  };
}

async function enrollPullNode(env, ownerKey, nodeId, kp) {
  const inviteRes = await call(env, "/v1/nodes/invite", {
    method: "POST",
    token: ownerKey,
    body: { nodeId, ttlMs: 60_000, policyTags: ["trusted"] },
  });
  assert.equal(inviteRes.status, 201, await inviteRes.clone().text());
  const { invite } = await inviteRes.json();
  const now = Date.now();
  const nonce = randomBytes(16).toString("hex");
  const inviteHash = await digest(invite);
  const enrollRes = await call(env, "/v1/nodes/enroll", {
    method: "POST",
    body: {
      invite,
      nodeId,
      endpointId: kp.endpointId,
      timestamp: now,
      nonce,
      signature: kp.signBytes(
        enrollStatement(origin, nodeId, kp.endpointId, inviteHash, now, nonce),
      ),
      locality: "lab",
      costTier: 1,
      resources: {
        cpuCores: 2,
        memoryMb: 4096,
        operations: ["sha256"],
        ttlMs: 60_000,
      },
    },
  });
  assert.equal(enrollRes.status, 201, await enrollRes.clone().text());
}

async function signedNodeCall(env, path, nodeId, kp, body) {
  const raw = JSON.stringify(body);
  const timestamp = Date.now();
  const nonce = randomBytes(16).toString("hex");
  const bodyDigest = await digest(raw);
  const header =
    `${timestamp}.${nonce}.` +
    kp.signBytes(
      requestStatement(
        origin,
        nodeId,
        kp.endpointId,
        "POST",
        path,
        timestamp,
        nonce,
        bodyDigest,
      ),
    );
  return worker.fetch(
    new Request(origin + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sudoloco-Node-Auth": header,
      },
      body: raw,
    }),
    env,
  );
}

test("router integration: enrolled Ed25519 node claims, completes, attests, and transfers", async (t) => {
  const source = makeNodeKey();
  const dest = makeNodeKey();
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const trustedHardwareKeyHex = spki.subarray(spki.length - 32).toString("hex");
  const measurement = "sha256:" + "e".repeat(64);
  const { env, ownerKey } = createEnv(t, {
    MESH_HARDWARE_KEYS: JSON.stringify({
      "enroll-src": {
        trustedHardwareKeyHex,
        approvedMeasurements: [measurement],
      },
    }),
  });
  await enrollPullNode(env, ownerKey, "enroll-src", source);
  await enrollPullNode(env, ownerKey, "enroll-dst", dest);

  const created = await call(env, "/v1/workflows", {
    method: "POST",
    token: ownerKey,
    body: {
      objective: "Enrolled node hash",
      agent: "planner",
      tasks: [
        {
          id: "src",
          title: "Hash on enrolled source",
          node: "enroll-src",
          operation: "sha256",
          input: "hello-enrolled",
          approval: true,
        },
      ],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  let workflow = await created.json();
  const approved = await call(
    env,
    `/v1/workflows/${workflow.id}/tasks/src/approve`,
    {
      method: "POST",
      token: ownerKey,
      body: { revision: workflow.revision },
    },
  );
  assert.equal(approved.status, 200, await approved.clone().text());
  workflow = await approved.json();

  const claimRes = await signedNodeCall(
    env,
    "/v1/nodes/enroll-src/claim",
    "enroll-src",
    source,
    { workflowId: workflow.id },
  );
  assert.equal(claimRes.status, 200, await claimRes.clone().text());
  const claimed = await claimRes.json();
  assert.equal(claimed.task.id, "src");
  assert.equal(typeof claimed.grant.signature, "string");
  assert.equal(claimed.grant.signature.length, 64);

  const output = await digest("hello-enrolled");
  const completeRes = await signedNodeCall(
    env,
    "/v1/nodes/enroll-src/complete",
    "enroll-src",
    source,
    { workflowId: workflow.id, grant: claimed.grant, ok: true, output },
  );
  assert.equal(completeRes.status, 200, await completeRes.clone().text());
  workflow = await (
    await call(env, `/v1/workflows/${workflow.id}`, { token: ownerKey })
  ).json();
  assert.equal(workflow.tasks[0].status, "completed");

  const challengeRes = await signedNodeCall(
    env,
    "/v1/nodes/enroll-src/attest-challenge",
    "enroll-src",
    source,
    {},
  );
  assert.equal(challengeRes.status, 200, await challengeRes.clone().text());
  const challenge = await challengeRes.json();
  const quote = {
    nodeId: "enroll-src",
    challengeNonce: challenge.challengeNonce,
    measurement,
    hardwareModel: "TPM",
    issuedAt: Date.now(),
    expiresAt: Date.now() + 30_000,
  };
  const attestSig = sign(
    null,
    Buffer.from(
      JSON.stringify([
        "sudoloco-attest-v1",
        quote.nodeId,
        quote.challengeNonce,
        quote.measurement,
        quote.hardwareModel,
        quote.issuedAt,
        quote.expiresAt,
      ]),
    ),
    privateKey,
  ).toString("hex");
  const attestRes = await signedNodeCall(
    env,
    "/v1/nodes/enroll-src/attest",
    "enroll-src",
    source,
    { quote, signature: attestSig },
  );
  assert.equal(attestRes.status, 200, await attestRes.clone().text());

  const transferReq = await call(env, `/v1/workflows/${workflow.id}/transfers`, {
    method: "POST",
    token: ownerKey,
    body: {
      revision: workflow.revision,
      taskId: "src",
      source: "enroll-src",
      destination: "enroll-dst",
      sha256: output,
      bytes: Buffer.byteLength("hello-enrolled"),
    },
  });
  assert.equal(transferReq.status, 200, await transferReq.clone().text());
  const requested = await transferReq.json();
  const approvedXfer = await call(
    env,
    `/v1/workflows/${workflow.id}/transfers/${requested.transfer.id}/approve`,
    {
      method: "POST",
      token: ownerKey,
      body: { revision: requested.revision },
    },
  );
  assert.equal(approvedXfer.status, 200, await approvedXfer.clone().text());

  const offerRes = await signedNodeCall(
    env,
    "/v1/nodes/enroll-src/transfer/offer",
    "enroll-src",
    source,
    { workflowId: workflow.id, transferId: requested.transfer.id },
  );
  assert.equal(offerRes.status, 200, await offerRes.clone().text());
  const offered = await offerRes.json();
  const uploadProof = source.signBytes(
    Buffer.from(
      JSON.stringify([
        "mesh-upload-v1",
        workflow.id,
        offered.grant.id,
        offered.grant.taskId,
        offered.grant.source,
        offered.grant.destination,
        offered.grant.sha256,
        offered.grant.bytes,
        offered.grant.nonce,
        offered.grant.expiresAt,
        offered.grant.operation,
      ]),
    ),
  );
  const payload = Buffer.from("hello-enrolled").toString("base64");
  const uploadRes = await signedNodeCall(
    env,
    "/v1/nodes/enroll-src/transfer/upload",
    "enroll-src",
    source,
    {
      workflowId: workflow.id,
      transferId: requested.transfer.id,
      grant: offered.grant,
      signature: uploadProof,
      data: payload,
    },
  );
  assert.equal(uploadRes.status, 200, await uploadRes.clone().text());

  const claimXfer = await signedNodeCall(
    env,
    "/v1/nodes/enroll-dst/transfer/claim",
    "enroll-dst",
    dest,
    { workflowId: workflow.id, transferId: requested.transfer.id },
  );
  assert.equal(claimXfer.status, 200, await claimXfer.clone().text());
  const claimedXfer = await claimXfer.json();
  const receiptProof = dest.signBytes(
    Buffer.from(
      JSON.stringify([
        "mesh-receipt-v1",
        workflow.id,
        claimedXfer.grant.id,
        claimedXfer.grant.taskId,
        claimedXfer.grant.source,
        claimedXfer.grant.destination,
        claimedXfer.grant.sha256,
        claimedXfer.grant.bytes,
        claimedXfer.grant.nonce,
        claimedXfer.grant.expiresAt,
        claimedXfer.grant.operation,
      ]),
    ),
  );
  const receiptRes = await signedNodeCall(
    env,
    "/v1/nodes/enroll-dst/transfer/receipt",
    "enroll-dst",
    dest,
    {
      workflowId: workflow.id,
      transferId: requested.transfer.id,
      grant: claimedXfer.grant,
      signature: receiptProof,
      sha256: output,
    },
  );
  assert.equal(receiptRes.status, 200, await receiptRes.clone().text());
});

test("router integration: MESH_HARDWARE_KEYS shorthand string is rejected", async (t) => {
  const { publicKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const { env, pullKey } = createEnv(t, {
    MESH_HARDWARE_KEYS: JSON.stringify({
      laptop: spki.subarray(spki.length - 32).toString("hex"),
    }),
  });
  const ch = await (
    await call(env, "/v1/nodes/laptop/attest-challenge", {
      method: "POST",
      token: pullKey,
      body: {},
    })
  ).json();
  const res = await call(env, "/v1/nodes/laptop/attest", {
    method: "POST",
    token: pullKey,
    body: {
      quote: {
        nodeId: "laptop",
        challengeNonce: ch.challengeNonce,
        measurement: "sha256:" + "f".repeat(64),
        hardwareModel: "TPM",
        issuedAt: Date.now(),
        expiresAt: Date.now() + 30_000,
      },
      signature: "00".repeat(64),
    },
  });
  assert.equal(res.status, 503, await res.clone().text());
  assert.match((await res.json()).error, /shorthand/);
});
