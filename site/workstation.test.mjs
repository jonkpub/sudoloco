import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const base = process.argv[2] || "http://127.0.0.1:4418/";
for (const [engine, width] of [
  [chromium, 1360],
  [webkit, 390],
]) {
  const browser = await engine.launch();
  try {
    const mobile = width < 800;
    const page = await browser.newPage({
      viewport: { width, height: 910 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    const events = [];
    await page.addInitScript(() => {
      const original = window.Worker;
      window.Worker = class extends original {
        constructor(...args) {
          super(...args);
          this.addEventListener("message", (e) => {
            if (e.data?.type === "notice")
              console.log("guest-notice", e.data.data);
          });
        }
      };
    });
    page.on("console", (m) => {
      if (m.text().startsWith("guest-notice")) events.push(m.text());
    });
    await page.goto(new URL("?app=1#showcase", base).href, {
      waitUntil: "domcontentloaded",
    });
    const phase = async (name) => {
      await page.waitForSelector("#computer[data-phase=" + name + "]", {
        timeout: 45000,
      });
      console.log(engine.name(), name);
    };
    assert.equal(
      await page.locator(".last,#guidedPhone,#scenes,.glass").count(),
      0,
    );
    assert.equal(await page.locator("#computer").count(), 1);
    await phase("site");
    await phase("pwa");
    await phase("copy");
    await page.click("#copyAgent");
    await page.click("#pasteAgent");
    await phase("install");
    if (!process.env.FULL) await page.click("#quickInstall");
    await page.waitForSelector("#computer[data-phase=pair]", {
      timeout: 270000,
    });
    await phase("pending");
    assert.equal(
      await page.locator("#showcase").getAttribute("data-transport"),
      "iroh",
    );
    assert.equal(
      await page.locator("#showcase").getAttribute("data-installer"),
      process.env.FULL ? "opencode" : "direct",
    );
    const frame = page.locator("#nativeGlass iframe");
    const src = await frame.getAttribute("src");
    assert.match(src, /^blob:/);
    await page.click("#floatPhone");
    await page.click("#dockPhone");
    assert.equal(await frame.getAttribute("src"), src);
    const tap = async (x, y) => {
      await page.locator(".device").scrollIntoViewIfNeeded();
      const r = await frame.boundingBox();
      const point = [r.x + (x * r.width) / 390, r.y + (y * r.height) / 764];
      if (mobile) await page.touchscreen.tap(...point);
      else await page.mouse.click(...point);
    };
    await page.waitForTimeout(800);
    await tap(313, 540);
    await phase("pair");
    await phase("pending");
    await page.waitForTimeout(900);
    await tap(83, 540);
    await phase("linked");
    assert.match(await page.innerText("#status"), /Forwarding enabled/);
    await page.click("#maximize");
    const r = await page.locator("#framebuffer").boundingBox();
    await page.mouse.click(r.x + 0.31 * r.width, r.y + 0.04 * r.height);
    await page.waitForTimeout(1500);
    if (mobile) {
      await page.fill("#keyboard", "notify-send ChatGPT xterm");
      await page.press("#keyboard", "Enter");
    } else {
      await page.keyboard.type("notify-send ChatGPT xterm", { delay: 40 });
      await page.keyboard.press("Enter");
    }
    for (let i = 0; i < 50 && !events.some((t) => t.includes("xterm")); i++)
      await page.waitForTimeout(200);
    assert.ok(
      events.some((t) => t.includes("xterm")),
      events.join(","),
    );
    await page.click("#maximize");
    await tap(302, 32);
    await page.waitForSelector("#showcase[data-screen=shell]");
    await page.waitForTimeout(700);
    await tap(103, 662);
    await page.keyboard.type("notify-send OpenCode phonecheck", { delay: 40 });
    await page.keyboard.press("Enter");
    for (
      let i = 0;
      i < 50 && !events.some((t) => t.includes("phonecheck"));
      i++
    )
      await page.waitForTimeout(200);
    assert.ok(
      events.some((t) => t.includes("phonecheck")),
      events.join(","),
    );
    await tap(30, 31);
    await page.waitForTimeout(600);
    await tap(353, 32);
    await page
      .frameLocator("#nativeGlass iframe")
      .locator('canvas[width="640"]:visible')
      .last()
      .waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.click("#restartVM");
    await phase("site");
    assert.notEqual(await frame.getAttribute("src"), src);
    assert.deepEqual(errors, []);
    console.log(engine.name(), "PASS");
  } finally {
    await browser.close();
  }
}
