// Bounded policy evaluation and scoped, signed capabilities for the mesh
// executor. Every check fails closed: malformed input, stale revisions,
// replay, wrong peers and paths outside the workspace are denied.
import { digest, mac } from "./crypto.mjs";

const MAX_RULES = 64;
const MAX_MATCH_FIELDS = 16;
const MAX_MATCH_VALUES = 32;
const MAX_STRING = 1024;
const MAX_RESOURCE = 4096;
const MAX_REASON = 256;
const MAX_CONTEXT_DEPTH = 8;
const MAX_CONTEXT_NODES = 1024;
const MAX_CONTEXT_KEYS = 64;
const MAX_ARRAY = 64;
const MAX_DELEGATION_DEPTH = 32;
const CAPABILITY_DOMAIN = "sudoloco/mesh-policy/Capability/v1";
const DECISIONS = Object.freeze(["allow", "deny", "ask"]);
const MATCH_OPERATORS = Object.freeze([
  "equals",
  "in",
  "prefix",
  "suffix",
  "exists",
]);
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const HEX = /^[0-9a-f]+$/;
const PSYCHO_MAX_BYTES = 8192;
// Parity with crates/policy/src/lib.rs (pinned anomalyco/psychoscript):
// forbidden auto-allow outcomes and host globals available in neither sandbox.
const PSYCHO_FORBIDDEN_OUTCOMES = new Set([
  "allow",
  "bypass",
  "skip_auth",
  "auto_approve",
]);
const PSYCHO_FORBIDDEN_TOKEN = /\b(bypass|skip_auth|auto_approve)\b/i;
const PSYCHO_FORBIDDEN_GLOBAL =
  /(?<![.$\w])(process|require|fetch|eval|Function|globalThis|Deno|Bun)\b/;
const PSYCHO_HOOK_DEFINITION =
  /\b(?:async\s+)?function\s+(routeNotification|evaluateSudo)\b|\b(?:const|let|var)\s+(routeNotification|evaluateSudo)\s*=\s*(?:async\s+)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)|\b(routeNotification|evaluateSudo)\s*=\s*(?:async\s+)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/;

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isHex = (value, length) =>
  typeof value === "string" && value.length === length && HEX.test(value);
const validKey = (key) => typeof key === "string" && key.length >= 32;
const nonEmptyText = (value, max = MAX_STRING) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  !CONTROL_CHARS.test(value);
const validPolicyRevision = (value) =>
  nonEmptyText(value, 128) || (Number.isSafeInteger(value) && value >= 0);

function isPlainObject(value) {
  try {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  } catch {
    return false;
  }
}

const policyResult = (decision, reason, policyRevision) => ({
  decision,
  reason: String(reason),
  policyRevision: policyRevision ?? null,
});
const deny = (reason, policyRevision = null) =>
  policyResult("deny", reason, policyRevision);

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function sanitizeValue(value, state, depth) {
  if (state.nodes++ >= MAX_CONTEXT_NODES) return { ok: false };
  if (value === null || typeof value === "boolean") return { ok: true, value };
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value === "number")
    return Number.isFinite(value)
      ? { ok: true, value }
      : { ok: false };
  if (typeof value === "string")
    return value.length <= MAX_STRING ? { ok: true, value } : { ok: false };
  if (depth >= MAX_CONTEXT_DEPTH) return { ok: false };
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY) return { ok: false };
    const copy = [];
    for (let i = 0; i < value.length; i++) {
      let item;
      try {
        item = value[i];
      } catch {
        return { ok: false };
      }
      const next = sanitizeValue(item, state, depth + 1);
      if (!next.ok) return { ok: false };
      copy.push(next.value);
    }
    return { ok: true, value: copy };
  }
  if (!isPlainObject(value)) return { ok: false };
  let keys;
  try {
    keys = Object.keys(value);
  } catch {
    return { ok: false };
  }
  if (keys.length > MAX_CONTEXT_KEYS) return { ok: false };
  const copy = Object.create(null);
  for (const key of keys) {
    if (
      typeof key !== "string" ||
      key.length === 0 ||
      key.length > MAX_CONTEXT_KEYS ||
      FORBIDDEN_KEYS.has(key) ||
      CONTROL_CHARS.test(key)
    )
      return { ok: false };
    let item;
    try {
      item = value[key];
    } catch {
      return { ok: false };
    }
    const next = sanitizeValue(item, state, depth + 1);
    if (!next.ok) return { ok: false };
    copy[key] = next.value;
  }
  return { ok: true, value: copy };
}

