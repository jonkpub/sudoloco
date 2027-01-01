// Exercise the alpha bridge with a fresh Chromium profile and a virtual
// authenticator. No daemon, real credentials, live site or real network.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {generateKeyPairSync, randomBytes} = require('node:crypto');
const {chromium} = require('playwright-core');
const mode = process.argv[2];
assert(['--host', '--web', '--bridge', '--scan'].includes(mode), 'choose --host, --web, --bridge or --scan');
const root = path.resolve(__dirname, '../..');
const domain = 'phone.example.org';
const origin = `https://${domain}`;
const web = mode === '--web';

function assets() {
  const files = new Map();
  if (!web) {
    files.set('/', {contentType: 'text/html', body:
      '<!doctype html><html data-profile="alpha"><script src="/jsQR.js"></script><script src="/bridge.js"></script></html>'});
    for (const script of ['bridge.js', 'jsQR.js']) {
      files.set('/' + script, {contentType: 'text/javascript', path: path.join(root, 'crates/app/web', script)});
    }
    return files;
  }
  const dir = path.join(root, 'dist/alpha-web');
  for (const item of fs.readdirSync(dir, {recursive: true, withFileTypes: true})) {
    if (!item.isFile()) continue;
    const file = path.join(item.parentPath, item.name);
    assert(fs.realpathSync(file) === file && file.startsWith(dir + path.sep));
    const url = '/' + path.relative(dir, file).split(path.sep).join('/');
    files.set(url, {path: file, ...(url.endsWith('.wasm') ? {contentType: 'application/wasm'} : {})});
  }
  assert(files.has('/index.html') && files.has('/app_bg.wasm'));
  files.set('/', files.get('/index.html'));
  return files;
}

async function scanCliImage(page) {
  // The Linux package check writes only a disposable, offline fixture to
  // stdin. Keep the QR out of process arguments, persistent files and logs.
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));  const ok = await page.evaluate(async ({png, expected}) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    const camera = document.createElement('canvas');
    camera.width = image.naturalWidth;
    camera.height = image.naturalHeight;
    const pixels = camera.getContext('2d');
    const paint = () => pixels.drawImage(image, 0, 0);
    paint();
    let track;
    Object.defineProperty(window, 'BarcodeDetector', {value: undefined});
    Object.defineProperty(navigator, 'mediaDevices', {value: {
      getUserMedia: async options => {
        if (!options.video || options.audio) throw Error('unexpected capture request');
        const stream = camera.captureStream(10);
        [track] = stream.getVideoTracks();
        const draw = () => {
          if (track.readyState !== 'live') return;
          paint();
          requestAnimationFrame(draw);
        };
        draw();
        return stream;
      },
    }});
    const decoded = await Promise.race([
      locoBridge.scanQrCode(),
      new Promise((_, reject) => setTimeout(() => reject(Error('scan timeout')), 15000)),
    ]);
    return decoded === expected && track?.readyState === 'ended' && !document.querySelector('video');
  }, input);  assert(ok, 'QR decode or camera cleanup failed');
}



