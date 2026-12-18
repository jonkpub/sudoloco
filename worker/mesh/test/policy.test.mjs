// Pure-Node checks for bounded policy evaluation and signed capability
// issuance, delegation and executor enforcement.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluatePolicy,
  issueCapability,
  delegateCapability,
  enforceCapability,
  evaluatePsychoScriptInVm,
  validatePsychoScriptPolicy,
  validatePsychoScriptPolicyAsync,
} from "../src/policy.mjs";
import { digest } from "../src/crypto.mjs";

const key = "k".repeat(32);
const otherKey = "x".repeat(32);
const NOW = 1_700_000_000_000;
const WORKSPACE = "/workspace/task-1";

const capabilityFields = (overrides = {}) => ({
  principal: "principal-a",
  machine: "machine-1",
  taskId: "task-1",
  operation: "filesystem.write",
  resource: "src",
  policyRevision: "rev-7",
  maxDelegationDepth: 2,
  expiresAt: NOW + 60_000,
  now: NOW,
  ...overrides,
});

const enforceOptions = (cap, overrides = {}) => ({
  expectedMachine: cap.machine,
  expectedPrincipal: cap.principal,
  operation: cap.operation,
  resource: cap.resource,
  workspaceRoot: WORKSPACE,
  currentPolicyRevision: cap.policyRevision,
  consumedNonces: new Set(),
  now: NOW,
  ...overrides,
});

const assertResultShape = (result) => {
  assert.ok(result && typeof result === "object" && !Array.isArray(result));
  assert.deepEqual(Object.keys(result).sort(), [
    "decision",
    "policyRevision",
    "reason",
  ]);
  assert.ok(["allow", "deny", "ask"].includes(result.decision));
  assert.equal(typeof result.reason, "string");
  assert.ok(result.reason.length > 0);
};

const assertDenied = async (cap, options) => {
  const result = await enforceCapability(key, cap, options);
  assert.equal(result.allowed, false);
  assert.equal(typeof result.reason, "string");
  return result;
};

// ---------- FR-008: bounded policy evaluation ----------

test("policy evaluates allow, ask and deny with deny precedence", () => {
  const rules = {
    policyRevision: "rev-9",
    rules: [
      {
        decision: "allow",
        reason: "read allowed",
        match: { operation: "read", resource: { prefix: "src/" } },
      },
      { decision: "ask", reason: "write approval", match: { operation: "write" } },
      {
        decision: "deny",
        reason: "secret denied",
        match: { resource: { suffix: ".key" } },
      },
    ],
  };
  const allowed = evaluatePolicy(rules, {
    operation: "read",
    resource: "src/a.js",
  });
  assertResultShape(allowed);
  assert.deepEqual(allowed, {
    decision: "allow",
    reason: "read allowed",
    policyRevision: "rev-9",
  });
  const asked = evaluatePolicy(rules, {
    operation: "write",
    resource: "src/a.js",
  });
  assert.equal(asked.decision, "ask");
  assert.equal(asked.reason, "write approval");
  assert.equal(asked.policyRevision, "rev-9");
  const denied = evaluatePolicy(rules, {
    operation: "read",
    resource: "src/private.key",
  });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.reason, "secret denied");
  const unmatched = evaluatePolicy(rules, {
    operation: "read",
    resource: "tests/a.js",
  });
  assert.equal(unmatched.decision, "deny");
  assert.equal(unmatched.reason, "no-matching-rule");
});

test("deny overrides ask overrides allow regardless of rule order", () => {
  const rules = [
    { decision: "allow", reason: "a", match: { operation: "x" } },
    { decision: "ask", reason: "b", match: { operation: "x" } },
  ];
  let result = evaluatePolicy(rules, { operation: "x" });
  assertResultShape(result);
  assert.equal(result.decision, "ask");
  assert.equal(result.reason, "b");
  assert.equal(result.policyRevision, null);
  for (const extra of [
    { decision: "deny", reason: "d", match: { operation: "x" } },
    { decision: "deny", reason: "d" },
  ]) {
    result = evaluatePolicy([...rules, extra], { operation: "x" });
    assert.equal(result.decision, "deny");
    assert.equal(result.reason, "d");
  }
});

test("policy supports match operators, arrays, predicates and revision aliases", () => {
  const rules = {
    revision: 12,
    rules: [
      {
        decision: "allow",
        reason: "array match",
        match: { operation: ["read", "list"] },
      },
      {
        decision: "ask",
        reason: "nested operator",
        match: {
          operation: { in: ["write", "delete"] },
          resource: { prefix: "src/", exists: true },
          user: { equals: "alice" },
        },
      },
      {
        decision: "deny",
        reason: "missing field",
        match: { operation: "remove", deleted: { exists: false } },
      },
      {
        decision: "allow",
        reason: "predicate",
        match: { operation: "pred" },
        when: (ctx) =>
          typeof ctx.amount === "number" && ctx.amount <= 10 && ctx.ok === true,
      },
    ],
  };
  assert.deepEqual(evaluatePolicy(rules, { operation: "list" }), {
    decision: "allow",
    reason: "array match",
    policyRevision: 12,
  });
  assert.equal(
    evaluatePolicy(rules, {
      operation: "write",
      resource: "src/a",
      user: "alice",
    }).decision,
    "ask",
  );
  assert.equal(
    evaluatePolicy(rules, {
      operation: "write",
      resource: "src/a",
      user: "bob",
    }).decision,
    "deny",
  );
  assert.equal(
    evaluatePolicy(rules, { operation: "remove" }).reason,
    "missing field",
  );
  assert.equal(
    evaluatePolicy(rules, { operation: "remove", deleted: true }).decision,
    "deny",
  );
  assert.equal(
    evaluatePolicy(rules, { operation: "read", deleted: true }).decision,
    "allow",
  );
  assert.equal(
    evaluatePolicy(rules, {
      operation: "pred",
      amount: 5,
      ok: true,
    }).decision,
    "allow",
  );
  assert.equal(
    evaluatePolicy(rules, {
      operation: "pred",
      amount: 50,
      ok: true,
    }).decision,
    "deny",
  );
  assert.equal(
    evaluatePolicy(rules, {
      operation: "pred",
      amount: 5,
      ok: "yes",
    }).decision,
    "deny",
  );
});

