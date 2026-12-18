// Pure-Node checks for FR-038 organization resource sharing and audit
// isolation, and FR-039 signed external policy bundles and version pinning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  canonicalBundleJson,
  checkMemberAccess,
  createOrgAccessControl,
  createPolicyBundleStore,
  getActiveBundle,
  grantMemberAccess,
  listScopedAudit,
  pinVersion,
  recordScopedAudit,
  revokeMemberAccess,
  verifyAndLoadBundle,
} from "../src/governance.mjs";
import { evaluatePolicy } from "../src/policy.mjs";

const NOW = 1_750_000_000_000;

// ---------- FR-038: organization resource access control ----------

function org() {
  return createOrgAccessControl({ orgId: "org-acme" });
}

function grant(acl, overrides = {}) {
  return grantMemberAccess(acl, {
    memberId: "alice",
    resourceId: "resource-a",
    permissions: ["read", "write"],
    grantedBy: "owner",
    expiresAt: NOW + 60_000,
    now: NOW,
    ...overrides,
  });
}

test("FR-038: org ACL validates creation and grant inputs", () => {
  assert.equal(org().orgId, "org-acme");
  for (const options of [undefined, null, {}, { orgId: "" }, { orgId: "  " }]) {
    assert.throws(() => createOrgAccessControl(options), (e) => e.status === 400);
  }
  const acl = org();
  assert.throws(() => grant(acl, { permissions: [] }), (e) => e.status === 400);
  assert.throws(
    () => grant(acl, { permissions: ["read", "read"] }),
    (e) => e.status === 400,
  );
  assert.throws(() => grant(acl, { memberId: "" }), (e) => e.status === 400);
  assert.throws(() => grant(acl, { resourceId: "" }), (e) => e.status === 400);
  assert.throws(
    () => grant(acl, { expiresAt: NOW }),
    (e) => e.status === 400,
  );
  assert.throws(
    () => grant(acl, { expiresAt: NOW - 1 }),
    (e) => e.status === 400,
  );
  assert.throws(() => grant(acl, { grantedBy: "" }), (e) => e.status === 400);
});

test("FR-038: member is restricted to granted resource and permissions", () => {
  const acl = org();
  grant(acl);
  assert.deepEqual(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 1,
    }),
    { allowed: true, reason: "allowed" },
  );
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "write",
      now: NOW + 1,
    }).allowed,
    true,
  );
  assert.deepEqual(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "admin",
      now: NOW + 1,
    }),
    { allowed: false, reason: "permission-denied" },
  );
  // Resource B is not granted, so access is denied even for known permissions.
  assert.deepEqual(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-b",
      permission: "read",
      now: NOW + 1,
    }),
    { allowed: false, reason: "no-grant" },
  );
  // Another member granted B cannot read A.
  grant(acl, {
    memberId: "bob",
    resourceId: "resource-b",
    permissions: ["read"],
  });
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "bob",
      resourceId: "resource-b",
      permission: "read",
      now: NOW + 1,
    }).allowed,
    true,
  );
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "bob",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 1,
    }).allowed,
    false,
  );
  // Invalid requests fail closed.
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "",
      now: NOW + 1,
    }).allowed,
    false,
  );
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: -1,
    }).allowed,
    false,
  );
  assert.equal(checkMemberAccess(null, {}).allowed, false);
});

test("FR-038: revocation denies immediately and re-grant restores access", () => {
  const acl = org();
  grant(acl);
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 10,
    }).allowed,
    true,
  );
  revokeMemberAccess(acl, {
    memberId: "alice",
    resourceId: "resource-a",
    revokedBy: "owner",
    at: NOW + 20,
  });
  assert.deepEqual(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 20,
    }),
    { allowed: false, reason: "no-grant" },
  );
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 10,
    }).allowed,
    false,
  );
  // Invalid revocation input is rejected and does not mutate grants.
  assert.throws(
    () =>
      revokeMemberAccess(acl, {
        memberId: "alice",
        resourceId: "resource-a",
        revokedBy: "",
        at: NOW + 30,
      }),
    (e) => e.status === 400,
  );
  grant(acl, { now: NOW + 30, expiresAt: NOW + 90_000 });
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 31,
    }).allowed,
    true,
  );
});

