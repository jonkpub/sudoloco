import fs from 'node:fs'
import {build} from 'esbuild'
const dir='output/sidepane/rowan/'
const s=fs.readFileSync('main.js','utf8').replace('const demo=typing()', 'const demo=await rowan()')
await build({stdin:{contents:"import {rowan} from './rowan/live.js'\n"+s,resolveDir:process.cwd()},bundle:true,minify:true,loader:{'.png':'dataurl','.webp':'dataurl'},outfile:dir+'scene.js'})
fs.cpSync('rowan/runtime',dir,{recursive:true})
let page=fs.readFileSync('rowan/viewer.html','utf8').replace('innerHeight-64','innerHeight-102').replace('innerHeight-64','innerHeight-102').replace("chair=1","arrival=3").replace(/const cams=.*\n/,`const cams={Rowan:[1.87,.83,3.58,-.21,.91,-1.69,47],Portrait:[1.3,.96,1.3,-.2,2.17,-1.69,38],Typing:[-.34,.83,2.05,-1.2,-.43,-1.69,44],Watch:[.173,.477,2.091,-.738,1.175,-1.69,31],Side:[3.61,.45,2.58,-.115,1.433,-1.69,43],Room:[2.98,1.35,4.84,-.256,.798,-1.69,47],'Walk in':[0,1,0,0,0,-1.69,50],Door:[-.51,.79,5.77,-.06,2.84,-1.69,59],Kitchen:[.28,1.32,2.89,-.18,-2.62,-1.69,60],Sink:[.64,1.52,7.12,-.64,-2.64,-1.69,46],Lounge:[-.85,1.17,1.37,-.14,2.22,-1.69,62],West:[0,1.48,-2.17,-.09,1.03,-1.69,54],East:[0,1.48,-2.17,-.09,-1.03,-1.69,54],Shoggoth:[-1.1,13.7,-7,.112,.045,-1.69,48],Towers:[0,1.48,-2.22,.205,.025,-1.69,65],Origin:[0,1.48,-2.23,-.1,.73,-1.69,86],Face:[0,1.48,-2.23,.26,.732,-1.69,36],Laugh:[3.7,2.6,-3.3,.15,.962,-1.69,52],Giant:[0,1.48,-2.23,.042,.67,-1.69,59],Ruin:[-8.45,-7.93,-4.99,-.34,.096,-1.69,57],Depot:[11.9,-1.62,-3.23,-.024,-.77,-1.69,70],Corner:[14.46,-9.66,-7.12,-.498,.68,-1.69,49],Crowd:[-3.79,-10.55,-7.62,-.24,-.877,-1.69,47],Action:[4.44,-9.74,-4.78,-.421,-.283,-1.69,56],Street:[0,1.48,-2.09,-1.04,0,-1.69,56],Junction:[8,-3,-4.5,-.84,-1.12,-1.69,52],Patrol:[3.5,-9.48,-5.81,-.564,0,-1.69,62],Works:[-5.8,-9.6,-6.4,-.75,3.14159,-1.69,62],Loop:[0,1.48,-2.2,-.18,-.93,-1.69,52],Beam:[-1.22,1.99,-2,-.006,.183,-1.69,13]}
`).replace(/let link=.*\n/,'').replace('if(window.ready','if(!window.stopLive&&window.ready').replace('Rainroom · Apartment','Rainroom · Rowan')
page=page.replace('const cams=', 'let timeOffset=0;const cams=')
 .replace('v=c.slice();','v=c.slice();window.arrival?.select(b.textContent==="Walk in");const cue={"Walk in":0,Laugh:10.1,Action:.64,Corner:0,Crowd:0}[b.textContent];if(cue!==undefined)timeOffset=cue-(performance.now()-start)/1000;')
 .replace('(t-start)/1000','(t-start)/1000+timeOffset')
page=page.replaceAll('innerHeight-102','innerHeight-bar.offsetHeight-22')
 .replace('nav{position:fixed;', 'nav{max-height:30vh;overflow-y:auto;position:fixed;')
fs.writeFileSync(dir+'index.html',page)
