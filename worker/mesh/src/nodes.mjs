// Authenticated iroh node enrollment (FR-005), resource advertisement (FR-006),
// and eligible execution node selection (FR-007).
//
// An iroh EndpointId is a 32-byte Ed25519 public key encoded as 64 lowercase
// hexadecimal characters. Enrollment requires a single-use owner invitation and
// a fresh Ed25519 proof of key possession. Reconnects and resource updates
// verify the enrolled key and reject replays, unregistered peers and revoked
// identities. Stale advertisements are marked ineligible before scheduling.
import { check, validId } from "./graph.mjs";
import { digest } from "./crypto.mjs";

const encoder = new TextEncoder();
const ENDPOINT_ID_RE = /^[0-9a-f]{64}$/;
const NONCE_RE = /^[0-9a-f]{32,64}$/;
const TAG_RE = /^[a-z0-9][a-z0-9._:-]{0,47}$/;
const LOCALITY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_ACTIVE_INVITES = 32;
const MAX_ENROLLED_NODES = 128;
const DEFAULT_INVITE_TTL_MS = 5 * 60_000;
const MAX_INVITE_TTL_MS = 15 * 60_000;
const MIN_INVITE_TTL_MS = 10_000;
const DEFAULT_RESOURCE_TTL_MS = 60_000;
const MIN_RESOURCE_TTL_MS = 5_000;
const MAX_RESOURCE_TTL_MS = 300_000;
const CLOCK_SKEW_MS = 60_000;
const NONCE_TTL_MS = 2 * CLOCK_SKEW_MS;

export const validEndpointId = (value) =>
  typeof value === "string" && ENDPOINT_ID_RE.test(value);

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodeSignature(value) {
  check(typeof value === "string" && value.length > 0 && value.length <= 128, 401, "Invalid node signature");
  if (/^[0-9a-f]{128}$/.test(value)) return hexToBytes(value);
  let raw;
  try {
    raw = atob(value);
  } catch {
    check(false, 401, "Invalid node signature");
  }
  check(raw.length === 64 && btoa(raw) === value, 401, "Invalid node signature");
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function randomHex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function normalizeTags(tags, field = "policyTags") {
  if (tags === undefined) return [];
  check(Array.isArray(tags) && tags.length <= 16, 400, `Invalid ${field}`);
  const unique = [];
  const seen = new Set();
  for (const tag of tags) {
    check(typeof tag === "string" && TAG_RE.test(tag), 400, `Invalid ${field}`);
    if (!seen.has(tag)) {
      seen.add(tag);
      unique.push(tag);
    }
  }
  return unique.sort();
}

function normalizeRelayUrl(url) {
  if (url === undefined || url === null) return null;
  check(typeof url === "string" && url.length <= 256, 400, "Invalid relay URL");
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    check(false, 400, "Invalid relay URL");
  }
  check(
    parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash,
    400,
    "Invalid relay URL",
  );
  return parsed.toString();
}

function normalizeLocality(value) {
  if (value === undefined || value === null) return null;
  check(typeof value === "string" && LOCALITY_RE.test(value), 400, "Invalid locality");
  return value;
}

function normalizeCostTier(value, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  check(
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1000,
    400,
    "Invalid costTier",
  );
  return value;
}

