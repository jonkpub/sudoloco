// Run with an isolated browser node credential. The reviewer must approve separately.
import { createRequire } from "node:module";
const { chromium } = createRequire(
  new URL("../../../site/package.json", import.meta.url),
)("playwright");
import assert from "node:assert/strict";
const { MESH_URL: url, MESH_NODE_SECRET: key, MESH_WORKFLOW: id } = process.env;
assert(url && key && id);
const origin = new URL(url);
assert(
  origin.protocol === "https:" ||
    ["127.0.0.1", "localhost"].includes(origin.hostname),
);
const b = await chromium.launch();
try {
  const p = await b.newPage();
  await p.goto(new URL("/browser", origin).href);
  assert.equal(new URL(p.url()).origin, origin.origin);
  await p.fill("[name=workflow]", id);
  const transfer = process.env.MESH_TRANSFER;
  if (transfer) {
    const expected = JSON.parse(transfer);
    await p.click("summary");
    for (const field of ["transferId", "source", "taskId", "sha256", "bytes"]) {
      assert.ok(expected[field]);
      await p.fill("[name=" + field + "]", String(expected[field]));
    }
  }
  await p.fill("[name=secret]", key);
  await p.click("form button");
  await p.waitForSelector("form", { timeout: 390000 });
  const result = await p.locator("output").innerText();
  console.log(result);
  assert.match(result, /Linux .*verified.*\s+[0-9a-f]{64}/);
  if (transfer) assert(result.endsWith(JSON.parse(transfer).sha256));
  if (process.env.MESH_SHOT)
    await p.screenshot({ path: process.env.MESH_SHOT });
} finally {
  await b.close();
}
