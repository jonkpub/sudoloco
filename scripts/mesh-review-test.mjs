// Test-only helper. Never load it into a distributed release. All traffic is
// limited to one isolated loopback Worker with disposable fixture credentials.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
const require = createRequire(new URL("../site/package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const qr = require("qrcode");
const port = Number(process.env.MESH_TEST_PORT || 8796);
assert(Number.isInteger(port) && port > 0 && port < 65536);
export const base = "http://localhost:" + port;
export const owner = process.env.MESH_OWNER;
assert(owner, "Use a throwaway local owner credential.");
export async function api(path, body, token = owner, status = 200) {
  const r = await fetch(base + "/v1/" + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(r.status, status, "Local fixture failed " + path);
  return r.json();
}

async function authenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      automaticPresenceSimulation: true,
      isUserVerified: true,
    },
  });
}

// WebKit has no CDP. For its optional bridge/network test, forward only the
// public credential API to a Chromium virtual authenticator at the same RP.
// This does not verify the physical iPhone credential picker or Face ID.
async function webkitAdapter(page, authPage) {
  await authPage.route(base + "/authenticator", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await authPage.goto(base + "/authenticator");
  await page.exposeBinding("testCredential", async ({ frame }, method, pk) => {
    assert.equal(new URL(frame.url()).origin, base);
    assert(["create", "get"].includes(method));
    return authPage.evaluate(
      async ({ method, pk }) => {
        pk.challenge = Uint8Array.from(pk.challenge);
        if (pk.user) pk.user.id = Uint8Array.from(pk.user.id);
        for (const entry of pk.allowCredentials ?? [])
          entry.id = Uint8Array.from(entry.id);
        const result = await navigator.credentials[method]({ publicKey: pk });
        const array = (buffer) => [...new Uint8Array(buffer)];
        const response = {};
        for (const field of [
          "clientDataJSON",
          "authenticatorData",
          "signature",
          "attestationObject",
        ]) {
          if (result.response[field])
            response[field] = array(result.response[field]);
        }
        return { rawId: array(result.rawId), response };
      },
      { method, pk },
    );
  });
  await page.addInitScript((origin) => {
    if (location.origin !== origin || top !== window) return;
    const call = async (method, pk) => {
      pk.challenge = [...new Uint8Array(pk.challenge)];
      if (pk.user) pk.user.id = [...new Uint8Array(pk.user.id)];
      for (const entry of pk.allowCredentials ?? [])
        entry.id = [...new Uint8Array(entry.id)];
      const result = await window.testCredential(method, pk);
      result.rawId = Uint8Array.from(result.rawId).buffer;
      for (const key of Object.keys(result.response))
        result.response[key] = Uint8Array.from(result.response[key]).buffer;
      return result;
    };
    Object.defineProperty(navigator, "credentials", {
      value: {
        create: ({ publicKey }) => call("create", publicKey),
        get: ({ publicKey }) => call("get", publicKey),
      },
    });
  }, base);
}

// Rune mirrors expose the live label and bounds. Send a real touchscreen tap
// into the canvas rather than invoking a handler or changing the Rust state.
const button = (p, label) =>
  p
    .locator("[data-rune-a11y] button,[data-rune-a11y] [role=button]")
    .filter({ hasText: label })
    .first();
async function tap(p, control) {
  await control.waitFor({ state: "visible" });
  const rect = await control.boundingBox();
  assert(
    rect && rect.width > 0 && rect.height > 0,
    "Expected a visible Rune control",
  );
  await p.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
}

// Simulate only the camera source. A blank video frame lets the original
// card animation finish before the QR appears. The shipped jsQR implementation
// and the normal pairing parser perform the full decode.
async function scanInvitation(p, code, shot) {
  const { modules } = qr.create("sl-device:" + code);
  await p.evaluate(
    ({ side, cells }) => {
      const canvas = document.createElement("canvas");
      const unit = 12;
      canvas.width = canvas.height = (side + 8) * unit;
      const ctx = canvas.getContext("2d");
      let show = false;
      const paint = () => {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (!show) return;
        ctx.fillStyle = "#000";
        for (let i = 0; i < cells.length; i++)
          if (cells[i]) {
            ctx.fillRect(
              (4 + (i % side)) * unit,
              (4 + Math.floor(i / side)) * unit,
              unit,
              unit,
            );
          }
      };
      paint();
      const stream = canvas.captureStream(10);
      const timer = setInterval(paint, 75);
      Object.defineProperty(window, "BarcodeDetector", {
        value: undefined,
        configurable: true,
      });
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async ({ video }) => {
            if (!video || video.facingMode !== "environment")
              throw Error("Expected rear camera");
            return stream;
          },
        },
      });
      window.testRearCamera = {
        reveal() {
          show = true;
          paint();
        },
        stopped() {
          if (!stream.getTracks().every((t) => t.readyState === "ended"))
            return false;
          clearInterval(timer);
          delete window.testRearCamera;
          return true;
        },
      };
    },
    { side: modules.size, cells: Array.from(modules.data) },
  );
  await tap(p, button(p, /Pair via QR Code/i));
  const cancel = p.getByRole("button", { name: "Cancel Scan" });
  await cancel.waitFor({ state: "visible" });
  const video = p.locator("video").first();
  await video.waitFor({ state: "visible" });
  assert(
    await video.evaluate(
      (v) =>
        v.parentElement.querySelectorAll("[aria-hidden=true] svg").length >= 2,
    ),
    "Expected two animated cards",
  );
  await shot("kings");
  await p.waitForFunction(() => {
    const v = document.querySelector("video");
    return (
      v?.readyState >= 2 && !v.parentElement.querySelector("[aria-hidden=true]")
    );
  });
  await shot("viewfinder");
  await p.evaluate(() => window.testRearCamera.reveal());
  await cancel.waitFor({ state: "hidden" });
  assert(
    await p.evaluate(() => window.testRearCamera.stopped()),
    "Camera was left running",
  );
}