export function normalizeResources(raw) {
  check(raw && typeof raw === "object" && !Array.isArray(raw), 400, "Invalid resources");
  const {
    cpuCores,
    memoryMb,
    availableMemoryMb,
    gpus = [],
    operations = ["sha256"],
    ttlMs = DEFAULT_RESOURCE_TTL_MS,
  } = raw;
  check(
    typeof cpuCores === "number" && Number.isFinite(cpuCores) && cpuCores > 0 && cpuCores <= 1024,
    400,
    "Invalid cpuCores",
  );
  check(
    Number.isSafeInteger(memoryMb) && memoryMb >= 64 && memoryMb <= 16_777_216,
    400,
    "Invalid memoryMb",
  );
  const availMem = availableMemoryMb ?? memoryMb;
  check(
    Number.isSafeInteger(availMem) && availMem >= 0 && availMem <= memoryMb,
    400,
    "Invalid availableMemoryMb",
  );
  check(Array.isArray(gpus) && gpus.length <= 16, 400, "Invalid gpus");
  const cleanGpus = gpus.map((g) => {
    check(g && typeof g === "object" && !Array.isArray(g), 400, "Invalid GPU entry");
    check(
      typeof g.name === "string" && g.name.trim().length > 0 && g.name.length <= 80,
      400,
      "Invalid GPU name",
    );
    check(
      Number.isSafeInteger(g.memoryMb) && g.memoryMb >= 256 && g.memoryMb <= 4_194_304,
      400,
      "Invalid GPU memoryMb",
    );
    return { name: g.name.trim(), memoryMb: g.memoryMb };
  });
  check(
    Array.isArray(operations) && operations.length >= 1 && operations.length <= 32,
    400,
    "Invalid operations",
  );
  const cleanOps = [];
  const seenOps = new Set();
  for (const op of operations) {
    check(typeof op === "string" && /^[a-z0-9._-]{1,48}$/.test(op), 400, "Invalid operation");
    if (!seenOps.has(op)) {
      seenOps.add(op);
      cleanOps.push(op);
    }
  }
  check(
    Number.isSafeInteger(ttlMs) && ttlMs >= MIN_RESOURCE_TTL_MS && ttlMs <= MAX_RESOURCE_TTL_MS,
    400,
    "Invalid resource ttlMs",
  );
  return {
    cpuCores,
    memoryMb,
    availableMemoryMb: availMem,
    gpus: cleanGpus,
    operations: cleanOps.sort(),
    ttlMs,
  };
}

export const enrollStatement = (origin, nodeId, endpointId, inviteHash, timestamp, nonce) =>
  encoder.encode(
    JSON.stringify([
      "sudoloco-node-enroll-v1",
      origin,
      nodeId,
      endpointId,
      inviteHash,
      timestamp,
      nonce,
    ]),
  );

export const checkinStatement = (origin, nodeId, endpointId, timestamp, nonce, payloadDigest) =>
  encoder.encode(
    JSON.stringify([
      "sudoloco-node-checkin-v1",
      origin,
      nodeId,
      endpointId,
      timestamp,
      nonce,
      payloadDigest,
    ]),
  );

export async function verifyEd25519(endpointId, signature, messageBytes) {
  check(validEndpointId(endpointId), 401, "Invalid node identity");
  const sig = decodeSignature(signature);
  let pub;
  try {
    pub = await crypto.subtle.importKey(
      "raw",
      hexToBytes(endpointId),
      "Ed25519",
      false,
      ["verify"],
    );
  } catch {
    check(false, 401, "Invalid node identity");
  }
  const ok = await crypto.subtle.verify("Ed25519", pub, sig, messageBytes);
  check(ok, 401, "Node authentication required");
}

export function installNodes(sql) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS node_invite (hash TEXT PRIMARY KEY, node_id TEXT, expires INTEGER NOT NULL, policy_tags TEXT NOT NULL, max_cost_tier REAL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS enrolled_node (id TEXT PRIMARY KEY, endpoint_id TEXT UNIQUE NOT NULL, enrolled_at INTEGER NOT NULL, last_seen INTEGER, status TEXT NOT NULL, relay_url TEXT, locality TEXT, cost_tier REAL NOT NULL DEFAULT 0, policy_tags TEXT NOT NULL DEFAULT '[]', resources TEXT, resources_updated_at INTEGER, resources_ttl_ms INTEGER)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS node_nonce (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
  );
}

function pruneExpired(sql, now) {
  sql.exec("DELETE FROM node_invite WHERE expires <= ?", now);
  sql.exec("DELETE FROM node_nonce WHERE expires <= ?", now);
}

