// Pure-Node checks for FR-031 resumable transfers and FR-034 structured event
// streams.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  EVENT_KINDS,
  createResumableTransfer,
  recordVerifiedChunk,
  computeMissingRanges,
  assembleTransfer,
  createMachineEventStream,
} from "../src/streams.mjs";

const NOW = 1_700_000_000_000;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const payload = Buffer.from("hello world");
const transfer = (overrides = {}) =>
  createResumableTransfer({
    transferId: "transfer-1",
    totalBytes: payload.length,
    chunkSize: 4,
    expectedDigest: sha256(payload),
    expiresAt: NOW + 10_000,
    ...overrides,
  });

const chunkAt = (bytes, offset, length, now = NOW) => {
  const data = Buffer.from(bytes.subarray(offset, offset + length));
  return {
    offset,
    data,
    chunkDigest: sha256(data),
    now,
  };
};

// ---------- FR-031: resumable transfers ----------

test("FR-031 resumes after disconnect and requests only missing ranges", async () => {
  const state = transfer();
  assert.deepEqual(computeMissingRanges(state, NOW), [
    { start: 0, end: payload.length },
  ]);

  // Deliver the first two chunks, then simulate a disconnect by keeping only
  // the durable transfer state.
  await recordVerifiedChunk(state, chunkAt(payload, 0, 4));
  await recordVerifiedChunk(state, chunkAt(payload, 4, 4));
  assert.equal(state.consumed, false);
  assert.equal(state.status, "open");

  const missing = computeMissingRanges(state, NOW + 500);
  assert.equal(missing.length, 1);
  assert.deepEqual(missing, [{ start: 8, end: 11 }]);
  assert.equal(missing[0].offset, 8);
  assert.equal(missing[0].length, 3);

  // Missing ranges never include already verified bytes even when a middle
  // chunk lands first.
  const outOfOrder = transfer();
  await recordVerifiedChunk(outOfOrder, chunkAt(payload, 4, 4));
  assert.deepEqual(computeMissingRanges(outOfOrder, NOW), [
    { start: 0, end: 4 },
    { start: 8, end: 11 },
  ]);

  await recordVerifiedChunk(state, chunkAt(payload, 8, 3));
  assert.deepEqual(computeMissingRanges(state, NOW + 501), []);

  const assembled = await assembleTransfer(state, NOW + 502);
  assert.deepEqual(Buffer.from(assembled), payload);
  assert.equal(assembled.transferId, "transfer-1");
  assert.equal(assembled.digest, sha256(payload));
  assert.equal(assembled.bytes, payload.length);
  assert.equal(assembled.consumed, true);
  assert.equal(state.consumed, true);
  assert.equal(state.status, "consumed");
});

test("FR-031 rejects corrupted chunks, bad bounds and conflicting overlaps", async () => {
  const state = transfer();

  // Corrupted digest is rejected and leaves the transfer untouched.
  const badDigest = chunkAt(payload, 0, 4);
  badDigest.chunkDigest = "0".repeat(64);
  await assert.rejects(
    () => recordVerifiedChunk(state, badDigest),
    /digest/i,
  );
  assert.equal(state.chunks.length, 0);
  assert.deepEqual(computeMissingRanges(state, NOW), [
    { start: 0, end: payload.length },
  ]);

  // Out-of-bounds chunks fail before digest acceptance.
  const overrun = Buffer.from("xyz");
  await assert.rejects(() =>
    recordVerifiedChunk(state, {
      offset: 9,
      data: overrun,
      chunkDigest: sha256(overrun),
      now: NOW,
    }),
  );
  await assert.rejects(() =>
    recordVerifiedChunk(state, {
      ...chunkAt(payload, 0, 4),
      offset: -1,
    }),
  );
  await assert.rejects(() =>
    recordVerifiedChunk(state, {
      offset: 0,
      data: Buffer.alloc(5),
      chunkDigest: sha256(Buffer.alloc(5)),
      now: NOW,
    }),
  );

  await recordVerifiedChunk(state, chunkAt(payload, 0, 4));
  // Exact retransmission is idempotent.
  await recordVerifiedChunk(state, chunkAt(payload, 0, 4));
  assert.equal(state.chunks.length, 1);

  // Conflicting overlap at the same offset is rejected.
  const conflict = {
    offset: 0,
    data: Buffer.from("XXXX"),
    chunkDigest: sha256(Buffer.from("XXXX")),
    now: NOW,
  };
  await assert.rejects(
    () => recordVerifiedChunk(state, conflict),
    /overlap/i,
  );
  // Partial overlap is also rejected.
  await assert.rejects(
    () =>
      recordVerifiedChunk(state, {
        offset: 2,
        data: Buffer.from("llo "),
        chunkDigest: sha256(Buffer.from("llo ")),
        now: NOW,
      }),
    /overlap/i,
  );
  assert.deepEqual(computeMissingRanges(state, NOW), [
    { start: 4, end: payload.length },
  ]);
});