function sanitizeContext(context) {
  try {
    if (!isPlainObject(context)) return { ok: false };
    const result = sanitizeValue(context, { nodes: 0 }, 0);
    if (!result.ok) return result;
    return { ok: true, value: deepFreeze(result.value) };
  } catch {
    return { ok: false };
  }
}

const isPrimitiveValue = (value) =>
  value === null ||
  typeof value === "boolean" ||
  Number.isFinite(value) ||
  (typeof value === "string" && value.length <= MAX_STRING);

function validMatchSpec(spec) {
  if (isPrimitiveValue(spec)) return true;
  if (Array.isArray(spec)) {
    return (
      spec.length > 0 &&
      spec.length <= MAX_MATCH_VALUES &&
      spec.every(isPrimitiveValue)
    );
  }
  if (!isPlainObject(spec)) return false;
  const keys = Object.keys(spec);
  if (keys.length === 0 || keys.length > MATCH_OPERATORS.length) return false;
  for (const key of keys) {
    if (!MATCH_OPERATORS.includes(key)) return false;
    const value = spec[key];
    if (key === "equals" && !isPrimitiveValue(value)) return false;
    if (
      key === "in" &&
      !(
        Array.isArray(value) &&
        value.length > 0 &&
        value.length <= MAX_MATCH_VALUES &&
        value.every(isPrimitiveValue)
      )
    )
      return false;
    if (
      (key === "prefix" || key === "suffix") &&
      !nonEmptyText(value, MAX_STRING)
    )
      return false;
    if (key === "exists" && typeof value !== "boolean") return false;
  }
  return true;
}

function matchField(present, actual, spec) {
  if (Array.isArray(spec))
    return present && spec.some((expected) => actual === expected);
  if (isPlainObject(spec)) {
    if (own(spec, "exists") && spec.exists !== present) return false;
    if (own(spec, "equals")) {
      if (!present || actual !== spec.equals) return false;
    }
    if (own(spec, "in")) {
      if (!present || !spec.in.some((expected) => actual === expected))
        return false;
    }
    if (own(spec, "prefix")) {
      if (
        !present ||
        typeof actual !== "string" ||
        !actual.startsWith(spec.prefix)
      )
        return false;
    }
    if (own(spec, "suffix")) {
      if (
        !present ||
        typeof actual !== "string" ||
        !actual.endsWith(spec.suffix)
      )
        return false;
    }
    return true;
  }
  return present && actual === spec;
}

function validateRule(rule) {
  if (!isPlainObject(rule)) return null;
  if (!DECISIONS.includes(rule.decision)) return null;
  const reason =
    rule.reason === undefined ? "rule-" + rule.decision : rule.reason;
  if (!nonEmptyText(reason, MAX_REASON)) return null;
  let match = null;
  if (rule.match !== undefined) {
    if (!isPlainObject(rule.match)) return null;
    const entries = Object.entries(rule.match);
    if (entries.length > MAX_MATCH_FIELDS) return null;
    for (const [key, spec] of entries) {
      if (
        typeof key !== "string" ||
        key.length === 0 ||
        key.length > MAX_CONTEXT_KEYS ||
        FORBIDDEN_KEYS.has(key) ||
        CONTROL_CHARS.test(key) ||
        !validMatchSpec(spec)
      )
        return null;
    }
    match = entries;
  }
  let when = null;
  if (rule.when !== undefined) {
    if (typeof rule.when !== "function") return null;
    when = rule.when;
  }
  return { decision: rule.decision, reason, match, when };
}

