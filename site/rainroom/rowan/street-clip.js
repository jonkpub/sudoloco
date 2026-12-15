import {webkit} from 'playwright'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
const b=await webkit.launch()
try{
 const p=await b.newPage()
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.goto('file://'+process.cwd()+'/deliverables/Rowan/Preview.html')
 await p.waitForFunction(()=>window.ready,null,{timeout:60000})
 await p.evaluate(()=>{window.stopLive=true;window.size(1152,864)})
 const stream=spawn('ffmpeg',['-loglevel','error','-f','image2pipe','-framerate','24','-c:v','mjpeg','-i','-','-c:v','libx264','-threads','4','-pix_fmt','yuv420p','-crf','16','-movflags','+faststart','-y','deliverables/Rowan/Street.mp4'],{stdio:['pipe','ignore','inherit']})
 const done=once(stream,'close')
 try{
  for(const [name,start,seconds,dx] of [['Loop',2,2.5,0],['Depot',4.5,2.5,.6],['Crowd',0,3,.43],['Corner',0,5,.62],['Action',.62,5,.35],['Works',5,2.5,0]]){
   const cam=await p.evaluate(name=>cams[name],name)
   for(let i=0;i<seconds*24;i++){
    const u=i/(seconds*24)
    const jpg=await p.evaluate(v=>{window.shoot(...v);return document.querySelector('canvas').toDataURL('image/jpeg',.96).split(',')[1]},[cam[0]+dx*u,...cam.slice(1),start+i/24])
    if(!stream.stdin.write(Buffer.from(jpg,'base64')))await once(stream.stdin,'drain')
   }
   console.log(name)
  }
 }finally{stream.stdin.end()}
 assert.equal((await done)[0],0);assert.deepEqual(errors,[])
}finally{await b.close()}
