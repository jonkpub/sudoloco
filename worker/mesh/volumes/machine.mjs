// Fixed feasibility test, one no-distro VM, no caller-controlled guest code.
// This is per-interface gating in the trusted adapter. Both shells share the
// same guest user, filesystem and process namespace.
import { createKernel } from "unkernel/web";
import { Runtime } from "psychoscript";

const POLICY = `
  if (machine !== "proof" || network !== false) return false;
  if (op === "machine.boot" || op === "machine.inspect") return role === "host";
  if (op === "terminal.spawn" || op === "terminal.read" || op === "terminal.input")
    return role === "writer" || role === "reader";
  if (op === "terminal.attach") return role === "writer";
  if (op === "filesystem.touch") return role === "writer" && path === "/root/Desktop/hello.txt";
  if (op === "filesystem.list") return role === "reader" && path === "/root/Desktop";
  if (op === "process.observe") return role === "host" && path === "/proc";
  return false;
`;

function assert(ok, reason) {
  if (!ok) throw new Error(reason);
}

async function allowed(op, role, path = "") {
  const runtime = Runtime.make({
    globals: () => ({ machine: "proof", network: false, op, role, path }),
    limits: { timeoutMs: 100, maxOutputBytes: 128, maxValueDepth: 2 },
  });
  const decision = await runtime.execute(POLICY);
  assert(decision.ok && typeof decision.value === "boolean", "policy failed");
  return decision.value;
}

const desktop = "/root/Desktop";
const writer = [
  'printf "ready|%s|%s|%s\\n" "$$" "$MESH_ROLE" "$(tty)"',
  "read -r request",
  '[ "$request" = touch ]',
  "mkdir -p ~/Desktop",
  "touch ~/Desktop/hello.txt",
  'printf "wrote|%s|%s\\n" "$$" "$MESH_ROLE"',
].join("\n");
const reader = [
  'printf "ready|%s|%s|%s\\n" "$$" "$MESH_ROLE" "$(tty)"',
  "read -r request",
  '[ "$request" = list ]',
  'stat -c "%n|%F|%s" ~/Desktop/*',
].join("\n");
const processes = [
  'for pid in 1 "$1" "$2"; do',
  '  IFS= read -r name < "/proc/$pid/comm"',
  '  printf "%s|%s\\n" "$pid" "$name"',
  "done",
].join("\n");

async function readLine(stream) {
  const decoder = new TextDecoder();
  let line = "";
  while (line.length <= 512) {
    const { done, value } = await stream.read();
    assert(!done && value.byteLength <= 512, "missing PTY handshake");
    line += decoder.decode(value, { stream: true });
    if (line.endsWith("\n")) return line.trim();
  }
  throw new Error("PTY handshake too long");
}

async function finish(pty, stream) {
  const decoder = new TextDecoder();
  let output = "";
  for (;;) {
    const { done, value } = await stream.read();
    if (done) break;
    assert(
      value.byteLength <= 1024 && output.length + value.byteLength <= 1024,
      "PTY output limit",
    );
    output += decoder.decode(value, { stream: true });
  }
  const exit = await pty.ended;
  assert(exit.type === "exit" && exit.code === 0, "PTY failed");
  return output.trim().split(/\r?\n/);
}

export async function machineProof(kernel) {
  assert(kernel instanceof WebAssembly.Module, "precompiled kernel required");
  let vm,
    timer,
    closed = false;
  const checks = [];
  async function gate(op, role = "host", path = "") {
    assert(
      !closed && (await allowed(op, role, path)),
      "interface denied: " + op,
    );
    checks.push(role + "/" + op);
  }
  async function spawn(role, script) {
    await gate("terminal.spawn", role);
    const pty = await vm.spawn("/bin/sh", ["-ec", script], {
      pty: true,
      detachable: true,
      timeout: 3000,
      env: { MESH_ROLE: role },
    });
    assert(pty.sessionId, "missing detachable PTY");
    await gate("terminal.read", role);
    const stream = pty.output.getReader();
    const line = await readLine(stream);
    const tty = "/dev/pts/" + pty.pts;
    assert(line === ["ready", pty.pid, role, tty].join("|"), "wrong PTY");
    return { pty, stream, info: { role, pid: pty.pid, tty } };
  }
  async function exec(file, args) {
    const r = await vm.exec(file, args, { maxBuffer: 1024, timeout: 3000 });
    assert(r.exitCode === 0, "inspection failed");
    return r.stdout.trim();
  }
  async function run() {
    assert(
      !(await allowed("filesystem.touch", "reader", desktop + "/hello.txt")),
      "unexpected reader write",
    );
    await gate("machine.boot");
    // No net, distro, disk, host mounts, host commands or worker thread.
    vm = await createKernel({
      kernel,
      worker: false,
      memoryMiB: 64,
      cpus: 1,
      jit: false,
    });
    if (closed) {
      vm.stop();
      throw new Error("late VM boot");
    }
    await gate("machine.inspect");
    const os = await exec("/bin/uname", ["-srm"]);
    assert(os.startsWith("Linux "), "expected Linux");
    const a = await spawn("writer", writer);
    const b = await spawn("reader", reader);
    assert(
      a.info.pid !== b.info.pid && a.info.tty !== b.info.tty,
      "expected two sessions",
    );
    await gate("process.observe", "host", "/proc");
    const rows = await exec("/bin/sh", [
      "-ec",
      processes,
      "inspect",
      String(a.info.pid),
      String(b.info.pid),
    ]);
    const procs = rows.split("\n").map((row) => {
      const [pid, name] = row.split("|");
      return { pid: Number(pid), name };
    });
    assert(
      procs.length === 3 &&
        procs[0].pid === 1 &&
        [a, b].every(
          (p, i) =>
            procs[i + 1].pid === p.info.pid && procs[i + 1].name === "sh",
        ),
      "missing guest shell",
    );

    await gate("terminal.attach", "writer");
    const attached = await vm.attach(a.pty.sessionId, {
      replay: false,
      timeout: 3000,
    });
    assert(
      attached.pid === a.info.pid && attached.pts === a.pty.pts,
      "session changed",
    );
    assert(
      (await a.stream.read()).done && (await a.pty.ended).type === "lost",
      "old PTY still attached",
    );
    await gate("filesystem.touch", "writer", desktop + "/hello.txt");
    await gate("terminal.input", "writer");
    await attached.write("touch\n");
    await gate("terminal.read", "writer");
    const wrote = await finish(attached, attached.output.getReader());
    assert(wrote.includes("wrote|" + a.info.pid + "|writer"), "writer failed");
    await gate("filesystem.list", "reader", desktop);
    await gate("terminal.input", "reader");
    await b.pty.write("list\n");
    const lines = await finish(b.pty, b.stream);
    const files = lines
      .filter((line) => line.startsWith(desktop + "/"))
      .map((line) => {
        const [path, type, size] = line.split("|");
        return { path, type, bytes: Number(size) };
      });
    assert(
      files.length === 1 &&
        files[0].path === desktop + "/hello.txt" &&
        files[0].bytes === 0 &&
        files[0].type === "regular empty file",
      "shared file missing",
    );
    return {
      os,
      shells: [a.info, b.info],
      reattached: true,
      processes: procs,
      files,
      policy: { allowed: checks, readerWriteDenied: true },
    };
  }
  try {
    return await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("machine proof timed out")),
          10000,
        );
      }),
    ]);
  } finally {
    closed = true;
    clearTimeout(timer);
    vm?.stop();
  }
}
