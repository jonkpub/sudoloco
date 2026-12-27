// Real workerd coverage for Ed25519-enrolled pull nodes: enroll, attest, claim,
// complete, and a one-use fixture transfer. Pure-Node mocks are not enough
// because Durable Object RPC is async in workerd.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  generateKeyPairSync,
  randomBytes,
  sign,
  createHash,
} from "node:crypto";
import { appendFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { attestationStatement } from "../src/attestation.mjs";
import { digest } from "../src/crypto.mjs";
import { enrollStatement, requestStatement } from "../src/nodes.mjs";
import { stage } from "../stage.mjs";

const owner = randomBytes(32).toString("hex");
const reviewer = randomBytes(32).toString("hex");
const input = "enrolled-bytes";
const expected = createHash("sha256").update(input).digest("hex");

const port = async () => {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return String(p);
};

function makeNodeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  return {
    endpointId: spki.subarray(spki.length - 32).toString("hex"),
    signBytes: (msg) => sign(null, Buffer.from(msg), privateKey).toString("hex"),
  };
}

test(
  "workerd enrolled Ed25519 node can attest, claim, complete, and transfer",
  { timeout: 75_000 },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), "mesh-enrolled-"));
    const cwd = join(temp, "private");
    const addr = await port();
    const origin = "http://127.0.0.1:" + addr;
    const base = origin + "/v1/";
    let child;
    const stop = async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const done = once(child, "exit");
      process.kill(-child.pid, "SIGTERM");
      await done;
    };
    t.after(async () => {
      await stop();
      await rm(temp, { recursive: true, force: true });
    });
    const { flags: configFlags } = await stage(cwd, [], {
      MESH_OWNER: owner,
      MESH_REVIEWER: reviewer,
      MESH_NODES: "{}",
    });
    const hardware = makeNodeKey();
    const measurement = "sha256:" + expected;
    const anchors = {
      "enroll-src": {
        trustedHardwareKeyHex: hardware.endpointId,
        approvedMeasurements: [measurement],
      },
    };
    await appendFile(
      join(cwd, ".dev.vars"),
      `MESH_HARDWARE_KEYS=${JSON.stringify(anchors)}\n`,
    );
    await writeFile(join(cwd, "assets", "index.html"), "<p>site</p>");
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
      if (res?.status === 401) break;
      await wait(100);
      if (i === 149) throw Error("Wrangler readiness timeout");
    }

    const send = async (path, token, body, expectedStatus = 200) => {
      const r = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await r.json();
      assert.equal(
        r.status,
        expectedStatus,
        path + ": " + (data.error ?? "unexpected success"),
      );
      return data;
    };

    const enroll = async (nodeId, kp) => {
      const { invite } = await send("nodes/invite", owner, { nodeId }, 201);
      const now = Date.now();
      const nonce = randomBytes(16).toString("hex");
      const inviteHash = await digest(invite);
      const enrolled = await fetch(base + "nodes/enroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          invite,
          nodeId,
          endpointId: kp.endpointId,
          timestamp: now,
          nonce,
          signature: kp.signBytes(
            enrollStatement(origin, nodeId, kp.endpointId, inviteHash, now, nonce),
          ),
          resources: {
            cpuCores: 2,
            memoryMb: 4096,
            operations: ["sha256"],
            ttlMs: 60_000,
          },
        }),
      });
      assert.equal(enrolled.status, 201, await enrolled.clone().text());
    };

    const signed = async (path, nodeId, kp, body, expectedStatus = 200) => {
      const raw = JSON.stringify(body);
      const timestamp = Date.now();
      const nonce = randomBytes(16).toString("hex");
      const bodyDigest = await digest(raw);
      const header =
        `${timestamp}.${nonce}.` +
        kp.signBytes(
          requestStatement(
            origin,
            nodeId,
            kp.endpointId,
            "POST",
            "/v1/" + path,
            timestamp,
            nonce,
            bodyDigest,
          ),
        );
      const r = await fetch(base + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Sudoloco-Node-Auth": header,
        },
        body: raw,
      });
      const data = await r.json();
      assert.equal(
        r.status,
        expectedStatus,
        path + ": " + (data.error ?? "unexpected success"),
      );
      return data;
    };

    const source = makeNodeKey();
    const dest = makeNodeKey();
    await enroll("enroll-src", source);
    await enroll("enroll-dst", dest);

    await t.test("attestation authenticates both routes and consumes each challenge once", async () => {
      const node = "enroll-src";
      const attest = `nodes/${node}/attest`;
      const challengePath = `${attest}-challenge`;
      // The destination is enrolled, but cannot sign requests for the source.
      await signed(challengePath, node, dest, {}, 401);
      const challenge = await signed(challengePath, node, source, {});
      assert.equal(challenge.nodeId, node);
      assert.match(challenge.challengeNonce, /^[0-9a-f]{64}$/);
      const quote = {
        nodeId: node,
        challengeNonce: challenge.challengeNonce,
        measurement,
        hardwareModel: "TPM",
        issuedAt: Date.now(),
        expiresAt: challenge.expiresAt,
      };
      const body = { quote, signature: hardware.signBytes(attestationStatement(quote)) };
      await signed(attest, node, dest, body, 401);
      const verified = await signed(attest, node, source, body);
      assert.equal(verified.verified, true);
      assert.equal(verified.nodeId, node);
      assert.equal(verified.measurement, measurement);
      assert.equal(verified.challengeNonce, challenge.challengeNonce);

      // Fresh request signature and nonce: only the hardware quote is replayed.
      const replay = await signed(attest, node, source, body, 409);
      assert.equal(replay.error, "Attestation challenge already used");
    });

    let workflow = await send(
      "workflows",
      owner,
      {
        objective: "Enrolled workerd hash",
        agent: "planner",
        tasks: [
          {
            id: "src",
            title: "Hash",
            node: "enroll-src",
            operation: "sha256",
            input,
            approval: true,
          },
        ],
      },
      201,
    );
    workflow = await send(
      "workflows/" + workflow.id + "/tasks/src/approve",
      owner,
      { revision: workflow.revision },
    );
    const claimed = await signed("nodes/enroll-src/claim", "enroll-src", source, {
      workflowId: workflow.id,
    });
    assert.equal(claimed.task.id, "src");
    await signed("nodes/enroll-src/complete", "enroll-src", source, {
      workflowId: workflow.id,
      grant: claimed.grant,
      ok: true,
      output: expected,
    });
    workflow = await send("workflows/" + workflow.id, owner);
    assert.equal(workflow.tasks[0].status, "completed");

    const requested = await send(
      "workflows/" + workflow.id + "/transfers",
      owner,
      {
        revision: workflow.revision,
        taskId: "src",
        source: "enroll-src",
        destination: "enroll-dst",
        sha256: expected,
        bytes: Buffer.byteLength(input),
      },
    );
    await send(
      "workflows/" +
        workflow.id +
        "/transfers/" +
        requested.transfer.id +
        "/approve",
      owner,
      { revision: requested.revision },
    );
    const offered = await signed(
      "nodes/enroll-src/transfer/offer",
      "enroll-src",
      source,
      { workflowId: workflow.id, transferId: requested.transfer.id },
    );
    const uploadSig = source.signBytes(
      Buffer.from(
        JSON.stringify([
          "mesh-upload-v1",
          workflow.id,
          offered.grant.id,
          offered.grant.taskId,
          offered.grant.source,
          offered.grant.destination,
          offered.grant.sha256,
          offered.grant.bytes,
          offered.grant.nonce,
          offered.grant.expiresAt,
          offered.grant.operation,
        ]),
      ),
    );
    await signed("nodes/enroll-src/transfer/upload", "enroll-src", source, {
      workflowId: workflow.id,
      transferId: requested.transfer.id,
      grant: offered.grant,
      signature: uploadSig,
      data: Buffer.from(input).toString("base64"),
    });
    const claimedXfer = await signed(
      "nodes/enroll-dst/transfer/claim",
      "enroll-dst",
      dest,
      { workflowId: workflow.id, transferId: requested.transfer.id },
    );
    const receiptSig = dest.signBytes(
      Buffer.from(
        JSON.stringify([
          "mesh-receipt-v1",
          workflow.id,
          claimedXfer.grant.id,
          claimedXfer.grant.taskId,
          claimedXfer.grant.source,
          claimedXfer.grant.destination,
          claimedXfer.grant.sha256,
          claimedXfer.grant.bytes,
          claimedXfer.grant.nonce,
          claimedXfer.grant.expiresAt,
          claimedXfer.grant.operation,
        ]),
      ),
    );
    const receipt = await signed(
      "nodes/enroll-dst/transfer/receipt",
      "enroll-dst",
      dest,
      {
        workflowId: workflow.id,
        transferId: requested.transfer.id,
        grant: claimedXfer.grant,
        signature: receiptSig,
        sha256: expected,
      },
    );
    assert.equal(receipt.status, "consumed");
  },
);
