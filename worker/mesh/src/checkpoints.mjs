// FR-030: fork isolated writable workspaces from a shared baseline.
// FR-035: seal and open AES-256-GCM encrypted VM checkpoints.
// Both paths fail closed on malformed input, inherited credentials or tampering.
import { digest } from "./crypto.mjs";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const CHECKPOINT_VERSION = "sudoloco-checkpoint-v1";
const CHECKPOINT_DOMAIN = "sudoloco-checkpoint-v1";
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
export const MAX_BASELINE_FILES = 1_000;
export const MAX_CHECKPOINT_STATE_BYTES = 1 * 1024 * 1024;

const utf8 = (value) => utf8Encoder.encode(value);

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function nonEmptyText(value, max = 256) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !CONTROL_CHARS.test(value)
  );
}

function validPolicyRevision(value) {
  return (
    nonEmptyText(value, 128) ||
    (Number.isSafeInteger(value) && value >= 0)
  );
}

// ---------- Shared secret/identity path filtering ----------

function normalizeRelativePath(path) {
  if (!nonEmptyText(path, 1024) || path.includes("\\")) return null;
  if (path.startsWith("/")) return null;
  const segments = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    if (part === "__proto__" || part === "constructor" || part === "prototype")
      return null;
    segments.push(part);
  }
  if (!segments.length) return null;
  return segments.join("/");
}

function isSecretPath(path) {
  const lower = path.toLowerCase();
  const segments = lower.split("/");
  const base = segments[segments.length - 1];
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (segments.includes(".ssh")) return true;
  if (
    base.startsWith("id_ed25519") ||
    base.startsWith("id_rsa") ||
    base.startsWith("id_ecdsa") ||
    base.startsWith("id_dsa")
  )
    return true;
  if (base === ".netrc" || base === ".git-credentials") return true;
  if (base.endsWith(".pem") || base.endsWith(".key")) return true;
  if (base.includes("token") || base.includes("secret")) return true;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i] === ".sudoloco") {
      const next = segments[i + 1];
      if (next && next.startsWith("identity")) return true;
      if (next === undefined) return true;
    }
  }
  if (lower.includes(".sudoloco/identity")) return true;
  return false;
}

// ---------- FR-030: isolated workspace forks ----------

function cloneValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (value instanceof Date) return new Date(value.getTime());
  if (!isPlainObject(value)) return structuredClone(value);
  const copy = {};
  for (const key of Object.keys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype")
      continue;
    copy[key] = cloneValue(value[key]);
  }
  return copy;
}

function canonicalize(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const item = value[key];
    if (item !== undefined) out[key] = canonicalize(item);
  }
  return out;
}

function baselineFiles(baseline) {
  if (isPlainObject(baseline) && own(baseline, "files"))
    baseline = baseline.files;
  if (isPlainObject(baseline)) {
    const entries = [];
    for (const key of Object.keys(baseline)) entries.push([key, baseline[key]]);
    return entries;
  }
  if (Array.isArray(baseline)) {
    const entries = [];
    for (const item of baseline) {
      if (!isPlainObject(item) || typeof item.path !== "string") return null;
      entries.push([item.path, item.content ?? item.data]);
    }
    return entries;
  }
  return null;
}

// FR-030: deep-clone a baseline into an isolated writable workspace, removing
// credential and identity paths so parallel forks share no mutable state and
// never inherit secrets.
export async function forkWorkspace(baseline, options) {
  if (!nonEmptyText(options?.forkId) || !nonEmptyText(options?.ownerTaskId))
    throw new Error("Invalid fork options");
  const entries = baselineFiles(baseline);
  if (!entries) throw new Error("Invalid baseline");
  if (entries.length > MAX_BASELINE_FILES)
    throw new Error("Baseline exceeds maximum file count");
  const files = {};
  const strippedPaths = [];
  for (const [rawPath, rawContent] of entries) {
    const path = normalizeRelativePath(rawPath);
    if (!path) throw new Error("Invalid baseline path");
    if (isSecretPath(path)) {
      if (!strippedPaths.includes(path)) strippedPaths.push(path);
      continue;
    }
    if (own(files, path)) throw new Error("Duplicate baseline path");
    files[path] = cloneValue(rawContent);
  }
  const sortedFiles = canonicalize(files);
  const baselineDigest = await digest(JSON.stringify(sortedFiles));
  return {
    forkId: options.forkId,
    ownerTaskId: options.ownerTaskId,
    baselineDigest,
    files: sortedFiles,
    strippedPaths: strippedPaths.sort(),
  };
}

// ---------- FR-035: encrypted checkpoints ----------

const SECRET_FIELD =
  /(secret|token|password|passwd|passphrase|credential|private[_-]?key|api[_-]?key|access[_-]?key|authorization|cookie)/i;

function isSecretField(key) {
  return typeof key === "string" && SECRET_FIELD.test(key);
}

function stripSecretFields(value, path, stripped, seen) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) throw new Error("Cyclic checkpoint state");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = [];
      for (let i = 0; i < value.length; i++) {
        const itemPath = `${path}[${i}]`;
        out.push(stripSecretFields(value[i], itemPath, stripped, seen));
      }
      return out;
    }
    if (value instanceof Uint8Array) return new Uint8Array(value);
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (!isPlainObject(value)) throw new Error("Unsupported checkpoint value");
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        throw new Error("Invalid checkpoint key");
      const itemPath = path ? `${path}.${key}` : key;
      if (isSecretField(key)) {
        stripped.push(itemPath);
        continue;
      }
      out[key] = stripSecretFields(value[key], itemPath, stripped, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function canonicalizeForJson(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalizeForJson);
  if (value instanceof Uint8Array)
    return { $bytes: bytesToBase64(value) };
  if (value instanceof ArrayBuffer)
    return { $bytes: bytesToBase64(new Uint8Array(value)) };
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const item = value[key];
    if (item !== undefined) out[key] = canonicalizeForJson(item);
  }
  return out;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