export async function createNodeInvite(ctx, data = {}, staticNodeIds = [], now = Date.now()) {
  const sql = ctx.storage.sql;
  installNodes(sql);
  const { nodeId = null, ttlMs = DEFAULT_INVITE_TTL_MS, policyTags = [], maxCostTier = null } = data ?? {};
  if (nodeId !== null) {
    check(validId(nodeId) && nodeId !== "edge" && nodeId !== "auto", 400, "Invalid node ID");
    check(!staticNodeIds.includes(nodeId), 409, "Node ID reserved by static configuration");
  }
  check(
    Number.isSafeInteger(ttlMs) && ttlMs >= MIN_INVITE_TTL_MS && ttlMs <= MAX_INVITE_TTL_MS,
    400,
    "Invalid invite ttlMs",
  );
  const tags = normalizeTags(policyTags);
  const costCap = maxCostTier === null ? null : normalizeCostTier(maxCostTier);
  const invite = randomHex(32);
  const hash = await digest(invite);
  const expiresAt = now + ttlMs;
  ctx.storage.transactionSync(() => {
    pruneExpired(sql, now);
    const active = sql.exec("SELECT count(*) AS n FROM node_invite").toArray()[0].n;
    check(active < MAX_ACTIVE_INVITES, 429, "Too many active node invitations");
    if (nodeId !== null) {
      const existing = sql
        .exec("SELECT status FROM enrolled_node WHERE id = ?", nodeId)
        .toArray()[0];
      check(!existing, 409, "Node ID already enrolled");
    }
    sql.exec(
      "INSERT INTO node_invite (hash, node_id, expires, policy_tags, max_cost_tier) VALUES (?, ?, ?, ?, ?)",
      hash,
      nodeId,
      expiresAt,
      JSON.stringify(tags),
      costCap,
    );
  });
  return {
    invite,
    nodeId,
    policyTags: tags,
    maxCostTier: costCap,
    expiresAt,
  };
}

export async function enrollNode(ctx, origin, data, staticNodeIds = [], now = Date.now()) {
  const sql = ctx.storage.sql;
  installNodes(sql);
  check(data && typeof data === "object" && !Array.isArray(data), 400, "Expected object");
  const {
    invite,
    nodeId,
    endpointId,
    timestamp,
    nonce,
    signature,
    relayUrl = null,
    locality = null,
    costTier = 0,
    resources = null,
  } = data;
  check(typeof invite === "string" && /^[0-9a-f]{64}$/.test(invite), 401, "Invalid invitation");
  check(validId(nodeId) && nodeId !== "edge" && nodeId !== "auto", 400, "Invalid node ID");
  check(!staticNodeIds.includes(nodeId), 409, "Node ID reserved by static configuration");
  check(validEndpointId(endpointId), 400, "Invalid endpointId");
  check(
    Number.isSafeInteger(timestamp) && Math.abs(timestamp - now) <= CLOCK_SKEW_MS,
    401,
    "Stale enrollment timestamp",
  );
  check(typeof nonce === "string" && NONCE_RE.test(nonce), 400, "Invalid nonce");

  const cleanRelay = normalizeRelayUrl(relayUrl);
  const cleanLocality = normalizeLocality(locality);
  const cleanCost = normalizeCostTier(costTier, 0);
  const cleanResources = resources === null ? null : normalizeResources(resources);

  const inviteHash = await digest(invite);
  await verifyEd25519(
    endpointId,
    signature,
    enrollStatement(origin, nodeId, endpointId, inviteHash, timestamp, nonce),
  );

  return ctx.storage.transactionSync(() => {
    pruneExpired(sql, now);
    const seenNonce = sql.exec("SELECT 1 FROM node_nonce WHERE nonce = ?", nonce).toArray()[0];
    check(!seenNonce, 409, "Replayed enrollment nonce");
    const row = sql
      .exec(
        "SELECT hash, node_id, expires, policy_tags, max_cost_tier FROM node_invite WHERE hash = ? AND expires > ?",
        inviteHash,
        now,
      )
      .toArray()[0];
    check(row, 401, "Invalid or expired invitation");
    if (row.node_id !== null) {
      check(row.node_id === nodeId, 403, "Invitation bound to a different node ID");
    }
    if (row.max_cost_tier !== null) {
      check(cleanCost <= row.max_cost_tier, 403, "Node cost exceeds invitation ceiling");
    }
    const count = sql.exec("SELECT count(*) AS n FROM enrolled_node").toArray()[0].n;
    check(count < MAX_ENROLLED_NODES, 409, "Enrolled node limit reached");
    const byId = sql.exec("SELECT 1 FROM enrolled_node WHERE id = ?", nodeId).toArray()[0];
    check(!byId, 409, "Node ID already enrolled");
    const byKey = sql
      .exec("SELECT 1 FROM enrolled_node WHERE endpoint_id = ?", endpointId)
      .toArray()[0];
    check(!byKey, 409, "Endpoint ID already enrolled");

    sql.exec("DELETE FROM node_invite WHERE hash = ?", inviteHash);
    sql.exec("INSERT INTO node_nonce (nonce, expires) VALUES (?, ?)", nonce, now + NONCE_TTL_MS);
    sql.exec(
      "INSERT INTO enrolled_node (id, endpoint_id, enrolled_at, last_seen, status, relay_url, locality, cost_tier, policy_tags, resources, resources_updated_at, resources_ttl_ms) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)",
      nodeId,
      endpointId,
      now,
      now,
      cleanRelay,
      cleanLocality,
      cleanCost,
      row.policy_tags,
      cleanResources ? JSON.stringify(cleanResources) : null,
      cleanResources ? now : null,
      cleanResources ? cleanResources.ttlMs : null,
    );
    const enrolled = sql.exec("SELECT * FROM enrolled_node WHERE id = ?", nodeId).toArray()[0];
    return formatEnrolledNode(enrolled, now);
  });
}

