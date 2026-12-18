// FR-021 tamper-evident execution history and FR-016 cancellation reporting.
import test from "node:test";
import assert from "node:assert/strict";
import {
  GENESIS_HASH,
  chainEvents,
  exportRedactedHistory,
  redactEvent,
  verifyHistoryChain,
} from "../src/history.mjs";
import {
  acknowledgeCancellation,
  claim,
  complete,
  createGraph,
  getCancellationReport,
  review,
  settle,
} from "../src/graph.mjs";

const task = (id, node, dependsOn = [], input = "hello") => ({
  id,
  node,
  title: "Hash " + id,
  input,
  dependsOn,
  operation: "sha256",
  approval: false,
});

function historyWorkflow() {
  const at = 100;
  const w = createGraph(
    "history-1",
    {
      objective: "Verify history",
      agent: "planner",
      tasks: [task("t1", "edge", [], "top-secret-input")],
    },
    [],
    at,
  );
  settle(w, at);
  review(
    w,
    "t1",
    "comment",
    { revision: w.revision, comment: "replace input", input: "new-secret" },
    "owner",
    101,
  );
  review(w, "t1", "approve", { revision: w.revision }, "owner", 102);
  const { grant } = claim(w, "edge", 103);
  complete(
    w,
    "edge",
    { grant, ok: true, output: "ok", receipt: "sensitive-signature" },
    104,
  );
  return w;
}

test("FR-021: chain events, verify links and detect modification, deletion and reordering", async (t) => {
  const w = historyWorkflow();
  const original = structuredClone(w.events);
  const chained = await chainEvents(w.id, w.events);
  assert.deepEqual(w.events, original, "chainEvents must not mutate input");
  assert.equal(chained.length, w.events.length);
  assert.equal(chained[0].prevHash, GENESIS_HASH);
  for (let i = 1; i < chained.length; i++) {
    assert.equal(chained[i].prevHash, chained[i - 1].eventHash);
  }
  const verified = await verifyHistoryChain(w.id, chained);
  assert.deepEqual(verified, {
    ok: true,
    count: chained.length,
    headHash: chained.at(-1).eventHash,
  });

  // Deterministic chaining.
  assert.deepEqual(await chainEvents(w.id, w.events), chained);

  await t.test("modified event field", async () => {
    const copy = structuredClone(chained);
    copy[2].actor = "malicious";
    const result = await verifyHistoryChain(w.id, copy);
    assert.equal(result.ok, false);
    assert.equal(result.index, 2);
    assert.match(result.reason, /mismatch/);
  });

  await t.test("modified event detail", async () => {
    const copy = structuredClone(chained);
    const index = copy.findIndex((e) => e.type === "input_changed");
    assert.ok(index >= 0);
    copy[index].input = "tampered";
    const result = await verifyHistoryChain(w.id, copy);
    assert.equal(result.ok, false);
    assert.equal(result.index, index);
    assert.match(result.reason, /mismatch/);
  });

  await t.test("deleted event", async () => {
    const copy = structuredClone(chained);
    copy.splice(2, 1);
    const result = await verifyHistoryChain(w.id, copy);
    assert.equal(result.ok, false);
    assert.equal(result.index, 2);
    assert.match(result.reason, /mismatch/);
  });

  await t.test("reordered events", async () => {
    const copy = structuredClone(chained);
    [copy[1], copy[2]] = [copy[2], copy[1]];
    const result = await verifyHistoryChain(w.id, copy);
    assert.equal(result.ok, false);
    assert.equal(result.index, 1);
    assert.match(result.reason, /mismatch/);
  });

  await t.test("deleted first event", async () => {
    const copy = structuredClone(chained);
    copy.shift();
    const result = await verifyHistoryChain(w.id, copy);
    assert.equal(result.ok, false);
    assert.equal(result.index, 0);
  });

  await t.test("empty history verifies", async () => {
    const empty = await chainEvents(w.id, []);
    assert.deepEqual(await verifyHistoryChain(w.id, empty), {
      ok: true,
      count: 0,
      headHash: GENESIS_HASH,
    });
  });
});

