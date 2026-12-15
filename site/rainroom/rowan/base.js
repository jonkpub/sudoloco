import {webkit} from 'playwright'
import fs from 'node:fs'
const b=await webkit.launch()
try{
 const p=await b.newPage()
 p.on('pageerror',e=>console.error(e.message))
 await p.goto('file://'+process.cwd()+'/Rainroom.html')
 await p.waitForFunction(()=>window.ready)
 const tracks=await p.evaluate(()=>window.tracks(true))
 fs.writeFileSync('output/street-phases.json',await p.evaluate(()=>JSON.stringify(window.streetFrames)))
 for(const [name,t] of Object.entries(tracks))if(t.length!==481)throw Error(name+' duplicate track')
 fs.writeFileSync('output/tracks.json',JSON.stringify(tracks))
 const frames=[]
 for(let i=0;i<=432;i+=12){
  const packet=await p.evaluate(i=>JSON.stringify(Array.from({length:Math.min(12,433-i)},(_,j)=>window.sampleBeacon((i+j)/24))),i)
  frames.push(...JSON.parse(packet))
 }
 fs.writeFileSync('output/beacon.json',JSON.stringify(frames))
 const n=await p.evaluate(()=>{window.shoot(0,1.48,-2.23,.042,.67,-1.69,59,9);return window.exportObject('')})
 let data=''
 for(let i=0;i<n;i+=2048000)data+=await p.evaluate(i=>window.result.slice(i,i+2048000),i)
 fs.writeFileSync('output/night/deliverables/Rainroom.glb',Buffer.from(data,'base64'))
}finally{await b.close()}