test("policy fails closed for missing, malformed or oversized rules", () => {
  const cases = [
    undefined,
    null,
    "allow",
    42,
    [],
    {},
    { rules: "not-array" },
    { policyRevision: "rev-1", rules: [] },
    { policyRevision: { bad: true }, rules: [{ decision: "allow" }] },
    [{ decision: "allow", reason: "" }],
    [{ decision: "bypass" }],
    [{ decision: "ALLOW" }],
    [{ decision: "allow", match: { operation: { regex: ".*" } } }],
    [{ decision: "allow", match: { operation: { prefix: "" } } }],
    [{ decision: "allow", match: { ["__proto__"]: "x" } }],
    [{ decision: "allow", match: { constructor: "x" } }],
    [{ decision: "allow", match: { operation: { in: [] } } }],
    [{ decision: "allow", when: "not-a-function" }],
    [{ decision: "allow", reason: "x".repeat(500) }],
    Array.from({ length: 65 }, () => ({ decision: "allow" })),
    [
      { decision: "allow", reason: "first" },
      { decision: "invalid", reason: "second" },
    ],
  ];
  for (const rules of cases) {
    const result = evaluatePolicy(rules, { operation: "read" });
    assertResultShape(result);
    assert.equal(result.decision, "deny");
    assert.notEqual(result.reason, "first");
  }
  const invalidRevision = evaluatePolicy(
    { policyRevision: { bad: true }, rules: [{ decision: "allow" }] },
    {},
  );
  assert.equal(invalidRevision.policyRevision, null);
});

test("policy fails closed on runtime errors and invalid or frozen contexts", () => {
  const throwingPredicate = evaluatePolicy(
    [
      {
        decision: "allow",
        reason: "ok",
        when: () => {
          throw new Error("boom");
        },
      },
    ],
    { operation: "read" },
  );
  assertResultShape(throwingPredicate);
  assert.equal(throwingPredicate.decision, "deny");
  assert.equal(throwingPredicate.reason, "policy-error");

  const asyncPredicate = evaluatePolicy(
    [
      {
        decision: "allow",
        when: () => Promise.resolve(true),
      },
    ],
    {},
  );
  assert.equal(asyncPredicate.decision, "deny");
  assert.equal(asyncPredicate.reason, "policy-error");

  const getterContext = { operation: "read" };
  Object.defineProperty(getterContext, "danger", {
    enumerable: true,
    get() {
      throw new Error("cannot read");
    },
  });
  for (const context of [
    undefined,
    null,
    [],
    "context",
    { fn: () => true },
    { big: 1n },
    { bad: Infinity },
    { nested: { a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } } },
    getterContext,
  ]) {
    const result = evaluatePolicy([{ decision: "allow" }], context);
    assertResultShape(result);
    assert.equal(result.decision, "deny");
  }

  // A frozen context prevents a predicate from mutating context between rules.
  const mutated = evaluatePolicy(
    [
      {
        decision: "allow",
        when: (ctx) => {
          ctx.operation = "write";
          return true;
        },
      },
    ],
    { operation: "read" },
  );
  assert.equal(mutated.decision, "deny");
  assert.equal(mutated.reason, "policy-error");

  // Fail closed even when an earlier valid rule would have allowed.
  const prevalidated = evaluatePolicy(
    [
      { decision: "allow", reason: "would allow" },
      { decision: "deny", when: () => true, match: { operation: { unknown: 1 } } },
    ],
    {},
  );
  assert.equal(prevalidated.decision, "deny");
});

// ---------- FR-009: capability issuance ----------

test("issueCapability signs the full capability tuple", async () => {
  const cap = await issueCapability(key, capabilityFields());
  assert.ok(cap);
  assert.equal(cap.principal, "principal-a");
  assert.equal(cap.machine, "machine-1");
  assert.equal(cap.taskId, "task-1");
  assert.equal(cap.operation, "filesystem.write");
  assert.equal(cap.resource, "src");
  assert.equal(cap.policyRevision, "rev-7");
  assert.equal(cap.parentGrantDigest, null);
  assert.equal(cap.delegationDepth, 0);
  assert.equal(cap.maxDelegationDepth, 2);
  assert.equal(cap.issuedAt, NOW);
  assert.equal(cap.expiresAt, NOW + 60_000);
  assert.match(cap.nonce, /^[0-9a-f]{32}$/);
  assert.match(cap.signature, /^[0-9a-f]{64}$/);

  const sameInput = await issueCapability(key, capabilityFields());
  assert.ok(sameInput);
  assert.notEqual(sameInput.nonce, cap.nonce);
  assert.notEqual(sameInput.signature, cap.signature);

  const numericRevision = await issueCapability(
    key,
    capabilityFields({ policyRevision: 0 }),
  );
  assert.ok(numericRevision);
  assert.equal(numericRevision.policyRevision, 0);
});

