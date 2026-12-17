// Exercise compute mesh topology snapshots and link revocation (FR-032) and
// hardware executor attestation verification (FR-040).
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  createMeshTopologyTracker,
  issueAttestationChallenge,
  registerLink,
  revokeLink,
  snapshotTopology,
  verifyHardwareAttestation,
} from "../src/attestation.mjs";

const NOW = 1_750_000_000_000;

function makeHardwareKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const trustedHardwareKeyHex = spki.subarray(spki.length - 32).toString("hex");
  return {
    trustedHardwareKeyHex,
    signQuote(quote) {
      const statement = JSON.stringify([
        "sudoloco-attest-v1",
        quote.nodeId,
        quote.challengeNonce,
        quote.measurement,
        quote.hardwareModel,
        quote.issuedAt,
        quote.expiresAt,
      ]);
      return sign(null, Buffer.from(statement), privateKey).toString("hex");
    },
  };
}

function makeQuote(challenge, overrides = {}) {
  return {
    nodeId: challenge.nodeId,
    challengeNonce: challenge.challengeNonce,
    measurement: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    hardwareModel: "Secure Enclave / TPM 2.0",
    issuedAt: NOW,
    expiresAt: NOW + 30_000,
    ...overrides,
  };
}

test("FR-032: topology snapshot exposes sanitized nodes, links and revocation state", () => {
  const tracker = createMeshTopologyTracker();
  registerLink(tracker, {
    linkId: "link-1",
    sourceNode: "owner-laptop",
    targetNode: "gpu-node",
    purpose: "stream model output",
    progress: 40,
    expiresAt: NOW + 60_000,
    grantId: "grant-1",
    token: "RAW_SECRET_TOKEN",
    key: "RAW_PRIVATE_KEY",
    secret: "RAW_SECRET_VALUE",
  });
  registerLink(tracker, {
    linkId: "link-2",
    sourceNode: "gpu-node",
    targetNode: "archive-node",
    purpose: "checkpoint backup",
    progress: 100,
    expiresAt: NOW + 120_000,
    grantId: "grant-2",
  });
  registerLink(tracker, {
    linkId: "link-3",
    sourceNode: "owner-laptop",
    targetNode: "old-node",
    purpose: "expired link",
    progress: 10,
    expiresAt: NOW - 1,
    grantId: "grant-3",
  });

  const nodes = [
    {
      id: "owner-laptop",
      status: "available",
      endpointId: "a".repeat(64),
      token: "NODE_RAW_TOKEN",
    },
    { id: "gpu-node", status: "available" },
    "archive-node",
  ];

  const before = snapshotTopology(tracker, nodes, NOW);
  assert.deepEqual(before.nodes, [
    { id: "archive-node", status: "unknown" },
    { id: "gpu-node", status: "available" },
    { id: "owner-laptop", status: "available" },
  ]);
  assert.equal(before.links.length, 3);
  const inspected = before.links.find((link) => link.linkId === "link-1");
  assert.equal(inspected.sourceNode, "owner-laptop");
  assert.equal(inspected.targetNode, "gpu-node");
  assert.equal(inspected.purpose, "stream model output");
  assert.equal(inspected.progress, 40);
  assert.equal(inspected.expiresAt, NOW + 60_000);
  assert.equal(inspected.status, "active");
  assert.equal(before.activeLinks.length, 2);
  assert.equal(before.revokedLinks.length, 0);
  assert.ok(before.activeLinks.every((link) => link.linkId !== "link-3"));

  const serialized = JSON.stringify(before);
  for (const secret of [
    "RAW_SECRET_TOKEN",
    "RAW_PRIVATE_KEY",
    "RAW_SECRET_VALUE",
    "NODE_RAW_TOKEN",
    "a".repeat(64),
    "token",
    "secret",
  ]) {
    assert.equal(serialized.includes(secret), false, `snapshot leaked ${secret}`);
  }

  const revoked = revokeLink(tracker, "link-1", { actor: "owner", at: NOW + 1 });
  assert.equal(revoked.linkId, "link-1");
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.revokedAt, NOW + 1);
  assert.equal(revoked.revokedBy, "owner");

  const after = snapshotTopology(tracker, nodes, NOW + 2);
  const revokedView = after.links.find((link) => link.linkId === "link-1");
  assert.equal(revokedView.status, "revoked");
  assert.equal(revokedView.revokedAt, NOW + 1);
  assert.equal(revokedView.revokedBy, "owner");
  assert.equal(after.activeLinks.some((link) => link.linkId === "link-1"), false);
  assert.equal(after.revokedLinks.some((link) => link.linkId === "link-1"), true);
  assert.equal(after.activeLinks.length, 1);
  assert.equal(after.activeLinks[0].linkId, "link-2");
  assert.equal(after.revokedLinks.length, 1);

  // Revoked links cannot be reactivated by re-registering the same ID.
  assert.throws(
    () =>
      registerLink(tracker, {
        linkId: "link-1",
        sourceNode: "owner-laptop",
        targetNode: "gpu-node",
        purpose: "reactivate",
        expiresAt: NOW + 60_000,
      }),
    (error) => error.status === 409,
  );
  assert.throws(
    () => revokeLink(tracker, "missing-link", { actor: "owner", at: NOW }),
    (error) => error.status === 404,
  );
});

