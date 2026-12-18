/**
 * Private single-enrollment proof. Only virtual test identities in a brand-new
 * context. Use --boundaries or --redirect-only for credential-free checks in both engines.
 * node scripts/mesh/checkphone.cjs [qr|paste|clipboard|network] [--machine]
 * paste sends a paste event to the secure field. clipboard taps Paste, then Connect.
 * Use only the separate preview coordinator. Never revoke all users or mutate a
 * workflow. Nothing from the page, auth exchange or local files is logged.
 */
"use strict";
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const siteRequire = createRequire(resolve(__dirname, "../../site/package.json"));
const { chromium, webkit } = siteRequire("playwright");
const { randomBytes, randomInt } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { execFileSync } = require("node:child_process");
const QRCode = siteRequire("qrcode");
const origin = (process.env.SUDOLOCO_MESH_URL || "").replace(/\/+$/, "");
const volumesOrigin = (process.env.SUDOLOCO_VOLUMES_URL || "").replace(/\/+$/, "");
if (!origin) {
  console.error("Set SUDOLOCO_MESH_URL to the preview coordinator origin");
  process.exit(2);
}
const entry = origin + "/app/",
  app = entry + "machine/";
const auth = origin + "/v1/passkeys/";
const args = process.argv.slice(2).filter((a) => a !== "--app" && a !== "--machine" && a !== "chromium");
const mode = (args[0] || "qr").replace(/^--/, "");
const viaMachine = process.argv.includes("--machine");
const result = {
  browser: "mobile Chromium",
  authenticator: "virtual CTAP2 platform",
  viaMachine,
  created: 0,
  assertions: 0,
  enroll: 0,
  logins: 0,
  errors: 0,
  network: [],
  requests: [],
  invites: 0,
};
let stage = "init",
  latestSession = "",
  ownerHost = "";
function need(ok, reason = "check failed") {
  if (!ok) throw Error(reason);
}

