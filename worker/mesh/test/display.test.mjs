// Pure-Node tests for FR-023 on-demand display observation.
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  createDisplaySession,
  DEFAULT_DISPLAY_BLOCKLIST,
} from "../volumes/display.mjs";

function peer({ allowed = ["display.observe"], expiresAt, send } = {}) {
  const events = [];
  const scopes = new Set(allowed);
  const p = {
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
  };
  return p;
}

test("defaults, validation and capabilities", () => {
  const session = createDisplaySession({ machineId: "machine-a" });
  assert.equal(session.machineId, "machine-a");
  assert.equal(session.maxViewers, 4);
  assert.deepEqual(session.blocklist, [...DEFAULT_DISPLAY_BLOCKLIST]);
  assert.ok(session.blocklist.includes("1password"));
  assert.ok(session.headlessJobs instanceof Set);
  assert.throws(() => createDisplaySession({ machineId: "" }));
  assert.throws(() =>
    createDisplaySession({ machineId: "m", maxViewers: 0 }),
  );
  assert.throws(() =>
    createDisplaySession({ machineId: "m", blocklist: [""] }),
  );
  const custom = createDisplaySession({
    machineId: "m",
    maxViewers: 1,
    blocklist: ["SecretApp"],
  });
  assert.deepEqual(custom.blocklist, ["secretapp"]);
  assert.equal(custom.maxViewers, 1);
});

test("attach requires explicit display.observe and rejects expired peers", () => {
  const session = createDisplaySession({ machineId: "machine-a" });

  assert.throws(
    () => session.attach(peer({ allowed: ["terminal.read", "terminal.input"] })),
    /display\.observe/,
  );
  assert.throws(
    () =>
      session.attach(peer({ allowed: ["filesystem.list", "filesystem.read"] })),
    /display\.observe/,
  );
  assert.throws(
    () => session.attach({ scopes: ["terminal.read"], send() {} }),
    /display\.observe/,
  );

  const expired = peer({
    allowed: ["display.observe"],
    expiresAt: Date.now() - 1,
  });
  assert.throws(() => session.attach(expired), /display\.observe/);

  const flagged = peer();
  flagged.expired = true;
  assert.throws(() => session.attach(flagged), /display\.observe/);

  const direct = { scopes: ["display.observe"], events: [], send(e) { this.events.push(e); } };
  assert.equal(session.attach(direct).maxWidth, null);
  assert.equal(session.viewerCount, 1);
});

test("viewer limit and duplicate attachment are enforced", () => {
  const session = createDisplaySession({ machineId: "m", maxViewers: 2 });
  const a = peer();
  const b = peer();
  const c = peer();
  session.attach(a);
  assert.throws(() => session.attach(a), /already/);
  session.attach(b);
  assert.throws(() => session.attach(c), /limit/);
  session.detach(a);
  session.attach(c);
  assert.equal(session.viewerCount, 2);
});

test("idle suppression skips capture when no authorized viewer is attached", () => {
  let captures = 0;
  const session = createDisplaySession({ machineId: "m" });
  assert.deepEqual(
    session.emitFrame(() => {
      captures += 1;
      return { data: "frame" };
    }),
    { delivered: 0, active: false },
  );
  assert.deepEqual(
    session.emitFrame({
      capture() {
        captures += 1;
        return { data: "frame" };
      },
    }),
    { delivered: 0, active: false },
  );
  assert.equal(captures, 0);

  let defaultCaptures = 0;
  const defaulted = createDisplaySession({
    machineId: "m",
    capture() {
      defaultCaptures += 1;
      return { data: "frame" };
    },
  });
  assert.deepEqual(defaulted.emitFrame(), { delivered: 0, active: false });
  assert.equal(defaultCaptures, 0);

  const viewer = peer();
  session.attach(viewer);
  assert.equal(captures, 0);
  assert.deepEqual(session.emitFrame(() => {
    captures += 1;
    return { data: "pixels" };
  }), { delivered: 1, active: true });
  assert.equal(captures, 1);
  assert.equal(viewer.events.length, 1);
  assert.equal(viewer.events[0].type, "frame");
  assert.equal(viewer.events[0].data, "pixels");

  session.detach(viewer);
  assert.deepEqual(
    session.emitFrame(() => {
      captures += 1;
      return { data: "pixels" };
    }),
    { delivered: 0, active: false },
  );
  assert.equal(captures, 1);
});

