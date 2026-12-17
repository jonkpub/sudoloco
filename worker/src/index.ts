import type { Env } from "./env.ts";
import { UserHubDO } from "./hub_do.ts";
import { handleSandboxCheck } from "./sandbox.ts";
import type { PushSubscriptionInput } from "./wire.ts";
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

export { UserHubDO };

const MAX_JSON_BODY = 256 * 1024; // 256 KiB for envelope-carrying JSON
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024; // 8 MiB encrypted WebP/JPEG
const R2_KEY_PATTERN = /^screenshots\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.enc$/;
const AUTH_TOKEN_VERSION = "v1";
const MIN_AUTH_SECRET_LENGTH = 32;
const MAX_AUTH_TOKEN_LENGTH = 512;
const textEncoder = new TextEncoder();

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const auth = await authenticateTenant(request, env);
      if (!auth.ok) return auth.response;

      // `hub` remains a compatibility assertion only. It can never select a
      // DO outside the tenant authenticated by the bearer token.
      if (url.searchParams.getAll("hub").some((hub) => hub !== auth.tenant)) {
        return jsonError(403, "tenant_mismatch");
      }
      if (url.pathname === "/api/ws") {
        return handleWebSocketUpgrade(request, env, url, auth.tenant);
      }
      return handleApi(request, env, url, auth.tenant);
    }
    // Everything else is the static PWA from ../dist/web.
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

type TenantAuthResult = { ok: true; tenant: string } | { ok: false; response: Response };

function unauthorized(): TenantAuthResult {
  return {
    ok: false,
    response: jsonError(401, "unauthorized", undefined, { "WWW-Authenticate": 'Bearer realm="sudo-touch"' }),
  };
}

function decodeB64url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  try {
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function authenticateTenant(request: Request, env: Env): Promise<TenantAuthResult> {
  const issuerSecret = env.CONTROL_PLANE_AUTH_SECRET?.trim();
  if (!issuerSecret || issuerSecret.length < MIN_AUTH_SECRET_LENGTH) {
    return { ok: false, response: jsonError(503, "auth_not_configured") };
  }

  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer[ \t]+([^\s]+)$/i.exec(header);
  if (!match || match[1]!.length > MAX_AUTH_TOKEN_LENGTH) return unauthorized();

  const parts = match[1]!.split(".");
  if (parts.length !== 3 || parts[0] !== AUTH_TOKEN_VERSION || !isOpaqueId(parts[1]!, 64)) {
    return unauthorized();
  }
  const [version, tenant, encodedSignature] = parts as [string, string, string];
  const signature = decodeB64url(encodedSignature);
  if (!signature || signature.byteLength !== 32) return unauthorized();

  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(issuerSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = textEncoder.encode(`sudo-touch-worker-auth:${version}:${tenant}`);
  if (!(await crypto.subtle.verify("HMAC", key, signature, signed))) return unauthorized();
  return { ok: true, tenant };
}

function hubStub(env: Env, tenant: string): DurableObjectStub<UserHubDO> {
  return env.USER_HUB.getByName(tenant);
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

async function handleWebSocketUpgrade(request: Request, env: Env, url: URL, tenant: string): Promise<Response> {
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
  return hubStub(env, tenant).fetch(request);
}

// ---------------------------------------------------------------------------
// API router
// ---------------------------------------------------------------------------

async function handleApi(request: Request, env: Env, url: URL, tenant: string): Promise<Response> {
  const { pathname } = url;
  const method = request.method;
  const stub = hubStub(env, tenant);

  // -- Host plane ----------------------------------------------------------
  if (pathname === "/api/host/register" && method === "POST") {
    const body = await readJsonObject(request, MAX_JSON_BODY);
    if (!body.ok) return body.response;
    const check = strictFields(body.value, {
      host_id: "string",
      hostname: "string",
      iroh_node_id: "string",
      pubkey: "string",
    });
    if (!check.ok) return check.response;
    const { host_id, hostname, iroh_node_id, pubkey } = check.value;
    if (!isOpaqueId(host_id, 128)) return jsonError(400, "invalid_host_id");
    if (hostname.length > 256 || iroh_node_id.length > 128 || pubkey.length > 128) {
      return jsonError(400, "field_too_long");
    }
    const result = await stub.registerHost({ host_id, hostname, iroh_node_id, pubkey });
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
    const page = await stub.getNotifications({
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
      const result = await stub.putScreenshot({ tenant, host_id: hostId, id, data, ttl_seconds: ttl });
      return json(result);
    }
    if (method === "GET") {
      const result = await stub.getScreenshot(tenant, hostId, id);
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
    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      return jsonError(400, "invalid_endpoint");
    }
    if (parsed.protocol !== "https:" || endpoint.length > 2048) {
      return jsonError(400, "invalid_endpoint");
    }
    if (p256dh.length > 512 || auth.length > 512) return jsonError(400, "invalid_keys");
    const subscription: PushSubscriptionInput = { endpoint, p256dh, auth };
    await stub.savePushSubscription(subscription);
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
    return json(stats);
  }

  if (pathname === "/api/push/vapid" && method === "GET") {
    // The public key the PWA feeds to PushManager.subscribe({ applicationServerKey }).
    return json({ public_key: env.VAPID_PUBLIC_KEY ?? null });
  }

  // -- Isolated Spore / unkernel edge check (no UserHubDO access) -----------
  if (pathname === "/api/sandbox/check" && method === "POST") {
    return handleSandboxCheck(request, env);
  }

  // Unknown /api/* — includes, permanently, /api/approve, /api/deny,
  // /api/auth/*, and /api/vault/*.
  return jsonError(404, "not_found");
}
