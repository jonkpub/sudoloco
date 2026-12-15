import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const base = process.argv[2] || "http://127.0.0.1:4418/";
for (const browser of [chromium, webkit]) {
  const b = await browser.launch();
  try {
    for (const width of [1360, 390, 320]) {
      const p = await b.newPage({
        viewport: { width, height: 850 },
        isMobile: width < 600,
        hasTouch: width < 600,
        reducedMotion: width === 320 ? "reduce" : "no-preference",
      });
      const errors = [];
      p.setDefaultTimeout(14000);
      p.on("pageerror", (e) => {
        errors.push(e.message);
        console.log(e.message);
      });
      p.on("console", (m) => {
        if (m.type() === "error") console.log(m.text().slice(0, 180));
      });
      await p.goto(base);
      await p.evaluate(() => document.fonts.ready);
      await p.waitForSelector(".portal .display svg");
      const capture = async (name, el) => {
        if (browser === chromium)
          await p
            .locator(el)
            .screenshot({ path: "target/" + name + width + ".png" });
      };
      await capture("new-home", ".intro");
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      for (const [i, name] of ["pour", "street", "serve", "vault"].entries()) {
        await p.locator(".toybar button").nth(i).click();
        await p.waitForSelector('body[data-effect="' + name + '"]');
        for (const loc of [
          ".mobile .display",
          ".portal .display",
          "#fxsheet .display",
          ".deskMirror .display",
        ])
          assert.equal(await p.locator(loc).getAttribute("data-art"), name);
        if (browser === chromium && width === 1360) {
          await p.waitForTimeout([1000, 980, 500, 2050][i]);
          await capture("linked-" + name, ".art");
        }
        await p.keyboard.press("Escape");
      }
      await p.locator("#guidedPhone").click();
      await p.waitForSelector("#showcase[data-rune=ready]");
      await capture("real-app", ".device");
      await p.locator("#filters button").last().click();
      await p.waitForSelector("#notifications:has-text('Mail')");
      await p.locator("#dock button").nth(1).click();
      await p.waitForSelector("#pane:has-text('Packet delivered')");
      await p.locator("#dock button").nth(3).click();
      await p.locator("#pane button").nth(1).click();
      await p.waitForSelector(".device.mint");
      await p.keyboard.press("Control+k");
      await p.locator("#commands input").fill("plysrv");
      await p.keyboard.press("Enter");
      await p.waitForSelector("body[data-effect=serve]");
      assert.deepEqual(errors, []);
      console.log(
        browser.name(),
        width,
        "linked animations, tabs, palette PASS",
      );
      await p.close();
    }
  } finally {
    await b.close();
  }
}
