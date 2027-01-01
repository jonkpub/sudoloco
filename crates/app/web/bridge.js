// sudoloco browser bridge: the JS half of `crates/app/src/bridge.rs`.
//
// Loaded by index.html before app.js; exposes `globalThis.locoBridge`. Rust calls
// these through wasm-bindgen externs. Three rules live here:
//
//   1. WebAuthn (Face ID) assertions for the paired host's challenge.
//   2. Web Push subscriptions and blind wakes — `{ type: "wake", ... }` payloads
//      only; never a command or secret in the push plane.
//   3. WebCrypto AES-256-GCM for `EncryptedEnvelope`s fanned out through the
//      Cloudflare Durable Object (the DO stores only ciphertext).
//
// No auth token, password, or vault secret ever leaves this page through
// Cloudflare: approvals and vault RPCs go straight back over the iroh stream.

(() => {
  // Apple WebKit / CFNetwork rejects TLS SNI hostnames with a trailing FQDN dot
  // (e.g. `use1-1.relay.n0.iroh.link.` from iroh N0 defaults and pkarr DNS).
  // Strip only the trailing dot on https:/wss: hostnames before calling native APIs.
  function normalizeFqdnUrl(input) {
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : null;
      if (!raw) return input;
      const u = new URL(raw);
      if ((u.protocol === 'https:' || u.protocol === 'wss:') && u.hostname.endsWith('.')) {
        u.hostname = u.hostname.slice(0, -1);
        return typeof input === 'string' ? u.href : u;
      }
    } catch {}
    return input;
  }
  if (typeof globalThis.WebSocket === 'function') {
    const NativeWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = class NormalizedWebSocket extends NativeWebSocket {
      constructor(url, protocols) {
        const normalized = normalizeFqdnUrl(url);
        if (protocols === undefined) super(normalized);
        else super(normalized, protocols);
      }
    };
  }
  if (typeof globalThis.fetch === 'function') {
    const nativeFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (input, init) => {
      if (typeof input === 'string' || input instanceof URL) {
        return nativeFetch(normalizeFqdnUrl(input), init);
      }
      if (typeof Request === 'function' && input instanceof Request) {
        const normalized = normalizeFqdnUrl(input.url);
        if (normalized !== input.url) return nativeFetch(new Request(normalized, input), init);
      }
      return nativeFetch(input, init);
    };
  }

  const b64 = {
    enc: (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''),
    raw: (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))),
    dec: (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)),
  };

  // Per-origin browser identity. Never persist the QR bearer token.
  const alpha = globalThis.document?.documentElement?.dataset?.profile === 'alpha';
  const PROFILE = alpha ? 'sudoloco.alpha.devices.v1' : 'sudoloco.devices.v1';
  const appearance = () => localStorage.getItem('sl.appearance') || 'system';
  const darkMode = () => appearance() === 'dark' ||
    (appearance() === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  function paintShell() {
    const dark = darkMode();
    document.documentElement.dataset.mode = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]').content = dark ? '#101115' : '#f7f5ef';
  }
  function setAppearance(mode) {
    localStorage.setItem('sl.appearance', mode);
    paintShell();
  }

  // The protected record replaces the old array in one storage write. Never
  // persist a PRF result, unlocked key, or a second copy of the device seeds.
  const stored = () => localStorage.getItem(PROFILE) || '[]';
  const lockEnabled = () => !Array.isArray(JSON.parse(stored()));
  const random = n => crypto.getRandomValues(new Uint8Array(n));
  let session, candidate, vaultOpen = false, generation = 0;
  const dialog = () => document.getElementById('gate');
  const action = () => document.getElementById('verify');
  const errorText = () => document.getElementById('lock-error');
  async function derive(record) {
    const credential = await navigator.credentials.get({publicKey: {
      challenge: random(32), rpId: record.rp, userVerification:'required',
      allowCredentials:[{type:'public-key',id:b64.dec(record.credential)}],
      extensions:{prf:{eval:{first:b64.dec(record.salt)}}}, timeout:60000
    }});
    const bytes = credential?.getClientExtensionResults?.().prf?.results?.first;
    if (!bytes || bytes.byteLength !== 32) throw new Error('prf');
    return crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
  }
  async function seal(record,key,hosts) {
    const iv = random(12);
    const data = await crypto.subtle.encrypt({name:'AES-GCM',iv}, key,
      new TextEncoder().encode(JSON.stringify(hosts)));
    return JSON.stringify({...record,iv:b64.enc(iv),data:b64.enc(data)});
  }
  async function unseal(record,key) {
    const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv:b64.dec(record.iv)},key,b64.dec(record.data));
    const hosts = JSON.parse(new TextDecoder().decode(plain));
    if (!Array.isArray(hosts) || !hosts.length) throw new Error('profile');
    return hosts;
  }
  function profiles() {
    const raw = stored();
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return list;
    if (!session || session.raw !== raw) throw new Error('App locked');
    return session.hosts;
  }
  function saveProfiles(hosts) {
    const raw = stored();
    if (Array.isArray(JSON.parse(raw))) {
      localStorage.setItem(PROFILE,JSON.stringify(hosts));
      return;
    }
    const active = session;
    if (!active || active.raw !== raw) throw new Error('App locked');
    return seal(JSON.parse(raw),active.key,hosts).then(next => {
      if (session !== active || raw !== stored()) throw new Error('Profile changed');
      localStorage.setItem(PROFILE,next);
      session = {...active,raw:next,hosts};
    });
  }
  // Optional owner-enrolled, metadata-only presence. No automatic registration,
  // local storage, pairing changes, or call into Iroh auth/stream/vault.
  const bridgeBaseUrl = (typeof document !== 'undefined' && document.currentScript?.src)
    || (typeof location !== 'undefined' && location.href) || '';
  let signalingPresence = null, signalingEpoch = 0, signalingStatus = null;
  function stopSignaling() {
    signalingEpoch++;
    signalingPresence?.stop();
    signalingPresence = null;
    signalingStatus = null;
  }
  async function startSignaling(config) {
    stopSignaling();
    const epoch = signalingEpoch;
    // Use already paired local node, never a pin learned from the Worker.
    if (!config || config.origin !== location.origin || profiles()[0]?.node !== config.pairedNode)
      throw new Error('Signaling requires the currently paired host');
    const presenceUrl = bridgeBaseUrl ? new URL('./signaling-presence.mjs', bridgeBaseUrl).href : './signaling-presence.mjs';
    const {BrowserPresence} = await import(presenceUrl);
    if (epoch !== signalingEpoch || profiles()[0]?.node !== config.pairedNode) return false;
    // Canonical pin conversion is an owner-onboarding requirement: do not
    // reinterpret a non-hex Iroh ID in this prototype.
    if (config.expectedPeer !== config.pairedNode) throw new Error('Signaling pin must match paired node');
    signalingPresence = new BrowserPresence(config,{emit:event=>{
      if (epoch !== signalingEpoch) return;
      signalingStatus = event;
    }});
    await signalingPresence.start();
    return epoch === signalingEpoch;
  }
  function shut() {
    stopSignaling();
    if (meshEntry()) forgetReview();
    generation++;
    candidate = session = null;
    phoneToken = '';
    document.documentElement.classList.add('sealed');
    location.reload();
  }
  function promptLock(mode, resume) {
    const gate = dialog(), button = action(), cancel = document.getElementById('cancel');
    const raw = stored();
    const item = JSON.parse(raw);
    const setup = mode === 'enable';
    const opening = mode === 'open';
    const host = setup ? item[0] : item;
    const epoch = ++generation;
    let createLockKey = false;
    candidate = null;
    document.getElementById('lock-title').textContent = opening ? 'SudoLoco is locked' : 'App Lock';
    document.getElementById('lock-copy').textContent = opening ?
      'Use your passkey to reconnect to your devices.' : setup ?
      'Protect all paired devices with two checks of your current passkey. The app locks when you leave. If you lose this passkey, you’ll need to pair again.' :
      'App Lock is on. Turning it off stores your pairing profiles without passkey encryption on this device.';
    button.textContent = opening ? 'Unlock with passkey' : setup ? 'Enable App Lock' : 'Turn off App Lock';
    cancel.hidden = opening;
    cancel.onclick = () => gate.close();
    gate.oncancel = e => { if (opening) e.preventDefault(); };
    gate.onclose = () => { candidate = null; generation++; };
    const lockNow = document.getElementById('lock-now');
    lockNow.hidden = opening || setup;
    lockNow.onclick = shut;
    errorText().textContent = host ? '' : 'Pair a device first.';
    button.disabled = !host;
    button.onclick = async () => {
      button.disabled = true;
      errorText().textContent = '';
      try {
        const record = candidate || (setup ? {version:1,rp:host.rp,credential:host.credential,salt:b64.enc(random(32))} : item);
        let key;
        if (createLockKey && !candidate) {
          record.rp = location.hostname;
          const created = await navigator.credentials.create({ publicKey: {
            rp:{id:record.rp,name:'SudoLoco'},challenge:random(32),
            user:{id:random(32),name:'SudoLoco App Lock',displayName:'SudoLoco App Lock'},
            pubKeyCredParams:[{type:'public-key',alg:-7}],
            authenticatorSelection:{residentKey:'required',userVerification:'required',authenticatorAttachment:'platform'},
            extensions:{prf:{eval:{first:b64.dec(record.salt)}}}
          }});
          record.credential = b64.raw(created.rawId);
          // Some browsers return only attestation data at registration.
          // Both subsequent assertions must still supply a 32-byte PRF result.
          const extension = created.getClientExtensionResults?.()?.prf;
          if (extension?.enabled === false) throw new Error('prf');
          if (epoch !== generation || !gate.open || document.hidden || stored() !== raw) return;
          candidate = record;
          button.textContent = 'Verify new passkey';
          document.getElementById('lock-copy').textContent = 'Verify your new App Lock passkey twice to protect your paired devices.';
          return;
        }
        key = await derive(record);
        const check = () => {
          if (epoch !== generation || raw !== stored() || document.hidden || !gate.open) throw new Error('changed');
        };
        check();
        if (setup && !candidate?.data) {
          const encrypted = await seal(record,key,item);
          check();
          candidate = JSON.parse(encrypted);
          button.textContent = 'Confirm with passkey';
          document.getElementById('lock-copy').textContent = 'Verify again to confirm you can reopen the encrypted profiles. Nothing has been changed yet.';
          return;
        }
        const hosts = await unseal(record,key);
        check();
        if (opening) {
          session = {raw,key,hosts};
          gate.close();
          resume();
        } else {
          localStorage.setItem(PROFILE,JSON.stringify(setup ? record : hosts));
          shut();
        }
      } catch (e) {
        if (setup && e.message === 'prf' && !createLockKey && !candidate) {
          createLockKey = true;
          document.getElementById('lock-copy').textContent = 'Your existing passkey doesn’t support encryption. Create a separate App Lock passkey and verify it twice. Keep this passkey to unlock your devices.';
          button.textContent = 'Create App Lock passkey';
          return;
        }
        errorText().textContent = e.message === 'prf' ?
          'This passkey or browser doesn’t support PRF encryption. Try a compatible device.' :
          'Couldn’t verify your passkey. Try again. Your saved pairing was not changed.';
      } finally { button.disabled = false; }
    };
    gate.showModal();
  }
  function lockSettings() { stopSignaling(); promptLock(lockEnabled() ? 'disable' : 'enable'); }
  // Only plain development visits leave the app. Keep pairing data, wake
  // links, explicit ?app=1 launches and installed windows on the PWA origin.
  function developmentWebsite(url, device, installed) {
    if (url.pathname !== '/' || url.hash || url.search || installed) return null;
    const preview = /^[a-z0-9-]+-sudoloco-hub\.([a-z0-9-]+)\.workers\.dev$/.exec(url.hostname);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!preview && !local) return null;
    if (device.userAgentData?.mobile ||
        /Android|Mobile|iPhone|iPad|iPod|IEMobile|Opera Mini/i.test(device.userAgent) ||
        (/Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1)) return null;
    if (local) return url.port === '52930' ? null : 'http://127.0.0.1:52930/';
    return `https://sudoloco-rainroom.${preview[1]}.workers.dev/`;
  }
  function startProtected(launch) {
    if (alpha) {
      // Never route invitation fragments to enrollment or another website.
      if (location.hash) history.replaceState(null, '', location.pathname);
      if (location.protocol !== 'https:' || location.port || window.top !== window) {
        document.getElementById('status').textContent = 'Open this app over HTTPS on its own host.';
        return;
      }
    }
    const website = !alpha && developmentWebsite(location, navigator,
      navigator.standalone || matchMedia('(display-mode: standalone)').matches);
    if (website) { location.replace(website); return; }
    paintShell();
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change',paintShell);
    addEventListener('storage',e => {
      if (e.key === PROFILE || e.key === null) shut();
      if (e.key === 'sl.appearance') paintShell();
    });
    // Activity and the terminal share this tab's short session. A page
    // transition is not a sign-out. Never restore a stale feed from bfcache.
    addEventListener('pageshow',e=>{ if(e.persisted && meshEntry()) location.reload(); });
    const leave = () => {
      cancelRelease();
      stopSignaling();
      if (session || vaultOpen) shut();
      else if (candidate) dialog().close();
    };
    document.addEventListener('visibilitychange',() => { if (document.hidden) leave(); });
    addEventListener('pagehide',leave);
    addEventListener('pageshow',e => { if (e.persisted && document.documentElement.classList.contains('sealed')) location.reload(); });
    if (lockEnabled()) promptLock('open',launch);
    else launch();
  }
  function pairedHosts() {
    return JSON.stringify(profiles().map(({node, name}) => ({node, name})));
  }
  function activateHost(node) {
    stopSignaling();
    const hosts = profiles();
    const active = hosts.find(h => h.node === node);
    if (!active) throw new Error('Host is not paired');
    if (hosts[0] !== active) {
      const pending = saveProfiles([active,...hosts.filter(h => h !== active)]);
      if (pending) return pending.then(() => location.reload(), () => alert('Could not switch hosts'));
    }
    location.reload();
  }
  async function forgetHost(node) {
    stopSignaling();
    try {
      const before = stored();
      const [active,...others] = profiles();
      if (!node || node !== active?.node) throw new Error('Profile changed');
      const lock = lockEnabled()
        ? (others.length ? ' Keep your App Lock passkey for the other profiles.' : ' This also turns off App Lock.')
        : '';
      if (alpha) {
        if (!confirm('Forget ' + active.name + ' on this phone? Revoke the phone with loco revoke on the host. The stored passkey will remain.')) return;
      } else if (!confirm('Forget ' + active.name + ' on this phone? This deletes its local pairing and draft. You will need to pair again. Host access, notification subscriptions and stored passkeys are unchanged.' + lock)) return;
      if (before !== stored() || profiles()[0]?.node !== node) throw new Error('Profile changed');
      // An encrypted record must always hold at least one profile. Rotate the
      // IV and keep the existing lock key for every remaining device.
      if (others.length) await saveProfiles(others);
      else localStorage.removeItem(PROFILE);
    } catch {
      alert('Could not forget this computer. Unlock the current profile and try again.');
      return;
    }
    if (alpha) { shut(); return; }
    try { sessionStorage.removeItem('sl.policy.' + node); } catch {}
    try {
      const key = 'sl.feed.marks.v1';
      const marks = JSON.parse(localStorage.getItem(key) || '{}');
      const prefix = node.length + ':' + node + ':';
      for (const id of Object.keys(marks)) if (id.startsWith(prefix)) delete marks[id];
      localStorage.setItem(key, JSON.stringify(marks));
    } catch {}
    shut();
  }
  async function rememberHost(node, name, seed, credential, rp, auditKey) {
    checkAlphaOrigin(rp);
    if (alpha && profiles().length) throw new Error('A host is already paired');
    const hosts = profiles().filter(h => h.node !== node);
    return saveProfiles([{node, name, seed, credential, rp, auditKey}, ...hosts]);
  }
  function deviceSeed(node) {
    const host = profiles().find(h => h.node === node);
    if (!host) throw new Error('Pair this device first');
    return host.seed;
  }
  function checkAlphaOrigin(rp) {
    if (alpha && (location.origin !== 'https://' + rp || !isStandalonePwa())) {
      throw new Error('Open the Home Screen app on the exact host configured in SUDOLOCO_RP_ID.');
    }
  }
  async function webauthnAssert(challengeB64, node) {
    const host = profiles().find(h => h.node === node);
    if (!host) throw new Error('Pair this device first');
    checkAlphaOrigin(host.rp);
    return assertCredential(challengeB64, host.rp, host.credential);
  }
  let releasePrompt;
  function cancelRelease(id) {
    if (releasePrompt && (!id || releasePrompt.id === id)) releasePrompt.controller.abort();
  }
  async function approveRelease(challengeB64, node, id) {
    const host = profiles().find(h => h.node === node);
    if (!host || !id || releasePrompt) throw new Error('Approval unavailable');
    const controller = new AbortController();
    releasePrompt = { id, controller };
    try {
      const result = await assertCredential(challengeB64, host.rp, host.credential, controller.signal);
      if (controller.signal.aborted) throw new Error('Already resolved');
      return result;
    } finally { releasePrompt = undefined; }
  }
  async function assertCredential(challengeB64, rpId, credentialId, signal) {
    const allow = { id: b64.dec(credentialId) };
    const assertion = await navigator.credentials.get({
      signal,
      publicKey: {
        challenge: b64.dec(challengeB64),
        rpId,
        allowCredentials: [{ type: 'public-key', id: allow.id }],
        userVerification: 'required',
        timeout: 60_000,
      },
    });
    const response = assertion.response;
    return JSON.stringify({
      credentialId: b64.raw(assertion.rawId),
      authenticatorData: b64.raw(response.authenticatorData),
      clientDataJSON: b64.raw(response.clientDataJSON),
      signature: b64.raw(response.signature),
    });
  }

  let phoneToken = '', phoneNode;
  function relay(path, options = {}) {
    if (!phoneToken) throw new Error('Wait for the host to connect. If this continues, check the host’s notification service.');
    const headers = new Headers(options.headers);
    headers.set('Authorization', 'Bearer ' + phoneToken);
    return fetch(path, {...options, headers, redirect:'error', cache:'no-store'});
  }

  // # Web Push (blind wakes only)
  let notifyPush, pushVersion = 0;
  // Register before unlock so notification clicks that resume a locked PWA
  // reach Rune once it starts. Never navigate a tab containing a draft.
  let routeWake, pendingWake;
  const reviewId = /^[a-zA-Z0-9_-]{1,128}$/;
  globalThis.navigator?.serviceWorker?.addEventListener?.('message', e => {
    if (e.data?.type !== 'review-wake') return;
    const id = e.data.id;
    if (typeof id !== 'string' || (id && !reviewId.test(id))) return;
    if (routeWake) routeWake(id);
    else pendingWake = id;
  });
  function watchWake(callback) {
    routeWake = callback;
    const fromUrl = /^#review\/([a-zA-Z0-9_-]{1,128})$/.exec(location.hash || '');
    if (fromUrl) {
      try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    }
    const id = pendingWake ?? fromUrl?.[1];
    pendingWake = undefined;
    if (id !== undefined) queueMicrotask(() => callback(id));
  }
  async function readyForPush(retry = false) {
    const service = navigator.serviceWorker;
    let timer;
    try {
      // ready never rejects when the initial worker installation fails.
      return await Promise.race([
        (async () => {
          if (retry && service.getRegistration && !(await service.getRegistration())) {
            await service.register('sw.js');
          }
          return service.ready;
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Worker unavailable')), 8000);
        }),
      ]);
    } catch {
      throw new Error('Notification service unavailable. Retry or continue without alerts.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function registerPush(subscription, token) {
    if (!token || token !== phoneToken) throw new Error('Host changed. Retry on the connected host.');
    const { endpoint, keys } = subscription.toJSON();
    const res = await relay('/api/push/subscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, p256dh: keys.p256dh, auth: keys.auth }),
    });
    if (!res.ok) throw new Error(`subscribe: ${res.status}`);
  }

  // Permission is origin-wide. Only restore a host for which this profile
  // explicitly enabled alerts. Never auto-enroll a newly paired host.
  async function reconcilePush() {
    if (!notifyPush) return;
    const version = ++pushVersion;
    const token = phoneToken;
    let active = false;
    try {
      if (!token || notificationStatus() !== 'granted') return;
      const host = profiles()[0];
      if (!host?.alerts || host.node !== phoneNode) return;
      const registration = await readyForPush();
      const sub = await registration.pushManager.getSubscription();
      if (!sub || version !== pushVersion) return;
      await registerPush(sub, token);
      active = Notification.permission === 'granted';
    } catch { /* A rejected registration must not be marked active. */ }
    finally {
      if (version === pushVersion) notifyPush(active);
    }
  }

  function watchPush(callback) {
    notifyPush = callback;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) reconcilePush();
    });
    navigator.permissions?.query({ name: 'notifications' })
      .then(status => status.addEventListener('change', reconcilePush))
      .catch(() => {}); // Safari also checks on foreground.
    reconcilePush();
  }

  // Only static onboarding copy lives here: never include the host token,
  // endpoint, pairing URL, or any command text in these local notifications.
  const ONBOARDING_NOTIFICATIONS = [
    {
      title: 'Welcome to SudoLoco — alerts are live!',
      body: 'You’re ready to receive sudo approval alerts on this device.',
      tag: 'sudoloco-welcome',
      step: 'welcome',
    },
    {
      title: 'Next steps',
      body: 'Run a harmless sudo command or check Activity to test approvals.',
      tag: 'sudoloco-next-steps',
      step: 'next-steps',
    },
  ];
  async function showOnboardingNotifications(registration) {
    for (const note of ONBOARDING_NOTIFICATIONS) {
      const options = {
        body: note.body,
        tag: note.tag,
        icon: './icon-192x192.png',
        badge: './icon-192x192.png',
        data: { kind: 'onboarding', step: note.step },
        silent: false,
      };
      try {
        if (typeof registration?.showNotification === 'function') {
          await registration.showNotification(note.title, options);
        } else if (typeof Notification === 'function' && Notification.permission === 'granted') {
          new Notification(note.title, options);
        }
      } catch { /* onboarding is best-effort and must not revoke the subscription */ }
    }
  }

  async function pushSubscribe() {
    const token = phoneToken;
    const node = phoneNode;
    if (!token) throw new Error('Wait for the host to connect, then try again. The host needs a notification service.');
    if (!('Notification' in window) || !navigator.serviceWorker || !('PushManager' in window)) {
      throw new Error('Open SudoLoco from your Home Screen to enable notifications.');
    }
    // Request permission during the tap, before waiting on any network calls.
    if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
      throw new Error('Allow notifications for SudoLoco in Settings, then try again.');
    }
    const registration = await readyForPush(true);
    const keyRes = await relay('/api/push/vapid');
    if (!keyRes.ok) throw new Error(`vapid: ${keyRes.status}`);
    const { public_key: publicKey } = await keyRes.json();
    if (!publicKey) throw new Error("Push is not configured on this server");
    const applicationServerKey = b64.dec(publicKey);
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
    if (node !== phoneNode || node !== profiles()[0]?.node) throw new Error('Host changed. Retry on the connected host.');
    await registerPush(subscription, token);
    const hosts = profiles();
    if (token !== phoneToken || node !== phoneNode || node !== hosts[0]?.node) {
      throw new Error('Host changed. Check alerts on the connected host.');
    }
    if (hosts[0] && !hosts[0].alerts) {
      await saveProfiles([{...hosts[0], alerts: true}, ...hosts.slice(1)]);
    }
    pushVersion++;
    await showOnboardingNotifications(registration);
    return `endpoint ${new URL(subscription.endpoint).host}`;
  }

  async function pushWake() {
    const res = await relay('/api/push/wake', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The whole payload: nothing here names a command, a user, or a secret.
      body: JSON.stringify({ kind: 'notification', id: 'test' }),
    });
    if (!res.ok) throw new Error(`wake: ${res.status}`);
    const stats = await res.json();
    if (!(stats.sent > 0)) throw new Error('No push service accepted the alert. Check your subscription.');
    return 'Push service accepted the alert';
  }

  // # WebCrypto: open an EncryptedEnvelope fanned out via the Cloudflare DO.
  async function decryptEnvelope(rawKeyB64, nonceB64, ctB64) {
    const key = await crypto.subtle.importKey('raw', b64.dec(rawKeyB64), 'AES-GCM', false, ['decrypt']);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64.dec(nonceB64) },
      key,
      b64.dec(ctB64),
    );
    return new TextDecoder().decode(plaintext);
  }

  // # voxl Live Peek (Phase 3)
  //
  // An overlay <canvas id="voxl-canvas"> positioned exactly over the Rune
  // sheet's frame area (Rust reports its laid-out rect; on the web host view
  // points are CSS pixels, so the mapping is identity). `StreamFrame`s arrive
  // over the direct iroh stream and decode here: H.264 through a WebCodecs
  // `VideoDecoder` (avc1.42001f), JPEG through `createImageBitmap` as the
  // fallback. Touch/key capture forwards `IrohMessage::StreamInput` back into
  // Rust — via `globalThis.locoWasm.stream_input_event(json)` — only while the
  // Remote Input opt-in is enabled; otherwise the canvas is pointer-transparent
  // so the sheet stays draggable.
  const VOXL_H264_CODEC = 'avc1.42001f'; // baseline profile, level 3.1
  let voxl = null;

  function voxlRectCss(x, y, w, h) {
    const canvas = voxlEnsure();
    Object.assign(canvas.style, {
      left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`,
      borderRadius: '18px',
    });
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(w * dpr)), ch = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      canvas.style.display = 'none';
    }
  }

  // Canvas sits above Rune. Cut out only the grabber and the revealed tray,
  // so those gestures always stay local, including while input is enabled.
  function voxlViewer(w, h, handleY, expanded, upright) {
    const canvas = voxlEnsure();
    if (!voxl.layer) {
      const layer = document.createElement('div');
      Object.assign(layer.style, { position:'fixed', inset:'0', pointerEvents:'none',
        overflow:'hidden', background:'#000', zIndex:30 });
      document.body.appendChild(layer);
      layer.appendChild(canvas);
      voxl.layer = layer;
    }
    voxl.viewer = { w, h, handleY, expanded, upright };
    voxlClip();
    voxlPlace(canvas.width, canvas.height);
  }

  function voxlClip() {
    const { w, h, handleY, expanded } = voxl.viewer;
    const edge = expanded ? handleY + 44 : h;
    // Pass the entire touch target through when the stream accepts input.
    // In view-only mode just expose the rounded visual grip.
    if (voxl.allowInput) {
      voxl.layer.style.clipPath = `polygon(0 0,100% 0,100% ${edge}px,${w/2+40}px ${edge}px,${w/2+40}px ${handleY}px,${w/2-40}px ${handleY}px,${w/2-40}px ${edge}px,0 ${edge}px)`;
      return;
    }
    const x = w/2-32, r = w/2+32;
    const y = handleY + 11, b = handleY + 33, d = 9;
    voxl.layer.style.clipPath = `polygon(evenodd,0 0,100% 0,100% ${edge}px,0 ${edge}px,0 0,
      ${x+d}px ${y}px,${r-d}px ${y}px,${r-2}px ${y+3}px,${r}px ${y+d}px,
      ${r}px ${b-d}px,${r-2}px ${b-3}px,${r-d}px ${b}px,${x+d}px ${b}px,
      ${x+2}px ${b-3}px,${x}px ${b-d}px,${x}px ${y+d}px,${x+2}px ${y+3}px,${x+d}px ${y}px)`;
  }

  // Layout changes only on resize, mode switch or a source aspect change.
  // Keep the decoded frame at its own resolution and let CSS scale it once.
  function voxlPlace(fw, fh) {
    const { w, h, upright } = voxl.viewer;
    voxl.rotated = !upright && h > w && fw > fh;
    const width = voxl.rotated ? h : w, height = voxl.rotated ? w : h;
    const scale = Math.min(width/fw, height/fh);
    const dw = fw*scale, dh = fh*scale;
    Object.assign(voxl.canvas.style, {
      position:'absolute', borderRadius:'0', width:dw+'px', height:dh+'px',
      left:(w-dw)/2+'px', top:(h-dh)/2+'px',
      transform:voxl.rotated ? 'rotate(-90deg)' : 'none',
    });
  }

  function voxlEnsure() {
    if (voxl?.canvas?.isConnected) return voxl.canvas;
    let canvas = document.getElementById('voxl-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'voxl-canvas';
      Object.assign(canvas.style, {
        position: 'fixed', display: 'none', background: '#050505', zIndex: 30,
        pointerEvents: 'none', touchAction: 'none',
      });
      document.body.appendChild(canvas);
      // Remote input capture. Pointer events only land while the opt-in gives the
      // canvas `pointer-events: auto`; the window-level key/paste hooks check the
      // same flag so they stay inert otherwise.
      canvas.addEventListener('pointerdown', (e) => voxlPointer(e, 'down'));
      canvas.addEventListener('pointermove', (e) => voxlPointer(e, 'move'));
      canvas.addEventListener('pointerup', (e) => voxlPointer(e, 'up'));
      canvas.addEventListener('pointercancel', (e) => voxlPointer(e, 'up'));
      canvas.addEventListener('wheel', (e) => {
        if (!voxlInputAllowed()) return;
        e.preventDefault();
        voxlSendInput({ kind: 'scroll', dx: e.deltaX, dy: e.deltaY });
      }, { passive: false });
    }
    if (!voxl) {
      voxl = { canvas, decoder: null, decoderCodec: null, allowInput: false, lastSeq: -1, painted: 0, epoch: 0 };
      window.addEventListener('keydown', (e) => {
        if (!voxlInputAllowed()) return;
        e.stopPropagation();
        e.preventDefault();
        voxlSendInput({ kind: 'key_down', key: e.key });
      });
      window.addEventListener('keyup', (e) => {
        if (!voxlInputAllowed()) return;
        e.stopPropagation();
        voxlSendInput({ kind: 'key_up', key: e.key });
      });
      window.addEventListener('paste', (e) => {
        if (!voxlInputAllowed()) return;
        const text = e.clipboardData?.getData('text/plain') ?? '';
        if (text) voxlSendInput({ kind: 'clipboard_paste', text });
      });
    }
    return canvas;
  }

  function voxlInputAllowed() {
    return Boolean(voxl?.allowInput && voxl.canvas.style.display !== 'none');
  }

  function voxlSendInput(event) {
    const wasm = globalThis.locoWasm;
    if (voxlInputAllowed() && typeof wasm?.stream_input_event === 'function') {
      wasm.stream_input_event(JSON.stringify(event));
    }
  }

  function voxlPointer(e, phase) {
    if (!voxlInputAllowed()) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = voxl.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const area = voxl.area;
    if (!area) return;
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const xNorm = Math.min(1, Math.max(0, ((voxl.rotated ? 1-y : x) - area.x) / area.w));
    const yNorm = Math.min(1, Math.max(0, ((voxl.rotated ? x : y) - area.y) / area.h));
    const button = e.button === 2 ? 2 : e.button === 1 ? 1 : 0;
    if (phase === 'down') voxlSendInput({ kind: 'pointer_down', x_norm: xNorm, y_norm: yNorm, button });
    else if (phase === 'up') voxlSendInput({ kind: 'pointer_up', x_norm: xNorm, y_norm: yNorm, button });
    else voxlSendInput({ kind: 'pointer_move', x_norm: xNorm, y_norm: yNorm });
  }

  // Contain any decoded frame (VideoFrame or ImageBitmap) into the canvas.
  function voxlDraw(source) {
    const ctx = voxl.canvas.getContext('2d');

    const [fw, fh] = [source.displayWidth ?? source.width, source.displayHeight ?? source.height];
    if (!fw || !fh) return;
    if (voxl.viewer && (fw !== voxl.canvas.width || fh !== voxl.canvas.height)) {
      voxl.canvas.width = fw;
      voxl.canvas.height = fh;
      voxlPlace(fw, fh);
    }
    const [cw, ch] = [voxl.canvas.width, voxl.canvas.height];
    const scale = Math.min(cw / fw, ch / fh);
    const dw = fw * scale, dh = fh * scale;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(source, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    voxl.area = { x:(1-dw/cw)/2, y:(1-dh/ch)/2, w:dw/cw, h:dh/ch };
    voxl.painted++;
    voxl.canvas.style.display = 'block';
  }

  async function voxlFrame(seq, tsUs, width, height, keyframe, codec, dataB64) {
    if (!voxl?.canvas?.isConnected) return; // no layout yet: drop, more follow
    if (seq <= voxl.lastSeq) return; // stale reorder guard
    voxl.lastSeq = seq;
    const epoch = voxl.epoch;
    const bytes = b64.dec(dataB64);
    const codecLower = String(codec).toLowerCase();
    if ((codecLower.includes('264') || codecLower.includes('avc')) && typeof VideoDecoder !== 'undefined') {
      try {
        if (!voxl.decoder || voxl.decoderCodec !== 'h264') {
          voxl.decoder?.close();
          voxl.decoder = new VideoDecoder({
            output: (frame) => { try { if (voxl.epoch === epoch) voxlDraw(frame); } finally { frame.close(); } },
            error: (e) => console.warn('voxl: decode error', e),
          });
          voxl.decoder.configure({ codec: VOXL_H264_CODEC, optimizeForLatency: true });
          voxl.decoderCodec = 'h264';

        }
        voxl.decoder.decode(new EncodedVideoChunk({
          type: keyframe ? 'key' : 'delta',
          timestamp: Math.max(0, Math.round(tsUs)),
          data: bytes,
        }));
      } catch (e) {
        console.warn('voxl: H.264 path failed', e);
      }
    } else {
      // JPEG (or a browser without WebCodecs): decode the whole frame as an image.
      try {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        if (epoch === voxl.epoch && seq === voxl.lastSeq) voxlDraw(bitmap);
        bitmap.close?.();
      } catch {
        // ignore a torn frame; the next one is a keyframe away
      }
    }
  }

  async function sandboxCheck(command, boxId) {
    const res = await relay('/api/sandbox/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command, box_id: boxId || 'edge-check' }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`sandbox(${res.status}): ${text}`);
    return text;
  }

  async function setAppBadge(count) {
    const n = Math.max(0, Number(count) || 0);
    try {
      if (n > 0 && typeof navigator.setAppBadge === 'function') {
        await navigator.setAppBadge(n);
      } else if (n === 0 && typeof navigator.clearAppBadge === 'function') {
        await navigator.clearAppBadge();
      }
    } catch { /* ignore unsupported browsers */ }
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: 'badge', count: n });
    } catch { /* ignore */ }
  }

  // WebAuthn attested credential data. Some WebKit responses omit getPublicKey().
  // Decode only the bounded, definite-length CBOR used by none attestation
  // and the public COSE key. Extensions can follow the key in authData.
  function publicKeyMap(bytes) {
    const invalid = () => { throw new Error('Invalid passkey registration data'); };
    if (bytes.length > 65536) invalid();
    let pos = 0;
    function take(n) {
      if (pos + n > bytes.length) invalid();
      const start = pos;
      pos += n;
      return bytes.subarray(start, pos);
    }
    function read(depth) {
      if (depth > 5) invalid();
      const head = take(1)[0], type = head >> 5, info = head & 31;
      if (info > 26) invalid();
      const n = info < 24 ? info : take(1 << (info - 24)).reduce((a,b) => a * 256 + b, 0);
      if (type === 0) return n;
      if (type === 1) return -1 - n;
      if (type === 2) return take(n);
      if (type === 3) return new TextDecoder('utf-8', {fatal:true}).decode(take(n));
      if (type === 5 && n <= 32) {
        const map = new Map();
        for (let i = 0; i < n; i++) {
          const key = read(depth + 1);
          if (!(typeof key === 'string' || Number.isInteger(key)) || map.has(key)) invalid();
          map.set(key, read(depth + 1));
        }
        return map;
      }
      invalid();
    }
    const map = read(0);
    if (!(map instanceof Map)) invalid();
    return map;
  }

  async function registrationPoint(credential, rpId) {
    const response = credential.response;
    const algorithm = {name:'ECDSA', namedCurve:'P-256'};
    const spki = response.getPublicKey?.();
    if (spki) {
      const key = await crypto.subtle.importKey('spki', spki, algorithm, true, ['verify']);
      return new Uint8Array(await crypto.subtle.exportKey('raw', key));
    }
    const raw = response.getAuthenticatorData?.() ??
      publicKeyMap(new Uint8Array(response.attestationObject)).get('authData');
    if (!(raw instanceof ArrayBuffer || raw instanceof Uint8Array)) throw new Error('Missing authenticator data');
    const auth = new Uint8Array(raw);
    const id = new Uint8Array(credential.rawId);
    const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)));
    // 32-byte RP hash, flags, counter, AAGUID, big-endian ID length, ID, COSE.
    if (auth.length < 55 || (auth[32] & 0x45) !== 0x45 || !rpHash.every((b,i) => b === auth[i])) {
      throw new Error('Passkey verification or domain check failed');
    }
    const size = auth[53] * 256 + auth[54];
    if (!size || size !== id.length || !id.every((b,i) => b === auth[55+i])) {
      throw new Error('Mismatched passkey identifier');
    }
    const cose = publicKeyMap(auth.subarray(55 + size));
    const x = cose.get(-2), y = cose.get(-3);
    if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1 ||
        !(x instanceof Uint8Array && x.length === 32 && y instanceof Uint8Array && y.length === 32)) {
      throw new Error('Expected an ES256 passkey');
    }
    const point = new Uint8Array([4, ...x, ...y]);
    await crypto.subtle.importKey('raw', point, algorithm, false, ['verify']);
    return point;
  }

  async function enrollPasskey(rpId) {
    const host = rpId;
    checkAlphaOrigin(host);
    if (alpha && profiles().length) throw new Error('Forget the paired host before pairing again.');
    if (host !== location.hostname && !location.hostname.endsWith('.' + host)) {
      throw new Error('The host RP ID must match the PWA domain');
    }
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        extensions:{prf:{}},
        rp: { name: 'sudoloco', id: host },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'sudoloco device',
          displayName: 'sudoloco Face ID',
        },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'required',
        },
        timeout: 60_000,
        attestation: 'none',
      },
    });
    const point = await registrationPoint(credential, host);
    if (point.length !== 65 || point[0] !== 4) throw new Error('Expected an ES256 passkey');
    return JSON.stringify({
      credentialId: b64.raw(credential.rawId),
      publicKeyB64: b64.raw(point.slice(1)),
      seed: b64.raw(crypto.getRandomValues(new Uint8Array(32))),
    });
  }

  function notificationStatus() {
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (isIos && navigator.standalone === false) return 'needs-homescreen';
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
    return Notification.permission;
  }

  function isStandalonePwa() {
    return Boolean(
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      navigator.standalone === true,
    );
  }

  function readPairingHash() {
    const h = window.location.hash || '';
    if (!h.startsWith('#/pair?')) return '';
    try {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch { /* ignore */ }
    return h;
  }

  const prefersReducedMotion = () =>
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Pairing motion belongs to the browser camera surface. Detection and
  // cancellation stay independent of the two one-shot card animations.
  function liftKings(frame, video, x, y) {
    if (!frame.animate || prefersReducedMotion()) return;
    const timing = {duration: 1060, fill: 'both'};
    const rect = frame.getBoundingClientRect();
    const size = rect.width;
    if (!size) return;
    // Translate from the actual Rune hand in CSS points. Scans without
    // a pairing sheet start with the hand centered in the viewfinder.
    const dx = x > 0 ? x - rect.left - size / 2 : 0;
    const dy = y > 0 ? y - rect.top - size / 2 : 0;
    const table = document.createElement('div');
    table.setAttribute('aria-hidden', 'true');
    Object.assign(table.style, {position:'absolute', inset:'0', pointerEvents:'none', perspective:'750px'});
    frame.append(table);
    for (const right of [false, true]) {
      const side = right ? 1 : -1;
      const card = document.createElement('div');
      Object.assign(card.style, {
        position:'absolute', width:'50%', height:'100%', top:'0', left:right ? '50%' : '0',
        border:'2px solid #f5edda', borderRadius:'16px', boxSizing:'border-box',
        background:'#101113', color:'#f5edda',
      });
      const suit = right ? 'M0 7C-18-6-5-12 0-5C5-12 18-6 0 7Z'
                         : 'M0-8C-18 5-5 10 0 4C5 10 18 5 0-8ZM0 4V9M-3 9H3';
      const rank = '<path stroke="' + (right ? '#e8b649' : '#f5edda') +
        '" d="M-6-30v17M6-30l-12 10 12 7M0 0' + suit + '"/>';
      // Only fixed artwork is inserted here. No camera or pairing data.
      card.innerHTML = `<svg viewBox="0 0 150 210" width="100%" height="100%" preserveAspectRatio="none"
          fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">
        <g transform="translate(18 42)">${rank}</g><g transform="translate(132 168) rotate(180)">${rank}</g>
        <g transform="translate(15 47) scale(1.2)">
          <path d="M4 28H96Q94 38 85 38H15Q6 38 4 28ZM31 28L39 9Q40 5 46 5H54Q60 5 61 9L69 28M34 21H66"/>
          <path stroke-width="1.4" d="M33 27L37 22L41 27L45 22L49 27L53 22L57 27L61 22L65 27"/>
          <path d="M29 38C25 88 75 88 71 38M28 44C19 44 22 56 30 56M72 44C81 44 78 56 70 56M41 48v3M59 48v3M44 62H56"/>
          <g stroke="#e8b649" stroke-width="1.8">
            <path d="M25 54V60m0 5v6m-2-2h2M75 54V60m0 5v6m2-2h-2M32 66Q50 104 68 66M45 87V84A5 5 0 0 1 55 84V87"/>
            <circle cx="25" cy="62" r="2.7"/><circle cx="75" cy="62" r="2.7"/>
            <path stroke-width="4" stroke-dasharray="1 6" d="M32 66Q50 104 68 66"/>
            <rect x="44" y="86" width="12" height="10" rx="1" fill="#e8b649"/><path stroke="#101113" d="M50 90v2"/>
          </g>
        </g></svg>
        <svg viewBox="0 0 150 210" width="100%" height="100%" preserveAspectRatio="none"
          style="position:absolute;inset:0;background:#101113;border-radius:14px" fill="none" stroke="#e8b649" stroke-width="2">
          <rect x="9" y="9" width="132" height="192" rx="10"/>
          <g stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M75 17L132 105L75 193L18 105ZM75 30L123 105L75 180L27 105Z"/>
          <path d="M18 58V35Q35 35 35 18H56M94 18H115Q115 35 132 35V58M18 152V175Q35 175 35 192H56M94 192H115Q115 175 132 175V152"/>
          <path d="M29 68Q20 46 46 41Q56 41 51 50Q45 57 40 51M121 68Q130 46 104 41Q94 41 99 50Q105 57 110 51M29 142Q20 164 46 169Q56 169 51 160Q45 153 40 159M121 142Q130 164 104 169Q94 169 99 160Q105 153 110 159"/>
          <path d="M75 48L80 61L75 72L70 61ZM75 162L80 149L75 138L70 149Z"/>
          <circle cx="75" cy="105" r="35"/>
          <path stroke="#f5edda" stroke-width="4" d="M47 106H103Q99 117 91 117H59Q51 117 47 106ZM62 106L69 87H81L88 106M66 98H84"/>
          <path d="M62 124Q75 130 88 124"/>
          </g>
        </svg>`;
      table.append(card);
      const wait = right ? .055 : 0;
      const start = `translate(${dx + side*(28-size/4)}px,${dy}px) rotateX(51.68deg) rotate(${side*.23}rad) scale(${120/size},${84/size})`;
      const hand = `translate(${-side*9}%,0%) rotateX(0deg) rotate(${side*10}deg) scale(.81,.57)`;
      card.animate([
        {offset:0, transform:start, easing:'ease-in'},
        {offset:.23+wait, transform:`translate(${dx*.32-side*size*.07}px,${dy*.32}px) rotateX(18deg) rotate(${side*9}deg) scale(.65,.46)`},
        {offset:.34+wait, transform:`translate(${-side*5}%,0%) rotateX(89deg) rotate(${side*10}deg) scale(.78,.55)`, easing:'ease-out'},
        {offset:.54+wait, transform:hand},
        {offset:.77, transform:hand, easing:'ease-in-out',backgroundColor:'#101113',borderRadius:'16px',[right?'borderLeftColor':'borderRightColor']:'#f5edda'},
        {offset:1, transform:'none', opacity:1, borderRadius:right?'0 16px 16px 0':'16px 0 0 16px',
          backgroundColor:'transparent', [right?'borderLeftColor':'borderRightColor']:'transparent'},
      ], timing);
      card.lastElementChild.animate([{opacity:1},{opacity:1,offset:.34+wait},{opacity:0,offset:.341+wait},{opacity:0}], timing);
      card.firstElementChild.animate([{opacity:1,offset:.79},{opacity:0,offset:.94},{opacity:0}], timing);
    }
    const rim = video.animate([{borderColor:'transparent'}, {borderColor:'transparent',offset:.975}, {borderColor:'#f5edda'}], timing);
    const reveal = video.animate([{opacity:0},{opacity:0,offset:.82},{opacity:1,offset:.965},{opacity:1}], timing);
    reveal.onfinish = () => { table.remove(); rim.cancel(); reveal.cancel(); };
  }

  // Release the camera immediately, then close the fixed scanner overlay with
  // a transform/opacity-only transition so the pairing sheet underneath never
  // shifts layout. Reduced motion removes the overlay at once.
  function dismissScanOverlay(overlay, video, release) {
    release();
    const finish = () => {
      try { video.pause?.(); } catch { /* already stopped */ }
      try { video.srcObject = null; } catch { /* detached */ }
      overlay.remove();
    };
    if (prefersReducedMotion() || typeof overlay.animate !== 'function') {
      finish();
      return Promise.resolve();
    }
    let animation;
    try {
      animation = overlay.animate([
        { opacity: 1, transform: 'translateY(0) scale(1)' },
        { opacity: 0, transform: 'translateY(28px) scale(.94)' },
      ], {
        duration: 220,
        easing: 'cubic-bezier(.22,.8,.2,1)',
        fill: 'forwards',
      });
    } catch {
      finish();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      let timer;
      const complete = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        finish();
        try { animation.cancel?.(); } catch { /* already finished */ }
        resolve();
      };
      timer = setTimeout(complete, 360);
      try {
        if (animation.finished && typeof animation.finished.then === 'function') {
          animation.finished.then(complete, complete);
        } else {
          animation.onfinish = complete;
        }
      } catch { complete(); }
    });
  }

  async function scanQrCode(x, y) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Use your iPhone Camera app on the terminal QR, or paste the pairing URL.');
    }
    let detector, usingJs = false, failures = 0;
    function fallback() {
      if (typeof globalThis.jsQR !== 'function') throw new Error('QR reader unavailable. Retry or paste the pairing URL.');
      usingJs = true;
      // Safari may expose a camera without a native QR detector.
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      detector = {
        detect(frame) {
          const size = Math.min(frame.videoWidth, frame.videoHeight);
          if (!size) return [];
          const side = Math.min(960, size);
          if (canvas.width !== side || canvas.height !== side) canvas.width = canvas.height = side;
          ctx.drawImage(frame, (frame.videoWidth-size)/2, (frame.videoHeight-size)/2,
            size, size, 0, 0, side, side);
          const code = globalThis.jsQR(
            ctx.getImageData(0, 0, side, side).data, side, side,
            { inversionAttempts: 'attemptBoth' });
          return code ? [{ rawValue: code.data }] : [];
        },
      };
    }
    try {
      detector = new BarcodeDetector({ formats: ['qr_code'] });
    } catch { fallback(); }
    const formatCameraError = (error) => {
      const name = error?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        return new Error('Camera access denied. Allow Camera in iOS Settings, or paste the pairing link.');
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        return new Error('No camera found on this device. Paste the pairing link instead.');
      }
      if (name === 'NotReadableError' || name === 'TrackStartError') {
        return new Error('Camera is busy in another app. Close it and retry, or paste the pairing link.');
      }
      return error instanceof Error ? error : new Error('Unable to open camera. Paste the pairing link instead.');
    };
    const camera = navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    }).catch((err) => {
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') throw err;
      return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    });
    const overlay = document.createElement('div');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', background: '#0b0c0e', zIndex: '90',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '14px',
      padding: 'env(safe-area-inset-top) 16px env(safe-area-inset-bottom)', boxSizing: 'border-box',
      fontFamily: 'system-ui, sans-serif', color: '#e8e8e8',
      transformOrigin: 'center bottom', willChange: 'opacity, transform',
    });
    const video = document.createElement('video');
    video.playsInline = true;
    video.muted = true;
    const frame = document.createElement('div');
    Object.assign(frame.style, {
      position:'relative', width:'min(82vw, 320px, 64dvh)', aspectRatio:'1', flexShrink:'0',
    });
    Object.assign(video.style, {
      width:'100%', height:'100%', objectFit:'cover', borderRadius:'16px',
      boxSizing:'border-box', border:'2px solid #f5edda',
    });
    frame.append(video);
    const title = document.createElement('strong');
    title.textContent = 'Scan the pairing QR code';
    const hint = document.createElement('div');
    hint.textContent = 'Tap viewfinder to focus';
    Object.assign(hint.style, {
      fontSize: '13px', color: '#a1a1aa', textAlign: 'center',
    });
    const controls = document.createElement('div');
    Object.assign(controls.style, {
      display: 'flex', gap: '10px', alignItems: 'center', justifyContent: 'center',
    });
    const controlStyle = {
      minHeight: '44px', padding: '10px 18px', borderRadius: '12px',
      border: '1px solid #3f3f46', background: '#161616', color: '#e8e8e8',
      fontSize: '14px', fontWeight: '500', cursor: 'pointer',
    };
    const torchBtn = document.createElement('button');
    torchBtn.type = 'button';
    torchBtn.textContent = 'Flashlight';
    torchBtn.hidden = true;
    Object.assign(torchBtn.style, controlStyle);
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel Scan';
    Object.assign(cancel.style, controlStyle);
    controls.append(torchBtn, cancel);
    overlay.append(title, frame, hint, controls);
    document.body.appendChild(overlay);
    try {
      liftKings(frame, video, x, y);
      if (frame.childElementCount > 1) {
        overlay.animate([{backgroundColor:'rgba(11,12,14,.4)'},{backgroundColor:'#0b0c0e'}], 100);
      }
    } catch {
      frame.replaceChildren(video);
      video.getAnimations?.().forEach(a => a.cancel());
    }
    return await new Promise((resolve, reject) => {
      let done = false;
      let stream, closing, tickTimer;
      const stopTracks = capture => {
        try { capture?.getTracks?.().forEach(t => t.stop()); } catch { /* already released */ }
      };
      const cleanup = () => {
        if (closing) return closing;
        done = true;
        clearTimeout(tickTimer);
        closing = dismissScanOverlay(overlay, video, () => stopTracks(stream));
        return closing;
      };
      cancel.onclick = () => {
        if (!done) cleanup().then(() => reject(new Error('Scan cancelled')));
      };
      const tick = async () => {
        if (done) return;
        try {
          const hits = await detector.detect(video);
          if (done) return;
          failures = 0;
          if (hits.length > 0 && hits[0].rawValue) {
            const value = hits[0].rawValue;
            await cleanup();
            resolve(value);
            return;
          }
        } catch {
          if (done) return;
          if (++failures >= 3) {
            try {
              if (usingJs) throw new Error('Unable to read camera frames. Retry or paste the pairing URL.');
              fallback();
              failures = 0;
            } catch (error) {
              await cleanup();
              reject(error);
              return;
            }
          }
        }
        if (!done) tickTimer = setTimeout(tick, 120);
      };
      camera.then(async capture => {
        stream = capture;
        if (done) {
          stopTracks(capture);
          try { video.srcObject = null; } catch { /* detached */ }
          return;
        }
        const track = stream.getVideoTracks?.()[0];
        if (track?.getCapabilities?.()?.torch) {
          let torchOn = false;
          torchBtn.hidden = false;
          torchBtn.setAttribute('aria-pressed', 'false');
          torchBtn.onclick = async () => {
            const next = !torchOn;
            try {
              await track.applyConstraints({ advanced: [{ torch: next }] });
              torchOn = next;
              torchBtn.textContent = torchOn ? 'Flashlight On' : 'Flashlight';
              torchBtn.setAttribute('aria-pressed', String(torchOn));
              torchBtn.style.background = torchOn ? '#dfb042' : '#161616';
              torchBtn.style.color = torchOn ? '#101113' : '#e8e8e8';
              torchBtn.style.borderColor = torchOn ? '#dfb042' : '#3f3f46';
            } catch { /* ignore unsupported torch toggle */ }
          };
        }
        const applyAutofocus = async (pulse) => {
          if (!track?.applyConstraints) return;
          try {
            const caps = track.getCapabilities?.() || {};
            const adv = {};
            if (Array.isArray(caps.focusMode)) {
              if (pulse && caps.focusMode.includes('single-shot')) {
                await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] }).catch(() => {});
              }
              if (caps.focusMode.includes('continuous')) adv.focusMode = 'continuous';
            }
            if (!pulse && caps.zoom && typeof caps.zoom.min === 'number' && typeof caps.zoom.max === 'number') {
              const target = Math.min(Math.max(1.4, caps.zoom.min), caps.zoom.max);
              if (target > caps.zoom.min) adv.zoom = target;
            }
            if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
          } catch { /* unsupported camera constraint */ }
        };
        frame.onclick = (ev) => {
          applyAutofocus(true);
          try {
            const r = frame.getBoundingClientRect();
            const ring = document.createElement('div');
            Object.assign(ring.style, {
              position: 'absolute', width: '56px', height: '56px', borderRadius: '50%',
              border: '2px solid #dfb042', pointerEvents: 'none',
              left: `${ev.clientX - r.left - 28}px`, top: `${ev.clientY - r.top - 28}px`,
            });
            frame.appendChild(ring);
            ring.animate(
              [{ transform: 'scale(1.25)', opacity: 1 }, { transform: 'scale(0.85)', opacity: 0 }],
              { duration: 420, easing: 'ease-out' }
            )?.finished?.then(() => ring.remove(), () => ring.remove());
            setTimeout(() => ring.remove(), 460);
          } catch { /* ignore */ }
        };
        video.srcObject = stream;
        await video.play();
        await applyAutofocus(false);
        const reveal = video.getAnimations?.() || [];
        if (reveal.length) await Promise.allSettled(reveal.map(a => a.finished));
        if (!done) requestAnimationFrame(tick);
      }).catch(error => { cleanup().then(() => reject(formatCameraError(error))); });
    });
  }

  // Task review is a separate origin-bound session. Do not copy an iroh seed,
  // host token or passkey into the coordinator's bearer authorization header.
  let reviewToken = '';
  let reviewGeneration = 0;
  let reviewActivity = 0;
  const noteReviewActivity = () => { if (reviewToken) reviewActivity = Date.now(); };
  let reviewWatching = false;
  function watchReview() {
    if (reviewWatching) return;
    reviewWatching = true;
    for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart']) {
      document.addEventListener(type, noteReviewActivity, {capture:true, passive:true});
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) noteReviewActivity();
    });
  }
  const meshEntry = () => !alpha && typeof document !== 'undefined' && typeof document.querySelector === 'function' &&
    typeof window !== 'undefined' && typeof location !== 'undefined' &&
    !!document.querySelector('meta[name="sudoloco-mesh"]') &&
    window.isSecureContext && window.top === window && location.pathname.startsWith('/app/');
  const credentialSlot = 'sl.device.credential.v1';
  const sessionSlot = 'sl.device.session.v1';
  const ownerSlot = 'sl.owner.endpoint.v1';
  function ownerHost() {
    if (!meshEntry()) return '';
    const value = localStorage.getItem(ownerSlot) || '';
    return /^[a-z0-9-]+[.][a-z0-9-]+[.]ts[.]net:8447$/i.test(value) ? value : '';
  }
  if (meshEntry() && location.hash.startsWith('#owner=')) {
    const host = location.hash.slice(7);
    if (/^[a-z0-9-]+[.][a-z0-9-]+[.]ts[.]net:8447$/i.test(host)) localStorage.setItem(ownerSlot,host);
    history.replaceState(history.state,'',location.pathname+location.search);
  }
  async function ownerInvite(){
    const host=ownerHost();
    if(!host)throw 'context';
    const r=await fetch('https://'+host+'/device',{method:'POST',mode:'cors',redirect:'error',credentials:'omit',
      headers:{'X-Pair':'1'},referrerPolicy:'strict-origin',cache:'no-store',signal:AbortSignal.timeout(12000)});
    if(!r.ok)throw 'auth';
    const {code}=await r.json();
    if(typeof code!=='string'||!/^[a-zA-Z0-9_-]{43}$/.test(code))throw 'invalid';
    return code;
  }
  function activeDevice(){
    if(!meshEntry())return null;
    try{
      const value=JSON.parse(sessionStorage.getItem(sessionSlot));
      return value && value.expiresAt>Date.now()+1000 && value.credentialId===localStorage.getItem(credentialSlot) ? value : null;
    }catch{return null}
  }
  function forgetReview() {
    reviewGeneration++;
    const old = reviewToken || activeDevice()?.session;
    sessionStorage.removeItem(sessionSlot);
    reviewToken = '';
    if (old) reviewerAPI('logout', {}, old).catch(()=>{});
  }
  async function reviewerAPI(action, body, session) {
    if (!meshEntry()) throw 'context';
    const response = await fetch('/v1/passkeys/' + action, {
      method:'POST', mode:'same-origin', credentials:'omit', redirect:'error',
      cache:'no-store', referrerPolicy:'same-origin', signal:AbortSignal.timeout(15000),
      headers:{'Content-Type':'application/json', ...(session ? {Authorization:'Passkey '+session} : {})},
      body:JSON.stringify(body)
    });
    if (!response.ok) throw response.status === 403 || response.status === 401 ? 'auth' : 'unavailable';
    return response.json();
  }
  async function signReview(challengeB64, credentialId) {
    try {
      return JSON.parse(await assertCredential(challengeB64, location.hostname, credentialId));
    } catch { throw 'cancelled'; }
  }
  async function connectReviewer(code) {
    if (!meshEntry() || !navigator.credentials) throw 'context';
    const cached=activeDevice();
    if(cached && !code)return cached.session;
    let credentialId = localStorage.getItem(credentialSlot);
    if (!credentialId) {
      if (typeof code !== 'string' || !/^[\w-]{43}$/.test(code)) throw 'auth';
      let enrollment;
      try { enrollment = JSON.parse(await enrollPasskey(location.hostname)); }
      catch { throw 'cancelled'; }
      credentialId = enrollment.credentialId;
      await reviewerAPI('enroll', {code,credentialId,publicKeyB64:enrollment.publicKeyB64});
      localStorage.setItem(credentialSlot, credentialId);
    }
    try {
      const {challengeB64} = await reviewerAPI('challenge', {credentialId});
      const assertion = await signReview(challengeB64,credentialId);
      const login = await reviewerAPI('login',{challengeB64,assertion});
      sessionStorage.setItem(sessionSlot,JSON.stringify({...login,credentialId}));
      return login.session;
    } catch (error) {
      if (error === 'auth') localStorage.removeItem(credentialSlot);
      throw error;
    }
  }
  const reviewSegment = value => {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw 'invalid';
    return value;
  };
  async function reviewRequest(path, payload, epoch = reviewGeneration) {
    if (!reviewToken || !window.isSecureContext || window !== window.top) throw 'auth';
    if (epoch !== reviewGeneration) throw 'auth';
    if (payload) {
      const credentialId = localStorage.getItem(credentialSlot);
      const {challengeB64} = await reviewerAPI('challenge', {credentialId,path:'/v1/'+path,body:payload}, reviewToken);
      const assertion = await signReview(challengeB64,credentialId);
      if (epoch !== reviewGeneration || !reviewToken) throw 'auth';
      payload = {challengeB64,assertion,body:payload};
    }
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 8000);
    try {
      const response = await fetch('/v1/' + path, {
        method:payload ? 'POST' : 'GET',
        mode:'same-origin', credentials:'omit', redirect:'error',
        cache:'no-store', referrerPolicy:'same-origin', signal:abort.signal,
        headers:{Authorization:'Passkey ' + reviewToken, ...(payload ? {'Content-Type':'application/json'} : {})},
        body:payload ? JSON.stringify(payload) : undefined,
      });
      if (epoch !== reviewGeneration) throw 'auth';
      if ([401,403].includes(response.status)) {forgetReview(); throw 'auth';}
      if (response.status === 409) throw 'conflict';
      if (!response.ok) throw 'unavailable';
      return await response.json();
    } finally {clearTimeout(timeout);}
  }
  async function reviewTasks(serialized) {
    const {workflow,action,task,revision,comment,transfer,code} = JSON.parse(serialized);
    const epoch = reviewGeneration;
    if (action === 'connect') {
      const candidate = await connectReviewer(code);
      if (!candidate || epoch !== reviewGeneration) throw 'cancelled';
      reviewToken = candidate;
      watchReview();
      noteReviewActivity();
    }
    if (!reviewToken || !window.isSecureContext || window !== window.top) throw 'auth';
    const request = (path, payload) => reviewRequest(path, payload, epoch);
    if (['transfer-approve','transfer-deny','transfer-revoke'].includes(action)) {
      const decision = action.slice('transfer-'.length);
      const result = await request('workflows/' + reviewSegment(workflow) + '/transfers/' + reviewSegment(transfer) + '/' + decision, {revision});
      if (result.workflow?.id !== workflow) throw 'invalid';
      return JSON.stringify({workflow:result.workflow});
    }
    if (['approve','deny','comment','cancel'].includes(action)) {
      const result = await request('workflows/' + reviewSegment(workflow) + '/tasks/' + reviewSegment(task) + '/' + action,
        {revision,...(action === 'comment' ? {comment} : {})});
      return JSON.stringify({workflow:result});
    }
    const [{workflows}, {nodes}] = await Promise.all([request('workflows'),request('nodes')]);
    const current = workflows.find(w => w.id === workflow) ??
      workflows.find(w => w.pendingTransfers > 0) ??
      workflows.find(w => w.status === 'approval') ??
      workflows[0];
    const detail = current ? await request('workflows/' + reviewSegment(current.id)) : null;
    return JSON.stringify({workflows,nodes,workflow:detail});
  }
  async function reviewWorkflowHistory(id) {
    const result = await reviewRequest('workflows/' + reviewSegment(id) + '/history');
    return JSON.stringify(result);
  }
  async function reviewWorkflowProgress(id, options, limit) {
    let query = options;
    if (typeof query === 'number') {
      query = {cursor: query, ...(limit === undefined ? {} : {limit})};
    } else if (!query || typeof query !== 'object' || Array.isArray(query)) {
      query = {};
    }
    const params = new URLSearchParams();
    for (const key of ['cursor', 'limit', 'staleAfterMs']) {
      if (query[key] === undefined || query[key] === null) continue;
      const value = Number(query[key]);
      if (!Number.isFinite(value)) throw 'invalid';
      params.set(key, String(value));
    }
    const suffix = params.toString();
    const result = await reviewRequest(
      'workflows/' + reviewSegment(id) + '/progress' + (suffix ? '?' + suffix : ''),
    );
    return JSON.stringify(result);
  }
  async function reviewWorkflowBudget(id) {
    const result = await reviewRequest('workflows/' + reviewSegment(id) + '/budget');
    return JSON.stringify(result);
  }
  async function reviewMeshTopology() {
    const result = await reviewRequest('mesh/topology');
    return JSON.stringify(result);
  }

  const bridge = {
    startSignaling, stopSignaling, signalingStatus: () => signalingStatus,
    reviewTasks, forgetReview,
    reviewHistory: reviewWorkflowHistory,
    reviewProgress: reviewWorkflowProgress,
    reviewBudget: reviewWorkflowBudget,
    reviewTopology: reviewMeshTopology,
    workflowHistory: reviewWorkflowHistory,
    workflowProgress: reviewWorkflowProgress,
    workflowBudget: reviewWorkflowBudget,
    meshTopology: reviewMeshTopology,
    reviewVisible: () => !document.hidden && Date.now() - reviewActivity < 120000,
    reviewEntry: meshEntry,
    ownerAvailable: () => !!ownerHost(),
    ownerInvite,
    // Call directly during the tap so WebKit can present its paste prompt.
    async readPairClipboard() {
      if (!navigator.clipboard?.readText) throw 'unavailable';
      const text = await navigator.clipboard.readText();
      if (text.length > 8192) throw 'too-long';
      return text;
    },
    reviewActive: () => !!activeDevice(),
    reviewPaired: () => meshEntry() && !!localStorage.getItem(credentialSlot),
    machineEntry: () => {
      if (!meshEntry()) return false;
      const url = new URL(location.href);
      if (url.searchParams.get('pair') !== 'machine') return false;
      url.searchParams.delete('pair');
      history.replaceState(history.state, '', url);
      return true;
    },
    openMachine: () => { if (activeDevice()) location.assign('/app/machine/'); },
    selectionTick() {
      try { globalThis.navigator?.vibrate?.(8); } catch { /* Optional device feedback. */ }
    },
    async copyVaultField(value) {
      if (!vaultOpen || document.hidden) return false;
      try {
        await navigator.clipboard.writeText(value);
        // Keep only a digest for the expiry check. Never blindly overwrite
        // subsequent copies or prompt for clipboard access in the background.
        const digest = async text => b64.raw(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
        const copied = await digest(value);
        value = '';
        setTimeout(async () => {
          try {
            if (document.hidden || (await navigator.permissions.query({name:'clipboard-read'})).state !== 'granted') return;
            if (await digest(await navigator.clipboard.readText()) === copied)
              await navigator.clipboard.writeText('');
          } catch { /* Safari may require a new user gesture. */ }
        }, 30000);
        return true;
      } catch { return false; }
    },
    setVaultOpen: open => { vaultOpen = open; if (open && document.hidden) shut(); },
    developmentWebsite, startProtected, lockSettings, lockEnabled, appearance, darkMode, setAppearance,
    newId: () => crypto.randomUUID(),
    finishSetup() { try { sessionStorage.setItem('sudoloco.setup','push'); } catch {} },
    resumeSetup() {
      try {
        const resume = sessionStorage.getItem('sudoloco.setup') === 'push';
        sessionStorage.removeItem('sudoloco.setup');
        return resume;
      } catch { return false; }
    },
    setPhoneToken(token, node) {
      if (token && node === undefined) {
        try { node = profiles()[0]?.node; } catch { /* locked */ }
      }
      if (token === phoneToken && node === phoneNode) return;
      phoneNode = node;
      phoneToken = token;
      queueMicrotask(reconcilePush);
    },
    watchPush, watchWake,
    pairedHosts, activateHost, forgetHost, rememberHost, deviceSeed,
    auditKey: node => profiles().find(h => h.node === node)?.auditKey || '',
    webauthnAssert, approveRelease, cancelRelease,
    enrollPasskey,
    pushSubscribe,
    pushWake,
    notificationStatus,
    isStandalonePwa,
    setAppBadge,
    readPairingHash,
    scanQrCode,
    sandboxCheck,
    decryptEnvelope,
    // voxl Live Peek: Rust drives the overlay canvas through these.
    streamLayout: (x, y, w, h) => voxlRectCss(x, y, w, h),
    streamViewer: voxlViewer,
    streamFrame: voxlFrame,
    paintCount: () => voxl?.painted ?? 0,
    streamHide: () => {
      if (!voxl) return;
      voxl.allowInput = false;
      voxl.lastSeq = -1;
      voxl.epoch++;
      voxl.painted = 0;
      voxl.area = null;
      if (voxl.layer) {
        document.body.appendChild(voxl.canvas);
        voxl.layer.remove();
        voxl.layer = voxl.viewer = null;
        voxl.rotated = false;
        Object.assign(voxl.canvas.style, {position:'fixed', transform:'none'});
      }
      voxl.canvas.getContext('2d')?.clearRect(0, 0, voxl.canvas.width, voxl.canvas.height);
      try { voxl.decoder?.close(); } catch { /* already closed */ }
      voxl.decoder = null;
      voxl.decoderCodec = null;
      voxl.canvas.style.display = 'none';
      voxl.canvas.style.pointerEvents = 'none';
    },
    streamSetInput: (enabled) => {
      if (!voxl) { if (!enabled) return; voxlEnsure(); }
      voxl.allowInput = Boolean(enabled);
      if (voxl.viewer) voxlClip();
      voxl.canvas.style.pointerEvents = voxl.allowInput ? 'auto' : 'none';
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    nowSecs: () => Date.now() / 1000,
  };

  // The alpha app shares the WebKit/WebAuthn implementation. Publish only
  // operations needed by the single-host, foreground Rust client.
  if (alpha) {
    const allowed = [
      'startProtected', 'selectionTick', 'appearance', 'darkMode',
      'isStandalonePwa', 'readPairClipboard', 'scanQrCode',
      'pairedHosts', 'rememberHost', 'activateHost', 'forgetHost',
      'deviceSeed', 'auditKey', 'enrollPasskey', 'webauthnAssert',
      'sleep', 'nowSecs',
    ];
    globalThis.locoBridge = Object.freeze(Object.fromEntries(
      allowed.map(key => [key, bridge[key]]),
    ));
  } else {
    globalThis.locoBridge = bridge;
  }
})();
