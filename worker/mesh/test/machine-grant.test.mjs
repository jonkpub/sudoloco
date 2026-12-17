// Exercise the deployed Machine, SQLite, RPC and WebSocket code in local workerd.
// By default the guest deliberately overshares so we can test the host filter.
// Set REAL_GUEST=1 after building volumes/ to exercise the actual Unkernel VM.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import {
  issueGrant,
  verifyGrant,
  previousScopes,
  deviceScopes,
} from "../src/machine-grant.mjs";
const key = randomBytes(32).toString("hex");
const machine = randomBytes(16).toString("hex");
const subject = randomBytes(32).toString("hex");
const session = randomBytes(32).toString("hex");
const origin = "https://sudoloco-mesh-preview.newbpwn.workers.dev";
const grant = (scopes = previousScopes, ms = 60000) =>
  issueGrant(key, machine, {
    scopes,
    expiresAt: Date.now() + ms,
    subject,
    session,
  });
const real = process.env.REAL_GUEST === "1";
const root = fileURLToPath(new URL("../", import.meta.url));

test("reject wrong audience, changed principal, scope, session, expiry or signature", async () => {
  const g = await grant();
  assert.equal(await verifyGrant(key, machine, g), true);
  for (const diff of [
    { machine: "0".repeat(32) },
    { subject: "f".repeat(64) },
    { session: "f".repeat(64) },
    { scopes: deviceScopes },
    { action: "close" },
    { expiresAt: Date.now() - 1 },
    { expiresAt: g.expiresAt + 1000 },
    { nonce: "0".repeat(32) },
    { issuedAt: Date.now() - 16000 },
    { signature: "0".repeat(64) },
  ])
    assert.equal(await verifyGrant(key, machine, { ...g, ...diff }), false);
  assert.equal(await verifyGrant(key, "f".repeat(32), g), false);
  assert.equal(await verifyGrant("other".repeat(8), machine, g), false);
  assert.equal(await issueGrant(undefined, machine), null);
});

