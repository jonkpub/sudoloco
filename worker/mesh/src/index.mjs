import { agentRequest } from "./agents.mjs";
import { reviewAuth } from "./passkeys.mjs";
import { issueGrant } from "./machine-grant.mjs";
import {
  authenticateNodeRequest,
  activeEnrolledNodeIds,
  checkinNode,
  createNodeInvite,
  eligibleEnrolledNodeIds,
  enrolledNodeRecord,
  enrollNode,
  installNodes,
  listEnrolledNodes,
  revokeNode,
  selectEligibleNode,
} from "./nodes.mjs";
import { DurableObject } from "cloudflare:workers";
import {
  acknowledgeCancellation,
  active,
  check,
  claim,
  complete,
  createGraph,
  getCancellationReport,
  Problem,
  publicTask,
  review,
  settle,
  validId,
} from "./graph.mjs";
import { exportRedactedHistory } from "./history.mjs";
import { sliceProgressEvents } from "./planner.mjs";
import {
  createMeshTopologyTracker,
  issueAttestationChallenge,
  registerLink,
  revokeLink,
  snapshotTopology,
  verifyHardwareAttestation,
} from "./attestation.mjs";
import { approveBudgetIncrease, createBudgetLedger } from "./budgets.mjs";
import {
  createPolicyBundleStore,
  verifyAndLoadBundle,
} from "./governance.mjs";

import { digest, mac, receipt, signature, same } from "./crypto.mjs";
import {
  activeTransfers,
  setupTransfers,
  expireTransfers,
  cancelTransfers,
  reviewTransfer,
  verifyTransfer,
  relay,
  authorizeResponse,
} from "./transfers.mjs";
const registry = (env) => env.REGISTRY.getByName("workspace");

function policyPublishers(env) {
  const raw = env.MESH_POLICY_PUBLISHERS ?? env.MESH_TRUSTED_PUBLISHERS;
  if (raw === undefined || raw === null) return {};
  if (raw instanceof Map) return raw;
  if (typeof raw === "string") {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      check(false, 503, "Invalid policy publishers configuration");
    }
    return parsed;
  }
  return raw;
}

function policyFailureStatus(reason) {
  if (reason === "bundle-too-large") return 413;
  if (
    reason === "version-pinned" ||
    reason === "version-downgrade" ||
    reason === "policy-revision-downgrade"
  )
    return 409;
  if (
    reason === "untrusted-publisher" ||
    reason === "invalid-signature"
  )
    return 403;
  return 400;
}

function nodeHardwareConfig(env, nodeId) {
  const raw = env.MESH_HARDWARE_KEYS;
  if (raw === undefined || raw === null) return {};
  let config;
  try {
    config = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return {};
  }
  if (!config || typeof config !== "object" || Array.isArray(config))
    return {};
  const entry = config[nodeId];
  // Shorthand string form is a hardware public key only. Measurements are
  // still required, so callers must use the object form in production.
  if (typeof entry === "string")
    return { trustedHardwareKeyHex: entry, approvedMeasurements: null, shorthand: true };
  if (entry && typeof entry === "object" && !Array.isArray(entry))
    return {
      trustedHardwareKeyHex:
        entry.trustedHardwareKeyHex ?? entry.publicKey ?? entry.key,
      approvedMeasurements:
        entry.approvedMeasurements ?? entry.measurements,
    };
  return {};
}

async function grantKeyFor(env, node) {
  const staticNodes = nodes(env);
  if (Object.hasOwn(staticNodes, node)) return staticNodes[node];
  check(
    typeof env.MESH_OWNER === "string" && env.MESH_OWNER.length >= 32,
    503,
    "Invalid credentials configuration",
  );
  return mac(env.MESH_OWNER, ["mesh-enrolled-grant-v1", node]);
}

function pullEndpoints(env, enrolledIds = []) {
  const endpoints = { ...nodes(env) };
  for (const id of enrolledIds) {
    if (typeof id === "string" && !Object.hasOwn(endpoints, id)) endpoints[id] = true;
  }
  return endpoints;
}

function secureOrigin(url) {
  return (
    !url.search &&
    (url.protocol === "https:" ||
      ["127.0.0.1", "localhost"].includes(url.hostname))
  );
}

function freezeValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) freezeValue(value[key]);
  return Object.freeze(value);
}