export async function checkinNode(ctx, origin, nodeId, data, now = Date.now()) {
  const sql = ctx.storage.sql;
  installNodes(sql);
  check(validId(nodeId), 400, "Invalid node ID");
  check(data && typeof data === "object" && !Array.isArray(data), 400, "Expected object");
  const {
    endpointId,
    timestamp,
    nonce,
    signature,
    relayUrl,
    locality,
    costTier,
    resources,
  } = data;
  check(validEndpointId(endpointId), 401, "Invalid endpointId");
  check(
    Number.isSafeInteger(timestamp) && Math.abs(timestamp - now) <= CLOCK_SKEW_MS,
    401,
    "Stale checkin timestamp",
  );
  check(typeof nonce === "string" && NONCE_RE.test(nonce), 400, "Invalid nonce");

  const existing = sql
    .exec("SELECT * FROM enrolled_node WHERE id = ?", nodeId)
    .toArray()[0];
  check(existing, 401, "Unregistered node");
  check(existing.status === "active", 403, "Node revoked");
  check(existing.endpoint_id === endpointId, 403, "Endpoint ID mismatch");

  const cleanRelay = relayUrl === undefined ? existing.relay_url : normalizeRelayUrl(relayUrl);
  const cleanLocality = locality === undefined ? existing.locality : normalizeLocality(locality);
  const cleanCost = costTier === undefined ? existing.cost_tier : normalizeCostTier(costTier);
  const cleanResources = resources === undefined ? undefined : normalizeResources(resources);

  const payloadDigest = await digest(
    JSON.stringify({
      relayUrl: relayUrl === undefined ? null : cleanRelay,
      locality: locality === undefined ? null : cleanLocality,
      costTier: costTier === undefined ? null : cleanCost,
      resources: cleanResources ?? null,
    }),
  );

  await verifyEd25519(
    endpointId,
    signature,
    checkinStatement(origin, nodeId, endpointId, timestamp, nonce, payloadDigest),
  );

  return ctx.storage.transactionSync(() => {
    pruneExpired(sql, now);
    const seenNonce = sql.exec("SELECT 1 FROM node_nonce WHERE nonce = ?", nonce).toArray()[0];
    check(!seenNonce, 409, "Replayed checkin nonce");
    const row = sql
      .exec("SELECT * FROM enrolled_node WHERE id = ?", nodeId)
      .toArray()[0];
    check(row && row.status === "active" && row.endpoint_id === endpointId, 403, "Node unavailable");

    sql.exec("INSERT INTO node_nonce (nonce, expires) VALUES (?, ?)", nonce, now + NONCE_TTL_MS);
    if (cleanResources !== undefined) {
      sql.exec(
        "UPDATE enrolled_node SET last_seen = ?, relay_url = ?, locality = ?, cost_tier = ?, resources = ?, resources_updated_at = ?, resources_ttl_ms = ? WHERE id = ?",
        now,
        cleanRelay,
        cleanLocality,
        cleanCost,
        JSON.stringify(cleanResources),
        now,
        cleanResources.ttlMs,
        nodeId,
      );
    } else {
      sql.exec(
        "UPDATE enrolled_node SET last_seen = ?, relay_url = ?, locality = ?, cost_tier = ? WHERE id = ?",
        now,
        cleanRelay,
        cleanLocality,
        cleanCost,
        nodeId,
      );
    }
    const updated = sql.exec("SELECT * FROM enrolled_node WHERE id = ?", nodeId).toArray()[0];
    return formatEnrolledNode(updated, now);
  });
}

