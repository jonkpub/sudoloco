// Browser ABI only: Blood owns markup, actions, and state. No network client.
const mount = document.getElementById('mount');
try {
 const result = await WebAssembly.instantiate(await (await fetch('./app.wasm')).arrayBuffer(), {});
 const e = result.instance.exports;
 e.__wasm_call_ctors?.();
 const n = e.markup(0, 0) >>> 0, p = e.blood_alloc(n, 16) >>> 0;
 if (!p || e.markup(p,n) !== n) throw Error('invalid view');
 mount.innerHTML = new TextDecoder().decode(new Uint8Array(e.memory.buffer,p,n)); e.blood_free(p,n);
 let state = e.initial() >>> 0;
 const select = (q) => [...mount.querySelectorAll(q)];
 const panels = select('[data-panel]'), controls = select('[data-expanded]'), tabs=select('[data-tab]'), nav=select('[data-nav]'), modes=select('[data-mode]');
 function paint() {
  for (const element of panels) { const open=Boolean(e.panel_open(state, Number(element.dataset.panel))); element.dataset.open=String(open); element.inert=!open; }
  for (const element of controls) element.setAttribute('aria-expanded',String(Boolean(e.panel_open(state, Number(element.dataset.expanded)))));
  for (const element of tabs) element.hidden=Number(element.dataset.tab)!==e.active_tab(state);
  for (const element of nav) { if(Number(element.dataset.nav)===e.active_tab(state)) element.setAttribute('aria-current','page'); else element.removeAttribute('aria-current'); }
  for (const element of modes) element.hidden=Number(element.dataset.mode)!==e.island_mode(state);
  mount.dataset.mode=String(e.island_mode(state));
 }
 mount.addEventListener('click',ev=>{const button=ev.target.closest('button[data-action]');if(!button||button.disabled)return;state=e.reduce(state,Number(button.dataset.action))>>>0;paint();});
 paint();document.documentElement.dataset.ready='true';
} catch(e) { mount.textContent='Preview unavailable. Reload to retry.'; console.error(e); }
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(()=>{});
