// Exercise hosted iroh-compatible relay admission (FR-025): native and browser
// client admission, allowed-peer forwarding, replay/expiry fencing, frame and
// rate limits, capacity, and immediate revocation.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  admitPeer,
  createRelayAdmission,
  forwardFrame,
  issueRelayTicket,
  revokeEndpoint,
} from "../src/relay.mjs";

if (typeof crypto.subtle.timingSafeEqual !== "function") {
  crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(a, b);
}

const origin = "https://relay.example.invalid";
const key = "relay-admission-test-key";
const NOW = 1_800_000_000_000;
const TTL = 60_000;

const peerId = () => randomBytes(32).toString("hex");

function expectsStatus(fn, status, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

async function rejectsStatus(promise, status, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

function ticketFor(relay, endpointId, clientKind, allowedPeers, overrides = {}) {
  return issueRelayTicket(key, {
    relayOrigin: relay.relayOrigin,
    endpointId,
    clientKind,
    allowedPeers,
    expiresAt: NOW + TTL,
    now: NOW,
    ...overrides,
  });
}

test("admits native and browser peers with origin-bound tickets", async () => {
  const relay = createRelayAdmission({ relayOrigin: origin });
  const native = peerId();
  const browser = peerId();

  const nativeTicket = await ticketFor(relay, native, "native", [browser]);
  const browserTicket = await ticketFor(relay, browser, "browser", [native]);
  assert.equal(nativeTicket.relayOrigin, origin);
  assert.equal(nativeTicket.clientKind, "native");
  assert.match(nativeTicket.nonce, /^[0-9a-f]{64}$/);
  assert.match(nativeTicket.signature, /^[0-9a-f]{64}$/);

  const nativeSession = await admitPeer(relay, key, nativeTicket, { now: NOW });
  const browserSession = await admitPeer(relay, key, browserTicket, { now: NOW });
  assert.equal(nativeSession.clientKind, "native");
  assert.equal(browserSession.clientKind, "browser");
  assert.deepEqual(nativeSession.allowedPeers, [browser]);
  assert.equal(relay.sessions.size, 2);

  // Native to browser and browser to native forwarding both work.
  const first = forwardFrame(relay, {
    fromEndpointId: native,
    toEndpointId: browser,
    payloadBytes: 32,
    now: NOW,
  });
  assert.equal(first.relayed, true);
  assert.equal(first.fromClientKind, "native");
  const second = forwardFrame(relay, {
    fromEndpointId: browser,
    toEndpointId: native,
    payloadBytes: 64,
    now: NOW + 1,
  });
  assert.equal(second.relayed, true);
  assert.equal(second.fromClientKind, "browser");
});

test("rejects invalid clientKind and origin at issuance and admission", async () => {
  const relay = createRelayAdmission({ relayOrigin: origin });
  const peer = peerId();
  await rejectsStatus(ticketFor(relay, peer, "telnet", []), 400, /clientKind/);
  await rejectsStatus(ticketFor(relay, "not-a-peer", "native", []), 400, /endpointId/);
  await rejectsStatus(
    ticketFor(relay, peer, "native", [], { expiresAt: NOW }),
    400,
    /expiresAt/,
  );

  const otherRelay = createRelayAdmission({ relayOrigin: "https://other-relay.example.invalid" });
  const foreign = await issueRelayTicket(key, {
    relayOrigin: otherRelay.relayOrigin,
    endpointId: peer,
    clientKind: "native",
    allowedPeers: [],
    expiresAt: NOW + TTL,
    now: NOW,
  });
  await rejectsStatus(admitPeer(relay, key, foreign, { now: NOW }), 401, /origin/);
});

test("forwards only along explicit allowed-peer edges between admitted peers", async () => {
  const relay = createRelayAdmission({ relayOrigin: origin });
  const a = peerId();
  const b = peerId();
  const c = peerId();
  const outsider = peerId();

  await admitPeer(relay, key, await ticketFor(relay, a, "native", [b]), { now: NOW });
  await admitPeer(relay, key, await ticketFor(relay, b, "browser", [a]), { now: NOW });
  await admitPeer(relay, key, await ticketFor(relay, c, "native", [a]), { now: NOW });

  // C is admitted but A does not allow C.
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: c, payloadBytes: 8, now: NOW }),
    403,
    /not allowed/,
  );
  // Unadmitted source and target are denied.
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: outsider, toEndpointId: b, payloadBytes: 8, now: NOW }),
    403,
    /not admitted/,
  );
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: outsider, payloadBytes: 8, now: NOW }),
    403,
    /not admitted/,
  );
  // Self-forwarding and malformed identifiers are rejected.
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: a, payloadBytes: 8, now: NOW }),
    400,
    /self/,
  );
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: "abc", toEndpointId: b, payloadBytes: 8, now: NOW }),
    400,
    /fromEndpointId/,
  );
});

