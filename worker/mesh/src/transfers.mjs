// Public fixture transfer, relayed through one CoordinatorDO. The bytes are
// stored separately from workflow snapshots and erased on the first claim.
import { check, event } from "./graph.mjs";
import { mac, same, hex } from "./crypto.mjs";
import { verifyEd25519 } from "./nodes.mjs";

export const TRANSFER_TTL = 300_000;
const MAX_BYTES = 32768;
const live = new Set(["approval", "approved", "offered", "ready", "claimed"]);
export const activeTransfers = (w) =>
  (w.transfers ?? []).filter((t) => live.has(t.status));

export function setupTransfers(sql) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS relay (id TEXT PRIMARY KEY, nonce TEXT NOT NULL, payload TEXT)",
  );
}
function fields(value, names) {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === names.length &&
      names.every((k) => Object.hasOwn(value, k)),
    400,
    "Unexpected transfer parameters",
  );
}
function lookup(w, id, at) {
  const t = w.transfers?.find((t) => t.id === id);
  check(t, 404, "Unknown transfer");
  check(live.has(t.status) && t.expiresAt > at, 409, "Transfer closed");
  return t;
}
function update(w, sql, t, status, actor, at) {
  if (!live.has(status)) sql.exec("DELETE FROM relay WHERE id=?", t.id);
  t.status = status;
  const task = w.tasks.find((task) => task.id === t.taskId);
  event(w, task, at, actor, "transfer_" + status, { transferId: t.id });
}
export function expireTransfers(w, sql, at) {
  for (const t of activeTransfers(w)) {
    if (t.expiresAt <= at) update(w, sql, t, "expired", "coordinator", at);
  }
}
export function cancelTransfers(w, sql, actor, at) {
  for (const t of activeTransfers(w)) update(w, sql, t, "revoked", actor, at);
}

export function reviewTransfer(
  w,
  sql,
  nodes,
  { actor, action, transferId, body },
  at,
) {
  check(
    body.revision === w.revision,
    409,
    "Review the latest workflow revision",
  );
  if (action === "request") {
    check(actor === "owner", 403, "Owner required");
    fields(body, [
      "revision",
      "taskId",
      "source",
      "destination",
      "sha256",
      "bytes",
    ]);
    const { source, destination, taskId, sha256, bytes } = body;
    check(!w.cancelledAt, 409, "Workflow cancelled");
    check(
      typeof source === "string" &&
        typeof destination === "string" &&
        source !== destination &&
        Object.hasOwn(nodes, source) &&
        Object.hasOwn(nodes, destination),
      400,
      "Two distinct pull endpoints required",
    );
    const task = w.tasks.find((t) => t.id === taskId);
    check(
      task &&
        task.node === source &&
        (task.executor ?? "pull") === "pull" &&
        task.operation === "sha256" &&
        task.status === "completed",
      409,
      "Complete the source hash task first",
    );
    check(
      Number.isInteger(bytes) &&
        bytes > 0 &&
        bytes <= MAX_BYTES &&
        new TextEncoder().encode(task.input).length === bytes &&
        task.output === sha256,
      422,
      "Artifact must match the source task digest and length",
    );
    w.transfers ??= [];
    check(w.transfers.length < 32, 409, "Transfer history full");
    // Replacing the destination invalidates all older authority for this
    // source task before the new transfer can be approved.
    for (const old of activeTransfers(w).filter((t) => t.taskId === taskId)) {
      update(w, sql, old, "revoked", "owner", at);
    }
    const t = {
      id: crypto.randomUUID(),
      taskId,
      source,
      destination,
      sha256,
      bytes,
      createdAt: at,
      expiresAt: at + TRANSFER_TTL,
    };
    w.transfers.push(t);
    update(w, sql, t, "approval", actor, at);
    return t.id;
  }
  fields(body, ["revision"]);
  const t = lookup(w, transferId, at);
  check(
    action === "revoke" ||
      (t.status === "approval" && ["approve", "deny"].includes(action)),
    409,
    "No pending transfer decision",
  );
  update(
    w,
    sql,
    t,
    action === "approve"
      ? "approved"
      : action === "deny"
        ? "denied"
        : "revoked",
    actor,
    at,
  );
  return t.id;
}

