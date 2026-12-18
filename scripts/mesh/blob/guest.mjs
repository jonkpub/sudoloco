// A private, disposable browser host. All requests are fulfilled in-process.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
const requireSite = createRequire(
  new URL("../../../site/package.json", import.meta.url),
);
const { chromium } = requireSite("playwright");
const [assets, file] = process.argv.slice(2);
const bytes = await readFile(file);
assert(bytes.length > 0 && bytes.length <= 8388608);
const expected = createHash("sha256").update(bytes).digest("hex");
const origin = "https://guest.invalid";
const worker = `
import { createKernel } from "/guest/web.mjs";
async function verify() {
  const disk = new Uint8Array(await (await fetch("/guest/alpine.erofs")).arrayBuffer());
  const distro = {
    size: disk.length, readOnly: true,
    read(offset, views) {
      for (const view of views) {
        view.set(disk.subarray(offset, offset + view.length));
        offset += view.length;
      }
    },
    write() { throw Error("Read-only Alpine"); }
  };
  const vm = await createKernel({ distro, worker: false, memoryMiB: 256 });
  const run = async (file, args) => {
    const res = await vm.exec(file, args);
    if (res.exitCode) throw Error("Guest command failed");
    return res.stdout.trim();
  };
  const kernel = await run("/bin/uname", ["-srm"]);
  const artifact = new Uint8Array(await (await fetch("/artifact")).arrayBuffer());
  await vm.mount("/mnt/input", {artifact}, {readOnly:true});
  await run("/bin/busybox", ["cp", "/mnt/input/artifact", "/tmp/release"]);
  const digest = await run("/bin/busybox", ["sha256sum", "/tmp/release"]);
  postMessage({kernel, sha256:digest.split(" ")[0], size:artifact.length});
}
verify().catch(err => postMessage({error:err.message}));
`;
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  let served = false;
  await ctx.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== "GET")
      return route.abort();
    let body, contentType;
    const path = url.pathname;
    if (path === "/") {
      body = "<!doctype html><title>SudoLoco · Verify artifact</title>";
      contentType = "text/html";
    } else if (path === "/verify.js") {
      body = worker;
      contentType = "text/javascript";
    } else if (path === "/artifact" && !served) {
      served = true;
      body = bytes;
      contentType = "application/octet-stream";
    } else if (
      /^\/guest\/(web\.mjs|_chunks\/[\w.-]+\.mjs|unkernel\.wasm|alpine\.erofs)$/.test(
        path,
      )
    ) {
      body = await readFile(join(assets, path));
      contentType = path.endsWith(".mjs")
        ? "text/javascript"
        : path.endsWith(".wasm")
          ? "application/wasm"
          : "application/octet-stream";
    } else return route.abort();
    await route.fulfill({
      body,
      contentType,
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cache-Control": "no-store",
      },
    });
  });
  const page = await ctx.newPage();
  await page.goto(origin);
  const result = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const w = new Worker("/verify.js", { type: "module" });
        w.onmessage = (e) => resolve(e.data);
        w.onerror = () => reject(Error("Guest failed to boot"));
        setTimeout(() => reject(Error("Guest timeout")), 30000);
      }),
  );
  assert(!result.error, result.error);
  assert.match(result.kernel, /^Linux /);
  assert.equal(result.size, bytes.length);
  assert.equal(result.sha256, expected);
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