function resolveOwner() {
  const raw = execFileSync(
    "/usr/bin/plutil",
    ["-convert", "json", "-o", "-", homedir() + "/Library/LaunchAgents/dev.sudoloco.pair-machine.plist"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const hosts = JSON.parse(raw).ProgramArguments.filter((s) => /^[A-Za-z0-9.-]+\.ts\.net:8447$/.test(s));
  need(hosts.length === 1);
  return "https://" + hosts[0];
}

async function issueCode() {
  need(!result.invites && mode !== "network");
  const key = readFileSync(homedir() + "/.config/sudoloco/mesh-preview/preview.env", "utf8").match(
    /^MESH_OWNER=([A-Za-z0-9_\-]+)$/m,
  )?.[1];
  need(key);
  const response = await fetch(auth + "device-invite", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(14000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: "{}",
  });
  result.issueHTTP = response.status;
  need(response.ok);
  result.invites++;
  const code = (await response.json()).code;
  need(typeof code === "string" && /^(?:sl-device:)?[\w-]{43}$/.test(code));
  return code.startsWith("sl-device:") ? code : "sl-device:" + code;
}

// The only non-browser API call after issuing a code removes the ephemeral
// test credential itself, never the workspace. Probe GET verifies revocation.
async function sessionStatus(token, remove = false) {
  need(result.created === 1 && /^[\w-]{43}$/.test(token));
  const response = await fetch(remove ? auth + "remove" : origin + "/v1/nodes", {
    method: remove ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(14000),
    headers: {
      Authorization: "Passkey " + token,
      ...(remove ? { Origin: origin, "Content-Type": "application/json" } : {}),
    },
    ...(remove ? { body: "{}" } : {}),
  });
  if (!response.ok && remove) {
    const body = await response.json().catch(() => null);
    const error = body?.error;
    result.removeFailure =
      /^(Machine service unavailable( \(\d{3}\))?|Coordinator unavailable|Passkey authentication required|Session ended)$/.test(
        error,
      )
        ? error
        : "unavailable";
  } else await response.body?.cancel();
  return response.status;
}

async function monitor(page, context) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  cdp.on("WebAuthn.credentialAdded", ({ credential }) => {
    result.created++;
    result.resident = credential.isResidentCredential;
    result.correctRP = credential.rpId === new URL(origin).hostname;
  });
  cdp.on("WebAuthn.credentialAsserted", () => result.assertions++);
  page.on("pageerror", () => result.errors++);
  page.on("crash", () => (result.rendererCrashed = true));
  page.on("console", (msg) => {
    if (msg.type() === "error")
      (result.frontend ??= []).push(
        [
          "panic",
          "unreachable",
          "out of memory",
          "detached",
          "WebAssembly",
          "terminated",
          "Error",
          "wasm",
          "Page crashed",
        ].find((t) => msg.text().toLowerCase().includes(t.toLowerCase())) || "other",
      );
  });
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) {
      const path = new URL(f.url()).pathname;
      (result.views ??= []).push(
        path === "/app/" ? "activity" : path === "/app/machine/" ? "machine" : "other",
      );
    }
  });
  page.on("dialog", (d) => {
    result.unexpectedDialog = true;
    d.dismiss().catch(() => {});
  });
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin !== origin || !url.pathname.startsWith("/v1/") || result.created !== 1) return;
    const header = req.headers().authorization;
    if (/^Passkey [\w-]{43}$/.test(header)) latestSession = header.slice(8);
  });
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (ownerHost && url.origin === ownerHost) result.network.push([res.request().method(), res.status()]);
    if (url.origin !== origin || !url.pathname.startsWith("/v1/")) return;
    const part = url.pathname.split("/").at(-1);
    const label = [
      "challenge",
      "enroll",
      "login",
      "logout",
      "machine",
      "nodes",
      "workflows",
      "remove",
    ].includes(part)
      ? part
      : "other";
    result.requests.push([label, res.status()]);
    if (label === "machine" && !res.ok()) {
      res
        .json()
        .then((body) => {
          const e = String(body?.error || "");
          result.machineFailure =
            /^(?:Machine [a-zA-Z ]{2,48}|Session ended|Passkey authentication required|Origin mismatch|Machine service unavailable \(\d{3}\))$/.test(
              e,
            )
              ? e
              : "machine unavailable";
        })
        .catch(() => {
          result.machineFailure = "non-JSON failure";
        });
    }
    if (res.url() === auth + "enroll" && res.ok()) result.enroll++;
    if (res.url() === auth + "login" && res.ok()) result.logins++;
  });
  page.on("requestfailed", (req) => {
    if (ownerHost && new URL(req.url()).origin === ownerHost) result.ownerFailed = true;
  });
  await page.route("**/v1/**", (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (
      req.method() !== "GET" &&
      !(
        url.origin === origin &&
        /^\/v1\/passkeys\/(challenge|enroll|login|logout|machine)$/.test(url.pathname) &&
        req.method() === "POST"
      )
    ) {
      result.unexpectedWrite = true;
      return route.abort();
    }
    return route.continue();
  });
  return async () => {
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
  };
}

async function appLoaded(page) {
  await page.waitForFunction(
    () => !!globalThis.locoWasm && !!document.querySelector("canvas[data-rune-canvas]"),
    null,
    { timeout: 60000 },
  );
  need(new URL(page.url()).origin === origin);
  need(
    await page.evaluate(
      () =>
        typeof globalThis.locoBridge?.ownerAvailable === "function" &&
        window.isSecureContext &&
        !document.querySelector("[data-rune-error],#code"),
    ),
  );
}

