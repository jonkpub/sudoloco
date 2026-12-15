import {openai} from './openai.js'
import {anthropics} from './anthropics.js'
import {google} from './google.js'
import {railway} from './railway.js'
import {outskirts} from './outskirts.js'
import {T,scene,group,box,flat,top,cyl,ball,rod,ink,panel,paint,atlas,rnd,mat} from './kit.js'
const g=v=>v*65793
function glass(seed,style){
return paint(384,1536,(q,w,h)=>{
const grad=q.createLinearGradient(0,0,54,h)
grad.addColorStop(0,'#202022');grad.addColorStop(.48,'#303033');grad.addColorStop(.82,'#68686c');grad.addColorStop(1,'#4c4c4e');q.fillStyle=grad;q.fillRect(0,0,w,h)
for(let i=0;i<14;i++){q.fillStyle='rgba(0,0,0,'+rnd()*.2+')';q.fillRect(i*28,0,27,h)}
for(let j=0;j<83;j++){
let y=10+j*18,bright=rnd()>.53
q.fillStyle='#11111444';q.fillRect(0,y-2,w,10)
for(let i=0;i<15;i++){
 let x=12+i*24,b=rnd()
 if(b<(bright?.68:.94))continue
 q.fillStyle='rgba(248,249,248,'+(.28+rnd()*.72)+')'
 q.fillRect(x,y,style===1?23:9+rnd()*12,style===2?3:4+rnd()*4)
}
if(j%6===1){q.fillStyle='#17171a77';q.fillRect(0,y+12,w,3)}
}
for(let x=0;x<384;x+=style===1?92:186){
 q.fillStyle='#0b0b0c99';q.fillRect(x,0,5,h);q.fillStyle='#ffffff22';q.fillRect(x+5,0,2,h)
}
q.strokeStyle='#0d0d0e';q.lineWidth=9;q.strokeRect(0,0,w,h)
for(let i=0;i<10000;i++){q.fillStyle=rnd()<.5?'#ffffff0a':'#0000000a';q.fillRect(rnd()*w,rnd()*h,2,3)}
})}
function glow(color){
return paint(128,128,(q,w,h)=>{let v=q.createRadialGradient(64,64,0,64,64,64);v.addColorStop(0,color);v.addColorStop(.45,color+'44');v.addColorStop(1,color+'00');q.fillStyle=v;q.fillRect(0,0,w,h)},true)}
export function city(){
const city=group(scene,'Skyline'),sky=paint(2048,1024,(q,w,h)=>{
let grad=q.createLinearGradient(0,0,0,h)
for(let [s,c] of [[0,'#17171a'],[.35,'#252529'],[.54,'#77777b'],[.68,'#c8c4cc'],[1,'#545456']])grad.addColorStop(s,c)
q.fillStyle=grad;q.fillRect(0,0,w,h)
for(let i=0;i<230;i++){let x=rnd()*w,y=rnd()*h,r=50+rnd()*190,l=q.createRadialGradient(x,y,0,x,y,r);l.addColorStop(0,i%2?'#ffffff13':'#0000001d');l.addColorStop(1,'#88888800');q.fillStyle=l;q.fillRect(x-r,y-r,r*2,r*2)}
let data=q.getImageData(0,0,w,h);for(let i=0;i<data.data.length;i+=4){let n=rnd()*10-5;for(let j=0;j<3;j++)data.data[i+j]+=n}q.putImageData(data,0,0)
})
sky.side=T.DoubleSide
// Continue the wall into a rounded roof. Keep the horizon UVs and let
// the upper cloud band wrap up to a single dark zenith.
const cloud=sky.map.image,ctx=cloud.getContext('2d')
const fade=ctx.createLinearGradient(0,0,0,58)
fade.addColorStop(0,'#17171a');fade.addColorStop(1,'#17171a00')
ctx.fillStyle=fade;ctx.fillRect(0,0,cloud.width,58)
// Blend the two texture edges where the panorama wraps behind the viewer.
const seam=ctx.createLinearGradient(0,0,112,0)
seam.addColorStop(0,'#17171a');seam.addColorStop(1,'#17171a00')
ctx.save()
for(let i=0;i<2;i++){
 ctx.fillStyle=seam;ctx.fillRect(0,0,112,cloud.height)
 ctx.translate(cloud.width,0);ctx.scale(-1,1)
}
ctx.restore()
const rings=[new T.Vector2(0,-54.5),new T.Vector2(84,-54.5),new T.Vector2(84,39)]
const levels=[0,0,93.5/115]
for(let i=1;i<=32;i++){
 const a=i*Math.PI/64
 rings.push(new T.Vector2(i===32?0:84*Math.cos(a),39+62*Math.sin(a)))
 levels.push(1-(1-levels[2])*(1-i/32))
}
const shell=new T.LatheGeometry(rings,128)
const uv=shell.attributes.uv
for(let i=0;i<uv.count;i++)uv.setY(i,levels[i%levels.length])
const dome=new T.Mesh(shell,sky)
dome.name='Typhoon sky';city.add(dome)
const maps=Array.from({length:9},(_,i)=>glass(i,i%3))
let pearl=glow('#fdfaff'),red=glow('#ff6775')
function tower(n,x,z,w,y,d,angle=0,k=0){
 if(z>-15){
 const target=n.startsWith('Rooftops')?-15:n==='Landing pad'?-16.5:-17.3
 const scale=(4.95-target)/(4.95-z)
 x*=scale; y=1.48+(y-1.48)*scale; z=target
}
let a=group(city,n,x,y,z);a.rotation.y=angle
 let h=y+12
 flat(a,0,-h/2,0,w,h,d,[maps[(k+1)%9],maps[(k+2)%9],mat(0x525254),mat(ink),maps[k%9],maps[(k+3)%9]],'Curtain wall')
 for(let side of [-1,1])flat(a,side*w/2,-h/2,d/2,.045,h,.045,ink)
 box(a,0,.04,0,w+.075,.09,d+.075,0x343436,'Cornice',.028)
 box(a,-w*.09,.15,0,w*.58,.21,d*.64,0x2c2c2e,'Lift',.025)
 let X=(rnd()-.5)*w*.63,H=.3+rnd()*1.05
 cyl(a,X,H/2+.2,0,.023,H,0x0c0c0e)
 ball(a,X,H+.2,0,.045,.045,.045,k%3?0xfffafa:0xfe8491)
 panel(a,X,H+.2,.06,.5,.5,k%3?pearl:red)
 return a
}
for(let i=0;i<40;i++){
 const a=tower('Old district '+i,(i-20)*3.05,-38-rnd()*13,1.6+rnd()*2.6,-1+rnd()*4,3,rnd()*.4, i)
}
for(let i=-9;i<=9;i++)if(Math.abs(i)>3)tower('High rise '+i,i*3.6,-21-rnd()*8,2.6+rnd(),1+rnd()*5,3,.26,i+10)
tower('Relay',-8.6,-16,2.9,1.64,2.7,-.27,1)
tower('Beacon',-6.55,-25,1.83,2.39,2,.22,4)
let west=tower('West spire',-3.18,-25,1.28,3.35,1.64,.38,2)
tower('Central',-1.1,-26,2.18,3.09,2.27,-.59,5)
tower('North',4,-26,3,6.9,3,-.24,0)
let club=tower('Club Neon',1.62,-18,1.91,4.70,1.93,-.27,6)
tower('Annex',2.95,-18,.78,3.52,1.15,-.18,4)
tower('Exchange',5.25,-23,1.36,2.52,1.31,-.41,5)
tower('Axis',8.35,-29,1.09,3.7,1.42,.44,6)
tower('Twin',-2.21,-15,1.48,.76,1.56,-.18,2)
tower('Elevator',.51,-13,1.29,.13,1.25,-.21,0)
tower('Left edge',-5.64,-11.7,1.79,1.39,2.13,.32,7)
let dock=tower('Landing pad',5,-12,3.5,-.43,3,-.12,2)
for(let j=0;j<3;j++)box(dock,0,.17+j*.11,0,4+j*.21,.1,3.8+j*.14,g(39+j*15),'Apron',.03)
top(dock,0,.46,0,3.3,3.3,paint(512,512,q=>{q.fillStyle='#565658';q.fillRect(0,0,512,512);q.lineWidth=14;q.strokeStyle='#b5b5b6';q.beginPath();q.arc(256,256,215,0,7);q.stroke();q.font='bold 280px Arial';q.fillStyle='#b5b5b6';q.fillText('H',152,350)}))
for(let i=0;i<14;i++)cyl(dock,-2.1+i*.32,.51,2,.016,.14,ink)
railway(city)
for(let i=0;i<4;i++){
let a=tower('Rooftops '+i,-7+i*3.15,-12.3-i%2,2.5,-1.42-i%2*.6,2.36,.28,i)
box(a,.42,.25,.74,.54,.34,.48,0x565657,'HVAC',.02)
}
const billboard=(parent,x,y,z,w,h,points,color,n)=>{
 let m=atlas(1,points,Math.round(230*w/h),230)
 let o=panel(parent,x,y,z,w,h,m,n)
 let aura=glow(color);aura.opacity=.12
 panel(parent,x,y,z+.012,w*2.4,h*2.2,aura,n+' bloom')
 return o
}
billboard(club,0,-2.9,.99,1.19,1.24,[[1240,526],[1365,526],[1365,651],[1240,651]],'#ff3994','NEON Pink')
const haze=paint(1024,256,(q,w,h)=>{let a=q.createLinearGradient(0,0,0,h);a.addColorStop(0,'#eeeeee00');a.addColorStop(.66,'#dadadab2');a.addColorStop(1,'#93939500');q.fillStyle=a;q.fillRect(0,0,w,h)},true)
outskirts(city,maps,haze)
anthropics(city,maps)
openai(city,maps)
google(city,maps)
return city
}
