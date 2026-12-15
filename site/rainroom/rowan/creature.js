import {build} from 'esbuild'
import {webkit} from 'playwright'
import fs from 'node:fs'
const b=await webkit.launch()
try{
const p=await b.newPage()
const source=`
import {shoggoth} from './shoggoth.js'
import {T,group,scene} from './kit.js'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
const tower=group(scene,'anthropics • Citadel')
const steps=[],tracks=[]
shoggoth(scene,(obj,run)=>steps.push({obj,run}))
const root=tower.children[0]
for(const {obj,run} of steps){
 const samples=Array.from({length:289},(_,i)=>{run(i/24);return [i/24,...obj.position,...obj.quaternion,...obj.scale]})
 for(const [prop,offset,n] of [['position',1,3],['quaternion',4,4],['scale',8,3]]){
  const data=samples.map(v=>v.slice(offset,offset+n))
  if(!data.some(v=>v.some((x,j)=>x!==data[0][j])))continue
  const K=n===4?T.QuaternionKeyframeTrack:T.VectorKeyframeTrack
  tracks.push(new K(obj.uuid+'.'+prop,samples.map(v=>v[0]),data.flat()))
 }
 run(0)
}
window.save=async()=>{
 const binary=await new GLTFExporter().parseAsync(root,{binary:true,animations:[new T.AnimationClip('Coil • 12 seconds',12,tracks)]})
 const reader=new FileReader()
 return new Promise(ok=>{reader.onload=()=>ok(reader.result.split(',')[1]);reader.readAsDataURL(new Blob([binary]))})
}
`
const code=await build({stdin:{contents:source,resolveDir:process.cwd()},bundle:true,minify:true,write:false,loader:{'.png':'dataurl','.webp':'dataurl'}})
await p.addScriptTag({content:code.outputFiles[0].text})
fs.writeFileSync('deliverables/Rowan/Shoggoth.glb',Buffer.from(await p.evaluate(()=>window.save()),'base64'))
}finally{await b.close()}
