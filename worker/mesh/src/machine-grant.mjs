// Shared by the private coordinator and the Linux host. This signed envelope
// never travels through a browser. A public socket ticket is a separate,
// single-use reference to the grant retained by its enforcing Machine DO.
import { mac } from "./crypto.mjs";

export const previousScopes = Object.freeze([
  "terminal.read",
  "terminal.spawn",
  "terminal.input",
  "terminal.resize",
  "filesystem.list",
  "filesystem.read",
]);
export const deviceScopes = Object.freeze([
  ...previousScopes,
  "terminal.control",
]);
const context = "sudoloco/mesh-preview/DeviceService/v1";
const policy = "unkernel-offline-root/v1";
export const TICKET_MS = 15_000;
const MAX_MS = 600_000;

export function validScopes(scopes, maximum = deviceScopes) {
  return (
    Array.isArray(scopes) &&
    scopes.length > 0 &&
    scopes.length <= deviceScopes.length &&
    new Set(scopes).size === scopes.length &&
    scopes.every((s) => deviceScopes.includes(s) && maximum.includes(s)) &&
    (!scopes.some((s) => s.startsWith("terminal.")) ||
      scopes.includes("terminal.read")) &&
    (!scopes.includes("terminal.control") || scopes.includes("terminal.input"))
  );
}

// Encode a fixed tuple. The shell is an operator interface on one offline VM.
// File interface permissions only govern the separate /root file API.
function payload(g) {
  return [
    context,
    policy,
    g.machine,
    g.action,
    g.subject,
    g.session,
    g.scopes,
    g.issuedAt,
    g.expiresAt,
    g.nonce,
  ];
}
const hex = (text, n) =>
  typeof text === "string" && text.length === n && /^[0-9a-f]+$/.test(text);
export function currentGrant(g, machine, now = Date.now()) {
  return (
    g &&
    hex(machine, 32) &&
    g.machine === machine &&
    hex(g.nonce, 32) &&
    Number.isSafeInteger(g.issuedAt) &&
    Number.isSafeInteger(g.expiresAt) &&
    g.issuedAt <= now &&
    now < g.issuedAt + TICKET_MS &&
    now < g.expiresAt &&
    (g.action === "attach"
      ? hex(g.subject, 64) &&
        hex(g.session, 64) &&
        g.expiresAt <= g.issuedAt + MAX_MS &&
        validScopes(g.scopes)
      : g.action === "close" &&
        g.subject === null &&
        g.session === null &&
        g.expiresAt <= g.issuedAt + TICKET_MS &&
        Array.isArray(g.scopes) &&
        !g.scopes.length)
  );
}

export async function issueGrant(key, machine, lease) {
  const issuedAt = Date.now();
  const g = {
    machine,
    action: lease ? "attach" : "close",
    subject: lease ? lease.subject : null,
    session: lease ? lease.session : null,
    scopes: lease ? lease.scopes : [],
    issuedAt,
    expiresAt: lease ? lease.expiresAt : issuedAt + TICKET_MS,
    nonce: crypto.randomUUID().replaceAll("-", ""),
  };
  if (typeof key !== "string" || key.length < 32 || !currentGrant(g, machine))
    return null;
  return { ...g, signature: await mac(key, payload(g)) };
}

export async function verifyGrant(key, machine, g) {
  if (
    typeof key !== "string" ||
    key.length < 32 ||
    !currentGrant(g, machine) ||
    !hex(g.signature, 64)
  )
    return false;
  const utf8 = new TextEncoder();
  const k = await crypto.subtle.importKey(
    "raw",
    utf8.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const bytes = Uint8Array.from(g.signature.match(/../g), (s) =>
    parseInt(s, 16),
  );
  return (
    (await crypto.subtle.verify(
      "HMAC",
      k,
      bytes,
      utf8.encode(JSON.stringify(payload(g))),
    )) && !!currentGrant(g, machine)
  );
}
