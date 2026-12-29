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
      SUDOLOCO_DATA_DIR: profile,
      SUDOLOCO_GUI_CONFIRM: "1",
      SUDOLOCO_HOSTNAME: "Mac Fixture",
      SUDOLOCO_RP_ID: domain,
      SUDOLOCO_SOCKET: profile + "/pam.sock",
      SUDOLOCO_AGENT_SOCKET: profile + "/agent.sock",
      SUDOLOCO_WORKER_URL: "",
      SUDOLOCO_NOTIFICATIONS_ONLY: "1",
    });
    const daemon = path.join(bin, "loco");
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
    agent = spawn(path.join(bin, "sudoloco-agent"), [], {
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
      reducedMotion: "reduce",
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
      () => window.locoWasm && !document.querySelector("#status"),
    );
    await sleep(2400);
    const shot = async (name) => {
      if (process.env.KEEP_TEST_PROFILE)
        await page.screenshot({ path: profile + "/" + name + ".png" });
    };
    if (process.env.KEEP_TEST_PROFILE) console.log(profile);
    await shot("before");
    const tapButton = async (name) => {
      // Rune mirrors the canvas controls into its accessibility tree.
      const mirror = page.locator("[data-rune-a11y]");
      // Live Peek also has a shortcut in the welcome feed. Use the header.
      const button = name === "Live Peek"
        ? mirror.locator('button[aria-label="Live Peek"]')
        : mirror.getByRole("button", { name, exact: true });
      await button.waitFor({ state: "visible", timeout: 15000 });
      const box = await button.boundingBox();
      assert(box && box.width > 1 && box.height > 1, `Missing ${name} bounds`);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    };
    await tapButton("Create passkey");

    // Compare the phone's independently computed code with the daemon's
    // pending request. Only this disposable profile gets a GUI decision.
    const request = path.join(profile, "pending_pair.json");
    for (let i = 0; i < 150 && !fs.existsSync(request); i++) await sleep(100);
    assert(fs.existsSync(request), "No host confirmation request");
    const { fingerprint } = JSON.parse(fs.readFileSync(request, "utf8"));
    assert(/^[0-9a-f]{64}$/.test(fingerprint), "Invalid host fingerprint");
    await page.waitForFunction((expected) => {
      const text = document.querySelector("[data-rune-a11y]")?.innerText || "";
      return text.includes("Compare with your computer") &&
        text.replace(/\s+/g, "").includes(expected);
    }, fingerprint, { timeout: 8000 });
    console.log("PASS: full phone and daemon fingerprints match before approval");
    assert.equal(status().paired_peers.length, 0);
    fs.writeFileSync(
      path.join(profile, "pending_pair_decision.json"),
      JSON.stringify({ fingerprint, approved: true }),
      { mode: 0o600, flag: "wx" },
    );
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
    await tapButton("Continue without alerts");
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
    fixture = require("node:net").createConnection(env.SUDOLOCO_AGENT_SOCKET);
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
      () => window.locoWasm && !document.querySelector("#status"),
    );
    await sleep(5500);
    await shot("reload");
    await tapButton("Live Peek");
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
