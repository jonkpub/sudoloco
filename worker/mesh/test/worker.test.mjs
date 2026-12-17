import { passkeyCases, stageAgentKey } from "./passkeys.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, createHash, createHmac } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import {
  claim,
  complete,
  createGraph,
  settle,
  LEASE_MS,
} from "../src/graph.mjs";

const key = () => randomBytes(32).toString("hex");
import { transferCases } from "./transfers.mjs";
import { expireTransfers, activeTransfers } from "../src/transfers.mjs";
import { stage } from "../stage.mjs";
const owner = key(),
  reviewer = key(),
  credentials = { linux: key(), browser: key(), azure: key(), oracle: key() };
const input = "Accepted bytes ✨\n";
const expected = createHash("sha256").update(input).digest("hex");
const task = (id, node, dependsOn = []) => ({
  id,
  node,
  title: "Hash " + id,
  input,
  dependsOn,
  operation: "sha256",
  approval: node !== "edge",
});
const plan = {
  objective: "Verify one file",
  agent: "planner",
  tasks: [
    task("a", "edge"),
    task("b", "browser", ["a"]),
    task("c", "linux", ["a"]),
    task("d", "edge", ["b", "c"]),
  ],
};
const port = async () => {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return String(p);
};

test("lease loss is disconnected and never automatically retried", () => {
  const w = createGraph(
    "w",
    { ...plan, tasks: [task("a", "edge"), task("b", "linux", ["a"])] },
    ["linux"],
    100,
  );
  settle(w, 100);
  const { grant } = claim(w, "edge", 101);
  assert.throws(
    () =>
      complete(
        w,
        "edge",
        { grant, ok: true, output: expected },
        101 + LEASE_MS,
      ),
    /expired/,
  );
  settle(w, 101 + LEASE_MS);
  assert.equal(w.status, "disconnected");
  assert.equal(w.tasks[0].executionUnconfirmed, true);
  assert.equal(w.tasks[1].status, "cancelled");
  assert.equal(claim(w, "edge", 102 + LEASE_MS).task, null);
});