// Separate code from comments and string literals so parity checks can look at
// identifiers without being fooled by prose, and inspect literal outcomes
// without treating string content as executable host access.
function scanPsychoScript(source) {
  const code = [];
  const strings = [];
  let i = 0;
  const n = source.length;
  function readString(quote) {
    let value = "";
    i += 1;
    while (i < n) {
      const c = source[i];
      if (c === quote) {
        i += 1;
        break;
      }
      if (c === "\\") {
        if (i + 1 >= n) {
          i += 1;
          break;
        }
        const e = source[i + 1];
        if (e === "u" && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) {
          value += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16));
          i += 6;
        } else if (
          e === "x" &&
          /^[0-9a-fA-F]{2}$/.test(source.slice(i + 2, i + 4))
        ) {
          value += String.fromCharCode(parseInt(source.slice(i + 2, i + 4), 16));
          i += 4;
        } else {
          const simple = {
            n: "\n",
            r: "\r",
            t: "\t",
            b: "\b",
            f: "\f",
            v: "\v",
            "0": "\u0000",
          };
          value += own(simple, e) ? simple[e] : e;
          i += 2;
        }
        continue;
      }
      if (quote === "`" && c === "$" && source[i + 1] === "{") {
        i += 2;
        scanCode(true);
        continue;
      }
      value += c;
      i += 1;
    }
    strings.push(value);
  }
  function scanCode(stopAtBrace) {
    let depth = 0;
    while (i < n) {
      const c = source[i];
      const next = source[i + 1];
      if (stopAtBrace && c === "}" && depth === 0) {
        i += 1;
        return;
      }
      if (c === "{") depth += 1;
      else if (c === "}" && depth > 0) depth -= 1;
      if (c === "/" && next === "/") {
        i += 2;
        while (i < n && source[i] !== "\n" && source[i] !== "\r") i += 1;
        code.push(" ");
        continue;
      }
      if (c === "/" && next === "*") {
        i += 2;
        while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
        i = Math.min(n, i + 2);
        code.push(" ");
        continue;
      }
      if (c === "'" || c === '"' || c === "`") {
        readString(c);
        code.push(" ");
        continue;
      }
      code.push(c);
      i += 1;
    }
  }
  scanCode(false);
  return { code: code.join(""), strings };
}

// Parity check for the Anomaly PsychoScript safety invariants enforced by
// crates/policy/src/lib.rs: bounded non-empty source without null bytes, a
// defined routeNotification or evaluateSudo hook, no ForbiddenAutoAllow
// outcome/token, and no host FS/network globals.
export function validatePsychoScriptPolicy(scriptSource, options = {}) {
  const invalid = (reason) => ({ valid: false, reason });
  try {
    if (typeof scriptSource !== "string") return invalid("invalid-script");
    const opts = options === undefined ? {} : options;
    if (!isPlainObject(opts)) return invalid("invalid-options");
    const maxBytes =
      own(opts, "maxBytes") && opts.maxBytes !== undefined
        ? opts.maxBytes
        : PSYCHO_MAX_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
      return invalid("invalid-options");
    if (scriptSource.includes("\u0000")) return invalid("null-byte");
    if (scriptSource.trim().length === 0) return invalid("empty-script");
    if (new TextEncoder().encode(scriptSource).length > maxBytes)
      return invalid("script-too-large");
    const { code, strings } = scanPsychoScript(scriptSource);
    for (const value of strings) {
      if (PSYCHO_FORBIDDEN_OUTCOMES.has(value.trim().toLowerCase()))
        return invalid("forbidden-auto-allow");
    }
    if (PSYCHO_FORBIDDEN_TOKEN.test(code)) return invalid("forbidden-auto-allow");
    if (PSYCHO_FORBIDDEN_GLOBAL.test(code)) return invalid("forbidden-global");
    if (!PSYCHO_HOOK_DEFINITION.test(code)) return invalid("missing-hook");
    return { valid: true, reason: "ok" };
  } catch {
    return invalid("invalid-script");
  }
}

