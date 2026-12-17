// One disposable, network-isolated Linux VM per authenticated owner session.
// The terminal is guest root. File API restrictions are not shell isolation.
// The caller owns device authentication, lease renewal and socket teardown.
import { createKernel } from "unkernel/web";
import { Runtime } from "psychoscript";

const policy = `
  if (!live || !granted || network) return false;
  if (op === "machine.boot" || op === "terminal.spawn" || op === "terminal.read" ||
      op === "terminal.claim") return true;
  if (op === "terminal.resize") return writer;
  if (op === "terminal.input") return writer && bytes > 0 && bytes <= 4096;
  if (op === "filesystem.list" || op === "filesystem.read") return home;
  return false;
`;
const FILE_BYTES = 32768;
const MAX_OUTPUT = 2 * 1024 * 1024;
const encode = new TextEncoder();
const home = (path) =>
  typeof path === "string" &&
  path.length <= 1024 &&
  !/[\x00-\x1f\x7f]/.test(path) &&
  (path === "/root" ||
    (path.startsWith("/root/") &&
      path
        .slice(6)
        .split("/")
        .every((x) => x && x !== "." && x !== "..")));

// Paths are passed as argv, never evaluated as shell code. NUL separates
// records so spaces, quotes, separators and hidden files cannot skew fields.
const inventory = `
  cd "$1"
  [ "$(pwd -P)" = "$1" ] || exit 1
  count=0
  for file in .[!.]* ..?* *; do
    [ -e "$file" ] || [ -L "$file" ] || continue
    count=$((count+1))
    [ "$count" -le 256 ] || exit 1
    info=$(/bin/busybox stat -c '%f %s' "./$file") || continue
    printf '%s\\0%s\\0' "$file" "$info"
  done
`;
const readFile = `
  [ -f "$1" ] || exit 1
  exec 3<"$1"
  [ -f /proc/self/fd/3 ] || exit 1
  [ "$(/bin/busybox readlink /proc/self/fd/3)" = "$1" ] || exit 1
  /bin/busybox head -c 32769 <&3
`;

function parseEntries(text) {
  if (!text) return [];
  const rows = text.split("\0");
  if (rows.pop() !== "" || rows.length % 2 || rows.length > 512) throw Error();
  const result = [];
  for (let i = 0; i < rows.length; i += 2) {
    const name = rows[i];
    if (!name || /[\x00-\x1f\x7f/]/.test(name) || name === "." || name === "..")
      continue;
    const parts = /^([0-9a-fA-F]+) ([0-9]+)$/.exec(rows[i + 1]);
    if (!parts) throw Error();
    const mode = parseInt(parts[1], 16) & 0xf000;
    const size = Number(parts[2]);
    if (!Number.isSafeInteger(size)) throw Error();
    result.push({
      name,
      kind: mode === 0x4000 ? "directory" : mode === 0x8000 ? "file" : "other",
      size,
    });
  }
  return result.sort(
    (a, b) =>
      (b.kind === "directory") - (a.kind === "directory") ||
      (a.name === b.name ? 0 : a.name < b.name ? -1 : 1),
  );
}