test("FR-031 rejects expired grants and refuses incomplete assembly", async () => {
  const state = transfer({ expiresAt: NOW + 100 });
  await recordVerifiedChunk(state, chunkAt(payload, 0, 4, NOW + 50));

  // Expiry boundary is strict: now must be < expiresAt.
  assert.throws(() => computeMissingRanges(state, NOW + 100), /expired/i);
  await assert.rejects(
    () => recordVerifiedChunk(state, chunkAt(payload, 4, 4, NOW + 100)),
    /expired/i,
  );
  await assert.rejects(() => assembleTransfer(state, NOW + 100), /expired/i);

  // Still live before expiry, but incomplete.
  await assert.rejects(() => assembleTransfer(state, NOW + 99), /incomplete/i);

  // Expired state can never be resumed or assembled.
  assert.equal(state.consumed, false);
  await recordVerifiedChunk(state, chunkAt(payload, 4, 4, NOW + 99));
  await recordVerifiedChunk(state, chunkAt(payload, 8, 3, NOW + 99));
  await assert.rejects(() => assembleTransfer(state, NOW + 101), /expired/i);
});

test("FR-031 verifies the full digest and marks the grant consumed", async () => {
  const wrongExpected = transfer({ expectedDigest: "0".repeat(64) });
  for (const [offset, length] of [
    [0, 4],
    [4, 4],
    [8, 3],
  ]) {
    await recordVerifiedChunk(wrongExpected, chunkAt(payload, offset, length));
  }
  assert.deepEqual(computeMissingRanges(wrongExpected, NOW), []);
  await assert.rejects(
    () => assembleTransfer(wrongExpected, NOW + 1),
    /digest/i,
  );
  // A failed verification must not consume the grant.
  assert.equal(wrongExpected.consumed, false);
  assert.equal(wrongExpected.status, "open");

  const state = transfer();
  for (const [offset, length] of [
    [0, 4],
    [4, 4],
    [8, 3],
  ]) {
    await recordVerifiedChunk(state, chunkAt(payload, offset, length));
  }
  const assembled = await assembleTransfer(state, NOW + 1);
  assert.deepEqual(Buffer.from(assembled), payload);

  // Replay of assembly, missing-range queries or chunk ingestion is rejected.
  await assert.rejects(
    () => assembleTransfer(state, NOW + 2),
    /consumed/i,
  );
  assert.throws(() => computeMissingRanges(state, NOW + 2), /consumed/i);
  await assert.rejects(
    () => recordVerifiedChunk(state, chunkAt(payload, 0, 4)),
    /consumed/i,
  );
});

test("FR-031 re-verifies stored chunk data before assembly", async () => {
  const state = transfer();
  await recordVerifiedChunk(state, chunkAt(payload, 0, 4));
  await recordVerifiedChunk(state, chunkAt(payload, 4, 4));
  await recordVerifiedChunk(state, chunkAt(payload, 8, 3));
  // Tamper with retained chunk bytes; assembly must re-check each digest.
  state.chunks[1].data[0] ^= 0x01;
  await assert.rejects(() => assembleTransfer(state, NOW + 1), /digest/i);
  assert.equal(state.consumed, false);
});