const PSYCHO_HOOK_RULES = Object.freeze({
  routeNotification: Object.freeze({
    ctx: Object.freeze({
      app: "Mail",
      summary: "Build",
      body: "Test",
      urgency: 1,
      hour: 14,
    }),
    allowed: new Set(["normal", "mute", "muted", "priority"]),
    forbidden: null,
  }),
  evaluateSudo: Object.freeze({
    ctx: Object.freeze({
      command: "id",
      user: "root",
      ruser: "user",
      cwd: "/",
      process_chain: Object.freeze(["sh"]),
      active_window: null,
    }),
    allowed: new Set([
      "deny",
      "require_faceid",
      "faceid",
      "require_faceid_and_screenshot",
      "screenshot",
    ]),
    forbidden: PSYCHO_FORBIDDEN_OUTCOMES,
  }),
});

let psychoScriptModule;
async function loadPsychoScript() {
  if (!psychoScriptModule) {
    psychoScriptModule = (async () => {
      try {
        return await import("psychoscript");
      } catch {
        return await import(
          new URL(
            "../volumes/node_modules/psychoscript/dist/index.js",
            import.meta.url,
          ).href
        );
      }
    })().catch((error) => {
      psychoScriptModule = undefined;
      throw error;
    });
  }
  return psychoScriptModule;
}

// Execute one hook in the pinned confined Anomaly PsychoScript runtime using
// the same synthetic context and wrapper shape as crates/policy. The hook may
// not have ambient access beyond its ctx argument.
export async function evaluatePsychoScriptInVm(scriptSource, options = {}) {
  const failed = (reason) => ({ ok: false, reason });
  try {
    if (typeof scriptSource !== "string") return failed("invalid-script");
    const opts = options === undefined ? {} : options;
    if (!isPlainObject(opts)) return failed("invalid-options");
    const hook = opts.hook;
    const timeoutMs = opts.timeoutMs === undefined ? 150 : opts.timeoutMs;
    if (typeof hook !== "string" || !/^[A-Za-z_$][\w$]*$/.test(hook))
      return failed("invalid-hook");
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs <= 0 ||
      timeoutMs > 1000
    )
      return failed("invalid-timeout");
    const sanitized = sanitizeContext(opts.ctx === undefined ? {} : opts.ctx);
    if (!sanitized.ok) return failed("invalid-context");
    let ctxJson;
    try {
      ctxJson = JSON.stringify(sanitized.value);
    } catch {
      return failed("invalid-context");
    }
    if (typeof ctxJson !== "string") return failed("invalid-context");
    const { Runtime } = await loadPsychoScript();
    const runtime = Runtime.make({
      limits: { timeoutMs, maxOutputBytes: 32768 },
    });
    const wrapper =
      `const ctx = ${ctxJson};\n${scriptSource}\n` +
      `if (typeof ${hook} !== "function") return null;\n` +
      `return [${hook}(ctx)];`;
    const result = await runtime.execute(wrapper);
    if (!result || result.ok !== true) return failed("execution-failed");
    return { ok: true, value: result.value === undefined ? null : result.value };
  } catch {
    return failed("execution-failed");
  }
}

// Async parity validation: static checks plus real VM execution of both hooks
// on synthetic contexts, matching crates/policy::validate_policy.
export async function validatePsychoScriptPolicyAsync(
  scriptSource,
  options = {},
) {
  const invalid = (reason) => ({ valid: false, reason });
  const staticResult = validatePsychoScriptPolicy(scriptSource, options);
  if (!staticResult.valid) return staticResult;
  let foundHook = false;
  for (const [hook, rule] of Object.entries(PSYCHO_HOOK_RULES)) {
    const outcome = await evaluatePsychoScriptInVm(scriptSource, {
      hook,
      ctx: rule.ctx,
    });
    if (!outcome.ok) return invalid("invalid-script");
    if (outcome.value === null) continue;
    if (!Array.isArray(outcome.value) || outcome.value.length !== 1)
      return invalid("invalid-script");
    const answer = outcome.value[0];
    if (typeof answer !== "string") return invalid("invalid-decision");
    const decision = answer.trim().toLowerCase();
    if (rule.forbidden && rule.forbidden.has(decision))
      return invalid("forbidden-auto-allow");
    if (!rule.allowed.has(decision)) return invalid("invalid-decision");
    foundHook = true;
  }
  if (!foundHook) return invalid("missing-hook");
  return { valid: true, reason: "ok" };
}

