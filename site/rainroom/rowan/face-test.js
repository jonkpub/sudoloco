import {webkit} from 'playwright'
import assert from 'node:assert/strict'
const b=await webkit.launch()
try{
 const p=await b.newPage()
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto('file://'+process.cwd()+'/deliverables/Rowan/Preview.html')
 await p.waitForFunction(()=>window.ready)
 await p.evaluate(()=>{window.stopLive=true;window.size(840,630)})
 const tests=await p.evaluate(()=>{
  const sample=window.sampleBeacon
  const start=sample(0),a=sample(8.4),b=sample(9)
  window.setGiantFace({open:1,lookX:1})
  const changed=sample(8.4)
  window.setGiantFace()
  const verts=(f,n)=>f.shapes['Beacon • '+n]
  return [
   JSON.stringify(start.shapes)===JSON.stringify(sample(18).shapes),
   verts(a,'lip opening').some((v,i)=>v!==verts(changed,'lip opening')[i]),
   verts(a,'pupils').some((v,i)=>v!==verts(changed,'pupils')[i]),
   verts(b,'pupils').some((v,i)=>v!==verts(a,'pupils')[i]),
   ['near','far'].every(side=>verts(sample(13.2),side+' digit 1').at(-2)>9),
   sample(13.2).blue===1,
   sample(8.5).blue===0&&b.blue===1
  ]
 })
 console.log(tests);assert(tests.every(Boolean))
 for (const t of [3.84,8.4,9]){
  await p.evaluate(t=>window.shoot(0,1.48,-2.23,.26,.732,-1.69,36,t),t)
  await p.locator('canvas').screenshot({path:'output/face-'+t+'.png'})
 }
 assert.deepEqual(errors,[])
}finally{await b.close()}
