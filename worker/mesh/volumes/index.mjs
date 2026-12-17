import { route } from "./pairing.mjs";
export { Machine, DeviceService } from "./pairing.mjs";
import { exchange } from "./peer.mjs";
import kernel from "./unkernel.wasm";
import { boot, machineProof } from "./vm-bundle.mjs";
import { DurableObject } from "cloudflare:workers";

// Private feasibility harness. The two hosts receive only fixed volume names
// and operations. Only synthetic text is accepted.
export class Volume extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS pages (slot INTEGER PRIMARY KEY, revision INTEGER, value TEXT)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS mounts (host TEXT PRIMARY KEY, expires INTEGER)",
    );
    this.instance = crypto.randomUUID();
  }
  attach(host, expires) {
    this.sql.exec("INSERT OR IGNORE INTO mounts VALUES (?,?)", host, expires);
  }
  access(host, revision, value) {
    return this.ctx.storage.transactionSync(() => {
      const lease = this.sql
        .exec("SELECT expires FROM mounts WHERE host=?", host)
        .toArray()[0];
      if (!lease || lease.expires <= Date.now()) return { status: "denied" };
      const old = this.sql
        .exec("SELECT revision,value FROM pages WHERE slot=0")
        .toArray()[0] ?? { revision: 0, value: "" };
      if (value === undefined)
        return { status: "read", ...old, instance: this.instance };
      if (old.revision !== revision)
        return { status: "conflict", revision: old.revision };
      if (!/^[a-zA-Z0-9._-]{1,256}$/.test(value)) throw Error("invalid sample");
      this.sql.exec(
        "INSERT OR REPLACE INTO pages VALUES(0,?,?)",
        revision + 1,
        value,
      );
      return { status: "committed", revision: revision + 1 };
    });
  }
  signal(host, side, id) {
    if (this.access(host).status !== "read") throw Error("No lease");
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS pins (side INTEGER PRIMARY KEY,id TEXT UNIQUE)",
    );
    this.sql.exec("INSERT OR IGNORE INTO pins VALUES (?,?)", side, id);
    return (
      this.sql.exec("SELECT id FROM pins WHERE side=?", 1 - side).toArray()[0]
        ?.id ?? null
    );
  }
  arrive(host) {
    const current = this.access(host);
    if (current.status !== "read") throw Error("Detached");
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS arrivals (host TEXT PRIMARY KEY)",
    );
    this.sql.exec("INSERT OR IGNORE INTO arrivals VALUES (?)", host);
    return this.sql.exec("SELECT count(*) AS n FROM arrivals").one().n;
  }
  detach(host) {
    this.sql.exec("UPDATE mounts SET expires=0 WHERE host=?", host);
  }
}
export class TaskHost extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.instance = crypto.randomUUID();
  }
  async mount(shared, own, until) {
    const id = this.ctx.id.toString();
    if (!(await this.ctx.storage.get("volumes")))
      await this.ctx.storage.put("volumes", { shared, own });
    await Promise.all(
      [shared, own].map((v) => this.env.VOLUMES.getByName(v).attach(id, until)),
    );
    return this.info();
  }
  info() {
    return {
      id: this.ctx.id.toString(),
      instance: this.instance,
      jspi:
        typeof WebAssembly.Suspending === "function" &&
        typeof WebAssembly.promising === "function",
      dynamicWasm: (() => {
        try {
          new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
          return true;
        } catch {
          return false;
        }
      })(),
      webSocket: typeof WebSocket === "function",
    };
  }
  async machine() {
    try {
      return await machineProof(kernel);
    } catch (err) {
      return {
        error: String(err).slice(0, 250),
        where: String(err.stack).split("\n").slice(1, 3),
      };
    }
  }
  async peer(side) {
    return exchange(this, side);
  }
  async overlap() {
    const volumes = await this.ctx.storage.get("volumes");
    if (!volumes) throw Error("No mounts");
    const guest = await boot(kernel, (slot) => this.page(slot));
    const shared = this.env.VOLUMES.getByName(volumes.shared);
    try {
      const initial = await guest.read("shared");
      const own = await guest.read("own");
      // A one-shot rendezvous. Guests must both mount and read before either can write.
      let ready = false;
      for (let n = 0; n < 12; n++) {
        if ((await shared.arrive(this.ctx.id.toString())) === 2) {
          ready = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      if (!ready) throw Error("Peer unavailable");
      const proposed = await guest.propose();
      const result = await this.page("shared", 1, proposed);
      return {
        os: guest.os,
        host: this.ctx.id.toString(),
        initial,
        own,
        proposed,
        result,
        final: await guest.read("shared"),
      };
    } finally {
      guest.stop();
    }
  }
  async linux() {
    let guest;
    try {
      guest = await boot(kernel, (slot) => this.page(slot));
      return {
        os: guest.os,
        shared: await guest.read("shared"),
        own: await guest.read("own"),
        host: this.ctx.id.toString(),
      };
    } catch (e) {
      return {
        failure: String(e.message).slice(0, 240),
        where: String(e.stack).split("\n")[1],
      };
    } finally {
      guest?.stop();
    }
  }
  async page(slot, revision, value) {
    const volumes = await this.ctx.storage.get("volumes");
    if (!volumes || !["shared", "own"].includes(slot))
      return { status: "denied" };
    return this.env.VOLUMES.getByName(volumes[slot]).access(
      this.ctx.id.toString(),
      revision,
      value,
    );
  }
}
export default {
  async fetch(req, env) {
    if (new URL(req.url).pathname.startsWith("/v2/")) return route(req, env);
    if (
      !env.VOLUME_TEST_KEY ||
      req.headers.get("Authorization") !== "Bearer " + env.VOLUME_TEST_KEY
    )
      return new Response(null, { status: 401 });
    if (
      req.method !== "POST" ||
      !(Number(req.headers.get("content-length")) <= 1024)
    )
      return new Response(null, { status: 400 });
    const { run, op, host, slot, revision, value } = await req.json();
    if (typeof run !== "string" || !/^vol-[0-9a-f]{24}$/.test(run))
      return new Response(null, { status: 400 });
    const hosts = ["a", "b"].map((k) => env.HOSTS.getByName(run + "-" + k));
    const shared = run + "-shared";
    const json = (x) =>
      Response.json(x, { headers: { "Cache-Control": "no-store" } });
    if (op === "machine") return json(await hosts[0].machine());
    if (op === "peer")
      return json(await Promise.all(hosts.map((h, i) => h.peer(i))));
    if (op === "overlap")
      return json(await Promise.all(hosts.map((h) => h.overlap())));
    if (op === "linux" && [0, 1].includes(host))
      return json(await hosts[host].linux());
    if (op === "mount")
      return json(
        await Promise.all(
          hosts.map((h, i) =>
            h.mount(shared, run + "-" + i, Date.now() + 1800000),
          ),
        ),
      );
    if (op === "info")
      return json(await Promise.all(hosts.map((h) => h.info())));
    if (op === "read")
      return json(await Promise.all(hosts.map((h) => h.page(slot))));
    if (
      op === "write" &&
      [0, 1].includes(host) &&
      Number.isSafeInteger(revision) &&
      typeof value === "string"
    )
      return json(await hosts[host].page(slot, revision, value));
    if (op === "race" && Number.isSafeInteger(revision))
      return json(
        await Promise.all(
          hosts.map((h, i) => h.page("shared", revision, "writer-" + i)),
        ),
      );
    if (op === "detach" && [0, 1].includes(host)) {
      await env.VOLUMES.getByName(shared).detach(
        env.HOSTS.idFromName(run + "-" + ["a", "b"][host]).toString(),
      );
      return json({ detached: true });
    }
    return new Response(null, { status: 400 });
  },
};
