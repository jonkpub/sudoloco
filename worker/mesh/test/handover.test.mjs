// Pure-Node handover tests for worker/mesh/volumes/session.mjs.
// The VM and policy runtime are local fixtures; no guest WASM or network runs.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

const runtimeSource = `
  export const Runtime = {
    make({ globals }) {
      return {
        async execute() {
          const g = globals();
          let value = false;
          if (!g.live || !g.granted || g.network) value = false;
          else if (
            g.op === "machine.boot" ||
            g.op === "terminal.spawn" ||
            g.op === "terminal.read" ||
            g.op === "terminal.claim"
          )
            value = true;
          else if (g.op === "terminal.resize") value = g.writer;
          else if (g.op === "terminal.input")
            value = !!g.writer && g.bytes > 0 && g.bytes <= 4096;
          else if (g.op === "filesystem.list" || g.op === "filesystem.read")
            value = g.home;
          return { ok: true, value };
        },
      };
    },
  };
`;

const unkernelSource = `
  export async function createKernel() {
    if (typeof globalThis.__createHandoverVM !== "function")
      throw Error("Missing test VM");
    return globalThis.__createHandoverVM();
  }
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "unkernel/web")
      return {
        url:
          "data:text/javascript;base64," +
          Buffer.from(unkernelSource).toString("base64"),
        shortCircuit: true,
      };
    if (specifier === "psychoscript")
      return {
        url:
          "data:text/javascript;base64," +
          Buffer.from(runtimeSource).toString("base64"),
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});

const { createSession } = await import("../volumes/session.mjs");
const kernel = new WebAssembly.Module(
  new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
);
const encoder = new TextEncoder();
const all = [
  "terminal.read",
  "terminal.spawn",
  "terminal.input",
  "terminal.control",
  "terminal.resize",
  "filesystem.list",
  "filesystem.read",
];

function createFixture() {
  let pid = 100;
  const ptys = [];
  const vm = {
    exec: async () => ({ exitCode: 0, stdout: "" }),
    spawn: async (_file, _args, options) => {
      const pty = createPty(++pid, options.cols, options.rows);
      ptys.push(pty);
      return pty;
    },
    stop() {
      for (const pty of ptys) pty.end();
    },
  };
  return { vm, ptys };
}

function createPty(pid, cols, rows) {
  let controller;
  const output = new ReadableStream({
    start(c) {
      controller = c;
    },
  });
  const writes = [];
  let closed = false;
  const pty = {
    sessionId: crypto.randomUUID(),
    pid,
    cols,
    rows,
    output,
    writes,
    ended: new Promise(() => {}),
    async write(data) {
      writes.push(data);
      return data.length;
    },
    resize(nextCols, nextRows) {
      this.cols = nextCols;
      this.rows = nextRows;
    },
    async close() {
      closed = true;
    },
    emit(data) {
      if (!closed) controller.enqueue(encoder.encode(data));
    },
    end() {
      if (closed) return;
      closed = true;
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
  };
  return pty;
}

function peer({ kind, role, grants = all } = {}) {
  const events = [];
  const allowed = new Set(["machine.boot", ...grants]);
  let expired = false;
  const p = {
    events,
    sessionId: crypto.randomUUID(),
    allows: (op) => !expired && allowed.has(op),
    send: (event) => events.push(event),
    get state() {
      return events.findLast((event) => event.type === "terminals");
    },
    get output() {
      return events
        .filter((event) => event.type === "output")
        .map((event) => event.data)
        .join("");
    },
    get errors() {
      return events.filter((event) => event.type === "error").length;
    },
    get handovers() {
      return events.filter((event) => event.type === "handover");
    },
    get refreshes() {
      return events.filter((event) => event.type === "context_refresh");
    },
    expire() {
      expired = true;
    },
  };
  if (kind !== undefined) p.kind = kind;
  if (role !== undefined) p.role = role;
  return p;
}

const send = (session, p, type, fields = {}) =>
  session.handle({ type, id: p.state?.id, ...fields }, p);

async function until(predicate, label) {
  const end = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > end) throw Error("Timed out: " + label);
    await delay(5);
  }
}

test("agent pauses for human takeover and resumes with context refresh", async () => {
  const { vm, ptys } = createFixture();
  globalThis.__createHandoverVM = () => vm;
  const agent = peer({ kind: "agent" });
  const human = peer({ kind: "human" });
  const observer = peer({ role: "observer", grants: ["terminal.read"] });
  const session = await createSession(kernel, agent, { leaseMs: 5000 });
  try {
    await session.attach(agent);
    const shellId = agent.state.id;
    const pty = ptys[0];
    assert.equal(agent.state.control, "writer");
    assert.equal(agent.state.operator, "agent");
    assert.equal(agent.state.agentPaused, false);
    assert.equal(agent.state.handoverSeq, 0);

    pty.emit("agent-ready\r\n");
    await until(() => agent.output.includes("agent-ready"), "initial output");

    await session.attach(human, shellId);
    await session.attach(observer, shellId);
    assert.equal(agent.state.control, "writer");
    assert.equal(human.state.control, "observer");
    assert.equal(observer.state.control, "observer");

    // Read-only observers cannot write, resize or start/return a handover.
    const observerErrors = observer.errors;
    await send(session, observer, "handover");
    await send(session, observer, "input", { data: "echo observer\r" });
    await send(session, observer, "resize", { cols: 99, rows: 31 });
    await send(session, observer, "handback");
    assert.equal(observer.errors, observerErrors + 4);
    assert.equal(agent.state.control, "writer");
    assert.equal(human.state.control, "observer");
    assert.equal(pty.writes.length, 0);

    await send(session, human, "takeover");
    assert.equal(human.errors, 0);
    assert.equal(agent.state.control, "observer");
    assert.equal(agent.state.agentPaused, true);
    assert.equal(agent.state.operator, "human");
    assert.equal(agent.state.handoverSeq, 1);
    assert.equal(human.state.control, "writer");
    assert.equal(human.state.agentPaused, true);
    assert.equal(human.state.operator, "human");
    const takeover = agent.handovers.find((event) => event.phase === "takeover");
    assert.ok(takeover);
    assert.equal(takeover.shellId, shellId);
    assert.equal(takeover.from, "agent");
    assert.equal(takeover.to, "human");
    assert.equal(takeover.handoverSeq, 1);
    assert.equal(takeover.agentPaused, true);
    assert.equal(observer.handovers.length, 1);

    // The paused agent is rejected even before reaching the PTY.
    const agentErrors = agent.errors;
    const writesBeforePause = pty.writes.length;
    await send(session, agent, "input", { data: "echo paused-agent\r" });
    await send(session, agent, "resize", { cols: 80, rows: 20 });
    await send(session, agent, "control");
    assert.equal(agent.errors, agentErrors + 3);
    assert.equal(pty.writes.length, writesBeforePause);

    // The human owns the exclusive writer lease while the agent is paused.
    await send(session, human, "input", { data: "echo human-step\r" });
    assert.equal(pty.writes.at(-1), "echo human-step\r");
    assert.equal(pty.writes.length, writesBeforePause + 1);
    pty.emit("echo human-step\r\nhuman-step\r\n");
    await until(
      () =>
        agent.output.includes("human-step") &&
        human.output.includes("human-step"),
      "human output observed",
    );

    await send(session, human, "handback");
    assert.equal(human.errors, 0);
    assert.equal(human.state.control, "observer");
    assert.equal(agent.state.control, "writer");
    assert.equal(agent.state.agentPaused, false);
    assert.equal(agent.state.operator, "agent");
    assert.equal(agent.state.handoverSeq, 1);
    const handback = agent.handovers.at(-1);
    assert.equal(handback.phase, "handback");
    assert.equal(handback.from, "human");
    assert.equal(handback.to, "agent");
    assert.equal(handback.agentPaused, false);
    assert.equal(handback.handoverSeq, 1);
    const refresh = agent.refreshes.at(-1);
    assert.ok(refresh);
    assert.equal(refresh.shellId, shellId);
    assert.equal(refresh.id, shellId);
    assert.equal(refresh.handoverSeq, 1);
    assert.equal(refresh.truncated, false);
    assert.ok(refresh.tail.includes("human-step"));
    assert.ok(!refresh.tail.includes("agent-ready"));

    // The agent receives input again after the handback.
    const errorsAfterResume = agent.errors;
    await send(session, agent, "input", { data: "echo agent-back\r" });
    assert.equal(agent.errors, errorsAfterResume);
    assert.equal(pty.writes.at(-1), "echo agent-back\r");
  } finally {
    session.stop();
  }
});

test("agent_resume refreshes bounded context and expired peers get no events", async () => {
  const { vm, ptys } = createFixture();
  globalThis.__createHandoverVM = () => vm;
  const agent = peer({ role: "agent" });
  const human = peer({ kind: "human" });
  const observer = peer({ grants: ["terminal.read"] });
  const session = await createSession(kernel, agent, { leaseMs: 5000 });
  try {
    await session.attach(agent);
    const shellId = agent.state.id;
    const pty = ptys[0];
    pty.emit("before-takeover\r\n");
    await until(() => agent.output.includes("before-takeover"), "initial output");

    await session.attach(human, shellId);
    await session.attach(observer, shellId);
    await until(() => observer.output.includes("before-takeover"), "observer output");

    await send(session, human, "handover");
    assert.equal(human.state.control, "writer");
    assert.equal(agent.state.agentPaused, true);
    assert.equal(agent.state.handoverSeq, 1);

    const humanOutput = "x".repeat(6000) + "HUMAN-END\r\n";
    pty.emit(humanOutput);
    await until(() => agent.output.includes("HUMAN-END"), "long human output");

    // Expire the observer before the handback notifications and more output.
    observer.expire();
    const frozen = observer.events.length;
    await send(session, human, "agent_resume");
    assert.equal(human.errors, 0);
    assert.equal(human.state.control, "observer");
    assert.equal(agent.state.control, "writer");
    assert.equal(agent.state.agentPaused, false);
    assert.equal(agent.state.handoverSeq, 1);

    const refresh = agent.refreshes.at(-1);
    assert.ok(refresh);
    assert.equal(refresh.shellId, shellId);
    assert.equal(refresh.handoverSeq, 1);
    assert.equal(refresh.truncated, true);
    assert.equal(refresh.tail.length, 4096);
    assert.ok(refresh.tail.endsWith("HUMAN-END\r\n"));
    assert.ok(!refresh.tail.includes("before-takeover"));

    pty.emit("AFTER-EXPIRY\r\n");
    await until(() => agent.output.includes("AFTER-EXPIRY"), "resumed output");
    await delay(20);
    assert.equal(observer.events.length, frozen);
    assert.ok(!observer.output.includes("AFTER-EXPIRY"));

    // A new takeover gets the next sequence number.
    await send(session, human, "takeover");
    assert.equal(human.errors, 0);
    assert.equal(agent.state.agentPaused, true);
    assert.equal(agent.state.handoverSeq, 2);
    assert.equal(observer.events.length, frozen);
  } finally {
    session.stop();
  }
});
