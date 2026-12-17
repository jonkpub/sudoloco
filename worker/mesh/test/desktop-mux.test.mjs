// Pure-Node tests for FR-037 independent graphical desktop sessions.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createDesktopMultiplexer } from "../volumes/desktop-mux.mjs";

function peer({
  allowed = ["display.observe", "display.input"],
  expiresAt,
  send,
} = {}) {
  const events = [];
  const scopes = new Set(allowed);
  return {
    events,
    expiresAt,
    allows(scope) {
      if (this.expiresAt !== undefined && this.expiresAt <= Date.now())
        return false;
      return scopes.has(scope);
    },
    send: send ?? ((event) => events.push(event)),
    allow(scope) {
      scopes.add(scope);
    },
    deny(scope) {
      scopes.delete(scope);
    },
    scopes,
  };
}

test("defaults, validation and desktop creation limits", () => {
  const mux = createDesktopMultiplexer({ machineId: "machine-a" });
  assert.equal(mux.machineId, "machine-a");
  assert.equal(mux.maxSessions, 4);
  assert.equal(mux.sessionCount, 0);
  assert.throws(() => createDesktopMultiplexer({ machineId: "" }));
  assert.throws(() =>
    createDesktopMultiplexer({ machineId: "m", maxSessions: 0 }),
  );
  assert.throws(() =>
    createDesktopMultiplexer({ machineId: "m", maxSessions: 1.5 }),
  );
  assert.throws(() =>
    createDesktopMultiplexer({ machineId: "m", blocklist: [""] }),
  );

  const jobs = new Set([{ running: true }]);
  const desktop = mux.createDesktop("desk-a", {
    workspaceRoot: "/root/work-a",
    headlessJobs: jobs,
  });
  assert.equal(desktop.sessionId, "desk-a");
  assert.equal(desktop.workspaceRoot, "/root/work-a");
  assert.equal(desktop.headlessJobs, jobs);
  assert.equal(desktop.display.machineId, "machine-a");
  assert.equal(desktop.inputLeaseHolder, null);
  assert.equal(desktop.inputLeaseExpiresAt, null);
  assert.equal(mux.sessionCount, 1);
  assert.equal(mux.getDesktop("desk-a"), desktop);
  assert.throws(() => mux.createDesktop("desk-a"), /already exists/);
  assert.throws(() => mux.createDesktop(""), /Invalid desktop session/);
  assert.throws(
    () => mux.createDesktop("desk-b", { workspaceRoot: "" }),
    /Invalid workspace root/,
  );
  const second = mux.createDesktop("desk-b", { workspaceRoot: "/root/b" });
  assert.equal(second.workspaceRoot, "/root/b");
  assert.equal(mux.sessionCount, 2);
  assert.deepEqual(
    mux.listDesktops().map((desktop) => desktop.sessionId),
    ["desk-a", "desk-b"],
  );
});

test("maxSessions rejects extra desktops", () => {
  const mux = createDesktopMultiplexer({ machineId: "m", maxSessions: 2 });
  mux.createDesktop("one");
  mux.createDesktop("two");
  assert.throws(() => mux.createDesktop("three"), /limit/);
  assert.equal(mux.sessionCount, 2);
});

