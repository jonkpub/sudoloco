import {webkit} from 'playwright'
import assert from 'node:assert/strict'
const browser=await webkit.launch()
try{
 const page=await browser.newPage({viewport:{width:900,height:854}})
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,300))})
 await page.goto(process.argv[2]||'http://127.0.0.1:52928/rowan/')
 await page.waitForFunction(()=>window.ready)
 await page.evaluate(()=>{window.stopLive=true;window.size(640,480)})
 await page.locator('summary').click()
 const toggle=name=>page.locator('details').getByRole('button',{name,exact:true}).click()
 const state=()=>page.evaluate(()=>window.roomLights.state)
 async function measure(name){
  await page.waitForTimeout(720)
  return page.evaluate(name=>{
   window.shoot(...cams[name],2)
   const sample=document.createElement('canvas').getContext('2d')
   sample.drawImage(canvas,0,0,80,60)
   const rgb=sample.getImageData(0,0,80,60).data
   let sum=0
   for(let i=0;i<rgb.length;i+=4)sum+=rgb[i]+rgb[i+1]+rgb[i+2]
   return sum/(80*60*3)
  },name)
 }
 const mixed=await measure('Room')
 await toggle('All off')
 const dark=await measure('Room')
 assert(!Object.values(await state()).some(Boolean))
 for(const [zone,view] of Object.entries({Desk:'Room',Kitchen:'Kitchen',Lounge:'Lounge',Gallery:'Kitchen'})){
  const before=await measure(view)
  await toggle(zone)
  const after=await measure(view)
  assert((await state())[zone]&&after>before+5,zone+' did not illuminate '+view)
  await toggle(zone)
 }
 await toggle('All on')
 const bright=await measure('Room')
 assert(Object.values(await state()).every(Boolean))
 assert(dark>5&&dark<mixed&&mixed<bright)
 assert.deepEqual(errors,[])
 console.log({dark,mixed,bright})
}finally{await browser.close()}
