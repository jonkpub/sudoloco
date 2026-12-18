// FR-031: resumable artifact transfers that track verified chunks and only
// request missing byte ranges within the original grant.
// FR-034: bounded structured machine event streams with cursor replay,
// field redaction and lease-bounded live delivery.
import { check } from "./graph.mjs";
import { hex } from "./crypto.mjs";

const SHA256 = /^[0-9a-f]{64}$/i;
const encoder = new TextEncoder();
export const MAX_EVENT_BUFFER = 10_000;
export const MAX_TRANSFER_BYTES = 64 * 1024 * 1024;
export const MAX_CHUNK_BYTES = 4 * 1024 * 1024;

// Local constant-time comparison: Node's WebCrypto does not expose
// timingSafeEqual, while workerd does. Avoid importing crypto.mjs's `same`.
function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}
const CONTROL = /[\u0000-\u001f\u007f]/;

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function nonEmptyText(value, max = 256) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !CONTROL.test(value)
  );
}

function clock(value, field = "now") {
  if (value === undefined) return Date.now();
  check(
    typeof value === "number" && Number.isFinite(value) && value >= 0,
    400,
    `Invalid ${field}`,
  );
  return value;
}

// ---------- FR-031: resumable artifact transfers ----------

function validateTransferState(state) {
  check(isPlainObject(state), 400, "Invalid transfer state");
  check(nonEmptyText(state.transferId, 128), 400, "Invalid transfer ID");
  check(
    Number.isSafeInteger(state.totalBytes) &&
      state.totalBytes > 0 &&
      state.totalBytes <= MAX_TRANSFER_BYTES,
    400,
    "Invalid totalBytes",
  );
  check(
    Number.isSafeInteger(state.chunkSize) &&
      state.chunkSize > 0 &&
      state.chunkSize <= MAX_CHUNK_BYTES,
    400,
    "Invalid chunkSize",
  );
  check(
    typeof state.expectedDigest === "string" &&
      SHA256.test(state.expectedDigest),
    400,
    "Invalid expected digest",
  );
  check(
    typeof state.expiresAt === "number" &&
      Number.isFinite(state.expiresAt) &&
      state.expiresAt >= 0,
    400,
    "Invalid expiry",
  );
  check(Array.isArray(state.chunks), 400, "Invalid transfer chunks");
  return state;
}