// FR-008: evaluate bounded declarative rules against a plain context.
// Precedence is deny > ask > allow; no matching rule denies. A rules argument
// may be an array of rules or { policyRevision, rules }. Each rule is
// { decision, reason?, match?, when? }. Any invalid rule, invalid context or
// runtime error denies the whole evaluation.
export function evaluatePolicy(rules, context) {
  let policyRevision = null;
  try {
    let list;
    if (Array.isArray(rules)) {
      list = rules;
    } else if (isPlainObject(rules)) {
      let revision = null;
      if (own(rules, "policyRevision")) revision = rules.policyRevision;
      else if (own(rules, "revision")) revision = rules.revision;
      if (revision !== null && revision !== undefined) {
        if (!validPolicyRevision(revision))
          return deny("invalid-policy-revision", null);
        policyRevision = revision;
      }
      list = rules.rules;
    } else {
      return deny("invalid-rules", null);
    }
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_RULES)
      return deny("invalid-rules", policyRevision);
    const parsed = [];
    for (const rule of list) {
      const valid = validateRule(rule);
      if (!valid) return deny("invalid-rule", policyRevision);
      parsed.push(valid);
    }
    const sanitized = sanitizeContext(context);
    if (!sanitized.ok) return deny("invalid-context", policyRevision);
    const ctx = sanitized.value;
    let allowReason = null;
    let askReason = null;
    let denyReason = null;
    for (const rule of parsed) {
      let matched = true;
      if (rule.match) {
        for (const [key, spec] of rule.match) {
          const present = own(ctx, key);
          const actual = present ? ctx[key] : undefined;
          if (!matchField(present, actual, spec)) {
            matched = false;
            break;
          }
        }
      }
      if (matched && rule.when) {
        let outcome;
        try {
          outcome = rule.when(ctx);
        } catch {
          return deny("policy-error", policyRevision);
        }
        if (outcome && typeof outcome.then === "function")
          return deny("policy-error", policyRevision);
        matched = outcome === true;
      }
      if (!matched) continue;
      if (rule.decision === "deny" && denyReason === null)
        denyReason = rule.reason;
      else if (rule.decision === "ask" && askReason === null)
        askReason = rule.reason;
      else if (rule.decision === "allow" && allowReason === null)
        allowReason = rule.reason;
    }
    if (denyReason !== null)
      return policyResult("deny", denyReason, policyRevision);
    if (askReason !== null) return policyResult("ask", askReason, policyRevision);
    if (allowReason !== null)
      return policyResult("allow", allowReason, policyRevision);
    return deny("no-matching-rule", policyRevision);
  } catch {
    return deny("policy-error", policyRevision);
  }
}

function capabilityPayload(cap) {
  return [
    CAPABILITY_DOMAIN,
    cap.principal,
    cap.machine,
    cap.taskId,
    cap.operation,
    cap.resource,
    cap.policyRevision,
    cap.parentGrantDigest,
    cap.delegationDepth,
    cap.maxDelegationDepth,
    cap.issuedAt,
    cap.expiresAt,
    cap.nonce,
  ];
}