test("per-viewer maxWidth/maxHeight metadata is independent", () => {
  const session = createDisplaySession({ machineId: "m" });
  const phone = peer();
  const desktop = peer();
  const phoneMeta = session.attach(phone, { maxWidth: 390, maxHeight: 844 });
  const desktopMeta = session.attach(desktop, { maxWidth: 1920 });
  assert.equal(phoneMeta.maxWidth, 390);
  assert.equal(phoneMeta.maxHeight, 844);
  assert.equal(desktopMeta.maxWidth, 1920);
  assert.equal(desktopMeta.maxHeight, null);
  assert.throws(() => session.attach(peer(), { maxWidth: 0 }));
  assert.throws(() => session.attach(peer(), { maxWidth: 640.5 }));

  const result = session.emitFrame({ data: "img", width: 1920, height: 1080 });
  assert.deepEqual(result, { delivered: 2, active: true });
  assert.equal(phone.events.at(-1).maxWidth, 390);
  assert.equal(phone.events.at(-1).maxHeight, 844);
  assert.equal(desktop.events.at(-1).maxWidth, 1920);
  assert.equal(desktop.events.at(-1).maxHeight, null);
  assert.equal(phone.events.at(-1).width, 1920);
});

test("secret-app blocklist blocks activeWindow and visibleWindows case-insensitively without leaking", () => {
  const session = createDisplaySession({ machineId: "m" });
  const viewer = peer();
  session.attach(viewer);

  const blockedFrames = [
    { data: "secret", activeWindow: "1Password - Vault" },
    {
      data: "secret",
      activeWindow: { title: "My KeePassXC", className: "keepassxc" },
    },
    {
      data: "secret",
      activeWindow: "Terminal",
      visibleWindows: [
        { title: "Firefox" },
        { title: "BitWarden login", wmClass: "bitwarden" },
      ],
    },
    {
      data: "secret",
      activeWindow: { title: "GNOME-Keyring prompt" },
      visibleWindows: ["Files"],
    },
  ];
  for (const frame of blockedFrames) {
    const result = session.emitFrame(frame);
    assert.deepEqual(result, { delivered: 1, active: true, blocked: true });
    const event = viewer.events.at(-1);
    assert.deepEqual(event, {
      type: "display_blocked",
      reason: "Blocked window visible",
    });
    const text = JSON.stringify(event);
    assert.doesNotMatch(text, /1password|keepassxc|bitwarden|keyring|vault|login/i);
    assert.doesNotMatch(text, /firefox|terminal|files/i);
  }

  // A regular frame is delivered and strips window inventory.
  const safe = session.emitFrame({
    data: "pixels",
    activeWindow: { title: "Terminal", className: "gnome-terminal" },
    visibleWindows: [{ title: "Files" }],
  });
  assert.deepEqual(safe, { delivered: 1, active: true });
  const frame = viewer.events.at(-1);
  assert.equal(frame.type, "frame");
  assert.equal(frame.data, "pixels");
  assert.equal("activeWindow" in frame, false);
  assert.equal("visibleWindows" in frame, false);

  // Custom blocklist also matches nested fields.
  const custom = createDisplaySession({ machineId: "c", blocklist: ["VaultX"] });
  const customViewer = peer();
  custom.attach(customViewer);
  assert.equal(
    custom.emitFrame({ visibleWindows: [{ nested: { title: "vaultx app" } }] })
      .blocked,
    true,
  );
  assert.equal(customViewer.events.at(-1).type, "display_blocked");
});

