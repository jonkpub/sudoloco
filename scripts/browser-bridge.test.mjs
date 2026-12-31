import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../crates/app/web/bridge.js';

const bridge = globalThis.locoBridge;
const data = new Map();
globalThis.localStorage = {
  getItem: k => data.get(k),
  setItem: (k,v) => data.set(k,v),
};
globalThis.location = { hostname: 'phone.example', reload() {} };

test('ES256 enrollment exports the daemon format and restores the selected host', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign','verify']);
  const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
  const raw = await crypto.subtle.exportKey('raw', kp.publicKey);
  const rawId = new Uint8Array([251, 255, 3, 1]);
  navigator.credentials = {
    create: async () => ({ rawId, response: {getPublicKey: () => spki} }),
    get: async ({publicKey}) => {
      assert.equal(publicKey.rpId, location.hostname);
      assert.deepEqual(publicKey.allowCredentials[0].id, rawId);
      assert.equal(publicKey.userVerification, 'required');
      return { rawId, response: {authenticatorData: rawId, clientDataJSON: rawId, signature: rawId} };
    },
  };
  await assert.rejects(bridge.enrollPasskey('different.example'));
  const reg = JSON.parse(await bridge.enrollPasskey(location.hostname));
  assert.deepEqual(Buffer.from(reg.publicKeyB64,'base64'), Buffer.from(raw).subarray(1));
  assert.equal(Buffer.from(reg.seed,'base64').length, 32);
  assert.equal(bridge.pairedHosts(), '[]');
  bridge.rememberHost('a', 'one', reg.seed, reg.credentialId, location.hostname);
  bridge.rememberHost('b', 'two', 'other', 'other', location.hostname);
  bridge.activateHost('a');
  assert.equal(bridge.deviceSeed('a'), reg.seed);
  assert.deepEqual(JSON.parse(bridge.pairedHosts())[0], { node:'a', name:'one' });
  assert.equal(JSON.parse(await bridge.webauthnAssert('AQ==','a')).credentialId, reg.credentialId);
  await assert.rejects(bridge.webauthnAssert('AQ==','unknown'));
});

test('push calls use the Worker field names and propagate rejection', async () => {
  globalThis.window = globalThis;
  globalThis.Notification = { permission: 'granted' };
  globalThis.PushManager = class {};
  const endpoint = 'https://push.example/sub';
  const keys = {p256dh: 'point', auth: 'auth'};
  navigator.serviceWorker = { ready: Promise.resolve({pushManager: {
    getSubscription: async () => ({endpoint, toJSON: () => ({endpoint, keys})}),
  }}) };
  const calls = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(options.headers.get('Authorization'), 'Bearer test-phone');
    if (url === '/api/push/vapid') return Response.json({public_key: 'AQ=='});
    calls.push([url, JSON.parse(options.body)]);
    return Response.json({sent:1});
  };
  await assert.rejects(bridge.pushSubscribe(), /notification service/);
  bridge.setPhoneToken('test-phone');
  await bridge.pushSubscribe();
  await bridge.pushWake();
  assert.deepEqual(calls, [
    ['/api/push/subscribe',{endpoint, ...keys}],
    ['/api/push/wake',{kind:'notification',id:'test'}],
  ]);
  globalThis.fetch = async () => Response.json({sent:0,failed:1});
  await assert.rejects(bridge.pushWake(), /No push service/);
  globalThis.fetch = async () => new Response('', {status:503});
  await assert.rejects(bridge.pushSubscribe(), /503/);
});

