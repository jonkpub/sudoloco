import {webkit} from 'playwright'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const b=await webkit.launch()
try{
 const p=await b.newPage({viewport:{width:900,height:854}})
 const errors=[]
 p.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,125))})
 await p.goto(process.argv[2]||'http://127.0.0.1:52928/rowan/')
 await p.waitForFunction(()=>window.ready,null,{timeout:60000})
 await p.evaluate(()=>{window.stopLive=true;window.size(1100,825)})
 const shots={Corner:[0,1.6,3.8],Crowd:[0,3,7],Action:[1.21,2.125],Depot:[1],Loop:[3],Junction:[2],Works:[1.65],Street:[0]}
 for(const [name,times] of Object.entries(shots)){
  await p.getByRole('button',{name,exact:true}).click()
  assert(await p.getByRole('button',{name,exact:true}).evaluate(e=>e.classList.contains('active')))
  for(const t of times){
   const png=await p.evaluate(t=>{window.shoot(...v,t);return document.querySelector('canvas').toDataURL().split(',')[1]},t)
   fs.writeFileSync('output/street-'+name+'-'+t+'.png',Buffer.from(png,'base64'))
  }
 }
 assert.deepEqual(errors,[])
 console.log('PASS',Object.keys(shots))
}finally{await b.close()}
