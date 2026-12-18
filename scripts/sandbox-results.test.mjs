import { test } from "node:test";
import assert from "node:assert/strict";
import { handleSandboxCheck } from "../worker/src/sandbox.ts";

async function check(env = {}) {
  const req = new Request("https://worker.invalid/api/sandbox/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command: "example", box_id: "test-box" }),
  });
  const response = await handleSandboxCheck(req, env);
  assert.equal(response.status, 200);
  return response.json();
}

test("unconfigured sandbox never reports successful execution", async () => {
  const result = await check();
  assert.equal(result.executed, false);
  assert.equal(result.ok, false);
  assert.equal(result.exit_code, null);
});

test("sandbox reports command failure separately from transport failure", async (t) => {
  const env = { UNKERNEL_SANDBOX_URL: "https://sandbox.invalid/" };
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      ok: false,
      exit_code: 7,
      stdout: "result",
      stderr: "failed",
    }),
  );
  const result = await check(env);
  assert.equal(result.executed, true);
  assert.equal(result.ok, false);
  assert.equal(result.exit_code, 7);
  assert.equal(result.stdout, "result");
  assert.equal(result.stderr, "failed");
  for (const response of [
    Response.json({ ok: true }),
    Response.json({ exit_code: 0, executed: false }),
    Response.json({ exit_code: 0, engine: "edge-stub" }),
    Response.json({ exit_code: 0 }, { status: 503 }),
  ]) {
    mock.mock.mockImplementation(async () => response);
    const unknown = await check(env);
    assert.equal(unknown.executed, false);
    assert.equal(unknown.ok, false);
    assert.equal(unknown.exit_code, null);
  }
});