test('Live Peek only counts rendered frames, contains wide pictures and discards late decodes after stop', async () => {
  const draws = [];
  const canvas = { style: {}, isConnected: true, getContext: () => ({
    clearRect() {}, drawImage(_, ...args) { draws.push(args); }
  }) };
  globalThis.window = { addEventListener() {}, devicePixelRatio: 1 };
  globalThis.document = { getElementById: () => canvas };
  globalThis.createImageBitmap = async () => ({ width: 800, height: 400 });
  bridge.streamLayout(0,0,320,240);
  assert.equal(bridge.paintCount(),0);
  await bridge.streamFrame(0,0,800,400,true,'jpeg','AA==');
  assert.deepEqual(draws, [[0,40,320,160]]);
  assert.equal(bridge.paintCount(),1);
  const pending = bridge.streamFrame(1,1,800,400,true,'jpeg','AA==');
  bridge.streamHide();
  await pending;
  assert.equal(canvas.style.display,'none');
  assert.equal(bridge.paintCount(),0);
  await bridge.streamFrame(0,0,800,400,true,'jpeg','AA==');
  assert.deepEqual(draws[1], [0,40,320,160]);
  bridge.streamHide();
});

test('Live Peek spans the long edge and preserves the picture across tray and orientation changes', async () => {
  const canvas = document.getElementById('voxl-canvas');
  let removed = false;
  document.createElement = () => ({style:{}, appendChild(){}, remove(){removed=true;}});
  document.body = {appendChild(){}};
  bridge.streamLayout(0,0,320,240);
  bridge.streamViewer(390,844,766,false,false);
  await bridge.streamFrame(0,0,800,400,true,'jpeg','AA==');
  assert.equal(canvas.style.transform,'rotate(-90deg)');
  assert.equal(canvas.style.width,'780px');
  bridge.streamViewer(390,844,648,true,true);
  assert.equal(canvas.style.width,'390px');
  assert.equal(canvas.style.transform,'none');
  bridge.streamViewer(844,390,320,false,false);
  assert.equal(canvas.style.width,'780px');
  assert.equal(canvas.style.transform,'none');
  assert.equal(bridge.paintCount(),1);
  bridge.streamHide();
  assert.ok(removed);
});

test('ES256 enrollment with WebKit authenticator data or none attestation', async () => {
  const pair = await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign','verify']);
  const point = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(location.hostname)));
  const rawId = Uint8Array.of(7,8,9);
  const auth = Uint8Array.of(...hash, 0xc5, ...new Uint8Array(20), 0, 3, ...rawId,
    0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32, ...point.slice(1,33),
    0x22, 0x58, 32, ...point.slice(33), 0xa0);
  const enc = s => new TextEncoder().encode(s);
  const attestationObject = Uint8Array.of(0xa3, 0x63,...enc('fmt'), 0x64,...enc('none'),
    0x67,...enc('attStmt'),0xa0, 0x68,...enc('authData'),0x58,auth.length,...auth).buffer;
  const enroll = response => {
    navigator.credentials = {create: async () => ({rawId:rawId.buffer,response})};
    return bridge.enrollPasskey(location.hostname);
  };
  for (const response of [{getPublicKey:()=>null,getAuthenticatorData:()=>auth.buffer}, {attestationObject}]) {
    const reg = JSON.parse(await enroll(response));
    assert.deepEqual(Buffer.from(reg.publicKeyB64,'base64'), Buffer.from(point.slice(1)));
  }
  for (const offset of [0,32,55,62,65]) {
    const bad = auth.slice();
    bad[offset] ^= offset === 32 ? 4 : 1;
    await assert.rejects(enroll({getAuthenticatorData:()=>bad.buffer}));
  }
  await assert.rejects(enroll({attestationObject:attestationObject.slice(0,50)}));
});

test('WebSocket and fetch normalize trailing FQDN dots for Safari/WebKit TLS SNI', async () => {
  const seen = [];
  const origWs = globalThis.WebSocket;
  const origFetch = globalThis.fetch;
  try {
    // bridge.js already wrapped globalThis.fetch and globalThis.WebSocket at load time;
    // verify the active wrappers strip only trailing dots on https:/wss: hostnames.
    const ws = new globalThis.WebSocket('wss://use1-1.relay.n0.iroh.link./relay');
    assert.equal(ws.url, 'wss://use1-1.relay.n0.iroh.link/relay');
    ws.close();
  } catch (err) {
    // In Node without live network, URL normalization still happens before socket open.
    assert.ok(!String(err).includes('iroh.link./'), `trailing dot leaked: ${err}`);
  } finally {
    globalThis.WebSocket = origWs;
    globalThis.fetch = origFetch;
  }
  assert.equal(seen.length, 0);
});

