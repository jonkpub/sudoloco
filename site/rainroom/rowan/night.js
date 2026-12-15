import {webkit} from 'playwright'
import fs from 'node:fs'
const b=await webkit.launch()
try{
const p=await b.newPage({viewport:{width:760,height:715}})
p.on('pageerror',e=>console.log(e.message))
await p.goto('http://127.0.0.1:52928/rowan/')
await p.waitForFunction(()=>window.ready)
console.log(await p.evaluate(()=>window.hits))
for(const name of ['Portrait','Rowan','Junction','Patrol','Street','Beam','Loop','East']){
 await p.getByText(name,{exact:true}).click()
 await p.waitForTimeout(160)
 await p.locator('canvas').screenshot({path:'output/r'+name+'.png'})
}
}finally{await b.close()}