function base64ToBytes(value) {
  if (typeof value !== "string" || value.length % 4 !== 0 || !BASE64.test(value))
    throw new Error("Invalid base64");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function keyBytesOf(keyBytes) {
  let bytes;
  if (typeof keyBytes === "string") bytes = utf8(keyBytes);
  else if (keyBytes instanceof Uint8Array) bytes = new Uint8Array(keyBytes);
  else if (keyBytes instanceof ArrayBuffer) bytes = new Uint8Array(keyBytes);
  else if (ArrayBuffer.isView(keyBytes))
    bytes = new Uint8Array(
      keyBytes.buffer,
      keyBytes.byteOffset,
      keyBytes.byteLength,
    ).slice();
  else throw new Error("Invalid checkpoint key");
  if (bytes.byteLength !== 32) throw new Error("Checkpoint key must be 32 bytes");
  return bytes;
}

function checkpointAad(checkpointId, machineId, policyRevision) {
  return utf8(
    JSON.stringify([
      CHECKPOINT_DOMAIN,
      checkpointId,
      machineId,
      policyRevision,
    ]),
  );
}

// FR-035: strip secret fields from state, build a canonical payload and seal it
// with AES-256-GCM using a fresh random 12-byte IV. AAD binds the checkpoint,
// machine and policy revision.
export async function sealCheckpoint(keyBytes, options) {
  if (!isPlainObject(options)) throw new Error("Invalid checkpoint options");
  const { checkpointId, machineId, policyRevision, state } = options;
  const now = options.now === undefined ? Date.now() : options.now;
  if (!nonEmptyText(checkpointId) || !nonEmptyText(machineId))
    throw new Error("Invalid checkpoint identity");
  if (!validPolicyRevision(policyRevision))
    throw new Error("Invalid policy revision");
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid time");
  if (state === undefined) throw new Error("Missing checkpoint state");
  const key = keyBytesOf(keyBytes);
  const strippedKeys = [];
  const sanitized = stripSecretFields(state, "", strippedKeys, new Set());
  const createdAt = now;
  const payload = canonicalizeForJson({
    checkpointId,
    machineId,
    policyRevision,
    createdAt,
    state: sanitized,
  });
  const aad = checkpointAad(checkpointId, machineId, policyRevision);
  const plaintext = utf8(JSON.stringify(payload));
  if (plaintext.byteLength > MAX_CHECKPOINT_STATE_BYTES)
    throw new Error("Checkpoint state exceeds maximum serialized size");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
    cryptoKey,
    plaintext,
  );
  return {
    version: CHECKPOINT_VERSION,
    checkpointId,
    machineId,
    policyRevision,
    createdAt,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    strippedKeys: strippedKeys.sort(),
  };
}

// FR-035: verify the expected machine/policy bindings and AAD before
// decrypting. Any tampering, wrong key or mismatched binding fails closed.
export async function openCheckpoint(keyBytes, sealed, options) {
  try {
    if (!isPlainObject(sealed) || !isPlainObject(options))
      throw new Error("Invalid checkpoint");
    if (sealed.version !== CHECKPOINT_VERSION)
      throw new Error("Unsupported checkpoint version");
    const { checkpointId, machineId, policyRevision, createdAt } = sealed;
    if (!nonEmptyText(checkpointId) || !nonEmptyText(machineId))
      throw new Error("Invalid checkpoint identity");
    if (!validPolicyRevision(policyRevision))
      throw new Error("Invalid policy revision");
    if (!Number.isSafeInteger(createdAt) || createdAt < 0)
      throw new Error("Invalid checkpoint time");
    if (
      typeof sealed.ciphertext !== "string" ||
      typeof sealed.iv !== "string" ||
      !Array.isArray(sealed.strippedKeys)
    )
      throw new Error("Malformed checkpoint");
    const { expectedMachineId, expectedPolicyRevision } = options;
    if (!nonEmptyText(expectedMachineId))
      throw new Error("Invalid expected machine");
    if (!validPolicyRevision(expectedPolicyRevision))
      throw new Error("Invalid expected policy revision");
    if (machineId !== expectedMachineId)
      throw new Error("Checkpoint machine mismatch");
    if (policyRevision !== expectedPolicyRevision)
      throw new Error("Checkpoint policy revision mismatch");
    const key = keyBytesOf(keyBytes);
    const iv = base64ToBytes(sealed.iv);
    if (iv.byteLength !== 12) throw new Error("Invalid checkpoint IV");
    const ciphertext = base64ToBytes(sealed.ciphertext);
    if (ciphertext.byteLength < 16) throw new Error("Invalid checkpoint ciphertext");
    const aad = checkpointAad(checkpointId, machineId, policyRevision);
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      key,
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
      cryptoKey,
      ciphertext,
    );
    const payload = JSON.parse(utf8Decoder.decode(plaintext));
    if (
      !isPlainObject(payload) ||
      payload.checkpointId !== checkpointId ||
      payload.machineId !== machineId ||
      payload.policyRevision !== policyRevision ||
      payload.createdAt !== createdAt
    )
      throw new Error("Checkpoint payload mismatch");
    return {
      checkpointId,
      machineId,
      policyRevision,
      createdAt,
      state: payload.state,
      strippedKeys: [...sealed.strippedKeys],
    };
  } catch (error) {
    throw new Error("Invalid or tampered checkpoint", { cause: error });
  }
}