// Use the Rune accessibility mirror to find the drawn controls but pass actual
// touch events through the canvas. No direct click or state overrides.
const rune = (page) => page.locator("[data-rune-a11y]");
const sheet = (page) => rune(page).locator("#pair-sheet-sheet");
const button = (page, name) => rune(page).getByRole("button", { name, exact: true });
async function tapControl(page, locator) {
  await locator.waitFor({ state: "visible" });
  for (let pass = 0; !(await sheet(page).isVisible()) && pass < 12; pass++) {
    const box = await locator.boundingBox();
    if (box && box.y > 72 && box.y + box.height < 780) break;
    await page.mouse.move(180, 580);
    await page.mouse.wheel(0, box?.y < 72 ? -230 : 240);
    await page.waitForTimeout(210);
  }
  await locator.evaluate(
    (node) =>
      new Promise((resolve, reject) => {
        let last = "",
          stable = 0;
        const end = performance.now() + 5000;
        function tick() {
          const r = node.getBoundingClientRect();
          const current = [r.left, r.top, r.width, r.height].map(Math.round).join("/");
          const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          stable = last === current && target?.matches("canvas[data-rune-canvas]") ? stable + 1 : 0;
          if (stable >= 3) return resolve();
          if (performance.now() > end) return reject(Error("Unreachable Rune target"));
          last = current;
          requestAnimationFrame(tick);
        }
        tick();
      }),
  );
  const r = await locator.boundingBox();
  await page.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2);
}

async function pasteCode(page, code) {
  await tapControl(page, sheet(page).getByRole("textbox"));
  await page.waitForFunction(() => document.activeElement?.matches("input[type=password]"));
  const accepted = await page.evaluate((text) => {
    const input = document.activeElement,
      transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
    if (event.clipboardData?.getData("text/plain") !== text)
      Object.defineProperty(event, "clipboardData", { value: transfer });
    input.dispatchEvent(event);
    return (
      event.defaultPrevented &&
      !input.value &&
      !document.querySelector("[data-rune-a11y]").textContent.includes(text)
    );
  }, code);
  need(accepted, "changed paste handler");
  await tapControl(page, button(page, "Connect"));
}

// Confine the synthetic invitation to this context. Never read or overwrite
// the user's system clipboard. Paste must fill the field without enrolling.
async function pasteButton(page, code) {
  const reads = await page.evaluateHandle((text) => {
    const state = { count: 0, active: false };
    Object.defineProperty(navigator.clipboard, "readText", {
      configurable: true,
      value: async () => {
        state.count++;
        state.active = navigator.userActivation.isActive;
        return text;
      },
    });
    return state;
  }, code);
  await tapControl(page, button(page, "Paste"));
  await button(page, "Connect").waitFor({ state: "visible" });
  need(await reads.evaluate((state) => state.count === 1 && state.active));
  await reads.dispose();
  need(
    await page.evaluate((text) => {
      delete navigator.clipboard.readText;
      return !document.querySelector("[data-rune-a11y]").textContent.includes(text);
    }, code),
  );
  need(!result.created && !result.enroll && !(await button(page, "Create passkey").isVisible()));
  result.pasteRequiresConnect = true;
  await tapControl(page, button(page, "Connect"));
}

