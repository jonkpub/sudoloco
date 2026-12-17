// Exercise the private registry reply directly. The Worker strips machine IDs
// from logout, removal and revocation replies. No host or provider is contacted.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  generateKeyPairSync,
  randomBytes,
  createHash,
  sign,
} from "node:crypto";
import { reviewAuth } from "../src/passkeys.mjs";

const origin = "https://preview.invalid";
const sha = (value) => createHash("sha256").update(value).digest();
function registry(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const ctx = {
    storage: {
      sql: {
        exec(statement, ...args) {
          const query = db.prepare(statement);
          if (statement.startsWith("SELECT"))
            return { toArray: () => query.all(...args) };
          return { rowsWritten: query.run(...args).changes };
        },
      },
      transactionSync(run) {
        db.exec("BEGIN");
        try {
          const result = run();
          db.exec("COMMIT");
          return result;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      },
    },
  };
  const call = async (
    action,
    data = {},
    session,
    status = 200,
    site = origin,
  ) => {
    const result = await reviewAuth(ctx, {
      action,
      data,
      session,
      origin: site,
      path: "/v1/passkeys/" + action,
    });
    if (status === null) return result.status ?? 200;
    assert.equal(
      result.status ?? 200,
      status,
      action + " " + (result.error ?? "success"),
    );
    return result.data;
  };
  const device = () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const credentialId = randomBytes(32).toString("base64");
    const publicKeyB64 = pair.publicKey
      .export({ type: "spki", format: "der" })
      .subarray(-64)
      .toString("base64");
    const enroll = (code, status, site) =>
      call("enroll", { credentialId, publicKeyB64, code }, null, status, site);
    const proof = async (body, session) => {
      const params = body ? { path: "/v1/passkeys/machine-control", body } : {};
      const { challengeB64 } = await call(
        "challenge",
        { credentialId, ...params },
        session,
      );
      const client = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge: Buffer.from(challengeB64, "base64").toString("base64url"),
          origin,
        }),
      );
      const data = Buffer.concat([
        sha(new URL(origin).hostname),
        Buffer.from([5, 0, 0, 0, 0]),
      ]);
      return {
        challengeB64,
        ...(body ? { body } : {}),
        assertion: {
          credentialId,
          clientDataJSON: client.toString("base64"),
          authenticatorData: data.toString("base64"),
          signature: sign(
            "sha256",
            Buffer.concat([data, sha(client)]),
            pair.privateKey,
          ).toString("base64"),
        },
      };
    };
    const login = async () => call("login", await proof());
    return { credentialId, enroll, proof, login };
  };
  return { db, call, device };
}

test("separate invitations bind stable machines without promoting old reviewers", async (t) => {
  const { db, call, device } = registry(t);
  const legacy = device(),
    phone = device(),
    tablet = device();
  const { code: old } = await call("invite");
  const first = await call("device-invite");
  const second = await call("device-invite");
  assert.notEqual(first.code, second.code);
  assert(
    first.expiresAt > Date.now() && first.expiresAt <= Date.now() + 600000,
  );
  await legacy.enroll(old);
  const reader = await legacy.login();
  await call("read", {}, reader.session);
  await call("machine", {}, reader.session, 403);
  await legacy.enroll(first.code, 409);
  await call("machine", {}, reader.session, 403);
  await phone.enroll(first.code, 401, "https://other.invalid");
  await phone.enroll(first.code);
  await tablet.enroll(first.code, 401);
  await tablet.enroll(second.code);
  const a = await phone.login(),
    b = await tablet.login();
  await call("machine", {}, null, 401);
  await call("machine", {}, a.session, 401, "https://other.invalid");
  await call("machine", { id: tablet.credentialId }, a.session, 400);
  const one = await call("machine", {}, a.session),
    two = await call("machine", {}, b.session);
  assert.match(one.machine, /^[0-9a-f]{32}$/);
  assert.equal(one.expiresAt, a.expiresAt);
  assert.notEqual(one.machine, two.machine);
  assert.deepEqual(await call("logout", {}, a.session), {
    ok: true,
    machine: one.machine,
  });
  await call("machine", {}, a.session, 401);
  const next = await phone.login(),
    concurrent = await phone.login();
  assert.equal((await call("machine", {}, next.session)).machine, one.machine);
  const pending = await phone.proof();
  assert.deepEqual(await call("remove", {}, next.session), {
    ok: true,
    machine: one.machine,
  });
  for (const token of [next.session, concurrent.session]) {
    await call("machine", {}, token, 401);
    await call("read", {}, token, 401);
  }
  await call("login", pending, null, 401);
  assert.deepEqual(await call("machine", {}, b.session), two);
  await call("read", {}, reader.session);
  db.prepare("UPDATE review_session SET expires=0 WHERE id=?").run(
    tablet.credentialId,
  );
  await call("machine", {}, b.session, 401);
  const outstanding = await call("device-invite");
  assert.deepEqual(await call("revoke"), { ok: true, machines: [two.machine] });
  await phone.enroll(outstanding.code, 401);
  await call("read", {}, reader.session, 401);
  assert.deepEqual(await call("revoke"), { ok: true, machines: [] });
});

