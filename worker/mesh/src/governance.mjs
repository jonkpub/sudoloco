// FR-038: organization resource access control with scoped audit isolation.
// FR-039: signed external policy bundle loading with version pinning.
// Both paths fail closed: malformed input, missing or expired grants, untrusted
// publishers, tampered payloads and invalid policy rules are denied while the
// active known-good bundle stays untouched.
import { digest } from "./crypto.mjs";
import { check } from "./graph.mjs";
import { evaluatePolicy } from "./policy.mjs";

const MAX_ID = 256;
const MAX_RESOURCE = 1024;
const MAX_PERMISSIONS = 64;
const MAX_ACTION = 512;
const MAX_BUNDLE_BYTES = 512 * 1024;
const MAX_HISTORY = 100;
const MAX_GRANTS = 1024;
const MAX_AUDIT = 10_000;
const AUDIT_READ_PERMISSION = "audit.read";
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-fA-F]{128}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const utf8 = (value) => new TextEncoder().encode(value);

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function nonEmptyText(value, max = MAX_ID) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    !CONTROL_CHARS.test(value)
  );
}

function validPolicyRevision(value) {
  return (
    nonEmptyText(value, 128) ||
    (Number.isSafeInteger(value) && value >= 0)
  );
}

function validVersion(value) {
  return (
    nonEmptyText(value, 128) || (Number.isSafeInteger(value) && value >= 0)
  );
}

