// Serve dist/web with serve-preview.cjs. Install Playwright's full chromium and webkit.
// The lightweight Chromium shell lacks the service worker badge service on macOS.
const { chromium, webkit, devices } = require('playwright');
const assert = require('node:assert/strict');
const engine = process.argv[2] || 'chromium';
const standalone = process.argv.includes('--standalone');
const url = process.env.PWA_URL || 'http://127.0.0.1:18765/';
(async () => {
  const browser = await ({ chromium, webkit })[engine].launch(
    engine === 'chromium' ? { channel: 'chromium' } : {}
  );
  try {
    // Bare desktop development URLs intentionally open the Rain Room.
    const context = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
    // Simulate iOS display mode only. Actual Home Screen launch needs device QA.
    if (standalone) {
      await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    }
    let build;
    const errors = [];
    for (const mode of ['online', 'reload', 'offline']) {
      const offline = mode !== 'online';
      await context.setOffline(offline);
      const page = mode === 'reload' ? context.pages()[0] : await context.newPage();
      if (mode !== 'reload') page.on('pageerror', e => { errors.push(e.message); console.error(e.message.slice(0, 250)); });
      if (mode !== 'reload') page.on('console', m => { if (m.type() === 'error') console.error(m.text().slice(0, 200)); });
      page.setDefaultTimeout(60000);
      if (mode === 'reload') await page.reload();
      else await page.goto(url + (offline ? '?offline=1' : ''));
      await page.waitForFunction(() => window.locoWasm && !document.querySelector('#status'));
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      const names = await page.evaluate(() => caches.keys());
      const cache = names.find(k => /^sudoloco-(?:gzip-)?[a-f0-9]{16}$/.test(k));
      assert(cache);
      if (!offline) build = cache;
      assert.equal(cache, build);
      await page.locator('canvas[data-rune-canvas]').first().waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => window.locoBridge.isStandalonePwa()), standalone);
      const sizes = standalone ? [[393, 852], [852, 393], [320, 568]] : [[390, 844]];
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(1000);
        const suffix = standalone ? '-standalone-' + width : '';
        await page.screenshot({ path: 'target/' + engine + '-' + mode + suffix + '.png' });
      }
      assert.deepEqual(errors, []);
      console.log(engine, mode, cache);
      if (offline) await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