test("device invitations expire, consume atomically and share a bounded key budget", async (t) => {
  const { call, db, device } = registry(t);
  const { code } = await call("device-invite");
  const race = await Promise.all([
    device().enroll(code, null),
    device().enroll(code, null),
  ]);
  assert.deepEqual(race.sort(), [200, 401]);
  for (let i = 0; i < 15; i++) await call("device-invite");
  await call("device-invite", {}, null, 409);
  await call("invite", {}, null, 409);
  db.exec("UPDATE review_device_invite SET expires=0");
  const expired = await call("device-invite");
  db.exec("UPDATE review_device_invite SET expires=0");
  await device().enroll(expired.code, 401);
  await call("invite");
  await call("device-invite");
});

test("scope ceilings survive migration, cannot be broadened, and fail closed on missing policy", async (t) => {
  const { db, call, device } = registry(t);
  const old = device();
  await old.enroll((await call("device-invite")).code);
  const previous = await old.login();
  db.exec("DROP TABLE review_machine_scope"); // simulate a previous schema
  const before = await call("machine", {}, previous.session);
  assert.equal(before.scopes.length, 6);
  assert.ok(!before.scopes.includes("terminal.control"));
  assert.equal(before.canApproveControl, true);
  for (const scopes of [
    [],
    null,
    ["terminal.control"],
    ["terminal.input"],
    ["filesystem.write"],
    ["filesystem.list", "filesystem.list"],
  ]) {
    await call("device-invite", { scopes }, null, 400);
    await call("machine", { scopes }, previous.session, 403);
  }
  const phone = device(),
    files = ["filesystem.list", "filesystem.read"];
  await phone.enroll((await call("device-invite", { scopes: files })).code);
  const { session } = await phone.login();
  const a = await call("machine", {}, session);
  assert.deepEqual(a.scopes, files);
  assert.equal(a.canApproveControl, false);
  assert.deepEqual(
    (await call("machine", { scopes: [files[0]] }, session)).scopes,
    [files[0]],
  );
  await call("machine", { scopes: ["terminal.read"] }, session, 403);
  const body = {
    machine: a.machine,
    expiresAt: a.expiresAt,
    operation: "terminal.control",
  };
  await call(
    "challenge",
    {
      credentialId: phone.credentialId,
      path: "/v1/passkeys/machine-control",
      body,
    },
    session,
    403,
  );
  db.prepare("DELETE FROM review_machine_scope WHERE binding=?").run(
    "machine:" + a.machine,
  );
  await call("machine", {}, session, 403);
});

test("control needs fresh user verification bound to the machine, action, session and expiry", async (t) => {
  const { call, device } = registry(t);
  const phone = device();
  await phone.enroll((await call("device-invite")).code);
  const a = await phone.login(),
    b = await phone.login();
  const lease = await call("machine", {}, a.session);
  assert.equal(lease.canApproveControl, true);
  const control = {
    scopes: ["terminal.read", "terminal.input", "terminal.control"],
  };
  await call("machine", control, a.session, 403);
  const body = {
    machine: lease.machine,
    operation: "terminal.control",
    expiresAt: a.expiresAt,
  };
  const proof = await phone.proof(body, a.session);
  for (const altered of [
    { operation: "terminal.input" },
    { machine: "other" },
    { expiresAt: a.expiresAt + 1 },
    { extra: true },
  ]) {
    await call(
      "machine-control",
      { ...proof, body: { ...body, ...altered } },
      a.session,
      403,
    );
  }
  await call("machine-control", proof, b.session, null).then((s) =>
    assert.ok(s === 401 || s === 403),
  );
  await call(
    "machine-control",
    { ...proof, assertion: { ...proof.assertion, signature: "AA==" } },
    a.session,
    401,
  );
  assert.deepEqual(await call("machine-control", proof, a.session), {
    ok: true,
  });
  await call("machine-control", proof, a.session, 403);
  const approved = await call("machine", control, a.session);
  assert.equal(approved.canApproveControl, false);
  assert.deepEqual(approved.scopes, control.scopes);
  await call("machine", control, b.session, 403);
  await call("logout", {}, a.session);
  await call("machine", control, a.session, 401);
  await call("machine", control, (await phone.login()).session, 403);
});
