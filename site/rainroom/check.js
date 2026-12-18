import {webkit} from 'playwright'
import fs from 'node:fs'
import {poseAt} from './tour.js'
const browser=await webkit.launch()
try{
const page=await browser.newPage({viewport:{width:1400,height:1050}})
page.on('pageerror',e=>console.log(e.message));page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200))})
await page.goto('file://'+process.cwd()+'/Rainroom.html')
await page.waitForFunction(()=>window.ready,null,{timeout:20000})
for(let [name,pose] of Object.entries({
 overhead:[0,1.48,-2.09,1.12,0,-1.69,72,1.25],zenith:[0,1.48,-4,1.56,0,-1.69,85,1.25],
 chair:[2.07,.536,3.82,-.36,.953,-1.69,49,0],seated:[2.9,.88,2.19,-.33,1.32,-1.69,53,0],
 keyboard:[0,.995,.81,-1.155,0,-1.69,63,0],cap:[-.37,.259,.76,-.435,-.21,-1.69,34,.39],mobile:[1.27,1.17,1.01,-1.28,0,-1.69,46,3],
 drinks:[-1.1,1.10,2.68,-.26,.12,-1.69,44,0],glass:[.9,1.46,2.45,-.075,.25,-1.69,53,0],auth:[0,1.48,4.95,-.113,0,-1.69,42,3.97],
 pour:[-1.22,1.99,-2,-.006,.183,-1.69,11,1.91],letters:[-1.22,1.99,-2,-.006,.183,-1.69,11,3.94],bottle:[-1.22,1.99,-2,-.006,.183,-1.69,11,.04],
 closed:[1.99,1.81,4.15,-.27,.455,0],
 lounge:[.95,1.28,1.04,-.13,2.10,-1.69,62,2],
 kitchen:[-.7,1.43,1.7,-.14,-2.65,-1.69,60],
 street:[0,1.48,-2.09,-1.04,0,-1.69,56,1.25],
 night:[.34,1.48,-1.52,-.02,.05,-1.69,56,11.6],front:[0,1.48,4.95,-.113,0,-1.69,42,0]
})){
 await page.evaluate(v=>window.shoot(...v),pose)
 await page.screenshot({path:'output/'+name+'.png'})
}
fs.writeFileSync('output/tracks.json',JSON.stringify(await page.evaluate(()=>window.tracks())))
if(['movie','keys'].includes(process.argv[2])){
 fs.mkdirSync('output/keys',{recursive:true})
 await page.evaluate(()=>window.size(1152,864))
 for(let i=0;i<216;i++){
 const data=await page.evaluate(t=>window.keys(t),i/24)
 fs.writeFileSync('output/keys/'+String(i).padStart(4,'0')+'.jpg',Buffer.from(data,'base64'))
 }
}
if(process.argv[2]==='movie'){
 fs.mkdirSync('output/detail',{recursive:true})
 await page.evaluate(()=>window.size(880,660))
 for(let i=0;i<144;i++){
 let data=await page.evaluate(t=>window.detail(t),i/24)
 fs.writeFileSync('output/detail/'+String(i).padStart(4,'0')+'.jpg',Buffer.from(data,'base64'))
 }
 console.log('Detail complete')

 await page.evaluate(()=>window.size(1152,864))
 fs.mkdirSync('frames',{recursive:true})
 for(let i=0;i<480;i++){
 let data=await page.evaluate(t=>window.movie(t),i/24)
 fs.writeFileSync('frames/'+String(i).padStart(4,'0')+'.jpg',Buffer.from(data,'base64'))
 if(i%48===0)console.log('Frame',i)
 }
}
fs.writeFileSync('output/tour.json',JSON.stringify(Array.from({length:481},(_,i)=>poseAt(i/24))))
if(process.argv[2]==='export')for(const [name,file] of Object.entries({'Desk tequila':'assets/DeskBottle','Desk caballito':'assets/ShotGlass','SudoLoco Tequila':'assets/Tequila','Koi • 錦鯉':'assets/Koi','Notebook':'assets/Laptop','Phone':'assets/Phone','Desk chair':'assets/Chair','Writing desk':'assets/Desk','Lounge':'assets/Lounge','Gallery kitchen':'assets/Kitchen','Paper palm':'assets/Palm','Skyline':'assets/Skyline','Night district':'assets/Street','Apartment':'assets/Apartment','':'Rainroom'})){
 const n=await page.evaluate(o=>window.exportObject(o),name)
 let data=''
 for(let i=0;i<n;i+=2048000)data+=await page.evaluate(i=>window.result.slice(i,i+2048000),i)
 fs.writeFileSync('deliverables/'+file+'.glb',Buffer.from(data,'base64'))
 console.log(file,n)
}
}finally{await browser.close()}
