// Reviewer identity for an isolated mesh workspace. The owner handoff pins an
// ES256 public key, just as in host pairing. This is not device attestation.
// A login grants short Activity access and a machine lease only for credentials
// enrolled by device invitation. Each task decision requires fresh verification.
import { check, Problem } from "./graph.mjs";
import { digest } from "./crypto.mjs";
import { deviceScopes, validScopes } from "./machine-grant.mjs";

const controlPath = "/v1/passkeys/machine-control";
const controlScope = "terminal.control";
function scopesFrom(raw) {
  let scopes;
  try {
    scopes = JSON.parse(raw);
  } catch {}
  check(validScopes(scopes), 403, "Machine authorization unavailable");
  return scopes;
}

const bytes = (text) => new TextEncoder().encode(text);
const base64 = (data) => btoa(String.fromCharCode(...data));
const url64 = (s) =>
  s.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const random = () => base64(crypto.getRandomValues(new Uint8Array(32)));
const reject = (ok) => check(ok, 401, "Passkey authentication required");
const sha = async (input) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", input));

function decode(value, max) {
  reject(
    typeof value === "string" &&
      value.length > 0 &&
      value.length <= 4 * Math.ceil(max / 3),
  );
  let raw;
  try {
    raw = atob(value);
  } catch {
    reject(false);
  }
  reject(raw.length <= max && btoa(raw) === value);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function publicKey(value) {
  const point = decode(value, 64);
  reject(point.length === 64);
  try {
    return await crypto.subtle.importKey(
      "raw",
      new Uint8Array([4, ...point]),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
  } catch {
    reject(false);
  }
}

// WebAuthn encodes ES256 as a DER sequence. WebCrypto expects fixed-width r||s.
function signature(der) {
  reject(der[0] === 48 && der[1] === der.length - 2);
  let i = 2;
  const out = new Uint8Array(64);
  for (const offset of [0, 32]) {
    reject(der[i++] === 2);
    const n = der[i++];
    reject(n > 0 && n <= 33 && i + n <= der.length && der[i] < 128);
    if (der[i] === 0) reject(n > 1 && der[i + 1] >= 128);
    const v = der.slice(i + (der[i] === 0 ? 1 : 0), i + n);
    reject(v.length <= 32);
    out.set(v, offset + 32 - v.length);
    i += n;
  }
  reject(i === der.length);
  return out;
}
async function verify(origin, challengeB64, assertion, key) {
  const auth = decode(assertion.authenticatorData, 2048);
  const client = decode(assertion.clientDataJSON, 4096);
  const sig = signature(decode(assertion.signature, 72));
  const rpHash = await sha(bytes(new URL(origin).hostname));
  reject(auth.length >= 37 && rpHash.every((b, i) => auth[i] === b));
  // UP + UV required. No attested credential data in an assertion.
  reject((auth[32] & 0x45) === 0x05 && (!(auth[32] & 16) || auth[32] & 8));
  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(client));
  } catch {
    reject(false);
  }
  reject(
    data?.type === "webauthn.get" &&
      data.origin === origin &&
      data.challenge === url64(challengeB64) &&
      !Object.hasOwn(data, "topOrigin") &&
      (!Object.hasOwn(data, "crossOrigin") || data.crossOrigin === false),
  );
  reject(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      sig,
      new Uint8Array([...auth, ...(await sha(client))]),
    ),
  );
}