// Only the camera source is synthetic. The shipped video element, card
// animation, QR decoder and enrollment path run unchanged.
async function showCode(page, code, report) {
  const { modules } = QRCode.create(code, { errorCorrectionLevel: "M" });
  await page.evaluate(
    ({ size, bits }) => {
      const camera = document.createElement("canvas");
      camera.width = camera.height = (size + 10) * 12;
      const context = camera.getContext("2d");
      function render() {
        context.fillStyle = "white";
        context.fillRect(0, 0, camera.width, camera.height);
        context.fillStyle = "black";
        for (let i = 0; i < bits.length; i++)
          if (bits[i]) context.fillRect((5 + (i % size)) * 12, (5 + Math.floor(i / size)) * 12, 12, 12);
      }
      render();
      const media = navigator.mediaDevices;
      Object.defineProperty(media, "getUserMedia", {
        configurable: true,
        value: async (request) => {
          if (request.video?.facingMode !== "environment" || request.audio)
            throw Error("Camera request changed");
          const stream = camera.captureStream(12);
          const timer = setInterval(
            () => (stream.getVideoTracks()[0]?.readyState === "live" ? render() : clearInterval(timer)),
            80,
          );
          return stream;
        },
      });
    },
    { size: modules.size, bits: Array.from(modules.data) },
  );
  const before = Date.now();
  await tapControl(page, button(page, "Pair via QR Code"));
  await page.waitForFunction(
    () => document.querySelector("video")?.parentElement.querySelectorAll("[aria-hidden] > div").length === 2,
  );
  const motion = await page.evaluate(() => {
    const video = document.querySelector("video");
    const cards = [...video.parentElement.querySelectorAll("[aria-hidden] > div")];
    const animated = cards.every(
      (card) =>
        card.querySelectorAll("svg").length === 2 &&
        card.getAnimations().some((animation) => {
          const keys = animation.effect.getKeyframes();
          return (
            keys.length >= 5 &&
            keys.some((k) => k.transform?.includes("rotateX")) &&
            keys.at(-1).transform === "none"
          );
        }),
    );
    return {
      twoCards: cards.length === 2,
      animated,
      videoReveal: video.getAnimations().some((a) => a.effect.getKeyframes().some((k) => k.opacity === "0")),
    };
  });
  Object.assign(report, motion);
  need(motion.twoCards && motion.animated && motion.videoReveal, "changed card reveal");
  return before;
}

async function cancelScan(page, report) {
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    const ctx = canvas.getContext("2d");
    ctx.fillRect(0, 0, 320, 320);
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const stream = canvas.captureStream(10);
        ctx.fillRect(0, 0, 320, 320);
        return stream;
      },
    });
  });
  await tapControl(page, button(page, "Pair via QR Code"));
  await page.waitForFunction(() => document.querySelector("video")?.srcObject?.active);
  const track = await page.evaluateHandle(() => document.querySelector("video").srcObject.getVideoTracks()[0]);
  report.reducedMotion = await page.evaluate(() => {
    const video = document.querySelector("video");
    return (
      matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !video.getAnimations().length &&
      !video.parentElement.querySelector("[aria-hidden] > div")
    );
  });
  need(report.reducedMotion, "changed reduced motion");
  await page.getByRole("button", { name: "Cancel Scan" }).tap();
  await page.locator("video").waitFor({ state: "detached" });
  await sheet(page).waitFor({ state: "visible" });
  report.cameraStopped = await track.evaluate((t) => t.readyState === "ended");
  await track.dispose();
  need(report.cameraStopped, "changed camera cleanup");
}

async function ready(page) {
  await page.locator(".xterm-helper-textarea,#problem:not([hidden])").first().waitFor({ state: "attached" });
  need(!(await page.locator("#problem").isVisible()), "machine could not connect");
  await page.locator(".xterm-helper-textarea").waitFor({ state: "attached" });
  await page.locator("#files-tab").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Online");
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent.includes("#"));
  need(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    "mobile overflow",
  );
  return page.locator("#boot").textContent();
}

async function shell(page, command) {
  await page.locator('[data-key="keyboard"]').tap();
  await page.waitForFunction(() => document.activeElement.classList.contains("xterm-helper-textarea"));
  await page.keyboard.insertText(command);
  await page.locator('[data-key="enter"]').tap();
}

async function openResult(page, filename, expected) {
  await page.locator("#files-tab").tap();
  const entry = page.getByRole("button", { name: filename, exact: true });
  await entry.tap();
  await page.waitForFunction(
    (text) => document.querySelector("#content")?.textContent.trim() === text,
    expected,
  );
}

