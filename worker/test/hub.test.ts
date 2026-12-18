import { env } from "cloudflare:workers";
import {
  createExecutionContext,
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_PUSH_SUBSCRIPTIONS,
  MAX_PUSH_WAKES_PER_WINDOW,
  type UserHubDO,
} from "../src/hub_do.ts";
import { MAX_GLOBAL_PUSH_WAKES_PER_WINDOW } from "../src/push_rate_limit_do.ts";
import hubSource from "../src/hub_do.ts?raw";
import indexSource from "../src/index.ts?raw";
import worker from "../src/index.ts";
import {
  bytesToB64url,
  createVapidToken,
  encryptPushPayload,
  importVapidVerifyKey,
  isValidSubscriptionKeys,
  parseWebPushEndpoint,
} from "../src/webpush.ts";

/**
 * UserHubDO + control-plane test suite.
 *
 * Covers: SQLite persistence across eviction, audit hash-chain integrity and
 * pagination, notification read state, rules sync (HTTP + WS nudge),
 * screenshot TTL expiry via alarm(), blind Web Push wakes, and the security
 * invariant that no approve/deny/auth/vault surface exists.
 */

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
type TestRequestInit = RequestInit<IncomingRequestCfProperties>;
const BASE = "https://hub.test";
const GENESIS = "0".repeat(64);
const hex64 = (seed: string | number): string => {
  const out = String(seed).repeat(8);
  return out.slice(0, 64).padEnd(64, "0");
};

let hubCounter = 0;
const nextHub = (): string => `t${++hubCounter}`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const testEnv = {
  ...env,
  SUDO_TOUCH_HOST_TOKEN: "h".repeat(48),
  SUDO_TOUCH_PHONE_TOKEN: "p".repeat(48),
};

async function fetchWorker(path: string, init?: TestRequestInit): Promise<Response> {
  const url = new URL(BASE + path);
  const account = url.searchParams.get("hub") ?? "primary";
  url.searchParams.delete("hub");
  const bindings = { ...testEnv,
    SUDO_TOUCH_HOST_TOKEN: JSON.stringify({ [account]: testEnv.SUDO_TOUCH_HOST_TOKEN }),
    SUDO_TOUCH_PHONE_TOKEN: JSON.stringify({ [account]: testEnv.SUDO_TOUCH_PHONE_TOKEN }),
  };
  const request = new IncomingRequest(url.toString(), init);
  const ctx = createExecutionContext();
  request.headers.set("Authorization", "Bearer " + testEnv.SUDO_TOUCH_HOST_TOKEN);
  const response = await worker.fetch(request, bindings, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function api(path: string, init?: TestRequestInit): Promise<{ status: number; body: any }> {
  const res = await fetchWorker(path, init);
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

function auditBody(seq: number, host = "h1", overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    host_id: host,
    seq,
    prev_hash: seq === 1 ? GENESIS : hex64(seq - 1),
    hash: hex64(seq),
    decision: "Denied",
    encrypted_blob: `enc-audit-${seq}`,
    ...overrides,
  });
}

async function wsUpgrade(path: string): Promise<WebSocket> {
  const res = await fetchWorker(path, { headers: { Upgrade: "websocket" } });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  return ws;
}

function nextMessage(ws: WebSocket, timeoutMs = 3000, label = "?"): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for WebSocket message [label=${label}]`)), timeoutMs);
    ws.addEventListener("message", (event) => {
      clearTimeout(timer);
      resolve(String(event.data));
    });
  });
}

async function validPushSubscriptionKeys(): Promise<{ p256dh: string; auth: string }> {
  const keys = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as { publicKey: CryptoKey; privateKey: CryptoKey };
  return {
    p256dh: bytesToB64url(
      new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer),
    ),
    auth: bytesToB64url(crypto.getRandomValues(new Uint8Array(16))),
  };
}

// ---------------------------------------------------------------------------
// Security invariant: no approval / auth / vault surface, ever
// ---------------------------------------------------------------------------

/** Strip block + line comments so prose in comments cannot mask a scan. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^[ \t]*\/\/.*$/gm, " ");
}

describe("relay access", () => {
  async function status(path: string, token?: string, bindings = testEnv) {
    const ctx = createExecutionContext();
    const req = new IncomingRequest(BASE + path, {
      headers: token ? { Authorization: "Bearer " + token } : {},
    });
    const response = await worker.fetch(req, bindings, ctx);
    await waitOnExecutionContext(ctx);
    return response.status;
  }
  it("denies missing or invalid credentials including upgrade requests", async () => {
    expect(await status("/api/hosts")).toBe(401);
    expect(await status("/api/ws?role=host", "invalid")).toBe(401);
    expect(await status("/api/hosts", testEnv.SUDO_TOUCH_HOST_TOKEN,
      {...testEnv, SUDO_TOUCH_PHONE_TOKEN: ""})).toBe(401);
  });
  it("selects users from relay bindings and rejects caller-selected hubs", async () => {
    const a = "a".repeat(48), b = "b".repeat(48);
    const bindings = { ...testEnv,
      SUDO_TOUCH_HOST_TOKEN: JSON.stringify({ alpha: a, beta: b }),
      SUDO_TOUCH_PHONE_TOKEN: JSON.stringify({ alpha: "c".repeat(48), beta: "d".repeat(48) }),
    };
    expect(await status("/api/hosts?hub=beta", a, bindings)).toBe(401);
    expect(await status("/api/hosts", b, bindings)).toBe(200);
    const request = new IncomingRequest(BASE + "/api/host/audit", {
      method: "POST", headers: { Authorization: "Bearer " + a, "Content-Type": "application/json" },
      body: auditBody(1, "isolated"),
    });
    const ctx = createExecutionContext();
    expect((await worker.fetch(request, bindings, ctx)).ok).toBe(true);
    await waitOnExecutionContext(ctx);
    expect((await env.USER_HUB.getByName("alpha").getAudit({ limit: 10 })).rows).toHaveLength(1);
    expect((await env.USER_HUB.getByName("beta").getAudit({ limit: 10 })).rows).toHaveLength(0);
  });
  it("limits the phone to its own hub and permitted operations", async () => {
    const token = testEnv.SUDO_TOUCH_PHONE_TOKEN;
    expect(await status("/api/push/vapid", token)).toBe(200);
    expect(await status("/api/audit?hub=other", token)).toBe(401);
    expect(await status("/api/ws?role=host", token)).toBe(401);
    expect(await status("/api/rules", token)).toBe(401);
  });
});

describe("security invariant: zero-trust control plane", () => {
  const forbiddenRoutes = [
    "/api/approve",
    "/api/deny",
    "/api/auth",
    "/api/auth/pair",
    "/api/auth/token",
    "/api/vault",
    "/api/vault/unlock",
    "/api/vault/secrets",
  ];

  for (const route of forbiddenRoutes) {
    for (const method of ["GET", "POST", "PUT", "DELETE"] as const) {
      it(`responds 404 to ${method} ${route}`, async () => {
        const { status, body } = await api(`${route}?hub=${nextHub()}`, { method });
        expect(status).toBe(404);
        expect(body.error).toBe("not_found");
      });
    }
  }

  it("declares no forbidden routes or credential handling in source", () => {
    const code = stripComments(indexSource) + "\n" + stripComments(hubSource);
    // No quoted route literals for the forbidden planes.
    expect(/["'`]\/api\/(approve|deny|auth|vault)(\/)?["'`]/.test(code)).toBe(false);
    // No WebAuthn / Deadbolt / assertion handling anywhere in code.
    expect(/webauthn/i.test(code)).toBe(false);
    expect(/deadbolt/i.test(code)).toBe(false);
    expect(/assertion/i.test(code)).toBe(false);
  });

  it("rejects unknown body fields instead of storing them", async () => {
    const { status, body } = await api(`/api/host/audit?hub=${nextHub()}`, {
      method: "POST",
      body: JSON.stringify({
        host_id: "h1",
        seq: 1,
        prev_hash: GENESIS,
        hash: hex64(1),
        decision: "Denied",
        encrypted_blob: "enc",
        command: "sudo rm -rf /",
      }),
    });
    expect(status).toBe(400);
    expect(body.error).toBe("unexpected_field");
    expect(body.field).toBe("command");
  });
});

