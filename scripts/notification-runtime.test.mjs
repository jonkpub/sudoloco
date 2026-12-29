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
  const { locoBridge: b } = app({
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
  const b = ctx.locoBridge;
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

test("successful push subscription shows welcome and next-steps onboarding notifications", async () => {
  const shown = [];
  const registration = {
    pushManager: { getSubscription: async () => subscription },
    async showNotification(title, options) {
      shown.push({ title, options });
    },
  };
  const ctx = app({
    navigator: { serviceWorker: { ready: Promise.resolve(registration) } },
    fetch: async () => Response.json({ public_key: "AQ==" }),
  });
  ctx.locoBridge.setPhoneToken("private-phone-token");
  assert.equal(await ctx.locoBridge.pushSubscribe(), "endpoint push.example");
  assert.equal(shown.length, 2);
  assert.match(shown[0].title, /Welcome to SudoLoco — alerts are live!/);
  assert.match(
    shown[1].options.body,
    /Run a harmless sudo command or check Activity to test approvals/,
  );
  assert.notEqual(shown[0].options.tag, shown[1].options.tag);
  const serialized = JSON.stringify(shown);
  assert.doesNotMatch(serialized, /private-phone-token/);
  assert.doesNotMatch(serialized, /push\.example/);
});

test("onboarding notification errors do not break subscribe and failures stay silent", async () => {
  let attempted = 0;
  const registration = {
    pushManager: { getSubscription: async () => subscription },
    async showNotification() {
      attempted++;
      throw Error("blocked");
    },
  };
  const ctx = app({
    navigator: { serviceWorker: { ready: Promise.resolve(registration) } },
    fetch: async () => Response.json({ public_key: "AQ==" }),
  });
  ctx.locoBridge.setPhoneToken("test");
  assert.equal(await ctx.locoBridge.pushSubscribe(), "endpoint push.example");
  assert.equal(attempted, 2);

  let failedShown = 0;
  const failed = app({
    navigator: {
      serviceWorker: {
        ready: Promise.resolve({
          pushManager: { getSubscription: async () => subscription },
          async showNotification() {
            failedShown++;
          },
        }),
      },
    },
    fetch: async (path) =>
      path.endsWith("vapid")
        ? Response.json({ public_key: "AQ==" })
        : new Response("", { status: 503 }),
  });
  failed.locoBridge.setPhoneToken("test");
  await assert.rejects(failed.locoBridge.pushSubscribe(), /503/);
  assert.equal(failedShown, 0);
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
    scope + "?app=1", scope + "#review/req-123", scope + "?app=1"]);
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
  assert.equal(await ctx.locoBridge.scanQrCode(), "sample");
  assert.deepEqual([native, js, stopped], [3, 1, 1]);
  delete ctx.jsQR;
  await assert.rejects(ctx.locoBridge.scanQrCode(), /paste the pairing URL/);
  assert.equal(stopped, 2);
});

test("QR scanner dismissal releases tracks then smoothly collapses and fades the overlay", async () => {
  let stopped = 0,
    removed = false,
    resolveAnimation;
  const animationDone = new Promise((resolve) => {
    resolveAnimation = resolve;
  });
  const created = [];
  class El {
    constructor(tag) {
      this.tagName = tag;
      this.style = {};
      this.children = [];
      created.push(this);
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = nodes;
    }
    get childElementCount() {
      return this.children.length;
    }
    getBoundingClientRect() {
      return { width: 0, left: 0, top: 0 };
    }
    async play() {}
    remove() {
      if (this === created[0]) removed = true;
    }
    animate(frames, options) {
      if (this === created[0]) this.anim = { frames, options };
      return {
        finished: this === created[0] ? animationDone : Promise.resolve(),
        cancel() {},
      };
    }
  }
  const ctx = app({
    document: { body: { appendChild() {} }, createElement: (tag) => new El(tag) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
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
        return [{ rawValue: "pairing-link" }];
      }
    },
    requestAnimationFrame: queueMicrotask,
  });
  const pending = ctx.locoBridge.scanQrCode();
  for (let i = 0; i < 8; i++) await settle();
  const overlay = created[0];
  assert.equal(stopped, 1);
  assert.equal(removed, false);
  assert.ok(overlay.anim);
  assert.equal(overlay.anim.frames[0].opacity, 1);
  assert.equal(overlay.anim.frames[1].opacity, 0);
  assert.match(overlay.anim.frames[1].transform, /translateY/);
  assert.match(overlay.anim.frames[1].transform, /scale/);
  assert.equal(overlay.style.transformOrigin, "center bottom");
  assert.ok(overlay.anim.options.duration > 0);
  assert.match(overlay.anim.options.easing, /cubic-bezier/);
  resolveAnimation();
  assert.equal(await pending, "pairing-link");
  assert.equal(removed, true);
});