function toBytes(data) {
  if (typeof data === "string") return encoder.encode(data);
  if (data instanceof Uint8Array) return new Uint8Array(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  if (ArrayBuffer.isView(data))
    return new Uint8Array(
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    );
  check(false, 400, "Expected binary chunk data");
}

function makeRange(start, end) {
  const range = { start, end };
  Object.defineProperties(range, {
    offset: { value: start, enumerable: false },
    length: { value: end - start, enumerable: false },
    from: { value: start, enumerable: false },
    to: { value: end, enumerable: false },
  });
  return range;
}

function missingRanges(state) {
  const chunks = [...state.chunks].sort((a, b) => a.offset - b.offset);
  const ranges = [];
  let cursor = 0;
  for (const chunk of chunks) {
    if (chunk.offset > cursor) ranges.push(makeRange(cursor, chunk.offset));
    cursor = Math.max(cursor, chunk.offset + chunk.length);
  }
  if (cursor < state.totalBytes) ranges.push(makeRange(cursor, state.totalBytes));
  return ranges;
}

function liveTransfer(state, now) {
  validateTransferState(state);
  const at = clock(now);
  check(!state.consumed, 409, "Transfer already consumed");
  check(at < state.expiresAt, 409, "Transfer expired");
  return at;
}

// FR-031: create the resumable transfer grant state.
export function createResumableTransfer(options) {
  check(isPlainObject(options), 400, "Invalid transfer options");
  const { transferId, totalBytes, chunkSize, expectedDigest, expiresAt } =
    options;
  check(nonEmptyText(transferId, 128), 400, "Invalid transfer ID");
  check(
    Number.isSafeInteger(totalBytes) &&
      totalBytes > 0 &&
      totalBytes <= MAX_TRANSFER_BYTES,
    400,
    "Invalid totalBytes",
  );
  check(
    Number.isSafeInteger(chunkSize) &&
      chunkSize > 0 &&
      chunkSize <= MAX_CHUNK_BYTES,
    400,
    "Invalid chunkSize",
  );
  check(
    typeof expectedDigest === "string" && SHA256.test(expectedDigest),
    400,
    "Invalid expected digest",
  );
  check(
    typeof expiresAt === "number" &&
      Number.isFinite(expiresAt) &&
      expiresAt >= 0,
    400,
    "Invalid expiry",
  );
  return {
    transferId,
    totalBytes,
    chunkSize,
    expectedDigest: expectedDigest.toLowerCase(),
    expiresAt,
    status: "open",
    consumed: false,
    chunks: [],
  };
}

// FR-031: verify chunk digest and bounds before retaining the chunk.
export async function recordVerifiedChunk(state, chunk) {
  validateTransferState(state);
  check(isPlainObject(chunk), 400, "Invalid chunk");
  const at = liveTransfer(state, chunk.now);
  const { offset, data, chunkDigest } = chunk;
  check(
    Number.isSafeInteger(offset) && offset >= 0 && offset < state.totalBytes,
    400,
    "Invalid chunk offset",
  );
  const bytes = toBytes(data);
  check(bytes.byteLength > 0, 400, "Empty chunk");
  check(bytes.byteLength <= state.chunkSize, 400, "Chunk exceeds chunkSize");
  const end = offset + bytes.byteLength;
  check(end <= state.totalBytes, 400, "Chunk out of bounds");
  check(
    typeof chunkDigest === "string" && SHA256.test(chunkDigest),
    400,
    "Invalid chunk digest",
  );
  const computed = hex(await crypto.subtle.digest("SHA-256", bytes));
  check(
    sameText(computed, chunkDigest.toLowerCase()),
    422,
    "Chunk digest mismatch",
  );

  const overlaps = state.chunks.filter(
    (existing) =>
      existing.offset < end && existing.offset + existing.length > offset,
  );
  if (overlaps.length) {
    const existing = overlaps[0];
    const identical =
      overlaps.length === 1 &&
      existing.offset === offset &&
      existing.length === bytes.byteLength;
    if (identical && existing.digest === computed) return state;
    check(false, 409, "Chunk overlaps verified bytes");
  }

  state.chunks.push({
    offset,
    length: bytes.byteLength,
    digest: computed,
    data: bytes,
    verifiedAt: at,
  });
  return state;
}

// FR-031: return only the unverified ranges, failing closed if expired.
export function computeMissingRanges(state, now) {
  liveTransfer(state, now);
  return missingRanges(state);
}

function attachResultProps(result, state, digest) {
  Object.defineProperties(result, {
    transferId: { value: state.transferId, enumerable: false },
    digest: { value: digest, enumerable: false },
    sha256: { value: digest, enumerable: false },
    bytes: { value: result.byteLength, enumerable: false },
    consumed: { value: true, enumerable: false },
    status: { value: "consumed", enumerable: false },
    data: { value: result, enumerable: false },
  });
  return result;
}

// FR-031: assemble all verified chunks, verify the full digest and consume
// the grant so a completed transfer cannot be replayed.
export async function assembleTransfer(state, now) {
  const at = liveTransfer(state, now);
  const missing = missingRanges(state);
  check(missing.length === 0, 409, "Transfer incomplete");

  const ordered = [...state.chunks].sort((a, b) => a.offset - b.offset);
  const full = new Uint8Array(state.totalBytes);
  let cursor = 0;
  for (const chunk of ordered) {
    check(
      Number.isSafeInteger(chunk.offset) &&
        Number.isSafeInteger(chunk.length) &&
        chunk.length > 0 &&
        chunk.offset === cursor &&
        chunk.data instanceof Uint8Array &&
        chunk.data.byteLength === chunk.length,
      409,
      "Transfer chunks are malformed",
    );
    const computed = hex(await crypto.subtle.digest("SHA-256", chunk.data));
    check(
      typeof chunk.digest === "string" &&
        sameText(computed, chunk.digest.toLowerCase()),
      422,
      "Chunk digest mismatch",
    );
    full.set(chunk.data, chunk.offset);
    cursor += chunk.length;
  }
  check(cursor === state.totalBytes, 409, "Transfer incomplete");

  const digest = hex(await crypto.subtle.digest("SHA-256", full));
  check(
    sameText(digest, state.expectedDigest.toLowerCase()),
    422,
    "Artifact digest mismatch",
  );

  state.consumed = true;
  state.status = "consumed";
  state.consumedAt = at;
  state.assembledDigest = digest;
  return attachResultProps(full, state, digest);
}

// ---------- FR-034: structured machine event streams ----------

export const EVENT_KINDS = Object.freeze(["process", "log", "fs_change"]);
const kindSet = new Set(EVENT_KINDS);
const SECRET_FIELD =
  /(token|secret|password|passwd|authorization|private[_-]?key|credential|api[_-]?key|access[_-]?key|cookie)/i;

function sensitiveKey(key) {
  return typeof key === "string" && SECRET_FIELD.test(key);
}

function redactAndClone(value, seen, path = "") {
  if (value === null || typeof value === "undefined") return value;
  const type = typeof value;
  if (type === "string" || type === "number" || type === "boolean") return value;
  if (type === "function" || type === "symbol" || type === "bigint")
    check(false, 400, "Unsupported event value");
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (seen.has(value)) check(false, 400, "Cyclic event payload");
  seen.add(value);
  try {
    if (Array.isArray(value))
      return value.map((item, index) =>
        redactAndClone(item, seen, `${path}[${index}]`),
      );
    check(isPlainObject(value), 400, "Unsupported event value");
    const out = {};
    for (const key of Object.keys(value)) {
      check(
        key !== "__proto__" && key !== "constructor" && key !== "prototype",
        400,
        "Invalid event key",
      );
      out[key] = sensitiveKey(key)
        ? "[redacted]"
        : redactAndClone(value[key], seen, path ? `${path}.${key}` : key);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function cloneStored(event) {
  const copy = redactAndClone(event, new WeakSet());
  Object.defineProperty(copy, "machineId", {
    value: event.machineId,
    enumerable: false,
  });
  return copy;
}

function peerHasReadScope(peer) {
  if (!peer || typeof peer !== "object") return false;
  if (peer.read === true || peer.canRead === true) return true;
  const raw = [];
  for (const candidate of [peer.scopes, peer.scope, peer.permissions]) {
    if (typeof candidate === "string") raw.push(candidate);
    else if (Array.isArray(candidate)) raw.push(...candidate);
    else if (candidate instanceof Set) raw.push(...candidate);
  }
  return raw.some((scope) => {
    if (typeof scope !== "string") return false;
    const value = scope.trim().toLowerCase();
    return (
      value === "read" ||
      value.endsWith(".read") ||
      value.endsWith(":read") ||
      value.endsWith("/read")
    );
  });
}

function publishClock(event, explicit) {
  if (typeof explicit === "number") return clock(explicit);
  if (isPlainObject(explicit) && explicit.now !== undefined)
    return clock(explicit.now);
  if (isPlainObject(event) && typeof event.now === "number")
    return clock(event.now);
  return clock(undefined);
}

export function createMachineEventStream(options) {
  check(isPlainObject(options), 400, "Invalid event stream options");
  const { machineId, maxBuffer = 200 } = options;
  check(nonEmptyText(machineId, 128), 400, "Invalid machineId");
  check(
    Number.isSafeInteger(maxBuffer) &&
      maxBuffer >= 1 &&
      maxBuffer <= MAX_EVENT_BUFFER,
    400,
    "Invalid maxBuffer",
  );

  const buffer = [];
  const subscribers = new Set();
  let nextId = 1;

  const stream = {
    machineId,
    maxBuffer,
    get cursor() {
      return nextId - 1;
    },
    get events() {
      return buffer.map(cloneStored);
    },
    subscribe,
  };

  function resolveKinds(kinds) {
    if (kinds === undefined) return null;
    check(
      Array.isArray(kinds) &&
        kinds.length > 0 &&
        kinds.every((kind) => typeof kind === "string" && kindSet.has(kind)),
      400,
      "Invalid event kinds",
    );
    return new Set(kinds);
  }

  function emitToSubscriber(sub, event, now) {
    if (!sub.active) return false;
    if (now >= sub.expiresAt) {
      sub.active = false;
      sub.expired = true;
      subscribers.delete(sub);
      return false;
    }
    if (sub.kindFilter && !sub.kindFilter.has(event.kind)) return false;
    const delivered = cloneStored(event);
    sub.cursor = Math.max(sub.cursor, delivered.id);
    sub.events.push(delivered);
    if (typeof sub.callback === "function") sub.callback(delivered);
    for (const hook of sub.hooks) {
      try {
        hook(delivered);
      } catch {
        // A failing view must not expose secrets or break other subscribers.
      }
    }
    return true;
  }

  function subscribe(peer, subscribeOptions = {}, callback) {
    check(peerHasReadScope(peer), 403, "Peer lacks read scope");
    check(isPlainObject(subscribeOptions), 400, "Invalid subscription options");
    const now = clock(subscribeOptions.now);
    const { expiresAt, cursor = 0 } = subscribeOptions;
    check(
      typeof expiresAt === "number" &&
        Number.isFinite(expiresAt) &&
        expiresAt >= 0,
      400,
      "Invalid lease expiry",
    );
    check(now < expiresAt, 409, "Subscription expired");
    check(
      Number.isSafeInteger(cursor) && cursor >= 0,
      400,
      "Invalid cursor",
    );
    const kinds = resolveKinds(subscribeOptions.kinds);
    const onEvent = subscribeOptions.onEvent ?? callback;
    check(
      onEvent === undefined || typeof onEvent === "function",
      400,
      "Invalid event callback",
    );

    const hooks = [];
    for (const hook of [peer.onEvent, peer.deliver, peer.send]) {
      if (typeof hook === "function" && !hooks.includes(hook)) hooks.push(hook);
    }
    const events = [];
    const sub = {
      peerId: peer.id ?? peer.peerId ?? peer.machineId ?? null,
      kinds: kinds ? [...kinds] : [...EVENT_KINDS],
      kindFilter: kinds,
      cursor,
      expiresAt,
      active: true,
      expired: false,
      unsubscribed: false,
      events,
      callback: onEvent,
      hooks,
      unsubscribe() {
        sub.active = false;
        sub.unsubscribed = true;
        subscribers.delete(sub);
      },
      close() {
        sub.unsubscribe();
      },
      stop() {
        sub.unsubscribe();
      },
      drain() {
        return sub.events.splice(0);
      },
      [Symbol.iterator]() {
        return sub.events[Symbol.iterator]();
      },
    };
    Object.defineProperty(sub, "delivered", {
      enumerable: false,
      get() {
        return sub.events;
      },
    });

    // Deliver missed events strictly after the requested cursor first. Live
    // events are only attached when the lease is still valid at subscribe.
    for (const event of [...buffer]) {
      if (!sub.active) break;
      if (event.id <= cursor) continue;
      if (kinds && !kinds.has(event.kind)) continue;
      emitToSubscriber(sub, event, now);
    }
    if (sub.active) subscribers.add(sub);
    return sub;
  }

  function addEvent(first, second, third) {
    let source;
    let explicitClock;
    if (typeof first === "string") {
      check(isPlainObject(second ?? {}), 400, "Invalid event payload");
      source = { ...(second ?? {}), kind: first };
      explicitClock = third;
    } else {
      source = first;
      explicitClock = second;
    }
    check(isPlainObject(source), 400, "Invalid event");
    check(
      typeof source.kind === "string" && kindSet.has(source.kind),
      400,
      "Unsupported event kind",
    );
    const now = publishClock(source, explicitClock);
    const redacted = redactAndClone(source, new WeakSet());
    const id = nextId++;
    const stored = { id };
    for (const [key, value] of Object.entries(redacted)) {
      if (key === "id") continue;
      stored[key] = value;
    }
    Object.defineProperty(stored, "machineId", {
      value: machineId,
      enumerable: false,
    });
    buffer.push(stored);
    while (buffer.length > maxBuffer) buffer.shift();

    const delivered = cloneStored(stored);
    for (const sub of [...subscribers]) {
      emitToSubscriber(sub, stored, now);
    }
    return delivered;
  }

  for (const name of ["append", "publish", "emit", "record", "push", "add"]) {
    stream[name] = addEvent;
  }
  return stream;
}
