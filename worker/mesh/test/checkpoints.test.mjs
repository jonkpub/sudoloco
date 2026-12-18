// Pure-Node checks for FR-030 isolated workspace forks and FR-035 encrypted
// VM checkpoints.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  forkWorkspace,
  sealCheckpoint,
  openCheckpoint,
} from "../src/checkpoints.mjs";

const NOW = 1_700_000_000_000;
const KEY = new Uint8Array(32).fill(7);
const OTHER_KEY = new Uint8Array(32).fill(9);

const baseline = () => ({
  files: {
    "README.md": "hello",
    "src/app.js": { content: "export const a = 1;", mode: 0o644 },
    "src/nested/config.json": { env: "dev", list: [1, 2, 3] },
    ".env": "DB_PASSWORD=do-not-copy",
    ".env.local": "SECRET=1",
    ".ssh/id_ed25519": "private-key-material",
    ".ssh/known_hosts": "github.com ssh-ed25519 AAAA",
    "keys/id_ed25519.pub": "ssh-ed25519 AAAA",
    "certs/server.pem": "-----BEGIN CERTIFICATE-----",
    "certs/server.key": "-----BEGIN PRIVATE KEY-----",
    "config/github-token.txt": "ghp_live_secret",
    "config/client_secret.json": "{}",
    ".sudoloco/identity.json": '{"device":"private"}',
  },
});

const options = (overrides = {}) => ({
  checkpointId: "ckpt-1",
  machineId: "machine-1",
  policyRevision: "rev-7",
  state: {
    files: { "src/app.js": "export const a = 1;" },
    env: { API_TOKEN: "tok-live", HOME: "/home/guest" },
    metadata: { name: "guest", secret: "shh" },
  },
  now: NOW,
  ...overrides,
});

// ---------- FR-030: isolated writable workspace forks ----------

test("FR-030 forks isolate edits from each other and the baseline", async () => {
  const source = baseline();
  const forkA = await forkWorkspace(source, {
    forkId: "fork-a",
    ownerTaskId: "task-a",
  });
  const forkB = await forkWorkspace(source, {
    forkId: "fork-b",
    ownerTaskId: "task-b",
  });

  assert.equal(forkA.forkId, "fork-a");
  assert.equal(forkA.ownerTaskId, "task-a");
  assert.equal(forkB.forkId, "fork-b");
  assert.equal(forkB.ownerTaskId, "task-b");
  assert.match(forkA.baselineDigest, /^[0-9a-f]{64}$/);
  assert.equal(forkA.baselineDigest, forkB.baselineDigest);
  assert.notEqual(forkA.files, forkB.files);

  // Mutating fork A's text and nested objects must not touch fork B or source.
  forkA.files["README.md"] = "changed by A";
  forkA.files["src/app.js"].content = "export const a = 2;";
  forkA.files["src/nested/config.json"].list.push(99);
  forkA.files["src/extra.js"] = "new file";
  delete forkA.files["src/nested/config.json"].env;

  assert.equal(forkB.files["README.md"], "hello");
  assert.equal(forkB.files["src/app.js"].content, "export const a = 1;");
  assert.deepEqual(forkB.files["src/nested/config.json"].list, [1, 2, 3]);
  assert.equal(forkB.files["src/nested/config.json"].env, "dev");
  assert.equal(forkB.files["src/extra.js"], undefined);

  assert.equal(source.files["README.md"], "hello");
  assert.equal(source.files["src/app.js"].content, "export const a = 1;");
  assert.deepEqual(source.files["src/nested/config.json"].list, [1, 2, 3]);
  assert.equal(source.files["src/nested/config.json"].env, "dev");

  // Mutating fork B back must not affect fork A.
  forkB.files["README.md"] = "changed by B";
  assert.equal(forkA.files["README.md"], "changed by A");
});