// Compare two validated version/revision values monotonically. Numeric and
// string values are not mixed, and string versions compare natural numeric
// and textual chunks (e.g. "1.10.0" > "1.9.0", "rev-2" > "rev-1").
function compareMonotonic(a, b) {
  if (typeof a === "number" && typeof b === "number")
    return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a !== "string" || typeof b !== "string") return null;
  if (a === b) return 0;
  const tokenize = (value) => value.match(/\d+|[^\d]+/g) ?? [];
  const left = tokenize(a);
  const right = tokenize(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      const nx = x.replace(/^0+/, "") || "0";
      const ny = y.replace(/^0+/, "") || "0";
      if (nx.length !== ny.length) return nx.length < ny.length ? -1 : 1;
      if (nx !== ny) return nx < ny ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function clock(value, field = "at") {
  if (value === undefined) return Date.now();
  check(Number.isSafeInteger(value) && value >= 0, 400, `Invalid ${field}`);
  return value;
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

// ---------- FR-038: organization resource access control ----------

function validateAcl(acl) {
  check(
    isPlainObject(acl) &&
      nonEmptyText(acl.orgId, 128) &&
      Array.isArray(acl.grants) &&
      acl.grants.length <= MAX_GRANTS &&
      Array.isArray(acl.audit) &&
      acl.audit.length <= MAX_AUDIT,
    400,
    "Invalid organization access control",
  );
  return acl;
}

function normalizePermissions(permissions) {
  check(
    Array.isArray(permissions) &&
      permissions.length > 0 &&
      permissions.length <= MAX_PERMISSIONS,
    400,
    "Invalid permissions",
  );
  const seen = new Set();
  const out = [];
  for (const permission of permissions) {
    check(nonEmptyText(permission, 128), 400, "Invalid permission");
    check(!seen.has(permission), 400, "Duplicate permission");
    seen.add(permission);
    out.push(permission);
  }
  return out;
}

export function createOrgAccessControl(options) {
  check(isPlainObject(options), 400, "Expected organization options");
  const { orgId } = options;
  check(nonEmptyText(orgId, 128), 400, "Invalid orgId");
  return { orgId, grants: [], audit: [] };
}

export function grantMemberAccess(acl, grant) {
  validateAcl(acl);
  check(isPlainObject(grant), 400, "Invalid access grant");
  const {
    memberId,
    resourceId,
    permissions,
    grantedBy,
    expiresAt,
    now,
  } = grant;
  check(nonEmptyText(memberId, MAX_ID), 400, "Invalid memberId");
  check(nonEmptyText(resourceId, MAX_RESOURCE), 400, "Invalid resourceId");
  check(nonEmptyText(grantedBy, MAX_ID), 400, "Invalid grantedBy");
  const normalized = normalizePermissions(permissions);
  const grantedAt = clock(now, "now");
  let expiry = null;
  if (expiresAt !== undefined && expiresAt !== null) {
    check(
      Number.isSafeInteger(expiresAt) && expiresAt >= 0,
      400,
      "Invalid expiresAt",
    );
    check(expiresAt > grantedAt, 400, "Grant already expired");
    expiry = expiresAt;
  }
  const record = {
    memberId,
    resourceId,
    permissions: normalized,
    grantedBy,
    grantedAt,
    expiresAt: expiry,
  };
  const index = acl.grants.findIndex(
    (item) => item.memberId === memberId && item.resourceId === resourceId,
  );
  if (index >= 0) acl.grants[index] = record;
  else {
    check(acl.grants.length < MAX_GRANTS, 409, "Grant limit reached");
    acl.grants.push(record);
  }
  return acl;
}

export function revokeMemberAccess(acl, request) {
  validateAcl(acl);
  check(isPlainObject(request), 400, "Invalid revocation request");
  const { memberId, resourceId, revokedBy, at } = request;
  check(nonEmptyText(memberId, MAX_ID), 400, "Invalid memberId");
  check(nonEmptyText(resourceId, MAX_RESOURCE), 400, "Invalid resourceId");
  check(nonEmptyText(revokedBy, MAX_ID), 400, "Invalid revokedBy");
  clock(at, "at");
  acl.grants = acl.grants.filter(
    (item) => !(item.memberId === memberId && item.resourceId === resourceId),
  );
  return acl;
}

function activeGrantState(acl, memberId, resourceId, now) {
  let sawGrant = false;
  let sawExpired = false;
  let sawFuture = false;
  for (const grant of acl.grants) {
    if (!grant || grant.memberId !== memberId || grant.resourceId !== resourceId)
      continue;
    sawGrant = true;
    if (!Array.isArray(grant.permissions)) continue;
    if (!Number.isSafeInteger(grant.grantedAt)) continue;
    if (now < grant.grantedAt) {
      sawFuture = true;
      continue;
    }
    if (grant.expiresAt !== null && grant.expiresAt !== undefined) {
      if (!Number.isSafeInteger(grant.expiresAt)) continue;
      if (now >= grant.expiresAt) {
        sawExpired = true;
        continue;
      }
    }
    return { grant };
  }
  if (!sawGrant) return { reason: "no-grant" };
  if (sawExpired) return { reason: "expired" };
  if (sawFuture) return { reason: "not-yet-valid" };
  return { reason: "no-grant" };
}

export function checkMemberAccess(acl, request) {
  const denied = (reason) => ({ allowed: false, reason });
  try {
    if (
      !isPlainObject(acl) ||
      !nonEmptyText(acl.orgId, 128) ||
      !Array.isArray(acl.grants)
    )
      return denied("invalid-acl");
    if (!isPlainObject(request)) return denied("invalid-request");
    const { memberId, resourceId, permission, now } = request;
    if (!nonEmptyText(memberId, MAX_ID)) return denied("invalid-member");
    if (!nonEmptyText(resourceId, MAX_RESOURCE))
      return denied("invalid-resource");
    if (!nonEmptyText(permission, 128)) return denied("invalid-permission");
    const at = now === undefined ? Date.now() : now;
    if (!Number.isSafeInteger(at) || at < 0) return denied("invalid-time");
    const state = activeGrantState(acl, memberId, resourceId, at);
    if (!state.grant) return denied(state.reason);
    if (!state.grant.permissions.includes(permission))
      return denied("permission-denied");
    return { allowed: true, reason: "allowed" };
  } catch {
    return denied("policy-error");
  }
}

export function recordScopedAudit(acl, entry) {
  validateAcl(acl);
  check(isPlainObject(entry), 400, "Invalid audit entry");
  const { memberId, resourceId, action, at } = entry;
  check(nonEmptyText(memberId, MAX_ID), 400, "Invalid memberId");
  check(nonEmptyText(resourceId, MAX_RESOURCE), 400, "Invalid resourceId");
  check(nonEmptyText(action, MAX_ACTION), 400, "Invalid audit action");
  const recordedAt = clock(at, "at");
  const record = {
    orgId: acl.orgId,
    memberId,
    resourceId,
    action,
    at: recordedAt,
  };
  check(acl.audit.length < MAX_AUDIT, 409, "Audit log limit reached");
  acl.audit.push(record);
  return record;
}

export function listScopedAudit(acl, request) {
  validateAcl(acl);
  check(isPlainObject(request), 400, "Invalid audit request");
  const { requesterId, resourceId, isOwner } = request;
  check(nonEmptyText(resourceId, MAX_RESOURCE), 400, "Invalid resourceId");
  const now = request.now === undefined ? Date.now() : request.now;
  check(Number.isSafeInteger(now) && now >= 0, 400, "Invalid time");
  let allowed = isOwner === true;
  if (!allowed) {
    if (!nonEmptyText(requesterId, MAX_ID)) return [];
    const state = activeGrantState(acl, requesterId, resourceId, now);
    allowed = Boolean(
      state.grant && state.grant.permissions.includes(AUDIT_READ_PERMISSION),
    );
  }
  if (!allowed) return [];
  return acl.audit
    .filter((entry) => entry && entry.resourceId === resourceId)
    .map((entry) => ({ ...entry }));
}

// ---------- FR-039: signed external policy bundles ----------

function normalizeTrustedPublishers(trustedPublishers) {
  let entries;
  if (trustedPublishers instanceof Map) {
    entries = [...trustedPublishers.entries()];
  } else {
    check(
      isPlainObject(trustedPublishers),
      400,
      "Expected trusted publisher map",
    );
    entries = Object.entries(trustedPublishers);
  }
  const out = {};
  for (const [publisherId, publicKey] of entries) {
    check(nonEmptyText(publisherId, 128), 400, "Invalid publisher id");
    check(!FORBIDDEN_KEYS.has(publisherId), 400, "Invalid publisher id");
    check(
      typeof publicKey === "string" && HEX_64.test(publicKey),
      400,
      "Invalid publisher public key",
    );
    out[publisherId] = publicKey;
  }
  return Object.freeze(out);
}

export function createPolicyBundleStore(options) {
  check(isPlainObject(options), 400, "Expected policy bundle store options");
  const trustedPublishers = normalizeTrustedPublishers(
    options.trustedPublishers,
  );
  return {
    trustedPublishers,
    active: null,
    activeSignature: null,
    activeDigest: null,
    loadedAt: null,
    pinnedVersion: null,
    history: [],
  };
}

function canonicalValue(value, seen) {
  if (value === null) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite number");
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== "object") throw new Error("Unsupported bundle value");
  if (seen.has(value)) throw new Error("Cyclic bundle");
  if (Array.isArray(value)) {
    seen.add(value);
    try {
      const out = [];
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) throw new Error("Sparse array");
        out.push(canonicalValue(value[i], seen));
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
  if (!isPlainObject(value)) throw new Error("Unsupported bundle object");
  seen.add(value);
  try {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (FORBIDDEN_KEYS.has(key)) throw new Error("Invalid bundle key");
      const item = value[key];
      if (item === undefined) throw new Error("Undefined bundle value");
      out[key] = canonicalValue(item, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function canonicalBundleJson(bundle) {
  return JSON.stringify(canonicalValue(bundle, new Set()));
}

function signatureBytes(signature) {
  if (typeof signature !== "string" || !HEX_128.test(signature)) return null;
  return Uint8Array.from(signature.toLowerCase().match(/../g), (part) =>
    parseInt(part, 16),
  );
}

async function verifyBundleSignature(publicKeyHex, canonicalJson, signature) {
  try {
    const sig = signatureBytes(signature);
    if (!sig) return false;
    const publicKey = Uint8Array.from(publicKeyHex.match(/../g), (part) =>
      parseInt(part, 16),
    );
    const key = await crypto.subtle.importKey(
      "raw",
      publicKey,
      "Ed25519",
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      sig,
      utf8(canonicalJson),
    );
  } catch {
    return false;
  }
}

function validateBundleStore(store) {
  check(
    isPlainObject(store) &&
      isPlainObject(store.trustedPublishers) &&
      Array.isArray(store.history),
    400,
    "Invalid policy bundle store",
  );
  return store;
}

export async function verifyAndLoadBundle(store, request) {
  const fail = (reason) => ({ ok: false, reason });
  try {
    if (
      !isPlainObject(store) ||
      !isPlainObject(store.trustedPublishers) ||
      !Array.isArray(store.history)
    )
      return fail("invalid-store");
    if (!isPlainObject(request)) return fail("invalid-request");
    const now = request.now === undefined ? Date.now() : request.now;
    if (!Number.isSafeInteger(now) || now < 0) return fail("invalid-time");
    const { bundle, signature } = request;
    if (!isPlainObject(bundle)) return fail("invalid-bundle");
    const { publisherId, version, policyRevision, rules } = bundle;
    if (!nonEmptyText(publisherId, 128)) return fail("invalid-publisher");
    if (!own(store.trustedPublishers, publisherId))
      return fail("untrusted-publisher");
    const publicKey = store.trustedPublishers[publisherId];
    if (typeof publicKey !== "string" || !HEX_64.test(publicKey))
      return fail("untrusted-publisher");
    if (!validVersion(version)) return fail("invalid-version");
    if (!validPolicyRevision(policyRevision))
      return fail("invalid-policy-revision");
    if (!Array.isArray(rules) || rules.length === 0)
      return fail("invalid-rules");
    // evaluatePolicy validates rules before the context; passing null lets us
    // distinguish structural rule errors ("invalid-context" means rules passed).
    const sanity = evaluatePolicy({ policyRevision, rules }, null);
    if (sanity.reason !== "invalid-context") return fail("invalid-rules");
    let canonical;
    try {
      canonical = canonicalBundleJson(bundle);
    } catch {
      return fail("invalid-bundle");
    }
    if (utf8(canonical).byteLength > MAX_BUNDLE_BYTES)
      return fail("bundle-too-large");
    if (store.pinnedVersion !== null && version !== store.pinnedVersion)
      return fail("version-pinned");
    if (!(await verifyBundleSignature(publicKey, canonical, signature)))
      return fail("invalid-signature");
    if (store.pinnedVersion === null && store.active) {
      const versionOrder = compareMonotonic(version, store.active.version);
      if (versionOrder === null) return fail("version-mismatch");
      if (versionOrder < 0) return fail("version-downgrade");
      const revisionOrder = compareMonotonic(
        policyRevision,
        store.active.policyRevision,
      );
      if (revisionOrder === null) return fail("policy-revision-mismatch");
      if (revisionOrder < 0) return fail("policy-revision-downgrade");
    }
    const frozen = deepFreeze(JSON.parse(canonical));
    const bundleDigest = await digest(canonical);
    store.active = frozen;
    store.activeSignature = signature;
    store.activeDigest = bundleDigest;
    store.loadedAt = now;
    store.history.push({
      version,
      publisherId,
      policyRevision,
      signature,
      digest: bundleDigest,
      loadedAt: now,
      bundle: frozen,
    });
    if (store.history.length > MAX_HISTORY)
      store.history.splice(0, store.history.length - MAX_HISTORY);
    return {
      ok: true,
      reason: "loaded",
      version,
      publisherId,
      policyRevision,
      bundle: frozen,
      digest: bundleDigest,
    };
  } catch {
    return fail("policy-error");
  }
}

export function pinVersion(store, version) {
  validateBundleStore(store);
  check(validVersion(version), 400, "Invalid bundle version");
  store.pinnedVersion = version;
  return { ok: true, pinnedVersion: version };
}

export function getActiveBundle(store) {
  if (!isPlainObject(store) || store.active === null) return null;
  return store.active;
}