async function pair(page) {
  stage = "Rune pairing";
  await tapControl(page, button(page, viaMachine ? "Open machine" : "Pair this app"));
  await sheet(page).waitFor({ state: "visible" });
  await button(page, "Pair via QR Code").waitFor({ state: "visible" });
  await button(page, "Paste").waitFor({ state: "visible" });
  result.sheet = true;
  if (mode === "network") {
    stage = "network";
    await tapControl(page, button(page, "Pair on this network"));
  } else {
    stage = "invitation";
    const code = await issueCode();
    stage = mode;
    if (mode === "qr") await showCode(page, code, result);
    else if (mode === "clipboard") await pasteButton(page, code);
    else await pasteCode(page, code);
  }
  stage = "consent";
  await button(page, "Create passkey").waitFor({ state: "visible" });
  need(!result.created && !result.enroll);
  result.explicitConsent = true;
  stage = "enroll";
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url() === auth + "login", { timeout: 30000 }),
    tapControl(page, button(page, "Create passkey")),
  ]);
  need(
    response.ok() &&
      result.created === 1 &&
      result.enroll === 1 &&
      result.correctRP &&
      result.resident &&
      result.assertions >= 1,
  );
  if (mode === "network") need(result.network.some(([m, s]) => m === "POST" && s >= 200 && s < 300));
  stage = "machine navigation";
  if (!viaMachine) {
    await sheet(page).waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      document.querySelector("[data-rune-a11y]")?.textContent.includes("Agent work"),
    );
    await tapControl(page, button(page, "Open machine"));
  }
  await page.waitForURL(app, { waitUntil: "domcontentloaded", timeout: 30000 });
}

async function machine(page) {
  stage = "terminal";
  const boot = await ready(page),
    id = await page.locator("#machine").textContent();
  need(id && boot && boot !== "Temporary");
  result.terminal = true;
  const filename = "one-" + randomBytes(4).toString("hex") + ".txt";
  const number = randomInt(10000, 99999),
    value = "guest-" + (number + 1);
  stage = "shell write";
  await shell(
    page,
    "echo guest-$((" + number + "+1)) > ~/Desktop/" + filename + " && cat ~/Desktop/" + filename,
  );
  await page.waitForFunction((s) => document.querySelector(".xterm-rows")?.textContent.includes(s), value);
  stage = "Files read";
  await openResult(page, filename, value);
  result.files = true;
  stage = "workspace reload";
  await page.reload({ waitUntil: "domcontentloaded" });
  const restored = await ready(page);
  result.sameBoot = boot === restored && id === (await page.locator("#machine").textContent());
  need(result.sameBoot);
  await openResult(page, filename, value);
  result.reread = true;
  stage = "Activity return";
  await Promise.all([page.waitForURL(entry, { waitUntil: "domcontentloaded" }), page.locator("#tasks").tap()]);
  stage = "Activity restored";
  await appLoaded(page);
}

async function signIn(page) {
  const count = result.assertions;
  const [login] = await Promise.all([
    page.waitForResponse((r) => r.url() === auth + "login"),
    tapControl(page, button(page, "Review with passkey")),
  ]);
  need(login.ok() && result.assertions > count && result.created === 1 && result.enroll === 1);
  await page.waitForFunction(() =>
    document.querySelector("[data-rune-a11y]")?.textContent.includes("Agent work"),
  );
}

async function logout(page) {
  stage = "Activity session";
  const agent = rune(page)
    .getByRole("button", { name: /Agent work/ })
    .first();
  await agent.waitFor({ state: "visible" });
  result.oneLogin = result.logins === 1 && result.enroll === 1 && result.assertions === 1;
  need(result.oneLogin);
  if (!(await button(page, "Disconnect").isVisible())) await tapControl(page, agent);
  stage = "Disconnect";
  const old = latestSession;
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === auth + "logout"),
    tapControl(page, button(page, "Disconnect")),
  ]);
  need(response.ok());
  stage = "session denied";
  result.loggedOutHTTP = await sessionStatus(old);
  need([401, 403].includes(result.loggedOutHTTP));
  latestSession = "";
  stage = "same passkey";
  await signIn(page);
  need(!!latestSession && latestSession !== old);
  result.samePasskey = true;
}

