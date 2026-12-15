import {webkit} from 'playwright'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const browser=await webkit.launch()
try{
 const p=await browser.newPage({viewport:{width:900,height:854}})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto(process.argv[2]||'http://127.0.0.1:52928/rowan/')
 await p.waitForFunction(()=>window.ready)
 await p.getByRole('button',{name:'Door',exact:true}).click()
 await p.evaluate(()=>{window.stopLive=true;window.size(800,600)})
 const shot=async name=>{
  const data=await p.evaluate(()=>{window.shoot(...cams.Door,1);return canvas.toDataURL('image/jpeg',.95).split(',')[1]})
  fs.mkdirSync('output',{recursive:true})
  fs.writeFileSync('output/'+name+'.jpg',Buffer.from(data,'base64'))
  return data
 }
 const box=await p.locator('canvas').boundingBox()
 const point=(x,y)=>[box.x+x*box.width/800,box.y+y*box.height/600]
 const locked=()=>p.evaluate(()=>window.apartmentDoor.locked)
 const red=await shot('locked')
 assert(await locked())
 await p.mouse.move(...point(250,335));await p.mouse.down()
 await p.mouse.move(...point(260,335));await p.mouse.up()
 assert(await locked())
 await p.mouse.click(...point(250,335))
 assert(!await locked())
 const green=await shot('unlocked')
 assert.notEqual(red,green)
 await p.mouse.click(...point(444,183))
 assert.notEqual(await shot('landing'),green)
 await p.mouse.click(...point(400,300))
 assert.equal((await shot('returned'))===green,true)
 await p.mouse.click(...point(250,335))
 assert(await locked())
 assert.deepEqual(errors,[])
 console.log('Door reader, drag, peephole, return and relock passed')
}finally{await browser.close()}