test("FR-021: redacted export strips sensitive fields while preserving verification", async () => {
  const w = historyWorkflow();
  const chained = await chainEvents(w.id, w.events);
  const exported = await exportRedactedHistory(w);
  assert.equal(exported.workflowId, w.id);
  assert.equal(exported.redacted, true);
  assert.equal(exported.events.length, chained.length);

  const serialized = JSON.stringify(exported);
  for (const secret of [
    "top-secret-input",
    "new-secret",
    "sensitive-signature",
  ]) {
    assert.equal(serialized.includes(secret), false, "leaked " + secret);
  }
  assert.ok(exported.events.some((event) => event.type === "input_changed"));
  const changed = exported.events.find((e) => e.type === "input_changed");
  assert.equal(changed.input, "[redacted]");
  assert.equal(changed.priorInput, "[redacted]");
  assert.equal(changed.eventHash, chained.find((e) => e.type === "input_changed").eventHash);
  const completed = exported.events.find((e) => e.type === "completed");
  assert.equal(completed.receipt.signature, "[redacted]");
  assert.equal(completed.receipt.output, "ok");
  assert.equal(completed.eventHash, chained.find((e) => e.type === "completed").eventHash);
  assert.deepEqual(await verifyHistoryChain(w.id, exported.events), {
    ok: true,
    count: chained.length,
    headHash: chained.at(-1).eventHash,
  });

  // Direct redaction handles all sensitive fields and nested values.
  const event = {
    id: 1,
    at: 10,
    actor: "owner",
    type: "synthetic",
    input: "in",
    priorInput: "prior",
    token: "tok",
    signature: "sig",
    secret: "sec",
    ticket: "tic",
    nested: { token: "nested-token", keep: "visible" },
    prevHash: GENESIS_HASH,
    detailDigest: "a".repeat(64),
    eventHash: "b".repeat(64),
  };
  const redacted = redactEvent(event);
  for (const key of [
    "input",
    "priorInput",
    "token",
    "signature",
    "secret",
    "ticket",
  ]) {
    assert.equal(redacted[key], "[redacted]");
  }
  assert.equal(redacted.nested.token, "[redacted]");
  assert.equal(redacted.nested.keep, "visible");
  assert.equal(redacted.prevHash, event.prevHash);
  assert.equal(redacted.detailDigest, event.detailDigest);
  assert.equal(redacted.eventHash, event.eventHash);
  assert.equal(event.input, "in", "redactEvent must not mutate input");

  // Tampering with redacted core fields is still detected.
  const tamperedExport = structuredClone(exported.events);
  tamperedExport[1].type = "forged";
  const result = await verifyHistoryChain(w.id, tamperedExport);
  assert.equal(result.ok, false);
  assert.equal(result.index, 1);
});

test("FR-021: bounds event count and canonical nesting depth", async () => {
  const event = (extra = {}) => ({
    id: 1,
    at: 10,
    actor: "owner",
    type: "synthetic",
    ...extra,
  });
  const nested = (depth) => {
    let value = "leaf";
    for (let i = 0; i < depth; i++) value = { child: value };
    return value;
  };
  await assert.doesNotReject(() =>
    chainEvents("wf", [event({ deep: nested(16) })]),
  );
  await assert.rejects(
    () => chainEvents("wf", [event({ deep: nested(17) })]),
    (err) => err.status === 400,
  );

  await assert.doesNotReject(() =>
    chainEvents("wf", Array.from({ length: 10_000 }, () => event())),
  );
  await assert.rejects(
    () =>
      chainEvents(
        "wf",
        Array.from({ length: 10_001 }, () => event()),
      ),
    (err) => err.status === 400,
  );
});

test("FR-021: redacts expanded sensitive keys and strips prototype keys", async () => {
  const event = {
    id: 1,
    at: 10,
    actor: "owner",
    type: "synthetic",
    password: "pw-secret",
    passphrase: "pass-secret",
    credential: "cred-secret",
    apiKey: "api-secret",
    authorization: "Bearer auth-secret",
    cookie: "session=cookie-secret",
    privateKey: "private-secret",
    nested: {
      password: "nested-password",
      cookie: "nested-cookie",
      keep: "visible",
    },
    prevHash: GENESIS_HASH,
    detailDigest: "a".repeat(64),
    eventHash: "b".repeat(64),
  };
  const redacted = redactEvent(event);
  for (const key of [
    "password",
    "passphrase",
    "credential",
    "apiKey",
    "authorization",
    "cookie",
    "privateKey",
  ]) {
    assert.equal(redacted[key], "[redacted]", key);
  }
  assert.equal(redacted.nested.password, "[redacted]");
  assert.equal(redacted.nested.cookie, "[redacted]");
  assert.equal(redacted.nested.keep, "visible");
  const serialized = JSON.stringify(redacted);
  for (const secret of [
    "pw-secret",
    "pass-secret",
    "cred-secret",
    "api-secret",
    "auth-secret",
    "cookie-secret",
    "private-secret",
    "nested-password",
    "nested-cookie",
  ]) {
    assert.equal(serialized.includes(secret), false, secret);
  }

  const polluted = JSON.parse(
    '{"id":1,"at":10,"actor":"owner","type":"synthetic","__proto__":"proto-leak","nested":{"__proto__":{"polluted":true},"keep":"ok"}}',
  );
  const stripped = redactEvent(polluted);
  assert.equal(Object.hasOwn(stripped, "__proto__"), false);
  assert.equal(Object.hasOwn(stripped.nested, "__proto__"), false);
  assert.equal(stripped.nested.keep, "ok");
  assert.equal(({}).polluted, undefined);
  assert.equal(JSON.stringify(stripped).includes("proto-leak"), false);

  const chained = await chainEvents("wf", [polluted]);
  const exported = await exportRedactedHistory({
    id: "wf",
    events: [polluted],
  });
  assert.equal(JSON.stringify(exported).includes("proto-leak"), false);
  assert.equal(await verifyHistoryChain("wf", chained).then((r) => r.ok), true);
});