test("issueCapability rejects delegationDepth > 0 without parentGrantDigest", async () => {
  for (const fields of [
    capabilityFields({ delegationDepth: 1 }),
    capabilityFields({ delegationDepth: 1, maxDelegationDepth: 2 }),
    capabilityFields({ delegationDepth: 2, maxDelegationDepth: 2 }),
    capabilityFields({
      delegationDepth: 1,
      maxDelegationDepth: 2,
      parentGrantDigest: null,
    }),
  ]) {
    assert.equal(await issueCapability(key, fields), null);
  }
  const withParent = await issueCapability(
    key,
    capabilityFields({
      delegationDepth: 1,
      maxDelegationDepth: 2,
      parentGrantDigest: "a".repeat(64),
    }),
  );
  assert.ok(withParent);
  assert.equal(withParent.delegationDepth, 1);
  assert.equal(withParent.parentGrantDigest, "a".repeat(64));
});

test("issueCapability rejects invalid keys, fields and deadlines", async () => {
  const invalid = [
    [undefined, capabilityFields()],
    ["short", capabilityFields()],
    [key, null],
    [key, []],
    [key, capabilityFields({ principal: "" })],
    [key, capabilityFields({ machine: undefined })],
    [key, capabilityFields({ taskId: 7 })],
    [key, capabilityFields({ operation: "bad\nop" })],
    [key, capabilityFields({ resource: "" })],
    [key, capabilityFields({ resource: "x".repeat(5000) })],
    [key, capabilityFields({ policyRevision: "" })],
    [key, capabilityFields({ policyRevision: -1 })],
    [key, capabilityFields({ policyRevision: 1.5 })],
    [key, capabilityFields({ parentGrantDigest: "not-hex" })],
    [key, capabilityFields({ delegationDepth: -1 })],
    [key, capabilityFields({ delegationDepth: 3, maxDelegationDepth: 2 })],
    [key, capabilityFields({ maxDelegationDepth: 33 })],
    [key, capabilityFields({ maxDelegationDepth: 1.5 })],
    [key, capabilityFields({ expiresAt: NOW })],
    [key, capabilityFields({ expiresAt: NOW - 1 })],
    [key, capabilityFields({ expiresAt: undefined })],
    [key, capabilityFields({ now: -1 })],
    [key, capabilityFields({ now: 1.5 })],
  ];
  for (const [issueKey, fields] of invalid) {
    assert.equal(await issueCapability(issueKey, fields), null);
  }
});

// ---------- FR-010: executor enforcement ----------

test("enforceCapability allows a valid capability once and fences nonces", async () => {
  const cap = await issueCapability(key, capabilityFields());
  const consumed = new Set();
  const options = enforceOptions(cap, { consumedNonces: consumed });
  const first = await enforceCapability(key, cap, options);
  assert.deepEqual(first, { allowed: true, reason: "allowed" });
  assert.equal(consumed.has(cap.nonce), true);
  const replay = await enforceCapability(key, cap, options);
  assert.equal(replay.allowed, false);
  assert.equal(replay.reason, "nonce-replayed");

  const fresh = await issueCapability(key, capabilityFields());
  const freshResult = await enforceCapability(
    key,
    fresh,
    enforceOptions(fresh, { consumedNonces: consumed }),
  );
  assert.equal(freshResult.allowed, true);
  assert.equal(consumed.size, 2);
});

test("enforceCapability supports Map and array nonce stores", async () => {
  const mapCap = await issueCapability(key, capabilityFields());
  const consumedMap = new Map();
  assert.equal(
    (
      await enforceCapability(
        key,
        mapCap,
        enforceOptions(mapCap, { consumedNonces: consumedMap }),
      )
    ).allowed,
    true,
  );
  assert.equal(consumedMap.has(mapCap.nonce), true);
  assert.equal(
    (
      await enforceCapability(
        key,
        mapCap,
        enforceOptions(mapCap, { consumedNonces: consumedMap }),
      )
    ).allowed,
    false,
  );

  const arrayCap = await issueCapability(key, capabilityFields());
  const consumedArray = [];
  assert.equal(
    (
      await enforceCapability(
        key,
        arrayCap,
        enforceOptions(arrayCap, { consumedNonces: consumedArray }),
      )
    ).allowed,
    true,
  );
  assert.deepEqual(consumedArray, [arrayCap.nonce]);
  assert.equal(
    (
      await enforceCapability(
        key,
        arrayCap,
        enforceOptions(arrayCap, { consumedNonces: consumedArray }),
      )
    ).allowed,
    false,
  );
});

test("enforceCapability does not consume a nonce on denial", async () => {
  const cap = await issueCapability(key, capabilityFields());
  const consumed = new Set();
  const denied = await enforceCapability(
    key,
    cap,
    enforceOptions(cap, {
      expectedMachine: "machine-2",
      consumedNonces: consumed,
    }),
  );
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "machine-mismatch");
  assert.equal(consumed.size, 0);
  const allowed = await enforceCapability(
    key,
    cap,
    enforceOptions(cap, { consumedNonces: consumed }),
  );
  assert.equal(allowed.allowed, true);
  assert.equal(consumed.size, 1);
});