test(
  "local workerd persists workflow and task records, gates grants and verifies results",
  { timeout: 75_000 },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), "mesh-worker-"));
    const cwd = join(temp, "private");
    const addr = await port(),
      base = "http://127.0.0.1:" + addr + "/v1/";
    let child;
    const stop = async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null)
        return;
      const done = once(child, "exit");
      process.kill(-child.pid, "SIGTERM");
      await done;
    };
    t.after(async () => {
      await stop();
      await rm(temp, { recursive: true, force: true });
    });
    const { flags: configFlags, services } = await stage(
      cwd,
      ["edge2", "edge3"],
      {
        MESH_OWNER: owner,
        MESH_REVIEWER: reviewer,
        MESH_NODES: JSON.stringify(credentials),
      },
    );
    await stageAgentKey(join(cwd, ".dev.vars"));
    await writeFile(join(cwd, "assets", "index.html"), "<p>site</p>");
    async function start() {
      const wrangler = new URL(
        "../node_modules/wrangler/bin/wrangler.js",
        import.meta.url,
      );
      child = spawn(
        process.execPath,
        [
          decodeURIComponent(wrangler.pathname),
          "dev",
          "--local",
          ...configFlags,
          "--ip",
          "127.0.0.1",
          "--port",
          addr,
          "--inspector-port",
          await port(),
        ],
        {
          cwd,
          detached: true,
          stdio: "ignore",
          env: {
            PATH: process.env.PATH,
            HOME: cwd,
            TMPDIR: cwd,
            WRANGLER_SEND_METRICS: "false",
          },
        },
      );
      for (let i = 0; i < 150; i++) {
        if (child.exitCode !== null) throw Error("Wrangler exited");
        const res = await fetch(base + "workflows").catch(() => null);
        if (res?.status === 401) return;
        await wait(100);
      }
      throw Error("Wrangler readiness timeout");
    }
    const send = async (path, token, body, expected = 200) => {
      const r = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      assert.equal(
        r.status,
        expected,
        path + ": " + (data.error ?? "unexpected success"),
      );
      return data;
    };
    await start();
    assert.match(await (await fetch(base + "../")).text(), /site/);
    await send("workflows", credentials.linux, undefined, 401);
    await send("workflows", reviewer, plan, 403);
    for (const bad of [
      [task("x", "offmesh")],
      [{ ...task("x", "linux"), approval: false }],
      [{ ...task("x", "linux"), operation: "arbitrary" }],
      [task("a", "edge", ["b"]), task("b", "linux", ["a"])],
      [task("a", "edge"), task("a", "edge")],
      [{ ...task("x", "linux"), input: "x".repeat(1025) }],
      [{ ...task("x", "linux"), input: "invalid\u0000bytes" }],
      [{ ...task("x", "linux"), input: "unpaired\udfff" }],
      [{ ...task("x", "linux"), input: { file: "x" } }],
    ]) {
      await send("workflows", owner, { ...plan, tasks: bad }, 400);
    }
    let w = await send("workflows", owner, plan, 201);
    const path = "workflows/" + w.id,
      body = { workflowId: w.id };
    const review = (id, action, data = {}, code = 200) =>
      send(
        path + "/tasks/" + id + "/" + action,
        reviewer,
        { revision: w.revision, ...data },
        code,
      );
    const pull = (node) =>
      send("nodes/" + node + "/claim", credentials[node], body);
    assert.equal(w.tasks[0].output, expected);
    assert.deepEqual(
      w.tasks.map((t) => t.status),
      ["completed", "approval", "approval", "waiting"],
    );
    assert.equal((await pull("browser")).task, null);
    const original = w.revision;
    w = await review("b", "approve");
    await review("c", "approve", { revision: original }, 409);
    await review("b", "comment", { comment: "retry", input: "new input" }, 403);
    w = await review("b", "comment", { comment: "Please reconfirm" });
    assert.equal(w.tasks[1].status, "approval");
    assert.equal((await pull("browser")).task, null);
    w = await review("b", "approve");
    w = await review("c", "approve");
    await send("nodes/linux/claim", credentials.browser, body, 401);
    const claims = await Promise.all([
      pull("linux"),
      pull("linux"),
      pull("browser"),
    ]);
    assert.equal(claims.filter((c) => c.task?.node === "linux").length, 1);
    const linux = claims.find((c) => c.task?.node === "linux");
    const { grant, task: job } = linux;
    const msg = JSON.stringify([
      w.id,
      job.id,
      "linux",
      "sha256",
      input,
      grant.nonce,
      grant.expiresAt,
    ]);
    assert.equal(
      grant.signature,
      createHmac("sha256", credentials.linux).update(msg).digest("hex"),
    );
    const report = { ...body, grant, output: expected, ok: true };
    await send(
      "nodes/linux/complete",
      credentials.linux,
      { ...report, output: "0".repeat(64) },
      422,
    );
    await send(
      "nodes/linux/complete",
      credentials.linux,
      { ...report, grant: { ...grant, signature: "x" } },
      403,
    );
    await send("nodes/browser/complete", credentials.browser, report, 409);
    await send("nodes/linux/complete", credentials.linux, report);
    await stop();
    await start();
    await send("nodes/linux/complete", credentials.linux, report, 409);
    assert.equal((await pull("browser")).task, null);
    await send("nodes/browser/complete", credentials.browser, {
      ...report,
      grant: claims[2].grant,
    });
    w = await send(path, reviewer);
    assert.equal(w.status, "completed");
    assert.deepEqual(
      w.tasks.map((t) => t.output),
      Array(4).fill(expected),
    );
    assert.equal(w.events.filter((e) => e.receipt?.verified).length, 4);
    assert.equal(
      (await send(path + "/tasks/b", reviewer)).task.status,
      "completed",
    );
    assert.equal(
      (await send("workflows", reviewer)).workflows[0].revision,
      w.revision,
    );
    assert.equal(
      (await send("nodes", reviewer)).nodes.find((n) => n.id === "linux")
        .status,
      "available",
    );

    let multi = await send(
      "workflows",
      owner,
      {
        ...plan,
        tasks: [
          task("baseline", "edge"),
          { ...task("independent", "edge2", ["baseline"]), approval: false },
          task("review", "edge3", ["baseline"]),
          task("join", "edge", ["independent", "review"]),
        ],
      },
      201,
    );
    assert.deepEqual(
      multi.tasks.map((t) => t.status),
      ["completed", "completed", "approval", "waiting"],
    );
    await send(
      "nodes/edge3/claim",
      services.edge3.key,
      { workflowId: multi.id },
      401,
    );
    multi = await send(
      "workflows/" + multi.id + "/tasks/review/approve",
      reviewer,
      { revision: multi.revision },
    );
    assert.equal(multi.status, "completed");
    assert.deepEqual(
      multi.tasks.map((t) => t.output),
      Array(4).fill(expected),
    );
    assert.equal(
      multi.events.filter((e) => e.receipt?.signature?.length === 64).length,
      2,
    );
    const parallel = await send(
      "workflows",
      owner,
      {
        ...plan,
        tasks: [
          task("baseline", "edge"),
          { ...task("two", "edge2", ["baseline"]), approval: false },
          { ...task("three", "edge3", ["baseline"]), approval: false },
          task("join", "edge", ["two", "three"]),
        ],
      },
      201,
    );
    assert.equal(parallel.status, "completed");
    assert.deepEqual(
      parallel.events
        .filter((e) => e.actor === "node/edge2" || e.actor === "node/edge3")
        .map((e) => e.type),
      ["claimed", "claimed", "completed", "completed"],
    );
    await t.test(
      "scoped artifact transfer, superseding, expiry, revocation and replay",
      async () => {
        const legacy = { events: [], tasks: [], revision: 1 };
        expireTransfers(legacy, null, 100);
        assert.equal(activeTransfers(legacy).length, 0);
        const expiring = {
          ...legacy,
          transfers: [{ id: "p", status: "ready", expiresAt: 101 }],
        };
        const removed = [];
        const sql = { exec: (q, id) => removed.push(id) };
        expireTransfers(expiring, sql, 100);
        assert.equal(activeTransfers(expiring).length, 1);
        expireTransfers(expiring, sql, 101);
        assert.equal(activeTransfers(expiring).length, 0);
        assert.deepEqual(removed, ["p"]);
        assert.equal(expiring.transfers[0].status, "expired");
        await transferCases({
          send,
          base,
          credentials,
          owner,
          reviewer,
          workflow: w,
          input,
          stop,
          start,
        });
      },
    );
    let stopMe = await send("workflows", owner, plan, 201);
    const cancelPath = "workflows/" + stopMe.id;
    stopMe = await send(cancelPath + "/tasks/c/approve", reviewer, {
      revision: stopMe.revision,
    });
    const issued = await send("nodes/linux/claim", credentials.linux, {
      workflowId: stopMe.id,
    });
    stopMe = await send(cancelPath, reviewer);
    stopMe = await send(cancelPath + "/cancel", reviewer, {
      revision: stopMe.revision,
    });
    assert.equal(stopMe.status, "cancelled");
    assert.equal(stopMe.tasks[2].executionUnconfirmed, true);
    await send(
      "nodes/linux/complete",
      credentials.linux,
      { ...issued, output: expected, ok: true },
      409,
    );

    await t.test(
      "one-time reviewer enrollment, passkey reads and precisely bound writes",
      async () => {
        await passkeyCases({ base, send, owner, reviewer, plan, stop, start });
      },
    );
    let deny = await send("workflows", owner, plan, 201);
    deny = await send("workflows/" + deny.id + "/tasks/b/deny", reviewer, {
      revision: deny.revision,
    });
    assert.equal(deny.tasks[1].status, "denied");
    assert.equal(deny.tasks[3].status, "cancelled");
  },
);