export const requestStatement = (
  origin,
  nodeId,
  endpointId,
  method,
  path,
  timestamp,
  nonce,
  bodyDigest,
) =>
  encoder.encode(
    JSON.stringify([
      "sudoloco-node-request-v1",
      origin,
      nodeId,
      endpointId,
      method,
      path,
      timestamp,
      nonce,
      bodyDigest,
    ]),
  );

/**
 * Authenticate a node request (`/claim`, `/complete`, `/cancel-ack`, relay) with the
 * Ed25519 identity pinned at enrollment. `header` is `<timestamp>.<nonce>.<signature>`.
 * The signature binds origin, node, endpoint, method, path, timestamp, a single-use
 * nonce (consumed transactionally), and a SHA-256 digest of the raw request body.
 * Returns true or throws a Problem.
 */
export async function authenticateNodeRequest(
  ctx,
  origin,
  nodeId,
  method,
  path,
  header,
  bodyDigest,
  now = Date.now(),
) {
  const sql = ctx.storage.sql;
  installNodes(sql);
  check(validId(nodeId), 400, "Invalid node ID");
  check(typeof header === "string" && header.length <= 256, 401, "Node authentication required");
  const parts = header.split(".");
  check(parts.length === 3, 401, "Node authentication required");
  const [tsRaw, nonce, signature] = parts;
  const timestamp = /^\d{1,16}$/.test(tsRaw) ? Number(tsRaw) : NaN;
  check(
    Number.isSafeInteger(timestamp) && Math.abs(timestamp - now) <= CLOCK_SKEW_MS,
    401,
    "Stale node request timestamp",
  );
  check(NONCE_RE.test(nonce), 401, "Invalid nonce");
  check(
    typeof bodyDigest === "string" && /^[0-9a-f]{64}$/.test(bodyDigest),
    401,
    "Node authentication required",
  );
  const existing = sql.exec("SELECT * FROM enrolled_node WHERE id = ?", nodeId).toArray()[0];
  check(existing, 401, "Unregistered node");
  check(existing.status === "active", 403, "Node revoked");
  await verifyEd25519(
    existing.endpoint_id,
    signature,
    requestStatement(
      origin,
      nodeId,
      existing.endpoint_id,
      method,
      path,
      timestamp,
      nonce,
      bodyDigest,
    ),
  );
  return ctx.storage.transactionSync(() => {
    pruneExpired(sql, now);
    check(
      !sql.exec("SELECT 1 FROM node_nonce WHERE nonce = ?", nonce).toArray()[0],
      409,
      "Replayed node request nonce",
    );
    const row = sql.exec("SELECT status, endpoint_id FROM enrolled_node WHERE id = ?", nodeId).toArray()[0];
    check(row && row.status === "active" && row.endpoint_id === existing.endpoint_id, 403, "Node unavailable");
    sql.exec("INSERT INTO node_nonce (nonce, expires) VALUES (?, ?)", nonce, now + NONCE_TTL_MS);
    return true;
  });
}

export function revokeNode(ctx, nodeId, now = Date.now()) {
  const sql = ctx.storage.sql;
  installNodes(sql);
  check(validId(nodeId), 400, "Invalid node ID");
  return ctx.storage.transactionSync(() => {
    const row = sql.exec("SELECT * FROM enrolled_node WHERE id = ?", nodeId).toArray()[0];
    check(row, 404, "Unknown enrolled node");
    sql.exec("UPDATE enrolled_node SET status = 'revoked' WHERE id = ?", nodeId);
    const updated = sql.exec("SELECT * FROM enrolled_node WHERE id = ?", nodeId).toArray()[0];
    return formatEnrolledNode(updated, now);
  });
}

