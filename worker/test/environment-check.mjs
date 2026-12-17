// Node 24+. No cloud bindings, filesystem persistence, real secrets or network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { environments, initEnvironments } from "../src/environments.ts";

const id = () => crypto.randomUUID();
const source = "a".repeat(64);
const create = () => ({ action: "create", host_id: "A", request_id: id() });
function fixture() {
  const database = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...params) {
      const rows = database.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  };
  sql.exec("CREATE TABLE hosts (host_id TEXT,iroh_node_id TEXT)");
  sql.exec("INSERT INTO hosts VALUES (?,?)", "A", source);
  initEnvironments(sql);
  const calls = [];
  const provider = {
    async fetch(url, init) {
      const body = JSON.parse(init.body);
      calls.push(body);
      return Response.json({
        box_id: body.box_id,
        status: body.action === "destroy" ? "destroyed" : "ready",
        recipient: body.box_id.replaceAll("-", "").repeat(2),
      });
    },
  };
  const call = async (body, status = 200) => {
    const response = await environments(sql, provider, body);
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  return { sql, provider, calls, call };
}
test("private service required, idempotent creation, account isolation, independent attach, resume and destruction", async () => {
  const { call, sql, calls } = fixture();
  assert.equal((await environments(sql, undefined, create())).status, 503);
  const first = create();
  const { box: a } = await call(first);
  const { box: b } = await call(create());
  assert.notEqual(a.box_id, b.box_id);
  assert.deepEqual((await call(first)).box, a);
  assert.equal(calls.length, 2);
  assert.equal((await call({ action: "list" })).boxes.length, 2);
  await fixture().call({ action: "resume", box_id: a.box_id }, 404);
  await call({ action: "destroy", box_id: a.box_id });
  await call({ action: "destroy", box_id: a.box_id });
  await call(first, 410);
  await call({ action: "attach", box_id: a.box_id }, 410);
  await call({ action: "resume", box_id: b.box_id });
  await call({ action: "attach", box_id: b.box_id });
  assert.deepEqual((await call({ action: "list" })).boxes, [b]);
});
test("capacity is bounded and released on disposal", async () => {
  const { call } = fixture();
  const { capacity } = await call({ action: "list" });
  const { box } = await call(create());
  for (let i = 1; i < capacity; i++) await call(create());
  await call(create(), 429);
  await call({ action: "destroy", box_id: box.box_id });
  await call(create());
});
for (const operation of ["file-read", "secret-use"]) {
  test(operation + " is scoped by endpoint, environment, resource and expiry", async () => {
    const { call, sql, calls } = fixture();
    const { box: a } = await call(create());
    const { box: b } = await call(create());
    const grant = {
      box_id: a.box_id,
      operation,
      grant_id: id(),
      resource_id: id(),
      source,
      recipient: a.recipient,
    };
    const issue = { ...grant, action: "grant", expires: Date.now() + 60000 };
    const check = { ...grant, action: "check" };
    await call({ ...issue, plaintext: "synthetic" }, 400);
    await call({ ...issue, operation: "file-write" }, 400);
    await call(issue);
    await call(check);
    await call({ ...check, box_id: b.box_id, recipient: b.recipient }, 403);
    await call({ ...check, recipient: b.recipient }, 403);
    await call({ ...check, resource_id: id() }, 403);
    await call({ ...check, source: "f".repeat(64) }, 403);
    if (operation === "file-read") {
      const receipt = await call({ ...grant, action: "receipt" });
      assert.equal(receipt.grant.received, 1);
    }
    await call({ action: "revoke", box_id: a.box_id, grant_id: grant.grant_id });
    await call(check, 403);
    await call(issue, 403);
    const rotated = { ...issue, resource_id: id(), grant_id: id() };
    await call(rotated);
    const next = { ...check, resource_id: rotated.resource_id, grant_id: rotated.grant_id };
    await call(next);
    sql.exec("UPDATE environment_grants SET expires = 0 WHERE grant_id=?", rotated.grant_id);
    await call(next, 403);
    await call({ action: "destroy", box_id: a.box_id });
    await call(next, 410);
    assert.ok(!JSON.stringify(calls).includes(grant.resource_id));
  });
}
test("destruction immediately blocks grants, even while provider is unavailable", async () => {
  const { call, provider } = fixture();
  const { box } = await call(create());
  provider.fetch = async () => Response.error();
  await call({ action: "destroy", box_id: box.box_id }, 502);
  await call({ action: "grants", box_id: box.box_id }, 403);
  await call({ action: "attach", box_id: box.box_id }, 409);
});
test("a late create response cannot bring a destroyed instance back", async () => {
  const { call, provider } = fixture();
  const original = provider.fetch;
  let finish;
  provider.fetch = async (url, init) =>
    new Promise((resolve) => {
      finish = () => resolve(original(url, init));
    });
  const pending = call(create(), 409);
  const {
    boxes: [box],
  } = await call({ action: "list" });
  assert.equal(box.status, "creating");
  provider.fetch = original;
  await call({ action: "destroy", box_id: box.box_id });
  finish();
  await pending;
  assert.deepEqual((await call({ action: "list" })).boxes, []);
});
test("HTTP owner routing rejects phone tokens, unauthenticated callers and caller-selected hubs", async (t) => {
  const { registerHooks } = await import("node:module");
  const { timingSafeEqual } = await import("node:crypto");
  // Node lacks the Workers-specific import and WebCrypto extension.
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "cloudflare:workers")
        return { shortCircuit: true, url: "data:text/javascript,export class DurableObject {}" };
      return next(specifier, context);
    },
  });
  const worker = await import("../src/index.ts").finally(() => hooks.deregister());
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { configurable: true, value: timingSafeEqual });
  t.after(() => delete crypto.subtle.timingSafeEqual);
  const seen = [];
  const host = id(),
    phone = id();
  const env = {
    SUDO_TOUCH_HOST_TOKEN: JSON.stringify({ synthetic: host }),
    SUDO_TOUCH_PHONE_TOKEN: JSON.stringify({ synthetic: phone }),
    USER_HUB: {
      getByName(name) {
        seen.push(name);
        return { environmentRequest: async () => Response.json({ boxes: [] }) };
      },
    },
  };
  const send = (token) =>
    new Request("https://worker.invalid/api/environments", {
      method: "POST",
      headers: token ? { Authorization: "Bearer " + token } : {},
      body: JSON.stringify({ action: "list" }),
    });
  for (const token of [undefined, id(), phone]) {
    assert.equal((await worker.default.fetch(send(token), env, {})).status, 401);
  }
  const selection = send(host);
  const query = new Request(selection.url + "?hub=second", selection);
  assert.equal((await worker.default.fetch(query, env, {})).status, 401);
  assert.equal((await worker.default.fetch(send(host), env, {})).status, 200);
  assert.deepEqual(seen, ["synthetic"]);
});
