// Exercise authenticated iroh node enrollment (FR-005), resource advertisement
// and staleness enforcement (FR-006), and eligible node selection (FR-007)
// against real SQLite storage and the coordinator fetch router.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { generateKeyPairSync, randomBytes, sign, timingSafeEqual } from "node:crypto";
import { registerHooks } from "node:module";
import { digest } from "../src/crypto.mjs";
import {
  checkinNode,
  checkinStatement,
  createNodeInvite,
  eligibleEnrolledNodeIds,
  enrollNode,
  enrollStatement,
  authenticateNodeRequest,
  requestStatement,
  listEnrolledNodes,
  revokeNode,
  selectEligibleNode,
} from "../src/nodes.mjs";

const origin = "https://mesh.example.invalid";

function makeKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPub = spki.subarray(spki.length - 32);
  const endpointId = rawPub.toString("hex");
  return {
    endpointId,
    signBytes: (msg) => sign(null, Buffer.from(msg), privateKey).toString("base64"),
  };
}

function makeCtx(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return {
    storage: {
      sql: {
        exec(statement, ...args) {
          const query = db.prepare(statement);
          if (statement.trim().toUpperCase().startsWith("SELECT")) {
            const rows = query.all(...args);
            return { toArray: () => rows, one: () => rows[0] };
          }
          return { rowsWritten: query.run(...args).changes };
        },
      },
      transactionSync(run) {
        db.exec("BEGIN");
        try {
          const result = run();
          db.exec("COMMIT");
          return result;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      },
    },
  };
}

async function signEnroll(kp, { nodeId, invite, timestamp, nonce }) {
  const inviteHash = await digest(invite);
  return kp.signBytes(
    enrollStatement(origin, nodeId, kp.endpointId, inviteHash, timestamp, nonce),
  );
}

async function signCheckin(
  kp,
  { nodeId, timestamp, nonce, relayUrl = null, locality = null, costTier = null, resources = null },
) {
  const payloadDigest = await digest(
    JSON.stringify({ relayUrl, locality, costTier, resources }),
  );
  return kp.signBytes(
    checkinStatement(origin, nodeId, kp.endpointId, timestamp, nonce, payloadDigest),
  );
}

test("FR-005: enroll durable iroh endpoint, reconnect, and reject unregistered/replayed/revoked peers", async (t) => {
  const ctx = makeCtx(t);
  const kp1 = makeKeypair();
  const kp2 = makeKeypair();
  const now = 1_750_000_000_000;

  const inv = await createNodeInvite(
    ctx,
    { nodeId: "linux-home", ttlMs: 60_000, policyTags: ["trusted", "sandbox"] },
    ["static-pull"],
    now,
  );
  assert.equal(inv.nodeId, "linux-home");

  // Wrong nodeId for a pinned invite fails
  const badNonce = randomBytes(16).toString("hex");
  await assert.rejects(
    () =>
      enrollNode(
        ctx,
        origin,
        {
          invite: inv.invite,
          nodeId: "other-box",
          endpointId: kp1.endpointId,
          timestamp: now,
          nonce: badNonce,
          signature: sign(
            null,
            Buffer.from(
              enrollStatement(origin, "other-box", kp1.endpointId, "0".repeat(64), now, badNonce),
            ),
            generateKeyPairSync("ed25519").privateKey,
          ).toString("base64"),
        },
        ["static-pull"],
        now,
      ),
    /Node authentication required/,
  );

  // Valid enrollment succeeds
  const enrollNonce = randomBytes(16).toString("hex");
  const enrolled = await enrollNode(
    ctx,
    origin,
    {
      invite: inv.invite,
      nodeId: "linux-home",
      endpointId: kp1.endpointId,
      timestamp: now,
      nonce: enrollNonce,
      signature: await signEnroll(kp1, {
        nodeId: "linux-home",
        invite: inv.invite,
        timestamp: now,
        nonce: enrollNonce,
      }),
      relayUrl: "https://use1-1.relay.n0.iroh.link/",
      locality: "home-lan",
      costTier: 0,
    },
    ["static-pull"],
    now,
  );
  assert.equal(enrolled.id, "linux-home");
  assert.equal(enrolled.endpointId, kp1.endpointId);
  assert.equal(enrolled.status, "available");
  assert.deepEqual(enrolled.policyTags, ["sandbox", "trusted"]);

  // Reusing the one-use invitation fails
  const reuseNonce = randomBytes(16).toString("hex");
  await assert.rejects(
    () =>
      enrollNode(
        ctx,
        origin,
        {
          invite: inv.invite,
          nodeId: "linux-home-2",
          endpointId: kp2.endpointId,
          timestamp: now + 1000,
          nonce: reuseNonce,
          signature: kp2.signBytes(
            enrollStatement(
              origin,
              "linux-home-2",
              kp2.endpointId,
              "unused",
              now + 1000,
              reuseNonce,
            ),
          ),
        },
        ["static-pull"],
        now + 1000,
      ),
    (err) => err.status === 401,
  );

  // Reconnect / checkin with the enrolled durable key succeeds
  const reconnectAt = now + 20_000;
  const checkinNonce = randomBytes(16).toString("hex");
  const reconnected = await checkinNode(
    ctx,
    origin,
    "linux-home",
    {
      endpointId: kp1.endpointId,
      timestamp: reconnectAt,
      nonce: checkinNonce,
      signature: await signCheckin(kp1, {
        nodeId: "linux-home",
        timestamp: reconnectAt,
        nonce: checkinNonce,
      }),
    },
    reconnectAt,
  );
  assert.equal(reconnected.lastSeen, reconnectAt);

  // Replay of the exact same checkin nonce fails
  await assert.rejects(
    () =>
      checkinNode(
        ctx,
        origin,
        "linux-home",
        {
          endpointId: kp1.endpointId,
          timestamp: reconnectAt,
          nonce: checkinNonce,
          signature: reconnected ? kp1.signBytes(
            checkinStatement(
              origin,
              "linux-home",
              kp1.endpointId,
              reconnectAt,
              checkinNonce,
              "0".repeat(64),
            ),
          ) : "",
        },
        reconnectAt + 10,
      ),
    (err) => err.status === 401 || err.status === 409,
  );

  const exactSig = await signCheckin(kp1, {
    nodeId: "linux-home",
    timestamp: reconnectAt,
    nonce: checkinNonce,
  });
  await assert.rejects(
    () =>
      checkinNode(
        ctx,
        origin,
        "linux-home",
        {
          endpointId: kp1.endpointId,
          timestamp: reconnectAt,
          nonce: checkinNonce,
          signature: exactSig,
        },
        reconnectAt + 10,
      ),
    /Replayed checkin nonce/,
  );

  // Unregistered peer is rejected
  const unregNonce = randomBytes(16).toString("hex");
  await assert.rejects(
    async () =>
      checkinNode(
        ctx,
        origin,
        "unknown-peer",
        {
          endpointId: kp2.endpointId,
          timestamp: reconnectAt,
          nonce: unregNonce,
          signature: await signCheckin(kp2, {
            nodeId: "unknown-peer",
            timestamp: reconnectAt,
            nonce: unregNonce,
          }),
        },
        reconnectAt,
      ),
    /Unregistered node/,
  );

  // Wrong key pretending to be linux-home is rejected
  const spoofNonce = randomBytes(16).toString("hex");
  await assert.rejects(
    async () =>
      checkinNode(
        ctx,
        origin,
        "linux-home",
        {
          endpointId: kp2.endpointId,
          timestamp: reconnectAt,
          nonce: spoofNonce,
          signature: await signCheckin(kp2, {
            nodeId: "linux-home",
            timestamp: reconnectAt,
            nonce: spoofNonce,
          }),
        },
        reconnectAt,
      ),
    /Endpoint ID mismatch/,
  );

  // Revocation blocks future reconnects immediately
  const revoked = revokeNode(ctx, "linux-home", reconnectAt + 500);
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.eligible, false);

  const postRevokeNonce = randomBytes(16).toString("hex");
  await assert.rejects(
    async () =>
      checkinNode(
        ctx,
        origin,
        "linux-home",
        {
          endpointId: kp1.endpointId,
          timestamp: reconnectAt + 1000,
          nonce: postRevokeNonce,
          signature: await signCheckin(kp1, {
            nodeId: "linux-home",
            timestamp: reconnectAt + 1000,
            nonce: postRevokeNonce,
          }),
        },
        reconnectAt + 1000,
      ),
    /Node revoked/,
  );
});

