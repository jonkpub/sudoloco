import {T,scene} from './kit.js'
import {controls} from './deliverables/controls.mjs'
export function typing(){
 const {keys,press,display,surfaces}=controls(scene,T)
 const word='sudoloco',codes=[...word].map(c=>'Key'+c.toUpperCase()).concat('Enter')
 const moving=[...new Set(codes)].map(c=>keys.get(c))
 function surface(device){
  const original=surfaces[device].material.map.image,canvas=document.createElement('canvas')
  canvas.width=original.width;canvas.height=original.height
  const ctx=canvas.getContext('2d'),{map}=display(device,canvas)
  return draw=>{ctx.drawImage(original,0,0);draw(ctx);map.needsUpdate=true}
 }
 const mac=surface('Mac'),phone=surface('Phone')
 let last=-1
 function run(t){
  const frame=t*24
  for(const key of moving)press(key.name.slice(4),0)
  let count=0
  codes.forEach((code,i)=>{
   const d=frame-(8+7*i)
   if(d>=0&&d<=5)press(code,d<1?d:d<=2?1:Math.max(0,1-(d-2)/3))
   if(d>=1)count++
  })
  if(count===last)return
  last=count
  mac(q=>{
   if(!count)return
   q.fillStyle='#111921';q.fillRect(413,755,450,42)
   q.fillStyle='#f8fbfc';q.font='25px monospace';q.fillText(word.slice(0,count)+(count>8?'  ↵':'▍'),420,783)
  })
  phone(q=>{
   if(!count)return
   q.fillStyle='#f3f2ed';q.fillRect(80,710,600,66)
   q.fillStyle='#17171b';q.font='28px monospace';q.fillText(word.slice(0,count)+(count>8?'  ↵':'▍'),90,752)
  })
 }
 return {moving,run}
}
