import { environments, initEnvironments } from "./environments.ts";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import type {
  AuditAppendResult,
  AuditRow,
  HostInfo,
  HostRegistration,
  NotificationRow,
  PushSubscriptionInput,
  PushWakeStats,
  TransferOffer,
} from "./wire.ts";
import { jsonError } from "./http.ts";
import {
  buildWakePayload,
  isValidSubscriptionKeys,
  parseWebPushEndpoint,
  sendWebPush,
  type VapidKeys,
} from "./webpush.ts";

export const MAX_PUSH_SUBSCRIPTIONS = 8;
export const MAX_PUSH_WAKES_PER_WINDOW = 12;
export const PUSH_WAKE_WINDOW_MS = 60_000;
const PUSH_FANOUT_CONCURRENCY = 4;
const GLOBAL_PUSH_RATE_LIMITER = "global";

/** SQLite row shapes (values storable via the SQL API: string | number | ArrayBuffer | null). */
type AuditDbRow = {
  gid: number;
  seq: number;
  host_id: string;
  prev_hash: string;
  hash: string;
  decision: string;
  encrypted_blob: string;
  screenshot_key: string | null;
  created_at: number;
};

type NotifDbRow = {
  id: number;
  host_id: string;
  encrypted_blob: string;
  read: number;
  created_at: number;
};

/**
 * `UserHubDO` — the per-user control & history hub.
 *
 * SECURITY INVARIANT (ARCHITECTURE.md): this object stores and relays only
 * opaque E2EE `EncryptedEnvelope`s. It has no concept of sudo approval,
 * authentication, WebAuthn, or vault access, and structurally cannot gain
 * one: no such RPC method or route exists, and client-originated WebSocket
 * frames are never relayed to the host. All live approvals travel the iroh
 * P2P plane; this plane only keeps paired devices' history, notifications,
 * rules, and screenshots in sync.
 */
