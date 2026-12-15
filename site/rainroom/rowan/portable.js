import {webkit} from 'playwright'
import fs from 'node:fs'
import {build} from 'esbuild'
const b=await webkit.launch()
try{
 const p=await b.newPage({viewport:{width:1000,height:810}})
 p.on('pageerror',e=>console.log(e.message))
 await p.goto('file://'+process.cwd()+'/deliverables/Rowan/Preview.html')
 await p.waitForFunction(()=>window.ready)
 await p.screenshot({path:'output/offline.png'})
 const src=fs.readFileSync('main.js','utf8').replace('const demo=typing()', 'const demo=await rowan()').replace('const data=await new GLTFExporter()',`
 scene.add(camera)
 scene.traverse(obj=>{
  if(obj.material?.side!==T.BackSide)return
  const a=obj.geometry.index.array.slice()
  for(let i=0;i<a.length;i+=3){const q=a[i];a[i]=a[i+2];a[i+2]=q}
  obj.geometry.setIndex(new T.BufferAttribute(a,1))
  obj.material.side=T.FrontSide
 })
 const data=await new GLTFExporter()`)
 const code=await build({stdin:{contents:"import {rowan} from './rowan/live.js'\n"+src,resolveDir:process.cwd()},bundle:true,write:false,minify:true,loader:{'.png':'dataurl','.webp':'dataurl'}})
 await p.route('**/scene.js*',r=>r.fulfill({contentType:'text/javascript',body:code.outputFiles[0].text}))
 await p.goto('http://127.0.0.1:52928/rowan/')
 await p.waitForFunction(()=>window.ready)
 const n=await p.evaluate(async()=>{window.stopLive=true;window.shoot(1.87,.83,3.58,-.21,.91,-1.69,47,9);return await window.exportObject('')})
 let data=''
 for(let i=0;i<n;i+=2048000)data+=await p.evaluate(i=>window.result.slice(i,i+2048000),i)
 fs.writeFileSync('deliverables/Rowan/Rainroom-Rowan.glb',Buffer.from(data,'base64'))
}finally{await b.close()}
