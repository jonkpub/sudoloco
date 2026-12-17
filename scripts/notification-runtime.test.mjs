import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = (name) =>
  readFileSync(
    new URL("../crates/app/web/" + name + ".js", import.meta.url),
    "utf8",
  );
const events = {};
function app(overrides = {}) {
  const items = new Map();
  const ctx = {
    atob,
    btoa,
    Headers,
    URL,
    Notification: { permission: "granted" },
    PushManager: class {},
    navigator: {},
    localStorage: {
      getItem: (k) => items.get(k),
      setItem: (k, v) => items.set(k, v),
      removeItem: (k) => items.delete(k),
    },
    document: { addEventListener: (k, cb) => (events[k] = cb) },
    queueMicrotask,
    clearTimeout,
    setTimeout,
    ...overrides,
  };
  ctx.window = ctx;
  vm.runInNewContext(source("bridge"), ctx);
  return ctx;
}
const subscription = {
  endpoint: "https://push.example/test",
  toJSON: () => ({
    endpoint: subscription.endpoint,
    keys: { auth: "abc", p256dh: "test" },
  }),
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("registration failure and pending readiness are bounded, explicit retry succeeds", async () => {
  let registrations = 0;
  const serviceWorker = {
    ready: new Promise(() => {}),
    getRegistration: async () => undefined,
    register: async () => {
      registrations++;
      throw Error("failed");
    },
  };
  const { stBridge: b } = app({
    navigator: { serviceWorker },
    setTimeout: (fn) => setTimeout(fn, 5),
    fetch: async () => Response.json({ public_key: "AQ==" }),
  });
  b.setPhoneToken("test");
  await assert.rejects(b.pushSubscribe(), /Retry/);
  assert.equal(registrations, 1);
  serviceWorker.getRegistration = async () => ({});
  await assert.rejects(b.pushSubscribe(), /Retry/);
  serviceWorker.ready = Promise.resolve({
    pushManager: { getSubscription: async () => subscription },
  });
  assert.equal(await b.pushSubscribe(), "endpoint push.example");
});

test("push status restores for an opted-in host, resets on revocation and does not enroll a second host", async () => {
  let posts = 0;
  const ctx = app({
    navigator: {
      serviceWorker: {
        ready: Promise.resolve({
          pushManager: { getSubscription: async () => subscription },
        }),
      },
    },
    fetch: async (path) => {
      if (path.endsWith("subscribe")) posts++;
      return Response.json({ public_key: "AQ==" });
    },
  });
  const b = ctx.stBridge;
  await b.rememberHost("one", "one", "synthetic", "test", "example.test");
  b.setPhoneToken("one");
  await b.pushSubscribe();
  const results = [];
  b.watchPush((value) => results.push(value));
  await settle();
  assert.deepEqual(results, [true]);
  ctx.Notification.permission = "denied";
  await events.visibilitychange();
  assert.equal(results.at(-1), false);
  ctx.Notification.permission = "granted";
  await b.rememberHost("two", "two", "synthetic", "test", "example.test");
  b.setPhoneToken("two");
  await settle();
  assert.equal(results.at(-1), false);
  assert.equal(posts, 2);
});

test("badge snapshots survive restart and notification clicks preserve open drafts", async () => {
  const badges = [],
    actions = [],
    review = [],
    stored = new Map();
  const scope = "https://example.test/pwa/";
  const windows = [
    "https://example.test/docs",
    "https://example.test/pwa/other",
    scope + "index.html#draft",
  ].map((url) => ({
    url,
    postMessage(data) { if (data.type === "review-wake") review.push(data.id); },
    focus: () => actions.push(url),
    navigate: () => assert.fail("reloaded draft"),
  }));
  function start() {
    const listeners = {};
    const self = {
      addEventListener: (k, fn) => (listeners[k] = fn),
      registration: { scope, showNotification() {} },
      navigator: {
        setAppBadge: (n) => badges.push(n),
        clearAppBadge: () => badges.push(0),
      },
      clients: {
        matchAll: async () => windows,
        openWindow: (url) => actions.push(url),
      },
    };
    const caches = {
      open: async () => ({
        match: async (k) => stored.get(k)?.clone(),
        put: async (k, v) => stored.set(k, v),
      }),
    };
    vm.runInNewContext(source("sw"), { self, URL, Response, caches });
    return (key, data = { json: () => ({ type: "wake" }) }) =>
      new Promise((resolve, reject) => {
        listeners[key]({
          data,
          notification: { data: data.route, close() {} },
          waitUntil: (p) => p.then(resolve, reject),
        });
      });
  }
  await start()("push");
  const send = start();
  await send("push");
  await send("message", { type: "badge", count: 1 });
  await start()("push");
  await send("message", { type: "badge", count: 0 });
  assert.deepEqual(badges, [1, 2, 1, 2, 0]);
  await send("notificationclick");
  const route = {kind:"sudo",id:"req-123"};
  await send("notificationclick", { route });
  assert.deepEqual(review, ["", "req-123"]);
  windows.pop();
  await send("notificationclick");
  await send("notificationclick", { route });
  await send("notificationclick", { route: {kind:"sudo",id:"bad#input"} });
  assert.deepEqual(actions, [scope + "index.html#draft", scope + "index.html#draft",
    scope, scope + "#review/req-123", scope]);
});

test("a failing native QR detector falls back once and releases the camera", async () => {
  let native = 0,
    js = 0,
    stopped = 0;
  const ctx = app({
    document: {
      body: { appendChild() {} },
      createElement: () => ({
        style: {},
        append() {},
        remove() {},
        videoWidth: 8,
        videoHeight: 8,
        play: async () => {},
        getContext: () => ({
          drawImage() {},
          getImageData: () => ({ data: [] }),
        }),
      }),
    },
    navigator: {
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () => [
            {
              stop() {
                stopped++;
              },
            },
          ],
        }),
      },
    },
    BarcodeDetector: class {
      async detect() {
        native++;
        throw Error("bad frame");
      }
    },
    jsQR() {
      js++;
      return { data: "sample" };
    },
    requestAnimationFrame: queueMicrotask,
    setTimeout: queueMicrotask,
  });
  assert.equal(await ctx.stBridge.scanQrCode(), "sample");
  assert.deepEqual([native, js, stopped], [3, 1, 1]);
  delete ctx.jsQR;
  await assert.rejects(ctx.stBridge.scanQrCode(), /paste the pairing URL/);
  assert.equal(stopped, 2);
});