test("detach stops delivery immediately for that viewer only", () => {
  const session = createDisplaySession({ machineId: "m" });
  const a = peer();
  const b = peer();
  session.attach(a);
  session.attach(b);
  assert.equal(session.emitFrame({ data: "one" }).delivered, 2);
  assert.equal(session.detach(a), true);
  assert.equal(session.detach(a), false);
  const result = session.emitFrame({ data: "two" });
  assert.deepEqual(result, { delivered: 1, active: true });
  assert.equal(a.events.length, 1);
  assert.equal(b.events.length, 2);
  assert.equal(b.events.at(-1).data, "two");
});

test("lease expiry stops frames and leaves headless jobs running", async () => {
  const session = createDisplaySession({ machineId: "m" });
  const job = { running: true, stopped: false };
  session.addHeadlessJob(job);
  const viewer = peer();
  session.attach(viewer, { leaseMs: 15 });
  assert.equal(session.headlessJobs.has(job), true);
  assert.equal(session.emitFrame({ data: "live" }).delivered, 1);
  await delay(40);
  assert.equal(session.viewerCount, 0);
  let captured = false;
  assert.deepEqual(
    session.emitFrame(() => {
      captured = true;
      return { data: "late" };
    }),
    { delivered: 0, active: false },
  );
  assert.equal(captured, false);
  assert.equal(viewer.events.length, 1);
  assert.equal(session.headlessJobs.has(job), true);
  assert.equal(job.running, true);
  assert.equal(job.stopped, false);
});

test("injected clock expires viewer and rejects already expired leases", () => {
  let time = 1000;
  const session = createDisplaySession({ machineId: "m", now: () => time });
  const viewer = peer();
  session.attach(viewer, { expiresAt: 1500 });
  time = 1500;
  assert.deepEqual(session.emitFrame({ data: "x" }), {
    delivered: 0,
    active: false,
  });
  assert.equal(viewer.events.length, 0);
  assert.throws(() => session.attach(peer(), { expiresAt: 1400 }));
  assert.throws(() => session.attach(peer(), { leaseMs: 0 }));
});

test("revocation and lost peer scope stop frames while jobs continue", () => {
  const jobs = new Set([{ running: true }]);
  const session = createDisplaySession({ machineId: "m", headlessJobs: jobs });
  const a = peer();
  const b = peer();
  session.attach(a);
  session.attach(b);
  assert.equal(session.emitFrame({ data: "both" }).delivered, 2);

  assert.equal(session.revoke(a), true);
  assert.throws(() => session.attach(a), /Invalid viewer/);
  assert.deepEqual(session.emitFrame({ data: "b-only" }), {
    delivered: 1,
    active: true,
  });
  assert.equal(a.events.length, 1);
  assert.equal(b.events.length, 2);

  // Capability revocation on the transport is noticed on the next frame.
  b.deny("display.observe");
  assert.deepEqual(session.emitFrame({ data: "none" }), {
    delivered: 0,
    active: false,
  });
  assert.equal(b.events.length, 2);
  assert.equal(session.headlessJobs, jobs);
  assert.equal(session.headlessJobs.has([...jobs][0]), true);

  const c = peer();
  session.attach(c);
  assert.equal(session.revoke(), 1);
  assert.equal(session.viewerCount, 0);
  assert.equal(session.emitFrame({ data: "none" }).active, false);
  assert.equal(session.headlessJobs.size, 1);
});

test("erroring transports and stopped sessions are isolated", () => {
  const session = createDisplaySession({ machineId: "m" });
  const bad = peer({
    send() {
      throw new Error("closed");
    },
  });
  const good = peer();
  session.attach(bad);
  session.attach(good);
  assert.deepEqual(session.emitFrame({ data: "pixels" }), {
    delivered: 1,
    active: true,
  });
  assert.equal(good.events.length, 1);

  session.stop();
  assert.equal(session.stopped, true);
  assert.throws(() => session.attach(peer()), /stopped/);
  assert.deepEqual(session.emitFrame({ data: "late" }), {
    delivered: 0,
    active: false,
  });
});