test("rejects replayed, expired, tampered and wrong-key tickets", async () => {
  const relay = createRelayAdmission({ relayOrigin: origin });
  const peer = peerId();
  const ticket = await ticketFor(relay, peer, "native", []);

  await admitPeer(relay, key, ticket, { now: NOW });
  await rejectsStatus(admitPeer(relay, key, ticket, { now: NOW + 1 }), 409, /replay/);

  const expired = await ticketFor(relay, peerId(), "browser", []);
  await rejectsStatus(admitPeer(relay, key, expired, { now: NOW + TTL }), 401, /expired/);

  const tamperedPeer = peerId();
  const toTamper = await ticketFor(relay, peerId(), "browser", []);
  await rejectsStatus(
    admitPeer(
      relay,
      key,
      { ...toTamper, endpointId: tamperedPeer },
      { now: NOW },
    ),
    401,
    /signature/,
  );
  await rejectsStatus(
    admitPeer(
      relay,
      key,
      { ...toTamper, allowedPeers: [tamperedPeer] },
      { now: NOW },
    ),
    401,
    /signature|Invalid/,
  );
  await rejectsStatus(
    admitPeer(relay, "different-key", await ticketFor(relay, peerId(), "native", []), {
      now: NOW,
    }),
    401,
    /signature/,
  );
  // Tampered nonce also breaks the signature.
  await rejectsStatus(
    admitPeer(
      relay,
      key,
      { ...toTamper, nonce: "0".repeat(64) },
      { now: NOW },
    ),
    401,
    /signature/,
  );
});

test("rejects oversize frames and enforces the per-peer rate-limit window", async () => {
  const relay = createRelayAdmission({
    relayOrigin: origin,
    maxFrameBytes: 128,
    maxFramesPerWindow: 2,
    windowMs: 5_000,
  });
  const a = peerId();
  const b = peerId();
  await admitPeer(relay, key, await ticketFor(relay, a, "native", [b]), { now: NOW });
  await admitPeer(relay, key, await ticketFor(relay, b, "native", [a]), { now: NOW });

  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 129, now: NOW }),
    413,
    /maximum size/,
  );
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: -1, now: NOW }),
    400,
    /payloadBytes/,
  );

  forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 128, now: NOW });
  forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 0, now: NOW + 1_000 });
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 1, now: NOW + 2_000 }),
    429,
    /rate limit/,
  );

  // The limit is per-peer: B still has its own window.
  forwardFrame(relay, { fromEndpointId: b, toEndpointId: a, payloadBytes: 16, now: NOW + 2_000 });

  // Before the first A frame leaves a 5s window, still limited; after it does, allowed.
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 1, now: NOW + 4_999 }),
    429,
    /rate limit/,
  );
  const afterWindow = forwardFrame(relay, {
    fromEndpointId: a,
    toEndpointId: b,
    payloadBytes: 1,
    now: NOW + 5_000,
  });
  assert.equal(afterWindow.relayed, true);
});