test("FR-031 validates grant parameters", () => {
  assert.throws(() => createResumableTransfer(null));
  assert.throws(() => transfer({ transferId: "" }));
  assert.throws(() => transfer({ totalBytes: 0 }));
  assert.throws(() => transfer({ chunkSize: 0 }));
  assert.throws(() => transfer({ expectedDigest: "not-a-digest" }));
  assert.throws(() => transfer({ expiresAt: -1 }));
});

test("FR-031 caps transfer totalBytes, chunkSize and stream maxBuffer", () => {
  const maxTotal = 64 * 1024 * 1024;
  const maxChunk = 4 * 1024 * 1024;
  assert.doesNotThrow(() =>
    transfer({ totalBytes: maxTotal, chunkSize: maxChunk }),
  );
  assert.throws(
    () => transfer({ totalBytes: maxTotal + 1 }),
    (err) => err.status === 400,
  );
  assert.throws(
    () => transfer({ chunkSize: maxChunk + 1 }),
    (err) => err.status === 400,
  );
  // Existing transfer state is re-validated and fails closed too.
  const tampered = transfer();
  tampered.totalBytes = maxTotal + 1;
  assert.throws(
    () => computeMissingRanges(tampered, NOW),
    (err) => err.status === 400,
  );
  const tamperedChunk = transfer();
  tamperedChunk.chunkSize = maxChunk + 1;
  assert.throws(
    () => computeMissingRanges(tamperedChunk, NOW),
    (err) => err.status === 400,
  );

  assert.doesNotThrow(() =>
    createMachineEventStream({ machineId: "m", maxBuffer: 10_000 }),
  );
  assert.throws(
    () => createMachineEventStream({ machineId: "m", maxBuffer: 10_001 }),
    (err) => err.status === 400,
  );
});

// ---------- FR-034: structured machine event streams ----------

const reader = (extra = {}) => ({
  id: "peer-1",
  scopes: ["read"],
  ...extra,
});

test("FR-034 emits structured events with monotonic cursor IDs and bounded buffer", () => {
  const stream = createMachineEventStream({ machineId: "machine-1", maxBuffer: 3 });
  assert.deepEqual([...EVENT_KINDS], ["process", "log", "fs_change"]);

  const first = stream.publish({
    kind: "process",
    pid: 42,
    command: "make",
    at: NOW,
  });
  const second = stream.publish({
    kind: "log",
    line: "build complete",
    at: NOW + 1,
  });
  const third = stream.append("fs_change", { path: "dist/app.js", op: "write" }, NOW + 2);
  assert.deepEqual([first.id, second.id, third.id], [1, 2, 3]);
  assert.equal(stream.cursor, 3);

  stream.publish({ kind: "log", line: "fourth", now: NOW + 3 });
  stream.publish({ kind: "log", line: "fifth" }, { now: NOW + 4 });
  assert.equal(stream.events.length, 3);
  assert.deepEqual(
    stream.events.map((event) => event.id),
    [3, 4, 5],
  );
  assert.equal(stream.cursor, 5);

  assert.throws(() => stream.publish({ kind: "network", detail: "nope" }));
  assert.throws(() => stream.publish({ detail: "missing kind" }));
  assert.equal(stream.cursor, 5);
});

