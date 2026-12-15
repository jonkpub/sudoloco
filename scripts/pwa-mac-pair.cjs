// Use a disposable host and virtual authenticator. No existing host tokens.
const { chromium } = require("playwright");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = process.env.EXE;
assert(
  exe && path.isAbsolute(exe),
  "Set EXE to the absolute path of the packaged SudoLoco executable",
);
const stop = async (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const done = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await done;
};
const profile = fs.mkdtempSync("/tmp/sudoloco-e2e-");
const env = {
  HOME: process.env.HOME,
  PATH: "/usr/bin:/bin",
  SUDOLOCO_PROFILE: profile,
};
const cmd = (...args) =>
  execFileSync(exe, args, { env, timeout: 10000 }).toString();
const status = () => JSON.parse(cmd("status"));
(async () => {
  let agent, fixture, browser, host;
  try {
    const domain = "phone.localhost";
    cmd("--configure", domain);
    // Use only the bundled executables and a synthetic input pipe. Never read the desktop.
    const bin = path.dirname(exe);
    Object.assign(env, {
      SUDO_TOUCH_DATA_DIR: profile,
      SUDO_TOUCH_HOSTNAME: "Mac Fixture",
      SUDO_TOUCH_RP_ID: domain,
      SUDO_TOUCH_SOCKET: profile + "/pam.sock",
      SUDO_TOUCH_AGENT_SOCKET: profile + "/agent.sock",
      SUDO_TOUCH_WORKER_URL: "",
      SUDOLOCO_NOTIFICATIONS_ONLY: "1",
    });
    const daemon = path.join(bin, "sudo-touchd");
    execFileSync(
      daemon,
      [
        "toggle",
        "--armed",
        "false",
        "--forward",
        "true",
        "--screenshots",
        "off",
      ],
      { env },
    );
    host = spawn(daemon, ["serve"], { env, stdio: "ignore" });

    for (let i = 0; i < 100 && !fs.existsSync(profile + "/agent.sock"); i++)
      await sleep(100);
    agent = spawn(path.join(bin, "sudo-touch-agent"), [], {
      env,
      stdio: ["pipe", "ignore", "ignore"],
    });
    const q = JSON.parse(cmd("qr"));
    const b64 = (s) => Buffer.from(s, "base64").toString("base64url");
    const fragment = new URLSearchParams({
      node: q.iroh_node_id,
      pub: b64(q.host_pubkey_b64),
      token: b64(q.pairing_token),
      rp: domain,
    });
    browser = await chromium.launch({ channel: "chromium" });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    await context.addInitScript(() =>
      Object.defineProperty(navigator, "standalone", { value: true }),
    );
    await context.addInitScript(() => {
      window.testBadges = [];
      Object.defineProperty(navigator, "setAppBadge", {
        value: async (n) => window.testBadges.push(n),
      });
    });
    const page = await context.newPage();
    const c = await context.newCDPSession(page);
    await c.send("WebAuthn.enable");
    await c.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        ctap2Version: "ctap2_1",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        hasPrf: true,
        automaticPresenceSimulation: true,
      },
    });
    page.on("pageerror", (e) => console.log("page error", e.name));

    await page
      .goto("http://" + domain + ":18765/#/pair?" + fragment)
      .catch(() => {
        throw Error("preview unavailable");
      });
    await page.waitForFunction(
      () => window.stWasm && !document.querySelector("#status"),
    );
    await sleep(2400);
    const shot = async (name) => {
      if (process.env.KEEP_TEST_PROFILE)
        await page.screenshot({ path: profile + "/" + name + ".png" });
    };
    if (process.env.KEEP_TEST_PROFILE) console.log(profile);
    await shot("before");
    await page.touchscreen.tap(195, 794);
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      if (i === 2) await shot("early");
      const s = status();
      if (s.paired_peers.length) {
        assert(s.paired_peers[0].webauthn_enrolled && !s.active_pairing);
        console.log("PASS: paired and enrolled");
        await sleep(3000);
        break;
      }
    }
    await shot("after");
    assert.equal(status().paired_peers.length, 1);
    await page.touchscreen.tap(195, 804);
    await sleep(2000);
    for (let i = 0; i < 5; i++) {
      agent.stdin.write(
        JSON.stringify({
          app: "Mac Fixture",
          summary: "Packaged Mac host",
          body: "PWA delivery " + i,
        }) + "\n",
      );
      await sleep(1400);
      if (await page.evaluate(() => window.testBadges.some((n) => n > 0)))
        break;
    }
    await shot("feed");
    assert(
      await page.evaluate(() => window.testBadges.some((n) => n > 0)),
      "No unread event received",
    );
    console.log(
      "PASS: Mac agent through daemon and encrypted relay to PWA unread badge",
    );
    // Remove the native agent before enabling window mode in the temporary profile.
    await stop(agent);
    cmd("toggle", "--screenshots", "window");
    fixture = require("node:net").createConnection(env.SUDO_TOUCH_AGENT_SOCKET);
    let pending = Buffer.alloc(0),
      streaming = false;
    fixture.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (
        pending.length >= 4 &&
        pending.length >= 4 + pending.readUInt32LE()
      ) {
        const end = 4 + pending.readUInt32LE();
        const message = JSON.parse(pending.subarray(4, end));
        pending = pending.subarray(end);
        if (message.type === "stream_start") streaming = true;
        if (message.type === "stream_stop") streaming = false;
      }
    });
    // The daemon reads control changes every two seconds.
    await sleep(3200);
    await page.reload();
    await page.waitForFunction(
      () => window.stWasm && !document.querySelector("#status"),
    );
    await sleep(5500);
    await shot("reload");
    await page.touchscreen.tap(353, 32);
    await sleep(1600);
    await shot("peek");

    for (let i = 0; i < 40 && !streaming; i++) await sleep(250);
    assert(streaming, "No Live Peek request");
    const data_b64 = await page.evaluate(() => {
      const el = document.createElement("canvas");
      el.width = 320;
      el.height = 180;
      const ctx = el.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(0, 0, 320, 180);
      return el.toDataURL("image/jpeg").split(",")[1];
    });
    for (let seq = 1; seq <= 15; seq++) {
      const body = Buffer.from(
        JSON.stringify({
          type: "stream_frame",
          seq,
          ts_us: seq * 200000,
          width: 320,
          height: 180,
          keyframe: true,
          codec: "jpeg",
          data_b64,
        }),
      );
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      fixture.write(Buffer.concat([header, body]));
      await sleep(200);
    }
    await shot("live");
    assert(
      await page.evaluate(() => {
        const el = document.querySelector("#voxl-canvas");
        return (
          el &&
          el.getContext("2d").getImageData(el.width >> 1, el.height >> 1, 1, 1)
            .data[1] > 240
        );
      }),
      "Generated green frame missing",
    );
    console.log("PASS: reconnect and Live Peek JPEG rendering");
  } finally {
    fixture?.destroy();
    await Promise.allSettled([browser?.close(), stop(agent), stop(host)]);
    if (!process.env.KEEP_TEST_PROFILE) fs.rmSync(profile, { recursive: true });
  }
})().catch((e) => {
  console.error(e.message.split("http")[0].split("Call log:")[0]);
  process.exitCode = 1;
});
