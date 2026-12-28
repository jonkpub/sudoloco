import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const mod = new WebAssembly.Module(readFileSync(new URL('./dist/app.wasm',import.meta.url)));
assert.deepEqual(WebAssembly.Module.imports(mod),[]);
const e = new WebAssembly.Instance(mod,{}).exports;
e.__wasm_call_ctors?.();
let s=e.initial();assert.equal(s,16);
for(const action of [10,11,12,13,14])assert.equal(e.reduce(e.reduce(s,action),action),s);
s=e.reduce(e.reduce(s,20),14);assert.equal(e.island_mode(s),1);assert.equal(e.panel_open(s,256),1);
for(let a=1;a<=4;a++){s=e.reduce(s,a);assert.equal(e.active_tab(s),a-1);assert.equal(e.island_mode(s),1);assert.equal(e.panel_open(s,256),1)}
const n=e.markup(0,0),p=e.blood_alloc(n,16);assert(p>0);assert.equal(e.markup(p,n),n);const html=new TextDecoder().decode(new Uint8Array(e.memory.buffer,p,n));e.blood_free(p,n);
assert(html.includes('Preview data only'));assert(html.includes('No host is paired'));assert(!html.includes('<canvas'));
console.log('WASM reducer, no imports, retained-view markup checks passed');