test("wake waits for unlock and ignores malformed IDs", async () => {
  let send;
  const seen = [];
  const { stBridge } = app({
    navigator: { serviceWorker: { addEventListener(_, cb) { send = id => cb({data:{type:"review-wake",id}}); } } },
    location: {hash:""},
  });
  send("before");
  send("#malformed");
  stBridge.watchWake(id => seen.push(id));
  await settle();
  send("after");
  assert.deepEqual(seen, ["before","after"]);
  const cold = app({ location: { hash:"#review/cold" } });
  cold.stBridge.watchWake(id => seen.push(id));
  await settle();
  assert.deepEqual(seen, ["before","after","cold"]);
});

test("forget checks the active profile, honors cancel and retains the other host", async () => {
  let ok = false, alerts = 0, reloads = 0;
  const drafts = new Map([["sl.policy.one","one"],["sl.policy.two","two"]]);
  const { stBridge:b, localStorage:db } = app({
    document: {documentElement:{classList:{add(){}}}},
    sessionStorage: {removeItem:k => drafts.delete(k)},
    confirm:() => ok, alert:() => alerts++, location:{reload:()=>reloads++},
  });
  await b.rememberHost("one","First","first-seed");
  await b.rememberHost("two","Second","second-seed");
  db.setItem("sl.feed.marks.v1",JSON.stringify({"3:one:x":1,"3:two:x":1}));
  await b.forgetHost("one");
  await b.forgetHost("two");
  assert.deepEqual([alerts,reloads],[1,0]);
  assert.equal(b.deviceSeed("two"),"second-seed");
  ok = true;
  await b.forgetHost("two");
  assert.throws(() => b.deviceSeed("two"));
  assert.equal(b.deviceSeed("one"),"first-seed");
  assert.deepEqual([...drafts.keys()], ["sl.policy.one"]);
  assert.deepEqual(JSON.parse(db.getItem("sl.feed.marks.v1")), {"3:one:x":1});
  await b.forgetHost("one");
  assert.equal(b.pairedHosts(),"[]");
  assert.equal(reloads,2);
});

test("App Lock keeps other profiles encrypted through forget, reload and final removal", async () => {
  const controls = new Map();
  const element = id => {
    if (!controls.has(id)) controls.set(id, {
      showModal() { this.open = true; },
      close() { this.open = false; this.onclose?.(); },
    });
    return controls.get(id);
  };
  let alerts = 0;
  const shared = {
    crypto, TextEncoder, TextDecoder,
    matchMedia: () => ({addEventListener(){}}), addEventListener(){},
    document: {
      documentElement: {classList:{add(){}},dataset:{}},
      querySelector: element, getElementById: element, addEventListener(){},
    },
    navigator: { credentials: {
      get: async () => ({getClientExtensionResults: () => ({prf:{results:{first:new Uint8Array(32)}}})}),
    } },
    location: {reload(){}}, confirm: () => true, alert: () => alerts++,
  };
  const {stBridge:before, localStorage} = app(shared);
  await before.rememberHost("a","First","first-seed","AQ==","example.test");
  await before.rememberHost("b","Second","second-seed","AQ==","example.test");
  before.lockSettings();
  await element("verify").onclick();
  await element("verify").onclick();
  assert.equal(before.lockEnabled(), true);
  async function reopen(node) {
    const {stBridge:b} = app({...shared, localStorage});
    assert.throws(() => b.pairedHosts(), /locked/);
    await b.forgetHost(node);
    assert.throws(() => b.pairedHosts(), /locked/);
    let ready = false;
    b.startProtected(() => { ready = true; });
    await element("verify").onclick();
    assert.equal(ready, true);
    return b;
  }
  const b = await reopen("b");
  await b.forgetHost("b");
  assert.equal(b.lockEnabled(),true);
  assert.doesNotMatch(localStorage.getItem("sudoloco.devices.v1"),/seed/);
  const a = await reopen("a");
  assert.throws(() => a.deviceSeed("b"));
  assert.equal(a.deviceSeed("a"),"first-seed");
  await a.forgetHost("a");
  assert.equal(a.lockEnabled(),false);
  assert.equal(a.pairedHosts(),"[]");
  assert.equal(alerts,2);
});
