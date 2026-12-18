/**
 * Blind Web Push wake — pure WebCrypto, zero Node dependencies.
 *
 * Two building blocks:
 *
 * 1. VAPID (RFC 8292): an ES256-signed JWT proving the sender owns the
 *    application server key. `Authorization: vapid t=<jwt>, k=<raw pubkey>`.
 *
 * 2. RFC 8291 `aes128gcm` payload encryption against the subscription's
 *    `p256dh`/`auth` keys, so the payload is opaque to Apple/Google push
 *    services. We only ever send a blind wake payload —
 *    `{ type: "wake", kind, id }` — containing no commands, credentials,
 *    or notification content. Devices wake, connect, and pull E2EE state.
 */

const textEncoder = new TextEncoder();

/** Push-service origins issued by the major browser Web Push implementations. */
const PUSH_SERVICE_HOSTS = new Set([
  "android.googleapis.com",
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
const WINDOWS_PUSH_HOST_SUFFIX = ".notify.windows.com";
const MAX_PUSH_ENDPOINT_LENGTH = 2048;
export const WEB_PUSH_REQUEST_TIMEOUT_MS = 5_000;

export interface VapidKeys {
  /** base64url of the 65-byte raw uncompressed EC P-256 public key. */
  publicKeyB64url: string;
  /** base64 (standard, DER PKCS#8) of the EC P-256 private key. */
  privateKeyB64: string;
  /** `mailto:` contact for the push provider to reach a human. */
  subject: string;
}

export interface SubscriptionKeys {
  /** base64url of the subscription's 65-byte ECDH P-256 public key. */
  p256dh: string;
  /** base64url of the subscription's 16-byte auth secret. */
  auth: string;
}

/**
 * Parse an endpoint only when it names a recognized browser push service.
 * Returning the canonical URL lets validation and fetch use one URL parser.
 */
export function parseWebPushEndpoint(endpoint: string): URL | null {
  if (endpoint.length === 0 || endpoint.length > MAX_PUSH_ENDPOINT_LENGTH) return null;

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }

  const hostname = url.hostname.toLowerCase();
  const recognizedHost =
    PUSH_SERVICE_HOSTS.has(hostname) ||
    (hostname.length > WINDOWS_PUSH_HOST_SUFFIX.length &&
      hostname.endsWith(WINDOWS_PUSH_HOST_SUFFIX));
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.hash !== "" ||
    !recognizedHost
  ) {
    return null;
  }
  return url;
}

