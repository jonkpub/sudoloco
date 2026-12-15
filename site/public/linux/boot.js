'use strict';
const terminal = new Terminal({
  fontFamily: 'Menlo, Consolas, monospace',
  fontSize: innerWidth < 520 ? 12 : 15,
  lineHeight: 1.2,
  screenReaderMode: true,
  cursorBlink: true,
  scrollback: 800,
  theme: { background: '#090708', foreground: '#fff3d8', cursor: '#ff2063',
    green:'#85f49e', cyan:'#83e7ee', magenta:'#ff2063', brightMagenta:'#ff2063', red:'#ff3975', yellow:'#ffce78',
    brightGreen:'#85f49e', brightCyan:'#83e7ee', brightRed:'#ff3975' }
});
const tty = document.querySelector('#tty');
const state = document.querySelector('#state');
const keys = document.querySelectorAll('footer button');
let ready = false;
let vm;
let waiting = false;
let timer;
let startQueued = false;
const embedded = window.parent !== window;
function tellParent(type) {
  if (embedded) window.parent.postMessage({ type }, location.origin);
}
function request() {
  if (waiting || !ready) return;
  waiting = true;
  state.textContent = 'Waiting for phone';
  keys.forEach(btn => btn.disabled = btn.id !== 'interrupt');
  timer = setTimeout(cancel, embedded ? 120000 : 1000);
  tellParent('sl-request');
}
function cancel() {
  if (!waiting) return;
  tellParent('sl-cancel');
  decide(false);
}
function decide(approved, reply=false, octets="") {
  if (!waiting) return;
  waiting = false;
  clearTimeout(timer);
  // The guest receives a fixed decision code and escaped octets only.
  if (!/^(?:\\[0-3][0-7]{2}){0,840}$/.test(octets)) octets = "";
  vm.serial0_send((reply ? 'q:' : approved ? 'y:' : 'n:') + octets + '\r');
  state.textContent = 'Linux online';
  keys.forEach(btn => btn.disabled = false);
}
function startRequest() {
  if (waiting) return;
  if (!ready) { startQueued = true; return; }
  vm.serial0_send('\x15sudoloco request\r');
}
window.addEventListener('message', event => {
  if (!embedded || event.source !== window.parent || event.origin !== location.origin) return;
  const msg = event.data;
  if (msg?.type === 'sl-start') startRequest();
  if (msg?.type === 'sl-decision' && typeof msg.approved === 'boolean') decide(msg.approved, msg.reply, msg.octets);
});
terminal.open(tty);
function fit() {
  const {width, height} = tty.querySelector('.xterm-screen').getBoundingClientRect();
  if (width && height) terminal.resize(
    Math.max(12,Math.floor((tty.clientWidth-16)*terminal.cols/width)),
    Math.max(2,Math.floor(tty.clientHeight*terminal.rows/height))
  );
}
new ResizeObserver(fit).observe(tty);
fit();
terminal.writeln('\x1b[1;35mSUDOLOCO  /  THE BACK ROOM\x1b[0m');
terminal.writeln('Booting a private Linux VM in this tab…');
terminal.writeln('Closing this window erases its files.');
document.querySelector('#reset').onclick = () => { cancel(); location.reload(); };
keys.forEach(btn => {
  btn.disabled = true;
  btn.onclick = () => {
    if (waiting) cancel();
    else vm.serial0_send(btn.id === 'interrupt' ? '\x03' : btn.dataset.send+'\r');
    terminal.focus();
  };
});
function failed() {
  state.textContent = 'Boot failed';
  terminal.writeln('Could not start this VM. Try Reboot.');
}
window.addEventListener('unhandledrejection', failed);
async function boot() {
  const [bios,vga_bios,bzimage] = await Promise.all(['seabios.bin','vgabios.bin','buildroot-bzimage68.bin'].map(async path => {
    const response = await fetch(path);
    if(!response.ok) throw new Error('Missing boot image');
    return { buffer: await response.arrayBuffer() };
  }));
  terminal.writeln('Starting the guest kernel…');
  vm = new V86({
    wasm_path: 'v86.wasm', bios, vga_bios, bzimage,
    memory_size: 128*1024*1024,
    cmdline: 'tsc=reliable random.trust_cpu=on',
    autostart:true,
    disable_keyboard:true, disable_mouse:true, disable_speaker:true
  });
  // The upstream init script prints instructions for a network card and
  // shared mount. Both are deliberately absent from this guest.
  let pending = '';
  // Only the demo decision and escaped message enter the waiting read.
  // No viewer text is evaluated by the guest shell.
  const init = [
    "hostname sudoloco; echo 'Tacos al pastor     $3' > menu.txt; echo 'Tequila             $7' >> menu.txt; echo 'Inference    $4,200,000' >> menu.txt",
    "sudoloco() { [ \"$1\" = request ] || { echo 'Usage: sudoloco request'; return 1; }; echo 'Demo: waiting for phone...'; IFS= read -r answer; case \"$answer\" in y:*) echo Approved; result=0 ;; q:*) echo 'Replied without approval'; result=2 ;; *) echo Declined; result=1 ;; esac; msg=${answer#*:}; [ -z \"$msg\" ] || printf 'Message: %b\\n' \"$msg\"; return \"$result\"; }"
  ];
  const timeout = setTimeout(() => { if (!ready) failed(); }, 60000);
  vm.add_listener('serial0-output-byte', byte => {
    if (ready) {
      pending = (pending + String.fromCharCode(byte)).slice(-28);
      if (pending.endsWith('Demo: waiting for phone...\r\n')) request();
      terminal.write(new Uint8Array([byte]));
      return;
    }
    pending = (pending + String.fromCharCode(byte)).slice(-12);
    if (!pending.endsWith('~% ')) return;
    pending = '';
    if (init.length) {
      vm.serial0_send(init.shift()+'\r');
      return;
    }
    clearTimeout(timeout);
    ready = true;
    state.textContent = 'Linux online';
    document.body.classList.add('ready');
    keys.forEach(btn => btn.disabled=false);
    terminal.reset();
    terminal.writeln('\x1b[1;35mSUDOLOCO  /  THE BACK ROOM\x1b[0m');
    terminal.writeln('Files vanish on reboot or close.');
    terminal.writeln('Try cat menu.txt or sudoloco request');
    terminal.writeln('');
    vm.serial0_send('\r');
    tellParent('sl-ready');
    if (startQueued) startRequest();
  });
  terminal.onData(data => {
    if (waiting) { if (data === '\x03') cancel(); }
    else if (ready) vm.serial0_send(data);
  });
}
boot().catch(failed);