test("enforceCapability rejects tampered fields and wrong keys", async () => {
  const cap = await issueCapability(key, capabilityFields());
  const tampered = {
    principal: "principal-b",
    machine: "machine-2",
    taskId: "task-2",
    operation: "filesystem.delete",
    resource: "src/evil",
    policyRevision: "rev-8",
    parentGrantDigest: "a".repeat(64),
    delegationDepth: 1,
    maxDelegationDepth: 3,
    issuedAt: NOW - 1000,
    expiresAt: NOW + 120_000,
    nonce: "0".repeat(32),
    signature: "0".repeat(64),
  };
  for (const [field, value] of Object.entries(tampered)) {
    const altered = { ...cap, [field]: value };
    const result = await enforceCapability(
      key,
      altered,
      enforceOptions(altered, {
        resource: cap.resource,
        expectedMachine: cap.machine,
        expectedPrincipal: cap.principal,
        operation: cap.operation,
        currentPolicyRevision: cap.policyRevision,
      }),
    );
    assert.equal(result.allowed, false, "tampered " + field);
  }
  for (const field of [
    "principal",
    "machine",
    "taskId",
    "operation",
    "resource",
    "policyRevision",
    "expiresAt",
    "nonce",
  ]) {
    const value =
      field === "expiresAt" ? NOW + 999_999 : field === "nonce" ? "1".repeat(32) : "changed";
    const altered = { ...cap, [field]: value };
    const result = await enforceCapability(
      key,
      altered,
      enforceOptions(altered, {
        resource: cap.resource,
        expectedMachine: cap.machine,
        expectedPrincipal: cap.principal,
        operation: cap.operation,
      }),
    );
    assert.equal(result.allowed, false);
    assert.equal(result.reason, "invalid-signature", "signature covers " + field);
  }
  const wrongKey = await enforceCapability(
    otherKey,
    cap,
    enforceOptions(cap),
  );
  assert.equal(wrongKey.allowed, false);
  assert.equal(wrongKey.reason, "invalid-signature");
  const shortKey = await enforceCapability("short", cap, enforceOptions(cap));
  assert.equal(shortKey.allowed, false);

  const consumed = new Set();
  const tamperedWithStore = await enforceCapability(
    otherKey,
    cap,
    enforceOptions(cap, { consumedNonces: consumed }),
  );
  assert.equal(tamperedWithStore.allowed, false);
  assert.equal(consumed.size, 0);
});

test("enforceCapability rejects wrong peer and operation bindings", async () => {
  const cap = await issueCapability(key, capabilityFields());
  const wrongMachine = await assertDenied(
    cap,
    enforceOptions(cap, { expectedMachine: "machine-2" }),
  );
  assert.equal(wrongMachine.reason, "machine-mismatch");
  const wrongPrincipal = await assertDenied(
    cap,
    enforceOptions(cap, { expectedPrincipal: "principal-b" }),
  );
  assert.equal(wrongPrincipal.reason, "principal-mismatch");
  const wrongOperation = await assertDenied(
    cap,
    enforceOptions(cap, { operation: "filesystem.read" }),
  );
  assert.equal(wrongOperation.reason, "operation-mismatch");
  for (const bad of [
    { expectedMachine: "" },
    { expectedPrincipal: undefined },
    { operation: "bad\nop" },
    { expectedMachine: "x".repeat(300) },
  ]) {
    const result = await enforceCapability(key, cap, enforceOptions(cap, bad));
    assert.equal(result.allowed, false);
  }
});

test("enforceCapability rejects stale policy revisions and expiry boundaries", async () => {
  const cap = await issueCapability(key, capabilityFields());
  const stale = await assertDenied(
    cap,
    enforceOptions(cap, { currentPolicyRevision: "rev-8" }),
  );
  assert.equal(stale.reason, "policy-revision-mismatch");
  const missingRevision = await assertDenied(
    cap,
    enforceOptions(cap, { currentPolicyRevision: undefined }),
  );
  assert.equal(missingRevision.reason, "policy-revision-mismatch");

  const notYet = await assertDenied(
    cap,
    enforceOptions(cap, { now: NOW - 1 }),
  );
  assert.equal(notYet.reason, "not-yet-valid");
  const atExpiry = await assertDenied(
    cap,
    enforceOptions(cap, { now: cap.expiresAt }),
  );
  assert.equal(atExpiry.reason, "expired");
  const afterExpiry = await assertDenied(
    cap,
    enforceOptions(cap, { now: cap.expiresAt + 1 }),
  );
  assert.equal(afterExpiry.reason, "expired");
  const lastValid = await enforceCapability(
    key,
    cap,
    enforceOptions(cap, { now: cap.expiresAt - 1 }),
  );
  assert.equal(lastValid.allowed, true);
});