test("FR-038: grants expire at expiresAt and lose access immediately", () => {
  const acl = org();
  grant(acl, { expiresAt: NOW + 1000 });
  assert.equal(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 999,
    }).allowed,
    true,
  );
  assert.deepEqual(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 1000,
    }),
    { allowed: false, reason: "expired" },
  );
  assert.deepEqual(
    checkMemberAccess(acl, {
      memberId: "alice",
      resourceId: "resource-a",
      permission: "read",
      now: NOW + 1001,
    }),
    { allowed: false, reason: "expired" },
  );
});

test("FR-038: audit entries are scoped per resource and isolated across members", () => {
  const acl = org();
  grant(acl, { permissions: ["read", "write", "audit.read"] });
  grant(acl, {
    memberId: "bob",
    resourceId: "resource-b",
    permissions: ["read", "audit.read"],
  });
  grant(acl, {
    memberId: "carol",
    resourceId: "resource-a",
    permissions: ["write"],
  });
  recordScopedAudit(acl, {
    memberId: "alice",
    resourceId: "resource-a",
    action: "read-a",
    at: NOW,
  });
  recordScopedAudit(acl, {
    memberId: "alice",
    resourceId: "resource-b",
    action: "attempted-read-b",
    at: NOW + 1,
  });
  recordScopedAudit(acl, {
    memberId: "bob",
    resourceId: "resource-b",
    action: "read-b",
    at: NOW + 2,
  });
  assert.equal(acl.audit.length, 3);
  assert.equal(acl.audit[0].orgId, "org-acme");
  assert.throws(
    () =>
      recordScopedAudit(acl, {
        memberId: "alice",
        resourceId: "resource-a",
        action: "",
        at: NOW,
      }),
    (e) => e.status === 400,
  );

  // Alice only has access to A, so she can see only A's audit entries.
  const aliceA = listScopedAudit(acl, {
    requesterId: "alice",
    resourceId: "resource-a",
    isOwner: false,
    now: NOW + 10,
  });
  assert.deepEqual(
    aliceA.map((entry) => entry.action),
    ["read-a"],
  );
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "alice",
      resourceId: "resource-b",
      isOwner: false,
      now: NOW + 10,
    }),
    [],
  );
  // Bob is restricted to B and cannot read A.
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "bob",
      resourceId: "resource-a",
      isOwner: false,
      now: NOW + 10,
    }),
    [],
  );
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "bob",
      resourceId: "resource-b",
      isOwner: false,
      now: NOW + 10,
    }).map((entry) => entry.action),
    ["attempted-read-b", "read-b"],
  );
  // A grant without audit.read (including read/write access) cannot list audit.
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "carol",
      resourceId: "resource-a",
      isOwner: false,
      now: NOW + 10,
    }),
    [],
  );
  // Owner sees each resource's entries and is not limited by grants.
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "owner",
      resourceId: "resource-a",
      isOwner: true,
      now: NOW + 10,
    }).map((entry) => entry.action),
    ["read-a"],
  );
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "owner",
      resourceId: "resource-b",
      isOwner: true,
      now: NOW + 10,
    }).map((entry) => entry.action),
    ["attempted-read-b", "read-b"],
  );
  // A non-owner cannot self-assert access to B.
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "alice",
      resourceId: "resource-b",
      isOwner: "yes",
      now: NOW + 10,
    }),
    [],
  );
  // Audit results are copies, so callers cannot mutate stored entries.
  aliceA[0].action = "tampered";
  assert.equal(acl.audit[0].action, "read-a");

  // Revocation and expiry immediately hide audit reads for that resource.
  revokeMemberAccess(acl, {
    memberId: "alice",
    resourceId: "resource-a",
    revokedBy: "owner",
    at: NOW + 20,
  });
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "alice",
      resourceId: "resource-a",
      isOwner: false,
      now: NOW + 20,
    }),
    [],
  );
  assert.deepEqual(
    listScopedAudit(acl, {
      requesterId: "bob",
      resourceId: "resource-b",
      isOwner: false,
      now: NOW + 60_000,
    }),
    [],
  );
});

// ---------- FR-039: signed external policy bundles ----------

const KEY_A = generateKeyPairSync("ed25519");
const KEY_B = generateKeyPairSync("ed25519");