function parseChallengeQuote(quote) {
  let value = quote;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      check(false, 400, "Invalid attestation quote");
    }
  }
  if (Array.isArray(value)) {
    check(
      value.length === 7 && value[0] === "sudoloco-attest-v1",
      400,
      "Invalid attestation quote",
    );
    return { nodeId: value[1], challengeNonce: value[2] };
  }
  check(
    value && typeof value === "object" && !Array.isArray(value),
    400,
    "Invalid attestation quote",
  );
  return { nodeId: value.nodeId, challengeNonce: value.challengeNonce };
}
function workers(env) {
  if (!env.MESH_WORKERS) return {};
  let services;
  try {
    services = JSON.parse(env.MESH_WORKERS);
  } catch {}
  check(
    services &&
      typeof services === "object" &&
      !Array.isArray(services) &&
      Object.entries(services).every(
        ([node, c]) =>
          validId(node) &&
          node !== "edge" &&
          c &&
          typeof c.binding === "string" &&
          /^[A-Z][A-Z0-9_]{0,63}$/.test(c.binding) &&
          env[c.binding] &&
          typeof env[c.binding].execute === "function",
      ),
    503,
    "Invalid execution services",
  );
  return services;
}
function nodes(env) {
  let config;
  try {
    config = JSON.parse(env.MESH_NODES);
  } catch {}
  check(
    config &&
      typeof config === "object" &&
      !Array.isArray(config) &&
      Object.keys(config).every((k) => validId(k) && k !== "edge"),
    503,
    "Invalid node configuration",
  );
  const services = workers(env);
  check(
    Object.keys(services).every((id) => !Object.hasOwn(config, id)),
    503,
    "Ambiguous node roles",
  );
  const keys = [
    env.MESH_OWNER,
    ...Object.values(config),
    ...Object.values(services).map((s) => s.key),
  ];
  if (env.MESH_REVIEWER !== undefined) keys.push(env.MESH_REVIEWER);
  check(
    keys.every(
      (k) =>
        typeof k === "string" &&
        k.length >= 32 &&
        k.length <= 256 &&
        /^[!-~]+$/.test(k),
    ) && new Set(keys).size === keys.length,
    503,
    "Invalid credentials configuration",
  );
  return config;
}
export class NodeRegistryDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS seen (node TEXT PRIMARY KEY, stamp INTEGER)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS summaries (id TEXT PRIMARY KEY, revision INTEGER, stamp INTEGER, data TEXT)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS topology_links (link_id TEXT PRIMARY KEY, data TEXT)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS attest_challenges (nonce TEXT PRIMARY KEY, node TEXT, issued_at INTEGER, expires_at INTEGER, used INTEGER DEFAULT 0)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS attest_nonces (nonce TEXT PRIMARY KEY, consumed_at INTEGER)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS attestations (node TEXT PRIMARY KEY, data TEXT)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS policy_store (id INTEGER PRIMARY KEY, data TEXT)",
    );
    installNodes(this.sql);
    this.topology = createMeshTopologyTracker();
    for (const row of this.sql.exec("SELECT data FROM topology_links").toArray()) {
      const link = JSON.parse(row.data);
      this.topology.links.set(link.linkId, link);
    }
    this.policy = createPolicyBundleStore({
      trustedPublishers: policyPublishers(env),
    });
    const policyRow = this.sql
      .exec("SELECT data FROM policy_store WHERE id=1")
      .toArray()[0];
    if (policyRow) {
      const saved = JSON.parse(policyRow.data);
      if (saved && typeof saved === "object") {
        this.policy.active = saved.active ? freezeValue(saved.active) : null;
        this.policy.activeSignature = saved.activeSignature ?? null;
        this.policy.activeDigest = saved.activeDigest ?? null;
        this.policy.loadedAt = saved.loadedAt ?? null;
        this.policy.pinnedVersion = saved.pinnedVersion ?? null;
        this.policy.history = Array.isArray(saved.history) ? saved.history : [];
      }
    }
  }
  meshTopology() {
    return {
      data: snapshotTopology(
        this.topology,
        this.listNodes().nodes,
        Date.now(),
      ),
    };
  }
  meshLinkRegister(data) {
    try {
      const link = registerLink(this.topology, data);
      const stored = this.topology.links.get(link.linkId);
      this.sql.exec(
        "INSERT OR REPLACE INTO topology_links VALUES(?,?)",
        link.linkId,
        JSON.stringify(stored),
      );
      return { data: link };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  meshLinkRevoke(linkId, options) {
    try {
      const link = revokeLink(this.topology, linkId, options);
      const stored = this.topology.links.get(linkId);
      this.sql.exec(
        "INSERT OR REPLACE INTO topology_links VALUES(?,?)",
        linkId,
        JSON.stringify(stored),
      );
      return { data: link };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  attestChallenge(nodeId, data) {
    try {
      check(validId(nodeId), 400, "Invalid node ID");
      check(
        data === undefined ||
          (data && typeof data === "object" && !Array.isArray(data)),
        400,
        "Invalid attestation challenge request",
      );
      const ttlMs = data?.ttlMs ?? 30_000;
      const challenge = issueAttestationChallenge({
        nodeId,
        ttlMs,
        now: Date.now(),
      });
      this.sql.exec(
        "INSERT INTO attest_challenges VALUES(?,?,?,?,0)",
        challenge.challengeNonce,
        nodeId,
        challenge.issuedAt,
        challenge.expiresAt,
      );
      return { data: challenge };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  async attest(nodeId, data) {
    try {
      check(validId(nodeId), 400, "Invalid node ID");
      check(
        data && typeof data === "object" && !Array.isArray(data),
        400,
        "Invalid attestation request",
      );
      const binding = parseChallengeQuote(data.quote);
      check(binding.nodeId === nodeId, 403, "Attestation node mismatch");
      check(
        typeof binding.challengeNonce === "string" &&
          binding.challengeNonce.length >= 1 &&
          binding.challengeNonce.length <= 128,
        400,
        "Invalid attestation challenge",
      );
      const challenge = this.sql
        .exec(
          "SELECT * FROM attest_challenges WHERE nonce=?",
          binding.challengeNonce,
        )
        .toArray()[0];
      check(
        challenge && challenge.node === nodeId,
        401,
        "Unknown attestation challenge",
      );
      check(!challenge.used, 409, "Attestation challenge already used");
      const now = Date.now();
      check(now < challenge.expires_at, 401, "Attestation challenge expired");
      const config = nodeHardwareConfig(this.env, nodeId);
      // Trust anchors come only from server configuration; never from the request body.
      check(
        !config.shorthand,
        503,
        "MESH_HARDWARE_KEYS shorthand is unsupported; set trustedHardwareKeyHex and approvedMeasurements",
      );
      check(
        typeof config.trustedHardwareKeyHex === "string" &&
          config.trustedHardwareKeyHex.length > 0 &&
          Array.isArray(config.approvedMeasurements) &&
          config.approvedMeasurements.length > 0,
        503,
        "Attestation trust anchors not configured",
      );
      const consumedNonces = new Set(
        this.sql
          .exec(
            "SELECT nonce FROM attest_nonces WHERE nonce=?",
            binding.challengeNonce,
          )
          .toArray()
          .map((row) => row.nonce),
      );
      // Claim the challenge synchronously (before any await) so concurrent attests race
      // on a single winner; a failed verification still burns the challenge.
      this.sql.exec(
        "UPDATE attest_challenges SET used=1 WHERE nonce=?",
        binding.challengeNonce,
      );
      const verified = await verifyHardwareAttestation({
        quote: data.quote,
        signature: data.signature,
        trustedHardwareKeyHex: config.trustedHardwareKeyHex,
        expectedChallenge: {
          nodeId: challenge.node,
          challengeNonce: challenge.nonce,
          expiresAt: challenge.expires_at,
        },
        approvedMeasurements: config.approvedMeasurements,
        consumedNonces,
        now,
      });
      this.sql.exec(
        "INSERT OR IGNORE INTO attest_nonces VALUES(?,?)",
        binding.challengeNonce,
        now,
      );
      this.sql.exec(
        "UPDATE attest_challenges SET used=1 WHERE nonce=?",
        binding.challengeNonce,
      );
      this.sql.exec(
        "INSERT OR REPLACE INTO attestations VALUES(?,?)",
        nodeId,
        JSON.stringify({ ...verified, verifiedAt: now }),
      );
      this.sql.exec(
        "DELETE FROM attest_challenges WHERE expires_at < ?",
        now - 86_400_000,
      );
      return { data: verified };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  policyBundles() {
    const store = this.policy;
    return {
      data: {
        active: store.active,
        activeSignature: store.activeSignature,
        activeDigest: store.activeDigest,
        loadedAt: store.loadedAt,
        pinnedVersion: store.pinnedVersion,
        history: store.history,
        bundles: store.history,
      },
    };
  }
  async policyLoad(request) {
    try {
      const result = await verifyAndLoadBundle(this.policy, request);
      if (!result.ok)
        return {
          status: policyFailureStatus(result.reason),
          error: result.reason,
          reason: result.reason,
        };
      const store = this.policy;
      this.sql.exec(
        "INSERT OR REPLACE INTO policy_store VALUES(1,?)",
        JSON.stringify({
          active: store.active,
          activeSignature: store.activeSignature,
          activeDigest: store.activeDigest,
          loadedAt: store.loadedAt,
          pinnedVersion: store.pinnedVersion,
          history: store.history,
        }),
      );
      return { data: result };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  async reviewAuth(command) {
    return reviewAuth(this.ctx, command);
  }
  async nodeInvite(data, staticNodeIds) {
    try {
      return {
        data: await createNodeInvite(this.ctx, data, staticNodeIds),
      };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  async nodeEnroll(origin, data, staticNodeIds) {
    try {
      return {
        data: await enrollNode(this.ctx, origin, data, staticNodeIds),
      };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  async nodeRequestAuth(origin, nodeId, method, path, header, bodyDigest) {
    try {
      await authenticateNodeRequest(
        this.ctx,
        origin,
        nodeId,
        method,
        path,
        header,
        bodyDigest,
      );
      return { data: true };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  async nodeCheckin(origin, nodeId, data) {
    try {
      return {
        data: await checkinNode(this.ctx, origin, nodeId, data),
      };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  nodeRevoke(nodeId) {
    try {
      return { data: revokeNode(this.ctx, nodeId) };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  eligibleEnrolled() {
    return eligibleEnrolledNodeIds(this.sql);
  }
  activeEnrolled() {
    return activeEnrolledNodeIds(this.sql);
  }
  enrolledNode(nodeId) {
    return enrolledNodeRecord(this.sql, nodeId);
  }
  selectNode(criteria) {
    try {
      const { nodes: candidates } = this.listNodes();
      return { data: selectEligibleNode(candidates, criteria) };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
  seen(node) {
    this.sql.exec("INSERT OR REPLACE INTO seen VALUES(?,?)", node, Date.now());
  }
  listNodes() {
    const times = new Map(
      this.sql
        .exec("SELECT * FROM seen")
        .toArray()
        .map((row) => [row.node, row.stamp]),
    );
    const now = Date.now();
    return {
      nodes: [
        ...[
          "edge",
          ...Object.keys(nodes(this.env)),
          ...Object.keys(workers(this.env)),
        ].map((id) => {
          const lastSeen = id === "edge" ? now : (times.get(id) ?? null);
          return {
            id,
            lastSeen,
            status:
              lastSeen === null
                ? "registered"
                : now - lastSeen > 60_000
                  ? "offline"
                  : "available",
          };
        }),
        ...listEnrolledNodes(this.sql, now),
      ],
    };
  }
  update(summary) {
    this.sql.exec(
      "INSERT INTO summaries VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, stamp=excluded.stamp, data=excluded.data WHERE excluded.revision>summaries.revision",
      summary.id,
      summary.revision,
      summary.updatedAt,
      JSON.stringify(summary),
    );
  }
  list() {
    return {
      workflows: this.sql
        .exec("SELECT data FROM summaries ORDER BY stamp DESC LIMIT 100")
        .toArray()
        .map((row) => JSON.parse(row.data)),
    };
  }
}

// One durable record per task. A late projection may never overwrite a newer
// revision. Only the workflow coordinator has authority to reserve or finish it.
export class TaskDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS mirror (id INTEGER PRIMARY KEY, rev INTEGER, data TEXT)",
    );
  }
  reflect(data) {
    this.sql.exec(
      "INSERT INTO mirror VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET rev=excluded.rev,data=excluded.data WHERE excluded.rev>mirror.rev",
      data.task.revision,
      JSON.stringify(data),
    );
  }
  snapshot() {
    const row = this.sql.exec("SELECT data FROM mirror").toArray()[0];
    return row ? JSON.parse(row.data) : null;
  }
  async execute() {
    const { task } = this.snapshot();
    if (
      task.node !== "edge" ||
      task.operation !== "sha256" ||
      task.status !== "running"
    )
      return null;
    return digest(task.input);
  }
}

export class CoordinatorDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS graph (id INTEGER PRIMARY KEY, data TEXT, projected INTEGER DEFAULT 0)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS budgets (id INTEGER PRIMARY KEY, data TEXT)",
    );
    setupTransfers(this.sql);
  }
  readBudget(workflowId) {
    const current = this.current();
    check(current.w.id === workflowId, 404, "Unknown workflow");
    const row = this.sql
      .exec("SELECT data FROM budgets WHERE id=1")
      .toArray()[0];
    if (row) {
      const ledger = JSON.parse(row.data);
      if (ledger.workflowId === workflowId) return ledger;
    }
    const ledger = createBudgetLedger({
      workflowId,
      maxSpend: 0,
      maxCpuMinutes: 0,
      maxTasks: 32,
      allowPaidFallback: false,
    });
    this.sql.exec(
      "INSERT OR REPLACE INTO budgets VALUES(1,?)",
      JSON.stringify(ledger),
    );
    return ledger;
  }
  current() {
    const row = this.sql.exec("SELECT * FROM graph").toArray()[0];
    check(row, 404, "Unknown workflow");
    return { w: JSON.parse(row.data), projected: row.projected };
  }
  change(command) {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      const { op, id, node, taskId, action, body, actor } = command;
      let w,
        projected = 0,
        revision = 0,
        result;
      if (op === "create") {
        check(
          !this.sql.exec("SELECT 1 FROM graph LIMIT 1").toArray().length,
          409,
          "Workflow already exists",
        );
        w = createGraph(
          id,
          body,
          [...Object.keys(nodes(this.env)), ...(command.enrolledNodes ?? [])],
          now,
          Object.keys(workers(this.env)),
          command.verifiedAgent,
        );
        if (body?.budget !== undefined) {
          check(
            body.budget &&
              typeof body.budget === "object" &&
              !Array.isArray(body.budget),
            400,
            "Invalid workflow budget",
          );
          const ledger = createBudgetLedger({
            ...body.budget,
            workflowId: id,
          });
          this.sql.exec(
            "INSERT OR REPLACE INTO budgets VALUES(1,?)",
            JSON.stringify(ledger),
          );
        }
      } else {
        ({ w, projected } = this.current());
        revision = w.revision;
      }
      settle(w, now);
      expireTransfers(w, this.sql, now);
      if (op === "review") {
        review(
          w,
          taskId,
          action,
          body,
          actor,
          now,
          activeTransfers(w).length > 0,
          command.passkey,
        );
        if (!taskId && action === "cancel")
          cancelTransfers(w, this.sql, actor, now);
      }
      if (op === "transferReview")
        result = reviewTransfer(
          w,
          this.sql,
          pullEndpoints(this.env, command.enrolledNodes ?? []),
          command,
          now,
        );
      if (op === "relay") result = relay(w, this.sql, command, now);
      if (op === "claim") result = claim(w, node, now, "pull");
      if (op === "reserve-services") {
        const eligible = w.tasks.filter(
          (t) =>
            (t.node === "edge" || t.executor === "worker") &&
            t.status === "queued",
        );
        const batch = Array.from(new Set(eligible.map((t) => t.node))).slice(
          0,
          4,
        );
        result = batch.map((id) =>
          claim(w, id, now, id === "edge" ? "edge" : "worker"),
        );
      }
      if (op === "complete") {
        complete(w, node, body, now);
        result = { accepted: true };
      }
      if (op === "cancel-ack") {
        acknowledgeCancellation(w, node, taskId, now, body?.detail ?? {});
        result = getCancellationReport(w);
      }
      settle(w, now);
      if (action === "comment")
        check(
          new TextEncoder().encode(JSON.stringify(w)).length < 1024 * 1024,
          409,
          "Comment history full",
        );
      if (!revision)
        this.sql.exec("INSERT INTO graph VALUES(1,?,0)", JSON.stringify(w));
      else if (w.revision !== revision)
        this.sql.exec("UPDATE graph SET data=? WHERE id=1", JSON.stringify(w));
      return { w, projected, result };
    });
  }
  async sync({ w, projected }) {
    if (w.revision <= projected) return;
    // Keep an alarm until every projection is confirmed. The graph revision
    // is authoritative even if an RPC fails or a projection arrives late.
    await this.ctx.storage.setAlarm(Date.now() + 15_000);
    const { events, tasks, transfers = [], ...summary } = w;
    summary.pendingTransfers = transfers.filter(
      (t) => t.status === "approval",
    ).length;
    await Promise.all([
      registry(this.env).update(summary),
      ...tasks
        .filter((t) => t.revision > projected)
        .map((t) =>
          this.mirror(w, t.id).reflect({
            workflowId: w.id,
            task: publicTask(t),
            events: events.filter((e) => e.taskId === t.id),
          }),
        ),
    ]);
    this.sql.exec("UPDATE graph SET projected=max(projected,?)", w.revision);
    const latest = this.current().w;
    if (latest.revision === w.revision) {
      const waiting = latest.tasks
        .filter((t) => t.status === "running")
        .map((t) => t.expiresAt);
      if (
        latest.tasks.some((t) => t.executor !== "pull" && t.status === "queued")
      )
        waiting.push(Date.now() + 2_000);
      waiting.push(...activeTransfers(latest).map((t) => t.expiresAt));
      if (waiting.length) await this.ctx.storage.setAlarm(Math.min(...waiting));
      else await this.ctx.storage.deleteAlarm();
    }
  }
  mirror(w, id) {
    return this.env.TASKS.getByName(w.id + "/" + id);
  }
  async runService({ task, grant, workflowId }) {
    const service = workers(this.env)[task.node];
    const fail = { grant, ok: false, unconfirmed: true };
    if (!service) return fail;
    const { key, binding } = service;
    grant.signature = await signature(key, workflowId, task, grant);
    try {
      active(this.current().w, task.node, grant, Date.now());
      const result = await this.env[binding].execute({
        workflowId,
        task,
        grant,
      });
      if (
        !result ||
        result.output !== (await digest(task.input)) ||
        !same(
          result.signature,
          await receipt(key, workflowId, task, grant, result.output),
        )
      )
        return fail;
      await registry(this.env).seen(task.node);
      return {
        grant,
        ok: true,
        output: result.output,
        receipt: result.signature,
      };
    } catch {
      return fail;
    }
  }
  async executeReservation(workflow, reservation) {
    const { task, grant } = reservation;
    if (!task) return;
    const node = task.node;
    try {
      let body;
      if (node === "edge") {
        active(this.current().w, node, grant, Date.now());
        const output = await this.mirror(workflow, task.id).execute();
        if (output === null) return;
        body = { grant, ok: true, output };
      } else {
        body = await this.runService(reservation);
      }
      await this.sync(this.change({ op: "complete", node, body }));
    } catch (e) {
      // Cancellation or expiry during execution wins over a late result.
      if (!(e instanceof Problem) || e.status !== 409) throw e;
    }
  }
  async advance() {
    // Reserve each ready batch atomically before asynchronous RPC. A lost
    // response becomes disconnected at expiry and never reissues authority.
    while (true) {
      const state = this.change({ op: "reserve-services" });
      await this.sync(state);
      if (!state.result.length) return this.current().w;
      await Promise.all(
        state.result.map((r) => this.executeReservation(state.w, r)),
      );
    }
  }
  async alarm() {
    await this.advance();
  }
  async dispatch(command) {
    try {
      const { node, body, id, op } = command;
      if (op === "budget") {
        return { data: this.readBudget(id) };
      }
      if (op === "budget-approve") {
        const ledger = this.readBudget(id);
        approveBudgetIncrease(ledger, { ...body, actor: command.actor });
        this.sql.exec(
          "UPDATE budgets SET data=? WHERE id=1",
          JSON.stringify(ledger),
        );
        return { data: ledger };
      }
      const grantKey =
        op === "complete" || op === "claim" || op === "relay"
          ? await grantKeyFor(this.env, node)
          : null;
      if (op === "complete") {
        const t = active(this.current().w, node, body.grant, Date.now());
        check((t.executor ?? "pull") === "pull", 403, "Invalid executor");
        command.body = { grant: body.grant, ok: body.ok, output: body.output };
        const sig = await signature(grantKey, id, t, body.grant);
        check(same(sig, body.grant.signature), 403, "Invalid grant signature");
        if (body.ok === true)
          check(
            (await digest(t.input)) === body.output,
            422,
            "Incorrect digest",
          );
      }
      if (op === "relay") {
        const enrolled = await registry(this.env).enrolledNode(node);
        await verifyTransfer(this.current().w, this.sql, command, {
          grantKey,
          endpointKey: Object.hasOwn(nodes(this.env), node)
            ? nodes(this.env)[node]
            : null,
          endpointId:
            enrolled && enrolled.status === "active" ? enrolled.endpoint_id : null,
        });
      }
      const snapshot = this.change(command);
      await this.sync(snapshot);
      let result = snapshot.result;
      if (op === "claim" && result.task) {
        result.grant.signature = await signature(
          grantKey,
          id,
          result.task,
          result.grant,
        );
      }
      const w = await this.advance();
      if (op === "claim" && result.task)
        active(this.current().w, node, result.grant, Date.now());
      if (op === "mirror") {
        check(
          w.tasks.some((t) => t.id === command.taskId),
          404,
          "Unknown task",
        );
        result = await this.mirror(w, command.taskId).snapshot();
      }
      if (op === "history") {
        return { data: await exportRedactedHistory(w) };
      }
      if (op === "progress") {
        return { data: sliceProgressEvents(w, command.query ?? {}) };
      }
      if (op === "cancellations") {
        return { data: getCancellationReport(w) };
      }
      if (op === "relay")
        return {
          data: await authorizeResponse(
            () => this.current().w,
            id,
            result,
            grantKey,
          ),
        };
      const workflow = {
        ...w,
        tasks: w.tasks.map(publicTask),
        transfers: w.transfers ?? [],
      };
      if (op === "transferReview")
        return {
          data: {
            revision: w.revision,
            transfer: w.transfers.find((t) => t.id === result),
            workflow,
          },
        };
      return { data: result ?? workflow };
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, error: e.message };
      throw e;
    }
  }
}

async function readRawBody(request) {
  check(
    request.headers.get("Content-Type")?.split(";")[0].trim() ===
      "application/json",
    415,
    "JSON required",
  );
  const reader = request.body?.getReader();
  check(reader, 400, "Missing body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0,
    text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      check(bytes <= 65536, 413, "Payload too large");
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem(400, "Invalid JSON");
  }
}
function parseJsonObject(text) {
  try {
    const result = JSON.parse(text);
    check(
      result && typeof result === "object" && !Array.isArray(result),
      400,
      "Expected object",
    );
    return result;
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem(400, "Invalid JSON");
  }
}
async function json(request) {
  return parseJsonObject(await readRawBody(request));
}
async function optionalJson(request) {
  if (!request.body) return {};
  return json(request);
}
async function optionalRawJson(request) {
  if (!request.body) return { raw: "", value: {} };
  const raw = await readRawBody(request);
  return { raw, value: parseJsonObject(raw) };
}
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
async function machineHost(env, machine, lease) {
  check(
    env.MACHINE_HOST && env.MACHINE_LINK,
    503,
    "Machine service unavailable",
  );
  const grant = await issueGrant(env.MACHINE_LINK, machine, lease);
  check(grant, 403, "Machine authorization unavailable");
  // A warm enforcing DO can be a few milliseconds behind the issuing
  // isolate. Let the already-signed grant age before dispatch. Do not
  // backdate, retry consumption, relax the verifier or extend the deadline.
  await new Promise((resolve) => setTimeout(resolve, 100));
  check(grant.expiresAt > Date.now(), 401, "Session ended");
  const result = await env.MACHINE_HOST.exchange(grant);
  check(result, 503, "Machine service unavailable");
  return result;
}
async function api(request, env, path) {
  if (path === "/v1/agent/request") return agentRequest(request, env);
  const credentials = nodes(env);
  const token = request.headers
    .get("Authorization")
    ?.match(/^Bearer (.+)$/)?.[1];
  let actor = same(token, env.MESH_OWNER)
    ? "owner"
    : same(token, env.MESH_REVIEWER)
      ? "reviewer"
      : null;
  const method = request.method;
  const post = method === "POST",
    get = method === "GET";

  let verifiedBody;
  const passkeys = path.startsWith("/v1/passkeys/");
  const session = request.headers
    .get("Authorization")
    ?.match(/^Passkey ([\w-]{43})$/)?.[1];
  if (passkeys || session) {
    const url = new URL(request.url);
    const action = passkeys
      ? path.slice("/v1/passkeys/".length)
      : get
        ? "read"
        : "write";
    const ownerAction =
      action === "invite" || action === "device-invite" || action === "revoke";
    if (passkeys)
      check(
        [
          "invite",
          "device-invite",
          "machine",
          "machine-control",
          "remove",
          "revoke",
          "enroll",
          "challenge",
          "login",
          "logout",
        ].includes(action),
        404,
        "Unknown passkey route",
      );
    if (ownerAction) check(actor === "owner", 403, "Owner required");
    check(post || (get && !passkeys), 405, "Unsupported method");
    check(
      !url.search &&
        (url.protocol === "https:" ||
          ["127.0.0.1", "localhost"].includes(url.hostname)),
      403,
      "Secure origin required",
    );
    check(
      ((ownerAction || get) && !request.headers.has("Origin")) ||
        request.headers.get("Origin") === url.origin,
      403,
      "Origin mismatch",
    );
    const data = post ? await json(request) : undefined;
    const auth = await env.REGISTRY.getByName("review-passkeys").reviewAuth({
      action,
      origin: url.origin,
      session,
      data,
      path,
    });
    if (auth.error) return reply({ error: auth.error }, auth.status);
    if (passkeys && action === "machine") {
      const { machine, expiresAt } = auth.data;
      const lease = await machineHost(env, machine, auth.data);
      const current = await env.REGISTRY.getByName(
        "review-passkeys",
      ).reviewAuth({ action, origin: url.origin, session, data, path });
      check(
        !current.error &&
          current.data.machine === machine &&
          current.data.subject === auth.data.subject &&
          current.data.session === auth.data.session &&
          current.data.expiresAt === expiresAt &&
          JSON.stringify(current.data.scopes) ===
            JSON.stringify(auth.data.scopes) &&
          expiresAt > Date.now(),
        401,
        "Session ended",
      );
      return reply({
        machine,
        expiresAt,
        ticket: lease.ticket,
        scopes: auth.data.scopes,
        canApproveControl: auth.data.canApproveControl,
      });
    }
    if (passkeys && ["logout", "remove", "revoke"].includes(action)) {
      const ids =
        auth.data.machines ?? (auth.data.machine ? [auth.data.machine] : []);
      if (env.MACHINE_HOST)
        await Promise.all(ids.map((id) => machineHost(env, id)));
      return reply({ ok: true });
    }
    if (passkeys) return reply(auth.data);
    actor = "reviewer";
    if (post) verifiedBody = data.body;
  }
  const nodeRoute = path.match(/^\/v1\/nodes\/([\w-]+)\/(claim|complete|cancel-ack)$/);
  const nodeCheckinRoute = path.match(/^\/v1\/nodes\/([\w-]+)\/checkin$/);
  const nodeRevokeRoute = path.match(/^\/v1\/nodes\/([\w-]+)\/revoke$/);
  const nodeAttestChallengeRoute = path.match(
    /^\/v1\/nodes\/([\w-]+)\/attest-challenge$/,
  );
  const nodeAttestRoute = path.match(/^\/v1\/nodes\/([\w-]+)\/attest$/);
  const meshLinkRevokeRoute = path.match(
    /^\/v1\/mesh\/links\/([\w-]+)\/revoke$/,
  );
  const transferRoute = path.match(
    /^\/v1\/workflows\/([\w-]+)\/transfers(?:\/([\w-]+)\/(approve|deny|revoke))?$/,
  );
  const relayRoute = path.match(
    /^\/v1\/nodes\/([\w-]+)\/transfer\/(offer|upload|claim|receipt)$/,
  );
  const workerServices = workers(env);
  const staticNodeIds = [
    ...Object.keys(credentials),
    ...Object.keys(workerServices),
  ];
  const nodeAuthenticated = (node) =>
    actor === "owner" ||
    (Object.hasOwn(credentials, node) && same(token, credentials[node])) ||
    (Object.hasOwn(workerServices, node) && same(token, workerServices[node].key));
  // Static MESH_NODES bearer credential, or an Ed25519-enrolled node's signed request
  // (X-Sudoloco-Node-Auth: <timestamp>.<nonce>.<signature>).
  const authenticateNode = async (node, rawBody) => {
    if (Object.hasOwn(credentials, node) && same(token, credentials[node])) return;
    const header = request.headers.get("X-Sudoloco-Node-Auth");
    check(
      header && !Object.hasOwn(credentials, node) && !Object.hasOwn(workerServices, node),
      401,
      "Node authentication required",
    );
    const url = new URL(request.url);
    check(secureOrigin(url), 403, "Secure origin required");
    const bodyDigest = await digest(rawBody ?? "");
    const res = await registry(env).nodeRequestAuth(
      url.origin,
      node,
      request.method,
      url.pathname,
      header,
      bodyDigest,
    );
    check(!res.error, res.status ?? 401, res.error ?? "Node authentication required");
  };
  if (post && path === "/v1/nodes/invite") {
    check(actor === "owner", 403, "Owner required");
    const res = await registry(env).nodeInvite(await json(request), staticNodeIds);
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 201);
  }
  if (post && path === "/v1/nodes/enroll") {
    const url = new URL(request.url);
    check(
      !url.search &&
        (url.protocol === "https:" ||
          ["127.0.0.1", "localhost"].includes(url.hostname)),
      403,
      "Secure origin required",
    );
    const res = await registry(env).nodeEnroll(
      url.origin,
      await json(request),
      staticNodeIds,
    );
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 201);
  }
  if (post && nodeCheckinRoute) {
    const url = new URL(request.url);
    check(
      !url.search &&
        (url.protocol === "https:" ||
          ["127.0.0.1", "localhost"].includes(url.hostname)),
      403,
      "Secure origin required",
    );
    const res = await registry(env).nodeCheckin(
      url.origin,
      nodeCheckinRoute[1],
      await json(request),
    );
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 200);
  }
  if (post && nodeRevokeRoute) {
    check(actor === "owner", 403, "Owner required");
    const res = await registry(env).nodeRevoke(nodeRevokeRoute[1]);
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 200);
  }
  if (post && (nodeAttestChallengeRoute || nodeAttestRoute)) {
    const node = (nodeAttestChallengeRoute ?? nodeAttestRoute)[1];
    const url = new URL(request.url);
    check(secureOrigin(url), 403, "Secure origin required");
    const { raw, value: body } = await optionalRawJson(request);
    if (actor === "owner" || nodeAuthenticated(node)) {
      // Owner and matching static pull nodes may attest. Reviewers stay excluded.
    } else {
      await authenticateNode(node, raw);
    }
    const res = nodeAttestChallengeRoute
      ? await registry(env).attestChallenge(node, body)
      : await registry(env).attest(node, body);
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 200);
  }
  if (post && path === "/v1/mesh/links") {
    check(actor, 401, "Authentication required");
    check(actor === "owner", 403, "Owner required");
    const res = await registry(env).meshLinkRegister(await json(request));
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 201);
  }
  if (post && meshLinkRevokeRoute) {
    check(actor, 401, "Authentication required");
    check(actor === "owner", 403, "Owner required");
    await optionalJson(request);
    const res = await registry(env).meshLinkRevoke(
      meshLinkRevokeRoute[1],
      { actor, at: Date.now() },
    );
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 200);
  }
  if (post && path === "/v1/nodes/select") {
    check(actor, 401, "Authentication required");
    const res = await registry(env).selectNode(await json(request));
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 200);
  }
  let command;
  if (post && transferRoute) {
    check(actor, 401, "Authentication required");
    const [, id, transferId, action = "request"] = transferRoute;
    const enrolledNodes = await registry(env).activeEnrolled();
    command = {
      op: "transferReview",
      id,
      actor,
      transferId,
      action,
      body: verifiedBody ?? (await json(request)),
      enrolledNodes,
    };
  } else if (post && relayRoute) {
    const [, node, action] = relayRoute;
    const raw = await readRawBody(request);
    await authenticateNode(node, raw);
    const body = parseJsonObject(raw);
    command = { op: "relay", node, id: body.workflowId, action, body };
    await registry(env).seen(node);
  } else if (nodeRoute && post) {
    const [, node, op] = nodeRoute;
    const raw = await readRawBody(request);
    await authenticateNode(node, raw);
    const body = parseJsonObject(raw);
    command = { op, node, id: body.workflowId, taskId: body.taskId, body };
    await registry(env).seen(node);
  } else {
    check(actor, 401, "Authentication required");
    if (get && path === "/v1/nodes")
      return reply(await registry(env).listNodes());
    if (get && path === "/v1/mesh/topology")
      return reply((await registry(env).meshTopology()).data);
    if (path === "/v1/policy/bundles") {
      if (get) return reply((await registry(env).policyBundles()).data);
      check(post, 405, "Unsupported method");
      check(actor === "owner", 403, "Owner required");
      let body = verifiedBody ?? (await json(request));
      if (
        body &&
        typeof body === "object" &&
        !Object.hasOwn(body, "bundle") &&
        body.signature !== undefined &&
        body.publisherId !== undefined
      ) {
        const { signature, ...bundle } = body;
        body = { bundle, signature };
      }
      const res = await registry(env).policyLoad(body);
      return res.error
        ? reply(
            { ok: false, error: res.error, reason: res.reason },
            res.status,
          )
        : reply(res.data, 200);
    }
    if (get && path === "/v1/workflows")
      return reply(await registry(env).list());
    if (post && path === "/v1/workflows") {
      check(actor === "owner", 403, "Owner required");
      const plan = await json(request);
      if (Array.isArray(plan.tasks)) {
        for (const item of plan.tasks) {
          if (
            item &&
            typeof item === "object" &&
            item.select &&
            (item.node === undefined || item.node === "auto")
          ) {
            const pick = await registry(env).selectNode({
              operation: item.operation ?? "sha256",
              ...item.select,
            });
            check(!pick.error, pick.status ?? 400, pick.error ?? "Invalid selection");
            check(
              pick.data.selected,
              409,
              "No eligible online node for task " + (item.id ?? ""),
            );
            item.node = pick.data.selected.id;
          }
        }
      }
      const enrolledNodes = await registry(env).eligibleEnrolled();
      command = {
        op: "create",
        id: crypto.randomUUID(),
        body: plan,
        enrolledNodes,
      };
    } else {
      const budgetRoute = path.match(
        /^\/v1\/workflows\/([\w-]+)\/budget(?:\/(approve))?$/,
      );
      const wfSub = path.match(
        /^\/v1\/workflows\/([\w-]+)\/(history|progress|cancellations)$/,
      );
      if (budgetRoute) {
        const [, id, approve] = budgetRoute;
        check(
          (get && !approve) || (post && approve),
          405,
          "Unsupported request",
        );
        if (get) {
          command = { op: "budget", id };
        } else {
          const body = verifiedBody ?? (await optionalJson(request));
          command = { op: "budget-approve", id, actor, body };
        }
      } else if (get && wfSub) {
        const [, id, sub] = wfSub;
        const url = new URL(request.url);
        const query =
          sub === "progress"
            ? {
                ...(url.searchParams.has("cursor")
                  ? { cursor: Number(url.searchParams.get("cursor")) }
                  : {}),
                ...(url.searchParams.has("limit")
                  ? { limit: Number(url.searchParams.get("limit")) }
                  : {}),
                ...(url.searchParams.has("staleAfterMs")
                  ? { staleAfterMs: Number(url.searchParams.get("staleAfterMs")) }
                  : {}),
              }
            : undefined;
        command = { op: sub, id, query };
      } else {
        const match = path.match(
          /^\/v1\/workflows\/([\w-]+)(?:\/tasks\/([\w-]+))?(?:\/(approve|deny|cancel|comment))?$/,
        );
        check(match, 404, "Unknown route");
        const [, id, taskId, action] = match;
        check(
          (get && !action) || (post && action && (taskId || action === "cancel")),
          405,
          "Unsupported request",
        );
        command = {
          op: post ? "review" : taskId ? "mirror" : "read",
          passkey: verifiedBody !== undefined,
          id,
          actor,
          taskId,
          action,
          body: post ? (verifiedBody ?? (await json(request))) : null,
        };
      }
    }
  }
  check(
    typeof command.id === "string" && /^[a-f\d-]{36}$/.test(command.id),
    400,
    "Invalid workflow ID",
  );
  const result = await env.WORKFLOWS.getByName(command.id).dispatch(command);
  return result.error
    ? reply({ error: result.error }, result.status)
    : reply(result.data, command.op === "create" ? 201 : 200);
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/v1/")) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, path);
    } catch (e) {
      if (e instanceof Problem) return reply({ error: e.message }, e.status);
      return reply({ error: "Coordinator unavailable" }, 503);
    }
  },
};
