// Hosted iroh-compatible relay admission (FR-025).
//
// Native (iroh QUIC/relay) and browser (WASM/WebSocket) peers present an
// HMAC-SHA256 admission ticket bound to the relay origin, endpoint identity,
// client kind, allowed peer set, expiry and a single-use nonce. Frames are only
// forwarded between admitted peers along an explicit allowed-peer edge, under
// both a maximum frame size and a per-peer sliding rate-limit window.
import { check } from "./graph.mjs";
import { mac, same } from "./crypto.mjs";

const ENDPOINT_ID_RE = /^[0-9a-f]{64}$/;
const NONCE_RE = /^[0-9a-f]{32,64}$/;
const TICKET_DOMAIN = "sudoloco-relay-ticket-v1";
const CLIENT_KINDS = new Set(["native", "browser"]);
const MAX_ALLOWED_PEERS = 256;
const MAX_TICKET_TTL_MS = 24 * 60 * 60_000;

export const validEndpointId = (value) =>
  typeof value === "string" && ENDPOINT_ID_RE.test(value);

function randomHex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function normalizeRelayOrigin(value) {
  check(typeof value === "string" && value.length > 0 && value.length <= 256, 400, "Invalid relay origin");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    check(false, 400, "Invalid relay origin");
  }
  check(
    parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash,
    400,
    "Invalid relay origin",
  );
  check(parsed.pathname === "/" || parsed.pathname === "", 400, "Invalid relay origin");
  return parsed.origin;
}

function normalizeAllowedPeers(value) {
  check(Array.isArray(value) && value.length <= MAX_ALLOWED_PEERS, 400, "Invalid allowedPeers");
  const unique = new Set();
  for (const peer of value) {
    check(validEndpointId(peer), 400, "Invalid allowedPeers");
    unique.add(peer);
  }
  return [...unique].sort();
}

function checkKey(key) {
  check(typeof key === "string" && key.length > 0 && key.length <= 512, 400, "Invalid relay key");
}

function ticketPayload(relayOrigin, endpointId, clientKind, allowedPeers, expiresAt, nonce) {
  return [
    TICKET_DOMAIN,
    relayOrigin,
    endpointId,
    clientKind,
    allowedPeers,
    expiresAt,
    nonce,
  ];
}

function resolveNow(now) {
  const value = now === undefined ? Date.now() : now;
  check(Number.isSafeInteger(value) && value >= 0, 400, "Invalid timestamp");
  return value;
}

export function createRelayAdmission({
  relayOrigin,
  maxPeers = 64,
  maxFrameBytes = 65536,
  maxFramesPerWindow = 120,
  windowMs = 10000,
} = {}) {
  const origin = normalizeRelayOrigin(relayOrigin);
  check(Number.isSafeInteger(maxPeers) && maxPeers >= 1 && maxPeers <= 1024, 400, "Invalid maxPeers");
  check(
    Number.isSafeInteger(maxFrameBytes) && maxFrameBytes >= 1 && maxFrameBytes <= 16 * 1024 * 1024,
    400,
    "Invalid maxFrameBytes",
  );
  check(
    Number.isSafeInteger(maxFramesPerWindow) && maxFramesPerWindow >= 1 && maxFramesPerWindow <= 100_000,
    400,
    "Invalid maxFramesPerWindow",
  );
  check(
    Number.isSafeInteger(windowMs) && windowMs >= 100 && windowMs <= 3_600_000,
    400,
    "Invalid windowMs",
  );
  return {
    relayOrigin: origin,
    maxPeers,
    maxFrameBytes,
    maxFramesPerWindow,
    windowMs,
    sessions: new Map(),
    usedNonces: new Map(),
    revoked: new Set(),
  };
}

export async function issueRelayTicket(
  key,
  { relayOrigin, endpointId, clientKind, allowedPeers, expiresAt, now } = {},
) {
  checkKey(key);
  const current = resolveNow(now);
  const origin = normalizeRelayOrigin(relayOrigin);
  check(validEndpointId(endpointId), 400, "Invalid endpointId");
  check(CLIENT_KINDS.has(clientKind), 400, "Invalid clientKind");
  const peers = normalizeAllowedPeers(allowedPeers);
  check(
    Number.isSafeInteger(expiresAt) && expiresAt > current && expiresAt - current <= MAX_TICKET_TTL_MS,
    400,
    "Invalid expiresAt",
  );
  const nonce = randomHex(32);
  const signature = await mac(
    key,
    ticketPayload(origin, endpointId, clientKind, peers, expiresAt, nonce),
  );
  return {
    relayOrigin: origin,
    endpointId,
    clientKind,
    allowedPeers: peers,
    expiresAt,
    nonce,
    signature,
  };
}

function pruneUsedNonces(relay, now) {
  for (const [nonce, expiresAt] of relay.usedNonces) {
    if (expiresAt <= now) relay.usedNonces.delete(nonce);
  }
}

