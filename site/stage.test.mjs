import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const width of [390, 1360, 320]) {
      const mobile = width < 600;
      const p = await browser.newPage({
        viewport: { width, height: 870 },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: width === 320 ? "reduce" : "no-preference",
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(25000);
      await p.goto(process.argv[2] || "http://127.0.0.1:4418/");
      const click = (s) => p.locator(s).click();
      const scene = (i) => p.locator("#scenes button").nth(i).click();
      const wait = (s) => p.waitForSelector(s);
      await click("#watch");
      await wait("#tour[open]");
      {
        await click("#chapters button:nth-child(4)");
        await p.waitForFunction(
          () =>
            document.querySelector("video").currentTime >= 15 &&
            document.querySelector("video").readyState >= 2,
        );
      }
      await click("#tour form button");
      await scene(0);
      await wait("#showcase[data-rune=ready]");
      await click("#pairDemo");
      await wait("#deal .lens svg");
      await p.waitForTimeout(width === 320 ? 50 : 2100);
      assert.ok((await p.locator(".lens svg").boundingBox()).height > 80);
      await click("#deal");
      if (mobile) {
        await p.locator(".phonebody").evaluate((el) => {
          el.scrollTop = 0;
          for (const [type, clientY] of [
            ["touchstart", 150],
            ["touchmove", 245],
            ["touchend", 250],
          ]) {
            const points = [{ clientX: 80, clientY, target: el }];
            el.dispatchEvent(
              Object.assign(
                new Event(type, { bubbles: true, cancelable: true }),
                { touches: points, changedTouches: points },
              ),
            );
          }
        });
      } else await click("#pullDemo");
      await wait("#pull svg");
      await p.waitForTimeout(500);
      assert.ok((await p.locator("#pull svg").boundingBox()).height > 90);
      await wait("#notifications:has-text('Patch ready')");
      await scene(1);
      await click('#actions button:text("Editor")');
      await wait('#mirror:has-text("Laptop")');
      assert.equal(
        await p.textContent("#mirror"),
        await p.textContent(".monitor"),
      );
      await scene(2);
      await click("#spin");
      await click("#spin");
      await click('#workspace button:has-text("BUILD_KEY")');
      await p.waitForSelector('.monitor:has-text("BUILD_KEY")', {
        state: "attached",
      });
      await p.selectOption("#workspace select", "1");
      await p.waitForSelector('.monitor:has-text("No secrets")', {
        state: "attached",
      });
      await click("#discard");
      assert.equal(await p.locator("#workspace option").count(), 2);
      await scene(3);
      await wait("#push");
      await click("#push");
      await p.selectOption("#workspace select:first-child", "Laptop");
      await wait("output:has-text('→ Deny')");
      assert.ok(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await p.locator("#dock button").nth(2).click();
      await p.locator("#pane button").first().click();
      await click("#fxsheet");
      const laptop = p.locator("#pane button").nth(2);
      await laptop.click();
      assert.match(await laptop.innerText(), /Enabled/);
      await laptop.click();
      assert.match(await laptop.innerText(), /Blocked/);
      assert.deepEqual(errors, []);
      console.log(
        engine.name(),
        width,
        "tour, cards, refresh, mirror, grants, push and rules PASS",
      );
      await p.close();
    }
  } finally {
    await browser.close();
  }
}
