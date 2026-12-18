// FR-033: persist browser-local guest workspaces.
// Files live in a namespace-scoped async key/value store so a fresh store
// instance can restore them after a cold launch. Paths are confined, writes
// fail closed when they would exceed the byte quota, and purge reclaims every
// byte and blob owned by a workspace.
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MANIFEST_VERSION = 1;
const MAX_PATH_LENGTH = 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function validateWorkspaceId(workspaceId) {
  if (
    typeof workspaceId !== "string" ||
    !WORKSPACE_ID.test(workspaceId) ||
    workspaceId === "." ||
    workspaceId === ".."
  )
    throw new Error("Invalid workspace id");
  return workspaceId;
}

// Strict relative path confinement: reject absolute paths, traversal, Windows
// separators, control characters and null bytes. "." and repeated "/" are
// normalized away, matching checkpoints.mjs normalizeRelativePath.
function normalizePath(path) {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.length > MAX_PATH_LENGTH ||
    CONTROL_CHARS.test(path) ||
    path.includes("\\") ||
    path.startsWith("/")
  )
    throw new Error("Invalid workspace path");
  const segments = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") throw new Error("Invalid workspace path");
    segments.push(part);
  }
  if (!segments.length) throw new Error("Invalid workspace path");
  return segments.join("/");
}

function normalizeContent(content) {
  if (typeof content === "string") {
    const bytes = utf8Encoder.encode(content);
    if (bytes.byteLength > MAX_FILE_BYTES)
      throw new Error("Workspace file exceeds maximum size");
    return { kind: "text", stored: content, bytes: bytes.byteLength };
  }
  let bytes;
  if (content instanceof Uint8Array)
    bytes = new Uint8Array(
      content.buffer,
      content.byteOffset,
      content.byteLength,
    ).slice();
  else if (content instanceof ArrayBuffer) bytes = new Uint8Array(content.slice(0));
  else if (ArrayBuffer.isView(content))
    bytes = new Uint8Array(
      content.buffer,
      content.byteOffset,
      content.byteLength,
    ).slice();
  else throw new Error("Invalid workspace file content");
  if (bytes.byteLength > MAX_FILE_BYTES)
    throw new Error("Workspace file exceeds maximum size");
  return { kind: "binary", stored: bytesToBase64(bytes), bytes: bytes.byteLength };
}

