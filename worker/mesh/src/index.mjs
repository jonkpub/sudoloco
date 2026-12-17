import { agentRequest } from "./agents.mjs";
import { reviewAuth } from "./passkeys.mjs";
import { issueGrant } from "./machine-grant.mjs";
import {
  checkinNode,
  createNodeInvite,
  eligibleEnrolledNodeIds,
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

import { digest, receipt, signature, same } from "./crypto.mjs";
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
    installNodes(this.sql);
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
    setupTransfers(this.sql);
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
        result = reviewTransfer(w, this.sql, nodes(this.env), command, now);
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
      if (op === "complete") {
        const t = active(this.current().w, node, body.grant, Date.now());
        check((t.executor ?? "pull") === "pull", 403, "Invalid executor");
        command.body = { grant: body.grant, ok: body.ok, output: body.output };
        const sig = await signature(nodes(this.env)[node], id, t, body.grant);
        check(same(sig, body.grant.signature), 403, "Invalid grant signature");
        if (body.ok === true)
          check(
            (await digest(t.input)) === body.output,
            422,
            "Incorrect digest",
          );
      }
      if (op === "relay")
        await verifyTransfer(
          this.current().w,
          this.sql,
          command,
          nodes(this.env)[node],
        );
      const snapshot = this.change(command);
      await this.sync(snapshot);
      let result = snapshot.result;
      if (op === "claim" && result.task) {
        result.grant.signature = await signature(
          nodes(this.env)[node],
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
            nodes(this.env)[node],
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

async function json(request) {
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
    const result = JSON.parse(text + decoder.decode());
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
  const transferRoute = path.match(
    /^\/v1\/workflows\/([\w-]+)\/transfers(?:\/([\w-]+)\/(approve|deny|revoke))?$/,
  );
  const relayRoute = path.match(
    /^\/v1\/nodes\/([\w-]+)\/transfer\/(offer|upload|claim|receipt)$/,
  );
  const staticNodeIds = [
    ...Object.keys(credentials),
    ...Object.keys(workers(env)),
  ];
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
  if (post && path === "/v1/nodes/select") {
    check(actor, 401, "Authentication required");
    const res = await registry(env).selectNode(await json(request));
    return res.error ? reply({ error: res.error }, res.status) : reply(res.data, 200);
  }
  let command;
  if (post && transferRoute) {
    check(actor, 401, "Authentication required");
    const [, id, transferId, action = "request"] = transferRoute;
    command = {
      op: "transferReview",
      id,
      actor,
      transferId,
      action,
      body: verifiedBody ?? (await json(request)),
    };
  } else if (post && relayRoute) {
    const [, node, action] = relayRoute;
    check(
      Object.hasOwn(credentials, node) && same(token, credentials[node]),
      401,
      "Node authentication required",
    );
    const body = await json(request);
    command = { op: "relay", node, id: body.workflowId, action, body };
    await registry(env).seen(node);
  } else if (nodeRoute && post) {
    const [, node, op] = nodeRoute;
    check(
      Object.hasOwn(credentials, node) && same(token, credentials[node]),
      401,
      "Node authentication required",
    );
    const body = await json(request);
    command = { op, node, id: body.workflowId, taskId: body.taskId, body };
    await registry(env).seen(node);
  } else {
    check(actor, 401, "Authentication required");
    if (get && path === "/v1/nodes")
      return reply(await registry(env).listNodes());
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
      const wfSub = path.match(
        /^\/v1\/workflows\/([\w-]+)\/(history|progress|cancellations)$/,
      );
      if (get && wfSub) {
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
