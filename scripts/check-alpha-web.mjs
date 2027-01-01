// Exercise the staged bundle, including the service worker's exact offline list.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';

const dir = process.argv[2];
assert(dir, 'supply the alpha web directory');
const read = name => readFileSync(join(dir, name), 'utf8');
assert.match(read('index.html'), /<html lang="en" data-profile="alpha">/);
assert.equal(JSON.parse(read('manifest.webmanifest')).id, '/sudoloco-alpha/');
const wasm = new WebAssembly.Module(readFileSync(join(dir, 'app_bg.wasm')));
assert(!WebAssembly.Module.exports(wasm).some(e => e.name === 'stream_input_event'));
assert(!read('app.js').includes('export function stream_input_event'));
const context = {document: {documentElement: {dataset: {profile: 'alpha'}}}};
runInNewContext(read('bridge.js'), context);
const bridge = context.locoBridge;
assert(Object.isFrozen(bridge));
assert.equal(typeof bridge.webauthnAssert, 'function');
assert.equal(typeof bridge.enrollPasskey, 'function');
for (const api of ['ownerInvite', 'reviewTasks', 'streamSetInput', 'copyVaultField',
  'sandboxCheck', 'approveRelease', 'startSignaling', 'pushSubscribe', 'openMachine']) {
  assert(!(api in bridge), api);
}
const events = new Map();
const scope = 'https://phone.example.org/';
let cached;
const worker = {
  self: {
    registration: {scope},
    addEventListener: (name, handler) => events.set(name, handler),
    skipWaiting() {},
  },
  URL, Request,
  caches: {
    async open(name) {
      assert.match(name, /^sudoloco-alpha-[0-9a-f]{16}$/);
      return {addAll: requests => { cached = Array.from(requests, request => request.url); }};
    },
  },
};
// Relative requests resolve against the worker URL in browsers.
worker.Request = class extends Request {
  constructor(path, options) { super(new URL(path, scope), options); }
};
runInNewContext(read('sw.js'), worker);
assert.deepEqual([...events.keys()].sort(), ['activate', 'fetch', 'install']);
let installing;
events.get('install')({waitUntil: promise => { installing = promise; }});
await installing;
const files = readdirSync(dir, {recursive: true, withFileTypes: true})
  .filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name).slice(join(dir, '/').length));
assert(!files.some(name => /signaling|mesh|preview|\.map$/.test(name)));
const expected = [scope, ...files.filter(f => !['sw.js', 'jsQR.LICENSE'].includes(f)).map(f => new URL(f, scope).href)];
assert.deepEqual(cached.sort(), expected.sort());
for (const path of ['api/secret', 'v1/status', '?invite=unused']) {
  events.get('fetch')({
    request: new Request(new URL(path, scope)),
    respondWith: () => assert.fail('the service worker handled a non-shell request'),
  });
}
console.log('Alpha WASM, browser bridge and foreground-only service worker verified.');
