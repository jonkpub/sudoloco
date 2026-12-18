// Pure-Node checks for FR-033 browser-local guest workspace persistence.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBrowserWorkspaceStore,
  createMemoryStorage,
} from "../browser/workspace-store.mjs";

test("FR-033 writes, reads and lists files with accurate byte usage", async () => {
  const storage = createMemoryStorage();
  const store = createBrowserWorkspaceStore({ storage });

  const result = await store.writeFile("ws-1", "src/app.js", "export const a = 1;");
  assert.equal(result.path, "src/app.js");
  assert.equal(result.bytes, 19);
  assert.equal(result.usage, 19);

  await store.writeFile("ws-1", "README.md", "hello");
  await store.writeFile("ws-1", "data.bin", new Uint8Array([1, 2, 3, 4]));
  // Normalization collapses "." and duplicate slashes.
  await store.writeFile("ws-1", "./src//nested/./file.txt", "héllo");
  assert.equal(
    await store.readFile("ws-1", "src/app.js"),
    "export const a = 1;",
  );
  assert.equal(await store.readFile("ws-1", "README.md"), "hello");
  assert.deepEqual(
    await store.readFile("ws-1", "data.bin"),
    new Uint8Array([1, 2, 3, 4]),
  );
  // "héllo" is 6 UTF-8 bytes.
  assert.equal(await store.readFile("ws-1", "src/nested/file.txt"), "héllo");

  const listed = await store.listFiles("ws-1");
  assert.deepEqual(
    listed.map((entry) => entry.path),
    ["README.md", "data.bin", "src/app.js", "src/nested/file.txt"],
  );
  assert.equal(await store.getUsage("ws-1"), 5 + 4 + 19 + 6);
  assert.equal(await store.getTotalUsage(), 34);

  // Overwrite adjusts usage by the delta, not additive.
  const overwrite = await store.writeFile("ws-1", "README.md", "hi there");
  assert.equal(overwrite.usage, 34 - 5 + 8);
  assert.equal(await store.readFile("ws-1", "README.md"), "hi there");
  assert.equal(await store.getUsage("ws-1"), 37);

  // Reading a missing file or invalid workspace fails.
  await assert.rejects(() => store.readFile("ws-1", "missing.txt"), /not found/i);
  await assert.rejects(() => store.listFiles("../bad"), /Invalid workspace id/);
});

test("FR-033 restores a workspace after a cold launch from the same storage", async () => {
  const storage = createMemoryStorage();
  const first = createBrowserWorkspaceStore({ storage, namespace: "guest-a" });
  await first.writeFile("ws-1", "src/main.py", "print('hi')\n");
  await first.writeFile("ws-1", "assets/blob.bin", Uint8Array.of(9, 8, 7));
  await first.writeFile("ws-2", "other.txt", "other workspace");

  // Fresh store instance and fresh memory adapter wrapping the same backing map
  // is not needed; the same storage object simulates browser storage surviving
  // a reload while all in-memory store state is discarded.
  const second = createBrowserWorkspaceStore({ storage, namespace: "guest-a" });
  const restored = await second.restoreWorkspace("ws-1");
  assert.equal(restored.workspaceId, "ws-1");
  assert.equal(restored.usage, 12 + 3);
  const byPath = Object.fromEntries(
    restored.files.map((entry) => [entry.path, entry.content]),
  );
  assert.equal(byPath["src/main.py"], "print('hi')\n");
  assert.deepEqual(byPath["assets/blob.bin"], Uint8Array.of(9, 8, 7));

  // Another namespace cannot see guest-a files.
  const otherNamespace = createBrowserWorkspaceStore({
    storage,
    namespace: "guest-b",
  });
  assert.deepEqual(await otherNamespace.listFiles("ws-1"), []);
  assert.deepEqual(await otherNamespace.restoreWorkspace("ws-1"), {
    workspaceId: "ws-1",
    files: [],
    usage: 0,
  });

  // Cold launch of a workspace that never existed is an empty restore.
  assert.deepEqual(await second.restoreWorkspace("ws-missing"), {
    workspaceId: "ws-missing",
    files: [],
    usage: 0,
  });
});