test("FR-034 redacts sensitive fields before storing and delivering", () => {
  const stream = createMachineEventStream({ machineId: "machine-1" });
  const source = {
    kind: "log",
    message: "request",
    token: "tok_live",
    secret: "s3cr3t",
    password: "hunter2",
    authorization: "Bearer live-token",
    privateKey: "-----BEGIN PRIVATE KEY-----",
    nested: {
      apiToken: "nested-token",
      clientSecret: "nested-secret",
      private_key: "nested-key",
      safe: "visible",
      list: [{ password: "inner-password", name: "keep" }],
    },
  };
  const stored = stream.publish(source, NOW);
  assert.equal(stored.token, "[redacted]");
  assert.equal(stored.secret, "[redacted]");
  assert.equal(stored.password, "[redacted]");
  assert.equal(stored.authorization, "[redacted]");
  assert.equal(stored.privateKey, "[redacted]");
  assert.equal(stored.nested.apiToken, "[redacted]");
  assert.equal(stored.nested.clientSecret, "[redacted]");
  assert.equal(stored.nested.private_key, "[redacted]");
  assert.equal(stored.nested.safe, "visible");
  assert.equal(stored.nested.list[0].password, "[redacted]");
  assert.equal(stored.nested.list[0].name, "keep");

  // The caller's object is not mutated and secrets never enter the buffer.
  assert.equal(source.token, "tok_live");
  const serialized = JSON.stringify(stream.events);
  for (const leaked of [
    "tok_live",
    "s3cr3t",
    "hunter2",
    "Bearer live-token",
    "BEGIN PRIVATE KEY",
    "nested-token",
    "nested-secret",
    "nested-key",
    "inner-password",
  ]) {
    assert.equal(serialized.includes(leaked), false, leaked);
  }

  const sub = stream.subscribe(reader(), {
    kinds: ["log"],
    cursor: 0,
    expiresAt: NOW + 1000,
    now: NOW,
  });
  assert.equal(sub.events.length, 1);
  assert.equal(sub.events[0].password, "[redacted]");
  assert.equal(
    JSON.stringify(sub.events).includes("hunter2"),
    false,
  );
  // Delivered copies are isolated from the stored buffer.
  sub.events[0].message = "mutated";
  assert.equal(stream.events[0].message, "request");
});

test("FR-034 replays missed events by cursor with kind filtering", () => {
  const stream = createMachineEventStream({ machineId: "machine-1" });
  stream.publish({ kind: "process", pid: 1 }, NOW);
  stream.publish({ kind: "log", line: "one" }, NOW + 1);
  stream.publish({ kind: "fs_change", path: "a" }, NOW + 2);
  stream.publish({ kind: "log", line: "two" }, NOW + 3);

  const all = stream.subscribe(reader(), {
    cursor: 1,
    expiresAt: NOW + 100,
    now: NOW + 4,
  });
  assert.deepEqual(
    all.events.map((event) => event.id),
    [2, 3, 4],
  );
  assert.equal(all.cursor, 4);

  const logsOnly = stream.subscribe(
    reader({ scopes: ["events.read"] }),
    {
      kinds: ["log"],
      cursor: 0,
      expiresAt: NOW + 100,
      now: NOW + 4,
    },
  );
  assert.deepEqual(
    logsOnly.events.map((event) => event.id),
    [2, 4],
  );
  assert.ok(logsOnly.events.every((event) => event.kind === "log"));

  // A future cursor suppresses replay, and cursor 0 after eviction only sees
  // the events still retained in the bounded buffer.
  const future = stream.subscribe(reader(), {
    cursor: 100,
    expiresAt: NOW + 100,
    now: NOW + 4,
  });
  assert.equal(future.events.length, 0);
  assert.equal(future.cursor, 100);

  const bounded = createMachineEventStream({
    machineId: "machine-1",
    maxBuffer: 2,
  });
  for (let i = 0; i < 4; i++) {
    bounded.publish({ kind: "log", line: `line-${i}` }, NOW + i);
  }
  const recovered = bounded.subscribe(reader(), {
    cursor: 0,
    expiresAt: NOW + 100,
    now: NOW + 10,
  });
  assert.deepEqual(
    recovered.events.map((event) => event.id),
    [3, 4],
  );
  assert.equal(recovered.cursor, 4);
});