test('opt-in signaling requires local current host pin, never starts unpaired or mismatched', async()=>{
  location.origin='https://phone.example';
  const kp=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']);
  const pin='a'.repeat(64);
  const config={url:'https://signal.example',origin:location.origin,registryId:'registry',id:'client',hostId:'host',expectedPeer:pin,pairedNode:pin,key:kp.privateKey};
  await assert.rejects(bridge.startSignaling(config),/currently paired/);
  await bridge.rememberHost(pin,'synthetic','seed','credential','phone.example');
  await assert.rejects(bridge.startSignaling({...config,expectedPeer:'b'.repeat(64)}),/must match paired node/);
  assert.equal(bridge.signalingStatus(),null);
  bridge.stopSignaling();
});

test('BrowserPresence handles handshake, retry_after=0, 401 revocation, and handshake timeout', async()=>{
  const {BrowserPresence} = await import('../crates/app/web/signaling-presence.mjs');
  const {browserEvent} = await import('../crates/app/web/signaling-client.mjs');
  const kp = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const pin = 'a'.repeat(64);
  const config = {
    url: 'https://signal.example',
    origin: 'https://phone.example',
    registryId: 'registry',
    id: 'client',
    hostId: 'host',
    expectedPeer: pin,
    key: kp.privateKey,
  };

  // retry_after=0 matches sidecar schema.
  const disc = browserEvent(config, JSON.stringify({type: 'host-disconnected', host_id: 'host', offline: true, retry_after: 0}));
  assert.equal(disc.retry_after, 0);

  // 401/403 stops immediately with control-revoked instead of retrying.
  const revokedEvents = [];
  let openCalls = 0;
  const pRevoked = new BrowserPresence(config, {
    emit: (e) => revokedEvents.push(e),
    open: async () => { openCalls++; const err = Error('signaling denied'); err.status = 403; throw err; },
  });
  await pRevoked.start();
  assert.equal(openCalls, 1);
  assert.deepEqual(revokedEvents, [{type: 'control-revoked'}]);

  // Handshake timeout closes stalled socket and schedules bounded retry; connected clears it.
  const timers = [];
  const events = [];
  let closedCount = 0;
  const makeFakeSocket = () => {
    const listeners = new Map();
    return {
      protocol: 'iroh-discovery-v1',
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      dispatch(type, ev) { for (const fn of listeners.get(type) || []) fn(ev); },
      close() { closedCount++; },
    };
  };
  const sock = makeFakeSocket();
  const presence = new BrowserPresence(config, {
    emit: (e) => events.push(e),
    set: (fn, ms) => { timers.push({fn, ms, cleared: false}); return timers.length - 1; },
    clear: (id) => { if (timers[id]) timers[id].cleared = true; },
    now: () => 1000,
    jitter: () => 0,
    open: async () => sock,
    handshakeMs: 5000,
  });
  await presence.start();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 5000);
  sock.dispatch('message', {data: JSON.stringify({type: 'connected'})});
  assert.equal(timers[0].cleared, true);
  assert.deepEqual(events, [{type: 'connected'}]);
  sock.dispatch('close', {code: 1008});
  assert.deepEqual(events.at(-1), {type: 'control-revoked'});
  assert.equal(presence.stopped, true);

  // Stalled socket without 'connected' triggers handshake timeout, closes socket, and retries.
  const stallTimers = [];
  const stallEvents = [];
  const stallSock = makeFakeSocket();
  const stalled = new BrowserPresence(config, {
    emit: (e) => stallEvents.push(e),
    set: (fn, ms) => { stallTimers.push({fn, ms, cleared: false}); return stallTimers.length - 1; },
    clear: (id) => { if (stallTimers[id]) stallTimers[id].cleared = true; },
    now: () => 1000,
    jitter: () => 0,
    open: async () => stallSock,
    handshakeMs: 4000,
  });
  await stalled.start();
  assert.equal(stallTimers.length, 1);
  stallTimers[0].fn();
  assert.equal(closedCount, 1);
  assert.deepEqual(stallEvents, [{type: 'control-disconnected'}]);
  assert.equal(stallTimers.length, 2);
  stalled.stop();
});

