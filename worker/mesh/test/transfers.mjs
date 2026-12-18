// Exercise local workerd with independent node credentials. Never log the keys.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

export async function transferCases({
  send,
  base,
  credentials,
  owner,
  reviewer,
  workflow,
  input,
  stop,
  start,
}) {
  const wf = "workflows/" + workflow.id;
  const handler = wf + "/transfers";
  const load = () => send(wf, owner);
  const pinned = {
    taskId: "c",
    source: "linux",
    destination: "browser",
    sha256: workflow.tasks.find((t) => t.id === "c").output,
    bytes: Buffer.byteLength(input),
  };
  const proposed = { ...pinned, revision: workflow.revision };
  await send(handler, reviewer, proposed, 403);
  await send(handler, owner, { ...proposed, path: "ignore" }, 400);
  await send(handler, owner, { ...proposed, destination: "linux" }, 400);
  await send(handler, owner, { ...proposed, destination: "edge2" }, 400);
  await send(handler, owner, { ...proposed, source: "oracle" }, 409);
  await send(handler, owner, { ...proposed, sha256: "0".repeat(64) }, 422);
  await send(handler, owner, { ...proposed, bytes: 32769 }, 422);
  const request = async (destination = "browser") =>
    send(handler, owner, {
      ...pinned,
      destination,
      revision: (await load()).revision,
    });
  const review = (r, action, code = 200) =>
    send(
      handler + "/" + r.transfer.id + "/" + action,
      reviewer,
      { revision: r.revision },
      code,
    );
  const node = (id, action, data = {}, code = 200) =>
    send(
      "nodes/" + id + "/transfer/" + action,
      credentials[id],
      { workflowId: workflow.id, transferId: r.transfer.id, ...data },
      code,
    );
  const proof = (domain, endpoint, g) =>
    createHmac("sha256", credentials[endpoint])
      .update(
        JSON.stringify([
          domain,
          workflow.id,
          g.id,
          g.taskId,
          g.source,
          g.destination,
          g.sha256,
          g.bytes,
          g.nonce,
          g.expiresAt,
          g.operation,
        ]),
      )
      .digest("hex");
  let r = await request();
  assert.equal(r.transfer.status, "approval");
  assert.equal(
    (await send("workflows", reviewer)).workflows.find(
      (w) => w.id === workflow.id,
    ).pendingTransfers,
    1,
  );
  await node("linux", "offer", {}, 409);
  await node("browser", "offer", {}, 403);
  await review({ ...r, revision: r.revision - 1 }, "approve", 409);
  const denied = await review(r, "deny");
  assert.equal(denied.transfer.status, "denied");
  await node("linux", "offer", {}, 409);

  r = await request();
  await review(r, "approve");
  const first = await node("linux", "offer");
  const data = Buffer.from(input).toString("base64");
  const pkg = ({ grant }) => ({
    grant,
    data,
    signature: proof("mesh-upload-v1", "linux", grant),
  });
  const newer = await request("azure");
  await node("linux", "upload", pkg(first), 409);
  assert.equal(
    (await load()).transfers.find((t) => t.id === r.transfer.id).status,
    "revoked",
  );
  await review(newer, "revoke");
  r = await request();
  await review(r, "approve");
  const offer = await node("linux", "offer");
  assert.equal(offer.grant.operation, "blob.put");
  assert.equal(
    offer.grant.signature,
    proof("mesh-blob-v1", "linux", offer.grant),
  );
  await node("linux", "offer", {}, 409);
  const content = pkg(offer);
  await node("linux", "upload", { ...content, signature: "x" }, 403);
  await node(
    "linux",
    "upload",
    { ...content, grant: { ...offer.grant, bytes: 1 } },
    403,
  );
  await node(
    "linux",
    "upload",
    {
      ...content,
      data: Buffer.from("x".repeat(pinned.bytes)).toString("base64"),
    },
    422,
  );
  await node(
    "linux",
    "upload",
    { ...content, data: "?".repeat(data.length) },
    422,
  );
  await node("azure", "upload", content, 403);
  await node("browser", "claim", {}, 409);
  const uploaded = await node("linux", "upload", content);
  assert.equal(uploaded.status, "ready");
  await node("linux", "upload", content, 409);
  const status = await load();
  assert(!JSON.stringify(status).includes(data));
  assert(!JSON.stringify(await send("workflows", reviewer)).includes(data));
  await node("azure", "claim", {}, 403);
  await node("linux", "claim", {}, 403);

  // A restart between upload and claim preserves the bytes. A second restart
  // after the first claim cannot expose them again.
  await stop();
  await start();
  const claim = () =>
    fetch(base + "nodes/browser/transfer/claim", {
      method: "POST",
      headers: {
        authorization: "Bearer " + credentials.browser,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        workflowId: workflow.id,
        transferId: r.transfer.id,
      }),
    });
  const race = await Promise.all([claim(), claim()]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  const claimed = await race.find((r) => r.ok).json();
  assert.equal(claimed.data, data);
  const g = claimed.grant;
  assert.equal(g.operation, "blob.get");
  assert.notEqual(g.nonce, offer.grant.nonce);
  assert.equal(g.signature, proof("mesh-blob-v1", "browser", g));
  const result = {
    grant: g,
    sha256: pinned.sha256,
    signature: proof("mesh-receipt-v1", "browser", g),
  };
  await node("linux", "receipt", result, 403);
  await node("browser", "receipt", { ...result, sha256: "0".repeat(64) }, 422);
  await node("browser", "receipt", { ...result, signature: g.signature }, 403);
  assert.equal((await load()).transfers.at(-1).status, "claimed");
  await stop();
  await start();
  await node("browser", "claim", {}, 409);
  assert.equal((await node("browser", "receipt", result)).status, "consumed");
  await node("browser", "receipt", result, 409);
  await node("browser", "claim", {}, 409);
  assert.equal(
    (await load()).transfers.at(-1).receipt.signature,
    result.signature,
  );
  r = await request();
  await review(r, "approve");
  await node("linux", "upload", pkg(await node("linux", "offer")));
  const finished = await send(wf + "/cancel", reviewer, {
    revision: (await load()).revision,
  });
  assert.equal(finished.transfers.at(-1).status, "revoked");
  await node("browser", "claim", {}, 409);
  await send(handler, owner, { ...pinned, revision: finished.revision }, 409);
}