async function reviewIdentity(page) {
  const {publicKey} = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({format: 'jwk'}).x, 'base64url');
  const node = raw.toString('hex');
  const sample = JSON.stringify({
    profile: 'sudo-alpha-1', worker_url: '', rp_id: domain, iroh_node_id: node,
    host_pubkey_b64: raw.toString('base64'), pairing_token: 'inert-example',
  });
  // Never touch the system clipboard. No daemon has issued this invitation.
  await page.evaluate(value => {
    window.pasteReads = 0;
    Object.defineProperty(navigator, 'clipboard', {value: {
      readText: async () => {
        if (!navigator.userActivation.isActive) throw Error('paste requires a tap');
        window.pasteReads++;
        return value;
      },
    }});
    window.registrationAttempts = 0;
    navigator.credentials.create = async () => {
      window.registrationAttempts++;
      throw Error('unexpected passkey prompt during identity review');
    };

  }, sample);
  const mirror = page.locator('[data-rune-a11y]');
  const button = name => mirror.getByRole('button', {name, exact: true}).first();
  const tap = async name => {
    const target = button(name);
    await target.waitFor({state: 'visible'});
    // As in the existing phone checks, the accessibility mirror locates a
    // drawn control; the tap itself must reach the settled canvas.
    await target.evaluate(element => new Promise((resolve, reject) => {
      let last, stable = 0;
      const end = performance.now() + 5000;
      function frame() {
        const r = element.getBoundingClientRect();
        const key = [r.left, r.top, r.width, r.height].map(Math.round).join('/');
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        stable = key === last && hit?.matches('canvas[data-rune-canvas]') ? stable + 1 : 0;
        if (stable >= 3) return resolve();
        if (performance.now() > end) return reject(Error('unreachable touch target'));
        last = key;
        requestAnimationFrame(frame);
      }
      frame();
    }));
    const box = await target.boundingBox();
    assert(box && box.width > 1 && box.height > 1, 'missing touch target');
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  };
  await tap('Paste');
  await button('Connect').waitFor({state: 'visible'});
  assert(await page.evaluate(value => window.pasteReads === 1 && window.registrationAttempts === 0
    && !document.querySelector('[data-rune-a11y]').textContent.includes(value), sample));
  assert(!(await button('Create passkey').isVisible()));
  await tap('Connect');
  await button('Create passkey').waitFor({state: 'visible'});
  await page.waitForFunction(expected => {
    const text = document.querySelector('[data-rune-a11y]')?.textContent || '';
    return text.includes('Compare the host NodeID') && text.replace(/\s+/g, '').includes(expected);
  }, node);
  await tap('Scan a different QR');
  await button('Paste').waitFor({state: 'visible'});
  assert(await page.evaluate(() => {
    delete navigator.credentials.create;
    return window.registrationAttempts === 0 && locoBridge.pairedHosts() === '[]';
  }));
}

async function waitForPairing(page) {
  await page.waitForFunction(() => window.locoWasm && !document.querySelector('#status'));
  await page.locator('canvas[data-rune-canvas]').first().waitFor({state: 'visible'});
  await page.locator('[data-rune-a11y]').getByRole('button', {name: 'Pair via QR Code', exact: true})
    .first().waitFor({state: 'attached'});
  assert(await page.evaluate(() => window.locoBridge.pairedHosts() === '[]'));
}

async function probe(browser, files, fallback) {
  const context = await browser.newContext({viewport: {width: 393, height: 852},
    hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block'});
  try {
    let denied = false;
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      const file = files.get(url.pathname);
      if (url.origin === origin && request.method() === 'GET' && file) return route.fulfill(file);
      denied = true;
      return route.abort();
    });
    await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', {value: true}));
    const page = await context.newPage();
    page.setDefaultTimeout(web ? 60000 : 30000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.name));
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {options: {
      protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    }});
    await page.goto(origin + '/');
    if (mode === '--scan') {
      await scanCliImage(page);
      assert(!denied && !errors.length, 'unexpected scanner network request or error');
      return;
    }
    if (web) {
      await waitForPairing(page);
      if (!fallback) await reviewIdentity(page);
    }
    const challenge = randomBytes(32).toString('base64');
    const result = await page.evaluate(async ({domain, challenge, fallback}) => {
      if (fallback) {
        // Model WebKit exposing only the mandatory attestation fields.
        const create = navigator.credentials.create.bind(navigator.credentials);
        navigator.credentials.create = async options => {
          const {rawId, response} = await create(options);
          return {rawId, response: {attestationObject: response.attestationObject}};
        };
      }
      const b = window.locoBridge;
      if (!b?.isStandalonePwa() || !Object.isFrozen(b) || b.pairedHosts() !== '[]') throw Error('profile');
      const registration = JSON.parse(await b.enrollPasskey(domain));
      // This profile is discarded before any reload or network connection.
      await b.rememberHost('fixture', 'test', registration.seed, registration.credentialId, domain, 'fixture');
      const proof = JSON.parse(await b.webauthnAssert(challenge, 'fixture'));
      if (proof.credentialId !== registration.credentialId) throw Error('credential');
      return {publicKeyB64: registration.publicKeyB64, credentialId: registration.credentialId, proof};
    }, {domain, challenge, fallback});
    // Check the public fields without printing the credential or assertion.
    assert(typeof result.credentialId === 'string' && result.credentialId.length > 0);
    assert(Buffer.from(result.proof.signature, 'base64').length > 0);
    const client = JSON.parse(Buffer.from(result.proof.clientDataJSON, 'base64').toString());
    assert(client.type === 'webauthn.get' && client.origin === origin);
    assert(Buffer.from(client.challenge, 'base64url').equals(Buffer.from(challenge, 'base64')));
    assert(Buffer.from(result.publicKeyB64, 'base64').length === 64);
    assert((Buffer.from(result.proof.authenticatorData, 'base64')[32] & 5) === 5);
    assert(!denied && errors.length === 0, 'unexpected browser error or network request');
    return {...result, challenge};
  } finally {
    await context.close();
  }
}