test("two concurrent desktops have isolated viewers, frames and blocklists", () => {
  const mux = createDesktopMultiplexer({ machineId: "shared-machine" });
  const jobsA = new Set([{ id: "job-a", running: true }]);
  const jobsB = new Set([{ id: "job-b", running: true }]);
  const a = mux.createDesktop("desk-a", {
    workspaceRoot: "/root/a",
    headlessJobs: jobsA,
  });
  const b = mux.createDesktop("desk-b", {
    workspaceRoot: "/root/b",
    headlessJobs: jobsB,
  });

  const viewerA = peer();
  const viewerB = peer();
  mux.attachViewer("desk-a", viewerA, { maxWidth: 800, maxHeight: 600 });
  mux.attachViewer("desk-b", viewerB, { maxWidth: 1600, maxHeight: 900 });
  assert.equal(a.display.viewerCount, 1);
  assert.equal(b.display.viewerCount, 1);
  assert.equal(a.viewers.has(viewerA), true);
  assert.equal(a.viewers.has(viewerB), false);
  assert.equal(b.viewers.has(viewerB), true);
  assert.equal(b.viewers.has(viewerA), false);
  assert.throws(
    () => mux.attachViewer("desk-a", peer({ allowed: ["terminal.read"] })),
    /display\.observe/,
  );

  assert.deepEqual(mux.emitDesktopFrame("desk-a", { data: "pixels-a" }), {
    delivered: 1,
    active: true,
  });
  assert.equal(viewerA.events.length, 1);
  assert.equal(viewerB.events.length, 0);
  assert.equal(viewerA.events[0].data, "pixels-a");
  assert.equal(viewerA.events[0].seq, 1);
  assert.equal(viewerA.events[0].maxWidth, 800);

  assert.deepEqual(mux.emitDesktopFrame("desk-b", { data: "pixels-b" }), {
    delivered: 1,
    active: true,
  });
  assert.equal(viewerA.events.length, 1);
  assert.equal(viewerB.events.length, 1);
  assert.equal(viewerB.events[0].data, "pixels-b");
  // Each desktop has its own independent frame sequence.
  assert.equal(viewerB.events[0].seq, 1);

  // Blocked window on desktop A must not notify or describe anything on B.
  assert.deepEqual(
    mux.emitDesktopFrame("desk-a", {
      data: "secret",
      activeWindow: "1Password - Vault",
    }),
    { delivered: 1, active: true, blocked: true },
  );
  assert.equal(viewerA.events.length, 2);
  assert.equal(viewerA.events[1].type, "display_blocked");
  assert.equal(viewerB.events.length, 1);
  assert.doesNotMatch(JSON.stringify(viewerB.events), /display_blocked/);
  assert.doesNotMatch(JSON.stringify(viewerB.events), /1password|vault/i);

  // A safe frame on B still works after A was blocked.
  assert.deepEqual(
    mux.emitDesktopFrame("desk-b", {
      data: "safe-b",
      activeWindow: { title: "Files" },
    }),
    { delivered: 1, active: true },
  );
  assert.equal(viewerB.events.at(-1).data, "safe-b");
  assert.equal("activeWindow" in viewerB.events.at(-1), false);

  // Detaching from B leaves A attached.
  assert.equal(mux.detachViewer("desk-b", viewerB), true);
  assert.equal(b.display.viewerCount, 0);
  assert.equal(a.display.viewerCount, 1);
  assert.equal(mux.emitDesktopFrame("desk-a", { data: "still-a" }).delivered, 1);
  assert.equal(viewerB.events.at(-1).data, "safe-b");
});

