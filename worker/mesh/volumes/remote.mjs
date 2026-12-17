import fs from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
const base = "https://sudoloco-mesh-volumes-preview.newbpwn.workers.dev";
const key = fs
  .readFileSync(
    homedir() + "/.config/sudoloco/mesh-preview/volumes.env",
    "utf8",
  )
  .match(/^VOLUME_TEST_KEY=(.+)$/m)[1];
export const fresh = () => "vol-" + randomBytes(12).toString("hex");
export async function rpc(run, op, params = {}) {
  const res = await fetch(base, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify({ run, op, ...params }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok)
    throw Error(
      "HTTP " +
        res.status +
        " " +
        (await res.text()).match(/<title>[^<]+/i)?.[0],
    );
  return res.json();
}
if (process.argv[2] === "start") {
  const run = fresh();
  const unauthorized = (await fetch(base, { method: "POST" })).status;
  assert.equal(unauthorized, 401);
  const hosts = await rpc(run, "mount");
  assert.notEqual(hosts[0].id, hosts[1].id);
  const race = await rpc(run, "race", { revision: 0 });
  assert.deepEqual(race.map((x) => x.status).sort(), ["committed", "conflict"]);
  const shared = await rpc(run, "read", { slot: "shared" });
  assert.deepEqual(shared[0], shared[1]);
  assert.equal(shared[0].revision, 1);
  await rpc(run, "write", {
    slot: "own",
    host: 0,
    revision: 0,
    value: "private-A",
  });
  const own = await rpc(run, "read", { slot: "own" });
  assert.equal(own[1].value, "");
  assert.equal(own[0].value, "private-A");
  console.log(
    JSON.stringify({ run, unauthorized, hosts, race, shared, own }, null, 2),
  );
}
if (process.argv[2] === "after") {
  const { run, hosts, shared } = JSON.parse(fs.readFileSync(process.argv[3]));
  const next = await rpc(run, "info");
  const read = await rpc(run, "read", { slot: "shared" });
  for (let i = 0; i < 2; i++) {
    assert.equal(next[i].id, hosts[i].id);
    assert.notEqual(next[i].instance, hosts[i].instance);
    assert.notEqual(read[i].instance, shared[i].instance);
    assert.equal(read[i].revision, shared[i].revision);
    assert.equal(read[i].value, shared[i].value);
  }
  await rpc(run, "detach", { host: 1 });
  const detached = await rpc(run, "read", { slot: "shared" });
  assert.equal(detached[1].status, "denied");
  assert.equal(detached[0].status, "read");
  console.log(JSON.stringify({ next, read, detached }, null, 2));
}