// Use a fresh, unpaired profile. Let the compiled app register its real
// worker, then take away the fixture origin before opening it again.
async function offlineStart(browser, files) {
  const context = await browser.newContext({
    viewport: {width: 393, height: 852}, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'allow',
  });
  try {
    let offline = false;
    let unexpected = false;
    await context.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      const file = files.get(url.pathname);
      if (!offline && url.origin === origin && !url.search && req.method() === 'GET' && file) {
        return route.fulfill({...file, headers: {'cache-control': 'no-store'}});
      }
      unexpected = true;
      return route.abort();
    });
    await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', {value: true}));
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror', () => { unexpected = true; });
    await page.goto(origin + '/');
    await waitForPairing(page);
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    offline = true;
    await context.setOffline(true);
    const navigation = await page.reload({waitUntil: 'domcontentloaded'});
    assert(navigation?.fromServiceWorker(), 'offline navigation missed the alpha worker');
    await waitForPairing(page);
    assert(!unexpected, 'unexpected request or error during offline startup');
    console.log('Offline startup: the compiled alpha returned to pairing from the worker cache.');
  } finally {
    await context.close();
  }
}

function verifyOnHost(samples) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-assertion-'));
  try {
    const file = path.join(dir, 'samples.json');
    fs.writeFileSync(file, JSON.stringify(samples), {mode: 0o600, flag: 'wx'});
    const out = execFileSync('cargo', ['test', '--locked', '-p', 'sudoloco-daemon', '--features', 'alpha',
      '--lib', 'webauthn::tests::alpha_verifies_browser_assertions', '--', '--ignored', '--exact'],
      {cwd: root, env: {...process.env, SUDOLOCO_ALPHA_ASSERTIONS: file}, timeout: 180000,
        stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8'});
    assert(out.includes('1 passed;'), 'host verification test was not selected');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

(async () => {
  const files = assets();
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {channel: 'chromium'}),
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  let samples;
  try {
    if (mode === '--scan') {
      await probe(browser, files, false);
      console.log('Simulated camera: jsQR decoded the PNG and released the video track.');
      return;
    }
    if (web) await offlineStart(browser, files);
    samples = [await probe(browser, files, false), await probe(browser, files, true)];
  } finally {
    await browser.close();
  }
  if (mode === '--host') verifyOnHost(samples);
  console.log('Virtual WebAuthn: normal and attestation-only registration and assertion passed', mode);
})().catch(error => {
  // No browser storage, credential data or assertion bytes in CI output.
  console.error('Alpha browser check failed', mode, error.name,
    error.stack?.split('\n').find(line => line.includes('check.cjs:'))?.trim() ?? '');
  process.exitCode = 1;
});