test("independent exclusive input leases and cross-session denial", () => {
  const mux = createDesktopMultiplexer({ machineId: "shared-machine" });
  mux.createDesktop("desk-a");
  mux.createDesktop("desk-b");

  const holderA = peer();
  const holderB = peer();
  const secondA = peer();
  const observerOnly = peer({ allowed: ["display.observe"] });
  const inputOnly = peer({ allowed: ["display.input"] });
  mux.attachViewer("desk-a", holderA);
  mux.attachViewer("desk-a", secondA);
  mux.attachViewer("desk-a", observerOnly);
  mux.attachViewer("desk-b", holderB);

  assert.throws(
    () => mux.claimInputLease("desk-a", observerOnly, { leaseMs: 1000 }),
    /display\.input/,
  );
  assert.throws(
    () => mux.claimInputLease("desk-a", inputOnly, { leaseMs: 1000 }),
    /display\.observe/,
  );

  const leaseA = mux.claimInputLease("desk-a", holderA, {
    leaseMs: 1000,
    now: 5000,
  });
  const leaseB = mux.claimInputLease("desk-b", holderB, {
    leaseMs: 1000,
    now: 5000,
  });
  assert.equal(leaseA.expiresAt, 6000);
  assert.equal(leaseB.expiresAt, 6000);
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, holderA);
  assert.equal(mux.getDesktop("desk-a").inputLeaseExpiresAt, 6000);
  assert.equal(mux.getDesktop("desk-b").inputLeaseHolder, holderB);

  // A's exclusive holder blocks another peer on A, but not B's holder or a
  // separate lease on B.
  assert.throws(
    () => mux.claimInputLease("desk-a", secondA, { leaseMs: 1000, now: 5000 }),
    /already held/,
  );

  const sentA = mux.sendDesktopInput(
    "desk-a",
    holderA,
    { type: "pointer", x: 1, y: 2 },
    { now: 5100 },
  );
  const sentB = mux.sendDesktopInput(
    "desk-b",
    holderB,
    { type: "key", key: "Enter" },
    { now: 5100 },
  );
  assert.equal(sentA.sessionId, "desk-a");
  assert.equal(sentA.seq, 1);
  assert.equal(sentB.sessionId, "desk-b");
  assert.equal(sentB.seq, 1);
  assert.equal(mux.getDesktop("desk-a").inputEvents.length, 1);
  assert.equal(mux.getDesktop("desk-b").inputEvents.length, 1);

  // A's holder cannot inject into B, and B's holder cannot inject into A.
  assert.throws(
    () =>
      mux.sendDesktopInput("desk-b", holderA, { type: "key" }, { now: 5200 }),
    /Input lease required/,
  );
  assert.throws(
    () =>
      mux.sendDesktopInput("desk-a", holderB, { type: "key" }, { now: 5200 }),
    /Input lease required/,
  );
  // Unauthorized peers cannot inject either.
  assert.throws(
    () =>
      mux.sendDesktopInput("desk-a", observerOnly, { type: "key" }, { now: 5200 }),
    /Input lease required/,
  );
  assert.equal(mux.getDesktop("desk-a").inputEvents.length, 1);
  assert.equal(mux.getDesktop("desk-b").inputEvents.length, 1);

  // Releasing A lets another A peer claim while B keeps its own lease.
  assert.equal(mux.releaseInputLease("desk-a", holderB), false);
  assert.equal(mux.releaseInputLease("desk-a", holderA), true);
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, null);
  assert.equal(mux.getDesktop("desk-b").inputLeaseHolder, holderB);
  assert.equal(
    mux.claimInputLease("desk-a", secondA, { leaseMs: 1000, now: 5300 })
      .inputLeaseHolder,
    secondA,
  );
  assert.throws(
    () => mux.sendDesktopInput("desk-a", holderA, { type: "key" }, { now: 5300 }),
    /Input lease required/,
  );
});

test("input lease expires by injected clock and by real timer", async () => {
  const mux = createDesktopMultiplexer({ machineId: "m" });
  mux.createDesktop("desk-a");
  const first = peer();
  const second = peer();
  mux.attachViewer("desk-a", first);
  mux.attachViewer("desk-a", second);

  mux.claimInputLease("desk-a", first, { leaseMs: 100, now: 1000 });
  assert.doesNotThrow(() =>
    mux.sendDesktopInput("desk-a", first, { type: "key" }, { now: 1099 }),
  );
  assert.throws(
    () => mux.sendDesktopInput("desk-a", first, { type: "key" }, { now: 1100 }),
    /Input lease required/,
  );
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, null);
  assert.equal(mux.getDesktop("desk-a").inputLeaseExpiresAt, null);
  // Expired holder no longer blocks a fresh claim.
  mux.claimInputLease("desk-a", second, { leaseMs: 100, now: 1100 });
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, second);

  // Real clock timer releases the lease without another operation.
  mux.releaseInputLease("desk-a", second);
  mux.claimInputLease("desk-a", first, { leaseMs: 15 });
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, first);
  await delay(40);
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, null);
  assert.throws(
    () => mux.sendDesktopInput("desk-a", first, { type: "key" }),
    /Input lease required/,
  );
  assert.throws(
    () => mux.claimInputLease("desk-a", first, { leaseMs: 0 }),
    /Invalid input lease/,
  );
});