test("FR-016: cancellation acknowledgments clear unconfirmed execution and report unreachable descendants", () => {
  const workflow = {
    id: "cancel-1",
    objective: "Cancel descendants",
    agent: "planner",
    tasks: [
      task("a", "edge"),
      task("b", "linux", ["a"]),
      { ...task("c", "edge", ["b"]), approval: false },
    ],
  };
  const w = createGraph(workflow.id, workflow, ["linux"], 100, ["linux"]);
  settle(w, 100);
  const { task: running } = claim(w, "edge", 101);
  assert.equal(running.id, "a");
  assert.equal(running.status, "running");

  assert.throws(
    () => acknowledgeCancellation(w, "edge", "a", 110),
    (err) => err.status === 409,
  );

  review(w, null, "cancel", { revision: w.revision }, "owner", 110);
  const a = w.tasks.find((t) => t.id === "a");
  const b = w.tasks.find((t) => t.id === "b");
  const c = w.tasks.find((t) => t.id === "c");
  assert.equal(a.status, "cancelled");
  assert.equal(a.executionUnconfirmed, true);
  assert.equal(b.status, "cancelled");
  assert.equal(b.executionUnconfirmed, undefined);
  assert.equal(c.status, "cancelled");

  assert.deepEqual(getCancellationReport(w), {
    cancelledTasks: 3,
    acknowledged: 0,
    unreachableDescendants: ["a"],
  });

  assert.throws(
    () => acknowledgeCancellation(w, "linux", "a", 120),
    (err) => err.status === 403,
  );
  assert.throws(
    () => acknowledgeCancellation(w, "edge", "missing", 120),
    (err) => err.status === 404,
  );
  assert.throws(
    () => acknowledgeCancellation(w, "edge", "a", 120, []),
    (err) => err.status === 400,
  );

  const eventsBefore = w.events.length;
  const acknowledged = acknowledgeCancellation(w, "edge", "a", 120, {
    reason: "process exited",
    type: "not-allowed-override",
  });
  assert.equal(acknowledged.id, "a");
  assert.equal(acknowledged.executionUnconfirmed, false);
  assert.equal(acknowledged.cancelAckAt, 120);
  const ackEvent = w.events.at(-1);
  assert.equal(ackEvent.type, "cancellation_acknowledged");
  assert.equal(ackEvent.actor, "node/edge");
  assert.equal(ackEvent.taskId, "a");
  assert.equal(ackEvent.reason, "process exited");
  assert.equal(ackEvent.at, 120);
  assert.equal(w.events.length, eventsBefore + 1);

  // Duplicate acknowledgment is idempotent and does not add another event.
  acknowledgeCancellation(w, "edge", "a", 121);
  assert.equal(w.events.length, eventsBefore + 1);
  assert.equal(a.cancelAckAt, 120);

  assert.deepEqual(getCancellationReport(w), {
    cancelledTasks: 3,
    acknowledged: 1,
    unreachableDescendants: [],
  });

  // A cancelled waiting descendant owned by another node can also acknowledge.
  acknowledgeCancellation(w, "linux", "b", 122, { evidence: "stopped" });
  assert.equal(b.cancelAckAt, 122);
  assert.equal(b.executionUnconfirmed, false);
  assert.deepEqual(getCancellationReport(w), {
    cancelledTasks: 3,
    acknowledged: 2,
    unreachableDescendants: [],
  });
});
