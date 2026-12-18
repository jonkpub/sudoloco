import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { digest, receipt, signature, same } from "../src/crypto.mjs";

// One SQLite ledger per deployed endpoint. Do not record the input or key.
// The authorization stays expired even after the nonce ages out of storage.
export class Redemptions extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS used (nonce TEXT PRIMARY KEY, expires INTEGER)",
    );
  }
  reserve(nonce, expiresAt) {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      if (expiresAt <= now || expiresAt > now + 125_000) return false;
      this.sql.exec("DELETE FROM used WHERE expires<?", now - 86400000);
      return (
        this.sql
          .exec(
            "INSERT OR IGNORE INTO used VALUES(?,?) RETURNING nonce",
            nonce,
            expiresAt,
          )
          .toArray().length === 1
      );
    });
  }
}

// Service-binding RPC only. A valid signature does not authorize paths, URLs,
// subprocesses, or operations other than a digest over these exact bytes.
export class Executor extends WorkerEntrypoint {
  async execute({ workflowId, task, grant }) {
    const { MESH_EXECUTOR_KEY: key, MESH_EXECUTOR_ID: node } = this.env;
    if (
      typeof key !== "string" ||
      key.length < 32 ||
      node !== task?.node ||
      typeof node !== "string" ||
      node === "edge" ||
      task.operation !== "sha256" ||
      task.status !== "running" ||
      task.executor !== "worker" ||
      typeof task.input !== "string" ||
      new TextEncoder().encode(task.input).length > 1024 ||
      !/^[\w-]{1,48}$/.test(task.id) ||
      !/^[\da-f-]{36}$/.test(workflowId) ||
      !/^[\da-f-]{36}$/.test(grant?.nonce) ||
      !Number.isSafeInteger(grant?.expiresAt) ||
      !same(grant.signature, await signature(key, workflowId, task, grant))
    )
      return null;
    if (
      !(await this.env.REDEMPTIONS.getByName(node).reserve(
        grant.nonce,
        grant.expiresAt,
      ))
    )
      return null;
    if (Date.now() >= grant.expiresAt) return null;
    const output = await digest(task.input);
    return {
      output,
      signature: await receipt(key, workflowId, task, grant, output),
    };
  }
}
export default { fetch: () => new Response("Not found", { status: 404 }) };
