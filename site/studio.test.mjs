import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const url = process.argv[2] || "http://127.0.0.1:4418/";
for (const browser of [chromium, webkit]) {
  const b = await browser.launch();
  try {
    for (const width of [1360, 390, 320]) {
      const page = await b.newPage({
        viewport: { width, height: 844 },
        isMobile: width < 600,
        hasTouch: width < 600,
        reducedMotion: width === 320 ? "reduce" : "no-preference",
      });
      const errors = [];
      page.setDefaultTimeout(12000);
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") console.log(m.text().slice(0, 300));
      });
      page.on("request", (r) => {
        if (/night\.js|\.iso|soma\.json/.test(r.url())) errors.push(r.url());
      });
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      const fit = async () => {
        const bad = await page.evaluate(() =>
          document.documentElement.scrollWidth > innerWidth
            ? [...document.querySelectorAll("body *")]
                .filter((el) => el.getBoundingClientRect().right > innerWidth)
                .map((el) => el.tagName + "." + el.className)
                .slice(0, 10)
            : [],
        );
        assert.deepEqual(bad, []);
      };
      await fit();
      const click = (s) => page.locator(s).click();
      const action = (name) =>
        page.locator("#actions").getByRole("button", { name }).click();
      if (width === 320)
        assert.equal(
          await page.locator(".art > img").getAttribute("src"),
          "/workstation.webp",
        );
      await click("#features button >> nth=0");
      await page.waitForSelector("#showcase[data-rune=ready]");
      await click("#dock button >> nth=2");
      await page.waitForSelector("#pane:has-text('Vault locked')");
      await click("#dock button >> nth=1");
      await page.waitForSelector("#pane:has-text('Recent events')");
      await click("#dock button >> nth=0");
      await action("Open alert");
      await action("See Live Peek");
      await action("Editor");
      await page.waitForSelector("#desktop:text('insets')");
      await action("Browser");
      await action("Inspect diff");
      await action("View diff");
      await action("Ask agent");
      await action("Review request");
      await action("Deny");
      await page.waitForSelector("#notice:text('Denied')");
      await click("#replay");
      await action("Approve with passkey");
      await page.waitForSelector("#notice:text('Approved')");
      await fit();
      await click("#routes button >> nth=0");
      await page.waitForSelector("#trace:text('Worker')");
      await click("#routes button >> nth=2");
      await page.waitForSelector("#trace:text('signed')");
      if (width > 940) {
        await click("#handoff");
        await page.waitForSelector("#transfer[open]");
        assert.match(
          await page.locator("#transfer a").getAttribute("href"),
          /scene=3/,
        );
        await page.keyboard.press("Escape");
      }
      await page.keyboard.press("Control+k");
      await page.waitForSelector("#commands[open]");
      await page.keyboard.press("Escape");
      await page.goto(url + "docs#quick");
      await page.waitForSelector("#results[data-rune=ready]");
      await click("#theme");
      await page.keyboard.press("Control+k");
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "search",
      );
      await page.fill("#search", "git status");
      await page.keyboard.press("Enter");
      await page.waitForSelector("#shell h1");
      await fit();
      await page.goto(url + "docs#setup");
      await page.locator("#checklist input").first().check();
      await page.reload();
      await page.waitForSelector("#setup h1");
      assert.ok(await page.locator("#checklist input").first().isChecked());
      await page.goto(url + "?scene=2#showcase");
      await page.waitForSelector("#notice:text('fix/tabs')");
      await fit();
      assert.deepEqual(errors, []);
      console.log(browser.name(), width, "PASS");
      await page.close();
    }
  } finally {
    await b.close();
  }
}
