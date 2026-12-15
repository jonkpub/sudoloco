import {group,slab,paint,top,cyl} from './kit.js'
export const travel=.006
const rows=[
 'Escape F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 Power',
 'Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace',
 'Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash',
 'CapsLock KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter',
 'ShiftLeft KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight',
 'Fn ControlLeft AltLeft MetaLeft Space MetaRight AltRight ArrowLeft ArrowUp ArrowRight']
const marks=[
 'esc ☀ ☼ ▥ ⌕ ♬ ☾ ◀◀ ▷ ▶▶ ◌ ◁ ◀ ◎',
 '~` !1 @2 #3 $4 %5 ^6 &7 *8 (9 )0 _- += delete',
 'tab Q W E R T Y U I O P {[ }] |\\',
 'caps_lock A S D F G H J K L :; "\' return',
 'shift Z X C V B N M <, >. ?/ shift',
 'fn control option command _ command option ◀ ▲ ▶']
const weights={Space:5.7,MetaLeft:1.26,MetaRight:1.26,ShiftLeft:2.22,ShiftRight:2.76,CapsLock:1.76,Tab:1.5,Backslash:1.5,Enter:2.24,Backspace:2}
export function keyboard(p){
 const bed=group(p,'Keyboard',0,.065,-.185),keys=[]
 for(let j=0;j<6;j++){
  const row=rows[j].split(' '),u=1.45/row.reduce((a,k)=>a+(weights[k]||1),0)
  let x=-.725
  row.forEach((code,i)=>{
   const w=u*(weights[code]||1),z=(j-2.5)*.095
   const split=code==='ArrowUp',half=code.startsWith('Arrow')
   keys.push({code,x:x+w/2,z:z+(split?-1:1)*(half?.02375:0),w,h:half?.0475:.095,label:marks[j].split(' ')[i].replace('_',' ')})
   if(split)keys.push({code:'ArrowDown',x:x+w/2,z:z+.02375,w,h:.0475,label:'▼'})
   x+=w
  })
 }
 const atlas=paint(3072,2048,q=>{
  keys.forEach(({code,label,w,h},i)=>{
   q.save();q.translate(i%12*256+128,Math.floor(i/12)*256+128)
   q.scale(256/(w-.018),256/(h-.018))
   q.fillStyle='#f5f4ef';q.textAlign='center';q.textBaseline='middle'
   const type=(s,y,size,x=0)=>{q.font='500 '+size+'px system-ui';q.fillText(s,x,y)}
   if(label.length===2&&code!=="Fn") {type(label[0],-.017,.021);type(label[1],.015,.021)}
   else if(/^F\d/.test(code)){type(label,-.011,.025);type(code,.021,.013)}
   else if(/^(Alt|Meta|Control)/.test(code)){type(label,.019,.014);type(code.startsWith('Alt')?'⌥':code.startsWith('Meta')?'⌘':'⌃',-.016,.021)}
   else type(label,0,label.length>1?.015:code.startsWith('Arrow')?.017:.029)
   q.restore()
  })
 },true)
 for(const [i,{code,label,x,z,w,h}] of keys.entries()){
  slab(bed,x,.0005,z,w-.003,.001,h-.003,.011,0x121215)
  const cap=group(bed,'Cap_'+code,x,.006,z)
  cap.userData={code,travel}
  slab(cap,0,.001,0,w-.008,.011,h-.008,.01,0x101015)
  slab(cap,0,.006,0,w-.011,.002,h-.011,.009,0x53545b)
  slab(cap,0,.007,0,w-.014,.0016,h-.014,.008,0x25262d)
  const face=top(cap,0,.008,0,w-.018,h-.018,atlas,'Legend_'+code)
  face.geometry=face.geometry.clone()
  const uv=face.geometry.attributes.uv
  for(let k=0;k<4;k++)uv.setXY(k,(i%12+uv.getX(k))/12,(7-Math.floor(i/12)+uv.getY(k))/8)
  if(code==='KeyF'||code==='KeyJ')slab(cap,0,.0085,.026,.022,.0018,.004,.002,0x77777b)
  if(code==='CapsLock')cyl(cap,-w/2+.022,.008,-.024,.004,.001,0x98bca2)
  if(code==='Power')cyl(cap,0,.0085,0,.027,.0015,0x17171c)
  if(code==='Power')cyl(cap,0,.0094,0,.024,.001,0x303036)
 }
 return bed
}
