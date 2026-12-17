// Materialize a local multi-Worker workerd session outside the checkout.
// Secrets are generated once and are never command arguments or public assets.
import { randomBytes } from "node:crypto";
import { copyFile, readFile, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const randomKey = () => randomBytes(32).toString("hex");
const source = (path) => new URL(path, import.meta.url);
const writePrivate = (path, content) =>
  writeFile(path, content, { flag: "wx", mode: 0o600 });
export async function stage(cwd, ids, settings = {}) {
  const owner = settings.MESH_OWNER ?? randomKey();
  const reviewer = settings.MESH_REVIEWER ?? randomKey();
  const nodes = JSON.parse(settings.MESH_NODES ?? "{}");
  if (
    !nodes ||
    typeof nodes !== "object" ||
    Array.isArray(nodes) ||
    !Object.keys(nodes).every((id) => /^[\w-]{1,48}$/.test(id) && id !== "edge")
  )
    throw Error("Invalid node names");
  if (
    ids.length > 32 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !/^edge[0-9]{1,3}$/.test(id) || Object.hasOwn(nodes, id))
  )
    throw Error("Use distinct service IDs such as edge2 and edge3");
  const tokens = [owner, reviewer, ...Object.values(nodes)];
  if (
    tokens.some(
      (k) => typeof k !== "string" || !/^[a-zA-Z0-9_-]{32,256}$/.test(k),
    ) ||
    new Set(tokens).size !== tokens.length
  )
    throw Error("Use unique 32 to 256 character URL-safe tokens");
  const config = JSON.parse(await readFile(source("wrangler.jsonc")));
  const services = {};
  const flags = ["-c", "wrangler.jsonc"];
  await mkdir(cwd, { mode: 0o700 });
  await mkdir(join(cwd, "src"));
  await mkdir(join(cwd, "assets"));
  for (const name of [
    "index.mjs",
    "passkeys.mjs",
    "agents.mjs",
    "graph.mjs",
    "crypto.mjs",
    "machine-grant.mjs",
    "transfers.mjs",
    "nodes.mjs",
    "history.mjs",
    "planner.mjs",
    "policy.mjs",
    "budgets.mjs",
    "checkpoints.mjs",
    "speculative.mjs",
    "streams.mjs",
    "governance.mjs",
    "attestation.mjs",
    "relay.mjs",
  ]) {
    await copyFile(source("src/" + name), join(cwd, "src", name));
  }
  config.services = [];
  for (const id of ids) {
    const dir = join(cwd, id);
    await mkdir(dir);
    const cf = JSON.parse(await readFile(source("executor/wrangler.jsonc")));
    cf.name = "sudoloco-mesh-" + id;
    cf.vars = { MESH_EXECUTOR_ID: id };
    const binding = "EXEC_" + id.toUpperCase();
    services[id] = { binding, key: randomKey() };
    config.services.push({ binding, service: cf.name, entrypoint: "Executor" });
    await copyFile(source("executor/index.mjs"), join(dir, "index.mjs"));
    await writePrivate(
      join(dir, "wrangler.jsonc"),
      JSON.stringify(cf, null, 2),
    );
    await writePrivate(
      join(dir, ".dev.vars"),
      "MESH_EXECUTOR_KEY=" + services[id].key + "\n",
    );
    flags.push("-c", join(id, "wrangler.jsonc"));
  }
  await writePrivate(
    join(cwd, "wrangler.jsonc"),
    JSON.stringify(config, null, 2),
  );
  await writePrivate(
    join(cwd, ".dev.vars"),
    [
      "MESH_OWNER=" + owner,
      "MESH_REVIEWER=" + reviewer,
      "MESH_NODES=" + JSON.stringify(nodes),
      "MESH_WORKERS=" + JSON.stringify(services),
    ].join("\n") + "\n",
  );
  return { flags, services };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [, , target, ...ids] = process.argv;
  if (!target)
    throw Error("Usage: node stage.mjs NEW_DIRECTORY [edge2 edge3 ...]");
  const { flags } = await stage(resolve(target), ids, process.env);
  console.log(
    "Generated a private workspace. Run Wrangler in that directory with",
  );
  console.log("wrangler dev --local --ip 127.0.0.1 " + flags.join(" "));
}
