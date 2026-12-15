import {build} from 'esbuild'
import {webkit} from 'playwright'
import fs from 'node:fs'
const dir='output/sidepane/watch/'
await build({entryPoints:['watch/show.js'],bundle:true,minify:true,loader:{'.png':'dataurl','.webp':'dataurl'},outfile:dir+'watch.js'})
fs.writeFileSync(dir+'index.html',`<!doctype html><meta charset=utf-8><title>Gold Casio · Rainroom</title><style>body{margin:0;background:#fffaee}canvas{display:block;touch-action:none;cursor:grab}nav{position:fixed;bottom:14px;width:100%;text-align:center}button,a{display:inline-block;font:13px system-ui;border:1px solid #211b16;border-radius:20px;padding:6px 12px;margin:2px;color:#211b16;background:#fffaee;text-decoration:none;cursor:pointer}button:hover,a:hover{color:white;background:#211b16}</style><nav></nav><script src="watch.js"></script>`)
const browser=await webkit.launch()
try{
const page=await browser.newPage({viewport:{width:1300,height:1300}})
page.on('pageerror',e=>console.log(e))
await page.goto('file://'+process.cwd()+'/'+dir+'index.html')
await page.evaluate(()=>document.querySelector('nav').hidden=true)
const [lit,glow]=await page.evaluate(()=>window.maps())
fs.writeFileSync('output/lcd_on.png',Buffer.from(lit,'base64'))
fs.writeFileSync('output/spill.png',Buffer.from(glow,'base64'))
await page.screenshot({path:'deliverables/Watch/Night.png'})
fs.writeFileSync('deliverables/Watch/Casio-Night.glb',Buffer.from(await page.evaluate(()=>window.save()),'base64'))
await page.evaluate(()=>window.lighting(false,false))
for(const [s,v] of Object.entries({Face:[Math.PI/2,0,0,.084],Angle:[.96,-.56,-.17,.093],Clasp:[-1.15,.3,0,.09],Profile:[0,Math.PI/2,0,.087],Inside:[.53,-.98,0,.092]})){
 await page.evaluate(p=>window.view(...p),v)
 await page.screenshot({path:'output/'+s+'.png'})
}
fs.writeFileSync('deliverables/Watch/Casio.glb',Buffer.from(await page.evaluate(()=>window.save()),'base64'))
fs.writeFileSync("deliverables/Watch/Casio-Light.glb",Buffer.from(await page.evaluate(()=>window.save(true)),"base64"))
}finally{await browser.close()}