function decodeContent(kind, stored) {
  if (kind === "text") {
    if (typeof stored !== "string") throw new Error("Corrupt workspace file");
    return stored;
  }
  if (kind === "binary") {
    if (typeof stored !== "string") throw new Error("Corrupt workspace file");
    return base64ToBytes(stored);
  }
  throw new Error("Corrupt workspace manifest");
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
function base64ToBytes(value) {
  if (typeof value !== "string" || value.length % 4 !== 0 || !BASE64.test(value))
    throw new Error("Corrupt workspace file");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function emptyManifest() {
  return {
    version: MANIFEST_VERSION,
    revision: 0,
    workspaces: Object.create(null),
  };
}

function parseManifest(raw) {
  if (raw === null || raw === undefined) return emptyManifest();
  let parsed;
  try {
    parsed = JSON.parse(typeof raw === "string" ? raw : utf8Decoder.decode(raw));
  } catch (error) {
    throw new Error("Corrupt workspace manifest", { cause: error });
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.version !== MANIFEST_VERSION ||
    !Number.isSafeInteger(parsed.revision) ||
    parsed.revision < 0 ||
    !parsed.workspaces ||
    typeof parsed.workspaces !== "object" ||
    Array.isArray(parsed.workspaces)
  )
    throw new Error("Corrupt workspace manifest");
  const manifest = emptyManifest();
  manifest.revision = parsed.revision;
  for (const workspaceId of Object.keys(parsed.workspaces)) {
    validateWorkspaceId(workspaceId);
    const workspace = parsed.workspaces[workspaceId];
    if (
      !workspace ||
      typeof workspace !== "object" ||
      Array.isArray(workspace) ||
      !workspace.files ||
      typeof workspace.files !== "object" ||
      Array.isArray(workspace.files)
    )
      throw new Error("Corrupt workspace manifest");
    const files = Object.create(null);
    for (const path of Object.keys(workspace.files)) {
      if (normalizePath(path) !== path)
        throw new Error("Corrupt workspace manifest");
      const entry = workspace.files[path];
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        !Number.isSafeInteger(entry.bytes) ||
        entry.bytes < 0 ||
        !Number.isSafeInteger(entry.blobRev) ||
        entry.blobRev < 0 ||
        (entry.kind !== "text" && entry.kind !== "binary")
      )
        throw new Error("Corrupt workspace manifest");
      files[path] = {
        bytes: entry.bytes,
        kind: entry.kind,
        blobRev: entry.blobRev,
      };
    }
    manifest.workspaces[workspaceId] = { files };
  }
  return manifest;
}

function workspaceUsage(workspace) {
  let total = 0;
  if (!workspace) return 0;
  for (const path of Object.keys(workspace.files)) total += workspace.files[path].bytes;
  return total;
}

function totalUsage(manifest) {
  let total = 0;
  for (const workspaceId of Object.keys(manifest.workspaces))
    total += workspaceUsage(manifest.workspaces[workspaceId]);
  return total;
}

// ---------- Storage adapters ----------

// Clean in-memory adapter for headless tests and ephemeral guests. Values are
// cloned on read and write so callers can never mutate stored bytes in place.
export function createMemoryStorage() {
  const map = new Map();
  const clone = (value) =>
    value instanceof Uint8Array ? value.slice() : value;
  return {
    async get(key) {
      if (!map.has(key)) return null;
      return clone(map.get(key));
    },
    async set(key, value) {
      if (typeof key !== "string" || !key) throw new Error("Invalid storage key");
      if (typeof value !== "string" && !(value instanceof Uint8Array))
        throw new Error("Invalid storage value");
      map.set(key, clone(value));
    },
    async delete(key) {
      map.delete(key);
    },
    async list(prefix = "") {
      return [...map.keys()].filter((key) => key.startsWith(prefix)).sort();
    },
  };
}

// IndexedDB-backed async key/value adapter for browsers. Uses a single object
// store per adapter; keys are namespace-scoped strings from the workspace store.
export function createIndexedDbStorage(options = {}) {
  const name = options.name ?? "sudoloco-guest-workspaces";
  const storeName = options.storeName ?? "kv";
  let dbPromise;
  const open = () => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined")
        return reject(new Error("IndexedDB unavailable"));
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(storeName))
          req.result.createObjectStore(storeName);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error("Local workspace storage unavailable"));
    });
    return dbPromise;
  };
  const request = async (mode, action) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      const req = action(store);
      if (req) {
        req.onsuccess = () => {
          result = req.result;
        };
        req.onerror = () => reject(new Error("Workspace storage request failed"));
      }
      tx.oncomplete = () => resolve(result ?? null);
      tx.onabort = () => reject(new Error("Workspace storage transaction aborted"));
      tx.onerror = () => reject(new Error("Workspace storage transaction failed"));
    });
  };
  return {
    get: (key) => request("readonly", (store) => store.get(key)),
    set: (key, value) => request("readwrite", (store) => store.put(value, key)),
    delete: (key) => request("readwrite", (store) => store.delete(key)),
    async list(prefix = "") {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const store = tx.objectStore(storeName);
        const keys = [];
        const req = store.openKeyCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          if (typeof cursor.key === "string" && cursor.key.startsWith(prefix))
            keys.push(cursor.key);
          cursor.continue();
        };
        req.onerror = () => reject(new Error("Workspace storage listing failed"));
        tx.oncomplete = () => resolve(keys.sort());
        tx.onabort = () => reject(new Error("Workspace storage listing aborted"));
      });
    },
  };
}

// OPFS-like async key/value adapter. Keys are percent-encoded into file names
// inside a private directory, avoiding any path separators in storage names.
export function createOpfsStorage(options = {}) {
  const directoryName = options.directory ?? "sudoloco-guest";
  let directoryPromise;
  const directory = () => {
    if (directoryPromise) return directoryPromise;
    directoryPromise = (async () => {
      if (typeof navigator === "undefined" || !navigator.storage?.getDirectory)
        throw new Error("OPFS unavailable");
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle(directoryName, { create: true });
    })();
    return directoryPromise;
  };
  const encodeKey = (key) => encodeURIComponent(key);
  const decodeKey = (name) => {
    try {
      return decodeURIComponent(name);
    } catch {
      return null;
    }
  };
  const remove = async (dir, name) => {
    try {
      await dir.removeEntry(name);
    } catch (error) {
      if (error?.name !== "NotFoundError") throw error;
    }
  };
  return {
    async get(key) {
      const dir = await directory();
      try {
        const handle = await dir.getFileHandle(encodeKey(key));
        const file = await handle.getFile();
        return await file.text();
      } catch (error) {
        if (error?.name === "NotFoundError") return null;
        throw error;
      }
    },
    async set(key, value) {
      const dir = await directory();
      if (typeof value !== "string") {
        if (!(value instanceof Uint8Array)) throw new Error("Invalid storage value");
        value = bytesToBase64(value);
      }
      const handle = await dir.getFileHandle(encodeKey(key), { create: true });
      const writable = await handle.createWritable();
      await writable.write(value);
      await writable.close();
    },
    async delete(key) {
      const dir = await directory();
      await remove(dir, encodeKey(key));
    },
    async list(prefix = "") {
      const dir = await directory();
      const names = [];
      if (typeof dir.keys === "function") {
        for await (const name of dir.keys()) {
          const key = decodeKey(name);
          if (key !== null && key.startsWith(prefix)) names.push(key);
        }
      }
      return names.sort();
    },
  };
}

