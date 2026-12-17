// Local proof with the same Unkernel WASM and PsychoScript gates as the Worker.
// The peer objects are transport fixtures. This sends no network traffic.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createSession } from "./session.mjs";

const kernel = await WebAssembly.compile(
  await readFile(new URL("./unkernel.wasm", import.meta.url)),
);
const all = [
  "terminal.read",
  "terminal.spawn",
  "terminal.input",
  "terminal.control",
  "terminal.resize",
  "filesystem.list",
  "filesystem.read",
];
function viewer(scopes = all) {
  const events = [];
  const grants = new Set(["machine.boot", ...scopes]);
  return {
    events,
    sessionId: crypto.randomUUID(),
    grants,
    allows: (op) => grants.has(op),
    send: (e) => events.push(e),
    get state() {
      return events.findLast((e) => e.type === "terminals");
    },
    get output() {
      return events
        .filter((e) => e.type === "output")
        .map((e) => e.data)
        .join("");
    },
    get errors() {
      return events.filter((e) => e.type === "error").length;
    },
  };
}
async function until(predicate, label) {
  const end = Date.now() + 5500;
  while (!predicate()) {
    if (Date.now() > end) throw Error("Timed out: " + label);
    await delay(20);
  }
}
const a = viewer(),
  b = viewer(),
  reader = viewer(["terminal.read"]),
  files = viewer(["filesystem.list", "filesystem.read"]);
await assert.rejects(createSession(kernel, { allows: () => false }));
const s = await createSession(kernel, a);
const send = (p, type, fields = {}) =>
  s.handle({ type, id: p.state?.id, ...fields }, p);
async function denied(p, type, fields) {
  const before = p.errors;
  await send(p, type, fields);
  assert.equal(p.errors, before + 1, "expected denial: " + type);
}
const input = (p, script) => send(p, "input", { data: script + "\r" });
try {
  await s.attach(files);
  assert.equal(files.state, undefined);
  await denied(files, "input", { data: "nope\r" });
  await s.attach(a);
  const first = a.state.id;
  const pid = a.state.items[0].pid;
  assert.equal(a.state.control, "writer");
  await send(a, "resize", { cols: 79, rows: 19 });
  await input(
    a,
    'cd /root/Desktop; printf \'first:%s:%s\\n\' "$$" "$PWD"; stty size',
  );
  await until(
    () =>
      a.output.includes("first:" + pid + ":/root/Desktop") &&
      a.output.includes("19 79"),
    "real PTY size and cwd",
  );
  const stale = viewer();
  await s.attach(stale, crypto.randomUUID());
  assert.equal(stale.state.id, null);
  assert.equal(stale.state.control, "none");
  assert.equal(stale.output, "");
  s.detach(stale);
  await s.attach(b, first);
  await s.attach(reader, first);
  assert.equal(b.state.control, "observer");
  assert.equal(b.state.items[0].viewers, 3);
  assert(b.output.includes("first:" + pid + ":/root/Desktop"));
  await denied(b, "input", { data: "echo wrong\r" });
  await denied(b, "resize", { cols: 9, rows: 9 });
  await denied(b, "control");
  await denied(reader, "new");
  await denied(reader, "list", { path: "/root" });
  await send(a, "release");
  assert.equal(b.state.control, "free");
  await denied(reader, "control");
  await denied(b, "input", { data: "nope\r" });
  await send(b, "control");
  assert.equal(b.state.control, "writer");
  assert.equal(a.state.control, "observer");
  await denied(a, "input", { data: "rejected\r" });
  await send(a, "new");
  const second = a.state.id;
  assert.notEqual(second, first);
  assert.equal(a.state.items.length, 2);
  assert.notEqual(a.state.items[1].pid, pid);
  assert.equal(a.state.control, "writer");
  await denied(a, "input", { id: first, data: "echo stale\r" });
  await input(a, "cd /tmp; printf 'second:%s\\n' \"$PWD\"");
  await until(() => a.output.includes("second:/tmp"), "independent shell");
  assert(!reader.output.includes("second:/tmp"));
  await input(
    b,
    "sleep 1; printf '%s' \"$PWD\" > shared.txt; printf 'complete:%s\\n' \"$$\"",
  );
  await send(reader, "detach");
  await send(b, "detach");
  assert.equal(b.state.id, null);
  await delay(1250);
  assert(!b.output.includes("complete:" + pid));
  await send(a, "attach", { id: first });
  assert.equal(a.state.control, "free");
  assert.equal(a.state.items[0].pid, pid);
  await until(
    () => a.output.includes("complete:" + pid),
    "detached output replay",
  );
  await send(a, "control");
  assert.equal(a.state.control, "writer");
  await send(files, "list", { path: "/root/Desktop" });
  assert.equal(files.events.at(-1).entries[0].name, "shared.txt");
  await send(files, "read", { path: "/root/Desktop/shared.txt" });
  assert.equal(files.events.at(-1).data, "/root/Desktop");
  assert.equal(files.output, "");
  await denied(files, "read", { path: "/etc/passwd" });
  const deadline = a.state.until;
  s.detach(a);
  const other = viewer();
  await s.attach(other, first);
  assert.equal(other.state.control, "free");
  s.detach(other);
  const next = viewer();
  next.sessionId = a.sessionId;
  await s.attach(next, first);
  assert.equal(next.state.control, "writer");
  assert.equal(next.state.until, deadline);
  assert(next.output.includes("complete:" + pid));
  await send(next, "release");
  s.detach(next);
  const old = viewer(all.filter((scope) => scope !== "terminal.control"));
  await s.attach(old, first);
  assert.equal(old.state.control, "free");
  await denied(old, "control");
  await denied(old, "new");
  await send(b, "attach", { id: first });
  await send(b, "control");
  assert.equal(b.state.control, "writer");
  old.grants.clear();
  const prior = old.output;
  await input(b, "echo output-test");
  await until(() => b.output.includes("output-test"), "live owner output");
  assert.equal(old.output, prior);
  const late = send(b, "input", { data: "echo late\r" });
  b.grants.clear();
  await late;
  assert.equal(b.errors, 5);
  console.log(
    "PASS two independent PTYs, scoped files, detached job, same-PID replay, resize, three viewers, observer denials and reconnect",
  );
} finally {
  s.stop();
}
const legacy = viewer(all.filter((s) => s !== "terminal.control"));
const timed = await createSession(kernel, legacy, { leaseMs: 110 });
try {
  await timed.attach(legacy);
  assert.equal(legacy.state.control, "writer");
  await timed.handle({ type: "input", data: "echo single\r" }, legacy);
  await until(() => legacy.state.control === "free", "lease expiry");
  const prior = legacy.errors;
  await timed.handle({ type: "input", data: "echo blocked\r" }, legacy);
  assert.equal(legacy.errors, prior + 1);
  console.log(
    "PASS original single-shell grant, deadline and rejection after expiry",
  );
} finally {
  timed.stop();
}
