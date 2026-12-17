import type { Env } from "./env.ts";
import { UserHubDO } from "./hub_do.ts";
import { PushRateLimitDO } from "./push_rate_limit_do.ts";
import { handleSandboxCheck } from "./sandbox.ts";
import type { PushSubscriptionInput } from "./wire.ts";
import { isValidSubscriptionKeys, parseWebPushEndpoint } from "./webpush.ts";
import {
  isDecisionLabel,
  isOpaqueId,
  isPlainFilename,
  isSha256Hex,
  json,
  jsonError,
  readJsonObject,
  strictFields,
} from "./http.ts";

/**
 * sudo-touch control & history plane.
 *
 * SECURITY INVARIANT: there are no approval, denial, authentication, or
 * vault endpoints on this Worker — by design, not by omission. `sudo`
 * approvals, WebAuthn assertions, and Deadbolt secrets only ever transit
 * the iroh P2P plane between paired NodeIDs. This plane exclusively:
 *   • serves the static PWA,
 *   • stores/relays opaque E2EE envelopes (audit, notifications, rules),
 *   • stores/serves opaque encrypted screenshots in R2,
 *   • relays metadata-only P2P transfer offers (the bytes move over iroh),
 *   • fans out blind Web Push wakeups.
 */

export { PushRateLimitDO, UserHubDO };

const DEFAULT_HUB = "primary";
const MAX_JSON_BODY = 256 * 1024; // 256 KiB for envelope-carrying JSON
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024; // 8 MiB encrypted WebP/JPEG
const R2_KEY_PATTERN = /^screenshots\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.enc$/;

// These credentials authorize relay operations only. They never decide sudo.
// Both bindings may be parallel JSON maps of stable account IDs to relay
// tokens. A plain pair retains the original single-owner hub on upgrades.
function accountFor(request: Request, url: URL, env: Env): string | null {
  if (url.searchParams.has("hub")) return null;
  const parse = (value: string): Record<string, string> => {
    if (!value) throw new Error("Missing relay binding");
    if (!value.trimStart().startsWith("{")) return { [DEFAULT_HUB]: value };
    return JSON.parse(value);
  };
  const enc = new TextEncoder();
  const supplied = enc.encode(request.headers.get("Authorization") ?? "");
  const seen = new Set<string>();
  let account: string | null = null;
  try {
    const hosts = parse(env.SUDO_TOUCH_HOST_TOKEN);
    const phones = parse(env.SUDO_TOUCH_PHONE_TOKEN);
    if (Object.keys(hosts).length !== Object.keys(phones).length) return null;
    for (const [id, host] of Object.entries(hosts)) {
      if (!isOpaqueId(id, 64) || !Object.hasOwn(phones, id)) return null;
      const phone = phones[id];
      for (const secret of [host, phone]) {
        if (typeof secret !== "string" || secret.length < 32 || seen.has(secret)) return null;
        seen.add(secret);
        const expected = enc.encode("Bearer " + secret);
        if (supplied.length !== expected.length || !crypto.subtle.timingSafeEqual(supplied, expected)) continue;
        const allowed = secret === host ||
          (request.method === "GET" && ["/api/push/vapid", "/api/notifications", "/api/audit"].includes(url.pathname)) ||
          (request.method === "POST" && ["/api/push/subscribe", "/api/push/wake", "/api/sandbox/check"].includes(url.pathname));
        if (allowed) account = id;
      }
    }
  } catch { return null; }
  return account;
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const account = accountFor(request, url, env);
      if (!account) return jsonError(401, "unauthorized");
      url.searchParams.set("hub", account);
    }
    if (url.pathname === "/api/ws") return handleWebSocketUpgrade(request, env, url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, url);
    // Everything else is the static PWA from ../dist/web.
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

function hubStub(env: Env, url: URL): DurableObjectStub<UserHubDO> {
  const hub = url.searchParams.get("hub") ?? DEFAULT_HUB;
  return env.USER_HUB.getByName(hub);
}

function intParam(url: URL, name: string, min: number, max: number, fallback: number): number {
  const raw = url.searchParams.get(name);
  if (raw == null) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) return fallback;
  return value;
}

// ---------------------------------------------------------------------------
// WebSocket upgrade (Hibernation API — the DO owns the sockets)
// ---------------------------------------------------------------------------

