'use strict'
const display = document.querySelector('#screen')
const statusText = document.querySelector('#status')
const terminalButton = document.querySelector('#terminal')
const buildStatus = document.querySelector('#build')
const breakButton = document.querySelector('#break')
const fixButton = document.querySelector('#fix')
const canvas = display.querySelector('canvas')
const parentMessage = type => {
  if (parent !== window) parent.postMessage({type}, location.origin)
}
let vm, ready=false, waiting=false, queued
let checking=true, nextEdit
function fit(){
  const box=display.parentElement
  display.style.transform='scale('+Math.min(box.clientWidth/display.offsetWidth,box.clientHeight/display.offsetHeight)+')'
}
new ResizeObserver(fit).observe(display)
window.addEventListener('resize',fit)

// Append an uncompressed newc archive to the original gzip initramfs. The
// installed scripts are public guest files with no host privileges.
function appendScripts(init,entries){
  const bytes = new TextEncoder()
  const chunks = []
  const padded = s => s.padEnd((s.length+3)&~3,'\0')
  for (const [i,[name,body]] of [...entries,['TRAILER!!!','']].entries()) {
    const header = [i+1,0o100755,0,0,1,0,body.length,0,0,0,0,name.length+1,0]
      .map(n=>n.toString(16).padStart(8,'0')).join('')
    chunks.push(padded('070701'+header+name+'\0'),padded(body))
  }
  const extra=bytes.encode(chunks.join(''))
  const offset=(init.byteLength+3)&~3
  const result=new Uint8Array(offset+extra.length)
  result.set(new Uint8Array(init));result.set(extra,offset)
  return result.buffer
}
function send(command){
  if(!ready){queued=command;return}
  vm.serial0_send(command+'\n')
}
function settle({approved, reply, octets=""}) {
  if(!waiting)return
  waiting=false
  // Never write viewer-provided shell text to the serial input.
  if(!/^(?:\\[0-3][0-7]{2}){0,840}$/.test(octets))return send('n:')
  send((reply?'q':approved?'y':'n')+':'+octets)
}
function edit(command) {
  if(checking || !ready){nextEdit=command;return}
  checking=true
  buildStatus.textContent='Checking…'
  breakButton.disabled=fixButton.disabled=true
  send(command)
}
function report(state) {
  checking=false
  buildStatus.textContent=state==='passed'?'Check passed':'Check failed'
  breakButton.disabled=fixButton.disabled=false
  if(parent!==window)parent.postMessage({type:'sl-build', state}, location.origin)
  if(nextEdit){
    const command=nextEdit
    nextEdit=undefined
    edit(command)
  }
}
window.addEventListener('message',e=>{
  if(parent===window || e.origin!==location.origin || e.source!==parent)return
  if(e.data?.type==='sl-terminal')send('t')
  if(e.data?.type==='sl-break')edit('b')
  if(e.data?.type==='sl-fix')edit('f')
  if(e.data?.type==='sl-check')edit('c')
  if(e.data?.type==='sl-diff')send('d')
  if(e.data?.type==='sl-start' && !waiting)send('r')
  if(e.data?.type==='sl-decision' && typeof e.data.approved==='boolean')settle(e.data)
})
terminalButton.onclick=()=>{send('t');display.focus()}
breakButton.onclick=()=>{edit('b');display.focus()}
fixButton.onclick=()=>{edit('f');display.focus()}
document.querySelector('#reboot').onclick=()=>{if(waiting)parentMessage('sl-cancel');location.reload()}
function marker(line) {
  if(line==='SL_READY'){
    ready=true; statusText.textContent='Tiny Core · X11'
    terminalButton.disabled=false
    parentMessage('sl-ready')
    if(queued)send(queued)
  } else if (line==='SL_REQUEST'){
    waiting=true; parentMessage('sl-request')
  } else if(line==='SL_CANCEL'){
    waiting=false; parentMessage('sl-cancel')
  } else if(line==='SL_BUILD_PASSED'){
    report('passed')
  } else if(line==='SL_BUILD_FAILED'){
    report('failed')
  }
}
async function load(file){
  const r=await fetch(file)
  if(!r.ok)throw Error('Missing asset: '+file)
  if(file!=="TinyCore-11.0.iso" || !r.body) return r.arrayBuffer()
  const total=Number(r.headers.get("content-length"))
  const reader=r.body.getReader(), chunks=[]
  let bytes=0
  while(true){
    const {done,value}=await reader.read()
    if(done)break
    chunks.push(value)
    bytes+=value.byteLength
    statusText.textContent=total?"Loading Linux · "+Math.min(100,Math.round(bytes*100/total))+"%":"Loading Linux · "+(bytes/1048576).toFixed(1)+" MB"
  }
  return new Blob(chunks).arrayBuffer()
}
async function boot(){
  const [iso,bios,vga,addon,command,demo]=await Promise.all(
    ['TinyCore-11.0.iso','seabios.bin','vgabios.bin','x-start.sh','x-request.sh','x-demo.sh'].map(load))
  const decoder=new TextDecoder()
  const init=appendScripts(iso.slice(116736,116736+9743073),[
    ['opt/bootsync.sh',decoder.decode(addon)], ['usr/bin/sudoloco',decoder.decode(command)],
    ['usr/bin/demo',decoder.decode(demo)]
  ])
  statusText.textContent='Booting Linux…'
  vm=new V86({
    screen_container:display,wasm_path:'v86.wasm',bios:{buffer:bios},vga_bios:{buffer:vga},
    hda:{buffer:iso},bzimage:{buffer:iso.slice(9861120,9861120+4594112)},initrd:{buffer:init},
    cmdline:'loglevel=3 cde nodhcp norestore xvesa=800x600x32 tsc=reliable',
    memory_size:256*1024*1024,autostart:true,disable_speaker:true
  })
  let text=''
  vm.add_listener('serial0-output-byte',b=>{
    if(b===10){marker(text);text=''}
    else if(b!==13)text=(text+String.fromCharCode(b)).slice(-64)
  })
}
boot().catch(e=>{console.error(e.message);statusText.textContent='Boot failed. Try Reboot.'})