test("FR-033 enforces quota, fails closed and reclaims bytes on delete/purge", async () => {
  const storage = createMemoryStorage();
  const store = createBrowserWorkspaceStore({ storage, quotaBytes: 10 });
  await store.writeFile("ws-1", "a.txt", "12345678");

  // An overwrite larger than the remaining delta is rejected without damage.
  await assert.rejects(
    () => store.writeFile("ws-1", "a.txt", "12345678901"),
    /quota/i,
  );
  assert.equal(await store.readFile("ws-1", "a.txt"), "12345678");
  assert.equal(await store.getTotalUsage(), 8);

  // A new file exceeding remaining capacity is rejected and never listed.
  await assert.rejects(
    () => store.writeFile("ws-1", "b.txt", "abc"),
    /quota/i,
  );
  assert.equal(await store.readFile("ws-1", "a.txt"), "12345678");
  assert.deepEqual(
    (await store.listFiles("ws-1")).map((f) => f.path),
    ["a.txt"],
  );
  assert.equal(await store.getUsage("ws-1"), 8);

  // A zero-byte file is allowed and counts as zero bytes.
  await store.writeFile("ws-1", "empty.txt", "");
  assert.equal(await store.getUsage("ws-1"), 8);

  // Deleting frees bytes for later writes.
  const deleted = await store.deleteFile("ws-1", "a.txt");
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.reclaimedBytes, 8);
  assert.equal(await store.getUsage("ws-1"), 0);
  assert.equal(await store.getTotalUsage(), 0);
  await store.writeFile("ws-1", "c.txt", "0123456789");
  assert.equal(await store.getTotalUsage(), 10);
  assert.equal(await store.readFile("ws-1", "c.txt"), "0123456789");

  // Deleting a missing file is a safe no-op.
  const missing = await store.deleteFile("ws-1", "nope.txt");
  assert.equal(missing.deleted, false);
  assert.equal(missing.totalUsage, 10);

  // Quota is shared across workspaces in a namespace.
  await assert.rejects(
    () => store.writeFile("ws-2", "x.txt", "x"),
    /quota/i,
  );

  // Purge deletes all files, reclaims quota and removes leftover blobs.
  const purged = await store.purgeWorkspace("ws-1");
  assert.equal(purged.removedFiles, 2); // c.txt and empty.txt
  assert.equal(purged.reclaimedBytes, 10);
  assert.equal(purged.totalUsage, 0);
  assert.deepEqual(await store.listFiles("ws-1"), []);
  assert.deepEqual(await store.restoreWorkspace("ws-1"), {
    workspaceId: "ws-1",
    files: [],
    usage: 0,
  });
  assert.equal(await store.getTotalUsage(), 0);

  // No blob keys remain after purge, so purge truly reclaimed storage.
  assert.deepEqual(await storage.list("sudoloco-guest:blob:ws-1:"), []);

  // Full quota is available again after purge.
  await store.writeFile("ws-2", "full.txt", "0123456789");
  assert.equal(await store.getTotalUsage(), 10);

  await assert.throws(
    () => createBrowserWorkspaceStore({ storage, quotaBytes: 0 }),
    /quota/i,
  );
  await assert.throws(
    () => createBrowserWorkspaceStore({}),
    /storage adapter/i,
  );
});

test("FR-033 path confinement rejects traversal, absolute and control paths", async () => {
  const storage = createMemoryStorage();
  const store = createBrowserWorkspaceStore({ storage });
  const badPaths = [
    "",
    "/etc/passwd",
    "..",
    "../secret",
    "a/../../secret",
    "a/../b",
    "./../b",
    "a\\..\\b",
    "a/b\u0000c",
    "bad\nname",
    "bad\tname",
    "bad\u007fname",
    "x".repeat(1025),
    "a/".repeat(600) + "b",
    ".",
    "./",
  ];
  for (const path of badPaths) {
    await assert.rejects(
      () => store.writeFile("ws-1", path, "data"),
      /Invalid workspace path/,
      `write should reject ${JSON.stringify(path)}`,
    );
    await assert.rejects(
      () => store.readFile("ws-1", path),
      /Invalid workspace path/,
      `read should reject ${JSON.stringify(path)}`,
    );
    await assert.rejects(
      () => store.deleteFile("ws-1", path),
      /Invalid workspace path/,
      `delete should reject ${JSON.stringify(path)}`,
    );
  }
  assert.deepEqual(await store.listFiles("ws-1"), []);

  for (const workspaceId of ["", ".", "..", "../ws", "a/b", "ws 1", "ws\n1"]) {
    await assert.rejects(
      () => store.writeFile(workspaceId, "a.txt", "data"),
      /Invalid workspace id/,
    );
    await assert.rejects(() => store.purgeWorkspace(workspaceId), /Invalid workspace id/);
  }

  // Valid nested names still work.
  await store.writeFile("ws-1", "a/./b/c.txt", "ok");
  assert.equal(await store.readFile("ws-1", "a/b/c.txt"), "ok");
});