test("enforceCapability confines resources to the workspace and capability", async () => {
  const cap = await issueCapability(key, capabilityFields());
  const nested = await enforceCapability(
    key,
    cap,
    enforceOptions(cap, { resource: "src/nested/file.js" }),
  );
  assert.equal(nested.allowed, true);

  const escapes = [
    ["../secret", "invalid-resource"],
    ["src/../../etc/passwd", "invalid-resource"],
    ["/workspace/task-1/../secret", "invalid-resource"],
    ["/etc/passwd", "resource-outside-workspace"],
    ["/workspace/task-10/file", "resource-outside-workspace"],
    ["src/\0evil", "invalid-resource"],
    ["src\\..\\secret", "invalid-resource"],
  ];
  for (const [resource, reason] of escapes) {
    const result = await assertDenied(
      cap,
      enforceOptions(cap, { resource }),
    );
    assert.equal(result.reason, reason, resource);
  }

  const outsideCapability = await assertDenied(
    cap,
    enforceOptions(cap, { resource: "src2/file.js" }),
  );
  assert.equal(outsideCapability.reason, "resource-outside-capability");
  const siblingDir = await assertDenied(
    cap,
    enforceOptions(cap, { resource: "tests/file.js" }),
  );
  assert.equal(siblingDir.reason, "resource-outside-capability");

  const absoluteCap = await issueCapability(
    key,
    capabilityFields({ resource: "/workspace/task-1/src" }),
  );
  assert.equal(
    (
      await enforceCapability(
        key,
        absoluteCap,
        enforceOptions(absoluteCap, { resource: "src/app.js" }),
      )
    ).allowed,
    true,
  );
  const absoluteCapTrailingRoot = await issueCapability(
    key,
    capabilityFields({ resource: "src/app.js" }),
  );
  assert.equal(
    (
      await enforceCapability(
        key,
        absoluteCapTrailingRoot,
        enforceOptions(absoluteCapTrailingRoot, {
          workspaceRoot: "/workspace/task-1/",
          resource: "/workspace/task-1/src/app.js",
        }),
      )
    ).allowed,
    true,
  );

  const outsideCap = await issueCapability(
    key,
    capabilityFields({ resource: "/etc" }),
  );
  const outsideResult = await assertDenied(
    outsideCap,
    enforceOptions(outsideCap, {
      resource: "src/file",
      workspaceRoot: WORKSPACE,
    }),
  );
  assert.equal(outsideResult.reason, "resource-outside-workspace");

  const traversalCap = await issueCapability(
    key,
    capabilityFields({ resource: "../etc" }),
  );
  assert.equal(
    (
      await assertDenied(
        traversalCap,
        enforceOptions(traversalCap, { resource: "../etc/passwd" }),
      )
    ).allowed,
    false,
  );
});

test("enforceCapability rejects invalid workspace roots and malformed requests", async () => {
  const cap = await issueCapability(key, capabilityFields());
  for (const workspaceRoot of [
    undefined,
    null,
    "",
    "workspace/task-1",
    "/workspace/../etc",
    "/workspace/task-1\0",
  ]) {
    const result = await assertDenied(
      cap,
      enforceOptions(cap, { workspaceRoot, resource: "src/a" }),
    );
    assert.equal(result.reason, "invalid-workspace-root");
  }
  const noOptions = await enforceCapability(key, cap, null);
  assert.equal(noOptions.allowed, false);
  const noStore = await assertDenied(
    cap,
    enforceOptions(cap, { consumedNonces: undefined }),
  );
  assert.equal(noStore.reason, "invalid-nonce-store");
  const badStore = await assertDenied(
    cap,
    enforceOptions(cap, { consumedNonces: {} }),
  );
  assert.equal(badStore.reason, "invalid-nonce-store");
  const throwingStore = await assertDenied(
    cap,
    enforceOptions(cap, {
      consumedNonces: {
        has() {
          throw new Error("store failure");
        },
        add() {},
      },
    }),
  );
  assert.equal(throwingStore.allowed, false);
  for (const badResource of [undefined, "", 7]) {
    const result = await assertDenied(
      cap,
      enforceOptions(cap, { resource: badResource }),
    );
    assert.equal(result.allowed, false);
  }
});

test("enforceCapability rejects malformed capabilities without throwing", async () => {
  const cap = await issueCapability(key, capabilityFields());
  const malformed = [
    null,
    undefined,
    [],
    "capability",
    {},
    { ...cap, signature: "not-hex" },
    { ...cap, signature: "A".repeat(64) },
    { ...cap, nonce: "0".repeat(31) },
    { ...cap, delegationDepth: 3, maxDelegationDepth: 2 },
    { ...cap, maxDelegationDepth: 33 },
    { ...cap, issuedAt: NOW + 1, expiresAt: NOW },
    { ...cap, delegationDepth: 1, parentGrantDigest: null },
    { ...cap, parentGrantDigest: "0".repeat(63) },
  ];
  for (const bad of malformed) {
    const result = await enforceCapability(key, bad, {
      expectedMachine: "machine-1",
      expectedPrincipal: "principal-a",
      operation: "filesystem.write",
      resource: "src",
      workspaceRoot: WORKSPACE,
      currentPolicyRevision: "rev-7",
      consumedNonces: new Set(),
      now: NOW,
    });
    assert.equal(result.allowed, false);
    assert.equal(typeof result.reason, "string");
  }
});

// ---------- FR-009: monotonic delegation ----------