/** Browser subscriptions use a 65-byte uncompressed P-256 key and 16-byte secret. */
export function isValidSubscriptionKeys(keys: SubscriptionKeys): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]+$/.test(keys.auth)) {
    return false;
  }
  try {
    const p256dh = b64urlToBytes(keys.p256dh);
    const auth = b64urlToBytes(keys.auth);
    return p256dh.length === 65 && p256dh[0] === 4 && auth.length === 16;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// base64 / base64url helpers (byte-exact, no Node Buffer, no btoa quirks)
// ---------------------------------------------------------------------------

export function bytesToB64url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlToBytes(value: string): Uint8Array {
  let normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  while (normalized.length % 4 !== 0) normalized += "=";
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToB64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

function b64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// ---------------------------------------------------------------------------
// VAPID (RFC 8292)
// ---------------------------------------------------------------------------

/** Import the VAPID private key (base64 DER PKCS#8) as an ES256 signing key. */
export async function importVapidSigningKey(privateKeyB64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    b64ToBytes(privateKeyB64),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/** Import the 65-byte raw VAPID public key as an ES256 verification key. */
export async function importVapidVerifyKey(publicKeyB64url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    b64urlToBytes(publicKeyB64url),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
}

export interface VapidToken {
  header: { alg: "ES256"; typ: "JWT" };
  payload: { aud: string; exp: number; sub: string };
  signingInput: string;
  signature: Uint8Array;
}

/** Build the ES256 VAPID JWT for an audience (the push endpoint origin). */
export async function createVapidToken(audience: string, vapid: VapidKeys, expiresInSeconds = 12 * 60 * 60): Promise<VapidToken> {
  const header = { alg: "ES256", typ: "JWT" } as const;
  const payload = {
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
    sub: vapid.subject,
  };
  const signingInput =
    bytesToB64url(textEncoder.encode(JSON.stringify(header))) +
    "." +
    bytesToB64url(textEncoder.encode(JSON.stringify(payload)));
  const key = await importVapidSigningKey(vapid.privateKeyB64);
  // WebCrypto's ECDSA P-256 signature is already the JWS "raw" r||s form.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, textEncoder.encode(signingInput)),
  );
  return { header, payload, signingInput, signature };
}

/** The full `Authorization` header value: `vapid t=<jwt>, k=<raw pubkey>`. */
export async function createVapidAuthHeader(audience: string, vapid: VapidKeys): Promise<string> {
  const token = await createVapidToken(audience, vapid);
  return `vapid t=${token.signingInput}.${bytesToB64url(token.signature)}, k=${vapid.publicKeyB64url}`;
}

// ---------------------------------------------------------------------------
// RFC 8291 aes128gcm payload encryption
// ---------------------------------------------------------------------------

export interface EncryptedPushPayload {
  /** AES-128-GCM ciphertext over (plaintext || 0x02), tag included. */
  ciphertext: Uint8Array;
  /** 16-byte random salt for the aes128gcm record header. */
  salt: Uint8Array;
  /** 65-byte raw ephemeral ECDH public key for the record header. */
  ephemeralPublicKey: Uint8Array;
}

/**
 * Encrypt a push payload for a subscription per RFC 8291 (aes128gcm).
 *
 * Derive the input key from both public keys and the subscription secret,
 * then derive the content key and nonce with a fresh per-message salt.
 *   record = plaintext || 0x02   (single final record, no padding)
 */
export async function encryptPushPayload(
  plaintext: string,
  subscription: SubscriptionKeys,
): Promise<EncryptedPushPayload> {
  const uaPublic = await crypto.subtle.importKey(
    "raw",
    b64urlToBytes(subscription.p256dh),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const authSecret = b64urlToBytes(subscription.auth);

  // Ephemeral Application Server key pair (exportable so the raw public key
  // can travel in the record header). workers-types models generateKey
  // as `CryptoKey | CryptoKeyPair`, so narrow to the pair.
  const asKeys = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as { publicKey: CryptoKey; privateKey: CryptoKey };
  // ECDH deriveBits params: workers-types names the `public` field
  // `$public` in its algorithm shape (a types-only artifact) — the runtime
  // API takes `public`, hence the single cast.
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaPublic } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      asKeys.privateKey,
      256,
    ),
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));
  // workers-types types exportKey as `ArrayBuffer | JsonWebKey`; "raw" is always bytes.
  const ephemeralPublicKey = new Uint8Array(
    (await crypto.subtle.exportKey("raw", asKeys.publicKey)) as ArrayBuffer,
  );

  const shared = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const info = new Uint8Array([...textEncoder.encode("WebPush: info\0"),
    ...b64urlToBytes(subscription.p256dh), ...ephemeralPublicKey]);
  const input = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: authSecret, info }, shared, 256);
  const hkdf = await crypto.subtle.importKey("raw", input, "HKDF", false, ["deriveBits"]);
  const derive = (label: string, bits: number) => crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info: textEncoder.encode("Content-Encoding: " + label + "\0") },
    hkdf, bits);
  const cek = await derive("aes128gcm", 128);
  const nonce = await derive("nonce", 96);

  // Single final record: plaintext || 0x02 delimiting octet (RFC 8188 §2.1).
  const plaintextBytes = textEncoder.encode(plaintext);
  const record = new Uint8Array(plaintextBytes.length + 1);
  record.set(plaintextBytes);
  record[record.length - 1] = 2;

  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, record),
  );

  return { ciphertext, salt, ephemeralPublicKey };
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

/** Payload the receiving device gets after decrypting: blind by design. */
export interface WakePayload {
  type: "wake";
  kind: "sudo" | "notification";
  id: string;
}

export function buildWakePayload(kind: "sudo" | "notification", id: string): string {
  return JSON.stringify({ type: "wake", kind, id } satisfies WakePayload);
}

export interface SendWebPushResult {
  /** HTTP status from the push service (201 on success). */
  status: number;
}

/**
 * POST one encrypted wake to a push-service endpoint. Returns the service's
 * status so the caller can prune dead subscriptions (404/410).
 */
export async function sendWebPush(
  endpoint: string,
  keys: SubscriptionKeys,
  payload: string,
  vapid: VapidKeys,
  options: { ttlSeconds?: number; urgency?: "very-low" | "low" | "normal" | "high" } = {},
): Promise<SendWebPushResult> {
  const url = parseWebPushEndpoint(endpoint);
  if (!url) throw new Error("unsupported_push_endpoint");
  const { ciphertext, salt, ephemeralPublicKey } = await encryptPushPayload(payload, keys);
  const authorization = await createVapidAuthHeader(url.origin, vapid);
  // RFC 8188 header: salt, big-endian record size, key length and raw server key.
  if (ciphertext.length + 86 > 4096) throw new Error("Wake exceeds single record limit");
  const body = new Uint8Array(86 + ciphertext.length);
  body.set(salt);
  new DataView(body.buffer).setUint32(16, 4096);
  body[20] = 65;
  body.set(ephemeralPublicKey, 21);
  body.set(ciphertext, 86);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WEB_PUSH_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url.href, {
      method: "POST",
      headers: {
        TTL: String(options.ttlSeconds ?? 30),
        Urgency: options.urgency ?? "high",
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        Authorization: authorization,
      },
      body: body.buffer,
      redirect: "manual",
      signal: controller.signal,
    });
    // Push services do not return useful bodies. Cancel without buffering any
    // attacker-influenced bytes while retaining the status used for pruning.
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status };
  } finally {
    clearTimeout(timeout);
  }
}