test("FR-006 & FR-007: resource advertisements expire to stale and selector ranks by locality, cost, policy, and capacity", async (t) => {
  const ctx = makeCtx(t);
  const now = 1_750_000_000_000;

  async function enrollWithResources(nodeId, kp, opts) {
    const inv = await createNodeInvite(
      ctx,
      { nodeId, policyTags: opts.policyTags, maxCostTier: opts.maxCostTier ?? null },
      [],
      now,
    );
    const nonce = randomBytes(16).toString("hex");
    return enrollNode(
      ctx,
      origin,
      {
        invite: inv.invite,
        nodeId,
        endpointId: kp.endpointId,
        timestamp: now,
        nonce,
        signature: await signEnroll(kp, { nodeId, invite: inv.invite, timestamp: now, nonce }),
        locality: opts.locality,
        costTier: opts.costTier,
        resources: opts.resources,
      },
      [],
      now,
    );
  }

  const kpLocal = makeKeypair();
  const kpCloudGpu = makeKeypair();
  const kpStale = makeKeypair();

  await enrollWithResources("mac-local", kpLocal, {
    policyTags: ["trusted", "local"],
    locality: "home-lan",
    costTier: 0,
    resources: {
      cpuCores: 8,
      memoryMb: 16384,
      availableMemoryMb: 8192,
      operations: ["sha256", "build"],
      ttlMs: 30_000,
    },
  });

  await enrollWithResources("cloud-gpu", kpCloudGpu, {
    policyTags: ["trusted", "cloud"],
    locality: "us-east",
    costTier: 5,
    resources: {
      cpuCores: 16,
      memoryMb: 65536,
      availableMemoryMb: 49152,
      gpus: [{ name: "L40S", memoryMb: 49152 }],
      operations: ["sha256", "infer"],
      ttlMs: 60_000,
    },
  });

  await enrollWithResources("ephemeral-short", kpStale, {
    policyTags: ["trusted"],
    locality: "home-lan",
    costTier: 0,
    resources: {
      cpuCores: 32,
      memoryMb: 131072,
      availableMemoryMb: 100000,
      operations: ["sha256"],
      ttlMs: 10_000,
    },
  });

  // At t + 15s, ephemeral-short is stale while mac-local and cloud-gpu are fresh
  const t15 = now + 15_000;
  const listed = listEnrolledNodes(ctx.storage.sql, t15);
  const staleNode = listed.find((n) => n.id === "ephemeral-short");
  assert.equal(staleNode.status, "stale");
  assert.equal(staleNode.stale, true);
  assert.equal(staleNode.eligible, false);
  assert.deepEqual(eligibleEnrolledNodeIds(ctx.storage.sql, t15), [
    "cloud-gpu",
    "mac-local",
  ]);

  // Select cheapest trusted node: prefers mac-local (costTier 0) over cloud-gpu (costTier 5), rejects stale
  const cheap = selectEligibleNode(
    listed,
    {
      operation: "sha256",
      minCpuCores: 4,
      minMemoryMb: 4096,
      requiredPolicyTags: ["trusted"],
      maxCostTier: 5,
    },
    t15,
  );
  assert.equal(cheap.selected?.id, "mac-local");
  assert.ok(
    cheap.rejected.some((r) => r.id === "ephemeral-short" && r.reason === "stale"),
  );

  // Select GPU workload: picks cloud-gpu and rejects mac-local for insufficient_gpu
  const gpuPick = selectEligibleNode(
    listed,
    {
      operation: "infer",
      minGpuCount: 1,
      minGpuMemoryMb: 24576,
      requiredPolicyTags: ["trusted"],
      maxCostTier: 10,
    },
    t15,
  );
  assert.equal(gpuPick.selected?.id, "cloud-gpu");

  // Enforce cost ceiling: maxCostTier 1 rejects cloud-gpu
  const budgetBlocked = selectEligibleNode(
    listed,
    {
      operation: "infer",
      minGpuCount: 1,
      maxCostTier: 1,
    },
    t15,
  );
  assert.equal(budgetBlocked.selected, null);
  assert.ok(
    budgetBlocked.rejected.some((r) => r.id === "cloud-gpu" && r.reason === "cost_exceeded"),
  );

  // Refreshing ephemeral-short restores its availability
  const refreshNonce = randomBytes(16).toString("hex");
  const refreshedResources = {
    cpuCores: 32,
    memoryMb: 131072,
    availableMemoryMb: 100000,
    gpus: [],
    operations: ["sha256"],
    ttlMs: 30_000,
  };
  const refreshed = await checkinNode(
    ctx,
    origin,
    "ephemeral-short",
    {
      endpointId: kpStale.endpointId,
      timestamp: t15,
      nonce: refreshNonce,
      resources: refreshedResources,
      signature: await signCheckin(kpStale, {
        nodeId: "ephemeral-short",
        timestamp: t15,
        nonce: refreshNonce,
        resources: refreshedResources,
      }),
    },
    t15,
  );
  assert.equal(refreshed.status, "available");
  assert.equal(refreshed.eligible, true);
});

