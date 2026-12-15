import {webkit} from 'playwright'
import assert from 'node:assert/strict'
const b=await webkit.launch()
try {
 const p=await b.newPage({viewport:{width:900,height:820}})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto('http://127.0.0.1:52928/rowan/')
 await p.waitForFunction(()=>window.ready)
 await p.evaluate(()=>{
  const shoot=window.shoot
  window.shoot=(...v)=>{window.lastShot=v;shoot(...v)}
 })
 await p.getByRole('button',{name:'Laugh',exact:true}).click()
 await p.waitForFunction(()=>window.lastShot?.[6]===52)
 const shot=await p.evaluate(()=>{window.stopLive=true;return window.lastShot})
 assert(shot[7]>=10&&shot[7]<12,JSON.stringify(shot))
 const cameras={
  rain:shot.slice(0,7),
  close:[3.7,2.6,-3.3,.212,.962,-1.69,24],
  window:[0,1.48,-2.23,.26,.732,-1.69,36],
  profile:[-6,3,-3.5,.28,.36,-1.69,32]
 }
 for(const [name,cam] of Object.entries(cameras)){
  await p.evaluate(cam=>window.shoot(...cam,13.2),cam)
  await p.locator('canvas').screenshot({path:'output/laugh-'+name+'.png'})
 }
 assert.deepEqual(errors,[])
 console.log('PASS Laugh',shot)
}finally{await b.close()}