function rawPublicKeyHex(keyPair) {
  return keyPair.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
}

const PUBLISHER_A = rawPublicKeyHex(KEY_A);
const PUBLISHER_B = rawPublicKeyHex(KEY_B);

function makeBundle(overrides = {}) {
  return {
    version: "1.0.0",
    publisherId: "acme",
    policyRevision: "rev-1",
    rules: [
      {
        decision: "allow",
        reason: "reads allowed",
        match: { operation: "read" },
      },
      {
        decision: "deny",
        reason: "writes denied",
        match: { operation: "write" },
      },
    ],
    templates: { review: { requireApproval: true } },
    ...overrides,
  };
}

function signBundle(bundle, keyPair = KEY_A) {
  const payload = Buffer.from(canonicalBundleJson(bundle), "utf8");
  return sign(null, payload, keyPair.privateKey).toString("hex");
}

function makeStore(overrides = {}) {
  return createPolicyBundleStore({
    trustedPublishers: { acme: PUBLISHER_A },
    ...overrides,
  });
}

test("FR-039: store validates trusted publisher keys", () => {
  const store = makeStore();
  assert.equal(store.active, null);
  assert.equal(store.pinnedVersion, null);
  assert.deepEqual(store.history, []);
  assert.equal(store.trustedPublishers.acme, PUBLISHER_A);
  assert.ok(Object.isFrozen(store.trustedPublishers));

  for (const publishers of [
    undefined,
    null,
    [],
    { acme: "not-hex" },
    { acme: "a".repeat(63) },
    { acme: "A".repeat(64) },
    { acme: 123 },
    { "": PUBLISHER_A },
  ]) {
    assert.throws(
      () => createPolicyBundleStore({ trustedPublishers: publishers }),
      (e) => e.status === 400,
    );
  }
  assert.throws(() => createPolicyBundleStore({}), (e) => e.status === 400);
});

test("FR-039: verifies Ed25519 provenance over canonical bundle JSON", async () => {
  const store = makeStore();
  const bundle = makeBundle();
  // Re-ordering object keys must not change the canonical signed payload.
  const reordered = {
    templates: bundle.templates,
    rules: bundle.rules,
    policyRevision: bundle.policyRevision,
    publisherId: bundle.publisherId,
    version: bundle.version,
  };
  assert.equal(canonicalBundleJson(bundle), canonicalBundleJson(reordered));
  const result = await verifyAndLoadBundle(store, {
    bundle: reordered,
    signature: signBundle(bundle),
    now: NOW,
  });
  assert.equal(result.ok, true);
  assert.equal(result.reason, "loaded");
  assert.equal(result.version, "1.0.0");
  assert.equal(store.active.version, "1.0.0");
  assert.equal(store.active.publisherId, "acme");
  assert.equal(store.active.policyRevision, "rev-1");
  assert.deepEqual(store.active.templates, {
    review: { requireApproval: true },
  });
  assert.match(store.activeDigest, /^[0-9a-f]{64}$/);
  assert.equal(store.activeDigest, result.digest);
  assert.equal(store.activeSignature, signBundle(bundle));
  assert.equal(store.loadedAt, NOW);
  assert.equal(getActiveBundle(store), store.active);
  assert.equal(store.history.length, 1);
  assert.ok(Object.isFrozen(store.active));
  assert.ok(Object.isFrozen(store.active.rules));
  assert.ok(Object.isFrozen(store.active.rules[0]));

  // The loaded bundle is directly usable by policy.mjs evaluation, including
  // templates as the context.
  const allowed = evaluatePolicy(store.active, {
    operation: "read",
    template: store.active.templates.review,
  });
  assert.equal(allowed.decision, "allow");
  assert.equal(allowed.policyRevision, "rev-1");
  const denied = evaluatePolicy(store.active, { operation: "write" });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.reason, "writes denied");
});