function grantFor(t, operation, nonce) {
  const { id, taskId, source, destination, sha256, bytes, expiresAt } = t;
  return {
    id,
    taskId,
    source,
    destination,
    sha256,
    bytes,
    nonce,
    expiresAt,
    operation,
  };
}
function sign(domain, key, workflowId, g) {
  return mac(key, [
    domain,
    workflowId,
    g.id,
    g.taskId,
    g.source,
    g.destination,
    g.sha256,
    g.bytes,
    g.nonce,
    g.expiresAt,
    g.operation,
  ]);
}
function transferFor(w, { node, action, body }, at) {
  const t = lookup(w, body.transferId, at);
  const role = ["offer", "upload"].includes(action) ? "source" : "destination";
  check(node === t[role], 403, "Wrong endpoint");
  const required = {
    offer: "approved",
    upload: "offered",
    claim: "ready",
    receipt: "claimed",
  };
  check(
    t.status === required[action],
    409,
    "Transfer phase already closed or unavailable",
  );
  return t;
}
function verifyScope(t, sql, g, action) {
  const record = sql
    .exec("SELECT nonce FROM relay WHERE id=?", t.id)
    .toArray()[0];
  check(record, 409, "Transfer token missing");
  const expected = grantFor(
    t,
    action === "upload" ? "blob.put" : "blob.get",
    record.nonce,
  );
  fields(g, [...Object.keys(expected), "signature"]);
  check(
    Object.keys(expected).every((k) => g[k] === expected[k]),
    403,
    "Wrong transfer scope",
  );
}

// Verify asynchronously, then check reservation, role and deadline again
// inside transactionSync. A concurrent revoke or receipt always wins.
export async function verifyTransfer(w, sql, command, keys) {
  const grantKey = typeof keys === "string" ? keys : keys?.grantKey;
  const endpointKey = typeof keys === "string" ? keys : keys?.endpointKey;
  const endpointId = typeof keys === "string" ? null : keys?.endpointId;
  const { action, body } = command;
  const t = transferFor(w, command, Date.now());
  const basic = ["workflowId", "transferId"];
  if (action === "offer" || action === "claim") return fields(body, basic);
  const upload = action === "upload";
  fields(body, [...basic, "grant", "signature", upload ? "data" : "sha256"]);
  const { grant, signature, data } = body;
  verifyScope(t, sql, grant, action);
  check(
    same(grant.signature, await sign("mesh-blob-v1", grantKey, w.id, grant)),
    403,
    "Invalid grant MAC",
  );
  const domain = upload ? "mesh-upload-v1" : "mesh-receipt-v1";
  if (endpointId) {
    const payload = new TextEncoder().encode(
      JSON.stringify([
        domain,
        w.id,
        grant.id,
        grant.taskId,
        grant.source,
        grant.destination,
        grant.sha256,
        grant.bytes,
        grant.nonce,
        grant.expiresAt,
        grant.operation,
      ]),
    );
    await verifyEd25519(endpointId, signature, payload);
  } else {
    check(
      same(signature, await sign(domain, endpointKey, w.id, grant)),
      403,
      "Invalid endpoint MAC",
    );
  }
  if (!upload) return check(t.sha256 === body.sha256, 422, "Receipt mismatch");
  check(
    typeof data === "string" && data.length === 4 * Math.ceil(t.bytes / 3),
    422,
    "Invalid payload length",
  );
  let raw;
  try {
    raw = atob(data);
  } catch {
    check(false, 422, "Invalid base64");
  }
  check(
    raw.length === t.bytes && btoa(raw) === data,
    422,
    "Expected canonical base64",
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    Uint8Array.from(raw, (c) => c.charCodeAt(0)),
  );
  check(hex(digest) === t.sha256, 422, "Artifact hash mismatch");
}

export function relay(w, sql, command, at) {
  const { action, body, node } = command;
  const t = transferFor(w, command, at);
  const actor = "node/" + node;
  if (action === "offer") {
    const nonce = crypto.randomUUID();
    sql.exec("INSERT INTO relay(id,nonce) VALUES(?,?)", t.id, nonce);
    update(w, sql, t, "offered", actor, at);
    return { grant: grantFor(t, "blob.put", nonce) };
  }
  if (action === "claim") {
    const record = sql
      .exec("SELECT payload FROM relay WHERE id=?", t.id)
      .toArray()[0];
    check(record?.payload, 409, "No unclaimed bytes");
    const nonce = crypto.randomUUID();
    sql.exec("UPDATE relay SET nonce=?,payload=NULL WHERE id=?", nonce, t.id);
    update(w, sql, t, "claimed", actor, at);
    return { grant: grantFor(t, "blob.get", nonce), data: record.payload };
  }
  verifyScope(t, sql, body.grant, action);
  const proof = { nonce: body.grant.nonce, signature: body.signature, at };
  if (action === "upload") {
    sql.exec("UPDATE relay SET payload=? WHERE id=?", body.data, t.id);
    t.upload = proof;
    update(w, sql, t, "ready", actor, at);
  } else {
    t.receipt = { ...proof, sha256: t.sha256 };
    update(w, sql, t, "consumed", actor, at);
  }
  return { accepted: true, status: t.status };
}

export async function authorizeResponse(current, workflowId, result, key) {
  if (!result.grant) return result;
  const { grant } = result;
  const grantKey = typeof key === "string" ? key : key?.grantKey;
  grant.signature = await sign("mesh-blob-v1", grantKey, workflowId, grant);
  const t = lookup(current(), grant.id, Date.now());
  check(
    t.status === (grant.operation === "blob.put" ? "offered" : "claimed"),
    409,
    "Transfer authority changed",
  );
  return result;
}