test("delegateCapability narrows resource and expiry and binds parent digest", async () => {
  const root = await issueCapability(
    key,
    capabilityFields({
      resource: "src",
      expiresAt: NOW + 10_000,
      maxDelegationDepth: 2,
    }),
  );
  const child = await delegateCapability(
    key,
    root,
    { resource: "src/app", expiresAt: NOW + 5_000 },
    NOW + 1_000,
  );
  assert.ok(child);
  assert.equal(child.principal, root.principal);
  assert.equal(child.machine, root.machine);
  assert.equal(child.taskId, root.taskId);
  assert.equal(child.operation, root.operation);
  assert.equal(child.policyRevision, root.policyRevision);
  assert.equal(child.resource, "src/app");
  assert.equal(child.parentGrantDigest, await digest(root.signature));
  assert.equal(child.delegationDepth, 1);
  assert.equal(child.maxDelegationDepth, 2);
  assert.equal(child.issuedAt, NOW + 1_000);
  assert.equal(child.expiresAt, NOW + 5_000);
  assert.notEqual(child.nonce, root.nonce);
  assert.match(child.signature, /^[0-9a-f]{64}$/);

  const consumed = new Set();
  const allowed = await enforceCapability(
    key,
    child,
    enforceOptions(child, {
      resource: "src/app/main.js",
      currentPolicyRevision: "rev-7",
      now: NOW + 1_000,
      consumedNonces: consumed,
    }),
  );
  assert.equal(allowed.allowed, true);
  const outsideChild = await enforceCapability(
    key,
    child,
    enforceOptions(child, {
      resource: "src/other.js",
      currentPolicyRevision: "rev-7",
      now: NOW + 1_000,
      consumedNonces: new Set(),
    }),
  );
  assert.equal(outsideChild.allowed, false);
  assert.equal(outsideChild.reason, "resource-outside-capability");

  const inherited = await delegateCapability(key, root, {}, NOW);
  assert.ok(inherited);
  assert.equal(inherited.resource, root.resource);
  assert.equal(inherited.expiresAt, root.expiresAt);
  assert.equal(inherited.maxDelegationDepth, root.maxDelegationDepth);
  assert.equal(inherited.delegationDepth, 1);
  assert.equal(inherited.issuedAt, NOW);
});

test("delegateCapability rejects broadening, field changes and unknown overrides", async () => {
  const root = await issueCapability(
    key,
    capabilityFields({
      resource: "src/app",
      expiresAt: NOW + 10_000,
      maxDelegationDepth: 2,
    }),
  );
  const changes = [
    { operation: "filesystem.delete" },
    { operation: "*" },
    { operation: "filesystem" },
    { resource: "src" },
    { resource: "src/app2" },
    { resource: "src2" },
    { resource: "/src/app" },
    { resource: "src/app/../other" },
    { resource: "../src/app" },
    { expiresAt: root.expiresAt + 1 },
    { expiresAt: NOW - 1 },
    { maxDelegationDepth: 3 },
    { maxDelegationDepth: 0 },
    { principal: "principal-b" },
    { machine: "machine-2" },
    { taskId: "task-2" },
    { policyRevision: "rev-8" },
    { policyRevision: 7 },
    { signature: "0".repeat(64) },
    { nonce: "0".repeat(32) },
    { issuedAt: NOW },
    { parentGrantDigest: "0".repeat(64) },
    { delegationDepth: 1 },
    { unknown: true },
  ];
  for (const overrides of changes) {
    const child = await delegateCapability(key, root, overrides, NOW);
    assert.equal(child, null, JSON.stringify(overrides));
  }
  assert.equal(
    await delegateCapability(key, root, null, NOW),
    null,
  );
  assert.equal(await delegateCapability(key, root, [], NOW), null);
  assert.equal(await delegateCapability(key, root, "bad", NOW), null);
  assert.equal(await delegateCapability(undefined, root, {}, NOW), null);
  assert.equal(await delegateCapability(otherKey, root, {}, NOW), null);

  const same = await delegateCapability(
    key,
    root,
    {
      principal: root.principal,
      machine: root.machine,
      taskId: root.taskId,
      operation: root.operation,
      policyRevision: root.policyRevision,
      resource: root.resource,
      expiresAt: root.expiresAt,
      maxDelegationDepth: root.maxDelegationDepth,
    },
    NOW,
  );
  assert.ok(same);
  assert.equal(same.delegationDepth, 1);
});

test("delegateCapability enforces delegation depth ceilings monotonically", async () => {
  const noDelegation = await issueCapability(
    key,
    capabilityFields({ maxDelegationDepth: 0 }),
  );
  assert.equal(await delegateCapability(key, noDelegation, {}, NOW), null);

  const root = await issueCapability(
    key,
    capabilityFields({
      resource: "src",
      expiresAt: NOW + 50_000,
      maxDelegationDepth: 2,
    }),
  );
  const child = await delegateCapability(
    key,
    root,
    { resource: "src/app" },
    NOW + 100,
  );
  assert.ok(child);
  assert.equal(child.delegationDepth, 1);
  const grandchild = await delegateCapability(
    key,
    child,
    { resource: "src/app/ui" },
    NOW + 200,
  );
  assert.ok(grandchild);
  assert.equal(grandchild.delegationDepth, 2);
  assert.equal(grandchild.parentGrantDigest, await digest(child.signature));
  assert.notEqual(grandchild.parentGrantDigest, child.parentGrantDigest);
  assert.equal(
    await delegateCapability(key, grandchild, {}, NOW + 300),
    null,
  );

  const limited = await delegateCapability(
    key,
    root,
    { maxDelegationDepth: 1 },
    NOW + 100,
  );
  assert.ok(limited);
  assert.equal(limited.delegationDepth, 1);
  assert.equal(limited.maxDelegationDepth, 1);
  assert.equal(
    await delegateCapability(key, limited, {}, NOW + 200),
    null,
  );

  const shallowRoot = await issueCapability(
    key,
    capabilityFields({ maxDelegationDepth: 1 }),
  );
  const shallowChild = await delegateCapability(
    key,
    shallowRoot,
    {},
    NOW,
  );
  assert.ok(shallowChild);
  assert.equal(
    await delegateCapability(key, shallowChild, {}, NOW),
    null,
  );

  const grandchildExpiredRoot = await issueCapability(
    key,
    capabilityFields({
      resource: "src",
      expiresAt: NOW + 10_000,
      maxDelegationDepth: 2,
    }),
  );
  const expiredChild = await delegateCapability(
    key,
    grandchildExpiredRoot,
    { expiresAt: NOW + 10_000 },
    NOW + 10_000,
  );
  assert.equal(expiredChild, null);
});

