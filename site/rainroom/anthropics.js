import {group,flat,panel,paint,mat} from './kit.js'

// Proportions of the AI monogram from Anthropic's own Apple touch icon.
// https://www.anthropic.com/images/icons/apple-touch-icon.png
function signage(){
 return paint(1536,768,(q,w,h)=>{
   const mark=new Path2D('M32 131.5 L64.7 49.2 H83.4 L115.8 131.5 H97.9 L91 114.4 H57 L50.3 131.5 Z M62.7 98.9 H85.1 L74 70 Z M98.6 49.2 H116.3 L148.3 131.5 H130.1 Z')
   q.textAlign='center';q.font='700 236px Arial, sans-serif'
   for(const [blur,light] of [[73,'#ff1728'],[26,'#ff3c41'],[9,'#ff515b'],[0,'#ffd1c0']]){
     q.shadowColor='#ff2439';q.shadowBlur=blur;q.fillStyle=light
     q.save();q.translate(w/2,220);q.scale(3,3);q.translate(-90,-90)
     q.fill(mark,'evenodd');q.restore()
     q.fillText('anthropics',w/2,575,1320)
   }
 },true)
}

function castConcrete(){
 let state=28624
 const seed=()=>((state=Math.imul(1664525,state)+1013904223>>>0)/4294967296)
 return paint(704,3072,(q,w,h)=>{
   const shade=q.createLinearGradient(0,0,0,h)
   for(const [f,c] of [[0,'#1d1d20'],[.13,'#151517'],[.4,'#202023'],[.73,'#38373b'],[1,'#626167']])shade.addColorStop(f,c)
   q.fillStyle=shade;q.fillRect(0,0,w,h)
   for(let j=0;j<24;j++)for(let i=0;i<8;i++){
     const x=i*88,y=j*128
     q.fillStyle='rgba(175,174,177,'+seed()*.058+')';q.fillRect(x,y,88,128)
     q.fillStyle='#0505095b';q.fillRect(x,y,88,2);q.fillRect(x,y,1,128)
     for(const dx of [10,78]) for(const dy of [12,116])q.fillRect(x+dx,y+dy,2.6,2.6)
   }
   for(let i=0;i<5200;i++){
     q.fillStyle=seed()<.52?'#0a0a1010':'#ffffff06'
     q.fillRect(seed()*w,seed()*h,1+seed()*3,5+seed()*93)
   }
   // Long, nearly blind facade interrupted only by recessed service lights.
   for(let k=0;k<6;k++){
     const x=[59,107,289,409,592,640][k]
     q.fillStyle='#09090d';q.fillRect(x-4,604,10,h-604)
     q.fillStyle='#4c484d';q.fillRect(x+6,604,2,h-604)
     for(let row=0;row<25;row++)if(seed()<.26){
       const y=623+row*95
       q.shadowBlur=14;q.shadowColor='#ff2337';q.fillStyle='#b83c41'
       q.fillRect(x-3,y,7,23+seed()*42);q.shadowBlur=0
     }
   }
   const halo=q.createRadialGradient(w/2,385,16,w/2,380,350)
   halo.addColorStop(0,'#ff28312b');halo.addColorStop(1,'#d1142500')
   q.fillStyle=halo;q.fillRect(0,0,w,840)
 })
}
export function anthropics(city,maps){
 const tower=group(city,'anthropics • Citadel',-2,0,-33)
 const black=0x0a0a0c,shadow=0x151519,stone=0x242428
 const facade=castConcrete()
 const side=maps[1].clone();side.color.setScalar(.075)
 flat(tower,0,3.45,-.22,6.92,30.9,4.47,[side,side,mat(stone),mat(black),facade,facade],'Board-formed concrete')
 flat(tower,0,18.94,-.21,7,.12,4.58,black,'Roof edge')
 flat(tower,0,16.7,2.095,6.93,.1,.28,black,'Overhang')
 flat(tower,0,13.25,2.095,6.93,.16,.28,black,'Recess')
 flat(tower,0,13.15,2.103,5.96,.035,.065,0x9e373a,'Crown slit')
 for(const s of [-1,1]){
   flat(tower,s*3.226,3.45,2.13,.54,30.9,.74,black,'Abutment')
   flat(tower,s*3.226,3.44,2.143,.436,30.78,.76,stone,'Outer pier')
   flat(tower,s*2.82,.58,2.045,.19,25.16,.36,shadow,'Blade')
   flat(tower,s*1.44,.58,2.12,.63,25.16,.41,black,'Shadow gap')
   flat(tower,s*1.44,.55,2.16,.51,25.1,.45,stone,'Core')
   flat(tower,s*2.92,18.78,2.219,.092,.1,.095,0xd0474c,'Clearance light')
 }
 flat(tower,0,.58,2.07,.86,25.16,.18,shadow,'Central spine')
 flat(tower,0,7.94,2.17,.09,10.2,.06,black,'Vertical aperture')
 flat(tower,0,11.55,2.204,.038,2.61,.012,0xbe4446,'Lift signal')
 panel(tower,0,15.07,2.27,6.21,3.09,signage(),'anthropics • neon')
 return tower
}
