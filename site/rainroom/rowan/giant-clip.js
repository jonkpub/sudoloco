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
const laugh=process.argv.includes('--laugh')
const dir=laugh?'output/laughframes':close?'output/faceframes':'output/giantframes'
fs.mkdirSync(dir,{recursive:true})
const smooth=x=>{const u=Math.max(0,Math.min(1,x));return u*u*(3-2*u)}
const wide=[0,1.48,-2.23,.042,.67,-1.69,59],sky=[3.7,2.6,-3.3,.15,.962,-1.69,52]
for(let i=Number(process.env.FROM_FRAME||0);i<(laugh?192:432);i++){
 const t=(laugh?10:0)+i/24
 const u=laugh?1:smooth((t-9.55)/1.6)-smooth((t-16.5)/1.5)
 const cam=close?[0,1.48,-2.23,.26,.732,-1.69,36]:wide.map((x,k)=>x+(sky[k]-x)*u)
 const jpg=await p.evaluate(v=>{window.shoot(...v);return document.querySelector('canvas').toDataURL('image/jpeg',.96).split(',')[1]},[...cam,t])
 fs.writeFileSync(dir+'/'+String(i).padStart(4,'0')+'.jpg',Buffer.from(jpg,'base64'))
 if(i%72===0)console.log(i)
}
}finally{await b.close()}