test("FR-039: rejects untrusted publishers and altered or non-canonical signatures", async () => {
  const store = makeStore();
  const bundle = makeBundle();

  // Unknown publisher id.
  const unknown = await verifyAndLoadBundle(store, {
    bundle: makeBundle({ publisherId: "unknown" }),
    signature: signBundle(makeBundle({ publisherId: "unknown" })),
    now: NOW,
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, "untrusted-publisher");

  // Trusted publisher id, but signed by a different key.
  const wrongKey = await verifyAndLoadBundle(store, {
    bundle,
    signature: signBundle(bundle, KEY_B),
    now: NOW,
  });
  assert.equal(wrongKey.ok, false);
  assert.equal(wrongKey.reason, "invalid-signature");

  // Tampering with any signed field invalidates the signature.
  const tampered = { ...bundle, policyRevision: "rev-2" };
  const tamperResult = await verifyAndLoadBundle(store, {
    bundle: tampered,
    signature: signBundle(bundle),
    now: NOW,
  });
  assert.equal(tamperResult.ok, false);
  assert.equal(tamperResult.reason, "invalid-signature");
  assert.equal(store.active, null);

  // Signature over non-canonical JSON (key order differs) must not verify.
  const nonCanonicalSignature = sign(
    null,
    Buffer.from(JSON.stringify(bundle), "utf8"),
    KEY_A.privateKey,
  ).toString("hex");
  if (JSON.stringify(bundle) !== canonicalBundleJson(bundle)) {
    const nonCanonical = await verifyAndLoadBundle(store, {
      bundle,
      signature: nonCanonicalSignature,
      now: NOW,
    });
    assert.equal(nonCanonical.ok, false);
    assert.equal(nonCanonical.reason, "invalid-signature");
  }

  // Malformed signatures fail closed.
  for (const signature of [
    undefined,
    "",
    "zz",
    "a".repeat(64),
    "a".repeat(127),
    "g".repeat(128),
    null,
  ]) {
    const bad = await verifyAndLoadBundle(store, {
      bundle,
      signature,
      now: NOW,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "invalid-signature");
  }
  assert.equal(store.active, null);
});

test("FR-039: signed bundles must have valid version, revision and policy rules", async () => {
  const cases = [
    [{ version: "" }, "invalid-version"],
    [{ version: "   " }, "invalid-version"],
    [{ version: "bad\u0000version" }, "invalid-version"],
    [{ version: -1 }, "invalid-version"],
    [{ policyRevision: "" }, "invalid-policy-revision"],
    [{ policyRevision: "bad\nrev" }, "invalid-policy-revision"],
    [{ policyRevision: null }, "invalid-policy-revision"],
    [{ rules: [] }, "invalid-rules"],
    [{ rules: "not-an-array" }, "invalid-rules"],
    [{ rules: [{ decision: "maybe", reason: "x" }] }, "invalid-rules"],
    [{ rules: [{ decision: "allow", reason: "" }] }, "invalid-rules"],
    [
      { rules: [{ decision: "allow", match: { operation: { unknown: "x" } } }] },
      "invalid-rules",
    ],
    [
      {
        rules: [
          {
            decision: "allow",
            match: { operation: { exists: "yes" } },
          },
        ],
      },
      "invalid-rules",
    ],
  ];
  for (const [overrides, reason] of cases) {
    const store = makeStore();
    const bundle = makeBundle(overrides);
    const result = await verifyAndLoadBundle(store, {
      bundle,
      signature: signBundle(bundle),
      now: NOW,
    });
    assert.equal(result.ok, false, JSON.stringify(overrides));
    assert.equal(result.reason, reason, JSON.stringify(overrides));
    assert.equal(store.active, null);
    assert.equal(store.history.length, 0);
  }

  // Non-JSON values cannot be signed canonically.
  const store = makeStore();
  const withFunction = makeBundle({
    templates: { review: { when: () => true } },
  });
  const nonJson = await verifyAndLoadBundle(store, {
    bundle: withFunction,
    signature: signBundle(makeBundle()),
    now: NOW,
  });
  assert.equal(nonJson.ok, false);
  assert.equal(nonJson.reason, "invalid-bundle");

  // Invalid requests fail closed.
  assert.equal((await verifyAndLoadBundle(store, null)).ok, false);
  assert.equal(
    (
      await verifyAndLoadBundle(store, {
        bundle: makeBundle(),
        signature: signBundle(makeBundle()),
        now: -1,
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await verifyAndLoadBundle(store, {
        bundle: [],
        signature: "a".repeat(128),
        now: NOW,
      })
    ).ok,
    false,
  );
  assert.equal((await verifyAndLoadBundle(null, {})).ok, false);
});

test("FR-039: pinning holds the active version and rejects newer valid bundles", async () => {
  const store = makeStore();
  const v1 = makeBundle({ version: "1.0.0" });
  const loaded = await verifyAndLoadBundle(store, {
    bundle: v1,
    signature: signBundle(v1),
    now: NOW,
  });
  assert.equal(loaded.ok, true);

  assert.deepEqual(pinVersion(store, "1.0.0"), {
    ok: true,
    pinnedVersion: "1.0.0",
  });
  assert.equal(store.pinnedVersion, "1.0.0");
  assert.throws(() => pinVersion(store, ""), (e) => e.status === 400);
  assert.throws(() => pinVersion(store, -1), (e) => e.status === 400);
  assert.throws(() => pinVersion(null, "1.0.0"), (e) => e.status === 400);

  const v2 = makeBundle({
    version: "2.0.0",
    policyRevision: "rev-2",
    rules: [{ decision: "deny", reason: "all denied" }],
  });
  const blocked = await verifyAndLoadBundle(store, {
    bundle: v2,
    signature: signBundle(v2),
    now: NOW + 1000,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "version-pinned");
  assert.equal(store.active, loaded.bundle);
  assert.equal(store.pinnedVersion, "1.0.0");
  assert.equal(store.active.version, "1.0.0");
  assert.equal(store.history.length, 1);

  // A valid re-load of the pinned version is still accepted.
  const reload = await verifyAndLoadBundle(store, {
    bundle: v1,
    signature: signBundle(v1),
    now: NOW + 2000,
  });
  assert.equal(reload.ok, true);
  assert.equal(store.active.version, "1.0.0");
  assert.equal(store.loadedAt, NOW + 2000);
});

test("FR-039: invalid or tampered updates preserve the pinned active bundle atomically", async () => {
  const store = makeStore({ trustedPublishers: { acme: PUBLISHER_A } });
  const good = makeBundle({ version: "1.0.0", policyRevision: "rev-1" });
  const goodSig = signBundle(good);
  const initial = await verifyAndLoadBundle(store, {
    bundle: good,
    signature: goodSig,
    now: NOW,
  });
  assert.equal(initial.ok, true);
  pinVersion(store, "1.0.0");
  const activeBefore = store.active;
  const digestBefore = store.activeDigest;
  const historyBefore = store.history.length;

  // Tampered pinned bundle (same version, altered rules).
  const tamperedPinned = makeBundle({
    version: "1.0.0",
    rules: [{ decision: "allow", reason: "all allowed" }],
  });
  // Valid signature from the trusted key but invalid policy rule shape.
  const invalidRules = makeBundle({
    version: "1.0.0",
    rules: [{ decision: "allow", reason: "bad", match: { op: { nope: 1 } } }],
  });
  // Valid bundle signed by an untrusted key under a trusted publisher id.
  const wrongKey = await verifyAndLoadBundle(store, {
    bundle: makeBundle({ version: "1.0.0" }),
    signature: signBundle(makeBundle({ version: "1.0.0" }), KEY_B),
    now: NOW + 10,
  });

  for (const request of [
    { bundle: tamperedPinned, signature: goodSig, now: NOW + 1 },
    {
      bundle: invalidRules,
      signature: signBundle(invalidRules),
      now: NOW + 2,
    },
    { bundle: good, signature: "a".repeat(128), now: NOW + 3 },
    { bundle: good, signature: "not-a-signature", now: NOW + 4 },
    { bundle: null, signature: goodSig, now: NOW + 5 },
    { bundle: good, signature: goodSig, now: -5 },
  ]) {
    const result = await verifyAndLoadBundle(store, request);
    assert.equal(result.ok, false);
    assert.equal(store.active, activeBefore);
    assert.equal(store.active.version, "1.0.0");
    assert.equal(store.activeDigest, digestBefore);
    assert.equal(store.activeSignature, goodSig);
    assert.equal(store.pinnedVersion, "1.0.0");
    assert.equal(store.history.length, historyBefore);
  }
  assert.equal(wrongKey.ok, false);
  assert.equal(store.active, activeBefore);

  // Clearing the pin allows a valid newer bundle, which then becomes active.
  // (No unpin API: a fresh store demonstrates a clean valid update.)
  const fresh = makeStore();
  const v2 = makeBundle({ version: "2.0.0", policyRevision: "rev-2" });
  const first = await verifyAndLoadBundle(fresh, {
    bundle: makeBundle({ version: "1.0.0" }),
    signature: signBundle(makeBundle({ version: "1.0.0" })),
    now: NOW,
  });
  assert.equal(first.ok, true);
  const upgraded = await verifyAndLoadBundle(fresh, {
    bundle: v2,
    signature: signBundle(v2),
    now: NOW + 10,
  });
  assert.equal(upgraded.ok, true);
  assert.equal(fresh.active.version, "2.0.0");
  assert.equal(fresh.active.policyRevision, "rev-2");
  assert.equal(fresh.history.length, 2);
  assert.equal(fresh.history[0].version, "1.0.0");
  assert.equal(fresh.history[1].version, "2.0.0");
});

test("FR-039: unpinned bundles reject version and policyRevision downgrades", async () => {
  const store = makeStore();
  const v2 = makeBundle({ version: "2.0.0", policyRevision: "rev-2" });
  const loaded = await verifyAndLoadBundle(store, {
    bundle: v2,
    signature: signBundle(v2),
    now: NOW,
  });
  assert.equal(loaded.ok, true);
  const activeBefore = store.active;
  const digestBefore = store.activeDigest;
  const historyBefore = store.history.length;

  const olderVersion = makeBundle({
    version: "1.9.0",
    policyRevision: "rev-3",
    rules: [{ decision: "deny", reason: "downgrade" }],
  });
  const versionDowngrade = await verifyAndLoadBundle(store, {
    bundle: olderVersion,
    signature: signBundle(olderVersion),
    now: NOW + 1,
  });
  assert.equal(versionDowngrade.ok, false);
  assert.equal(versionDowngrade.reason, "version-downgrade");

  const olderRevision = makeBundle({
    version: "3.0.0",
    policyRevision: "rev-1",
    rules: [{ decision: "deny", reason: "downgrade" }],
  });
  const revisionDowngrade = await verifyAndLoadBundle(store, {
    bundle: olderRevision,
    signature: signBundle(olderRevision),
    now: NOW + 2,
  });
  assert.equal(revisionDowngrade.ok, false);
  assert.equal(revisionDowngrade.reason, "policy-revision-downgrade");
  assert.equal(store.active, activeBefore);
  assert.equal(store.activeDigest, digestBefore);
  assert.equal(store.active.version, "2.0.0");
  assert.equal(store.active.policyRevision, "rev-2");
  assert.equal(store.history.length, historyBefore);

  // Numeric versions compare numerically rather than as strings.
  const numeric = makeStore();
  const numericV10 = makeBundle({ version: 10, policyRevision: 10 });
  assert.equal(
    (
      await verifyAndLoadBundle(numeric, {
        bundle: numericV10,
        signature: signBundle(numericV10),
        now: NOW,
      })
    ).ok,
    true,
  );
  const numericV9 = makeBundle({ version: 9, policyRevision: 11 });
  const numericDowngrade = await verifyAndLoadBundle(numeric, {
    bundle: numericV9,
    signature: signBundle(numericV9),
    now: NOW + 1,
  });
  assert.equal(numericDowngrade.ok, false);
  assert.equal(numericDowngrade.reason, "version-downgrade");

  // A valid higher version/revision still advances the active policy.
  const v4 = makeBundle({ version: "4.0.0", policyRevision: "rev-4" });
  const upgrade = await verifyAndLoadBundle(store, {
    bundle: v4,
    signature: signBundle(v4),
    now: NOW + 3,
  });
  assert.equal(upgrade.ok, true);
  assert.equal(store.active.version, "4.0.0");

  // An explicit pin allows loading the pinned version even when older.
  pinVersion(store, "1.9.0");
  const pinnedOlder = await verifyAndLoadBundle(store, {
    bundle: olderVersion,
    signature: signBundle(olderVersion),
    now: NOW + 4,
  });
  assert.equal(pinnedOlder.ok, true);
  assert.equal(store.active.version, "1.9.0");
  assert.equal(store.active.policyRevision, "rev-3");
});