test("FR-033 fails closed on corrupt manifests and missing blobs", async () => {
  const storage = createMemoryStorage();
  const store = createBrowserWorkspaceStore({ storage });
  await store.writeFile("ws-1", "a.txt", "hello");

  // Tamper with a blob so indexed size no longer matches content.
  const blobKeys = await storage.list("sudoloco-guest:blob:ws-1:");
  assert.equal(blobKeys.length, 1);
  const [blobKey] = blobKeys;
  await storage.set(blobKey, "changed");
  await assert.rejects(() => store.readFile("ws-1", "a.txt"), /Corrupt workspace file/);
  await assert.rejects(() => store.restoreWorkspace("ws-1"), /Corrupt workspace file/);

  // Delete a blob behind the manifest's back.
  await storage.delete(blobKey);
  await assert.rejects(
    () => store.readFile("ws-1", "a.txt"),
    /content missing/,
  );
  await assert.rejects(
    () => store.restoreWorkspace("ws-1"),
    /content missing/,
  );

  // Corrupt manifest JSON fails closed.
  await storage.set("sudoloco-guest:manifest", "{not json");
  await assert.rejects(() => store.listFiles("ws-1"), /Corrupt workspace manifest/);
});

test("FR-033 concurrent writes are serialized within quota without lost updates", async () => {
  const storage = createMemoryStorage();
  const store = createBrowserWorkspaceStore({ storage, quotaBytes: 30 });

  const results = await Promise.allSettled([
    store.writeFile("ws-1", "a.txt", "1234567890"),
    store.writeFile("ws-1", "b.txt", "1234567890"),
    store.writeFile("ws-1", "c.txt", "1234567890"),
    store.writeFile("ws-1", "d.txt", "1234567890"),
  ]);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 3);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason.message, /quota/i);

  const listed = await store.listFiles("ws-1");
  assert.equal(listed.length, 3);
  assert.equal(await store.getUsage("ws-1"), 30);
  assert.equal(await store.getTotalUsage(), 30);
  for (const entry of listed)
    assert.equal(await store.readFile("ws-1", entry.path), "1234567890");
});

test("FR-033 overwrite leaves previous content intact when manifest save fails", async () => {
  const base = createMemoryStorage();
  let failManifest = false;
  const storage = {
    ...base,
    async set(key, value) {
      if (failManifest && key === "sudoloco-guest:manifest")
        throw new Error("injected manifest save failure");
      return base.set(key, value);
    },
  };
  const store = createBrowserWorkspaceStore({ storage });
  await store.writeFile("ws-1", "a.txt", "old content");
  const keysBefore = await storage.list("sudoloco-guest:blob:ws-1:");

  failManifest = true;
  await assert.rejects(
    () => store.writeFile("ws-1", "a.txt", "new content"),
    /Workspace write failed/,
  );
  failManifest = false;

  assert.equal(await store.readFile("ws-1", "a.txt"), "old content");
  assert.equal(await store.getUsage("ws-1"), 11);
  assert.equal(await store.getTotalUsage(), 11);
  assert.deepEqual(
    await storage.list("sudoloco-guest:blob:ws-1:"),
    keysBefore,
  );
});

test("FR-033 purge leaves workspace intact when manifest save fails", async () => {
  const base = createMemoryStorage();
  let failManifest = false;
  const storage = {
    ...base,
    async set(key, value) {
      if (failManifest && key === "sudoloco-guest:manifest")
        throw new Error("injected manifest save failure");
      return base.set(key, value);
    },
  };
  const store = createBrowserWorkspaceStore({ storage });
  await store.writeFile("ws-1", "a.txt", "keep me");

  failManifest = true;
  await assert.rejects(() => store.purgeWorkspace("ws-1"), /manifest save failure/);
  failManifest = false;

  assert.equal(await store.readFile("ws-1", "a.txt"), "keep me");
  assert.equal(await store.getUsage("ws-1"), 7);
  assert.equal((await storage.list("sudoloco-guest:blob:ws-1:")).length, 1);
});

test("FR-033 deleteFile reports usage of remaining files", async () => {
  const storage = createMemoryStorage();
  const store = createBrowserWorkspaceStore({ storage });
  await store.writeFile("ws-1", "a.txt", "a");
  await store.writeFile("ws-1", "b.txt", "bbb");

  const deleted = await store.deleteFile("ws-1", "a.txt");
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.reclaimedBytes, 1);
  assert.equal(deleted.usage, 3);
  assert.equal(deleted.totalUsage, 3);
  assert.equal(await store.getUsage("ws-1"), 3);
  assert.equal(await store.readFile("ws-1", "b.txt"), "bbb");
  assert.deepEqual(
    (await store.listFiles("ws-1")).map((entry) => entry.path),
    ["b.txt"],
  );
});