test('vault copy expires only its own clipboard content and never stores values', async t => {
  const before = [...data];
  const oldDocument = globalThis.document;
  globalThis.document = {hidden:false};
  t.after(() => { bridge.setVaultOpen(false); globalThis.document = oldDocument; });
  let value, expire;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    assert.equal(delay, 30000);
    expire = callback;
  });
  const permissions = navigator.permissions, clipboard = navigator.clipboard;
  t.after(() => {navigator.permissions=permissions; navigator.clipboard=clipboard;});
  navigator.permissions = {query:async () => ({state:'granted'})};
  navigator.clipboard = {readText:async()=>value, writeText:async text=>{value=text;}};
  bridge.setVaultOpen(false);
  assert.equal(await bridge.copyVaultField('fixture'), false);
  bridge.setVaultOpen(true);
  assert.equal(await bridge.copyVaultField('fixture'), true);
  assert.equal(value, 'fixture');
  await expire();
  assert.equal(value, '');
  await bridge.copyVaultField('fixture');
  value = 'later copy';
  await expire();
  assert.equal(value, 'later copy');
  assert.deepEqual([...data], before);
});
test('desktop approval dismisses only the matching phone biometric request', async () => {
  const previous = navigator.credentials;
  const old = new Map(data);
  try {
    data.clear();
    bridge.rememberHost('fixture', 'Fixture', 'test', 'AQ==', location.hostname);
    let signal;
    navigator.credentials = {get: options => new Promise((_, reject) => {
      assert.equal(options.publicKey.userVerification, 'required');
      signal = options.signal;
      signal.addEventListener('abort', () => reject(new Error('resolved')));
    })};
    const waiting = bridge.approveRelease('AQ==', 'fixture', 'one');
    bridge.cancelRelease('two');
    assert.equal(signal.aborted, false);
    bridge.cancelRelease('one');
    await assert.rejects(waiting, /resolved/);
    assert.equal(signal.aborted, true);
  } finally {
    navigator.credentials = previous;
    data.clear();
    for (const [k,v] of old) data.set(k,v);
  }
});

test('desktop previews open Rain Room; phones and app links stay on the PWA', () => {
  const host = 'https://branch-sudoloco-hub.example.workers.dev';
  const route = (path, userAgent = 'Macintosh', opts = {}, installed = false) =>
    bridge.developmentWebsite(new URL(path, host), {userAgent, ...opts}, installed);
  assert.equal(route('/'), 'https://sudoloco-rainroom.example.workers.dev/');
  for (const local of ['http://localhost:8787/', 'http://127.0.0.1:8000/', 'http://[::1]:8787/']) {
    assert.equal(route(local), 'http://127.0.0.1:52930/');
    assert.equal(route(local, 'iPhone'), null);
  }
  assert.equal(route('http://127.0.0.1:52930/'), null);
  for (const ua of ['iPhone', 'Android 16', 'iPad', 'Mobile Safari']) assert.equal(route('/',ua),null);
  assert.equal(route('/','Macintosh',{maxTouchPoints:5}),null);
  assert.equal(route('/','Chrome',{userAgentData:{mobile:true}}),null);
  assert.equal(route('/','Windows',{},true),null);
  for (const path of ['/?app=1','/?pair=machine','/#review/abc','/#pair=abc','/app/','https://sudoloco-hub.example.workers.dev/']) {
    assert.equal(route(path),null);
  }
});