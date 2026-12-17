import { createKernel } from "/guest/web.mjs";
import { Runtime } from "psychoscript";

const enc = new TextEncoder();
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
const requireValid = (value) => {
  if (!value) throw Error("Invalid or expired browser grant");
};
async function verify({ task, grant, workflowId }, id, secret) {
  requireValid(
    workflowId === id &&
      task.approval === true &&
      task.status === "running" &&
      grant.expiresAt <= Date.now() + 125000 &&
      task.node === "browser" &&
      task.operation === "sha256" &&
      typeof task.input === "string" &&
      enc.encode(task.input).length <= 1024 &&
      /^[a-f0-9]{64}$/.test(grant.signature) &&
      typeof grant.nonce === "string" &&
      Number.isSafeInteger(grant.expiresAt) &&
      grant.expiresAt > Date.now(),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const payload = JSON.stringify([
    id,
    task.id,
    task.node,
    task.operation,
    task.input,
    grant.nonce,
    grant.expiresAt,
  ]);
  requireValid(
    await crypto.subtle.verify(
      "HMAC",
      key,
      Uint8Array.from(grant.signature.match(/../g), (x) => parseInt(x, 16)),
      enc.encode(payload),
    ),
  );
  const policy = Runtime.make({
    globals: () => ({
      operation: task.operation,
      node: task.node,
      size: enc.encode(task.input).length,
    }),
  });
  const decision = await policy.execute(
    'return operation === "sha256" && node === "browser" && size <= 1024',
  );
  requireValid(decision.ok && decision.value === true);
}

// A unique add fences two tabs receiving the same signed offer. A reload
// cannot recover a claimed task by silently executing it a second time.
async function reserve({ nonce, expiresAt }) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("sudoloco-browser-grants", 1);
    req.onupgradeneeded = () =>
      req.result.createObjectStore("leases").createIndex("expiry", "expiresAt");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(Error("Local grant storage unavailable"));
  });
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction("leases", "readwrite"),
        store = tx.objectStore("leases");
      tx.oncomplete = resolve;
      tx.onabort = () =>
        reject(Error("Grant already used or local storage unavailable"));
      store.add({ expiresAt }, nonce);
      const expired = store
        .index("expiry")
        .openCursor(IDBKeyRange.upperBound(Date.now() - 300000));
      expired.onsuccess = () => {
        const cursor = expired.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
    });
  } finally {
    db.close();
  }
}
// Only the browser host sees the node secret. The guest gets an immutable file.
async function receive(id, secret, expected, call) {
  const { transferId, source, taskId, sha256, bytes } = expected;
  const { grant: g, data } = await call("transfer/claim", { transferId });
  requireValid(
    g &&
      g.id === transferId &&
      g.destination === "browser" &&
      g.source === source &&
      g.taskId === taskId &&
      g.sha256 === sha256 &&
      g.bytes === bytes &&
      g.operation === "blob.get" &&
      Number.isInteger(bytes) &&
      bytes > 0 &&
      bytes <= 1024 &&
      Number.isSafeInteger(g.expiresAt) &&
      g.expiresAt > Date.now() &&
      g.expiresAt <= Date.now() + 305000 &&
      typeof g.nonce === "string" &&
      typeof data === "string" &&
      data.length <= 1368 &&
      /^[a-f0-9]{64}$/.test(g.signature),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const message = (prefix) =>
    enc.encode(
      JSON.stringify([
        prefix,
        id,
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
    );
  requireValid(
    await crypto.subtle.verify(
      "HMAC",
      key,
      Uint8Array.from(g.signature.match(/../g), (h) => parseInt(h, 16)),
      message("mesh-blob-v1"),
    ),
  );
  const policy = Runtime.make({
    globals: () => ({
      operation: g.operation,
      destination: g.destination,
      bytes: g.bytes,
    }),
  });
  const check = await policy.execute(
    'return operation === "blob.get" && destination === "browser" && bytes <= 1024',
  );
  requireValid(check.ok && check.value === true);
  const content = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  requireValid(
    content.length === g.bytes &&
      hex(await crypto.subtle.digest("SHA-256", content)) === g.sha256,
  );
  await reserve(g);
  const { vm, kernel } = await boot();
  requireValid(Date.now() < g.expiresAt);
  await vm.mount("/mnt/input", { artifact: content }, { readOnly: true });
  const result = await vm.exec("/bin/busybox", [
    "cp",
    "/mnt/input/artifact",
    "/tmp/release",
  ]);
  requireValid(result.exitCode === 0);
  const digest = await vm.exec("/bin/busybox", ["sha256sum", "/tmp/release"]);
  requireValid(
    digest.exitCode === 0 &&
      digest.stdout.split(/\s+/)[0] === g.sha256 &&
      g.expiresAt > Date.now(),
  );
  const signature = hex(
    await crypto.subtle.sign("HMAC", key, message("mesh-receipt-v1")),
  );
  const receipt = await call("transfer/receipt", {
    transferId,
    grant: g,
    sha256,
    signature,
  });
  requireValid(receipt.accepted && receipt.status === "consumed");
  postMessage({
    message:
      kernel +
      " · verified " +
      bytes +
      " bytes in /tmp/release. Receipt accepted. Disposable guest closed.\n" +
      sha256,
    done: true,
  });
}
async function run({ id, secret, transfer }) {
  const call = async (action, body) => {
    const res = await fetch("/v1/nodes/browser/" + action, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + secret,
      },
      body: JSON.stringify({ workflowId: id, ...body }),
    });
    if (!res.ok) throw Error(action + " failed (HTTP " + res.status + ")");
    return res.json();
  };
  if (transfer) return receive(id, secret, transfer, call);
  postMessage({ message: "Waiting for an authorized browser task…" });
  let claim;
  for (let count = 0; count < 180; count++) {
    claim = await call("claim", {});
    if (claim.task) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (!claim.task)
    throw Error("No task available after six minutes. Check approvals.");
  await verify(claim, id, secret);
  const { task, grant } = claim;
  await reserve(grant);
  const { vm, kernel } = await boot();
  postMessage({ message: kernel + " · " + task.id });
  const bytes = enc.encode(task.input);
  requireValid(grant.expiresAt > Date.now());
  await vm.mount("/mnt/input", { artifact: bytes }, { readOnly: true });
  const result = await vm.exec("/bin/busybox", [
    "sha256sum",
    "/mnt/input/artifact",
  ]);
  const output = result.stdout.split(/\s+/)[0];
  if (
    result.exitCode ||
    output !== hex(await crypto.subtle.digest("SHA-256", bytes))
  )
    throw Error("Guest digest mismatch");
  requireValid(grant.expiresAt > Date.now());
  await call("complete", { grant, output, ok: true });
  postMessage({ message: kernel + " · verified\n" + output, done: true });
}
self.onmessage = ({ data }) => {
  self.onmessage = null;
  run(data).catch((err) =>
    postMessage({ message: err.message, done: true, error: true }),
  );
};

async function boot() {
  postMessage({ message: "Grant verified. Starting Alpine in Unkernel…" });
  // The guest receives just the approved bytes. No shell interpolation, networking or host credentials.
  const image = await fetch("/guest/alpine.erofs");
  if (!image.ok) throw Error("Alpine image unavailable");
  const disk = new Uint8Array(await image.arrayBuffer());
  const distro = {
    size: disk.length,
    readOnly: true,
    read(offset, views) {
      for (const view of views) {
        view.set(disk.subarray(offset, offset + view.length));
        offset += view.length;
      }
    },
    write() {
      throw Error("Read-only Alpine image");
    },
  };
  const vm = await createKernel({ distro, worker: false, memoryMiB: 256 });
  const system = await vm.exec("/bin/uname", ["-srm"]);
  const kernel = system.stdout.trim();
  if (system.exitCode || !kernel.startsWith("Linux "))
    throw Error("Linux boot failed");
  return { vm, kernel };
}