test("FR-030 strips inherited credential and identity paths", async () => {
  const fork = await forkWorkspace(baseline(), {
    forkId: "fork-1",
    ownerTaskId: "task-1",
  });
  for (const secret of [
    ".env",
    ".env.local",
    ".ssh/id_ed25519",
    ".ssh/known_hosts",
    "keys/id_ed25519.pub",
    "certs/server.pem",
    "certs/server.key",
    "config/github-token.txt",
    "config/client_secret.json",
    ".sudoloco/identity.json",
  ]) {
    assert.equal(fork.files[secret], undefined, secret);
    assert.ok(fork.strippedPaths.includes(secret), secret);
  }
  for (const kept of [
    "README.md",
    "src/app.js",
    "src/nested/config.json",
  ]) {
    assert.ok(fork.files[kept], kept);
    assert.equal(fork.strippedPaths.includes(kept), false);
  }
  const serialized = JSON.stringify(fork);
  assert.equal(serialized.includes("do-not-copy"), false);
  assert.equal(serialized.includes("private-key-material"), false);
  assert.equal(serialized.includes("ghp_live_secret"), false);
});

test("FR-030 accepts direct file maps and rejects unsafe baselines", async () => {
  const direct = await forkWorkspace(
    { "a.txt": "A", ".env": "X" },
    { forkId: "f", ownerTaskId: "t" },
  );
  assert.deepEqual(direct.files, { "a.txt": "A" });
  assert.deepEqual(direct.strippedPaths, [".env"]);

  for (const path of ["../escape", "/abs/path", "a\\b"]) {
    await assert.rejects(() =>
      forkWorkspace({ [path]: "x" }, { forkId: "f", ownerTaskId: "t" }),
    );
  }
  await assert.rejects(() =>
    forkWorkspace(baseline(), { forkId: "", ownerTaskId: "t" }),
  );
  await assert.rejects(() => forkWorkspace(null, { forkId: "f", ownerTaskId: "t" }));
});

test("FR-030 rejects prototype-key baseline paths and strips extra credential files", async () => {
  for (const path of [
    "__proto__",
    "constructor",
    "prototype",
    "dir/__proto__",
    "a/constructor",
    "a/prototype",
  ]) {
    await assert.rejects(() =>
      forkWorkspace({ files: { [path]: "x" } }, { forkId: "f", ownerTaskId: "t" }),
    );
    await assert.rejects(() =>
      forkWorkspace([{ path, content: "x" }], { forkId: "f", ownerTaskId: "t" }),
    );
  }
  const fork = await forkWorkspace(
    {
      files: {
        "keys/id_ecdsa": "ecdsa-private",
        "keys/id_dsa": "dsa-private",
        "keys/id_ecdsa.pub": "ssh-ed25519 AAAA",
        ".netrc": "machine example login u password p",
        ".git-credentials": "https://user:pass@example.invalid",
        "nested/.netrc": "machine nested password p",
        "ok.txt": "keep",
      },
    },
    { forkId: "f", ownerTaskId: "t" },
  );
  assert.deepEqual(fork.files, { "ok.txt": "keep" });
  for (const stripped of [
    "keys/id_ecdsa",
    "keys/id_dsa",
    "keys/id_ecdsa.pub",
    ".netrc",
    ".git-credentials",
    "nested/.netrc",
  ]) {
    assert.ok(fork.strippedPaths.includes(stripped), stripped);
  }
  assert.equal(JSON.stringify(fork).includes("ecdsa-private"), false);
  assert.equal(JSON.stringify(fork).includes("password p"), false);
});

test("FR-030 caps baseline file count", async () => {
  const makeFiles = (count) => {
    const files = {};
    for (let i = 0; i < count; i++) files[`file-${i}.txt`] = "x";
    return files;
  };
  const fork = await forkWorkspace(
    { files: makeFiles(1_000) },
    { forkId: "f", ownerTaskId: "t" },
  );
  assert.equal(Object.keys(fork.files).length, 1_000);
  await assert.rejects(() =>
    forkWorkspace(
      { files: makeFiles(1_001) },
      { forkId: "f", ownerTaskId: "t" },
    ),
  );
  const arrayBaseline = Array.from({ length: 1_001 }, (_, i) => ({
    path: `file-${i}.txt`,
    content: "x",
  }));
  await assert.rejects(() =>
    forkWorkspace(arrayBaseline, { forkId: "f", ownerTaskId: "t" }),
  );
});

// ---------- FR-035: encrypted VM checkpoints ----------