export async function admitPeer(relay, key, ticket, { now } = {}) {
  check(relay && typeof relay === "object" && relay.relayOrigin, 400, "Invalid relay");
  const current = resolveNow(now);
  checkKey(key);
  check(ticket && typeof ticket === "object" && !Array.isArray(ticket), 401, "Invalid relay ticket");
  const {
    relayOrigin,
    endpointId,
    clientKind,
    allowedPeers,
    expiresAt,
    nonce,
    signature,
  } = ticket;
  check(validEndpointId(endpointId), 401, "Invalid relay ticket");
  check(CLIENT_KINDS.has(clientKind), 401, "Invalid relay ticket");
  check(Array.isArray(allowedPeers), 401, "Invalid relay ticket");
  check(Number.isSafeInteger(expiresAt), 401, "Invalid relay ticket");
  check(typeof nonce === "string" && NONCE_RE.test(nonce), 401, "Invalid relay ticket");
  check(typeof signature === "string" && /^[0-9a-f]{64}$/.test(signature), 401, "Invalid relay ticket");
  let ticketOrigin;
  try {
    ticketOrigin = normalizeRelayOrigin(relayOrigin);
  } catch {
    check(false, 401, "Invalid relay ticket");
  }
  check(ticketOrigin === relay.relayOrigin, 401, "Relay ticket origin mismatch");
  let peers;
  try {
    peers = normalizeAllowedPeers(allowedPeers);
  } catch {
    check(false, 401, "Invalid relay ticket");
  }
  check(
    peers.length === allowedPeers.length &&
      peers.every((peer, index) => peer === allowedPeers[index]),
    401,
    "Invalid relay ticket",
  );

  const expected = await mac(
    key,
    ticketPayload(relay.relayOrigin, endpointId, clientKind, peers, expiresAt, nonce),
  );
  check(same(signature, expected), 401, "Invalid relay ticket signature");

  check(!relay.revoked.has(endpointId), 403, "Endpoint revoked");
  check(expiresAt > current, 401, "Relay ticket expired");
  pruneUsedNonces(relay, current);
  check(!relay.usedNonces.has(nonce), 409, "Relayed ticket replay");

  for (const session of relay.sessions.values()) {
    if (current >= session.expiresAt && session.endpointId !== endpointId) {
      relay.sessions.delete(session.endpointId);
    }
  }
  if (!relay.sessions.has(endpointId)) {
    check(relay.sessions.size < relay.maxPeers, 429, "Relay peer capacity reached");
  }

  const session = {
    endpointId,
    clientKind,
    allowedPeers: new Set(peers),
    expiresAt,
    admittedAt: current,
    nonce,
    frames: [],
  };
  relay.usedNonces.set(nonce, expiresAt);
  relay.sessions.set(endpointId, session);
  return {
    relayOrigin: relay.relayOrigin,
    endpointId,
    clientKind,
    allowedPeers: [...peers],
    expiresAt,
    admittedAt: current,
  };
}

function requireActiveSession(relay, endpointId, now) {
  check(!relay.revoked.has(endpointId), 403, "Endpoint revoked");
  const session = relay.sessions.get(endpointId);
  check(session, 403, "Peer not admitted to relay");
  if (now >= session.expiresAt) {
    relay.sessions.delete(endpointId);
    check(false, 403, "Relay admission expired");
  }
  return session;
}

export function forwardFrame(relay, { fromEndpointId, toEndpointId, payloadBytes, now } = {}) {
  check(relay && typeof relay === "object" && relay.relayOrigin, 400, "Invalid relay");
  const current = resolveNow(now);
  check(validEndpointId(fromEndpointId), 400, "Invalid fromEndpointId");
  check(validEndpointId(toEndpointId), 400, "Invalid toEndpointId");
  check(fromEndpointId !== toEndpointId, 400, "Cannot forward to self");
  check(
    Number.isSafeInteger(payloadBytes) && payloadBytes >= 0,
    400,
    "Invalid payloadBytes",
  );

  const from = requireActiveSession(relay, fromEndpointId, current);
  requireActiveSession(relay, toEndpointId, current);
  check(from.allowedPeers.has(toEndpointId), 403, "Target peer not allowed");
  check(payloadBytes <= relay.maxFrameBytes, 413, "Frame exceeds maximum size");

  const windowStart = current - relay.windowMs;
  while (from.frames.length > 0 && from.frames[0] <= windowStart) {
    from.frames.shift();
  }
  check(from.frames.length < relay.maxFramesPerWindow, 429, "Relay rate limit exceeded");
  from.frames.push(current);

  return {
    relayed: true,
    fromEndpointId,
    toEndpointId,
    fromClientKind: from.clientKind,
    payloadBytes,
    at: current,
  };
}

export function revokeEndpoint(relay, endpointId) {
  check(relay && typeof relay === "object" && relay.relayOrigin, 400, "Invalid relay");
  check(validEndpointId(endpointId), 400, "Invalid endpointId");
  const wasAdmitted = relay.sessions.delete(endpointId);
  relay.revoked.add(endpointId);
  return { endpointId, revoked: true, wasAdmitted };
}