test("delegateCapability validates the parent signature, expiry and lineage", async () => {
  const root = await issueCapability(
    key,
    capabilityFields({
      resource: "src",
      expiresAt: NOW + 10_000,
      maxDelegationDepth: 2,
    }),
  );
  for (const [field, value] of [
    ["resource", "src/app"],
    ["operation", "filesystem.delete"],
    ["expiresAt", NOW + 20_000],
    ["policyRevision", "rev-8"],
    ["signature", "0".repeat(64)],
  ]) {
    const tampered = { ...root, [field]: value };
    assert.equal(
      await delegateCapability(key, tampered, {}, NOW),
      null,
      field,
    );
  }
  assert.equal(
    await delegateCapability(key, root, {}, root.expiresAt),
    null,
  );
  assert.equal(
    await delegateCapability(key, root, {}, root.issuedAt - 1),
    null,
  );

  const child = await delegateCapability(
    key,
    root,
    { resource: "src/app" },
    NOW + 10,
  );
  assert.ok(child);
  for (const [field, value] of [
    ["parentGrantDigest", "0".repeat(64)],
    ["policyRevision", "rev-8"],
    ["resource", "src/other"],
  ]) {
    const tampered = { ...child, [field]: value };
    const result = await enforceCapability(
      key,
      tampered,
      enforceOptions(tampered, {
        resource: "src/app/a.js",
        currentPolicyRevision: "rev-7",
        now: NOW + 10,
      }),
    );
    assert.equal(result.allowed, false, field);
  }
  const stale = await enforceCapability(
    key,
    child,
    enforceOptions(child, {
      resource: "src/app/a.js",
      currentPolicyRevision: "rev-8",
      now: NOW + 10,
    }),
  );
  assert.equal(stale.allowed, false);
  assert.equal(stale.reason, "policy-revision-mismatch");
});

// ---------- PsychoScript parity with crates/policy/src/lib.rs ----------

test("validatePsychoScriptPolicy accepts valid routeNotification and evaluateSudo hooks", () => {
  const valid = [
    `function routeNotification(ctx) {
      if (ctx.app === "Slack" && ctx.hour >= 22) return "mute";
      if (ctx.summary.includes("DEPLOY")) return "priority";
      return "normal";
    }`,
    `function evaluateSudo(ctx) {
      if (ctx.command.includes("rm -rf /")) return "deny";
      if (ctx.process_chain[0] === "antigravity") return "require_faceid_and_screenshot";
      return "require_faceid";
    }`,
    `const routeNotification = (ctx) => ctx.urgency > 1 ? "priority" : "normal";`,
    `const evaluateSudo = async function (ctx) { return "deny"; };`,
    `routeNotification = (ctx) => "muted";`,
    `// process and allow are only mentioned in comments
    function routeNotification(ctx) {
      const app = "process";
      return app === ctx.app ? "normal" : "mute";
    }`,
  ];
  for (const script of valid) {
    const result = validatePsychoScriptPolicy(script);
    assert.equal(result.valid, true, script);
    assert.equal(result.reason, "ok");
  }
});

test("validatePsychoScriptPolicy enforces size, non-empty and null-byte limits", () => {
  for (const [input, reason] of [
    [undefined, "invalid-script"],
    [null, "invalid-script"],
    [42, "invalid-script"],
    ["", "empty-script"],
    ["   \n\t  ", "empty-script"],
    ["function routeNotification(){}\u0000", "null-byte"],
    ["x".repeat(8193), "script-too-large"],
    ["é".repeat(4097), "script-too-large"],
  ]) {
    const result = validatePsychoScriptPolicy(input);
    assert.equal(result.valid, false);
    assert.equal(result.reason, reason);
  }
  assert.equal(
    validatePsychoScriptPolicy("function routeNotification(){}").valid,
    true,
  );
  const hook = "function routeNotification(){}";
  assert.equal(hook.length, 30);
  assert.equal(validatePsychoScriptPolicy(hook, { maxBytes: 30 }).valid, true);
  const capped = validatePsychoScriptPolicy(hook, { maxBytes: 29 });
  assert.equal(capped.valid, false);
  assert.equal(capped.reason, "script-too-large");
  for (const badOptions of [null, "x", { maxBytes: 0 }, { maxBytes: -1 }, { maxBytes: 1.5 }]) {
    const result = validatePsychoScriptPolicy(
      "function routeNotification(){}",
      badOptions,
    );
    assert.equal(result.valid, false);
    assert.equal(result.reason, "invalid-options");
  }
});

test("validatePsychoScriptPolicy requires a defined notification or sudo hook", () => {
  for (const script of [
    "return 'normal';",
    "while (true) {}",
    "function otherHook(ctx) { return 'deny'; }",
    "const routeNotification = 42;",
  ]) {
    const result = validatePsychoScriptPolicy(script);
    assert.equal(result.valid, false, script);
    assert.equal(result.reason, "missing-hook");
  }
});

