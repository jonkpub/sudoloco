// A local preview only. Mobile bridge decisions use a virtual passkey.
// Fixture clients take the roles of the Linux and browser endpoints.
import { createHash, createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { api, owner, phone } from "./mesh-review-test.mjs";
const { linux, browser: destination } = JSON.parse(process.env.MESH_NODES);
assert(
  linux && destination && new Set([linux, destination, owner]).size === 3,
  "Use separate fixture credentials.",
);
const digest = (input) => createHash("sha256").update(input).digest("hex");
const mac = (token, payload) =>
  createHmac("sha256", token).update(JSON.stringify(payload)).digest("hex");
const input = "One public sample. Verify bytes once. 🥃";
const job = {
  id: "release",
  node: "linux",
  operation: "sha256",
  title: "Verify this release",
  input,
  approval: true,
};
const tasks = [
  job,
  ...Array.from({ length: 8 }, (_, i) => ({
    ...job,
    id: "edge" + i,
    title: "Hash reference " + (i + 1),
    node: "edge",
    approval: false,
    input: i === 7 ? "Y".repeat(1024) : "extra",
  })),
];
const setup = await api(
  "workflows",
  { agent: "phone-check", objective: "Test a single-use file grant", tasks },
  owner,
  201,
);
const path = "workflows/" + setup.id;
const { p, name, errors, calls, connect, review, signout, shot, close } =
  await phone(process.argv.includes("wk"));
try {
  const enrolled = await connect(setup.id);
  assert.equal(enrolled.tasks.at(-1).input, "Y".repeat(1024));
  const accepted = await review({
    action: "approve",
    workflow: setup.id,
    task: "release",
    revision: enrolled.revision,
  });
  assert.equal(accepted.workflow.tasks[0].status, "queued");
  const claim = await api("nodes/linux/claim", { workflowId: setup.id }, linux);
  await api(
    "nodes/linux/complete",
    {
      workflowId: setup.id,
      grant: claim.grant,
      ok: true,
      output: digest(input),
    },
    linux,
  );
  const workflow = await api(path);
  const posted = await api(path + "/transfers", {
    revision: workflow.revision,
    taskId: job.id,
    source: "linux",
    destination: "browser",
    sha256: digest(input),
    bytes: Buffer.byteLength(input),
  });
  const transferId = posted.transfer.id;
  const current = async () =>
    (await api(path)).transfers.find((t) => t.id === transferId);
  const receivedView = await review({ workflow: setup.id });
  const pending = receivedView.workflow.transfers.find(
    (t) => t.id === transferId,
  );
  assert.equal(pending.status, "approval");
  assert.equal(pending.sha256, digest(input));
  assert.equal(pending.destination, "browser");
  assert.equal(pending.source, "linux");
  const decision = await review({
    workflow: setup.id,
    action: "transfer-approve",
    transfer: transferId,
    revision: receivedView.workflow.revision,
  });
  assert.equal(
    decision.workflow.transfers.find((t) => t.id === transferId).status,
    "approved",
  );
  assert.equal(
    calls.filter((r) => r.path === "/v1/passkeys/challenge" && r.status === 200)
      .length,
    3,
  );
  assert.equal((await current()).status, "approved");
  const ref = { workflowId: setup.id, transferId };
  const transferPath = (name, action) =>
    "nodes/" + name + "/transfer/" + action;
  const sig = (domain, token, g) =>
    mac(token, [
      domain,
      setup.id,
      g.id,
      g.taskId,
      g.source,
      g.destination,
      g.sha256,
      g.bytes,
      g.nonce,
      g.expiresAt,
      g.operation,
    ]);
  const offered = await api(transferPath("linux", "offer"), ref, linux);
  const upload = offered.grant;
  assert.equal(upload.signature, sig("mesh-blob-v1", linux, upload));
  await api(
    transferPath("linux", "upload"),
    {
      ...ref,
      grant: upload,
      signature: sig("mesh-upload-v1", linux, upload),
      data: Buffer.from(input).toString("base64"),
    },
    linux,
  );
  const received = await api(
    transferPath("browser", "claim"),
    ref,
    destination,
  );
  const downloaded = Buffer.from(received.data, "base64");
  assert.equal(digest(downloaded), digest(input));
  const signed = received.grant;
  assert.equal(signed.signature, sig("mesh-blob-v1", destination, signed));
  await api(
    transferPath("browser", "receipt"),
    {
      ...ref,
      grant: signed,
      sha256: digest(downloaded),
      signature: sig("mesh-receipt-v1", destination, signed),
    },
    destination,
  );
  assert.equal((await current()).status, "consumed");
  await api(transferPath("browser", "claim"), ref, destination, 409);
  await p.waitForTimeout(3850);
  await shot("consumed");
  const polls = calls.length;
  await p.waitForTimeout(3900);
  assert.equal(
    calls.length,
    polls,
    "Settled workflow should leave fast polling",
  );
  await signout();
  assert.deepEqual(errors, []);
  console.log(
    "PASS",
    name,
    "passkey review, transfer approval, upload, download, consume, replay denied and reduced polling",
  );
} finally {
  await close();
}