test("FR-034 enforces read scope and lease expiry on missed and live events", () => {
  const stream = createMachineEventStream({ machineId: "machine-1" });
  stream.publish({ kind: "log", line: "before" }, NOW);

  assert.throws(
    () =>
      stream.subscribe({ id: "no-scope", scopes: ["write"] }, {
        expiresAt: NOW + 100,
        now: NOW,
      }),
    /scope/i,
  );
  assert.throws(() => stream.subscribe(null, { expiresAt: NOW + 100, now: NOW }));
  assert.throws(
    () =>
      stream.subscribe(reader(), {
        expiresAt: NOW,
        now: NOW,
      }),
    /expired/i,
  );

  const received = [];
  const peer = { id: "peer-1", scopes: ["read"] };
  const sub = stream.subscribe(
    peer,
    {
      kinds: ["log"],
      cursor: 0,
      expiresAt: NOW + 1000,
      now: NOW + 10,
    },
    (event) => received.push(event.id),
  );
  assert.deepEqual(sub.events.map((event) => event.id), [1]);

  // Live delivery while the lease is valid.
  stream.publish({ kind: "log", line: "live-1" }, NOW + 500);
  assert.deepEqual(received, [1, 2]);
  assert.equal(sub.cursor, 2);

  // Unrelated kinds are filtered for live delivery too.
  stream.publish({ kind: "process", pid: 9 }, NOW + 600);
  assert.equal(sub.events.length, 2);

  // Strict expiry cutoff: exactly at expiresAt no further event is delivered.
  stream.publish({ kind: "log", line: "at-expiry" }, NOW + 1000);
  assert.equal(sub.events.length, 2);
  assert.equal(sub.active, false);
  assert.equal(sub.expired, true);

  // Expired subscriber stays disconnected.
  stream.publish({ kind: "log", line: "after-expiry" }, NOW + 1001);
  assert.equal(sub.events.length, 2);
});

test("FR-034 stops live delivery immediately upon unsubscribe", () => {
  const stream = createMachineEventStream({ machineId: "machine-1" });
  const peerEvents = [];
  const peer = {
    id: "peer-1",
    scopes: ["read"],
    onEvent: (event) => peerEvents.push(event.id),
  };
  const sub = stream.subscribe(peer, {
    kinds: ["process", "log", "fs_change"],
    cursor: 0,
    expiresAt: NOW + 5000,
    now: NOW,
  });
  stream.publish({ kind: "process", pid: 1 }, NOW + 1);
  assert.deepEqual(peerEvents, [1]);
  assert.deepEqual(sub.events.map((event) => event.id), [1]);

  sub.unsubscribe();
  assert.equal(sub.active, false);
  assert.equal(sub.unsubscribed, true);
  stream.publish({ kind: "log", line: "not delivered" }, NOW + 2);
  assert.deepEqual(peerEvents, [1]);
  assert.deepEqual(sub.events.map((event) => event.id), [1]);
});

test("FR-034 validates stream and subscription input", () => {
  assert.throws(() => createMachineEventStream());
  assert.throws(() => createMachineEventStream({ machineId: "" }));
  assert.throws(() =>
    createMachineEventStream({ machineId: "m", maxBuffer: 0 }),
  );

  const stream = createMachineEventStream({ machineId: "m" });
  assert.throws(() =>
    stream.subscribe(reader(), {
      kinds: [],
      expiresAt: NOW + 10,
      now: NOW,
    }),
  );
  assert.throws(() =>
    stream.subscribe(reader(), {
      kinds: ["unknown"],
      expiresAt: NOW + 10,
      now: NOW,
    }),
  );
  assert.throws(() =>
    stream.subscribe(reader(), {
      cursor: -1,
      expiresAt: NOW + 10,
      now: NOW,
    }),
  );
  assert.throws(() =>
    stream.subscribe(reader(), {
      cursor: 0,
      expiresAt: NOW + 10,
      now: NOW + 10,
    }),
  );
  assert.throws(() => stream.publish({ kind: "log", value: 1n }));
});
