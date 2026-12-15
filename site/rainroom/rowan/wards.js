import {webkit} from 'playwright'
import fs from 'node:fs'
const b=await webkit.launch()
try{
 const p=await b.newPage()
 await p.goto('http://127.0.0.1:52928/rowan/')
 await p.waitForFunction(()=>window.ready)
 const n=await p.evaluate(()=>{window.stopLive=true;return window.exportObject('Outer wards')})
 let data=''
 for(let i=0;i<n;i+=2048000)data+=await p.evaluate(i=>window.result.slice(i,i+2048000),i)
 fs.writeFileSync('output/wards.glb',Buffer.from(data,'base64'))
}finally{await b.close()}
