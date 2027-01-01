import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../crates/app/web/bridge.js', import.meta.url), 'utf8');

function phone() {
  const data = new Map([['sudoloco.devices.v1', JSON.stringify([{node: 'dev', name: 'Development'}])]]);
  let prompts = 0;
  const scope = {
    document: {documentElement: {dataset: {profile: 'alpha'}}},
    localStorage: {getItem: k => data.get(k), setItem: (k,v) => data.set(k,v)},
    location: {origin: 'https://phone.example.org', hostname: 'phone.example.org'},
    navigator: {standalone: true, credentials: {
      async create() { prompts++; throw new Error('test user cancelled'); },
    }},
    crypto, URL, TextEncoder, Uint8Array, btoa, atob,
  };
  scope.window = scope;
  runInNewContext(source, scope);
  return {bridge: scope.locoBridge, data, scope, prompts: () => prompts};
}

test('alpha bridge exports only phone pairing, decisions and display helpers', () => {
  const {bridge} = phone();
  assert.ok(Object.isFrozen(bridge));
  assert.deepEqual(Object.keys(bridge).sort(), [
    'activateHost', 'appearance', 'auditKey', 'darkMode', 'deviceSeed', 'enrollPasskey',
    'forgetHost', 'isStandalonePwa', 'nowSecs', 'pairedHosts', 'readPairClipboard',
    'rememberHost', 'scanQrCode', 'selectionTick', 'sleep', 'startProtected', 'webauthnAssert',
  ]);
  for (const method of Object.values(bridge)) assert.equal(typeof method, 'function');
});

test('alpha rejects non-standalone and parent-domain enrollment before prompting', async () => {
  const {bridge, scope, prompts} = phone();
  const rp = scope.location.hostname;
  await assert.rejects(bridge.enrollPasskey('example.org'), /exact host/);
  await assert.rejects(bridge.enrollPasskey('wrong.example.org'), /exact host/);
  scope.navigator.standalone = false;
  await assert.rejects(bridge.enrollPasskey(rp), /Home Screen/);
  assert.equal(prompts(), 0);
  scope.navigator.standalone = true;
  await assert.rejects(bridge.enrollPasskey(rp), /test user cancelled/);
  assert.equal(prompts(), 1);
});

test('a separate alpha profile never adopts development devices or replaces its host', async () => {
  const {bridge, data, scope} = phone();
  const before = data.get('sudoloco.devices.v1');
  assert.equal(bridge.pairedHosts(), '[]');
  const save = name => bridge.rememberHost(name, name, 'fixture', 'id', scope.location.hostname, 'key');
  await save('linux');
  for (const name of ['linux', 'other']) await assert.rejects(save(name), /already paired/);
  assert.deepEqual(JSON.parse(bridge.pairedHosts()), [{node:'linux', name:'linux'}]);
  assert.equal(data.get('sudoloco.devices.v1'), before);
});

test('an assertion requires the stored host, matching origin and foreground app', async () => {
  const {bridge, scope, data} = phone();
  const rp = scope.location.hostname;
  await bridge.rememberHost('linux', 'Linux', 'fixture', 'AQID', rp, 'key');
  let prompted = 0;
  scope.navigator.credentials.get = async ({publicKey}) => {
    prompted++;
    assert.equal(publicKey.rpId, rp);
    assert.equal(publicKey.userVerification, 'required');
    assert.deepEqual([...publicKey.allowCredentials[0].id], [1,2,3]);
    throw new Error('test user cancelled');
  };
  await assert.rejects(bridge.webauthnAssert('BAUG', 'other'), /Pair this device/);
  scope.navigator.standalone = false;
  await assert.rejects(bridge.webauthnAssert('BAUG', 'linux'), /Home Screen/);
  scope.navigator.standalone = true;
  scope.location.origin = 'https://' + rp + ':8443';
  await assert.rejects(bridge.webauthnAssert('BAUG', 'linux'), /exact host/);
  assert.equal(prompted, 0);
  scope.location.origin = 'https://' + rp;
  await assert.rejects(bridge.webauthnAssert('BAUG', 'linux'), /test user cancelled/);
  assert.equal(prompted, 1);
  assert.equal(JSON.parse(data.get('sudoloco.alpha.devices.v1')).length, 1);
});

test('alpha startup rejects insecure pages, non-default ports and frames', () => {
  for (const page of [{protocol:'http:'}, {port:'8080'}, {frame:true}]) {
    const {bridge, scope} = phone();
    Object.assign(scope.location, {protocol:'https:', port:'', ...page});
    scope.top = page.frame ? {} : scope;
    const status = {};
    scope.document.getElementById = () => status;
    bridge.startProtected(() => assert.fail('did not block unsafe startup'));
    assert.match(status.textContent, /HTTPS on its own host/);
  }
});

test('forget on the phone is explicit and preserves the development pairing', async () => {
  const {bridge, data, scope} = phone();
  const dev = data.get('sudoloco.devices.v1');
  let reloads = 0;
  scope.document.documentElement.classList = {add() {}};
  scope.location.reload = () => reloads++;
  scope.localStorage.removeItem = key => data.delete(key);
  scope.confirm = () => false;
  await bridge.rememberHost('linux', 'Linux', 'fixture', 'AQID', scope.location.hostname, 'key');
  await bridge.forgetHost('linux');
  assert.equal(JSON.parse(bridge.pairedHosts()).length, 1);
  assert.equal(reloads, 0);
  scope.confirm = question => question.includes('loco revoke');
  await bridge.forgetHost('linux');
  assert.equal(bridge.pairedHosts(), '[]');
  assert.equal(reloads, 1);
  assert.equal(data.get('sudoloco.devices.v1'), dev);
});