// ---------------------------------------------------------------------------
// Host registration & heartbeat
// ---------------------------------------------------------------------------

describe("host registration and heartbeat", () => {
  it("registers a host and upserts on re-registration", async () => {
    const hub = nextHub();
    const first = await api(`/api/host/register?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ host_id: "boxy", hostname: "boxy", iroh_node_id: "irohnode1", pubkey: "pub1" }),
    });
    expect(first.status).toBe(200);
    expect(first.body.ok).toBe(true);

    const second = await api(`/api/host/register?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ host_id: "boxy", hostname: "boxy-renamed", iroh_node_id: "irohnode2", pubkey: "pub2" }),
    });
    expect(second.status).toBe(200);
    expect(second.body.created_at).toBe(first.body.created_at);
    expect(second.body.last_seen_at).toBeGreaterThanOrEqual(first.body.last_seen_at);

    const beat = await api(`/api/host/heartbeat?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ host_id: "boxy" }),
    });
    expect(beat.status).toBe(200);
    expect(beat.body.last_seen_at).toBeGreaterThanOrEqual(second.body.last_seen_at);

    const unknown = await api(`/api/host/heartbeat?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ host_id: "ghost" }),
    });
    expect(unknown.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Registered hosts: GET /api/hosts
// ---------------------------------------------------------------------------

describe("host listing", () => {
  it("returns registered hosts with pairing metadata", async () => {
    const hub = nextHub();
    const empty = await api(`/api/hosts?hub=${hub}`);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ rows: [], has_more: false });

    await api(`/api/host/register?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ host_id: "laptop", hostname: "boxy", iroh_node_id: "iroh-laptop", pubkey: "pk-laptop" }),
    });
    await api(`/api/host/register?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ host_id: "server", hostname: "pinky", iroh_node_id: "iroh-server", pubkey: "pk-server" }),
    });
    // Re-registration upserts in place — still exactly one row per host.
    await api(`/api/host/register?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ host_id: "laptop", hostname: "boxy2", iroh_node_id: "iroh-laptop", pubkey: "pk-laptop" }),
    });

    const list = await api(`/api/hosts?hub=${hub}`);
    expect(list.status).toBe(200);
    expect(list.body.has_more).toBe(false);
    expect(list.body.rows).toHaveLength(2);
    const byId = new Map<string, any>(list.body.rows.map((r: any) => [r.host_id, r] as const));
    expect([...byId.keys()].sort()).toEqual(["laptop", "server"]);
    expect(byId.get("laptop")).toEqual({
      host_id: "laptop",
      hostname: "boxy2",
      iroh_node_id: "iroh-laptop",
      pubkey: "pk-laptop",
      last_seen_at: expect.any(Number),
    });
    // Exactly the documented metadata fields — nothing else leaks.
    expect(Object.keys(byId.get("laptop")).sort()).toEqual([
      "host_id",
      "hostname",
      "iroh_node_id",
      "last_seen_at",
      "pubkey",
    ]);
  });

  it("bounds the listing with limit", async () => {
    const hub = nextHub();
    for (const id of ["h-a", "h-b", "h-c"]) {
      await api(`/api/host/register?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ host_id: id, hostname: id, iroh_node_id: `iroh-${id}`, pubkey: `pk-${id}` }),
      });
    }
    const first = await api(`/api/hosts?hub=${hub}&limit=2`);
    expect(first.status).toBe(200);
    expect(first.body.rows).toHaveLength(2);
    expect(first.body.has_more).toBe(true);

    const rest = await api(`/api/hosts?hub=${hub}&limit=200`);
    expect(rest.body.rows).toHaveLength(3);
    expect(rest.body.has_more).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// SQLite persistence
// ---------------------------------------------------------------------------