test("detach and revocation release input immediately", () => {
  const mux = createDesktopMultiplexer({ machineId: "m" });
  mux.createDesktop("desk-a");
  const first = peer();
  const second = peer();
  mux.attachViewer("desk-a", first);
  mux.attachViewer("desk-a", second);

  mux.claimInputLease("desk-a", first, { leaseMs: 5000, now: 1000 });
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, first);
  assert.equal(mux.detachViewer("desk-a", first), true);
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, null);
  assert.equal(mux.getDesktop("desk-a").inputLeaseExpiresAt, null);
  assert.throws(
    () => mux.sendDesktopInput("desk-a", first, { type: "key" }, { now: 1100 }),
    /Input lease required/,
  );
  mux.claimInputLease("desk-a", second, { leaseMs: 5000, now: 1100 });

  // Losing display.input revokes future input even before detach.
  second.deny("display.input");
  assert.throws(
    () => mux.sendDesktopInput("desk-a", second, { type: "key" }, { now: 1200 }),
    /Input lease required/,
  );
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, null);

  // Explicit viewer revocation also clears the lease.
  second.allow("display.input");
  mux.claimInputLease("desk-a", second, { leaseMs: 5000, now: 1300 });
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, second);
  assert.equal(mux.revokeViewer("desk-a", second), true);
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, null);
  assert.throws(
    () => mux.sendDesktopInput("desk-a", second, { type: "key" }, { now: 1400 }),
    /Input lease required/,
  );

  // Revoking through the underlying display session clears the lease too.
  const third = peer();
  mux.attachViewer("desk-a", third);
  mux.claimInputLease("desk-a", third, { leaseMs: 5000, now: 1500 });
  assert.equal(mux.getDesktop("desk-a").display.revoke(third), true);
  assert.equal(mux.getDesktop("desk-a").inputLeaseHolder, null);
});

test("closing one desktop isolates its sibling and shared headless jobs", () => {
  const mux = createDesktopMultiplexer({ machineId: "m" });
  const jobs = new Set();
  const job = { running: true, stopped: false, id: "headless-1" };
  jobs.add(job);
  const a = mux.createDesktop("desk-a", { headlessJobs: jobs });
  const b = mux.createDesktop("desk-b", { headlessJobs: jobs });
  const viewerA = peer();
  const viewerB = peer();
  const holderB = peer();
  mux.attachViewer("desk-a", viewerA);
  mux.attachViewer("desk-b", viewerB);
  mux.attachViewer("desk-b", holderB);
  mux.claimInputLease("desk-a", viewerA, { leaseMs: 1000, now: 100 });
  mux.claimInputLease("desk-b", holderB, { leaseMs: 1000, now: 100 });

  assert.equal(mux.closeDesktop("desk-a"), true);
  assert.equal(mux.closeDesktop("desk-a"), false);
  assert.equal(mux.closeDesktop("missing"), false);
  assert.equal(a.closed, true);
  assert.equal(a.display.stopped, true);
  assert.equal(mux.sessionCount, 1);
  assert.equal(mux.getDesktop("desk-a"), undefined);
  assert.equal(a.inputLeaseHolder, null);

  // Desktop A is gone, but headless jobs and desktop B continue normally.
  assert.throws(() => mux.emitDesktopFrame("desk-a", { data: "x" }), /Unknown/);
  assert.throws(() => mux.attachViewer("desk-a", peer()), /Unknown/);
  assert.throws(
    () => mux.claimInputLease("desk-a", peer(), { leaseMs: 100 }),
    /Unknown/,
  );
  assert.equal(a.headlessJobs.has(job), true);
  assert.equal(b.headlessJobs.has(job), true);
  assert.equal(jobs.has(job), true);
  assert.equal(job.running, true);
  assert.equal(job.stopped, false);

  assert.equal(b.closed, false);
  assert.equal(b.display.stopped, false);
  assert.equal(b.display.viewerCount, 2);
  assert.deepEqual(mux.emitDesktopFrame("desk-b", { data: "b-live" }), {
    delivered: 2,
    active: true,
  });
  assert.equal(viewerB.events.length, 1);
  assert.equal(viewerB.events[0].data, "b-live");
  assert.equal(viewerA.events.length, 0);
  assert.equal(b.inputLeaseHolder, holderB);
  const sent = mux.sendDesktopInput(
    "desk-b",
    holderB,
    { type: "key" },
    { now: 500 },
  );
  assert.equal(sent.sessionId, "desk-b");
  assert.equal(mux.getDesktop("desk-b").inputEvents.length, 1);
});
