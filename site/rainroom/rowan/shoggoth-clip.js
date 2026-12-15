import {webkit} from 'playwright'
import fs from 'node:fs'
const b=await webkit.launch()
try{
const p=await b.newPage({viewport:{width:1152,height:864}})
p.on('pageerror',err=>console.log(err.message))
await p.goto('file://'+process.cwd()+'/deliverables/Rowan/Preview.html')
await p.waitForFunction(()=>window.ready)
await p.evaluate(()=>{window.stopLive=true;window.size(1152,864)})
const close=process.argv.includes('--face')
const dir='output/shogframes'
fs.mkdirSync(dir,{recursive:true})
for(let i=0;i<288;i++){
 const t=i/24
 const jpg=await p.evaluate(([t,close])=>{const a=.32*Math.sin(t*Math.PI/6),r=24-3*Math.cos(t*Math.PI/6);window.shoot(-2+r*Math.sin(a),13.5,-30+r*Math.cos(a),.121,a,-1.69,51,t);return document.querySelector('canvas').toDataURL('image/jpeg',.96).split(',')[1]},[t,close])
 fs.writeFileSync(dir+'/'+String(i).padStart(4,'0')+'.jpg',Buffer.from(jpg,'base64'))
 if(i%72===0)console.log(i)
}
}finally{await b.close()}