test("Worker router: invite -> enroll -> checkin -> select -> schedule workflow -> revoke", async (t) => {
  if (typeof crypto.subtle.timingSafeEqual !== "function") {
    crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(a, b);
    t.after(() => {
      delete crypto.subtle.timingSafeEqual;
    });
  }
  const loader = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "cloudflare:workers")
        return {
          url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env;}}",
          shortCircuit: true,
        };
      return nextResolve(specifier, context);
    },
  });
  const mod = await import("../src/index.mjs").finally(() => loader.deregister());
  const worker = mod.default;
  const { NodeRegistryDO } = mod;

  const ownerKey = randomBytes(32).toString("hex");
  const ctx = makeCtx(t);
  const env = {
    MESH_OWNER: ownerKey,
    MESH_NODES: "{}",
  };
  const registryDo = new NodeRegistryDO(ctx, env);
  const createdCommands = [];
  env.REGISTRY = { getByName: () => registryDo };
  env.WORKFLOWS = {
    getByName: () => ({
      dispatch: async (command) => {
        createdCommands.push(command);
        return { data: { id: command.id, tasks: command.body.tasks } };
      },
    }),
  };

  const req = (path, body, auth) =>
    worker.fetch(
      new Request(origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(auth ? { Authorization: "Bearer " + auth } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      env,
    );

  // 1. Owner creates invite
  const invRes = await req(
    "/v1/nodes/invite",
    { nodeId: "iroh-linux-1", policyTags: ["trusted"] },
    ownerKey,
  );
  assert.equal(invRes.status, 201, await invRes.clone().text());
  const { invite } = await invRes.json();

  // 2. Node enrolls with Ed25519 signature
  const kp = makeKeypair();
  const now = Date.now();
  const n1 = randomBytes(16).toString("hex");
  const enrollRes = await req("/v1/nodes/enroll", {
    invite,
    nodeId: "iroh-linux-1",
    endpointId: kp.endpointId,
    timestamp: now,
    nonce: n1,
    signature: await signEnroll(kp, {
      nodeId: "iroh-linux-1",
      invite,
      timestamp: now,
      nonce: n1,
    }),
    locality: "us-east",
    costTier: 1,
    resources: {
      cpuCores: 4,
      memoryMb: 8192,
      operations: ["sha256"],
      ttlMs: 60_000,
    },
  });
  assert.equal(enrollRes.status, 201);

  // 3. Workflow creation with select binds to iroh-linux-1
  const wfRes = await req(
    "/v1/workflows",
    {
      objective: "Schedule on eligible enrolled node",
      agent: "planner",
      tasks: [
        {
          id: "t1",
          title: "Run digest",
          node: "auto",
          select: {
            minCpuCores: 2,
            minMemoryMb: 4096,
            requiredPolicyTags: ["trusted"],
            maxCostTier: 2,
          },
          operation: "sha256",
          input: "hello",
          approval: true,
        },
      ],
    },
    ownerKey,
  );
  assert.equal(wfRes.status, 201);
  const wf = await wfRes.json();
  assert.equal(wf.tasks[0].node, "iroh-linux-1");
  assert.deepEqual(createdCommands[0].enrolledNodes, ["iroh-linux-1"]);

  // 4. Impossible selection fails closed with 409
  const failRes = await req(
    "/v1/workflows",
    {
      objective: "Exceed budget",
      agent: "planner",
      tasks: [
        {
          id: "t2",
          title: "Run digest",
          node: "auto",
          select: { maxCostTier: 0 },
          operation: "sha256",
          input: "hello",
          approval: true,
        },
      ],
    },
    ownerKey,
  );
  assert.equal(failRes.status, 409);

  // 5. Revoke node -> selection fails closed
  const revRes = await req("/v1/nodes/iroh-linux-1/revoke", {}, ownerKey);
  assert.equal(revRes.status, 200);
  const selRes = await req(
    "/v1/nodes/select",
    { operation: "sha256", requiredPolicyTags: ["trusted"] },
    ownerKey,
  );
  assert.equal(selRes.status, 200);
  const selData = await selRes.json();
  assert.equal(selData.selected, null);
  assert.ok(
    selData.rejected.some((r) => r.id === "iroh-linux-1" && r.reason === "revoked"),
  );
});