export function formatEnrolledNode(row, now = Date.now()) {
  const resources = row.resources ? JSON.parse(row.resources) : null;
  const policyTags = row.policy_tags ? JSON.parse(row.policy_tags) : [];
  const resourcesExpiresAt =
    row.resources_updated_at != null && row.resources_ttl_ms != null
      ? row.resources_updated_at + row.resources_ttl_ms
      : null;
  const freshResources = resourcesExpiresAt !== null && now < resourcesExpiresAt;
  const freshSeen = row.last_seen !== null && now - row.last_seen <= DEFAULT_RESOURCE_TTL_MS;
  let status;
  if (row.status === "revoked") {
    status = "revoked";
  } else if (resources !== null) {
    status = freshResources ? "available" : "stale";
  } else {
    status = freshSeen ? "available" : "offline";
  }
  const eligible = row.status === "active" && resources !== null && freshResources;
  return {
    id: row.id,
    enrolled: true,
    endpointId: row.endpoint_id,
    enrolledAt: row.enrolled_at,
    lastSeen: row.last_seen,
    status,
    eligible,
    stale: row.status === "active" && resources !== null && !freshResources,
    relayUrl: row.relay_url,
    locality: row.locality,
    costTier: row.cost_tier,
    policyTags,
    resources,
    resourcesUpdatedAt: row.resources_updated_at,
    resourcesExpiresAt,
  };
}

export function listEnrolledNodes(sql, now = Date.now()) {
  installNodes(sql);
  return sql
    .exec("SELECT * FROM enrolled_node ORDER BY id ASC")
    .toArray()
    .map((row) => formatEnrolledNode(row, now));
}

export function activeEnrolledNodeIds(sql) {
  installNodes(sql);
  return sql
    .exec("SELECT id FROM enrolled_node WHERE status = 'active' ORDER BY id ASC")
    .toArray()
    .map((row) => row.id);
}

export function enrolledNodeRecord(sql, nodeId) {
  installNodes(sql);
  if (!validId(nodeId)) return null;
  const row = sql
    .exec(
      "SELECT id, endpoint_id, status FROM enrolled_node WHERE id = ?",
      nodeId,
    )
    .toArray()[0];
  return row ?? null;
}

export function eligibleEnrolledNodeIds(sql, now = Date.now()) {
  return listEnrolledNodes(sql, now)
    .filter((node) => node.status === "available")
    .map((node) => node.id);
}

