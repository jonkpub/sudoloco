import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import kernel from "./unkernel.wasm";
import {
  previousScopes,
  currentGrant,
  verifyGrant,
  TICKET_MS,
} from "../src/machine-grant.mjs";
import { createSession } from "./vm-bundle.mjs";

const incoming = new Map([
  ["attach", ["terminal.read"]],
  ["detach", ["terminal.read"]],
  ["new", ["terminal.spawn", "terminal.control"]],
  ["control", ["terminal.input", "terminal.control"]],
  ["release", ["terminal.input"]],
  ["input", ["terminal.input"]],
  ["resize", ["terminal.resize"]],
  ["list", ["filesystem.list"]],
  ["read", ["filesystem.read"]],
]);
const outgoing = new Map([
  ["ready", null],
  ["pong", null],
  ["error", null],
  ["terminals", "terminal.read"],
  ["output", "terminal.read"],
  ["files", "filesystem.list"],
  ["file", "filesystem.read"],
]);
const origins = new Set([
  "https://sudoloco-mesh-preview.newbpwn.workers.dev",
  "https://sudoloco-mesh-volumes-preview.newbpwn.workers.dev",
]);
const utf8 = new TextEncoder();
const encode = (data) =>
  btoa(String.fromCharCode(...new Uint8Array(data)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const decode = (s) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
const random = () => encode(crypto.getRandomValues(new Uint8Array(24)));
const digest = async (s) =>
  encode(await crypto.subtle.digest("SHA-256", utf8.encode(s)));
const answer = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const deny = () => answer({ error: "Pairing unavailable or expired" }, 403);
const deviceKey = (s) =>
  crypto.subtle.importKey(
    "raw",
    decode(s),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
const DEVICE_MS = 12 * 3600000;
const INVITE_MS = 10 * 60000;

export async function route(req, env) {
  const url = new URL(req.url),
    origin = req.headers.get("Origin");
  const owner =
    env.VOLUME_TEST_KEY &&
    req.headers.get("Authorization") === "Bearer " + env.VOLUME_TEST_KEY;
  if (origin && !origins.has(origin)) return deny();
  const client = async () => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204 });
    if (
      req.method === "GET" &&
      url.pathname === "/v2/socket" &&
      req.headers.get("Upgrade")?.toLowerCase() === "websocket" &&
      origins.has(origin)
    ) {
      const proto = req.headers.get("Sec-WebSocket-Protocol") || "";
      const match =
        /^sudoloco-v2,\s*(session|device)\.([a-f0-9]{32})\.([\w-]{32})$/.exec(
          proto,
        );
      if (
        !match ||
        (match[1] === "device" &&
          origin !== "https://sudoloco-mesh-preview.newbpwn.workers.dev")
      )
        return deny();
      return env.MACHINES.getByName(
        (match[1] === "device" ? "device:" : "") + match[2],
      ).fetch("https://internal/socket", {
        headers: {
          Upgrade: "websocket",
          "X-Ticket": match[3],
          "Sec-WebSocket-Protocol": "sudoloco-v2",
        },
      });
    }
    if (
      req.method !== "POST" ||
      Number(
        req.headers.get("content-length") ??
          (url.pathname === "/v2/invite" ? 0 : 9999),
      ) > 2048
    )
      return deny();
    if (url.pathname === "/v2/invite" && owner) {
      const machine = crypto.randomUUID().replaceAll("-", "");
      const secret = random();
      const expiresAt = Date.now() + INVITE_MS;
      await env.MACHINES.getByName(machine).issue({
        machine,
        secretHash: await digest(secret),
        expiresAt,
      });
      return answer({ machine, code: machine + "." + secret, expiresAt });
    }
    const body = await req.json().catch(() => null);
    const machine = body?.code?.split?.(".")[0] ?? body?.machine;
    if (typeof machine !== "string" || !/^[a-f0-9]{32}$/.test(machine))
      return deny();
    const host = env.MACHINES.getByName(machine);
    if (url.pathname === "/v2/revoke" && owner) {
      await host.revoke();
      return answer({ revoked: true });
    }
    if (
      url.pathname === "/v2/pair" &&
      typeof body.code === "string" &&
      /^[a-f0-9]{32}\.[\w-]{32}$/.test(body.code) &&
      typeof body.publicKey === "string" &&
      /^[\w-]{87}$/.test(body.publicKey)
    ) {
      const result = await host.pair(
        await digest(body.code.slice(33)),
        body.publicKey,
      );
      return result ? answer(result) : deny();
    }
    if (
      url.pathname === "/v2/open" &&
      typeof body.signature === "string" &&
      /^[\w-]{86}$/.test(body.signature) &&
      typeof body.nonce === "string" &&
      /^[\w-]{32}$/.test(body.nonce) &&
      Number.isSafeInteger(body.time)
    ) {
      const result = await host.openTicket(body);
      return result ? answer(result) : deny();
    }
    return deny();
  };
  const response = await client();
  if (!origin || response.status === 101) return response;
  const out = new Response(response.body, response);
  out.headers.set("Access-Control-Allow-Origin", origin);
  out.headers.set("Vary", "Origin");
  out.headers.set("Access-Control-Allow-Headers", "Content-Type");
  out.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  return out;
}