const guest = `
export async function createSession(kernel, first) {
 if(!first.allows("machine.boot")) throw Error();
 const peers=new Set();
 function broadcast(){
  for(const peer of peers) {
   for(const type of ["output","terminals","file","files","secret"]) peer.send({type,data:"test"});
  }
 }
 return {
  stop(){peers.clear()},
  attach(peer){peers.add(peer);broadcast()},
  detach(peer){peers.delete(peer);broadcast()},
  handle(m,peer){broadcast()},
 };
}
`;
const harness = `
import { route } from "./volumes/pairing.mjs";
export { Machine, DeviceService } from "./volumes/pairing.mjs";
export default {
 async fetch(request,env) {
   if(request.method === "POST") {
    return Response.json(await env.HOST.exchange(await request.json()));
   }
   return route(request,env);
 }
};
`;
async function local(t) {
  const mod = (path, contents, type = "ESModule") => ({
    path: root + path,
    type,
    contents: contents ?? readFileSync(root + path),
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "local-test",
          modulesRoot: root,
          compatibilityDate: "2026-06-01",
          modules: [
            mod("local.mjs", harness),
            mod("volumes/pairing.mjs"),
            mod("src/crypto.mjs"),
            mod("src/machine-grant.mjs"),
            mod("volumes/vm-bundle.mjs", real ? null : guest),
            mod(
              "volumes/unkernel.wasm",
              real ? null : Buffer.from("0061736d01000000", "hex"),
              "CompiledWasm",
            ),
          ],
          bindings: { MACHINE_LINK: key },
          serviceBindings: {
            HOST: { name: "local-test", entrypoint: "DeviceService" },
          },
          durableObjects: {
            MACHINES: { className: "Machine", useSQLite: true },
          },
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const exchange = async (g) =>
    (
      await mf.dispatchFetch("http://localhost/", {
        method: "POST",
        body: JSON.stringify(g),
      })
    ).json();
  const upgrade = async (ticket) =>
    mf.dispatchFetch("http://localhost/v2/socket", {
      headers: {
        Upgrade: "websocket",
        Origin: origin,
        "Sec-WebSocket-Protocol":
          "sudoloco-v2, device." + machine + "." + ticket,
      },
    });
  async function attach(g) {
    const { ticket } = await exchange(g);
    const response = await upgrade(ticket);
    assert.equal(response.status, 101);
    const socket = response.webSocket;
    const received = [];
    const send = (type, args = {}) =>
      socket.send(JSON.stringify({ type, ...args }));
    const until = async (predicate) => {
      for (let i = 0; i < 300; i++) {
        if (predicate(received)) return;
        await wait(10);
      }
      assert.fail(
        "Missing event. Received " + received.map((m) => m.type).join(","),
      );
    };
    socket.addEventListener("message", (e) =>
      received.push(JSON.parse(e.data)),
    );
    const closed = new Promise((resolve) =>
      socket.addEventListener("close", (e) => {
        socket.close(e.code);
        resolve(e.code);
      }),
    );
    socket.accept();
    send("start");
    await until((list) => list[0]?.type === "ready");
    assert.deepEqual(received[0].scopes, g.scopes);
    return { ticket, received, send, until, closed };
  }
  return { exchange, attach, upgrade };
}
test(
  "Machine consumes once, filters each viewer, and closes on expiry and revoke",
  { timeout: 25000 },
  async (t) => {
    const { exchange, attach, upgrade } = await local(t);
    const first = await grant([
      "terminal.read",
      "terminal.input",
      "terminal.spawn",
    ]);
    assert.equal(await exchange({ ...first, scopes: deviceScopes }), null);
    const writer = await attach(first);
    assert.equal(await exchange(first), null);
    assert.equal((await upgrade(writer.ticket)).status, 403);
    const files = await attach(
      await grant(["filesystem.list", "filesystem.read"]),
    );
    const observer = await attach(await grant(["terminal.read"]));
    assert.equal(writer.received[0].boot, files.received[0].boot);
    assert.equal(writer.received[0].boot, observer.received[0].boot);
    const denied = async (viewer, type) => {
      const prior = viewer.received.length;
      viewer.send(type);
      await viewer.until((list) =>
        list
          .slice(prior)
          .some(
            (m) =>
              m.type === "error" && m.message === "Operation not authorized.",
          ),
      );
    };
    for (const kind of [
      "new",
      "control",
      "resize",
      "read",
      "list",
      "unknown",
      "constructor",
    ])
      await denied(writer, kind);
    for (const kind of ["input", "attach", "control", "resize", "__proto__"])
      await denied(files, kind);
    for (const kind of ["input", "read", "new", "control"])
      await denied(observer, kind);
    if (real) {
      await writer.until((list) =>
        list.some((m) => m.type === "output" && m.data.includes("#")),
      );
      const { id } = writer.received.find((m) => m.type === "terminals");
      writer.send("input", {
        id,
        data: "echo $((521+78)) > ~/Desktop/proof && cat ~/Desktop/proof\r",
      });
      await observer.until((list) =>
        list.some((m) => m.type === "output" && m.data.includes("599")),
      );
      files.send("list", { path: "/root/Desktop" });
      await files.until((list) =>
        list.some(
          (m) =>
            m.type === "files" && m.entries.some((e) => e.name === "proof"),
        ),
      );
      files.send("read", { path: "/root/Desktop/proof" });
      await files.until((list) =>
        list.some((m) => m.type === "file" && m.data.trim() === "599"),
      );
    } else {
      assert.ok(files.received.some((m) => m.type === "files"));
      assert.ok(observer.received.some((m) => m.type === "output"));
    }
    for (const v of [writer, observer])
      assert.ok(
        !v.received.some((m) => ["file", "files", "secret"].includes(m.type)),
      );
    assert.ok(
      !files.received.some((m) =>
        ["output", "terminals", "secret"].includes(m.type),
      ),
    );
    const last = await attach(await grant(["terminal.read"], 700));
    assert.equal(
      (await upgrade((await exchange(await grant())).ticket)).status,
      403,
    );
    assert.equal(await last.closed, 4003);
    const count = last.received.length;
    files.send("list", { path: "/root/Desktop" });
    writer.send("ping");
    await writer.until((list) => list.some((m) => m.type === "pong"));
    assert.equal(last.received.length, count);
    const pending = await exchange(await grant());
    const close = await issueGrant(key, machine);
    assert.deepEqual(await exchange(close), { ok: true });
    assert.equal(await exchange(close), null);
    assert.equal((await upgrade(pending.ticket)).status, 403);
    assert.equal(await exchange(first), null);
    for (const v of [writer, observer, files])
      assert.equal(await v.closed, 4003);
  },
);