export function selectEligibleNode(candidates, criteria = {}, now = Date.now()) {
  check(criteria && typeof criteria === "object" && !Array.isArray(criteria), 400, "Invalid selection criteria");
  const {
    operation = "sha256",
    minCpuCores = 0,
    minMemoryMb = 0,
    minGpuCount = 0,
    minGpuMemoryMb = 0,
    requiredPolicyTags = [],
    deniedPolicyTags = [],
    requiredLocality = null,
    preferredLocality = null,
    maxCostTier = null,
    allowStaticFallback = false,
  } = criteria;
  check(typeof operation === "string" && /^[a-z0-9._-]{1,48}$/.test(operation), 400, "Invalid operation");
  check(typeof minCpuCores === "number" && Number.isFinite(minCpuCores) && minCpuCores >= 0, 400, "Invalid minCpuCores");
  check(Number.isSafeInteger(minMemoryMb) && minMemoryMb >= 0, 400, "Invalid minMemoryMb");
  check(Number.isSafeInteger(minGpuCount) && minGpuCount >= 0, 400, "Invalid minGpuCount");
  check(Number.isSafeInteger(minGpuMemoryMb) && minGpuMemoryMb >= 0, 400, "Invalid minGpuMemoryMb");
  const reqTags = normalizeTags(requiredPolicyTags, "requiredPolicyTags");
  const denyTags = normalizeTags(deniedPolicyTags, "deniedPolicyTags");
  const reqLoc = normalizeLocality(requiredLocality);
  const prefLoc = normalizeLocality(preferredLocality);
  const maxCost = maxCostTier === null ? null : normalizeCostTier(maxCostTier);

  const eligible = [];
  const rejected = [];

  for (const node of candidates) {
    if (!node.enrolled) {
      if (!allowStaticFallback) {
        rejected.push({ id: node.id, reason: "not_enrolled" });
        continue;
      }
      if (node.status !== "available") {
        rejected.push({ id: node.id, reason: node.status || "offline" });
        continue;
      }
      if (minCpuCores > 0 || minMemoryMb > 0 || minGpuCount > 0 || minGpuMemoryMb > 0) {
        rejected.push({ id: node.id, reason: "missing_resources" });
        continue;
      }
      if (reqTags.length || reqLoc !== null) {
        rejected.push({ id: node.id, reason: "missing_metadata" });
        continue;
      }
      if (operation !== "sha256") {
        rejected.push({ id: node.id, reason: "unsupported_operation" });
        continue;
      }
      eligible.push({ node, headroom: 0, localityMatch: 0 });
      continue;
    }

    if (node.status === "revoked") {
      rejected.push({ id: node.id, reason: "revoked" });
      continue;
    }
    if (node.status && node.status !== "available") {
      rejected.push({ id: node.id, reason: node.status });
      continue;
    }
    if (node.eligible === false) {
      rejected.push({ id: node.id, reason: "ineligible" });
      continue;
    }
    if (!node.resources) {
      rejected.push({ id: node.id, reason: "missing_resources" });
      continue;
    }
    if (node.resourcesExpiresAt === null || now >= node.resourcesExpiresAt) {
      rejected.push({ id: node.id, reason: "stale" });
      continue;
    }
    if (!node.resources.operations.includes(operation)) {
      rejected.push({ id: node.id, reason: "unsupported_operation" });
      continue;
    }
    if (node.resources.cpuCores < minCpuCores) {
      rejected.push({ id: node.id, reason: "insufficient_cpu" });
      continue;
    }
    const availMem = node.resources.availableMemoryMb ?? node.resources.memoryMb;
    if (availMem < minMemoryMb) {
      rejected.push({ id: node.id, reason: "insufficient_memory" });
      continue;
    }
    if (minGpuCount > 0 || minGpuMemoryMb > 0) {
      const matchingGpus = (node.resources.gpus ?? []).filter(
        (g) => g.memoryMb >= minGpuMemoryMb,
      );
      if (matchingGpus.length < Math.max(1, minGpuCount)) {
        rejected.push({ id: node.id, reason: "insufficient_gpu" });
        continue;
      }
    }
    const nodeTags = new Set(node.policyTags ?? []);
    if (reqTags.some((t) => !nodeTags.has(t)) || denyTags.some((t) => nodeTags.has(t))) {
      rejected.push({ id: node.id, reason: "policy_mismatch" });
      continue;
    }
    if (reqLoc !== null && node.locality !== reqLoc) {
      rejected.push({ id: node.id, reason: "locality_mismatch" });
      continue;
    }
    if (maxCost !== null && node.costTier > maxCost) {
      rejected.push({ id: node.id, reason: "cost_exceeded" });
      continue;
    }

    const localityMatch = prefLoc !== null && node.locality === prefLoc ? 1 : 0;
    const headroom = availMem + node.resources.cpuCores * 1024;
    eligible.push({ node, headroom, localityMatch });
  }

  eligible.sort((a, b) => {
    if (b.localityMatch !== a.localityMatch) return b.localityMatch - a.localityMatch;
    if ((a.node.costTier ?? 0) !== (b.node.costTier ?? 0))
      return (a.node.costTier ?? 0) - (b.node.costTier ?? 0);
    if (b.headroom !== a.headroom) return b.headroom - a.headroom;
    if ((b.node.lastSeen ?? 0) !== (a.node.lastSeen ?? 0))
      return (b.node.lastSeen ?? 0) - (a.node.lastSeen ?? 0);
    return a.node.id.localeCompare(b.node.id);
  });

  return {
    selected: eligible[0]?.node ?? null,
    eligible: eligible.map((e) => e.node),
    rejected,
  };
}