function validCapabilityShape(cap, now, checkTime) {
  if (!isPlainObject(cap)) return false;
  if (
    !nonEmptyText(cap.principal, 256) ||
    !nonEmptyText(cap.machine, 256) ||
    !nonEmptyText(cap.taskId, 256) ||
    !nonEmptyText(cap.operation, 256) ||
    !nonEmptyText(cap.resource, MAX_RESOURCE)
  )
    return false;
  if (!validPolicyRevision(cap.policyRevision)) return false;
  if (!(cap.parentGrantDigest === null || isHex(cap.parentGrantDigest, 64)))
    return false;
  if (!Number.isSafeInteger(cap.delegationDepth) || cap.delegationDepth < 0)
    return false;
  if (
    !Number.isSafeInteger(cap.maxDelegationDepth) ||
    cap.maxDelegationDepth < cap.delegationDepth ||
    cap.maxDelegationDepth > MAX_DELEGATION_DEPTH
  )
    return false;
  if (cap.delegationDepth > 0 && cap.parentGrantDigest === null) return false;
  if (!Number.isSafeInteger(cap.issuedAt) || cap.issuedAt < 0) return false;
  if (!Number.isSafeInteger(cap.expiresAt) || cap.expiresAt <= cap.issuedAt)
    return false;
  if (!isHex(cap.nonce, 32) || !isHex(cap.signature, 64)) return false;
  if (checkTime) {
    if (!Number.isSafeInteger(now) || now < 0) return false;
    if (cap.issuedAt > now) return false;
    if (now >= cap.expiresAt) return false;
  }
  return true;
}