function install(ctx) {
  const sql = ctx.storage.sql;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_invite(slot INTEGER PRIMARY KEY, origin TEXT, hash TEXT, expires INTEGER)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_key(id TEXT PRIMARY KEY, origin TEXT, public TEXT)",
  );
  // Keep legacy reviewer rows separate. Existing keys and invitations do
  // not acquire machine access during schema migration or a later login.
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_device_invite(hash TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_machine(id TEXT PRIMARY KEY, machine TEXT NOT NULL UNIQUE)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_session(hash TEXT PRIMARY KEY, id TEXT, expires INTEGER)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_challenge(value TEXT PRIMARY KEY, id TEXT, session TEXT, scope TEXT, expires INTEGER)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_machine_scope(binding TEXT PRIMARY KEY, scopes TEXT NOT NULL)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS review_control(session TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
  );
  // Existing device invitations/enrollments retain the previous interfaces.
  // The additional control scope is only eligible for a fresh approval.
  // This migration never grants machine access to a reviewer. Missing policy
  // rows after migration fail closed rather than inheriting default scopes.
  if (
    !sql
      .exec("SELECT 1 FROM review_machine_scope WHERE binding='schema:1'")
      .toArray().length
  ) {
    ctx.storage.transactionSync(() => {
      const ceiling = JSON.stringify(deviceScopes);
      sql.exec(
        "INSERT INTO review_machine_scope SELECT 'invite:' || hash, ? FROM review_device_invite",
        ceiling,
      );
      sql.exec(
        "INSERT INTO review_machine_scope SELECT 'machine:' || machine, ? FROM review_machine",
        ceiling,
      );
      sql.exec("INSERT INTO review_machine_scope VALUES('schema:1','[]')");
    });
  }
}
function allowedWrite(path, body) {
  check(
    typeof path === "string" &&
      /^\/v1\/workflows\/[a-f\d-]{36}\/(tasks\/[\w-]{1,48}\/(approve|deny|cancel|comment)|transfers\/[a-f\d-]{36}\/(approve|deny|revoke))$/.test(
        path,
      ) &&
      Number.isSafeInteger(body?.revision),
    403,
    "Only scoped review actions are permitted",
  );
}
const scopeHash = (path, body) =>
  digest(JSON.stringify(["mesh-review-v1", "POST", path, body]));