test("validatePsychoScriptPolicy rejects ForbiddenAutoAllow tokens and outcomes", () => {
  const forbidden = [
    `function evaluateSudo(ctx) { return "allow"; }`,
    `function evaluateSudo(ctx) { return 'ALLOW'; }`,
    `function evaluateSudo(ctx) { return " allow "; }`,
    `function evaluateSudo(ctx) { return "bypass"; }`,
    `function evaluateSudo(ctx) { return "skip_auth"; }`,
    `function evaluateSudo(ctx) { return "auto_approve"; }`,
    `function routeNotification(ctx) { return "auto_approve"; }`,
    `const OUTCOME = "allow"; function evaluateSudo() { return OUTCOME; }`,
    `function evaluateSudo() { return "al\\u006cow"; }`,
    `function evaluateSudo() { const bypass = true; return "deny"; }`,
    `function evaluateSudo() { return \`allow\`; }`,
  ];
  for (const script of forbidden) {
    const result = validatePsychoScriptPolicy(script);
    assert.equal(result.valid, false, script);
    assert.equal(result.reason, "forbidden-auto-allow", script);
  }
});

test("validatePsychoScriptPolicy rejects forbidden host globals", () => {
  const globals = [
    "process",
    "require",
    "fetch",
    "eval",
    "Function",
    "globalThis",
    "Deno",
    "Bun",
  ];
  for (const name of globals) {
    for (const script of [
      `function routeNotification(ctx) { return ${name}; }`,
      `function evaluateSudo(ctx) { const x = ${name}.env; return "deny"; }`,
      `function routeNotification() { return \`\${${name}} \`; }`,
    ]) {
      const result = validatePsychoScriptPolicy(script);
      assert.equal(result.valid, false, `${name}: ${script}`);
      assert.equal(result.reason, "forbidden-global", `${name}: ${script}`);
    }
  }
  // Member lookups are not host globals.
  const member = validatePsychoScriptPolicy(
    `function routeNotification(ctx) { return ctx.process === 1 ? "mute" : "normal"; }`,
  );
  assert.equal(member.valid, true);
});

test("validatePsychoScriptPolicy allows unused allow identifiers in valid hook code", async () => {
  const script = `const allow = 1; function routeNotification(ctx) { return "mute"; }`;
  const sync = validatePsychoScriptPolicy(script);
  assert.equal(sync.valid, true);
  assert.equal(sync.reason, "ok");
  const asyncResult = await validatePsychoScriptPolicyAsync(script);
  assert.equal(asyncResult.valid, true);
  assert.equal(asyncResult.reason, "ok");
});

test("validatePsychoScriptPolicyAsync rejects computed allow and wrong return types in the VM", async () => {
  const computed = [
    `function evaluateSudo(ctx) { return "al" + "low"; }`,
    `const first = "al"; function evaluateSudo(ctx) { return first + "low"; }`,
    `function evaluateSudo(ctx) { const parts = ["al", "low"]; return parts.join(""); }`,
  ];
  for (const script of computed) {
    const result = await validatePsychoScriptPolicyAsync(script);
    assert.equal(result.valid, false, script);
    assert.equal(result.reason, "forbidden-auto-allow", script);
  }

  for (const script of [
    `function routeNotification(ctx) { return 123; }`,
    `function evaluateSudo(ctx) { return 123; }`,
    `function evaluateSudo(ctx) { return null; }`,
    `function routeNotification(ctx) { return ["normal", "deny"]; }`,
    `function evaluateSudo(ctx) { return "unknown"; }`,
    `function routeNotification(ctx) { return "unknown"; }`,
  ]) {
    const result = await validatePsychoScriptPolicyAsync(script);
    assert.equal(result.valid, false, script);
    assert.ok(
      ["invalid-decision", "invalid-script"].includes(result.reason),
      `${script} -> ${result.reason}`,
    );
  }

  const valid = await validatePsychoScriptPolicyAsync(
    `function evaluateSudo(ctx) {
      if (ctx.command.includes("rm -rf /")) return "deny";
      return "require_faceid";
    }`,
  );
  assert.equal(valid.valid, true);
  assert.equal(valid.reason, "ok");
});

test("evaluatePsychoScriptInVm runs a hook in the confined VM with synthetic ctx", async () => {
  const missing = await evaluatePsychoScriptInVm(
    `function routeNotification(ctx) { return "mute"; }`,
    { hook: "evaluateSudo", ctx: { command: "id" } },
  );
  assert.equal(missing.ok, true);
  assert.equal(missing.value, null);

  const value = await evaluatePsychoScriptInVm(
    `function routeNotification(ctx) { return ctx.app === "Mail" ? "mute" : "normal"; }`,
    {
      hook: "routeNotification",
      ctx: { app: "Mail" },
      timeoutMs: 150,
    },
  );
  assert.equal(value.ok, true);
  assert.deepEqual(value.value, ["mute"]);

  const forbiddenGlobal = await evaluatePsychoScriptInVm(
    `function evaluateSudo(ctx) { return process.env; }`,
    { hook: "evaluateSudo", ctx: {} },
  );
  assert.equal(forbiddenGlobal.ok, false);

  const timeout = await evaluatePsychoScriptInVm(`while (true) {}`, {
    hook: "routeNotification",
    ctx: {},
    timeoutMs: 20,
  });
  assert.equal(timeout.ok, false);
});
