// Diagnostic only. Run with node scripts/audit-notifications.mjs.
// Inject two fake same-origin window clients. No network or actual push delivery.
import { readFileSync } from "node:fs";
import vm from "node:vm";
const code = readFileSync(
  new URL("../crates/app/web/sw.js", import.meta.url),
  "utf8",
);
const badges = [],
  actions = [];
const windows = ["https://example.test/docs", "https://example.test/pwa/"].map(
  (url) => ({
    url,
    postMessage() {},
    focus() {
      actions.push(["focus", url]);
    },
    navigate(path) {
      actions.push(["navigate", url, path]);
    },
  }),
);
const state = new Map();
const caches = {
  open: async () => ({
    match: async (key) => state.get(key)?.clone(),
    put: async (key, value) => state.set(key, value),
  }),
};
function instance() {
  const events = {};
  const self = {
    addEventListener: (key, cb) => (events[key] = cb),
    clients: { matchAll: async () => windows },
    registration: { scope: "https://example.test/pwa/", showNotification() {} },
    navigator: { setAppBadge: (n) => badges.push(n) },
  };
  vm.runInNewContext(code, { self, URL, Response, caches });
  return async (key) => {
    let job;
    events[key]({
      data: { json: () => ({ type: "wake", kind: "sudo" }) },
      notification: { close() {} },
      waitUntil: (p) => (job = p),
    });
    await job;
  };
}
await instance()("push");
const restarted = instance();
await restarted("push");
await restarted("notificationclick");
console.log("N03 badge sequence with worker restart", badges);
console.log("N04 notification click with docs before app", actions);