test("FR-035 seals and opens a checkpoint round-trip", async () => {
  const sealed = await sealCheckpoint(KEY, options());
  assert.equal(sealed.version, "sudoloco-checkpoint-v1");
  assert.equal(sealed.checkpointId, "ckpt-1");
  assert.equal(sealed.machineId, "machine-1");
  assert.equal(sealed.policyRevision, "rev-7");
  assert.equal(sealed.createdAt, NOW);
  assert.match(sealed.iv, /^[A-Za-z0-9+/]+=*$/);
  assert.equal(atob(sealed.iv).length, 12);
  assert.ok(sealed.ciphertext.length > 0);
  assert.ok(Array.isArray(sealed.strippedKeys));

  const opened = await openCheckpoint(KEY, sealed, {
    expectedMachineId: "machine-1",
    expectedPolicyRevision: "rev-7",
  });
  assert.equal(opened.checkpointId, "ckpt-1");
  assert.equal(opened.machineId, "machine-1");
  assert.equal(opened.policyRevision, "rev-7");
  assert.equal(opened.createdAt, NOW);
  assert.deepEqual(opened.state.files, { "src/app.js": "export const a = 1;" });
  assert.equal(opened.state.env.HOME, "/home/guest");
  assert.equal(opened.state.metadata.name, "guest");

  // Every seal uses a fresh random IV.
  const again = await sealCheckpoint(KEY, options());
  assert.notEqual(again.iv, sealed.iv);
  assert.notEqual(again.ciphertext, sealed.ciphertext);
});

test("FR-035 strips secret fields from checkpoint state", async () => {
  const sealed = await sealCheckpoint(
    KEY,
    options({
      state: {
        files: { "src/app.js": "ok" },
        env: { API_TOKEN: "tok-live", HOME: "/home/guest" },
        credentials: { password: "hunter2", region: "eu" },
        nested: [{ privateKey: "PEM", label: "safe" }],
        metadata: { secret: "shh", name: "guest" },
      },
    }),
  );
  for (const key of [
    "env.API_TOKEN",
    "credentials",
    "nested[0].privateKey",
    "metadata.secret",
  ]) {
    assert.ok(sealed.strippedKeys.includes(key), key);
  }
  assert.equal(JSON.stringify(sealed).includes("tok-live"), false);
  assert.equal(JSON.stringify(sealed).includes("hunter2"), false);
  assert.equal(JSON.stringify(sealed).includes("shh"), false);

  const opened = await openCheckpoint(KEY, sealed, {
    expectedMachineId: "machine-1",
    expectedPolicyRevision: "rev-7",
  });
  assert.equal(opened.state.env.HOME, "/home/guest");
  assert.equal(opened.state.env.API_TOKEN, undefined);
  assert.equal(opened.state.credentials, undefined);
  assert.equal(opened.state.nested[0].label, "safe");
  assert.equal(opened.state.nested[0].privateKey, undefined);
  assert.equal(opened.state.metadata.name, "guest");
  assert.equal(opened.state.metadata.secret, undefined);
  assert.deepEqual(opened.strippedKeys, sealed.strippedKeys);
});

test("FR-035 rejects tampered ciphertext, IV and metadata", async () => {
  const sealed = await sealCheckpoint(KEY, options());
  const openOptions = {
    expectedMachineId: "machine-1",
    expectedPolicyRevision: "rev-7",
  };

  const flip = (b64, index) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    bytes[index] ^= 0x01;
    return btoa(String.fromCharCode(...bytes));
  };

  // Tampered ciphertext (first and last bytes, including GCM tag).
  for (const index of [0, atob(sealed.ciphertext).length - 1]) {
    const tampered = {
      ...sealed,
      ciphertext: flip(sealed.ciphertext, index),
    };
    await assert.rejects(() => openCheckpoint(KEY, tampered, openOptions));
  }

  // Tampered IV.
  const badIv = { ...sealed, iv: flip(sealed.iv, 0) };
  await assert.rejects(() => openCheckpoint(KEY, badIv, openOptions));

  // Wrong IV length or malformed base64.
  for (const iv of [
    btoa("short"),
    btoa("x".repeat(16)),
    "not base64!",
    "",
  ]) {
    await assert.rejects(() =>
      openCheckpoint(KEY, { ...sealed, iv }, openOptions),
    );
  }

  // Tampered plaintext metadata fields are covered by AAD or payload check.
  await assert.rejects(() =>
    openCheckpoint(
      KEY,
      { ...sealed, checkpointId: "ckpt-2" },
      openOptions,
    ),
  );
  await assert.rejects(() =>
    openCheckpoint(
      KEY,
      { ...sealed, createdAt: NOW + 1 },
      openOptions,
    ),
  );

  // Tampered ciphertext with mismatched expected machine/policy.
  const tamperedMachine = { ...sealed, machineId: "machine-2" };
  await assert.rejects(() =>
    openCheckpoint(KEY, tamperedMachine, {
      expectedMachineId: "machine-2",
      expectedPolicyRevision: "rev-7",
    }),
  );

  // Wrong version and malformed envelope.
  await assert.rejects(() =>
    openCheckpoint(KEY, { ...sealed, version: 2 }, openOptions),
  );
  for (const bad of [null, undefined, [], {}, { ...sealed, strippedKeys: "x" }]) {
    await assert.rejects(() => openCheckpoint(KEY, bad, openOptions));
  }
});

