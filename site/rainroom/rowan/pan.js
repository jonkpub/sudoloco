import {webkit} from 'playwright'
const b=await webkit.launch()
try{
 const p=await b.newPage({viewport:{width:760,height:634}})
 p.on('pageerror',e=>console.error(e.message))
 await p.goto('http://127.0.0.1:52928/rowan/')
 await p.waitForFunction(()=>window.ready)
 for(const a of [1.15,-1.15,1.52,-1.52,0]){
 await p.evaluate(a=>{window.stopLive=true;window.shoot(0,1.48,-2.17,-.18,a,-1.69,54,2)},a)
 await p.locator('canvas').screenshot({path:'output/pan'+a+'.png'})
 }
}finally{await b.close()}
