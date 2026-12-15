import {webkit} from 'playwright'
const b=await webkit.launch()
try{
const p=await b.newPage({viewport:{width:760,height:715}})
p.on('pageerror',e=>console.log(e.message))
await p.goto('http://127.0.0.1:52928/rowan/')
await p.waitForFunction(()=>window.ready)
for(const t of [.71,1.7,2.1,3.61]){
 await p.evaluate(t=>{window.stopLive=true;window.shoot(-8.45,-7.93,-4.99,-.34,.096,-1.69,57,t)},t)
 await p.locator('canvas').screenshot({path:'output/ruin'+t+'.png'})
}
}finally{await b.close()}
