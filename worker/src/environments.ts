import { json, jsonError, isOpaqueId } from "./http.ts";

// This is an owner-scoped metadata ledger. It never receives file bytes,
// environment values, credentials, terminal commands, or terminal output.
const capacity = 32;
const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
const node = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
type Box = {
  box_id: string;
  request_id: string;
  host_id: string;
  source: string;
  recipient: string | null;
  status: string;
  expires: number;
};
type Grant = {
  box_id: string;
  grant_id: string;
  operation: string;
  resource_id: string;
  expires: number;
  revoked: number;
  received: number;
};

export function initEnvironments(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS environments (
    box_id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL,
    host_id TEXT NOT NULL, source TEXT NOT NULL, recipient TEXT,
    status TEXT NOT NULL, expires INTEGER NOT NULL
  )`);
  sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS environment_recipient ON environments(recipient)");
  sql.exec(`CREATE TABLE IF NOT EXISTS environment_grants (
    grant_id TEXT PRIMARY KEY, box_id TEXT NOT NULL, operation TEXT NOT NULL,
    resource_id TEXT NOT NULL, expires INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0, received INTEGER NOT NULL DEFAULT 0
  )`);
}

export async function environments(
  sql: SqlStorage,
  service: Fetcher | undefined,
  body: Record<string, unknown>,
): Promise<Response> {
  const {
    action,
    box_id,
    request_id,
    host_id,
    grant_id,
    operation,
    resource_id,
    source,
    recipient,
    expires,
  } = body;
  const valid = (...keys: string[]) => Object.keys(body).every((k) => k === "action" || keys.includes(k));
  const invalid = () => jsonError(400, "invalid_environment_request");
  const denied = () => jsonError(403, "grant_unavailable");
  const now = Date.now();
  // Provider owns hard expiry. Keep tombstones for a day beyond the original
  // lease to prevent retries from resurrecting revoked references.
  sql.exec(
    "DELETE FROM environment_grants WHERE box_id IN (SELECT box_id FROM environments WHERE expires < ?)",
    now - 86400000,
  );
  sql.exec("DELETE FROM environments WHERE expires < ?", now - 86400000);
  const boxes = () =>
    sql
      .exec<Box>(
        "SELECT * FROM environments WHERE expires > ? AND status <> 'destroyed' ORDER BY expires",
        now,
      )
      .toArray();
  if (action === "list" && valid()) return json({ boxes: boxes(), capacity, configured: !!service });
  const find = (id: string) => sql.exec<Box>("SELECT * FROM environments WHERE box_id=?", id).toArray()[0];
  let box;
  if (action === "create") {
    if (
      !valid("host_id", "request_id") ||
      typeof host_id !== "string" ||
      !isOpaqueId(host_id, 128) ||
      !uuid(request_id)
    )
      return invalid();
    if (!service) return jsonError(503, "runtime_unconfigured");
    const owner = sql
      .exec<{ iroh_node_id: string }>("SELECT iroh_node_id FROM hosts WHERE host_id=?", host_id)
      .toArray()[0];
    if (!owner || !node(owner.iroh_node_id)) return jsonError(404, "host_unavailable");
    box = sql.exec<Box>("SELECT * FROM environments WHERE request_id=?", request_id).toArray()[0];
    if (box && (box.host_id !== host_id || box.source !== owner.iroh_node_id))
      return jsonError(409, "request_conflict");
    if (!box) {
      if (boxes().length >= capacity) return jsonError(429, "environment_limit", { capacity });
      const id = crypto.randomUUID();
      sql.exec(
        "INSERT INTO environments VALUES (?,?,?,?,NULL,'creating',?)",
        id,
        request_id,
        host_id,
        owner.iroh_node_id,
        now + 3600000,
      );
      box = find(id);
    }
  } else {
    if (!uuid(box_id)) return invalid();
    box = find(box_id);
  }
  if (!box) return jsonError(404, "environment_unknown");
  if (action === "destroy" && valid("box_id") && box.status === "destroyed") return json({ box });
  if (box.expires <= now || box.status === "destroyed") return jsonError(410, "environment_expired");
  if (action === "create" && box.status === "ready") return json({ box });
  if (action === "destroy" || action === "resume" || action === "attach" || action === "create") {
    if (action !== "create" && !valid("box_id")) return invalid();
    if (action === "destroy") {
      // Invalidate before awaiting any network call. Failure leaves a retryable
      // tombstone and cannot restore access, even if creation is still in flight.
      sql.exec("UPDATE environments SET status='destroying' WHERE box_id=?", box.box_id);
    } else if (box.status !== (action === "create" ? "creating" : "ready")) {
      return jsonError(409, "environment_busy");
    }
    if (!service) return jsonError(503, "runtime_unconfigured");
    try {
      const res = await service.fetch("https://runtime.internal/environments", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, box_id: box.box_id, source: box.source, expires: box.expires }),
      });
      if (res.status === 429) return jsonError(429, "provider_quota");
      if (!res.ok) return jsonError(502, "runtime_unavailable");
      const result = await res.json<{ box_id: string; status: string; recipient?: string }>();
      const expected = action === "destroy" ? "destroyed" : "ready";
      if (result.box_id !== box.box_id || result.status !== expected)
        return jsonError(502, "runtime_mismatch");
      if (action === "destroy") {
        sql.exec("UPDATE environments SET status='destroyed' WHERE box_id=?", box.box_id);
      } else {
        if (!node(result.recipient) || result.recipient === box.source)
          return jsonError(502, "missing_runtime_identity");
        sql.exec(
          "UPDATE environments SET status='ready',recipient=? WHERE box_id=? AND status='creating'",
          result.recipient,
          box.box_id,
        );
      }
      const current = find(box.box_id);
      if (
        !current ||
        current.status !== expected ||
        current.expires <= Date.now() ||
        (action !== "destroy" && current.recipient !== result.recipient)
      )
        return jsonError(409, "environment_changed");
      return json({ box: current });
    } catch {
      return jsonError(502, "runtime_unavailable");
    }
  }
  if (action === "revoke" && valid("box_id", "grant_id") && uuid(grant_id)) {
    if (
      !sql
        .exec("SELECT 1 FROM environment_grants WHERE box_id=? AND grant_id=?", box.box_id, grant_id)
        .toArray().length
    )
      return denied();
    sql.exec("UPDATE environment_grants SET revoked=1 WHERE box_id=? AND grant_id=?", box.box_id, grant_id);
    return json({ revoked: true });
  }
  if (!service || box.status !== "ready" || !box.recipient) return denied();
  if (action === "grants" && valid("box_id")) {
    const grants = sql
      .exec<Grant>("SELECT * FROM environment_grants WHERE box_id=? ORDER BY expires", box.box_id)
      .toArray();
    return json({ grants });
  }
  const issue = action === "grant";
  if (!issue && action !== "check" && action !== "receipt") return invalid();
  if (
    !valid(
      "box_id",
      "operation",
      "source",
      "recipient",
      "grant_id",
      "resource_id",
      ...(issue ? ["expires"] : []),
    ) ||
    !uuid(resource_id) ||
    !uuid(grant_id) ||
    (operation !== "file-read" && operation !== "secret-use")
  )
    return invalid();
  if (box.source !== source || box.recipient !== recipient) return denied();
  if (
    !sql.exec("SELECT 1 FROM hosts WHERE host_id=? AND iroh_node_id=?", box.host_id, box.source).toArray()
      .length
  )
    return denied();
  if (issue) {
    if (
      typeof expires !== "number" ||
      !Number.isSafeInteger(expires) ||
      expires <= now ||
      expires > Math.min(now + 900000, box.expires)
    )
      return invalid();
    sql.exec(
      `INSERT OR IGNORE INTO environment_grants(grant_id,box_id,operation,resource_id,expires)
      SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM environment_grants WHERE box_id=?) < 128`,
      grant_id,
      box.box_id,
      operation,
      resource_id,
      expires,
      box.box_id,
    );
  }
  const grant = sql.exec<Grant>("SELECT * FROM environment_grants WHERE grant_id=?", grant_id).toArray()[0];
  if (
    !grant ||
    grant.box_id !== box.box_id ||
    grant.operation !== operation ||
    grant.resource_id !== resource_id ||
    grant.revoked ||
    grant.expires <= now ||
    (issue && expires !== grant.expires)
  )
    return denied();
  if (action === "receipt") {
    if (operation !== "file-read") return invalid();
    sql.exec("UPDATE environment_grants SET received=1 WHERE grant_id=?", grant_id);
    grant.received = 1;
  }
  return json({ grant });
}
