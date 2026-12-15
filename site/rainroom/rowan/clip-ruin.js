import {webkit} from 'playwright'
import fs from 'node:fs'
const b=await webkit.launch()
try{
const p=await b.newPage({viewport:{width:1152,height:864}})
p.on('pageerror',err=>console.log(err.message))
await p.goto('http://127.0.0.1:52928/rowan/')
await p.waitForFunction(()=>window.ready)
await p.evaluate(()=>{window.stopLive=true;window.size(1152,864)})
const shots=[

[1.3,.96,1.3,-.2,2.17,38, -.13,.11],
[0,1.48,-2.22,.205,.025,65,.44,0],
[8,-3,-4.5,-.84,-1.12,52,.87,0],
[8,-8.01,-5.23,-.39,-.15,51,.53,.2],
[-8.45,-7.93,-4.99,-.34,.096,57,-.59,.28],
[-1.22,1.99,-2,-.006,.183,14,.064,0],
[-.34,.83,2.05,-1.2,-.43,44,.08,.036],
[1.87,.83,3.58,-.21,.91,47,-.19,.07]]
fs.mkdirSync('output/rowframes',{recursive:true})
for(let i=288;i<360;i++){
 let [x,y,z,a,c,f,dx,dz]=shots[Math.floor(i/72)],u=(i%72)/72
 const jpg=await p.evaluate(v=>{window.shoot(...v);return document.querySelector('canvas').toDataURL('image/jpeg',.96).split(',')[1]},[x+dx*u,y,z+dz*u,a,c,-1.69,f,i<144&&i>=72?(i-72)/24:i/24])
 fs.writeFileSync('output/rowframes/'+String(i).padStart(4,'0')+'.jpg',Buffer.from(jpg,'base64'))
 if(i%72===0)console.log(i)
}
}finally{await b.close()}