async function dispatch(ctx, { action, origin, session, data, path }) {
  const sql = ctx.storage.sql;
  install(ctx);
  const first = (query, ...args) => sql.exec(query, ...args).toArray()[0];
  if (action === "invite" || action === "device-invite") {
    const device = action === "device-invite";
    const supplied = data && Object.hasOwn(data, "scopes");
    check(
      !device ||
        (data &&
          Object.keys(data).every((k) => k === "scopes") &&
          (!supplied || validScopes(data.scopes))),
      400,
      "Invalid machine scope",
    );
    const ceiling = supplied ? data.scopes : deviceScopes;
    const code = url64(random());
    const hash = await digest(code);
    return ctx.storage.transactionSync(() => {
      const now = Date.now();
      const expiresAt = now + 600000;
      sql.exec("DELETE FROM review_invite WHERE expires<=?", now);
      sql.exec("DELETE FROM review_device_invite WHERE expires<=?", now);
      sql.exec(
        "DELETE FROM review_machine_scope WHERE binding LIKE 'invite:%' AND binding NOT IN (SELECT 'invite:' || hash FROM review_device_invite)",
      );
      const occupied = first(
        "SELECT (SELECT COUNT(*) FROM review_key) + (SELECT COUNT(*) FROM review_device_invite) AS n",
      ).n;
      const reserved = device && first("SELECT 1 FROM review_invite") ? 1 : 0;
      check(
        occupied + reserved < 16,
        409,
        "Workspace or invitation queue full",
      );
      if (device) {
        sql.exec(
          "INSERT INTO review_machine_scope VALUES(?,?)",
          "invite:" + hash,
          JSON.stringify(ceiling),
        );
        sql.exec(
          "INSERT INTO review_device_invite VALUES(?,?,?)",
          hash,
          origin,
          expiresAt,
        );
      } else {
        sql.exec(
          "INSERT OR REPLACE INTO review_invite VALUES(1,?,?,?)",
          origin,
          hash,
          expiresAt,
        );
      }
      return { code, expiresAt };
    });
  }
  if (action === "revoke") {
    return ctx.storage.transactionSync(() => {
      const machines = sql
        .exec("SELECT machine FROM review_machine")
        .toArray()
        .map((row) => row.machine);
      sql.exec("DELETE FROM review_device_invite");
      sql.exec("DELETE FROM review_machine");
      sql.exec("DELETE FROM review_control");
      sql.exec("DELETE FROM review_machine_scope WHERE binding!='schema:1'");
      sql.exec("DELETE FROM review_invite");
      sql.exec("DELETE FROM review_key");
      sql.exec("DELETE FROM review_session");
      sql.exec("DELETE FROM review_challenge");
      return { ok: true, machines };
    });
  }
  if (action === "enroll") {
    const { code, credentialId, publicKeyB64 } = data;
    reject(
      typeof code === "string" &&
        /^[\w-]{43}$/.test(code) &&
        Object.keys(data).length === 3,
    );
    decode(credentialId, 1024);
    const hash = await digest(code);
    // Scope is decided by the issuing authority, never a client-supplied flag.
    const invitation = () =>
      first(
        "SELECT 0 AS device FROM review_invite WHERE origin=? AND hash=? AND expires>? UNION ALL SELECT 1 AS device FROM review_device_invite WHERE origin=? AND hash=? AND expires>?",
        origin,
        hash,
        Date.now(),
        origin,
        hash,
        Date.now(),
      );
    reject(invitation());
    await publicKey(publicKeyB64);
    ctx.storage.transactionSync(() => {
      const grant = invitation();
      reject(grant);
      const table = grant.device ? "review_device_invite" : "review_invite";
      reject(
        sql.exec("DELETE FROM " + table + " WHERE hash=?", hash).rowsWritten ===
          1,
      );
      check(
        first("SELECT COUNT(*) AS n FROM review_key").n < 16 &&
          !first("SELECT 1 FROM review_key WHERE id=?", credentialId),
        409,
        "Reviewer already registered or workspace full",
      );
      sql.exec(
        "INSERT INTO review_key VALUES(?,?,?)",
        credentialId,
        origin,
        publicKeyB64,
      );
      if (grant.device) {
        const machine = crypto.randomUUID().replaceAll("-", "");
        const ceiling = scopesFrom(
          first(
            "SELECT scopes FROM review_machine_scope WHERE binding=?",
            "invite:" + hash,
          )?.scopes,
        );
        sql.exec(
          "DELETE FROM review_machine_scope WHERE binding=?",
          "invite:" + hash,
        );
        sql.exec(
          "INSERT INTO review_machine_scope VALUES(?,?)",
          "machine:" + machine,
          JSON.stringify(ceiling),
        );
        sql.exec(
          "INSERT INTO review_machine VALUES(?,?)",
          credentialId,
          machine,
        );
      }
    });
    return { ok: true };
  }
  const tokenHash = session ? await digest(session) : "";
  const readSession = () => {
    const row = first(
      "SELECT s.id,s.expires,m.machine,p.scopes,c.expires AS approvedUntil FROM review_session s JOIN review_key k ON k.id=s.id LEFT JOIN review_machine m ON m.id=s.id LEFT JOIN review_machine_scope p ON p.binding='machine:' || m.machine LEFT JOIN review_control c ON c.session=s.hash WHERE s.hash=? AND s.expires>? AND k.origin=?",
      tokenHash,
      Date.now(),
      origin,
    );
    reject(row);
    return row;
  };
  const checkControl = (body) => {
    const row = readSession();
    check(
      row.machine &&
        row.machine === body?.machine &&
        body.operation === controlScope &&
        body.expiresAt === row.expires &&
        Object.keys(body).length === 3 &&
        scopesFrom(row.scopes).includes(controlScope) &&
        row.approvedUntil !== row.expires,
      403,
      "Machine control unavailable",
    );
  };
  if (action === "read") {
    readSession();
    return { ok: true };
  }
  // The caller forwards machine identifiers only to the trusted host adapter.
  if (action === "machine" || action === "remove" || action === "logout") {
    const { id, expires, machine, scopes: raw, approvedUntil } = readSession();
    check(
      data &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        Object.keys(data).every((k) => action === "machine" && k === "scopes"),
      400,
      "Unexpected fields",
    );
    if (action === "machine") {
      check(machine, 403, "Machine enrollment required");
      const ceiling = scopesFrom(raw);
      const eligible = ceiling.includes(controlScope);
      const active = ceiling.filter(
        (s) => s !== controlScope || approvedUntil === expires,
      );
      const scopes = Object.hasOwn(data, "scopes") ? data.scopes : active;
      check(validScopes(scopes, active), 403, "Machine scope denied");
      const subject = await digest(id);
      reject(readSession().id === id);
      return {
        machine,
        expiresAt: expires,
        scopes,
        subject,
        session: tokenHash,
        canApproveControl:
          eligible &&
          approvedUntil !== expires &&
          scopes.includes("terminal.input"),
      };
    }
    return ctx.storage.transactionSync(() => {
      if (action === "remove") {
        sql.exec("DELETE FROM review_challenge WHERE id=?", id);
        sql.exec(
          "DELETE FROM review_control WHERE session IN (SELECT hash FROM review_session WHERE id=?)",
          id,
        );
        if (machine)
          sql.exec(
            "DELETE FROM review_machine_scope WHERE binding=?",
            "machine:" + machine,
          );
        sql.exec("DELETE FROM review_session WHERE id=?", id);
        sql.exec("DELETE FROM review_machine WHERE id=?", id);
        sql.exec("DELETE FROM review_key WHERE id=?", id);
      } else {
        sql.exec("DELETE FROM review_control WHERE session=?", tokenHash);
        sql.exec("DELETE FROM review_session WHERE hash=?", tokenHash);
        sql.exec("DELETE FROM review_challenge WHERE session=?", tokenHash);
      }
      return machine ? { ok: true, machine } : { ok: true };
    });
  }
  if (action === "challenge") {
    const { credentialId, body, path: target } = data;
    decode(credentialId, 1024);
    let scope = "login";
    if (tokenHash) {
      if (target === controlPath) checkControl(body);
      else allowedWrite(target, body);
      scope = await scopeHash(target, body);
      reject(readSession().id === credentialId);
    } else reject(target === undefined && body === undefined);
    reject(
      first(
        "SELECT 1 FROM review_key WHERE id=? AND origin=?",
        credentialId,
        origin,
      ),
    );
    const now = Date.now();
    sql.exec("DELETE FROM review_challenge WHERE expires<=?", now);
    sql.exec("DELETE FROM review_session WHERE expires<=?", now);
    sql.exec("DELETE FROM review_control WHERE expires<=?", now);
    check(
      first(
        "SELECT COUNT(*) AS n FROM review_challenge WHERE id=? AND session=?",
        credentialId,
        tokenHash,
      ).n < 8,
      429,
      "Wait for earlier challenges to expire",
    );
    const challengeB64 = random();
    sql.exec(
      "INSERT INTO review_challenge VALUES(?,?,?,?,?)",
      challengeB64,
      credentialId,
      tokenHash,
      scope,
      now + 90000,
    );
    return { challengeB64 };
  }
  const { assertion, challengeB64, body } = data;
  const id = assertion?.credentialId;
  decode(id, 1024);
  reject(decode(challengeB64, 32).length === 32);
  const login = action === "login";
  let scope = "login";
  if (login) reject(!tokenHash);
  else {
    reject(readSession().id === id);
    if (action === "machine-control" && path === controlPath)
      checkControl(body);
    else {
      reject(action === "write");
      allowedWrite(path, body);
    }
    scope = await scopeHash(path, body);
  }
  const key = first(
    "SELECT k.public FROM review_challenge c JOIN review_key k ON k.id=c.id WHERE c.value=? AND c.id=? AND k.origin=? AND c.expires>? AND c.session=? AND c.scope=?",
    challengeB64,
    id,
    origin,
    Date.now(),
    tokenHash,
    scope,
  );
  reject(key);
  await verify(origin, challengeB64, assertion, await publicKey(key.public));
  const next = login ? url64(random()) : "";
  const nextHash = login ? await digest(next) : "";
  // Revocation, logout, expiration or a concurrent redemption may have happened
  // during WebCrypto. Check and consume in a single synchronous transaction.
  return ctx.storage.transactionSync(() => {
    if (!login) reject(readSession().id === id);
    const now = Date.now();
    reject(
      sql.exec(
        "DELETE FROM review_challenge WHERE value=? AND expires>?",
        challengeB64,
        now,
      ).rowsWritten === 1,
    );
    if (action === "machine-control") {
      checkControl(body);
      sql.exec(
        "INSERT INTO review_control VALUES(?,?)",
        tokenHash,
        body.expiresAt,
      );
    }
    if (!login) return { ok: true };
    const expiresAt = now + 600000;
    sql.exec(
      "INSERT INTO review_session VALUES(?,?,?)",
      nextHash,
      id,
      expiresAt,
    );
    sql.exec(
      "DELETE FROM review_session WHERE id=? AND hash NOT IN (SELECT hash FROM review_session WHERE id=? ORDER BY expires DESC,rowid DESC LIMIT 4)",
      id,
      id,
    );
    return { session: next, expiresAt };
  });
}

export async function reviewAuth(ctx, command) {
  try {
    return { data: await dispatch(ctx, command) };
  } catch (e) {
    if (e instanceof Problem) return { status: e.status, error: e.message };
    throw e;
  }
}