async function handleWebSocketUpgrade(request: Request, env: Env, url: URL): Promise<Response> {
  const role = url.searchParams.get("role");
  if (role !== "host" && role !== "client") {
    return jsonError(400, "role must be 'host' or 'client'");
  }
  const hostId = url.searchParams.get("hostId");
  if (role === "host" && (!hostId || !isOpaqueId(hostId))) {
    return jsonError(400, "host role requires a valid hostId");
  }
  const upgrade = request.headers.get("Upgrade");
  if (!upgrade || upgrade.toLowerCase() !== "websocket") {
    return new Response("websocket upgrade required", {
      status: 426,
      headers: { Upgrade: "websocket", "Content-Type": "text/plain" },
    });
  }

  // Sockets are not RPC-serializable: the DO completes the upgrade in its
  // own fetch() and returns the 101 carrying the client half. Hibernation
  // tags keep the role/host association out of memory entirely.
  const headers = new Headers(request.headers);
  headers.delete("Authorization");
  headers.delete("Cookie");
  return hubStub(env, url).fetch(new Request(request.url, { headers }));
}

// ---------------------------------------------------------------------------
// API router
// ---------------------------------------------------------------------------

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = request.method;
  const stub = hubStub(env, url);

  // -- Host plane ----------------------------------------------------------
  if (pathname === "/api/host/register" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, {
      host_id: "string",
      hostname: "string",
      iroh_node_id: "string",
      pubkey: "string",
    }, { audit_seq: "number", audit_hash: "string" });
    if (!check.ok) return check.response;
    const { host_id, hostname, iroh_node_id, pubkey } = check.value;
    if (!isOpaqueId(host_id, 128)) return jsonError(400, "invalid_host_id");
    if (hostname.length > 256 || iroh_node_id.length > 128 || pubkey.length > 128) {
      return jsonError(400, "field_too_long");
    }
    const { audit_seq, audit_hash } = check.value;
    if (audit_seq != null || audit_hash != null) {
      if (!Number.isSafeInteger(audit_seq) || !audit_seq || audit_seq < 1 || !audit_hash || !isSha256Hex(audit_hash)) {
        return jsonError(400, "invalid_audit_anchor");
      }
    }
    const result = await stub.registerHost({ host_id, hostname, iroh_node_id, pubkey, audit_seq, audit_hash });
    return json({ ok: true, host_id, ...result });
  }

  if (pathname === "/api/host/heartbeat" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, { host_id: "string" });
    if (!check.ok) return check.response;
    const { host_id } = check.value;
    if (!isOpaqueId(host_id, 128)) return jsonError(400, "invalid_host_id");
    const result = await stub.heartbeat(host_id);
    if (!result) return jsonError(404, "unknown_host");
    return json({ ok: true, host_id, ...result });
  }

  // -- Host discovery ------------------------------------------------------
  if (pathname === "/api/hosts" && method === "GET") {
    const hosts = await stub.listHosts({ limit: intParam(url, "limit", 1, 200, 50) });
    return json(hosts);
  }

  // -- P2P transfer signaling (metadata only — bytes move over iroh) -------
  if (pathname === "/api/transfers/offer" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, {
      transfer_id: "string",
      from_host_id: "string",
      to_host_id: "string",
      from_iroh_node_id: "string",
      filename: "string",
      size_bytes: "number",
      sha256: "string",
    });
    if (!check.ok) return check.response;
    const offer = check.value;
    // Zero file bytes by construction: the allowlist above rejects any
    // data/bytes/content field before anything is ever relayed.
    if (!isOpaqueId(offer.transfer_id, 128)) return jsonError(400, "invalid_transfer_id");
    if (!isOpaqueId(offer.from_host_id, 128)) return jsonError(400, "invalid_from_host_id");
    if (!isOpaqueId(offer.to_host_id, 128)) return jsonError(400, "invalid_to_host_id");
    if (offer.from_iroh_node_id.length > 128) return jsonError(400, "invalid_iroh_node_id");
    if (!isPlainFilename(offer.filename, 256)) return jsonError(400, "invalid_filename");
    if (offer.size_bytes < 0) return jsonError(400, "invalid_size_bytes");
    if (!isSha256Hex(offer.sha256)) return jsonError(400, "invalid_sha256");
    const result = await stub.offerTransfer(offer);
    return json({ ok: true, transfer_id: offer.transfer_id, ...result });
  }

  // -- Audit log -----------------------------------------------------------
  if (pathname === "/api/host/audit" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(
      body.value,
      {
        host_id: "string",
        seq: "number",
        prev_hash: "string",
        hash: "string",
        decision: "string",
        encrypted_blob: "string",
      },
      { screenshot_key: "nullableString", push: "boolean" },
    );
    if (!check.ok) return check.response;
    const { host_id, seq, prev_hash, hash, decision, encrypted_blob } = check.value;

    if (!isOpaqueId(host_id, 128)) return jsonError(400, "invalid_host_id");
    if (seq < 1) return jsonError(400, "invalid_seq");
    if (!isSha256Hex(hash)) return jsonError(400, "invalid_hash");
    if (!isSha256Hex(prev_hash) && !(seq === 1 && /^[0-9a-f]{1,128}$/i.test(prev_hash))) {
      return jsonError(400, "invalid_prev_hash");
    }
    if (!isDecisionLabel(decision)) return jsonError(400, "invalid_decision");
    if (encrypted_blob.length > MAX_JSON_BODY) return jsonError(413, "payload_too_large");

    let screenshot_key: string | null = null;
    if (check.value.screenshot_key != null) {
      if (!R2_KEY_PATTERN.test(check.value.screenshot_key)) {
        return jsonError(400, "invalid_screenshot_key");
      }
      screenshot_key = check.value.screenshot_key;
    }
    const push = check.value.push ?? true;

    const result = await stub.appendAudit({
      host_id,
      seq,
      prev_hash,
      hash,
      decision,
      encrypted_blob,
      screenshot_key,
      push,
    });
    if (!result.ok) {
      return jsonError(409, result.error, {
        expected_seq: result.expected_seq,
        expected_prev_hash: result.expected_prev_hash,
      });
    }
    return json({ row: result.row });
  }

  if (pathname === "/api/audit" && method === "GET") {
    const hostId = url.searchParams.get("hostId");
    if (hostId != null && !isOpaqueId(hostId, 128)) return jsonError(400, "invalid_host_id");
    const beforeSeqRaw = url.searchParams.get("before_seq");
    const beforeRaw = url.searchParams.get("before");
    if (beforeSeqRaw != null && hostId == null) {
      return jsonError(400, "before_seq requires hostId");
    }
    const page = await stub.getAudit({
      hostId,
      beforeSeq: beforeSeqRaw != null ? intParam(url, "before_seq", 0, Number.MAX_SAFE_INTEGER, 0) : null,
      before: beforeRaw != null ? intParam(url, "before", 0, Number.MAX_SAFE_INTEGER, 0) : null,
      limit: intParam(url, "limit", 1, 200, 50),
    });
    return json(page);
  }

  // -- Notifications --------------------------------------------------------
  if (pathname === "/api/host/notifications" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, { host_id: "string", encrypted_blob: "string" }, { push: "boolean" });
    if (!check.ok) return check.response;
    const { host_id, encrypted_blob } = check.value;
    if (!isOpaqueId(host_id, 128)) return jsonError(400, "invalid_host_id");
    if (encrypted_blob.length > MAX_JSON_BODY) return jsonError(413, "payload_too_large");
    const push = check.value.push ?? true;
    const result = await stub.appendNotification({ host_id, encrypted_blob, push });
    return json(result);
  }

  if (pathname === "/api/notifications" && method === "GET") {
    const beforeIdRaw = url.searchParams.get("before_id");
    const hostId = url.searchParams.get("hostId");
    if (hostId != null && !isOpaqueId(hostId, 128)) return jsonError(400, "invalid_host_id");
    const page = await stub.getNotifications({
      hostId,
      beforeId: beforeIdRaw != null ? intParam(url, "before_id", 0, Number.MAX_SAFE_INTEGER, 0) : null,
      limit: intParam(url, "limit", 1, 200, 50),
    });
    return json(page);
  }

  const readMatch = pathname.match(/^\/api\/notifications\/([0-9]+)\/read$/);
  if (readMatch && method === "POST") {
    const id = Number(readMatch[1]);
    if (!Number.isSafeInteger(id) || id < 1) return jsonError(400, "invalid_notification_id");
    const ok = await stub.markNotificationRead(id);
    if (!ok) return jsonError(404, "unknown_notification");
    return json({ ok: true, id });
  }

  // -- Rules ---------------------------------------------------------------
  if (pathname === "/api/rules" && (method === "PUT" || method === "POST")) {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, { encrypted_blob: "string" });
    if (!check.ok) return check.response;
    const { encrypted_blob } = check.value;
    if (encrypted_blob.length > MAX_JSON_BODY) return jsonError(413, "payload_too_large");
    const result = await stub.putRules(encrypted_blob);
    return json({ ok: true, ...result });
  }

  if (pathname === "/api/rules" && method === "GET") {
    const result = await stub.getRules();
    if (!result) return jsonError(404, "no_rules");
    return json(result);
  }

  // -- Screenshots (opaque encrypted bytes in R2) --------------------------
  const screenshotMatch = pathname.match(/^\/api\/screenshots\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})$/);
  if (screenshotMatch) {
    const [, hostId, id] = screenshotMatch as unknown as [string, string, string];
    if (method === "PUT") {
      const declared = Number(request.headers.get("Content-Length") ?? "0");
      if (Number.isFinite(declared) && declared > MAX_SCREENSHOT_BYTES) {
        return jsonError(413, "payload_too_large");
      }
      const data = await request.arrayBuffer();
      if (data.byteLength > MAX_SCREENSHOT_BYTES) return jsonError(413, "payload_too_large");
      if (data.byteLength === 0) return jsonError(400, "empty_body");
      const ttl = intParam(url, "ttl", 1, 3600, 300);
      const result = await stub.putScreenshot({ host_id: hostId, id, data, ttl_seconds: ttl });
      return json(result);
    }
    if (method === "GET") {
      const result = await stub.getScreenshot(hostId, id);
      if (!result) return jsonError(404, "screenshot_not_found");
      return new Response(result.data, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" },
      });
    }
    return jsonError(405, "method_not_allowed");
  }

  // -- Blind Web Push -------------------------------------------------------
  if (pathname === "/api/push/subscribe" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, { endpoint: "string", p256dh: "string", auth: "string" });
    if (!check.ok) return check.response;
    const { endpoint, p256dh, auth } = check.value;
    const parsed = parseWebPushEndpoint(endpoint);
    if (!parsed) return jsonError(400, "invalid_endpoint");
    if (!isValidSubscriptionKeys({ p256dh, auth })) return jsonError(400, "invalid_keys");
    const subscription: PushSubscriptionInput = { endpoint: parsed.href, p256dh, auth };
    const saved = await stub.savePushSubscription(subscription);
    if (saved === "limit_reached") return jsonError(429, "subscription_limit_reached");
    if (saved === "invalid_subscription") return jsonError(400, "invalid_subscription");
    return json({ ok: true });
  }

  if (pathname === "/api/push/wake" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, { kind: "string", id: "string" });
    if (!check.ok) return check.response;
    const { kind, id } = check.value;
    if (kind !== "sudo" && kind !== "notification") return jsonError(400, "invalid_kind");
    if (id.length > 128) return jsonError(400, "invalid_id");
    const stats = await stub.pushWake(kind, id);
    return json(stats, stats.skipped === "rate_limited" ? 429 : 200);
  }

  if (pathname === "/api/push/vapid" && method === "GET") {
    // The public key the PWA feeds to PushManager.subscribe({ applicationServerKey }).
    return json({ public_key: env.VAPID_PUBLIC_KEY ?? null });
  }

  // Host relay token only. accountFor supplies the hub, never the body.
  if (pathname === "/api/environments" && method === "POST") {
    const body = await readJsonObject(request, 4096);
    if (!body.ok) return body.response;
    return stub.environmentRequest(body.value);
  }

  // -- Isolated Spore / unkernel edge check (no UserHubDO access) -----------
  if (pathname === "/api/sandbox/check" && method === "POST") {
    return handleSandboxCheck(request, env);
  }

  // Unknown /api/* — includes, permanently, /api/approve, /api/deny,
  // /api/auth/*, and /api/vault/*.
  return jsonError(404, "not_found");
}