export class UserHubDO extends DurableObject<Env> {
  async environmentRequest(body: Record<string, unknown>): Promise<Response> {
    return environments(this.ctx.storage.sql, this.env.UNKERNEL_ENVIRONMENTS, body);
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      initEnvironments(sql);
      sql.exec(`
        CREATE TABLE IF NOT EXISTS hosts (
          host_id       TEXT PRIMARY KEY,
          hostname      TEXT NOT NULL,
          iroh_node_id  TEXT NOT NULL,
          pubkey        TEXT NOT NULL,
          last_seen_at  INTEGER NOT NULL,
          created_at    INTEGER NOT NULL
        )
      `);
      sql.exec("CREATE TABLE IF NOT EXISTS audit_start (host_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, hash TEXT NOT NULL)");
      sql.exec(`
        CREATE TABLE IF NOT EXISTS audit_log (
          gid            INTEGER PRIMARY KEY AUTOINCREMENT,
          seq            INTEGER NOT NULL,
          host_id        TEXT NOT NULL,
          prev_hash      TEXT NOT NULL,
          hash           TEXT NOT NULL,
          decision       TEXT NOT NULL,
          encrypted_blob TEXT NOT NULL,
          screenshot_key TEXT,
          created_at     INTEGER NOT NULL,
          UNIQUE (host_id, seq)
        )
      `);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_audit_host_seq ON audit_log (host_id, seq DESC)`);
      sql.exec(`
        CREATE TABLE IF NOT EXISTS notifications (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          host_id        TEXT NOT NULL,
          encrypted_blob TEXT NOT NULL,
          read           INTEGER NOT NULL DEFAULT 0,
          created_at     INTEGER NOT NULL
        )
      `);
      // Singleton row (id = 1) holding the E2EE NotificationRules blob.
      sql.exec(`
        CREATE TABLE IF NOT EXISTS rules (
          id             INTEGER PRIMARY KEY CHECK (id = 1),
          encrypted_blob TEXT NOT NULL,
          updated_at     INTEGER NOT NULL
        )
      `);
      sql.exec(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          endpoint   TEXT PRIMARY KEY,
          p256dh     TEXT NOT NULL,
          auth       TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);
      sql.exec(`
        CREATE TABLE IF NOT EXISTS push_wake_budget (
          id                INTEGER PRIMARY KEY CHECK (id = 1),
          window_started_at INTEGER NOT NULL,
          wake_count        INTEGER NOT NULL
        )
      `);
      sql.exec(`
        CREATE TABLE IF NOT EXISTS screenshots_meta (
          object_key TEXT PRIMARY KEY,
          host_id    TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_screenshots_expiry ON screenshots_meta (expires_at)`);
    });
  }

  // -----------------------------------------------------------------------
  // WebSocket fanout (Hibernation API)
  // -----------------------------------------------------------------------

  /**
   * Handles /api/ws upgrades forwarded by the Worker. Sockets are not
   * RPC-serializable, so the upgrade completes here and the 101 response
   * (carrying the client half of the WebSocketPair) travels back.
   * Tags survive hibernation, so roles are reconstructible without
   * in-memory state:
   *   host   → ["role:host", "host:<hostId>"]
   *   client → ["role:client", "watch:<hostId>" | "watch:all"]
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    const hostId = url.searchParams.get("hostId");
    const upgrade = request.headers.get("Upgrade");
    if (!upgrade || upgrade.toLowerCase() !== "websocket") {
      return jsonError(426, "websocket upgrade required");
    }
    if (role !== "host" && role !== "client") {
      return jsonError(400, "role must be 'host' or 'client'");
    }
    const tags =
      role === "host"
        ? ["role:host", `host:${hostId ?? ""}`]
        : ["role:client", hostId ? `watch:${hostId}` : "watch:all"];
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, tags);
    server.send(JSON.stringify({ type: "connected", role }));
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Host-originated frames are opaque E2EE envelopes relayed to clients
   * watching that host. Client-originated frames are deliberately NOT
   * relayed anywhere: commands must never transit this plane.
   */
  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    const tags = this.ctx.getTags(ws);
    if (!tags.includes("role:host")) return;
    const hostTag = tags.find((t) => t.startsWith("host:"));
    const hostId = hostTag ? hostTag.slice("host:".length) : null;
    const targets = new Set<WebSocket>([
      ...this.ctx.getWebSockets("watch:all"),
      ...(hostId ? this.ctx.getWebSockets(`watch:${hostId}`) : []),
    ]);
    for (const client of targets) {
      if (client === ws) continue;
      this.trySend(client, message);
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    // Hibernation tags are dropped with the socket; nothing else to clean.
    ws.close(code, reason);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    ws.close(1011, "unhandled error");
  }

  private trySend(ws: WebSocket, message: ArrayBuffer | string): void {
    try {
      ws.send(message);
    } catch {
      try {
        ws.close(1011, "send failed");
      } catch {
        // already closed
      }
    }
  }

  private broadcast(tag: string, frame: Record<string, unknown>): void {
    const payload = JSON.stringify(frame);
    for (const socket of this.ctx.getWebSockets(tag)) {
      this.trySend(socket, payload);
    }
  }

  // -----------------------------------------------------------------------
  // Host registration & heartbeat
  // -----------------------------------------------------------------------

  async registerHost(input: HostRegistration & {audit_seq?: number; audit_hash?: string}): Promise<{ last_seen_at: number; created_at: number }> {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO hosts (host_id, hostname, iroh_node_id, pubkey, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (host_id) DO UPDATE SET
           hostname = excluded.hostname,
           iroh_node_id = excluded.iroh_node_id,
           pubkey = excluded.pubkey,
           last_seen_at = excluded.last_seen_at`,
      input.host_id,
      input.hostname,
      input.iroh_node_id,
      input.pubkey,
      now,
      now,
    );
    // A pre-existing local chain may start syncing mid-stream. Pin the
    // predecessor once, never advance it on reconnect or reset stored history.
    if (input.audit_seq && input.audit_hash) {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO audit_start SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE host_id = ?)",
        input.host_id, input.audit_seq, input.audit_hash, input.host_id);
    }
    const row = this.ctx.storage.sql
      .exec<{ created_at: number }>("SELECT created_at FROM hosts WHERE host_id = ?", input.host_id)
      .one();
    return { last_seen_at: now, created_at: row.created_at };
  }

  async heartbeat(hostId: string): Promise<{ last_seen_at: number } | null> {
    const now = Date.now();
    const result = this.ctx.storage.sql
      .exec<{ last_seen_at: number }>(
        "UPDATE hosts SET last_seen_at = ? WHERE host_id = ? RETURNING last_seen_at",
        now,
        hostId,
      )
      .toArray();
    return result.length > 0 ? { last_seen_at: result[0]!.last_seen_at } : null;
  }

  /**
   * Registered host metadata for `GET /api/hosts`, freshest first. The
   * PWA/Brain uses this to pick a transfer target and to judge liveness
   * from `last_seen_at`.
   */
  async listHosts(query: { limit: number }): Promise<{ rows: HostInfo[]; has_more: boolean }> {
    const limit = Math.max(1, Math.min(query.limit, 200));
    const rows = this.ctx.storage.sql
      .exec<HostInfo>(
        "SELECT host_id, hostname, iroh_node_id, pubkey, last_seen_at FROM hosts ORDER BY last_seen_at DESC, host_id ASC LIMIT ?",
        limit + 1,
      )
      .toArray();
    return { rows: rows.slice(0, limit), has_more: rows.length > limit };
  }

  // -----------------------------------------------------------------------
  // P2P transfer signaling (iroh plane — file bytes never transit this DO)
  // -----------------------------------------------------------------------

  /**
   * Broadcast a `transfer_offer` frame to everything associated with the
   * target host: the receiving `role:host` daemon (tag `host:<to_host_id>`),
   * clients watching that host, and `watch:all` observers. Pure signaling —
   * the frame carries only the metadata the two iroh endpoints need to dial
   * each other and verify the file over their own QUIC stream, so no file
   * bytes ever touch this object, its SQLite, or R2. Delivery is
   * best-effort: an offline target simply has no sockets to receive.
   */
  async offerTransfer(offer: TransferOffer): Promise<{ offered_at: number }> {
    const offered_at = Date.now();
    const frame: Record<string, unknown> = { type: "transfer_offer", ...offer, offered_at };
    this.broadcast(`host:${offer.to_host_id}`, frame);
    this.broadcast(`watch:${offer.to_host_id}`, frame);
    this.broadcast("watch:all", frame);
    return { offered_at };
  }

  // -----------------------------------------------------------------------
  // Audit log (append-only, per-host hash chain)
  // -----------------------------------------------------------------------

  async appendAudit(input: {
    host_id: string;
    seq: number;
    prev_hash: string;
    hash: string;
    decision: string;
    encrypted_blob: string;
    screenshot_key?: string | null;
    push?: boolean;
  }): Promise<AuditAppendResult> {
    const sql = this.ctx.storage.sql;
    const last = sql
      .exec<{ seq: number; hash: string }>(
        "SELECT seq, hash FROM audit_log WHERE host_id = ? ORDER BY seq DESC LIMIT 1",
        input.host_id,
      )
      .toArray()[0] ?? sql.exec<{seq:number; hash:string}>(
        "SELECT seq, hash FROM audit_start WHERE host_id = ?", input.host_id).toArray()[0];

    // Enforce contiguous seq and prev_hash linkage at rest. The DO cannot
    // recompute the chain (content is E2EE), but it refuses gaps and forks.
    if (last) {
      if (input.seq !== last.seq + 1 || input.prev_hash !== last.hash) {
        return { ok: false, error: "chain_conflict", expected_seq: last.seq + 1, expected_prev_hash: last.hash };
      }
    } else if (input.seq !== 1) {
      return { ok: false, error: "chain_conflict", expected_seq: 1, expected_prev_hash: null };
    }

    const now = Date.now();
    const inserted = sql
      .exec<AuditDbRow>(
        `INSERT INTO audit_log (seq, host_id, prev_hash, hash, decision, encrypted_blob, screenshot_key, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          RETURNING gid, seq, host_id, prev_hash, hash, decision, encrypted_blob, screenshot_key, created_at`,
        input.seq,
        input.host_id,
        input.prev_hash,
        input.hash,
        input.decision,
        input.encrypted_blob,
        input.screenshot_key ?? null,
        now,
      )
      .one();
    const row = this.toAuditRow(inserted);

    this.broadcast(`watch:${input.host_id}`, { type: "audit", row });
    this.broadcast("watch:all", { type: "audit", row });

    if (input.push !== false) {
      await this.pushWake("sudo", String(row.seq));
    }
    return { ok: true, row };
  }

  private toAuditRow(row: AuditDbRow): AuditRow {
    return {
      seq: row.seq,
      host_id: row.host_id,
      prev_hash: row.prev_hash,
      hash: row.hash,
      decision: row.decision,
      encrypted_blob: row.encrypted_blob,
      screenshot_key: row.screenshot_key ?? null,
      created_at: row.created_at,
    };
  }

  async getAudit(query: {
    hostId?: string | null;
    beforeSeq?: number | null;
    before?: number | null;
    limit: number;
  }): Promise<{ rows: AuditRow[]; has_more: boolean }> {
    const limit = Math.max(1, Math.min(query.limit, 200));
    const sql = this.ctx.storage.sql;
    let rows: AuditDbRow[];
    if (query.hostId) {
      rows =
        query.beforeSeq != null
          ? sql
              .exec<AuditDbRow>(
                "SELECT gid, seq, host_id, prev_hash, hash, decision, encrypted_blob, screenshot_key, created_at FROM audit_log WHERE host_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
                query.hostId,
                query.beforeSeq,
                limit + 1,
              )
              .toArray()
          : sql
              .exec<AuditDbRow>(
                "SELECT gid, seq, host_id, prev_hash, hash, decision, encrypted_blob, screenshot_key, created_at FROM audit_log WHERE host_id = ? ORDER BY seq DESC LIMIT ?",
                query.hostId,
                limit + 1,
              )
              .toArray();
    } else {
      rows =
        query.before != null
          ? sql
              .exec<AuditDbRow>(
                "SELECT gid, seq, host_id, prev_hash, hash, decision, encrypted_blob, screenshot_key, created_at FROM audit_log WHERE gid < ? ORDER BY gid DESC LIMIT ?",
                query.before,
                limit + 1,
              )
              .toArray()
          : sql
              .exec<AuditDbRow>(
                "SELECT gid, seq, host_id, prev_hash, hash, decision, encrypted_blob, screenshot_key, created_at FROM audit_log ORDER BY gid DESC LIMIT ?",
                limit + 1,
              )
              .toArray();
    }
    const has_more = rows.length > limit;
    return { rows: rows.slice(0, limit).map((r) => this.toAuditRow(r)), has_more };
  }

  // -----------------------------------------------------------------------
  // Notifications
  // -----------------------------------------------------------------------

  async appendNotification(input: {
    host_id: string;
    encrypted_blob: string;
    push?: boolean;
  }): Promise<{ row: NotificationRow; push: PushWakeStats }> {
    const now = Date.now();
    const inserted = this.ctx.storage.sql
      .exec<NotifDbRow>(
        `INSERT INTO notifications (host_id, encrypted_blob, read, created_at)
          VALUES (?, ?, 0, ?)
          RETURNING id, host_id, encrypted_blob, read, created_at`,
        input.host_id,
        input.encrypted_blob,
        now,
      )
      .one();
    const row: NotificationRow = {
      id: inserted.id,
      host_id: inserted.host_id,
      encrypted_blob: inserted.encrypted_blob,
      read: inserted.read === 1,
      created_at: inserted.created_at,
    };

    this.broadcast(`watch:${input.host_id}`, { type: "notification", row });
    this.broadcast("watch:all", { type: "notification", row });

    const push =
      input.push !== false
        ? await this.pushWake("notification", String(row.id))
        : { sent: 0, removed: 0, failed: 0 };
    return { row, push };
  }

  async getNotifications(query: {
    hostId?: string | null;
    beforeId?: number | null;
    limit: number;
  }): Promise<{ rows: NotificationRow[]; has_more: boolean }> {
    const limit = Math.max(1, Math.min(query.limit, 200));
    const rows = this.ctx.storage.sql.exec<NotifDbRow>(
      `SELECT id, host_id, encrypted_blob, read, created_at FROM notifications
       WHERE (?1 IS NULL OR host_id = ?1) AND (?2 IS NULL OR id < ?2)
       ORDER BY id DESC LIMIT ?3`,
      query.hostId ?? null, query.beforeId ?? null, limit + 1,
    ).toArray();
    const has_more = rows.length > limit;
    return {
      rows: rows.slice(0, limit).map((r) => ({ ...r, read: r.read === 1 })),
      has_more,
    };
  }

  async markNotificationRead(id: number): Promise<boolean> {
    const result = this.ctx.storage.sql
      .exec("UPDATE notifications SET read = 1 WHERE id = ? RETURNING id", id)
      .toArray();
    return result.length > 0;
  }

  // -----------------------------------------------------------------------
  // Rules (opaque E2EE NotificationRules blob)
  // -----------------------------------------------------------------------

  async putRules(encryptedBlob: string): Promise<{ updated_at: number }> {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO rules (id, encrypted_blob, updated_at) VALUES (1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET encrypted_blob = excluded.encrypted_blob, updated_at = excluded.updated_at`,
      encryptedBlob,
      now,
    );
    // Nudge connected hosts to re-pull the blob; no rules content is sent.
    this.broadcast("role:host", { type: "rules_updated", updated_at: now });
    return { updated_at: now };
  }

  async getRules(): Promise<{ encrypted_blob: string; updated_at: number } | null> {
    const rows = this.ctx.storage.sql
      .exec<{ encrypted_blob: string; updated_at: number }>(
        "SELECT encrypted_blob, updated_at FROM rules WHERE id = 1",
      )
      .toArray();
    return rows[0] ?? null;
  }

  // -----------------------------------------------------------------------
  // Screenshots (opaque encrypted bytes in R2, TTL-tracked in SQLite)
  // -----------------------------------------------------------------------

  // Keep wire references stable but isolate the bucket paths of different users.
  private bucketKey(key: string): string {
    return this.ctx.id.name === "primary" ? key : this.ctx.id.toString() + "/" + key;
  }

  async putScreenshot(input: {
    host_id: string;
    id: string;
    data: ArrayBuffer;
    ttl_seconds: number;
  }): Promise<{ object_key: string; expires_at: number }> {
    const objectKey = `screenshots/${input.host_id}/${input.id}.enc`;
    const now = Date.now();
    const expiresAt = now + input.ttl_seconds * 1000;

    await this.env.SCREENSHOTS_R2.put(this.bucketKey(objectKey), input.data, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    try {
      this.ctx.storage.sql.exec(
        `INSERT INTO screenshots_meta (object_key, host_id, expires_at, created_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT (object_key) DO UPDATE SET expires_at = excluded.expires_at`,
        objectKey,
        input.host_id,
        expiresAt,
        now,
      );
    } catch (error) {
      // Compensating delete so a failed bookkeeping write cannot orphan the blob.
      await this.env.SCREENSHOTS_R2.delete(this.bucketKey(objectKey)).catch(() => undefined);
      throw error;
    }

    const current = await this.ctx.storage.getAlarm();
    if (current == null || current > expiresAt) {
      await this.ctx.storage.setAlarm(expiresAt);
    }
    return { object_key: objectKey, expires_at: expiresAt };
  }

  async getScreenshot(hostId: string, id: string): Promise<{ data: ArrayBuffer } | null> {
    const objectKey = `screenshots/${hostId}/${id}.enc`;
    const meta = this.ctx.storage.sql
      .exec<{ object_key: string; expires_at: number }>(
        "SELECT object_key, expires_at FROM screenshots_meta WHERE object_key = ?",
        objectKey,
      )
      .toArray()[0];
    if (!meta) return null;

    // Expired but not yet swept: fail the read and purge eagerly.
    if (meta.expires_at <= Date.now()) {
      await this.purgeScreenshot(objectKey);
      return null;
    }

    const object = await this.env.SCREENSHOTS_R2.get(this.bucketKey(objectKey));
    if (!object) {
      this.ctx.storage.sql.exec("DELETE FROM screenshots_meta WHERE object_key = ?", objectKey);
      return null;
    }
    return { data: await object.arrayBuffer() };
  }

  private async purgeScreenshot(objectKey: string): Promise<void> {
    await this.env.SCREENSHOTS_R2.delete(this.bucketKey(objectKey)).catch(() => undefined);
    this.ctx.storage.sql.exec("DELETE FROM screenshots_meta WHERE object_key = ?", objectKey);
  }

  /**
   * TTL sweeper: purges expired R2 objects, then reschedules to the
   * earliest remaining expiry (or clears the alarm when nothing is left).
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    const expired = this.ctx.storage.sql
      .exec<{ object_key: string }>(
        "SELECT object_key FROM screenshots_meta WHERE expires_at <= ? ORDER BY expires_at ASC",
        now,
      )
      .toArray();
    if (expired.length > 0) {
      await this.env.SCREENSHOTS_R2.delete(expired.map((row) => this.bucketKey(row.object_key)));
      this.ctx.storage.sql.exec("DELETE FROM screenshots_meta WHERE expires_at <= ?", now);
    }

    const next = this.ctx.storage.sql
      .exec<{ next_expiry: number | null }>("SELECT MIN(expires_at) AS next_expiry FROM screenshots_meta")
      .one();
    if (next.next_expiry != null) {
      await this.ctx.storage.setAlarm(Math.max(next.next_expiry, now + 1));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  // -----------------------------------------------------------------------
  // Blind Web Push wakeups
  // -----------------------------------------------------------------------

  async savePushSubscription(
    subscription: PushSubscriptionInput,
  ): Promise<"saved" | "invalid_subscription" | "limit_reached"> {
    const endpoint = parseWebPushEndpoint(subscription.endpoint);
    if (!endpoint || !isValidSubscriptionKeys(subscription)) return "invalid_subscription";

    const sql = this.ctx.storage.sql;
    const existing = sql
      .exec<{ found: number }>(
        "SELECT 1 AS found FROM push_subscriptions WHERE endpoint = ? LIMIT 1",
        endpoint.href,
      )
      .toArray()[0];
    if (!existing) {
      const { subscription_count } = sql
        .exec<{ subscription_count: number }>(
          "SELECT COUNT(*) AS subscription_count FROM push_subscriptions",
        )
        .one();
      if (subscription_count >= MAX_PUSH_SUBSCRIPTIONS) return "limit_reached";
    }

    this.ctx.storage.sql.exec(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
      endpoint.href,
      subscription.p256dh,
      subscription.auth,
      Date.now(),
    );
    return "saved";
  }

  private vapidKeys(): VapidKeys | null {
    const publicKey = this.env.VAPID_PUBLIC_KEY;
    const privateKey = this.env.VAPID_PRIVATE_KEY;
    const subject = this.env.VAPID_SUBJECT;
    if (!publicKey || !privateKey || !subject) return null;
    return { publicKeyB64url: publicKey, privateKeyB64: privateKey, subject };
  }

  private consumePushWakePermit(): boolean {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const row = sql
      .exec<{ window_started_at: number; wake_count: number }>(
        "SELECT window_started_at, wake_count FROM push_wake_budget WHERE id = 1",
      )
      .toArray()[0];

    if (!row || now < row.window_started_at || now - row.window_started_at >= PUSH_WAKE_WINDOW_MS) {
      sql.exec(
        `INSERT INTO push_wake_budget (id, window_started_at, wake_count)
          VALUES (1, ?, 1)
          ON CONFLICT (id) DO UPDATE SET
            window_started_at = excluded.window_started_at,
            wake_count = excluded.wake_count`,
        now,
      );
      return true;
    }

    if (row.wake_count >= MAX_PUSH_WAKES_PER_WINDOW) return false;
    sql.exec("UPDATE push_wake_budget SET wake_count = wake_count + 1 WHERE id = 1");
    return true;
  }

  /**
   * Fire a blind wake at every subscription: `{ type: "wake", kind, id }`,
   * E2EE-encrypted for the push service per RFC 8291. No commands, no
   * notification bodies, no secrets ever enter the push payload.
   * Dead subscriptions (404/410) are pruned.
   */
  async pushWake(kind: "sudo" | "notification", id: string): Promise<PushWakeStats> {
    const sql = this.ctx.storage.sql;
    const { subscription_count } = sql
      .exec<{ subscription_count: number }>(
        "SELECT COUNT(*) AS subscription_count FROM push_subscriptions",
      )
      .one();
    let removed = Math.max(0, subscription_count - MAX_PUSH_SUBSCRIPTIONS);
    if (removed > 0) {
      // Existing deployments may contain rows created before the cap. Keep
      // the newest bounded set and explicitly remove the unsafe overflow.
      sql.exec(
        `DELETE FROM push_subscriptions WHERE endpoint IN (
          SELECT endpoint FROM push_subscriptions ORDER BY created_at ASC LIMIT ?
        )`,
        removed,
      );
    }

    const stored = sql
      .exec<{ endpoint: string; p256dh: string; auth: string }>(
        `SELECT endpoint, p256dh, auth FROM push_subscriptions
          ORDER BY created_at DESC LIMIT ?`,
        MAX_PUSH_SUBSCRIPTIONS,
      )
      .toArray();
    const subscriptions = stored.filter((subscription) => {
      if (
        parseWebPushEndpoint(subscription.endpoint) &&
        isValidSubscriptionKeys(subscription)
      ) {
        return true;
      }
      sql.exec("DELETE FROM push_subscriptions WHERE endpoint = ?", subscription.endpoint);
      removed++;
      return false;
    });
    if (subscriptions.length === 0) {
      return { sent: 0, removed, failed: 0, skipped: "no_subscriptions" };
    }

    const vapid = this.vapidKeys();
    if (!vapid) return { sent: 0, removed, failed: 0, skipped: "vapid_not_configured" };

    if (!this.consumePushWakePermit()) {
      return { sent: 0, removed, failed: 0, skipped: "rate_limited" };
    }
    const globalLimiter = this.env.PUSH_RATE_LIMIT.getByName(GLOBAL_PUSH_RATE_LIMITER);
    if (!(await globalLimiter.acquireWakePermit())) {
      return { sent: 0, removed, failed: 0, skipped: "rate_limited" };
    }

    const payload = buildWakePayload(kind, id);
    let sent = 0;
    let failed = 0;
    for (let offset = 0; offset < subscriptions.length; offset += PUSH_FANOUT_CONCURRENCY) {
      const batch = subscriptions.slice(offset, offset + PUSH_FANOUT_CONCURRENCY);
      const outcomes = await Promise.all(
        batch.map(async (sub) => {
          try {
            const { status } = await sendWebPush(
              sub.endpoint,
              { p256dh: sub.p256dh, auth: sub.auth },
              payload,
              vapid,
              { ttlSeconds: 30, urgency: "high" },
            );
            return { sub, status };
          } catch {
            return { sub, status: null };
          }
        }),
      );
      for (const { sub, status } of outcomes) {
        if (status != null && status >= 200 && status < 300) {
          sent++;
        } else if (status === 404 || status === 410) {
          sql.exec("DELETE FROM push_subscriptions WHERE endpoint = ?", sub.endpoint);
          removed++;
        } else {
          failed++;
        }
      }
    }
    return { sent, removed, failed };
  }
}
