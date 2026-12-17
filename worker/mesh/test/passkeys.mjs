// Synthetic ES256 assertions against a staged Worker and durable SQLite.
import assert from "node:assert/strict";
import {
  randomBytes,
  generateKeyPairSync,
  sign,
  createHash,
} from "node:crypto";

import { appendFile } from "node:fs/promises";
import { statement } from "../src/agents.mjs";

const agent = generateKeyPairSync("ed25519");
export async function stageAgentKey(path) {
  const fixture = agent.publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-32)
    .toString("base64");
  await appendFile(
    path,
    "MESH_AGENT_KEYS=" + JSON.stringify({ fixture }) + "\n",
  );
}

export async function passkeyCases({
  base,
  owner,
  reviewer,
  send,
  plan,
  start,
  stop,
}) {
  const { origin, hostname } = new URL(base);
  const call = async (
    path,
    payload,
    session,
    expected = 200,
    requestOrigin = origin,
  ) => {
    const headers = { "Content-Type": "application/json" };
    if (requestOrigin) headers.Origin = requestOrigin;
    if (session) headers.Authorization = "Passkey " + session;
    const response = await fetch(origin + path, {
      headers,
      method: payload ? "POST" : "GET",
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const result = await response.json();
    if (expected)
      assert.equal(
        response.status,
        expected,
        path + " " + (result.error ?? "unexpected success"),
      );
    return { result, status: response.status };
  };
  const auth = async (name, ...args) =>
    (await call("/v1/passkeys/" + name, ...args)).result;
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const publicKeyB64 = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-64)
    .toString("base64");
  const credentialId = randomBytes(32).toString("base64");
  const sha = (input) => createHash("sha256").update(input).digest();
  const assertion = (
    challenge,
    { client = {}, rp = hostname, flags = 5, signer = privateKey } = {},
  ) => {
    const raw = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: Buffer.from(challenge, "base64").toString("base64url"),
        origin,
        crossOrigin: false,
        ...client,
      }),
    );
    const data = Buffer.concat([sha(rp), Buffer.from([flags, 0, 0, 0, 0])]);
    return {
      authenticatorData: data.toString("base64"),
      clientDataJSON: raw.toString("base64"),
      credentialId,
      signature: sign(
        "sha256",
        Buffer.concat([data, sha(raw)]),
        signer,
      ).toString("base64"),
    };
  };
  await send("passkeys/invite", reviewer, {}, 403);
  await send("passkeys/device-invite", reviewer, {}, 403);
  await send("passkeys/revoke", reviewer, {}, 403);
  await auth("machine", {}, null, 401);
  await auth("remove", {}, null, 401);
  const older = await send("passkeys/invite", owner, {});
  const { code } = await send("passkeys/invite", owner, {});
  const registration = { code, credentialId, publicKeyB64 };
  await auth("enroll", { ...registration, code: older.code }, null, 401);
  await auth(
    "enroll",
    { ...registration, publicKeyB64: Buffer.alloc(64).toString("base64") },
    null,
    401,
  );
  await auth("enroll", registration, null, 403, "https://wrong.invalid");
  await auth("enroll", registration, null, 403, null);
  await auth("enroll", registration);
  await auth("enroll", registration, null, 401);
  const challenge = async (params = {}, session) =>
    (await auth("challenge", { credentialId, ...params }, session))
      .challengeB64;
  const challengeB64 = await challenge();
  for (const overrides of [
    { flags: 1 },
    { flags: 4 },
    { rp: "wrong.invalid" },
    { client: { origin: "https://wrong.invalid" } },
    { client: { crossOrigin: true } },
    { client: { type: "webauthn.create" } },
    { client: { challenge: "wrong" } },
    {
      signer: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
        .privateKey,
    },
  ]) {
    await auth(
      "login",
      { challengeB64, assertion: assertion(challengeB64, overrides) },
      null,
      401,
    );
  }
  const login = { challengeB64, assertion: assertion(challengeB64) };
  await auth(
    "login",
    {
      ...login,
      assertion: {
        ...login.assertion,
        credentialId: randomBytes(16).toString("base64"),
      },
    },
    null,
    401,
  );
  const { session, expiresAt } = await auth("login", login);
  assert(expiresAt > Date.now() && expiresAt <= Date.now() + 600000);
  await auth("login", login, null, 401);
  await auth("machine", {}, session, 403);
  await auth("device-invite", {}, session, 403);
  await call("/v1/workflows", null, session, 200, null);
  await call("/v1/nodes", null, session);
  const w = await send("workflows", owner, plan, 201);
  const path = "/v1/workflows/" + w.id + "/tasks/b/approve";
  const body = { revision: w.revision };
  await auth("challenge", { credentialId, path, body }, null, 401);
  await auth(
    "challenge",
    { credentialId, path: "/v1/workflows", body },
    session,
    403,
  );
  await call(path, body, session, 401);
  const makeDecision = async (path, body) => {
    const value = await challenge({ path, body }, session);
    return { challengeB64: value, assertion: assertion(value), body };
  };
  const params = {
    agent: "fixture",
    nonce: randomBytes(24).toString("hex"),
    time: Date.now(),
    input: "A deliberately public test vector",
  };
  const submit = () =>
    fetch(base + "agent/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...params,
        signature: sign(
          null,
          statement(origin, params),
          agent.privateKey,
        ).toString("base64"),
      }),
    });
  const creation = await submit();
  assert.equal(creation.status, 201);
  assert.equal((await submit()).status, 403);
  const { id } = await creation.json();
  const agentPath = "workflows/" + id;
  const requested = (await call("/v1/" + agentPath, null, session)).result;
  assert.equal(requested.status, "approval");
  const approve = agentPath + "/tasks/digest/approve";
  const action = { revision: requested.revision };
  await send(approve, owner, { ...action, passkey: true }, 403);
  await send(approve, reviewer, action, 403);
  const resourcePath = "/v1/" + approve;
  const signed = await makeDecision(resourcePath, action);
  const result = (await call(resourcePath, signed, session)).result;
  assert.equal(result.status, "completed");
  assert.equal(result.tasks[0].output, sha(params.input).toString("hex"));
  assert(
    result.events.some(
      (e) => e.type === "approved" && e.actor === "reviewer/passkey",
    ),
  );
  await call(resourcePath, signed, session, 401);

  const decision = await makeDecision(path, body);
  await auth("login", decision, null, 401);
  await call(path.replace("approve", "deny"), decision, session, 401);
  await call(
    path,
    { ...decision, body: { revision: w.revision + 1 } },
    session,
    401,
  );
  await call(path.replace("/b/", "/c/"), decision, session, 401);
  await call(path, decision, session, 403, "https://wrong.invalid");
  await stop();
  await start();
  const race = await Promise.all([
    call(path, decision, session, null),
    call(path, decision, session, null),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 401]);
  const approved = race.find((r) => r.status === 200).result;
  assert.equal(approved.tasks[1].status, "queued");
  await call(path, decision, session, 401);
  const pending = path.replace("/b/", "/c/");
  await call(pending, await makeDecision(pending, body), session, 409);
  const commentPath = pending.replace("/approve", "/comment");
  const comment = await makeDecision(commentPath, {
    revision: approved.revision,
    comment: "Use a local machine",
  });
  await call(
    commentPath,
    { ...comment, body: { ...comment.body, comment: "Change" } },
    session,
    401,
  );
  const current = (await call(commentPath, comment, session)).result;
  const next = await makeDecision(pending, { revision: current.revision });
  await auth("logout", {}, session);
  await call(pending, next, session, 401);
  await call("/v1/workflows", null, session, 401);
  const value = await challenge();
  const relogin = await auth("login", {
    challengeB64: value,
    assertion: assertion(value),
  });
  await call(pending, next, relogin.session, 401);
  await call("/v1/workflows", null, relogin.session);
  const issued = await challenge();
  assert.deepEqual(await send("passkeys/revoke", owner, {}), { ok: true });
  await call("/v1/workflows", null, relogin.session, 401);
  await auth(
    "login",
    { challengeB64: issued, assertion: assertion(issued) },
    null,
    401,
  );
  await auth("challenge", { credentialId }, null, 401);
  // Device enrollment reuses the same WebAuthn flow. In the local test
  // config no machine host is bound, so a valid attach fails closed at 503.
  const invite = await send("passkeys/device-invite", owner, {});
  assert.deepEqual(Object.keys(invite).sort(), ["code", "expiresAt"]);
  assert.match(invite.code, /^[\w-]{43}$/);
  const register = { ...registration, code: invite.code };
  await auth("enroll", { ...register, machine: "abc" }, null, 401);
  assert.deepEqual(await auth("enroll", register), { ok: true });
  await auth("enroll", register, null, 401);
  const unlock = async () => {
    const challengeB64 = await challenge();
    const device = await auth("login", {
      challengeB64,
      assertion: assertion(challengeB64),
    });
    assert.deepEqual(Object.keys(device).sort(), ["expiresAt", "session"]);
    return device.session;
  };
  const device = await unlock();
  await call("/v1/workflows", null, device);
  await auth("machine", { machine: "other" }, device, 400);
  await auth("machine", {}, device, 503);
  assert.deepEqual(await auth("logout", {}, device), { ok: true });
  await auth("machine", {}, device, 401);
  const again = await unlock();
  const otherSession = await unlock();
  assert.deepEqual(await auth("remove", {}, again), { ok: true });
  await auth("machine", {}, again, 401);
  await auth("machine", {}, otherSession, 401);
  await auth("challenge", { credentialId }, null, 401);
  const pendingDevice = await send("passkeys/device-invite", owner, {});
  await auth("enroll", { ...registration, code: pendingDevice.code });
  const finalSession = await unlock();
  assert.deepEqual(await send("passkeys/revoke", owner, {}), { ok: true });
  await auth("machine", {}, finalSession, 401);
}
