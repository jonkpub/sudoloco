import {webkit} from 'playwright'
import fs from 'node:fs'
const b=await webkit.launch()
try{
const p=await b.newPage({viewport:{width:760,height:715}})
p.on('pageerror',e=>console.log(e.message))
await p.goto('http://127.0.0.1:52928/rowan/')
await p.waitForFunction(()=>window.ready)
console.log(await p.evaluate(()=>window.hits))
await p.evaluate(()=>window.stopLive=true)
for(const name of [0,2.9,3.7,5.3,7,8.4,9]){
 await p.evaluate(t=>window.shoot(0,1.48,-2.23,.042,.67,-1.69,59,t),name)
 await p.waitForTimeout(160)
 await p.locator('canvas').screenshot({path:'output/r'+name+'.png'})
}
}finally{await b.close()}