// ---------- Workspace store ----------

export function createBrowserWorkspaceStore({
  storage,
  namespace = "sudoloco-guest",
  quotaBytes = 4 * 1024 * 1024,
} = {}) {
  if (
    !storage ||
    typeof storage.get !== "function" ||
    typeof storage.set !== "function" ||
    typeof storage.delete !== "function"
  )
    throw new Error("Invalid workspace storage adapter");
  if (
    typeof namespace !== "string" ||
    !namespace ||
    CONTROL_CHARS.test(namespace)
  )
    throw new Error("Invalid workspace namespace");
  if (
    !Number.isSafeInteger(quotaBytes) ||
    quotaBytes <= 0
  )
    throw new Error("Invalid workspace quota");

  const manifestKey = `${namespace}:manifest`;
  const keyPrefix = `${namespace}:blob:`;
  const blobKey = (workspaceId, path, blobRev) =>
    `${keyPrefix}${workspaceId}:${blobRev}:${encodeURIComponent(path)}`;
  let mutationQueue = Promise.resolve();
  const withLock = (task) => {
    const run = mutationQueue.then(task);
    mutationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  async function loadManifest() {
    return parseManifest(await storage.get(manifestKey));
  }
  async function saveManifest(manifest) {
    await storage.set(manifestKey, JSON.stringify(manifest));
  }
  async function removeOrphanBlobs(workspaceId, keep = new Set()) {
    if (typeof storage.list !== "function") return 0;
    const prefix = `${keyPrefix}${workspaceId}:`;
    const keys = await storage.list(prefix);
    let removed = 0;
    for (const key of keys) {
      if (keep.has(key)) continue;
      await storage.delete(key);
      removed += 1;
    }
    return removed;
  }

  async function writeFile(workspaceId, path, content) {
    return withLock(async () => {
      validateWorkspaceId(workspaceId);
      const normalized = normalizePath(path);
      const { kind, stored, bytes } = normalizeContent(content);
      const manifest = await loadManifest();
      const workspace =
        manifest.workspaces[workspaceId] ?? { files: Object.create(null) };
      const previous = workspace.files[normalized];
      const previousBytes = previous ? previous.bytes : 0;
      const total = totalUsage(manifest);
      const nextTotal = total - previousBytes + bytes;
      if (bytes > quotaBytes || nextTotal > quotaBytes)
        throw new Error("Workspace quota exceeded");
      const blobRev = manifest.revision + 1;
      if (!Number.isSafeInteger(blobRev))
        throw new Error("Corrupt workspace manifest");
      const key = blobKey(workspaceId, normalized, blobRev);
      // Quota was checked before touching storage, so a rejected write never
      // damages existing files. The new blob is written under a fresh revision
      // key before the manifest commit; the previous blob is only removed after
      // the manifest save succeeds.
      try {
        await storage.set(key, stored);
      } catch (error) {
        throw new Error("Workspace write failed", { cause: error });
      }
      workspace.files[normalized] = { bytes, kind, blobRev };
      manifest.workspaces[workspaceId] = workspace;
      manifest.revision = blobRev;
      try {
        await saveManifest(manifest);
      } catch (error) {
        try {
          await storage.delete(key);
        } catch {
          // Best effort cleanup; the previous manifest and blob remain intact.
        }
        throw new Error("Workspace write failed", { cause: error });
      }
      if (previous) {
        const previousKey = blobKey(
          workspaceId,
          normalized,
          previous.blobRev,
        );
        if (previousKey !== key) {
          try {
            await storage.delete(previousKey);
          } catch {
            // The manifest already points at the new blob; a leftover old
            // blob is only an orphan that purge will sweep.
          }
        }
      }
      return {
        workspaceId,
        path: normalized,
        bytes,
        usage: workspaceUsage(workspace),
        totalUsage: nextTotal,
      };
    });
  }

  async function readFile(workspaceId, path) {
    validateWorkspaceId(workspaceId);
    const normalized = normalizePath(path);
    const manifest = await loadManifest();
    const workspace = manifest.workspaces[workspaceId];
    const entry = workspace?.files[normalized];
    if (!entry) throw new Error("Workspace file not found");
    const stored = await storage.get(
      blobKey(workspaceId, normalized, entry.blobRev),
    );
    if (stored === null || stored === undefined)
      throw new Error("Workspace file content missing");
    const content = decodeContent(entry.kind, stored);
    const actualBytes =
      typeof content === "string"
        ? utf8Encoder.encode(content).byteLength
        : content.byteLength;
    if (actualBytes !== entry.bytes)
      throw new Error("Corrupt workspace file");
    return content;
  }

  async function listFiles(workspaceId) {
    validateWorkspaceId(workspaceId);
    const manifest = await loadManifest();
    const workspace = manifest.workspaces[workspaceId];
    if (!workspace) return [];
    return Object.keys(workspace.files)
      .sort()
      .map((path) => ({
        path,
        bytes: workspace.files[path].bytes,
        kind: workspace.files[path].kind,
      }));
  }

  async function deleteFile(workspaceId, path) {
    return withLock(async () => {
      validateWorkspaceId(workspaceId);
      const normalized = normalizePath(path);
      const manifest = await loadManifest();
      const workspace = manifest.workspaces[workspaceId];
      if (!workspace || !own(workspace.files, normalized)) {
        return {
          workspaceId,
          path: normalized,
          deleted: false,
          usage: workspaceUsage(manifest.workspaces[workspaceId]),
          totalUsage: totalUsage(manifest),
        };
      }
      const previous = workspace.files[normalized];
      const { bytes } = previous;
      delete workspace.files[normalized];
      if (!Object.keys(workspace.files).length)
        delete manifest.workspaces[workspaceId];
      manifest.revision += 1;
      if (!Number.isSafeInteger(manifest.revision))
        throw new Error("Corrupt workspace manifest");
      await saveManifest(manifest);
      try {
        await storage.delete(
          blobKey(workspaceId, normalized, previous.blobRev),
        );
      } catch {
        // The manifest no longer references this blob; purge can sweep it.
      }
      return {
        workspaceId,
        path: normalized,
        deleted: true,
        reclaimedBytes: bytes,
        usage: workspaceUsage(manifest.workspaces[workspaceId]),
        totalUsage: totalUsage(manifest),
      };
    });
  }

  async function restoreWorkspace(workspaceId) {
    validateWorkspaceId(workspaceId);
    const manifest = await loadManifest();
    const workspace = manifest.workspaces[workspaceId];
    if (!workspace) return { workspaceId, files: [], usage: 0 };
    const files = [];
    for (const path of Object.keys(workspace.files).sort()) {
      const entry = workspace.files[path];
      const stored = await storage.get(
        blobKey(workspaceId, path, entry.blobRev),
      );
      if (stored === null || stored === undefined)
        throw new Error("Workspace file content missing");
      const content = decodeContent(entry.kind, stored);
      const actualBytes =
        typeof content === "string"
          ? utf8Encoder.encode(content).byteLength
          : content.byteLength;
      if (actualBytes !== entry.bytes)
        throw new Error("Corrupt workspace file");
      files.push({ path, content, bytes: entry.bytes, kind: entry.kind });
    }
    return { workspaceId, files, usage: workspaceUsage(workspace) };
  }

  async function purgeWorkspace(workspaceId) {
    return withLock(async () => {
      validateWorkspaceId(workspaceId);
      const manifest = await loadManifest();
      const workspace = manifest.workspaces[workspaceId];
      const reclaimedBytes = workspaceUsage(workspace);
      const removedFiles = workspace ? Object.keys(workspace.files).length : 0;
      if (workspace) {
        delete manifest.workspaces[workspaceId];
        manifest.revision += 1;
        if (!Number.isSafeInteger(manifest.revision))
          throw new Error("Corrupt workspace manifest");
        // Commit manifest removal before deleting any blob so a failed save
        // never leaves the manifest pointing at missing content.
        await saveManifest(manifest);
      }
      // Sweep every blob for this workspace, including unreferenced revisions.
      const swept = await removeOrphanBlobs(workspaceId);
      return {
        workspaceId,
        removedFiles,
        sweptBlobs: swept,
        reclaimedBytes,
        usage: 0,
        totalUsage: totalUsage(manifest),
      };
    });
  }

  async function getUsage(workspaceId) {
    validateWorkspaceId(workspaceId);
    const manifest = await loadManifest();
    return workspaceUsage(manifest.workspaces[workspaceId]);
  }

  async function getTotalUsage() {
    return totalUsage(await loadManifest());
  }

  return {
    namespace,
    quotaBytes,
    writeFile,
    readFile,
    listFiles,
    deleteFile,
    restoreWorkspace,
    purgeWorkspace,
    getUsage,
    getTotalUsage,
  };
}
