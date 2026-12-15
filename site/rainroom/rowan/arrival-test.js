import {webkit} from 'playwright'
import assert from 'node:assert/strict'
const b=await webkit.launch()
try{
 const p=await b.newPage({viewport:{width:900,height:854}})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,220))})
 await p.goto(process.argv[2]||'http://127.0.0.1:52928/rowan/')
 await p.waitForFunction(()=>window.ready,null,{timeout:60000})
 const click=name=>p.getByRole('button',{name,exact:true}).click()
 await p.evaluate(()=>{window.stopLive=true;window.size(800,600)})
 await click('Walk in')
 async function sample(t){
  const state=await p.evaluate(t=>{
   window.shoot(...cams['Walk in'],t)
   return [window.arrival.active,window.apartmentDoor.locked,window.arrival.angle]
  },t)
  assert.equal(state[0],true)
  assert.equal(state[1],t<3.13||t>=10.62,'lock at '+t)
  assert.equal(state[2]>0,t>4.32&&t<10.35,'hinge at '+t)
 }
 for(const t of [0,2,3.09,3.2,4.3,4.9,5.7,6.3,7.8,8.45,9.5,10.3,10.46,10.61,10.63,12,14.6,14.8,15.4,16.3,17,19])await sample(t)
 await click('Walk in');await sample(0);await sample(6)
 await click('Door')
 assert.deepEqual(await p.evaluate(()=>[window.arrival.active,window.arrival.angle,window.apartmentDoor.locked]),[false,0,true])
 assert.deepEqual(errors,[])
 console.log('Scan, entry, delayed lock, replay and exit passed')
}finally{await b.close()}