export class Machine extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS enrollment (id INTEGER PRIMARY KEY, machine TEXT, invitation TEXT, device TEXT, expires INTEGER)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS used (nonce TEXT PRIMARY KEY, until INTEGER)",
    );
    this.tail = Promise.resolve();
    this.peers = new Map();
    this.tickets = new Map();
  }
  record() {
    return this.sql.exec("SELECT * FROM enrollment WHERE id=1").toArray()[0];
  }
  // Verify again in the enforcing DO. Atomically consume an RPC once, before
  // any await. Retain these nonces across revoke and process restarts.
  async exchange(grant) {
    const machine = grant?.machine;
    if (!(await verifyGrant(this.env.MACHINE_LINK, machine, grant)))
      return null;
    if (!this.env.MACHINES.idFromName("device:" + machine).equals(this.ctx.id))
      return null;
    const now = Date.now();
    if (!currentGrant(grant, machine, now)) return null;
    this.sql.exec("DELETE FROM used WHERE until<=?", now);
    if (
      !this.sql.exec(
        "INSERT OR IGNORE INTO used VALUES(?,?)",
        grant.nonce,
        grant.issuedAt + TICKET_MS,
      ).rowsWritten
    )
      return null;
    if (grant.action === "close") {
      this.revoke();
      return { ok: true };
    }
    const row = this.record();
    const identity = "workspace:" + grant.subject;
    // Older workspace rows can be bound by the first authenticated grant
    // for that same DO. P-256-only machine records have a separate namespace.
    if (
      row &&
      (row.machine !== machine ||
        (row.device !== "workspace" && row.device !== identity))
    )
      return null;
    if (row && row.expires <= now) this.revoke();
    const deadline = Math.max(grant.expiresAt, row?.expires ?? 0);
    this.sql.exec(
      "INSERT OR REPLACE INTO enrollment VALUES(1,?,NULL,?,?)",
      machine,
      identity,
      deadline,
    );
    const result = this.newTicket(grant);
    await this.ctx.storage.setAlarm(deadline);
    return result;
  }
  newTicket({ machine, expiresAt, scopes, session }) {
    const now = Date.now();
    for (const [key, item] of this.tickets)
      if (item.until <= now) this.tickets.delete(key);
    if (this.tickets.size >= 8 || expiresAt <= now) return null;
    const ticket = random();
    this.tickets.set(ticket, {
      machine,
      expiresAt,
      session,
      scopes: [...scopes],
      until: Math.min(now + TICKET_MS, expiresAt),
    });
    return { machine, expiresAt, ticket };
  }
  async issue({ machine, secretHash, expiresAt }) {
    this.sql.exec(
      "INSERT INTO enrollment VALUES(1,?,?,NULL,?)",
      machine,
      secretHash,
      expiresAt,
    );
    await this.ctx.storage.setAlarm(expiresAt);
  }
  async pair(secretHash, raw) {
    try {
      await deviceKey(raw);
    } catch {
      return null;
    }
    const expiresAt = Date.now() + DEVICE_MS;
    const row = this.sql
      .exec(
        "UPDATE enrollment SET device=?,invitation=NULL,expires=? WHERE id=1 AND invitation=? AND device IS NULL AND expires>? RETURNING machine",
        raw,
        expiresAt,
        secretHash,
        Date.now(),
      )
      .toArray()[0];
    if (!row) return null;
    await this.ctx.storage.setAlarm(expiresAt);
    return { machine: row.machine, expiresAt };
  }
  async openTicket({ machine, signature, time, nonce }) {
    const row = this.record();
    if (
      !row?.device ||
      row.machine !== machine ||
      row.expires <= Date.now() ||
      Math.abs(time - Date.now()) > 60000
    )
      return null;
    const session = await digest(row.device);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      await deviceKey(row.device),
      decode(signature),
      utf8.encode(JSON.stringify(["sl-machine-v2", machine, time, nonce])),
    );
    if (
      !ok ||
      this.record()?.device !== row.device ||
      row.expires <= Date.now()
    )
      return null;
    this.sql.exec("DELETE FROM used WHERE until<?", Date.now());
    if (
      !this.sql.exec(
        "INSERT OR IGNORE INTO used VALUES(?,?)",
        nonce,
        time + 61000,
      ).rowsWritten
    )
      return null;
    return this.newTicket({
      machine,
      expiresAt: row.expires,
      scopes: previousScopes,
      session,
    });
  }
  async alarm() {
    const row = this.record();
    if (row && row.expires > Date.now())
      return this.ctx.storage.setAlarm(row.expires);
    this.revoke();
  }
  revoke() {
    this.sql.exec("DELETE FROM enrollment");
    this.tickets.clear();
    // Invalidate all callbacks before detach can publish state to another peer.
    const peers = [...this.peers.values()];
    this.peers.clear();
    for (const peer of peers) peer.close(4003, "Expired or revoked");
    this.shutdown();
  }
  shutdown() {
    clearTimeout(this.cleanup);
    this.boot = null;
    this.session?.stop();
    this.session = null;
  }
  async start(peer, ticket, id) {
    if (this.session?.stopped) throw Error("Guest stopped");
    if (!this.session) {
      const boot = (this.boot = crypto.randomUUID());
      const session = await createSession(kernel, peer);
      if (this.boot !== boot || !peer.allows("machine.boot")) {
        session.stop();
        return;
      }
      this.session = session;
    }
    if (!peer.allows("machine.boot")) return;
    peer.started = true;
    peer.send({
      type: "ready",
      machine: ticket.machine,
      boot: this.boot,
      scopes: ticket.scopes,
      expiresAt: ticket.expiresAt,
    });
    await this.session.attach(peer, id);
  }
  async fetch(req) {
    const token = req.headers.get("X-Ticket");
    const ticket = this.tickets.get(token);
    const row = this.record();
    const now = Date.now();
    if (
      !ticket ||
      ticket.until <= now ||
      !row?.device ||
      row.expires < ticket.expiresAt ||
      row.machine !== ticket.machine ||
      req.headers.get("Upgrade")?.toLowerCase() !== "websocket"
    )
      return deny();
    this.tickets.delete(token);
    if (this.peers.size >= 4) return deny();
    const [client, socket] = Object.values(new WebSocketPair());
    socket.accept();
    clearTimeout(this.cleanup);
    const live = () =>
      this.peers.get(socket) === peer &&
      socket.readyState === 1 &&
      Date.now() < ticket.expiresAt;
    let queued = 0,
      deadline,
      detached = false;
    const peer = {
      sessionId: ticket.session,
      started: false,
      allows: (op) =>
        live() && (op === "machine.boot" || ticket.scopes.includes(op)),
      send: (event) => {
        if (!live() || !peer.started) return;
        const scope = outgoing.get(event.type);
        if (scope === undefined || (scope && !peer.allows(scope))) return;
        socket.send(JSON.stringify(event));
      },
      close: (code, reason) => {
        if (detached) return;
        detached = true;
        clearTimeout(deadline);
        this.peers.delete(socket);
        this.session?.detach(peer);
        if (code && socket.readyState === 1) socket.close(code, reason);
        if (!this.peers.size) {
          clearTimeout(this.cleanup);
          this.cleanup = setTimeout(() => {
            if (!this.peers.size) this.shutdown();
          }, 90000);
        }
      },
    };
    this.peers.set(socket, peer);
    deadline = setTimeout(
      () => peer.close(4003, "Expired"),
      ticket.expiresAt - now,
    );
    socket.addEventListener("close", () => peer.close());
    socket.addEventListener("error", () => peer.close());
    socket.addEventListener("message", ({ data }) => {
      if (!live()) return;
      if (typeof data !== "string" || data.length > 16384 || ++queued > 64) {
        peer.close(1008, "Input limit");
        return;
      }
      this.tail = this.tail
        .then(async () => {
          if (!live()) return;
          const msg = JSON.parse(data);
          if (msg?.type === "start" && !peer.started)
            return this.start(peer, ticket, msg.id);
          if (!peer.started) return;
          if (msg?.type === "ping") return peer.send({ type: "pong" });
          const scopes = incoming.get(msg?.type);
          if (!scopes || !scopes.every(peer.allows)) {
            peer.send({ type: "error", message: "Operation not authorized." });
            return;
          }
          await this.session.handle(msg, peer);
        })
        .catch(() => {
          if (!live()) return;
          peer.send({
            type: "error",
            message: "Machine session failed. Reconnect.",
          });
          peer.close(1011, "Session stopped");
          if (this.session?.stopped) {
            for (const other of this.peers.values())
              other.close(1011, "Guest stopped");
            this.shutdown();
          }
        })
        .finally(() => queued--);
    });
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "sudoloco-v2" },
    });
  }
}

// No public route can issue a passkey lease. The coordinator sends a MAC,
// never the service secret. The host verifies the signed body in Machine.
export class DeviceService extends WorkerEntrypoint {
  async exchange(grant, legacyMachine, legacyAction) {
    // During rolling upgrades, the previous coordinator can still revoke an
    // old session over its private service binding. It cannot attach.
    if (
      legacyAction === "close" &&
      typeof grant === "string" &&
      this.env.MACHINE_LINK &&
      grant === this.env.MACHINE_LINK &&
      typeof legacyMachine === "string" &&
      /^[a-f0-9]{32}$/.test(legacyMachine)
    ) {
      await this.env.MACHINES.getByName("device:" + legacyMachine).revoke();
      return { ok: true };
    }
    if (!currentGrant(grant, grant?.machine)) return null;
    return this.env.MACHINES.getByName("device:" + grant.machine).exchange(
      grant,
    );
  }
}