test("FR-032: re-registering an active link updates progress and expiry", () => {
  const tracker = createMeshTopologyTracker();
  registerLink(tracker, {
    linkId: "link-1",
    sourceNode: "a",
    targetNode: "b",
    purpose: "transfer",
    progress: 10,
    expiresAt: NOW + 1000,
    grantId: "grant-a",
  });
  registerLink(tracker, {
    linkId: "link-1",
    sourceNode: "a",
    targetNode: "b",
    purpose: "transfer",
    progress: 75,
    expiresAt: NOW + 5000,
    grantId: "grant-a",
  });
  const snapshot = snapshotTopology(tracker, [], NOW);
  assert.equal(snapshot.links.length, 1);
  assert.equal(snapshot.links[0].progress, 75);
  assert.equal(snapshot.links[0].expiresAt, NOW + 5000);
  assert.equal(snapshot.activeLinks.length, 1);
});

test("FR-040: valid hardware attestation verifies and consumes its nonce", async () => {
  const hw = makeHardwareKey();
  const challenge = issueAttestationChallenge({
    nodeId: "exec-1",
    ttlMs: 30_000,
    now: NOW,
  });
  assert.equal(challenge.nodeId, "exec-1");
  assert.equal(challenge.expiresAt, NOW + 30_000);
  assert.match(challenge.challengeNonce, /^[0-9a-f]{64}$/);

  const quote = makeQuote(challenge);
  const signature = hw.signQuote(quote);
  const consumedNonces = new Set();

  const verified = await verifyHardwareAttestation({
    quote,
    signature,
    trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
    expectedChallenge: challenge,
    approvedMeasurements: [
      "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      quote.measurement,
    ],
    consumedNonces,
    now: NOW + 1000,
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.nodeId, "exec-1");
  assert.equal(verified.measurement, quote.measurement);
  assert.equal(verified.hardwareModel, quote.hardwareModel);
  assert.equal(consumedNonces.has(challenge.challengeNonce), true);
});

test("FR-040: mismatched measurement is rejected even with a valid signature", async () => {
  const hw = makeHardwareKey();
  const challenge = issueAttestationChallenge({ nodeId: "exec-1", now: NOW });
  const quote = makeQuote(challenge, { measurement: "sha256:unapproved" });
  const signature = hw.signQuote(quote);

  await assert.rejects(
    verifyHardwareAttestation({
      quote,
      signature,
      trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
      expectedChallenge: challenge,
      approvedMeasurements: ["sha256:approved-only"],
      consumedNonces: new Set(),
      now: NOW + 1000,
    }),
    (error) => error.status === 403,
  );
});

test("FR-040: expired quote is rejected even with a valid signature", async () => {
  const hw = makeHardwareKey();
  const challenge = issueAttestationChallenge({ nodeId: "exec-1", now: NOW, ttlMs: 60_000 });
  const quote = makeQuote(challenge, { issuedAt: NOW, expiresAt: NOW + 5000 });
  const signature = hw.signQuote(quote);

  await assert.rejects(
    verifyHardwareAttestation({
      quote,
      signature,
      trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
      expectedChallenge: challenge,
      approvedMeasurements: [quote.measurement],
      consumedNonces: new Set(),
      now: NOW + 5000,
    }),
    (error) => error.status === 401,
  );
});

test("FR-040: tampered quote and wrong key or challenge are rejected", async () => {
  const hw = makeHardwareKey();
  const other = makeHardwareKey();
  const challenge = issueAttestationChallenge({ nodeId: "exec-1", now: NOW });
  const quote = makeQuote(challenge);
  const signature = hw.signQuote(quote);

  await assert.rejects(
    verifyHardwareAttestation({
      quote: { ...quote, measurement: "sha256:tampered" },
      signature,
      trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
      expectedChallenge: challenge,
      approvedMeasurements: ["sha256:tampered", quote.measurement],
      consumedNonces: new Set(),
      now: NOW + 1000,
    }),
    (error) => error.status === 401,
  );

  await assert.rejects(
    verifyHardwareAttestation({
      quote: { ...quote, hardwareModel: "spoofed model" },
      signature,
      trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
      expectedChallenge: challenge,
      approvedMeasurements: [quote.measurement],
      consumedNonces: new Set(),
      now: NOW + 1000,
    }),
    (error) => error.status === 401,
  );

  await assert.rejects(
    verifyHardwareAttestation({
      quote,
      signature,
      trustedHardwareKeyHex: other.trustedHardwareKeyHex,
      expectedChallenge: challenge,
      approvedMeasurements: [quote.measurement],
      consumedNonces: new Set(),
      now: NOW + 1000,
    }),
    (error) => error.status === 401,
  );

  const wrongChallenge = issueAttestationChallenge({ nodeId: "exec-1", now: NOW });
  await assert.rejects(
    verifyHardwareAttestation({
      quote,
      signature,
      trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
      expectedChallenge: wrongChallenge,
      approvedMeasurements: [quote.measurement],
      consumedNonces: new Set(),
      now: NOW + 1000,
    }),
    (error) => error.status === 401,
  );
});

test("FR-040: replayed valid quote is rejected via consumedNonces", async () => {
  const hw = makeHardwareKey();
  const challenge = issueAttestationChallenge({ nodeId: "exec-1", now: NOW });
  const quote = makeQuote(challenge);
  const signature = hw.signQuote(quote);
  const consumedNonces = new Set();

  const first = await verifyHardwareAttestation({
    quote,
    signature,
    trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
    expectedChallenge: challenge,
    approvedMeasurements: [quote.measurement],
    consumedNonces,
    now: NOW + 1000,
  });
  assert.equal(first.verified, true);
  assert.equal(consumedNonces.size, 1);

  await assert.rejects(
    verifyHardwareAttestation({
      quote,
      signature,
      trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
      expectedChallenge: challenge,
      approvedMeasurements: [quote.measurement],
      consumedNonces,
      now: NOW + 1000,
    }),
    (error) => error.status === 409,
  );
  assert.equal(consumedNonces.size, 1);

  // Also works with an array-backed replay fence.
  const arrayNonces = [];
  await verifyHardwareAttestation({
    quote,
    signature,
    trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
    expectedChallenge: challenge.challengeNonce,
    approvedMeasurements: new Set([quote.measurement]),
    consumedNonces: arrayNonces,
    now: NOW + 2000,
  });
  assert.deepEqual(arrayNonces, [challenge.challengeNonce]);
  await assert.rejects(
    verifyHardwareAttestation({
      quote,
      signature,
      trustedHardwareKeyHex: hw.trustedHardwareKeyHex,
      expectedChallenge: challenge.challengeNonce,
      approvedMeasurements: new Set([quote.measurement]),
      consumedNonces: arrayNonces,
      now: NOW + 2000,
    }),
    (error) => error.status === 409,
  );
});