async function cleanup() {
  if (result.created !== 1 || !latestSession) return;
  result.removedHTTP = await sessionStatus(latestSession, true);
  result.removedDeniedHTTP = await sessionStatus(latestSession);
  latestSession = "";
}
// No owner credentials or phone invitations for these two-engine checks.
async function noGrant(name, engine) {
  const proof = { engine: name, mode };
  const browser = await engine.launch(name === "chromium" ? { channel: "chromium" } : {});
  try {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    let touchedAuth = false;
    page.on("request", (req) => {
      if (/^\/v[12]\//.test(new URL(req.url()).pathname)) touchedAuth = true;
    });
    page.on("pageerror", () => (proof.clientError = true));
    page.setDefaultTimeout(20000);
    if (mode === "redirect-only" && !volumesOrigin) throw Error("Set SUDOLOCO_VOLUMES_URL to the volumes preview origin");
    await page.goto(
      mode === "redirect-only" ? (volumesOrigin || "") + "/machine/" : entry,
      { waitUntil: "commit" },
    );
    await page.waitForURL((u) => u.origin === origin && u.pathname === "/app/", {
      waitUntil: "domcontentloaded",
    });
    await appLoaded(page);
    if (mode === "boundaries") await tapControl(page, button(page, "Pair this app"));
    await sheet(page).waitFor({ state: "visible" });
    proof.runeSheet = true;
    if (mode === "boundaries") {
      await cancelScan(page, proof);
      await pasteCode(page, "invalid-synthetic-code");
      await rune(page)
        .getByText(/Invalid invitation/)
        .first()
        .waitFor();
      proof.invalidRejected = true;
    }
    need(!touchedAuth && !proof.clientError);
    proof.passed = true;
  } finally {
    await browser.close();
  }
  return proof;
}

async function main() {
  if (["redirect-only", "boundaries"].includes(mode)) {
    delete result.browser;
    delete result.authenticator;
    result.proofs = [];
    for (const [name, engine] of Object.entries({ webkit, chromium }))
      result.proofs.push(await noGrant(name, engine));
    result.passed = true;
    return;
  }
  need(args.length <= 1 && ["qr", "paste", "clipboard", "network"].includes(mode));
  result.mode = mode;
  if (mode === "network") ownerHost = resolveOwner();
  // The headless shell can crash when the PWA calls BadgeService on return to Activity.
  const browser = await chromium.launch({ channel: "chromium" });
  let teardown, timeout;
  try {
    timeout = setTimeout(() => browser.close().catch(() => {}), 160000);
    stage = "virtual platform";
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    if (mode === "network") {
      await ctx.grantPermissions(["local-network-access"], { origin });
      result.localNetworkPermission = true;
    }
    const page = await ctx.newPage();
    page.setDefaultTimeout(22000);
    teardown = await monitor(page, ctx);
    stage = "open";
    const link = entry + (ownerHost ? "#owner=" + new URL(ownerHost).host : "");
    await page.goto(link, { waitUntil: "domcontentloaded", timeout: 45000 });
    await appLoaded(page);
    await pair(page);
    await machine(page);
    await logout(page);
    need(
      result.created === 1 &&
        result.enroll === 1 &&
        !result.errors &&
        !result.unexpectedWrite &&
        !result.unexpectedDialog,
    );
    stage = "remove synthetic enrollment";
    await cleanup();
    need(result.removedHTTP === 200 && [401, 403].includes(result.removedDeniedHTTP));
    result.passed = true;
  } finally {
    if (!result.removedHTTP && latestSession)
      try {
        await cleanup();
      } catch {
        result.cleanupError = true;
      }
    clearTimeout(timeout);
    if (teardown) await teardown().catch(() => {});
    await browser.close();
  }
}
main()
  .catch((error) => {
    result.passed = false;
    result.stage = stage;
    result.timeout = error?.name === "TimeoutError";
    process.exitCode = 1;
  })
  .finally(() => console.log(JSON.stringify(result)));