test("QR scanner cancel and reduced-motion dismissal release the camera cleanly", async () => {
  async function scanner({ reduced, cancel }) {
    let stopped = 0,
      removed = false,
      animated = 0;
    const created = [];
    class El {
      constructor(tag) {
        this.tagName = tag;
        this.style = {};
        this.children = [];
        created.push(this);
      }
      append(...nodes) {
        this.children.push(...nodes);
      }
      replaceChildren(...nodes) {
        this.children = nodes;
      }
      get childElementCount() {
        return this.children.length;
      }
      getBoundingClientRect() {
        return { width: 0, left: 0, top: 0 };
      }
      async play() {}
      remove() {
        if (this === created[0]) removed = true;
      }
      animate() {
        animated++;
        return { finished: Promise.resolve(), cancel() {} };
      }
    }
    const ctx = app({
      document: { body: { appendChild() {} }, createElement: (tag) => new El(tag) },
      matchMedia: () => ({ matches: reduced, addEventListener() {} }),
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
          return cancel ? [] : [{ rawValue: "pairing-link" }];
        }
      },
      requestAnimationFrame: queueMicrotask,
      setTimeout: (fn) => setTimeout(fn, 5),
    });
    const pending = ctx.locoBridge.scanQrCode();
    if (cancel) {
      for (let i = 0; i < 5; i++) await settle();
      const cancelBtn = created.find(
        (el) => el.tagName === "button" && /Cancel/i.test(el.textContent || "")
      );
      assert.ok(cancelBtn && typeof cancelBtn.onclick === "function");
      cancelBtn.onclick(); // Cancel Scan button
      await assert.rejects(pending, /Scan cancelled/);
    } else {
      assert.equal(await pending, "pairing-link");
    }
    return { stopped, removed, animated };
  }
  const reduced = await scanner({ reduced: true, cancel: false });
  assert.deepEqual(reduced, { stopped: 1, removed: true, animated: 0 });
  const cancelled = await scanner({ reduced: false, cancel: true });
  assert.equal(cancelled.stopped, 1);
  assert.equal(cancelled.removed, true);
  assert.ok(cancelled.animated >= 1);
});

test("wake waits for unlock and ignores malformed IDs", async () => {
  let send;
  const seen = [];
  const { locoBridge } = app({
    navigator: { serviceWorker: { addEventListener(_, cb) { send = id => cb({data:{type:"review-wake",id}}); } } },
    location: {hash:""},
  });
  send("before");
  send("#malformed");
  locoBridge.watchWake(id => seen.push(id));
  await settle();
  send("after");
  assert.deepEqual(seen, ["before","after"]);
  const cold = app({ location: { hash:"#review/cold" } });
  cold.locoBridge.watchWake(id => seen.push(id));
  await settle();
  assert.deepEqual(seen, ["before","after","cold"]);
});

test("forget checks the active profile, honors cancel and retains the other host", async () => {
  let ok = false, alerts = 0, reloads = 0;
  const drafts = new Map([["sl.policy.one","one"],["sl.policy.two","two"]]);
  const { locoBridge:b, localStorage:db } = app({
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
  const {locoBridge:before, localStorage} = app(shared);
  await before.rememberHost("a","First","first-seed","AQ==","example.test");
  await before.rememberHost("b","Second","second-seed","AQ==","example.test");
  before.lockSettings();
  await element("verify").onclick();
  await element("verify").onclick();
  assert.equal(before.lockEnabled(), true);
  async function reopen(node) {
    const {locoBridge:b} = app({...shared, localStorage});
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
