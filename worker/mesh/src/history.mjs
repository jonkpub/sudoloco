// Tamper-evident, redactable execution history for FR-021.
//
// Events are chained with SHA-256 over a canonical array:
//   ["sudoloco-history-v1", workflowId, prevHash, id, at, actor, type,
//    taskId ?? null, detailDigest]
// Sensitive event fields are hashed as part of detailDigest, then redacted for
// export while the chain hashes remain verifiable.
import { digest } from "./crypto.mjs";
import { check } from "./graph.mjs";

export const HISTORY_VERSION = "sudoloco-history-v1";
export const GENESIS_HASH = "0".repeat(64);
export const MAX_HISTORY_EVENTS = 10_000;
export const MAX_CANONICAL_DEPTH = 16;

const sensitiveKeys = new Set([
  "input",
  "priorInput",
  "token",
  "signature",
  "secret",
  "ticket",
  "password",
  "passphrase",
  "credential",
  "apiKey",
  "authorization",
  "cookie",
  "privateKey",
]);

const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);

const chainFields = new Set([
  "prevHash",
  "eventHash",
  "detailDigest",
  "redacted",
]);

function canonical(value, depth = 0) {
  if (value === null || typeof value !== "object") return value;
  check(
    depth <= MAX_CANONICAL_DEPTH,
    400,
    "History detail exceeds maximum nesting depth",
  );
  if (Array.isArray(value)) return value.map((item) => canonical(item, depth + 1));
  const result = Object.create(null);
  for (const key of Object.keys(value).sort()) {
    if (forbiddenKeys.has(key)) continue;
    const item = value[key];
    if (item !== undefined) result[key] = canonical(item, depth + 1);
  }
  return result;
}

function detailOf(event) {
  const detail = {};
  for (const [key, value] of Object.entries(event)) {
    if (
      key === "id" ||
      key === "at" ||
      key === "actor" ||
      key === "type" ||
      key === "taskId" ||
      chainFields.has(key) ||
      forbiddenKeys.has(key)
    )
      continue;
    if (value !== undefined) detail[key] = value;
  }
  return detail;
}

function digestDetail(event) {
  return digest(JSON.stringify(canonical(detailOf(event))));
}

function eventHash(workflowId, prevHash, event, detailDigest) {
  return digest(
    JSON.stringify([
      HISTORY_VERSION,
      workflowId,
      prevHash,
      event.id,
      event.at,
      event.actor,
      event.type,
      event.taskId ?? null,
      detailDigest,
    ]),
  );
}

export async function chainEvents(workflowId, events) {
  if (!Array.isArray(events)) throw new TypeError("Events must be an array");
  check(
    events.length <= MAX_HISTORY_EVENTS,
    400,
    "Too many history events",
  );
  const chained = [];
  let prevHash = GENESIS_HASH;
  for (const source of events) {
    const event = { ...source };
    const detailDigest = await digestDetail(event);
    const hash = await eventHash(workflowId, prevHash, event, detailDigest);
    chained.push({
      ...event,
      prevHash,
      detailDigest,
      eventHash: hash,
    });
    prevHash = hash;
  }
  return chained;
}

function redactValue(value, key, depth = 0) {
  if (sensitiveKeys.has(key)) return "[redacted]";
  if (Array.isArray(value)) {
    check(
      depth <= MAX_CANONICAL_DEPTH,
      400,
      "History detail exceeds maximum nesting depth",
    );
    return value.map((item) => redactValue(item, undefined, depth + 1));
  }
  if (value && typeof value === "object") {
    check(
      depth <= MAX_CANONICAL_DEPTH,
      400,
      "History detail exceeds maximum nesting depth",
    );
    const result = {};
    for (const [name, item] of Object.entries(value)) {
      if (forbiddenKeys.has(name)) continue;
      result[name] = redactValue(item, name, depth + 1);
    }
    return result;
  }
  return value;
}

export function redactEvent(event) {
  const result = {};
  for (const [key, value] of Object.entries(event)) {
    if (chainFields.has(key) || forbiddenKeys.has(key)) continue;
    result[key] = redactValue(value, key);
  }
  // Preserve verifiable chain metadata and mark the event as redacted so the
  // verifier knows the detail digest covers the pre-redaction values.
  for (const key of ["prevHash", "detailDigest", "eventHash"]) {
    if (event[key] !== undefined) result[key] = event[key];
  }
  result.redacted = true;
  return result;
}

export async function exportRedactedHistory(workflow) {
  const events = await chainEvents(workflow.id, workflow.events ?? []);
  return {
    workflowId: workflow.id,
    status: workflow.status,
    revision: workflow.revision,
    createdAt: workflow.createdAt,
    updatedAt: workflow.updatedAt,
    redacted: true,
    events: events.map(redactEvent),
  };
}

export async function verifyHistoryChain(workflowId, chainedEvents) {
  if (!Array.isArray(chainedEvents))
    return { ok: false, index: -1, reason: "Events must be an array" };
  check(
    chainedEvents.length <= MAX_HISTORY_EVENTS,
    400,
    "Too many history events",
  );
  let prevHash = GENESIS_HASH;
  for (let index = 0; index < chainedEvents.length; index++) {
    const event = chainedEvents[index];
    if (!event || typeof event !== "object" || Array.isArray(event))
      return { ok: false, index, reason: "Malformed event" };
    if (event.prevHash !== prevHash)
      return { ok: false, index, reason: "prevHash mismatch" };
    let detailDigest;
    if (event.redacted === true) {
      detailDigest = event.detailDigest;
      if (typeof detailDigest !== "string" || !/^[0-9a-f]{64}$/.test(detailDigest))
        return { ok: false, index, reason: "detailDigest mismatch" };
    } else {
      detailDigest = await digestDetail(event);
      if (
        event.detailDigest !== undefined &&
        event.detailDigest !== detailDigest
      )
        return { ok: false, index, reason: "detailDigest mismatch" };
    }
    const expected = await eventHash(workflowId, prevHash, event, detailDigest);
    if (event.eventHash !== expected)
      return { ok: false, index, reason: "eventHash mismatch" };
    prevHash = expected;
  }
  return { ok: true, count: chainedEvents.length, headHash: prevHash };
}