describe("SQLite persistence", () => {
  it("keeps hosts, audit, and notification rows across eviction", async () => {
    const hub = nextHub();
    const stub = env.USER_HUB.getByName(hub);

    await stub.registerHost({ host_id: "h1", hostname: "boxy", iroh_node_id: "node", pubkey: "pk" });
    const append = await stub.appendAudit({
      host_id: "h1",
      seq: 1,
      prev_hash: GENESIS,
      hash: hex64(1),
      decision: "ApprovedFaceId",
      encrypted_blob: "persist-blob",
      push: false,
    });
    expect(append.ok).toBe(true);
    await stub.appendNotification({ host_id: "h1", encrypted_blob: "persist-notif", push: false });

    // Evict: the DO is torn down; the next call reconstructs it from SQLite.
    await evictDurableObject(stub);

    const hostBeat = await stub.heartbeat("h1");
    expect(hostBeat).not.toBeNull();

    const audit = await stub.getAudit({ hostId: "h1", limit: 10 });
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.encrypted_blob).toBe("persist-blob");
    expect(audit.rows[0]!.seq).toBe(1);
    expect(audit.rows[0]!.prev_hash).toBe(GENESIS);
    expect(audit.rows[0]!.hash).toBe(hex64(1));
    expect(audit.rows[0]!.decision).toBe("ApprovedFaceId");

    const notifs = await stub.getNotifications({ limit: 10 });
    expect(notifs.rows).toHaveLength(1);
    expect(notifs.rows[0]!.encrypted_blob).toBe("persist-notif");

    // The reconstructed instance still accepts a chain-valid append.
    const append2 = await stub.appendAudit({
      host_id: "h1",
      seq: 2,
      prev_hash: hex64(1),
      hash: hex64(2),
      decision: "Denied",
      encrypted_blob: "persist-blob-2",
      push: false,
    });
    expect(append2.ok && append2.row.seq).toBe(2);
  });

  it("isolates different hub instances", async () => {
    const hubA = nextHub();
    const hubB = nextHub();
    await env.USER_HUB.getByName(hubA).appendAudit({
      host_id: "h1",
      seq: 1,
      prev_hash: GENESIS,
      hash: hex64(1),
      decision: "Denied",
      encrypted_blob: "A",
      push: false,
    });
    const fromB = await env.USER_HUB.getByName(hubB).getAudit({ limit: 10 });
    expect(fromB.rows).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Audit log: hash chain + pagination
// ---------------------------------------------------------------------------

describe("audit log", () => {
  it("appends only chain-contiguous records and reports conflicts as 409", async () => {
    const hub = nextHub();
    const host = "chainy";

    const gap = await api(`/api/host/audit?hub=${hub}`, { method: "POST", body: auditBody(2, host) });
    expect(gap.status).toBe(409);
    expect(gap.body.expected_seq).toBe(1);
    expect(gap.body.expected_prev_hash).toBeNull();

    const first = await api(`/api/host/audit?hub=${hub}`, { method: "POST", body: auditBody(1, host) });
    expect(first.status).toBe(200);
    expect(first.body.row.seq).toBe(1);
    expect(first.body.row.encrypted_blob).toBe("enc-audit-1");

    const skip = await api(`/api/host/audit?hub=${hub}`, { method: "POST", body: auditBody(3, host) });
    expect(skip.status).toBe(409);
    expect(skip.body.expected_seq).toBe(2);

    const fork = await api(`/api/host/audit?hub=${hub}`, {
      method: "POST",
      body: auditBody(2, host, { prev_hash: "f".repeat(64) }),
    });
    expect(fork.status).toBe(409);
    expect(fork.body.expected_prev_hash).toBe(hex64(1));

    const second = await api(`/api/host/audit?hub=${hub}`, { method: "POST", body: auditBody(2, host) });
    expect(second.status).toBe(200);
  });

  it("validates audit fields", async () => {
    const hub = nextHub();
    const badHash = await api(`/api/host/audit?hub=${hub}`, {
      method: "POST",
      body: auditBody(1, "vh", { hash: "not-hex" }),
    });
    expect(badHash.status).toBe(400);

    const badDecision = await api(`/api/host/audit?hub=${hub}`, {
      method: "POST",
      body: auditBody(1, "vh", { decision: "denied; drop table users --" }),
    });
    expect(badDecision.status).toBe(400);

    const badHost = await api(`/api/host/audit?hub=${hub}`, {
      method: "POST",
      body: auditBody(1, "../escape"),
    });
    expect(badHost.status).toBe(400);

    const badKey = await api(`/api/host/audit?hub=${hub}`, {
      method: "POST",
      body: auditBody(1, "vh", { screenshot_key: "screenshots/../etc/passwd.enc" }),
    });
    expect(badKey.status).toBe(400);
  });

  it("stores the optional screenshot_key reference", async () => {
    const hub = nextHub();
    const res = await api(`/api/host/audit?hub=${hub}`, {
      method: "POST",
      body: auditBody(1, "sh", { screenshot_key: "screenshots/sh/shot-9.enc" }),
    });
    expect(res.status).toBe(200);
    expect(res.body.row.screenshot_key).toBe("screenshots/sh/shot-9.enc");
  });

  it("filters notification history by host before limiting the page", async () => {
    const hub = nextHub();
    for (const host_id of ["first", "second"]) {
      await api(`/api/host/notifications?hub=${hub}`, {method:"POST",
        body:JSON.stringify({host_id, encrypted_blob:"opaque", push:false})});
    }
    const page = await api(`/api/notifications?hub=${hub}&hostId=first&limit=1`);
    expect(page.body.rows.map((r:{host_id:string})=>r.host_id)).toEqual(["first"]);
    expect(page.body.has_more).toBe(false);
  });

  it("allows an existing host to begin sync but never move its anchor", async () => {
    const hub = nextHub();
    const register = (seq: number) => api(`/api/host/register?hub=${hub}`, { method:"POST",
      body: JSON.stringify({host_id:"studio",hostname:"Studio",iroh_node_id:"node",pubkey:"key",audit_seq:seq,audit_hash:hex64(seq)}) });
    const append = (seq:number) => api(`/api/host/audit?hub=${hub}`, { method:"POST",body:auditBody(seq,"studio") });
    expect((await register(2)).status).toBe(200);
    await register(8);
    expect((await append(9)).status).toBe(409);
    expect((await append(3)).status).toBe(200);
    await register(9);
    expect((await append(10)).status).toBe(409);
    expect((await append(4)).status).toBe(200);
  });

  it("paginates per-host audit rows newest-first", async () => {
    const hub = nextHub();
    const host = "pagy";
    for (let seq = 1; seq <= 15; seq++) {
      const res = await api(`/api/host/audit?hub=${hub}`, { method: "POST", body: auditBody(seq, host, { push: false }) });
      expect(res.status).toBe(200);
    }

    const page1 = await api(`/api/audit?hub=${hub}&hostId=${host}&limit=10`);
    expect(page1.status).toBe(200);
    expect(page1.body.rows.map((r: { seq: number }) => r.seq)).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
    expect(page1.body.has_more).toBe(true);

    const page2 = await api(`/api/audit?hub=${hub}&hostId=${host}&limit=10&before_seq=6`);
    expect(page2.body.rows.map((r: { seq: number }) => r.seq)).toEqual([5, 4, 3, 2, 1]);
    expect(page2.body.has_more).toBe(false);
  });

  it("serves a global feed ordered by insertion", async () => {
    const hub = nextHub();
    for (const host of ["alpha", "beta"]) {
      for (let seq = 1; seq <= 3; seq++) {
        const res = await api(`/api/host/audit?hub=${hub}`, {
          method: "POST",
          body: auditBody(seq, host, { push: false }),
        });
        expect(res.status).toBe(200);
      }
    }
    const feed = await api(`/api/audit?hub=${hub}&limit=4`);
    expect(feed.body.rows).toHaveLength(4);
    expect(feed.body.has_more).toBe(true);
    expect(new Set(feed.body.rows.map((r: { host_id: string }) => r.host_id))).toEqual(new Set(["alpha", "beta"]));

    // every returned row exposes the chain + blob fields verbatim
    for (const row of feed.body.rows) {
      expect(row.prev_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.encrypted_blob).toMatch(/^enc-audit-/);
      expect(typeof row.created_at).toBe("number");
    }
  });
});

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

describe("notifications", () => {
  it("appends, lists, and marks read state", async () => {
    const hub = nextHub();
    for (let i = 1; i <= 3; i++) {
      const res = await api(`/api/host/notifications?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ host_id: "nhost", encrypted_blob: `enc-notif-${i}` }),
      });
      expect(res.status).toBe(200);
      expect(res.body.row.read).toBe(false);
      // No subscriptions in this hub: push is skipped, not attempted.
      expect(res.body.push.skipped).toBe("no_subscriptions");
    }

    const list = await api(`/api/notifications?hub=${hub}`);
    expect(list.status).toBe(200);
    expect(list.body.rows.map((r: { id: number }) => r.id)).toEqual([3, 2, 1]);
    expect(list.body.rows.every((r: { read: boolean }) => r.read === false)).toBe(true);

    const mark = await api(`/api/notifications/2/read?hub=${hub}`, { method: "POST" });
    expect(mark.status).toBe(200);
    expect(mark.body).toEqual({ ok: true, id: 2 });

    const after = await api(`/api/notifications?hub=${hub}`);
    const byId = new Map(after.body.rows.map((r: any) => [r.id, r.read] as const));
    expect(byId.get(1)).toBe(false);
    expect(byId.get(2)).toBe(true);
    expect(byId.get(3)).toBe(false);

    const missing = await api(`/api/notifications/9999/read?hub=${hub}`, { method: "POST" });
    expect(missing.status).toBe(404);
  });

  it("paginates notifications with before_id", async () => {
    const hub = nextHub();
    for (let i = 1; i <= 6; i++) {
      await api(`/api/host/notifications?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ host_id: "nhost", encrypted_blob: `n${i}`, push: false }),
      });
    }
    const page1 = await api(`/api/notifications?hub=${hub}&limit=4`);
    expect(page1.body.rows).toHaveLength(4);
    expect(page1.body.has_more).toBe(true);
    const page2 = await api(`/api/notifications?hub=${hub}&limit=4&before_id=${page1.body.rows[3].id}`);
    expect(page2.body.rows).toHaveLength(2);
    expect(page2.body.has_more).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Rules sync
// ---------------------------------------------------------------------------

describe("rules sync", () => {
  it("stores and returns the opaque rules blob, 404 before first put", async () => {
    const hub = nextHub();
    const empty = await api(`/api/rules?hub=${hub}`);
    expect(empty.status).toBe(404);

    const put = await api(`/api/rules?hub=${hub}`, {
      method: "PUT",
      body: JSON.stringify({ encrypted_blob: "enc-rules-v1" }),
    });
    expect(put.status).toBe(200);
    expect(put.body.updated_at).toBeTypeOf("number");

    const got = await api(`/api/rules?hub=${hub}`);
    expect(got.status).toBe(200);
    expect(got.body.encrypted_blob).toBe("enc-rules-v1");
    expect(got.body.updated_at).toBe(put.body.updated_at);

    const put2 = await api(`/api/rules?hub=${hub}`, {
      method: "PUT",
      body: JSON.stringify({ encrypted_blob: "enc-rules-v2" }),
    });
    const got2 = await api(`/api/rules?hub=${hub}`);
    expect(got2.body.encrypted_blob).toBe("enc-rules-v2");
    expect(got2.body.updated_at).toBeGreaterThanOrEqual(got.body.updated_at);
  });
});

// ---------------------------------------------------------------------------
// Screenshots: opaque bytes in R2 with TTL + alarm purge
// ---------------------------------------------------------------------------

describe("screenshot store", () => {
  it("round-trips opaque encrypted bytes", async () => {
    const hub = nextHub();
    const bytes = crypto.getRandomValues(new Uint8Array(4096));
    const put = await api(`/api/screenshots/shotshot/pic-1?hub=${hub}&ttl=60`, {
      method: "PUT",
      body: bytes,
    });
    expect(put.status).toBe(200);
    expect(put.body.object_key).toBe("screenshots/shotshot/pic-1.enc");
    expect(put.body.expires_at).toBeGreaterThan(Date.now());

    const res = await fetchWorker(`/api/screenshots/shotshot/pic-1?hub=${hub}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);

    const missing = await fetchWorker(`/api/screenshots/shotshot/pic-404?hub=${hub}`);
    expect(missing.status).toBe(404);
  });

  it("enforces the 8 MiB size cap and empty-body rules", async () => {
    const hub = nextHub();
    const empty = await api(`/api/screenshots/big/empty?hub=${hub}`, { method: "PUT", body: new Uint8Array(0) });
    expect(empty.status).toBe(400);

    const tooBig = new Uint8Array(8 * 1024 * 1024 + 1);
    const oversized = await api(`/api/screenshots/big/huge?hub=${hub}`, { method: "PUT", body: tooBig });
    expect(oversized.status).toBe(413);
  });

  it("purges expired screenshots from R2 and SQLite via alarm()", async () => {
    const hub = nextHub();
    const bytes = crypto.getRandomValues(new Uint8Array(512));
    const put = await api(`/api/screenshots/ttlhost/expiring?hub=${hub}&ttl=60`, { method: "PUT", body: bytes });
    expect(put.status).toBe(200);

    // A second, still-live screenshot to prove the sweeper reschedules.
    await api(`/api/screenshots/ttlhost/alive?hub=${hub}&ttl=3600`, { method: "PUT", body: bytes });

    const stub = env.USER_HUB.getByName(hub);
    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE screenshots_meta SET expires_at = ? WHERE object_key = ?",
        Date.now() - 1000,
        "screenshots/ttlhost/expiring.enc",
      );
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const gone = await fetchWorker(`/api/screenshots/ttlhost/expiring?hub=${hub}`);
    expect(gone.status).toBe(404);
    expect(await env.SCREENSHOTS_R2.head("screenshots/ttlhost/expiring.enc")).toBeNull();

    const remaining = await runInDurableObject(stub, async (_instance, state) => {
      const rows = state.storage.sql
        .exec<{ object_key: string }>("SELECT object_key FROM screenshots_meta")
        .toArray();
      return rows.map((r) => r.object_key);
    });
    expect(remaining).toEqual(["screenshots/ttlhost/alive.enc"]);

    const alive = await fetchWorker(`/api/screenshots/ttlhost/alive?hub=${hub}`);
    expect(alive.status).toBe(200);
  });

  it("fails expired reads eagerly even before the alarm fires", async () => {
    const hub = nextHub();
    const bytes = crypto.getRandomValues(new Uint8Array(64));
    await api(`/api/screenshots/stalehost/old?hub=${hub}&ttl=60`, { method: "PUT", body: bytes });

    const stub = env.USER_HUB.getByName(hub);
    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec("UPDATE screenshots_meta SET expires_at = ?", Date.now() - 1000);
    });

    const res = await fetchWorker(`/api/screenshots/stalehost/old?hub=${hub}`);
    expect(res.status).toBe(404);
    expect(await env.SCREENSHOTS_R2.head("screenshots/stalehost/old.enc")).toBeNull();
  });

  it("clears the alarm once nothing is left to sweep", async () => {
    const hub = nextHub();
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    await api(`/api/screenshots/lasthost/only?hub=${hub}&ttl=60`, { method: "PUT", body: bytes });
    const stub = env.USER_HUB.getByName(hub);
    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec("UPDATE screenshots_meta SET expires_at = ?", Date.now() - 1000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// WebSocket fanout (Hibernation API)
// ---------------------------------------------------------------------------

describe("websocket fanout", () => {
  it("relays host envelopes to watching clients, never client frames to hosts", async () => {
    const hub = nextHub();
    const hostId = "ws-host";

    const hostWs = await wsUpgrade(`/api/ws?role=host&hostId=${hostId}&hub=${hub}`);
    expect(JSON.parse(await nextMessage(hostWs))).toEqual({ type: "connected", role: "host" });

    const clientWs = await wsUpgrade(`/api/ws?role=client&hostId=${hostId}&hub=${hub}`);
    expect(JSON.parse(await nextMessage(clientWs))).toEqual({ type: "connected", role: "client" });

    // host → client: opaque envelope relayed verbatim. (Attach the
    // listener before sending: workerd drops events with no listener.)
    const relayed = nextMessage(clientWs, 3000, "relay");
    hostWs.send("opaque-e2ee-envelope");
    expect(await relayed).toBe("opaque-e2ee-envelope");

    // client → host: structurally impossible; no approval may transit CF.
    const hostInbox: string[] = [];
    hostWs.addEventListener("message", (event) => hostInbox.push(String(event.data)));
    clientWs.send("spoofed-approval");
    await sleep(200);
    expect(hostInbox).toEqual([]);
  });

  it("broadcasts appended audit rows and rules updates", async () => {
    const hub = nextHub();
    const hostId = "fan-host";

    const hostWs = await wsUpgrade(`/api/ws?role=host&hostId=${hostId}&hub=${hub}`);
    expect(JSON.parse(await nextMessage(hostWs, 3000, "host-connected"))).toEqual({ type: "connected", role: "host" });

    const clientWs = await wsUpgrade(`/api/ws?role=client&hostId=${hostId}&hub=${hub}`);
    expect(JSON.parse(await nextMessage(clientWs, 3000, "client-connected"))).toEqual({ type: "connected", role: "client" });

    // Attach listeners before triggering the broadcasts (workerd drops
    // events that arrive with no listener attached).
    const auditFrameArrived = nextMessage(clientWs, 3000, "audit-frame");
    const append = await api(`/api/host/audit?hub=${hub}`, { method: "POST", body: auditBody(1, hostId, { push: false }) });
    expect(append.status).toBe(200);

    const auditFrame = JSON.parse(await auditFrameArrived);
    expect(auditFrame.type).toBe("audit");
    expect(auditFrame.row.seq).toBe(1);
    expect(auditFrame.row.encrypted_blob).toBe("enc-audit-1");

    const rulesFrameArrived = nextMessage(hostWs, 3000, "rules-frame");
    const putRules = await api(`/api/rules?hub=${hub}`, {
      method: "PUT",
      body: JSON.stringify({ encrypted_blob: "enc-rules-ws" }),
    });
    expect(putRules.status).toBe(200);

    const rulesFrame = JSON.parse(await rulesFrameArrived);
    expect(rulesFrame.type).toBe("rules_updated");
    expect(rulesFrame.updated_at).toBe(putRules.body.updated_at);
    // The nudge carries no rules content.
    expect(JSON.stringify(rulesFrame)).not.toContain("enc-rules-ws");
  });

  it("keeps hub isolation on the socket plane", async () => {
    const hubA = nextHub();
    const hubB = nextHub();

    const hostWs = await wsUpgrade(`/api/ws?role=host&hostId=iso&hub=${hubA}`);
    await nextMessage(hostWs);
    const clientB = await wsUpgrade(`/api/ws?role=client&hostId=iso&hub=${hubB}`);
    await nextMessage(clientB);

    hostWs.send("envelope-for-hub-a");
    const clientBInbox: string[] = [];
    clientB.addEventListener("message", (event) => clientBInbox.push(String(event.data)));
    await sleep(200);
    expect(clientBInbox).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// P2P transfer signaling: POST /api/transfers/offer
// ---------------------------------------------------------------------------

describe("p2p transfer offers", () => {
  const offer = (transfer_id: string): Record<string, unknown> => ({
    transfer_id,
    from_host_id: "sender",
    to_host_id: "receiver",
    from_iroh_node_id: "iroh-sender-node",
    filename: "state-backup.tar.enc",
    size_bytes: 4096,
    sha256: hex64("ab"),
  });

  it("broadcasts a metadata-only transfer_offer to the target host and watchers", async () => {
    const hub = nextHub();
    const receiverWs = await wsUpgrade(`/api/ws?role=host&hostId=receiver&hub=${hub}`);
    expect(JSON.parse(await nextMessage(receiverWs))).toEqual({ type: "connected", role: "host" });
    const watcherWs = await wsUpgrade(`/api/ws?role=client&hostId=receiver&hub=${hub}`);
    expect(JSON.parse(await nextMessage(watcherWs))).toEqual({ type: "connected", role: "client" });
    const globalWs = await wsUpgrade(`/api/ws?role=client&hub=${hub}`);
    expect(JSON.parse(await nextMessage(globalWs))).toEqual({ type: "connected", role: "client" });
    // A client watching some other host must never see the offer.
    const bystanderWs = await wsUpgrade(`/api/ws?role=client&hostId=unrelated&hub=${hub}`);
    expect(JSON.parse(await nextMessage(bystanderWs))).toEqual({ type: "connected", role: "client" });

    // Attach listeners before the POST (workerd drops unlistened events).
    const receiverFrame = nextMessage(receiverWs, 3000, "receiver-offer");
    const watcherFrame = nextMessage(watcherWs, 3000, "watcher-offer");
    const globalFrame = nextMessage(globalWs, 3000, "global-offer");
    const bystanderInbox: string[] = [];
    bystanderWs.addEventListener("message", (event) => bystanderInbox.push(String(event.data)));

    const res = await api(`/api/transfers/offer?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify(offer("tx-42")),
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, transfer_id: "tx-42", offered_at: expect.any(Number) });

    const frame = JSON.parse(await receiverFrame);
    expect(frame).toMatchObject({ type: "transfer_offer", ...offer("tx-42") });
    expect(typeof frame.offered_at).toBe("number");
    // The frame is pure signaling metadata — no byte-bearing fields exist.
    expect(Object.keys(frame).sort()).toEqual([
      "filename",
      "from_host_id",
      "from_iroh_node_id",
      "offered_at",
      "sha256",
      "size_bytes",
      "to_host_id",
      "transfer_id",
      "type",
    ]);
    expect(JSON.parse(await watcherFrame)).toEqual(frame);
    expect(JSON.parse(await globalFrame)).toEqual(frame);
    await sleep(200);
    expect(bystanderInbox).toEqual([]);
  });

  it("rejects byte-bearing and other unknown fields with 400", async () => {
    const hub = nextHub();
    for (const field of ["data", "bytes", "content", "blob", "chunk", "file"]) {
      const res = await api(`/api/transfers/offer?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ ...offer("tx-smuggle"), [field]: "AAECAwQ=" }),
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("unexpected_field");
      expect(res.body.field).toBe(field);
    }
  });

  it("validates offer IDs, filename, size, and sha256", async () => {
    const hub = nextHub();
    const cases: Array<[string, Record<string, unknown>]> = [
      ["invalid_transfer_id", { transfer_id: "not an id!" }],
      ["invalid_from_host_id", { from_host_id: "../escape" }],
      ["invalid_to_host_id", { to_host_id: "x".repeat(129) }],
      ["invalid_iroh_node_id", { from_iroh_node_id: "y".repeat(129) }],
      ["invalid_filename", { filename: "n".repeat(257) }],
      ["invalid_filename", { filename: "../evil.sh" }],
      ["invalid_filename", { filename: ".." }],
      ["invalid_size_bytes", { size_bytes: -1 }],
      ["invalid_sha256", { sha256: "deadbeef" }],
    ];
    for (const [error, overrides] of cases) {
      const res = await api(`/api/transfers/offer?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ ...offer("tx-bad"), ...overrides }),
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(error);
    }

    const missing = await api(`/api/transfers/offer?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({
        from_host_id: "sender",
        to_host_id: "receiver",
        from_iroh_node_id: "iroh-sender-node",
        filename: "state-backup.tar.enc",
        size_bytes: 4096,
        sha256: hex64("ab"),
      }),
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("missing_or_invalid_field");
    expect(missing.body.field).toBe("transfer_id");
  });
});
// ---------------------------------------------------------------------------
// Blind Web Push (pure WebCrypto VAPID + RFC 8291)
// ---------------------------------------------------------------------------

describe("web push", () => {
  it("serves the configured VAPID public key", async () => {
    const { status, body } = await api(`/api/push/vapid?hub=${nextHub()}`);
    expect(status).toBe(200);
    expect(body.public_key).toBe(env.VAPID_PUBLIC_KEY);
  });

  it("accepts browser push services and rejects arbitrary HTTPS destinations", async () => {
    expect(parseWebPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")?.hostname).toBe(
      "fcm.googleapis.com",
    );
    expect(
      parseWebPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")?.hostname,
    ).toBe("updates.push.services.mozilla.com");
    expect(parseWebPushEndpoint("https://web.push.apple.com/Qabc")?.hostname).toBe(
      "web.push.apple.com",
    );
    expect(parseWebPushEndpoint("https://wns2.notify.windows.com/w/?token=abc")?.hostname).toBe(
      "wns2.notify.windows.com",
    );

    const keys = await validPushSubscriptionKeys();
    expect(isValidSubscriptionKeys(keys)).toBe(true);
    for (const endpoint of [
      "https://127.0.0.1/push",
      "https://fcm.googleapis.com.attacker.example/push",
      "https://user@fcm.googleapis.com/push",
      "https://fcm.googleapis.com:8443/push",
      "https://fcm.googleapis.com/push#fragment",
      "http://fcm.googleapis.com/push",
    ]) {
      expect(parseWebPushEndpoint(endpoint)).toBeNull();
      const result = await api(`/api/push/subscribe?hub=${nextHub()}`, {
        method: "POST",
        body: JSON.stringify({ endpoint, ...keys }),
      });
      expect(result.status).toBe(400);
      expect(result.body.error).toBe("invalid_endpoint");
    }

    const malformed = await api(`/api/push/subscribe?hub=${nextHub()}`, {
      method: "POST",
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: "not-a-p256-key",
        auth: "not-an-auth-secret",
      }),
    });
    expect(malformed.status).toBe(400);
    expect(malformed.body.error).toBe("invalid_keys");
  });

  it("caps stored subscriptions per hub while allowing endpoint updates", async () => {
    const hub = nextHub();
    const keys = await validPushSubscriptionKeys();
    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS; i++) {
      const result = await api(`/api/push/subscribe?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({
          endpoint: `https://fcm.googleapis.com/fcm/send/device-${i}`,
          ...keys,
        }),
      });
      expect(result.status).toBe(200);
    }

    const overflow = await api(`/api/push/subscribe?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/fcm/send/overflow",
        ...keys,
      }),
    });
    expect(overflow.status).toBe(429);
    expect(overflow.body.error).toBe("subscription_limit_reached");

    const update = await api(`/api/push/subscribe?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/fcm/send/device-0",
        ...keys,
      }),
    });
    expect(update.status).toBe(200);
  });

  it("signs VAPID JWTs that verify with the public key", async () => {
    const vapid = {
      publicKeyB64url: env.VAPID_PUBLIC_KEY,
      privateKeyB64: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT,
    };
    expect(vapid.publicKeyB64url).toBeTruthy();
    expect(vapid.privateKeyB64).toBeTruthy();

    const token = await createVapidToken("https://fcm.googleapis.com", vapid);
    expect(token.payload.aud).toBe("https://fcm.googleapis.com");
    expect(token.payload.sub).toBe(vapid.subject);
    expect(token.payload.exp).toBeGreaterThan(Date.now() / 1000);

    const verifyKey = await importVapidVerifyKey(vapid.publicKeyB64url);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifyKey,
      token.signature as unknown as ArrayBuffer,
      new TextEncoder().encode(token.signingInput),
    );
    expect(valid).toBe(true);
  });

  it("round-trips RFC 8291 aes128gcm payloads against the subscription key", async () => {
    // The test acts as the subscriber: it owns the UA key pair + auth secret.
    const uaKeys = (await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    )) as { publicKey: CryptoKey; privateKey: CryptoKey };
    const uaPubRaw = new Uint8Array(
      (await crypto.subtle.exportKey("raw", uaKeys.publicKey)) as ArrayBuffer,
    );
    const authSecret = crypto.getRandomValues(new Uint8Array(16));
    const plaintext = JSON.stringify({ type: "wake", kind: "sudo", id: "42" });

    const enc = await encryptPushPayload(plaintext, {
      p256dh: bytesToB64url(uaPubRaw),
      auth: bytesToB64url(authSecret),
    });
    expect(enc.salt).toHaveLength(16);
    expect(enc.ephemeralPublicKey).toHaveLength(65);
    // Ciphertext = plaintext + delimiter + 16-byte GCM tag.
    expect(enc.ciphertext.length).toBe(plaintext.length + 1 + 16);

    // Decrypt exactly as the browser would (RFC 8291 §3).
    const asPublic = await crypto.subtle.importKey(
      "raw",
      enc.ephemeralPublicKey,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const ikm = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "ECDH", public: asPublic } as unknown as SubtleCryptoDeriveKeyAlgorithm,
        uaKeys.privateKey,
        256,
      ),
    );
    const te = new TextEncoder();
    const shared = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
    const info = new Uint8Array([...te.encode("WebPush: info\0"), ...uaPubRaw, ...enc.ephemeralPublicKey]);
    const input = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: authSecret, info }, shared, 256);
    const hkdf = await crypto.subtle.importKey("raw", input, "HKDF", false, ["deriveBits"]);
    const cek = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: enc.salt, info: te.encode("Content-Encoding: aes128gcm\0") }, hkdf, 128);
    const nonce = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: enc.salt, info: te.encode("Content-Encoding: nonce\0") }, hkdf, 96);
    const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
    const record = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, enc.ciphertext),
    );
    expect(record[record.length - 1]).toBe(2);
    expect(new TextDecoder().decode(record.subarray(0, record.length - 1))).toBe(plaintext);
  });

  it("sends blind wakes and prunes dead subscriptions", async () => {
    const hub = nextHub();

    // Real ECDH subscription keys so RFC 8291 encryption runs end-to-end.
    const subKeys = (await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    )) as { publicKey: CryptoKey; privateKey: CryptoKey };
    const subP256dh = bytesToB64url(new Uint8Array((await crypto.subtle.exportKey("raw", subKeys.publicKey)) as ArrayBuffer));
    const subAuth = bytesToB64url(crypto.getRandomValues(new Uint8Array(16)));
    const endpoint = "https://fcm.googleapis.com/fcm/send/xyz";

    const subscribe = await api(`/api/push/subscribe?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ endpoint, p256dh: subP256dh, auth: subAuth }),
    });
    expect(subscribe.status).toBe(200);

    const calls: Array<{
      url: string;
      headers: Headers;
      body: ArrayBuffer;
      redirect: RequestRedirect | undefined;
      signal: AbortSignal | null | undefined;
    }> = [];
    let responseBodiesCanceled = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: (init?.body ?? new ArrayBuffer(0)) as ArrayBuffer,
        redirect: init?.redirect,
        signal: init?.signal,
      });
      return new Response(
        new ReadableStream({ cancel: () => { responseBodiesCanceled++; } }),
        { status: 201 },
      );
    }));
    try {
      const wake = await api(`/api/push/wake?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ kind: "sudo", id: "42" }),
      });
      expect(wake.status).toBe(200);
      expect(wake.body.sent).toBe(1);
      expect(wake.body.removed).toBe(0);
      expect(wake.body.failed).toBe(0);
      expect(calls).toHaveLength(1);
      expect(responseBodiesCanceled).toBe(1);

      expect(calls[0]!.url).toBe(endpoint);
      expect(calls[0]!.redirect).toBe("manual");
      expect(calls[0]!.signal).toBeInstanceOf(AbortSignal);
      const headers = calls[0]!.headers;
      expect(headers.get("TTL")).toBe("30");
      expect(headers.get("Urgency")).toBe("high");
      expect(headers.get("Content-Encoding")).toBe("aes128gcm");
      expect(headers.has("Encryption")).toBe(false);
      expect(headers.has("Crypto-Key")).toBe(false);
      const frame = new Uint8Array(calls[0]!.body);
      expect(new DataView(frame.buffer).getUint32(16)).toBe(4096);
      expect(frame[20]).toBe(65);
      expect(frame[21]).toBe(4);
      expect(headers.get("Authorization")).toMatch(/^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=/);

      // The blind payload never contains commands — only ciphertext leaves.
      const decoded = new TextDecoder().decode(new Uint8Array(calls[0]!.body));
      expect(decoded).not.toContain("sudo");
      expect(decoded).not.toContain("wake");
    } finally {
      vi.unstubAllGlobals();
    }

    // A 410 from the push service prunes the dead subscription.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 410 })));
    try {
      const prune = await api(`/api/push/wake?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ kind: "notification", id: "7" }),
      });
      expect(prune.status).toBe(200);
      expect(prune.body.sent).toBe(0);
      expect(prune.body.removed).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }

    const empty = await api(`/api/push/wake?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({ kind: "notification", id: "8" }),
    });
    expect(empty.body.skipped).toBe("no_subscriptions");
  });

  it("prunes legacy destinations before they can reach fetch", async () => {
    const hub = nextHub();
    const stub = env.USER_HUB.getByName(hub);
    const keys = await validPushSubscriptionKeys();
    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at)
          VALUES (?, ?, ?, ?)`,
        "https://attacker.example/collect",
        keys.p256dh,
        keys.auth,
        Date.now(),
      );
    });

    const outbound = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", outbound);
    try {
      const wake = await api(`/api/push/wake?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ kind: "sudo", id: "legacy" }),
      });
      expect(wake.status).toBe(200);
      expect(wake.body.removed).toBe(1);
      expect(wake.body.skipped).toBe("no_subscriptions");
      expect(outbound).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rate limits repeated wakes inside one hub", async () => {
    const hub = nextHub();
    const keys = await validPushSubscriptionKeys();
    await api(`/api/push/subscribe?hub=${hub}`, {
      method: "POST",
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/fcm/send/rate-limited",
        ...keys,
      }),
    });
    const stub = env.USER_HUB.getByName(hub);
    await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO push_wake_budget (id, window_started_at, wake_count)
          VALUES (1, ?, ?)`,
        Date.now(),
        MAX_PUSH_WAKES_PER_WINDOW,
      );
    });

    const outbound = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", outbound);
    try {
      const wake = await api(`/api/push/wake?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({ kind: "sudo", id: "too-many" }),
      });
      expect(wake.status).toBe(429);
      expect(wake.body.skipped).toBe("rate_limited");
      expect(outbound).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shares a deployment-wide wake budget across hubs", async () => {
    const firstHub = nextHub();
    const secondHub = nextHub();
    const keys = await validPushSubscriptionKeys();
    for (const [hub, device] of [[firstHub, "first"], [secondHub, "second"]] as const) {
      await api(`/api/push/subscribe?hub=${hub}`, {
        method: "POST",
        body: JSON.stringify({
          endpoint: `https://fcm.googleapis.com/fcm/send/global-${device}`,
          ...keys,
        }),
      });
    }

    const limiter = env.PUSH_RATE_LIMIT.getByName("global");
    await runInDurableObject(limiter, async (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO push_wake_budget (id, window_started_at, wake_count)
          VALUES (1, ?, ?)
          ON CONFLICT (id) DO UPDATE SET
            window_started_at = excluded.window_started_at,
            wake_count = excluded.wake_count`,
        Date.now(),
        MAX_GLOBAL_PUSH_WAKES_PER_WINDOW - 1,
      );
    });

    const outbound = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", outbound);
    try {
      const allowed = await api(`/api/push/wake?hub=${firstHub}`, {
        method: "POST",
        body: JSON.stringify({ kind: "notification", id: "last-permit" }),
      });
      expect(allowed.body.sent).toBe(1);

      const blocked = await api(`/api/push/wake?hub=${secondHub}`, {
        method: "POST",
        body: JSON.stringify({ kind: "notification", id: "rotated-hub" }),
      });
      expect(blocked.status).toBe(429);
      expect(blocked.body.skipped).toBe("rate_limited");
      expect(outbound).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      await runInDurableObject(limiter, async (_instance, state) => {
        state.storage.sql.exec("DELETE FROM push_wake_budget WHERE id = 1");
      });
    }
  });
});

describe("ephemeral unkernel edge check (/api/sandbox/check)", () => {
  it("rejects empty, oversized, invalid box_id, and unexpected fields", async () => {
    const empty = await api("/api/sandbox/check", {
      method: "POST",
      body: JSON.stringify({ command: "   " }),
    });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("invalid_command");

    const huge = await api("/api/sandbox/check", {
      method: "POST",
      body: JSON.stringify({ command: "x".repeat(600) }),
    });
    expect(huge.status).toBe(400);
    expect(huge.body.error).toBe("invalid_command");

    const badBox = await api("/api/sandbox/check", {
      method: "POST",
      body: JSON.stringify({ command: "uname -a", box_id: "../etc" }),
    });
    expect(badBox.status).toBe(400);
    expect(badBox.body.error).toBe("invalid_box_id");

    const extra = await api("/api/sandbox/check", {
      method: "POST",
      body: JSON.stringify({ command: "uname -a", token: "evil" }),
    });
    expect(extra.status).toBe(400);
    expect(extra.body.error).toBe("unexpected_field");
  });

  it("returns an isolated dry-check response when UNKERNEL_SANDBOX_URL is unset", async () => {
    const res = await api("/api/sandbox/check", {
      method: "POST",
      body: JSON.stringify({ command: "uname -a", box_id: "edge-check" }),
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.executed).toBe(false);
    expect(res.body.engine).toBe("edge-stub");
    expect(res.body.box_id).toBe("edge-check");
    expect(res.body.exit_code).toBeNull();
    expect(res.body.stdout).toBe("");
  });
});