test("enforces peer capacity while allowing a peer to refresh its admission", async () => {
  const relay = createRelayAdmission({ relayOrigin: origin, maxPeers: 1 });
  const first = peerId();
  const second = peerId();

  await admitPeer(relay, key, await ticketFor(relay, first, "native", []), { now: NOW });
  await rejectsStatus(
    admitPeer(relay, key, await ticketFor(relay, second, "native", []), { now: NOW + 1 }),
    429,
    /capacity/,
  );

  // The same admitted endpoint may re-admit with a fresh ticket.
  const refreshExpiresAt = NOW + TTL + 100;
  const refreshedTicket = await ticketFor(relay, first, "browser", [second], {
    now: NOW + 2,
    expiresAt: refreshExpiresAt,
  });
  const refreshed = await admitPeer(relay, key, refreshedTicket, { now: NOW + 2 });
  assert.equal(refreshed.clientKind, "browser");
  assert.equal(relay.sessions.size, 1);

  // While the refreshed admission is active, capacity is still full.
  await rejectsStatus(
    admitPeer(
      relay,
      key,
      await ticketFor(relay, second, "native", [], {
        now: NOW + TTL + 50,
        expiresAt: NOW + 2 * TTL,
      }),
      { now: NOW + TTL + 50 },
    ),
    429,
    /capacity/,
  );
  // Once the first admission expires, capacity is pruned and freed.
  const admissionAt = refreshExpiresAt;
  const freshSecondTicket = await issueRelayTicket(key, {
    relayOrigin: origin,
    endpointId: second,
    clientKind: "native",
    allowedPeers: [],
    expiresAt: admissionAt + TTL,
    now: admissionAt,
  });
  await admitPeer(relay, key, freshSecondTicket, { now: admissionAt });
  assert.equal(relay.sessions.size, 1);
  assert.equal(relay.sessions.has(second), true);
});

test("rejects forwarding and admission immediately after revocation", async () => {
  const relay = createRelayAdmission({ relayOrigin: origin });
  const a = peerId();
  const b = peerId();
  await admitPeer(relay, key, await ticketFor(relay, a, "native", [b]), { now: NOW });
  await admitPeer(relay, key, await ticketFor(relay, b, "browser", [a]), { now: NOW });

  forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 16, now: NOW });
  const result = revokeEndpoint(relay, a);
  assert.equal(result.revoked, true);
  assert.equal(result.wasAdmitted, true);
  assert.equal(relay.sessions.has(a), false);

  // Revoked endpoint cannot send or receive, even with a fresh ticket.
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 16, now: NOW + 1 }),
    403,
    /revoked/,
  );
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: b, toEndpointId: a, payloadBytes: 16, now: NOW + 1 }),
    403,
    /revoked/,
  );
  const freshTicket = await ticketFor(relay, a, "native", [b], { now: NOW + 2 });
  await rejectsStatus(admitPeer(relay, key, freshTicket, { now: NOW + 2 }), 403, /revoked/);
  // B is unaffected.
  const toOther = await ticketFor(relay, peerId(), "native", [], { now: NOW + 2 });
  await admitPeer(relay, key, toOther, { now: NOW + 2 });
});

test("rejects forwarding once an active session's ticket expires", async () => {
  const relay = createRelayAdmission({ relayOrigin: origin });
  const a = peerId();
  const b = peerId();
  await admitPeer(relay, key, await ticketFor(relay, a, "native", [b]), { now: NOW });
  await admitPeer(relay, key, await ticketFor(relay, b, "browser", [a]), { now: NOW });

  forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 4, now: NOW + TTL - 1 });
  expectsStatus(
    () => forwardFrame(relay, { fromEndpointId: a, toEndpointId: b, payloadBytes: 4, now: NOW + TTL }),
    403,
    /expired/,
  );
  assert.equal(relay.sessions.has(a), false);
});