// Browser attachments share the host-side reader. Calling vm.attach() per
// viewer would evict the previous reader and stall detached jobs on PTY credit.
const MAX_SHELLS = 4;
const HISTORY = 16384;
const HANDOVER_CONTEXT = 4096;
const CONTROL_MS = 120000;
function isAgentPeer(peer) {
  return (
    peer?.kind === "agent" ||
    peer?.role === "agent" ||
    peer?.actor === "agent" ||
    peer?.type === "agent" ||
    peer?.operator === "agent" ||
    peer?.isAgent === true ||
    peer?.agent === true
  );
}
export async function createSession(
  kernel,
  bootPeer,
  { leaseMs = CONTROL_MS } = {},
) {
  if (
    !(kernel instanceof WebAssembly.Module) ||
    !Number.isInteger(leaseMs) ||
    leaseMs < 1 ||
    leaseMs > CONTROL_MS
  )
    throw Error("Invalid machine settings");
  const peers = new Map(),
    shells = new Map();
  let vm,
    stopped = false,
    serial = 0,
    output = 0,
    pending = Promise.resolve(),
    depth = 0;
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const t of shells.values()) clearTimeout(t.timer);
    shells.clear();
    peers.clear();
    vm?.stop();
  }
  function allowed(peer, op) {
    if (stopped || !peer || (op !== "machine.boot" && !peers.has(peer)))
      return false;
    try {
      return peer.allows(op) === true;
    } catch {
      return false;
    }
  }
  function send(peer, event, op) {
    if (!peers.has(peer) || (op && !allowed(peer, op))) return;
    try {
      peer.send(event);
    } catch {
      /* Drop a closed transport. */
    }
  }
  function writer(t, peer) {
    return (
      !!t &&
      !(t.agentPaused && isAgentPeer(peer)) &&
      t.owner === peer &&
      t.until > Date.now() &&
      allowed(peer, "terminal.read") &&
      allowed(peer, "terminal.input") &&
      (!t.explicit || allowed(peer, "terminal.control"))
    );
  }
  async function gate(peer, op, { path, bytes = 0, t, explicit = false } = {}) {
    const grant = op === "terminal.claim" ? "terminal.input" : op;
    const authorized = () =>
      allowed(peer, grant) &&
      (!explicit || allowed(peer, "terminal.control")) &&
      (!op.startsWith("terminal.") || allowed(peer, "terminal.read")) &&
      (!t || (peers.get(peer)?.shell === t && writer(t, peer)));
    if (!authorized()) throw Error();
    const runtime = Runtime.make({
      globals: () => ({
        op,
        live: !stopped,
        granted: authorized(),
        home: home(path),
        network: false,
        bytes,
        writer: writer(t, peer),
      }),
      limits: { timeoutMs: 100, maxOutputBytes: 128, maxValueDepth: 2 },
    });
    const result = await runtime.execute(policy);
    if (!result.ok || result.value !== true || !authorized()) throw Error();
  }
  async function inspect(path, script) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 4000);
    try {
      const r = await vm.exec("/bin/sh", ["-ec", script, "files", path], {
        timeout: 2500,
        signal: abort.signal,
        encoding: "buffer",
        maxBuffer: FILE_BYTES + 1,
      });
      if (r.exitCode !== 0 || r.stdout.byteLength > FILE_BYTES) throw Error();
      return new TextDecoder("utf-8", { fatal: true }).decode(r.stdout);
    } finally {
      clearTimeout(timer);
    }
  }

  function release(t, peer, disconnected = false) {
    if (!t || t.owner !== peer) return;
    clearTimeout(t.timer);
    t.resume =
      disconnected &&
      typeof peer?.sessionId === "string" &&
      peer.sessionId.length > 0 &&
      t.until > Date.now()
        ? { sessionId: peer.sessionId, until: t.until, explicit: t.explicit }
        : null;
    t.owner = null;
    t.until = 0;
  }
  function lease(t, peer, explicit, until) {
    if (until <= Date.now()) return false;
    if (
      !allowed(peer, "terminal.input") ||
      (explicit && !allowed(peer, "terminal.control"))
    )
      return false;
    clearTimeout(t.timer);
    t.owner = peer;
    t.explicit = explicit;
    t.resume = null;
    t.until = until;
    t.operator = isAgentPeer(peer) ? "agent" : "human";
    t.timer = setTimeout(
      () => {
        if (t.owner !== peer || stopped) return;
        release(t, peer);
        publish();
      },
      Math.max(0, until - Date.now()),
    );
    return true;
  }
  function claim(t, peer, explicit = true, until = Date.now() + leaseMs) {
    if (until <= Date.now()) return false;
    if (isAgentPeer(peer) && t.agentPaused) return false;
    if (
      !allowed(peer, "terminal.input") ||
      (explicit && !allowed(peer, "terminal.control"))
    )
      return false;
    if (t.owner && writer(t, t.owner)) return false;
    release(t, t.owner);
    return lease(t, peer, explicit, until);
  }
  function notifyHandover(t, event, target) {
    for (const [peer, view] of peers) {
      if (view.shell !== t || (target && peer !== target)) continue;
      if (!allowed(peer, "terminal.read")) continue;
      send(peer, event, "terminal.read");
    }
  }
  function publish(resetPeer) {
    const attached = [...peers.values()];
    const items = [...shells.values()].map((t) => ({
      id: t.id,
      number: t.number,
      pid: t.pty.pid,
      cols: t.pty.cols,
      rows: t.pty.rows,
      viewers: attached.filter((v) => v.shell === t).length,
    }));
    for (const [peer, view] of peers) {
      if (!allowed(peer, "terminal.read")) continue;
      const t = view.shell;
      const control = !t
        ? "none"
        : writer(t, peer)
          ? "writer"
          : writer(t, t.owner)
            ? "observer"
            : "free";
      const reset = peer === resetPeer;
      send(
        peer,
        {
          type: "terminals",
          id: t?.id ?? null,
          items,
          control,
          until: t?.until ?? 0,
          agentPaused: !!t?.agentPaused,
          handoverSeq: t?.handoverSeq ?? 0,
          operator: t?.owner
            ? (t.operator ?? (isAgentPeer(t.owner) ? "agent" : "human"))
            : null,
          reset,
          spawn:
            shells.size < MAX_SHELLS &&
            allowed(peer, "terminal.spawn") &&
            allowed(peer, "terminal.control"),
          input: allowed(peer, "terminal.input"),
          claim:
            allowed(peer, "terminal.control") &&
            allowed(peer, "terminal.input") &&
            !(isAgentPeer(peer) && t?.agentPaused),
          resize: allowed(peer, "terminal.resize"),
        },
        "terminal.read",
      );
      if (reset && t?.history)
        send(
          peer,
          { type: "output", id: t.id, data: t.history, replay: true },
          "terminal.read",
        );
    }
  }
  function detach(peer) {
    release(peers.get(peer)?.shell, peer, true);
    if (peers.delete(peer)) publish();
  }
  function select(peer, t, initial = false, created = false) {
    const view = peers.get(peer);
    if (!view || !allowed(peer, "terminal.read") || (t && !shells.has(t.id)))
      throw Error();
    if (view.shell !== t) release(view.shell, peer);
    view.shell = t;
    view.legacy = initial;
    // A reconnect resumes the previous input path only after actual transport
    // loss. Expiry, switching PTYs and manual release require a fresh claim.
    if (created) claim(t, peer, !initial);
    else if (initial && t?.resume && t.resume.sessionId === peer.sessionId)
      claim(t, peer, t.resume.explicit, t.resume.until);
    publish(peer);
  }
  async function outputLoop(t) {
    const reader = t.pty.output.getReader();
    const decoder = new TextDecoder();
    try {
      while (!stopped) {
        const { value, done } = await reader.read();
        if (done || stopped) break;
        output += value.byteLength;
        if (output > MAX_OUTPUT) {
          for (const peer of peers.keys())
            send(
              peer,
              {
                type: "error",
                message:
                  "Terminal output limit reached. Reconnect for a fresh workspace.",
              },
              "terminal.read",
            );
          stop();
          return;
        }
        for (let i = 0; i < value.byteLength; i += 8192) {
          const data = decoder.decode(value.subarray(i, i + 8192), {
            stream: true,
          });
          if (!data) continue;
          t.history = (t.history + data).slice(-HISTORY);
          t.outputSeq += data.length;
          for (const [peer, view] of peers)
            if (view.shell === t)
              send(peer, { type: "output", id: t.id, data }, "terminal.read");
        }
      }
    } finally {
      reader.releaseLock();
      if (!stopped) {
        release(t, t.owner);
        shells.delete(t.id);
        for (const [peer, view] of peers)
          if (view.shell === t) {
            view.shell = null;
            send(
              peer,
              {
                type: "output",
                id: t.id,
                data: "\r\nShell exited. Choose another shell or start a new one.\r\n",
              },
              "terminal.read",
            );
          }
        publish();
      }
    }
  }
  async function shell(peer, explicit = false) {
    if (shells.size >= MAX_SHELLS) throw Error();
    await gate(peer, "terminal.spawn", { explicit });
    if (
      !allowed(peer, "terminal.spawn") ||
      (explicit && !allowed(peer, "terminal.control"))
    )
      throw Error();
    const pty = await vm.spawn("/bin/sh", ["-i"], {
      cwd: "/root",
      env: { HOME: "/root", PS1: "\\w # " },
      pty: true,
      detachable: true,
      cols: 48,
      rows: 24,
      term: "xterm-256color",
      timeout: 3500,
    });
    pty.ended.catch(() => {});
    if (
      !pty.sessionId ||
      !allowed(peer, "terminal.read") ||
      !allowed(peer, "terminal.spawn") ||
      (explicit && !allowed(peer, "terminal.control"))
    ) {
      await pty.close().catch(() => {});
      throw Error();
    }
    const t = {
      id: crypto.randomUUID(),
      number: ++serial,
      pty,
      history: "",
      resume: null,
      owner: null,
      until: 0,
      operator: null,
      outputSeq: 0,
      takeoverSeq: 0,
      handoverSeq: 0,
      agentPaused: false,
      pausedAgent: null,
      pausedAgentExplicit: true,
    };
    shells.set(t.id, t);
    outputLoop(t).catch(() => {});
    return t;
  }

  async function open(peer, id) {
    if (!allowed(peer, "terminal.read")) return;
    await gate(peer, "terminal.read");
    if (id !== undefined && !shells.has(id)) {
      select(peer, null);
      send(peer, {
        type: "error",
        message: "That shell ended. Choose another shell or start a new one.",
      });
      return;
    }
    const t = id === undefined ? shells.values().next().value : shells.get(id);
    if (!t && allowed(peer, "terminal.spawn"))
      return select(peer, await shell(peer), true, true);
    select(peer, t ?? null, true);
  }

  async function dispatch(m, peer) {
    const view = peers.get(peer);
    if (!view || stopped) return;
    const t = view.shell;
    const current = () =>
      !!t && (m.id === t.id || (view.legacy && m.id === undefined));
    try {
      switch (m?.type) {
        case "new":
          await gate(peer, "terminal.read");
          return select(peer, await shell(peer, true), false, true);
        case "attach": {
          await gate(peer, "terminal.read");
          const chosen = shells.get(m.id);
          if (!chosen) throw Error();
          return select(peer, chosen);
        }
        case "detach":
          await gate(peer, "terminal.read");
          if (!current()) throw Error();
          return select(peer, null);
        case "control":
        case "release":
          if (!current()) throw Error();
          await gate(peer, "terminal.claim", {
            explicit: m.type === "control",
          });
          if (!shells.has(t.id)) throw Error();
          if (m.type === "control") {
            if (!claim(t, peer)) throw Error();
          } else {
            if (!writer(t, peer)) throw Error();
            release(t, peer);
          }
          return publish();
        case "takeover":
        case "handover":
        case "agent_pause": {
          if (!current()) throw Error();
          await gate(peer, "terminal.claim", { explicit: true });
          if (
            !shells.has(t.id) ||
            isAgentPeer(peer) ||
            !t.owner ||
            !writer(t, t.owner) ||
            !isAgentPeer(t.owner)
          )
            throw Error();
          t.handoverSeq += 1;
          const seq = t.handoverSeq;
          const previous = t.owner;
          const explicit = t.explicit;
          release(t, previous);
          t.pausedAgent = previous;
          t.pausedAgentExplicit = explicit;
          t.agentPaused = true;
          t.takeoverSeq = t.outputSeq;
          if (!lease(t, peer, true, Date.now() + leaseMs)) throw Error();
          publish();
          notifyHandover(t, {
            type: "handover",
            id: t.id,
            shellId: t.id,
            phase: "takeover",
            from: "agent",
            to: "human",
            agentPaused: true,
            handoverSeq: seq,
          });
          return;
        }
        case "handback":
        case "agent_resume":
        case "resume": {
          if (!current()) throw Error();
          await gate(peer, "terminal.claim", { explicit: true });
          if (
            !shells.has(t.id) ||
            isAgentPeer(peer) ||
            !t.agentPaused ||
            !writer(t, peer)
          )
            throw Error();
          const agent = t.pausedAgent;
          const agentView = agent && peers.get(agent);
          const explicit = t.pausedAgentExplicit !== false;
          if (
            !agent ||
            !agentView ||
            agentView.shell !== t ||
            !allowed(agent, "terminal.read") ||
            !allowed(agent, "terminal.input") ||
            (explicit && !allowed(agent, "terminal.control"))
          )
            throw Error();
          const since = Math.max(0, t.outputSeq - t.takeoverSeq);
          const recent = since
            ? t.history.slice(-Math.min(t.history.length, since))
            : "";
          const tail = recent.slice(-HANDOVER_CONTEXT);
          const truncated = recent.length > HANDOVER_CONTEXT;
          const seq = t.handoverSeq;
          release(t, peer);
          t.agentPaused = false;
          if (!lease(t, agent, explicit, Date.now() + leaseMs)) throw Error();
          t.pausedAgent = null;
          t.takeoverSeq = t.outputSeq;
          publish();
          notifyHandover(t, {
            type: "handover",
            id: t.id,
            shellId: t.id,
            phase: "handback",
            from: "human",
            to: "agent",
            agentPaused: false,
            handoverSeq: seq,
          });
          send(
            agent,
            {
              type: "context_refresh",
              id: t.id,
              shellId: t.id,
              handoverSeq: seq,
              tail,
              truncated,
            },
            "terminal.read",
          );
          return;
        }
        case "input":
          if (
            !current() ||
            typeof m.data !== "string" ||
            m.data.length > 4096 ||
            (isAgentPeer(peer) && t.agentPaused)
          )
            throw Error();
          await gate(peer, "terminal.input", {
            t,
            bytes: encode.encode(m.data).length,
          });
          if (!writer(t, peer)) throw Error();
          return await t.pty.write(m.data);
        case "resize":
          if (
            !current() ||
            !Number.isInteger(m.cols) ||
            !Number.isInteger(m.rows) ||
            m.cols < 1 ||
            m.rows < 1 ||
            m.cols > 400 ||
            m.rows > 200
          )
            throw Error();
          await gate(peer, "terminal.resize", { t });
          if (!writer(t, peer)) throw Error();
          t.pty.resize(m.cols, m.rows);
          return publish();
        case "list":
        case "read": {
          const list = m.type === "list";
          const op = list ? "filesystem.list" : "filesystem.read";
          await gate(peer, op, { path: m.path });
          if (!allowed(peer, op)) throw Error();
          const text = await inspect(m.path, list ? inventory : readFile);
          if (list)
            send(
              peer,
              { type: "files", path: m.path, entries: parseEntries(text) },
              op,
            );
          else {
            if (text.includes("\0")) throw Error();
            send(peer, { type: "file", path: m.path, data: text }, op);
          }
          return;
        }
        default:
          throw Error();
      }
    } catch {
      const message =
        m?.type === "read"
          ? "Open a regular UTF-8 file under /root, up to 32 KiB."
          : m?.type === "list"
            ? "Choose a folder under /root with at most 256 entries."
            : "Terminal request unavailable. Check your shell and input access.";
      send(peer, { type: "error", message });
    }
  }
  function enqueue(peer, work) {
    if (stopped || depth >= 64) {
      send(peer, { type: "error", message: "Too many pending requests." });
      return Promise.resolve();
    }
    depth++;
    const next = pending
      .then(() => {
        if (peers.has(peer)) return work();
      })
      .finally(() => {
        depth--;
      });
    pending = next.catch(() => {});
    return next;
  }
  try {
    await gate(bootPeer, "machine.boot");
    vm = await createKernel({
      kernel,
      worker: false,
      cpus: 1,
      jit: false,
      memoryMiB: 64,
      net: false,
    });
    if (!allowed(bootPeer, "machine.boot")) throw Error();
    const r = await vm.exec("/bin/busybox", ["mkdir", "-p", "/root/Desktop"], {
      maxBuffer: 512,
      timeout: 2500,
    });
    if (r.exitCode !== 0 || !allowed(bootPeer, "machine.boot"))
      throw Error("Desktop initialization failed");
    return {
      stop,
      get stopped() {
        return stopped;
      },
      detach,
      attach(peer, id) {
        if (stopped || peers.has(peer) || peers.size >= 4 || depth >= 64)
          throw Error("Invalid attachment");
        peers.set(peer, { shell: null, legacy: false });
        return enqueue(peer, () => open(peer, id)).catch((error) => {
          detach(peer);
          throw error;
        });
      },
      handle(message, peer) {
        return enqueue(peer, () => dispatch(message, peer));
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}