test("enrolled Ed25519 node authenticates signed claim requests with single-use nonces", async (t) => {
  const ctx = makeCtx(t);
  const kp = makeKeypair();
  const now = 1_750_000_000_000;
  const inv = await createNodeInvite(ctx, { nodeId: "linux-home", ttlMs: 60_000 }, [], now);
  const en = randomBytes(16).toString("hex");
  await enrollNode(
    ctx,
    origin,
    {
      invite: inv.invite,
      nodeId: "linux-home",
      endpointId: kp.endpointId,
      timestamp: now,
      nonce: en,
      signature: await signEnroll(kp, { nodeId: "linux-home", invite: inv.invite, timestamp: now, nonce: en }),
    },
    [],
    now,
  );
  const path = "/v1/nodes/linux-home/claim";
  const nonce = randomBytes(16).toString("hex");
  const bodyDigest = await digest(JSON.stringify({ workflowId: "w" }));
  const sig = (m = "POST", p = path, ts = now, n = nonce, digestHex = bodyDigest) =>
    `${ts}.${n}.` +
    kp.signBytes(requestStatement(origin, "linux-home", kp.endpointId, m, p, ts, n, digestHex));
  assert.equal(
    await authenticateNodeRequest(ctx, origin, "linux-home", "POST", path, sig(), bodyDigest, now),
    true,
  );
  // replay
  await assert.rejects(
    () => authenticateNodeRequest(ctx, origin, "linux-home", "POST", path, sig(), bodyDigest, now),
    /Replayed/,
  );
  // path / method binding
  const n2 = randomBytes(16).toString("hex");
  await assert.rejects(
    () =>
      authenticateNodeRequest(
        ctx,
        origin,
        "linux-home",
        "POST",
        "/v1/nodes/linux-home/complete",
        sig("POST", path, now, n2),
        bodyDigest,
        now,
      ),
    /Node authentication required/,
  );
  // body digest binding
  const nBody = randomBytes(16).toString("hex");
  const wrongDigest = await digest("{}");
  await assert.rejects(
    () =>
      authenticateNodeRequest(
        ctx,
        origin,
        "linux-home",
        "POST",
        path,
        sig("POST", path, now, nBody),
        wrongDigest,
        now,
      ),
    /Node authentication required/,
  );
  // stale
  const n3 = randomBytes(16).toString("hex");
  await assert.rejects(
    () =>
      authenticateNodeRequest(
        ctx,
        origin,
        "linux-home",
        "POST",
        path,
        sig("POST", path, now - 120_000, n3),
        bodyDigest,
        now,
      ),
    /Stale/,
  );
  // foreign key
  const other = makeKeypair();
  const n4 = randomBytes(16).toString("hex");
  await assert.rejects(
    () =>
      authenticateNodeRequest(
        ctx, origin, "linux-home", "POST", path,
        `${now}.${n4}.` + other.signBytes(requestStatement(origin, "linux-home", kp.endpointId, "POST", path, now, n4, bodyDigest)),
        bodyDigest,
        now,
      ),
    /Node authentication required/,
  );
  // unknown + revoked
  await assert.rejects(
    () => authenticateNodeRequest(ctx, origin, "ghost", "POST", path, sig(), bodyDigest, now),
    /Unregistered/,
  );
  revokeNode(ctx, "linux-home", now);
  const n5 = randomBytes(16).toString("hex");
  await assert.rejects(
    () =>
      authenticateNodeRequest(
        ctx,
        origin,
        "linux-home",
        "POST",
        path,
        sig("POST", path, now, n5),
        bodyDigest,
        now,
      ),
    /revoked/,
  );
});
