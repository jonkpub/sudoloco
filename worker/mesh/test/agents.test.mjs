import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, randomBytes } from "node:crypto";
import { agentRequest, statement } from "../src/agents.mjs";
import { createGraph, settle, claim, review } from "../src/graph.mjs";
test("signed agent submission requires a human and an unchanged resource", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pub = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");
  const origin = "https://preview.example";
  const params = {
    agent: "fixture",
    nonce: randomBytes(24).toString("hex"),
    time: Date.now(),
    input: "test",
  };
  const body = {
    ...params,
    signature: sign(null, statement(origin, params), privateKey).toString(
      "base64",
    ),
  };
  let graph;
  const env = {
    MESH_AGENT_KEYS: JSON.stringify({ fixture: pub }),
    WORKFLOWS: {
      getByName: (id) => ({
        dispatch: async (cmd) => {
          if (graph) {
            assert.equal(id, graph.id);
            return { error: "duplicate" };
          }
          graph = createGraph(
            id,
            cmd.body,
            [],
            params.time,
            [],
            cmd.verifiedAgent,
          );
          settle(graph, params.time);
          return { data: graph };
        },
      }),
    },
  };
  const submit = async (data, site = origin) => {
    const text = JSON.stringify(data);
    return (
      await agentRequest(
        new Request(site + "/v1/agent/request", {
          method: "POST",
          headers: { "content-length": String(Buffer.byteLength(text)) },
          body: text,
        }),
        env,
      )
    ).status;
  };
  for (const fields of [
    { input: "changed" },
    { agent: "other" },
    { approval: false },
    { operation: "shell" },
    { time: 0 },
  ])
    assert.equal(await submit({ ...body, ...fields }), 403);
  assert.equal(await submit(body, "https://other.example"), 403);
  assert.equal(await submit(body), 201);
  assert.equal(await submit(body), 403);
  const { time } = params;
  assert.equal(graph.status, "approval");
  assert.equal(claim(graph, "edge", time).task, null);
  const decision = (withUV, at = time) =>
    review(
      graph,
      "digest",
      "approve",
      { revision: graph.revision },
      "reviewer",
      at,
      false,
      withUV,
    );
  assert.throws(() => decision(false));
  assert.throws(() => decision(true, time + 600000));
  assert.throws(() =>
    review(
      graph,
      "digest",
      "comment",
      { revision: graph.revision, comment: "x", input: "changed" },
      "owner",
      time,
    ),
  );
  decision(true);
  const grant = claim(graph, "edge", time + 599999).grant;
  assert.equal(grant.expiresAt, time + 600000);
  assert.equal(claim(graph, "edge", time + 599999).task, null);
});
