// Compute mesh topology visualization (FR-032) and hardware executor
// attestation (FR-040).
//
// The topology tracker keeps only caller-supplied link metadata needed to
// inspect and revoke links; raw tokens, keys and other unknowns are dropped on
// registration and never appear in snapshots. Attestation challenges are
// single-use nonces bound to a node and verified against a trusted Ed25519
// hardware key, approved measurements and an explicit expiry.
import { check, validId } from "./graph.mjs";

const encoder = new TextEncoder();
const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/;
const MAX_PURPOSE = 160;
const MAX_MEASUREMENT = 256;
const MAX_HARDWARE_MODEL = 160;
const MAX_CHALLENGE_TTL_MS = 3_600_000;
const UNSAFE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uD800-\uDFFF]/u;

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const clean = (value) => typeof value === "string" && !UNSAFE.test(value);

function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  const length = Math.max(x.length, y.length);
  for (let i = 0; i < length; i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

function text(value, field, max) {
  check(
    clean(value) && value.trim().length > 0 && value.length <= max,
    400,
    `Invalid ${field}`,
  );
  return value;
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

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomHex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function decodeSignature(value) {
  check(
    (typeof value === "string" && value.length > 0 && value.length <= 128) ||
      (value instanceof Uint8Array && value.length === 64),
    401,
    "Invalid hardware attestation signature",
  );
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (/^[0-9a-fA-F]{128}$/.test(value)) return hexToBytes(value);
  let raw;
  try {
    raw = atob(value);
  } catch {
    check(false, 401, "Invalid hardware attestation signature");
  }
  check(
    raw.length === 64 && btoa(raw) === value,
    401,
    "Invalid hardware attestation signature",
  );
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// ---------- FR-032: compute mesh topology ----------

function requireTracker(tracker) {
  check(
    isPlainObject(tracker) && tracker.links instanceof Map,
    400,
    "Invalid topology tracker",
  );
  return tracker;
}

export function createMeshTopologyTracker() {
  return { links: new Map() };
}

export function registerLink(tracker, data) {
  requireTracker(tracker);
  check(isPlainObject(data), 400, "Expected link data");
  const {
    linkId,
    sourceNode,
    targetNode,
    purpose,
    progress = 0,
    expiresAt,
    grantId = null,
  } = data;
  check(validId(linkId), 400, "Invalid linkId");
  check(validId(sourceNode), 400, "Invalid sourceNode");
  check(validId(targetNode), 400, "Invalid targetNode");
  check(sourceNode !== targetNode, 400, "Link endpoints must differ");
  text(purpose, "purpose", MAX_PURPOSE);
  check(
    typeof progress === "number" &&
      Number.isFinite(progress) &&
      progress >= 0 &&
      progress <= 100,
    400,
    "Invalid progress",
  );
  check(
    typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt > 0,
    400,
    "Invalid expiresAt",
  );
  if (grantId !== null && grantId !== undefined) {
    check(
      clean(grantId) && grantId.trim().length > 0 && grantId.length <= 128,
      400,
      "Invalid grantId",
    );
  }
  const existing = tracker.links.get(linkId);
  check(!existing || existing.status !== "revoked", 409, "Link already revoked");
  // Store only the sanitized, whitelisted fields. Unknown properties such as
  // tokens, keys or secrets supplied by callers are intentionally dropped.
  const record = {
    linkId,
    sourceNode,
    targetNode,
    purpose,
    progress,
    expiresAt,
    grantId: grantId ?? null,
    status: "active",
    revokedAt: null,
    revokedBy: null,
  };
  tracker.links.set(linkId, record);
  return formatLink(record);
}

function linkStatus(link, now) {
  if (link.status === "revoked") return "revoked";
  if (now !== undefined && now >= link.expiresAt) return "expired";
  return "active";
}

function formatLink(link, now) {
  const status = linkStatus(link, now);
  const out = {
    linkId: link.linkId,
    sourceNode: link.sourceNode,
    targetNode: link.targetNode,
    purpose: link.purpose,
    progress: link.progress,
    expiresAt: link.expiresAt,
    grantId: link.grantId,
    status,
  };
  if (status === "revoked") {
    out.revokedAt = link.revokedAt;
    out.revokedBy = link.revokedBy;
  }
  return out;
}

export function revokeLink(tracker, linkId, options = {}) {
  requireTracker(tracker);
  check(validId(linkId), 400, "Invalid linkId");
  check(isPlainObject(options), 400, "Expected revocation details");
  const { actor, at } = options;
  text(actor, "actor", 128);
  const when = clock(at, "at");
  const link = tracker.links.get(linkId);
  check(link, 404, "Unknown link");
  if (link.status !== "revoked") {
    link.status = "revoked";
    link.revokedAt = when;
    link.revokedBy = actor;
  }
  return formatLink(link, when);
}

function formatNode(node) {
  if (typeof node === "string") {
    return { id: node, status: "unknown" };
  }
  check(isPlainObject(node), 400, "Invalid node entry");
  check(validId(node.id), 400, "Invalid node ID");
  const status =
    typeof node.status === "string" && clean(node.status) && node.status.length <= 32
      ? node.status
      : "unknown";
  return { id: node.id, status };
}

export function snapshotTopology(tracker, nodes = [], now = Date.now()) {
  requireTracker(tracker);
  check(Array.isArray(nodes), 400, "Invalid nodes");
  const at = clock(now);
  const safeNodes = nodes.map(formatNode).sort((a, b) => a.id.localeCompare(b.id));
  const links = Array.from(tracker.links.values())
    .map((link) => formatLink(link, at))
    .sort((a, b) => a.linkId.localeCompare(b.linkId));
  return {
    nodes: safeNodes,
    links,
    activeLinks: links.filter((link) => link.status === "active"),
    revokedLinks: links.filter((link) => link.status === "revoked"),
  };
}

// ---------- FR-040: hardware executor attestation ----------

const canonicalQuote = (quote) => [
  "sudoloco-attest-v1",
  quote.nodeId,
  quote.challengeNonce,
  quote.measurement,
  quote.hardwareModel,
  quote.issuedAt,
  quote.expiresAt,
];

export const attestationStatement = (quote) =>
  encoder.encode(JSON.stringify(canonicalQuote(quote)));

export function issueAttestationChallenge({ nodeId, ttlMs = 30_000, now } = {}) {
  check(validId(nodeId), 400, "Invalid node ID");
  check(
    Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= MAX_CHALLENGE_TTL_MS,
    400,
    "Invalid attestation ttlMs",
  );
  const at = clock(now, "now");
  const challengeNonce = randomHex(32);
  return {
    nodeId,
    challengeNonce,
    nonce: challengeNonce,
    issuedAt: at,
    expiresAt: at + ttlMs,
  };
}

function parseQuote(quote) {
  let value = quote;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      check(false, 400, "Invalid attestation quote");
    }
  }
  check(isPlainObject(value) || Array.isArray(value), 400, "Invalid attestation quote");
  if (Array.isArray(value)) {
    check(
      value.length === 7 && value[0] === "sudoloco-attest-v1",
      400,
      "Invalid attestation quote",
    );
    value = {
      nodeId: value[1],
      challengeNonce: value[2],
      measurement: value[3],
      hardwareModel: value[4],
      issuedAt: value[5],
      expiresAt: value[6],
    };
  }
  const { nodeId, challengeNonce, measurement, hardwareModel, issuedAt, expiresAt } =
    value;
  check(validId(nodeId), 400, "Invalid attestation nodeId");
  check(
    clean(challengeNonce) &&
      challengeNonce.length >= 1 &&
      challengeNonce.length <= 128,
    400,
    "Invalid attestation challenge",
  );
  text(measurement, "measurement", MAX_MEASUREMENT);
  text(hardwareModel, "hardwareModel", MAX_HARDWARE_MODEL);
  check(
    typeof issuedAt === "number" && Number.isFinite(issuedAt) && issuedAt >= 0,
    400,
    "Invalid attestation issuedAt",
  );
  check(
    typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt > 0,
    400,
    "Invalid attestation expiresAt",
  );
  check(expiresAt > issuedAt, 400, "Invalid attestation validity window");
  return { nodeId, challengeNonce, measurement, hardwareModel, issuedAt, expiresAt };
}

function expectedChallengeParts(expectedChallenge) {
  if (typeof expectedChallenge === "string") {
    return { nonce: expectedChallenge, nodeId: null, expiresAt: null };
  }
  check(isPlainObject(expectedChallenge), 400, "Invalid expected challenge");
  const nonce =
    expectedChallenge.challengeNonce ??
    expectedChallenge.nonce ??
    expectedChallenge.challenge;
  check(
    clean(nonce) && nonce.length >= 1 && nonce.length <= 128,
    400,
    "Invalid expected challenge",
  );
  const nodeId = expectedChallenge.nodeId ?? null;
  if (nodeId !== null) check(validId(nodeId), 400, "Invalid expected challenge nodeId");
  const expiresAt = expectedChallenge.expiresAt ?? null;
  if (expiresAt !== null) {
    check(
      typeof expiresAt === "number" && Number.isFinite(expiresAt),
      400,
      "Invalid expected challenge expiry",
    );
  }
  return { nonce, nodeId, expiresAt };
}

function approvedSet(approvedMeasurements) {
  if (approvedMeasurements instanceof Set) {
    const set = new Set();
    for (const item of approvedMeasurements) {
      if (typeof item === "string") set.add(item);
    }
    return set;
  }
  check(
    Array.isArray(approvedMeasurements),
    400,
    "Invalid approved measurements",
  );
  return new Set(approvedMeasurements.filter((item) => typeof item === "string"));
}

function hasNonce(consumedNonces, nonce) {
  if (consumedNonces instanceof Set) return consumedNonces.has(nonce);
  if (consumedNonces instanceof Map) return consumedNonces.has(nonce);
  return consumedNonces.includes(nonce);
}

function consumeNonce(consumedNonces, nonce) {
  if (consumedNonces instanceof Set || consumedNonces instanceof Map) {
    consumedNonces.add
      ? consumedNonces.add(nonce)
      : consumedNonces.set(nonce, true);
  } else {
    consumedNonces.push(nonce);
  }
}

async function verifyEd25519(publicKeyHex, signature, messageBytes) {
  const sig = decodeSignature(signature);
  let pub;
  try {
    pub = await crypto.subtle.importKey(
      "raw",
      hexToBytes(publicKeyHex),
      "Ed25519",
      false,
      ["verify"],
    );
  } catch {
    check(false, 401, "Invalid trusted hardware key");
  }
  let ok = false;
  try {
    ok = await crypto.subtle.verify("Ed25519", pub, sig, messageBytes);
  } catch {
    ok = false;
  }
  check(ok, 401, "Hardware attestation signature invalid");
}

export async function verifyHardwareAttestation({
  quote,
  signature,
  trustedHardwareKeyHex,
  expectedChallenge,
  approvedMeasurements,
  consumedNonces,
  now,
} = {}) {
  const at = clock(now, "now");
  check(
    typeof trustedHardwareKeyHex === "string" &&
      HEX_KEY_RE.test(trustedHardwareKeyHex),
    400,
    "Invalid trusted hardware key",
  );
  check(
    consumedNonces instanceof Set ||
      consumedNonces instanceof Map ||
      Array.isArray(consumedNonces),
    400,
    "Invalid consumedNonces",
  );
  const approved = approvedSet(approvedMeasurements);
  const expected = expectedChallengeParts(expectedChallenge);
  const parsed = parseQuote(quote);

  await verifyEd25519(
    trustedHardwareKeyHex,
    signature,
    attestationStatement(parsed),
  );

  check(
    sameText(parsed.challengeNonce, expected.nonce),
    401,
    "Attestation challenge mismatch",
  );
  if (expected.nodeId !== null) {
    check(parsed.nodeId === expected.nodeId, 403, "Attestation node mismatch");
  }
  if (expected.expiresAt !== null) {
    check(at < expected.expiresAt, 401, "Attestation challenge expired");
  }
  check(at < parsed.expiresAt, 401, "Attestation quote expired");
  check(
    approved.has(parsed.measurement),
    403,
    "Hardware measurement not approved",
  );
  check(
    !hasNonce(consumedNonces, parsed.challengeNonce),
    409,
    "Replayed hardware attestation",
  );
  consumeNonce(consumedNonces, parsed.challengeNonce);

  return {
    verified: true,
    nodeId: parsed.nodeId,
    measurement: parsed.measurement,
    hardwareModel: parsed.hardwareModel,
    issuedAt: parsed.issuedAt,
    expiresAt: parsed.expiresAt,
    challengeNonce: parsed.challengeNonce,
  };
}
