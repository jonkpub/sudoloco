const utf8 = (value) => new TextEncoder().encode(value);
export const hex = (buffer) =>
  Array.from(new Uint8Array(buffer), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
export async function digest(text) {
  return hex(await crypto.subtle.digest("SHA-256", utf8(text)));
}
export async function mac(key, payload) {
  const k = await crypto.subtle.importKey(
    "raw",
    utf8(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(
    await crypto.subtle.sign("HMAC", k, utf8(JSON.stringify(payload))),
  );
}
const scope = (id, t, grant) => [
  id,
  t.id,
  t.node,
  t.operation,
  t.input,
  grant.nonce,
  grant.expiresAt,
];
export function signature(key, id, t, grant) {
  return mac(key, scope(id, t, grant));
}
export function receipt(key, id, t, grant, output) {
  return mac(key, ["sha256-result-v1", ...scope(id, t, grant), output]);
}
export function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = utf8(a),
    y = utf8(b);
  if (x.length === y.length && typeof crypto.subtle?.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(x, y);
  }
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}