export async function phone(wk = false) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("MESH_")),
  );
  // The stripped headless shell lacks BadgeService for service workers and
  // terminates the renderer on a PWA reload. Use the full Chromium binary.
  const chrome = await chromium.launch({ env, channel: "chromium" });
  let browser = chrome;
  const close = async () => {
    if (browser !== chrome) await browser.close();
    await chrome.close();
  };
  try {
    if (wk) browser = await webkit.launch({ env });
    const p = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const authPage = wk ? await chrome.newPage() : p;
    await authenticator(authPage);
    if (wk) await webkitAdapter(p, authPage);
    const name = wk ? "webkit-with-chromium-authenticator" : "chromium";
    const errors = [];
    const calls = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => {
      const url = new URL(r.url());
      if (url.pathname.startsWith("/v1/"))
        calls.push({ path: url.pathname, status: r.status() });
    });
    p.setDefaultTimeout(16000);
    const shot = async (label) => {
      if (!process.env.MESH_SHOTS) return;
      assert.equal(await p.locator("dialog[open]").count(), 0);
      await mkdir(process.env.MESH_SHOTS, { recursive: true });
      await p.screenshot({
        path: join(process.env.MESH_SHOTS, name + "-" + label + ".png"),
      });
    };
    const manifestURL = base + "/app/manifest.webmanifest";
    const manifest = await fetch(manifestURL, { redirect: "error" }).then((r) =>
      r.json(),
    );
    assert.equal(new URL(manifest.scope, manifestURL).href, base + "/app/");
    const entry = new URL(manifest.start_url, manifestURL);
    assert.equal(entry.href, base + "/app/");
    await p.goto(entry.href, { waitUntil: "domcontentloaded" });
    await p.waitForSelector("canvas[data-rune-canvas]");
    await p.waitForFunction(
      async () =>
        (await navigator.serviceWorker.getRegistration())?.active?.state ===
        "activated",
    );
    assert.equal(
      await p.evaluate(async () => (await navigator.serviceWorker.ready).scope),
      base + "/app/",
    );
    assert(await p.evaluate(() => window.locoBridge.reviewEntry()));
    const review = (payload) =>
      p.evaluate(
        async (value) =>
          JSON.parse(await window.locoBridge.reviewTasks(JSON.stringify(value))),
        payload,
      );
    const connect = async (workflow, mode = "paste") => {
      const { code } = await api("passkeys/device-invite", {});
      await p.waitForTimeout(550);
      await shot("entry");
      await tap(p, button(p, /^Pair this app$/i));
      await button(p, /Pair via QR Code/i).waitFor({ state: "visible" });
      await p.waitForTimeout(1200);
      assert.equal(
        await p.evaluate(() => window.locoBridge.ownerAvailable()),
        false,
      );
      assert.equal(await button(p, /Pair on this network/i).count(), 0);
      await shot("pair-sheet");
      assert.equal(await p.locator("dialog[open]").count(), 0);
      if (mode === "scan") await scanInvitation(p, code, shot);
      else {
        const paste = button(p, /^Paste$/i);
        await paste.waitFor({state:"visible"});
        await p.evaluate(value => {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {readText: async () => value},
          });
        }, code);
        await tap(p, paste);
        const connect = button(p, /^Connect$/i);
        await connect.waitFor({state:"visible"});
        assert.equal(await button(p, /Create passkey/i).count(), 0);
        assert(!calls.some(r => r.path === "/v1/passkeys/enroll"));
        await tap(p, connect);
      }
      const create = button(p, /Create passkey/i);
      await create.waitFor({ state: "visible" });
      await p.waitForTimeout(650);
      assert(!calls.some((r) => r.path === "/v1/passkeys/enroll"));
      const first = p.waitForResponse(
        (r) => r.url() === base + "/v1/passkeys/login",
      );
      await tap(p, create);
      assert((await first).ok(), "Virtual passkey login rejected");
      await p.waitForFunction(() => window.locoBridge.reviewVisible());
      assert(
        await p.evaluate(() => {
          const { session, credentialId } = JSON.parse(
            sessionStorage.getItem("sl.device.session.v1"),
          );
          return (
            session &&
            !JSON.stringify(localStorage).includes(session) &&
            credentialId === localStorage.getItem("sl.device.credential.v1")
          );
        }),
      );
      const { workflow: w } = await review({ workflow });
      assert.equal(w.id, workflow);
      assert.equal(
        await p.evaluate(
          (code) =>
            [localStorage, sessionStorage].some((s) =>
              JSON.stringify(s).includes(code),
            ),
          code,
        ),
        false,
      );
      return w;
    };
    const signout = async () => {
      const logout = p.waitForResponse(
        (r) => r.url() === base + "/v1/passkeys/logout",
      );
      await p.evaluate(() => window.locoBridge.forgetReview());
      assert((await logout).ok());
      assert(
        await p.evaluate(() => !sessionStorage.getItem("sl.device.session.v1")),
      );
      assert.equal(
        await p.evaluate(async () => {
          try {
            await window.locoBridge.reviewTasks("{}");
            return false;
          } catch (e) {
            return e === "auth";
          }
        }),
        true,
      );
    };
    return { p, name, errors, calls, connect, review, signout, shot, close };
  } catch (error) {
    await close();
    throw error;
  }
}