async function verifyMac(key, payload, signatureHex) {
  if (!validKey(key) || !isHex(signatureHex, 64)) return false;
  const utf8 = new TextEncoder();
  const k = await crypto.subtle.importKey(
    "raw",
    utf8.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const bytes = Uint8Array.from(signatureHex.match(/../g), (s) =>
    parseInt(s, 16),
  );
  return crypto.subtle.verify(
    "HMAC",
    k,
    bytes,
    utf8.encode(JSON.stringify(payload)),
  );
}

async function verifyCapability(key, cap) {
  if (!validKey(key) || !isPlainObject(cap) || !isHex(cap.signature, 64))
    return false;
  try {
    return await verifyMac(key, capabilityPayload(cap), cap.signature);
  } catch {
    return false;
  }
}

const newNonce = () => crypto.randomUUID().replaceAll("-", "");

// FR-009: issue a signed capability bound to its principal, machine, task,
// operation, resource, policy revision, delegation lineage and expiry.
export async function issueCapability(key, fields) {
  try {
    if (!validKey(key) || !isPlainObject(fields)) return null;
    const now = fields.now === undefined ? Date.now() : fields.now;
    if (!Number.isSafeInteger(now) || now < 0) return null;
    const {
      principal,
      machine,
      taskId,
      operation,
      resource,
      policyRevision,
      expiresAt,
    } = fields;
    const parentGrantDigest =
      fields.parentGrantDigest === undefined ? null : fields.parentGrantDigest;
    const delegationDepth =
      fields.delegationDepth === undefined ? 0 : fields.delegationDepth;
    const maxDelegationDepth =
      fields.maxDelegationDepth === undefined ? 0 : fields.maxDelegationDepth;
    if (
      !nonEmptyText(principal, 256) ||
      !nonEmptyText(machine, 256) ||
      !nonEmptyText(taskId, 256) ||
      !nonEmptyText(operation, 256) ||
      !nonEmptyText(resource, MAX_RESOURCE)
    )
      return null;
    if (!validPolicyRevision(policyRevision)) return null;
    if (!(parentGrantDigest === null || isHex(parentGrantDigest, 64)))
      return null;
    if (
      !Number.isSafeInteger(delegationDepth) ||
      delegationDepth < 0 ||
      delegationDepth > MAX_DELEGATION_DEPTH
    )
      return null;
    if (
      !Number.isSafeInteger(maxDelegationDepth) ||
      maxDelegationDepth < delegationDepth ||
      maxDelegationDepth > MAX_DELEGATION_DEPTH
    )
      return null;
    if (delegationDepth > 0 && parentGrantDigest === null) return null;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
    const cap = {
      principal,
      machine,
      taskId,
      operation,
      resource,
      policyRevision,
      parentGrantDigest,
      delegationDepth,
      maxDelegationDepth,
      issuedAt: now,
      expiresAt,
      nonce: newNonce(),
    };
    cap.signature = await mac(key, capabilityPayload(cap));
    return cap;
  } catch {
    return null;
  }
}

function pathSegments(value) {
  if (!nonEmptyText(value, MAX_RESOURCE)) return null;
  if (value.includes("\\")) return null;
  const absolute = value.startsWith("/");
  const segments = [];
  for (const part of value.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    segments.push(part);
  }
  return { absolute, segments };
}

function pathNarrows(parent, child) {
  const p = pathSegments(parent);
  const c = pathSegments(child);
  if (!p || !c) return false;
  if (p.absolute !== c.absolute) return false;
  if (c.segments.length < p.segments.length) return false;
  for (let i = 0; i < p.segments.length; i++) {
    if (p.segments[i] !== c.segments[i]) return false;
  }
  return true;
}

// FR-009 delegation: a child may only narrow the parent's resource, keep the
// same operation/principals/revision, shorten expiry and stay within the
// parent's delegation ceiling. The child's HMAC binds the parent digest.
export async function delegateCapability(
  key,
  parentCap,
  childOverrides = {},
  now = Date.now(),
) {
  try {
    if (!validKey(key) || !Number.isSafeInteger(now) || now < 0) return null;
    if (!isPlainObject(childOverrides)) return null;
    if (!validCapabilityShape(parentCap, now, true)) return null;
    if (!(await verifyCapability(key, parentCap))) return null;
    if (parentCap.delegationDepth >= parentCap.maxDelegationDepth) return null;
    const allowed = new Set([
      "principal",
      "machine",
      "taskId",
      "operation",
      "resource",
      "policyRevision",
      "expiresAt",
      "maxDelegationDepth",
    ]);
    for (const keyName of Object.keys(childOverrides)) {
      if (!allowed.has(keyName)) return null;
    }
    const principal =
      childOverrides.principal === undefined
        ? parentCap.principal
        : childOverrides.principal;
    const machine =
      childOverrides.machine === undefined
        ? parentCap.machine
        : childOverrides.machine;
    const taskId =
      childOverrides.taskId === undefined
        ? parentCap.taskId
        : childOverrides.taskId;
    const operation =
      childOverrides.operation === undefined
        ? parentCap.operation
        : childOverrides.operation;
    const policyRevision =
      childOverrides.policyRevision === undefined
        ? parentCap.policyRevision
        : childOverrides.policyRevision;
    if (
      principal !== parentCap.principal ||
      machine !== parentCap.machine ||
      taskId !== parentCap.taskId ||
      policyRevision !== parentCap.policyRevision
    )
      return null;
    if (operation !== parentCap.operation) return null;
    let resource = parentCap.resource;
    if (childOverrides.resource !== undefined) {
      if (!pathNarrows(parentCap.resource, childOverrides.resource)) return null;
      resource = childOverrides.resource;
    }
    let maxDelegationDepth = parentCap.maxDelegationDepth;
    if (childOverrides.maxDelegationDepth !== undefined) {
      const value = childOverrides.maxDelegationDepth;
      if (
        !Number.isSafeInteger(value) ||
        value < 0 ||
        value > parentCap.maxDelegationDepth ||
        value > MAX_DELEGATION_DEPTH
      )
        return null;
      maxDelegationDepth = value;
    }
    const delegationDepth = parentCap.delegationDepth + 1;
    if (
      delegationDepth > maxDelegationDepth ||
      delegationDepth > parentCap.maxDelegationDepth ||
      delegationDepth > MAX_DELEGATION_DEPTH
    )
      return null;
    let expiresAt = parentCap.expiresAt;
    if (childOverrides.expiresAt !== undefined) {
      const value = childOverrides.expiresAt;
      if (
        !Number.isSafeInteger(value) ||
        value <= now ||
        value > parentCap.expiresAt
      )
        return null;
      expiresAt = value;
    }
    const child = {
      principal,
      machine,
      taskId,
      operation,
      resource,
      policyRevision,
      parentGrantDigest: await digest(parentCap.signature),
      delegationDepth,
      maxDelegationDepth,
      issuedAt: now,
      expiresAt,
      nonce: newNonce(),
    };
    child.signature = await mac(key, capabilityPayload(child));
    return child;
  } catch {
    return null;
  }
}

function normalizeWorkspaceRoot(root) {
  const p = pathSegments(root);
  if (!p || !p.absolute) return null;
  return p.segments.length ? "/" + p.segments.join("/") : "/";
}

function resolveWorkspaceResource(root, resource) {
  const p = pathSegments(resource);
  if (!p) return null;
  if (p.absolute) return p.segments.length ? "/" + p.segments.join("/") : "/";
  if (!p.segments.length) return root;
  return root === "/" ? "/" + p.segments.join("/") : root + "/" + p.segments.join("/");
}

function pathContains(parent, child) {
  if (parent === "/") return child.startsWith("/");
  return child === parent || child.startsWith(parent + "/");
}

function nonceUsed(store, nonce) {
  if (store instanceof Set || store instanceof Map) return store.has(nonce);
  if (Array.isArray(store)) return store.includes(nonce);
  if (store && typeof store.has === "function") return Boolean(store.has(nonce));
  return undefined;
}

function consumeNonce(store, nonce, now) {
  if (store instanceof Set) {
    store.add(nonce);
    return true;
  }
  if (store instanceof Map) {
    store.set(nonce, now);
    return true;
  }
  if (Array.isArray(store)) {
    store.push(nonce);
    return true;
  }
  if (store && typeof store.add === "function") {
    store.add(nonce);
    return true;
  }
  if (store && typeof store.set === "function") {
    store.set(nonce, now);
    return true;
  }
  return false;
}

// FR-010: verify the capability at the executor, including signature, expiry,
// peer binding, revision freshness, workspace confinement and single-use nonce.
export async function enforceCapability(key, cap, options) {
  const denied = (reason) => ({ allowed: false, reason });
  try {
    if (!isPlainObject(options)) return denied("invalid-request");
    const now = options.now === undefined ? Date.now() : options.now;
    if (!validKey(key)) return denied("invalid-key");
    if (!Number.isSafeInteger(now) || now < 0) return denied("invalid-time");
    if (!validCapabilityShape(cap, now, false))
      return denied("invalid-capability");
    if (!(await verifyCapability(key, cap))) return denied("invalid-signature");
    if (cap.issuedAt > now) return denied("not-yet-valid");
    if (now >= cap.expiresAt) return denied("expired");
    const {
      expectedMachine,
      expectedPrincipal,
      operation,
      resource,
      workspaceRoot,
      currentPolicyRevision,
      consumedNonces,
    } = options;
    if (
      !nonEmptyText(expectedMachine, 256) ||
      !nonEmptyText(expectedPrincipal, 256) ||
      !nonEmptyText(operation, 256)
    )
      return denied("invalid-request");
    if (cap.machine !== expectedMachine) return denied("machine-mismatch");
    if (cap.principal !== expectedPrincipal)
      return denied("principal-mismatch");
    if (cap.operation !== operation) return denied("operation-mismatch");
    if (cap.policyRevision !== currentPolicyRevision)
      return denied("policy-revision-mismatch");
    if (!nonEmptyText(resource, MAX_RESOURCE))
      return denied("invalid-resource");
    const root = normalizeWorkspaceRoot(workspaceRoot);
    if (!root) return denied("invalid-workspace-root");
    const target = resolveWorkspaceResource(root, resource);
    if (!target) return denied("invalid-resource");
    if (!pathContains(root, target))
      return denied("resource-outside-workspace");
    const capTarget = resolveWorkspaceResource(root, cap.resource);
    if (!capTarget || !pathContains(root, capTarget))
      return denied("resource-outside-workspace");
    if (!pathContains(capTarget, target))
      return denied("resource-outside-capability");
    if (!consumedNonces) return denied("invalid-nonce-store");
    const used = nonceUsed(consumedNonces, cap.nonce);
    if (used === undefined) return denied("invalid-nonce-store");
    if (used) return denied("nonce-replayed");
    if (!consumeNonce(consumedNonces, cap.nonce, now))
      return denied("invalid-nonce-store");
    return { allowed: true, reason: "allowed" };
  } catch {
    return denied("policy-error");
  }
}