test("FR-035 rejects wrong key, machine and policy revision", async () => {
  const sealed = await sealCheckpoint(KEY, options());

  await assert.rejects(() =>
    openCheckpoint(OTHER_KEY, sealed, {
      expectedMachineId: "machine-1",
      expectedPolicyRevision: "rev-7",
    }),
  );
  await assert.rejects(() =>
    openCheckpoint(KEY, sealed, {
      expectedMachineId: "machine-2",
      expectedPolicyRevision: "rev-7",
    }),
  );
  await assert.rejects(() =>
    openCheckpoint(KEY, sealed, {
      expectedMachineId: "machine-1",
      expectedPolicyRevision: "rev-8",
    }),
  );
  // Flipping the sealed policy revision and trusting the new one still fails
  // because the AAD changes.
  await assert.rejects(() =>
    openCheckpoint(
      KEY,
      { ...sealed, policyRevision: "rev-8" },
      { expectedMachineId: "machine-1", expectedPolicyRevision: "rev-8" },
    ),
  );

  // Invalid keys fail closed.
  for (const badKey of [
    undefined,
    "short",
    new Uint8Array(16),
    new Uint8Array(31),
    new Uint8Array(33),
  ]) {
    await assert.rejects(() =>
      openCheckpoint(badKey, sealed, {
        expectedMachineId: "machine-1",
        expectedPolicyRevision: "rev-7",
      }),
    );
  }
});

test("FR-035 validates checkpoint inputs and supports numeric revisions", async () => {
  const sealed = await sealCheckpoint(KEY, options({ policyRevision: 12 }));
  assert.equal(sealed.policyRevision, 12);
  const opened = await openCheckpoint(KEY, sealed, {
    expectedMachineId: "machine-1",
    expectedPolicyRevision: 12,
  });
  assert.equal(opened.policyRevision, 12);

  // Accepts a 32-byte string key as well as bytes.
  const stringKey = "k".repeat(32);
  const fromString = await sealCheckpoint(stringKey, options());
  const reopened = await openCheckpoint(stringKey, fromString, {
    expectedMachineId: "machine-1",
    expectedPolicyRevision: "rev-7",
  });
  assert.equal(reopened.checkpointId, "ckpt-1");

  // Cyclic state and missing or invalid fields fail closed.
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  await assert.rejects(() => sealCheckpoint(KEY, options({ state: cyclic })));
  await assert.rejects(() =>
    sealCheckpoint(KEY, options({ checkpointId: "" })),
  );
  await assert.rejects(() =>
    sealCheckpoint(KEY, options({ machineId: "" })),
  );
  await assert.rejects(() =>
    sealCheckpoint(KEY, options({ policyRevision: -1 })),
  );
  await assert.rejects(() =>
    sealCheckpoint(KEY, options({ now: -1 })),
  );
  await assert.rejects(() =>
    sealCheckpoint(KEY, options({ state: undefined })),
  );
  await assert.rejects(() =>
    sealCheckpoint(new Uint8Array(16), options()),
  );
});

test("FR-035 caps serialized checkpoint state size before encryption", async () => {
  await assert.rejects(() =>
    sealCheckpoint(
      KEY,
      options({
        state: { files: { "big.txt": "x".repeat(1024 * 1024) } },
      }),
    ),
    /size|large|exceed/i,
  );
});
