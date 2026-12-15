import {incident} from './incident.js'
import {shoggoth} from './shoggoth.js'
import {giant} from './giant.js'
import {pedestrians} from './pedestrians.js'
import {koiBeams} from './beams.js'
import {express} from './railway.js'
import {tequila} from './tequila.js'
import {T,scene,group,ball,flat,cyl,paint,rod,panel,top,add,ink} from './kit.js'
const tau=Math.PI*2
function halo(color){
 let m=paint(128,128,q=>{let a=q.createRadialGradient(64,64,0,64,64,64);a.addColorStop(0,color+'de');a.addColorStop(.3,color+'60');a.addColorStop(1,color+'00');q.fillStyle=a;q.fillRect(0,0,128,128)},true)
 m.blending=T.AdditiveBlending;return m
}
function tube(p,points,r,c){
 const path=new T.CatmullRomCurve3(points.map(v=>new T.Vector3(...v)))
 return add(p,new T.Mesh(new T.TubeGeometry(path,16,r,6,false),c.isMaterial?c:new T.MeshBasicMaterial({color:c})))
}
function koi(city,live,pulse){
 // Each joint carries the sections behind it, including the split caudal fin.
 let root=group(city,'Koi • 錦鯉',0,0,0),j=root
 const glass=(color,opacity)=>new T.MeshBasicMaterial({color,transparent:true,opacity,depthWrite:false,blending:T.AdditiveBlending})
 const ice=glass(0xb0eced,.24),coral=glass(0xd9acba,.17)
 const joints=[]
 for(let k=0;k<10;k++){
  j=group(j,'Koi joint '+k,k===0?0:-.152,0,0);joints.push(j)
  const r=[.145,.204,.235,.255,.242,.208,.17,.129,.093,.064][k]
  let tint=[0,1,5,6,9].includes(k)?coral:ice
  // Short, discontinuous scanlines trace a volume without an opaque core.
  for(let i=-3;i<4;i++){
    const y=i*.235*r,z=Math.sqrt(r*r-y*y)*.66
    for(const side of [-1,1]){
      if((k+i+side)%5===0)continue
      const length=k===0?.146:.112
      flat(j,0,y,z*side,length,.009,.007,(k+i)%4?ice:coral)
    }
  }
  const ring=add(j,new T.Mesh(new T.TorusGeometry(r,.007,5,26,4.5),tint))
  ring.rotation.y=Math.PI/2;ring.scale.x=.69
  for(let side of [-1,1]){
    if(k===0){ball(j,.054,.027,side*.096,.044,.044,.017,0x9a9a9d);ball(j,.064,.028,side*.111,.026,.026,.01,ink)
    tube(j,[[.18,-.06,side*.012],[.158,-.116,side*.1],[.064,-.161,side*.13]],.007,coral)}
    if(k>0)for(let row=0;row<=0;row++)tube(j,[[.07,(row-.47)*r*.48,side*r*.55],[-.048,row*r*.5,side*r*(row===0?.73:.62)],[.07,(row+.47)*r*.48,side*r*.55]],.006,tint)
    if(k===3||k===7)for(let u=0;u<6;u++)tube(j,[[0,-r*.4,side*.11],[-.13,-.183,side*(.13+.024*u)],[-.25-.022*u,-.23+.02*u,side*(.18+.04*u)]],.007,ice)
  }
  if(k===9)for(let side of [-1,1])for(let u=0;u<10;u++){
    let s=u*.1
    tube(j,[[0,0,0],[-.21,side*(.08+.11*s),.012],[-.38-.18*s,side*(.04+.33*s),.046]],.008,u%3===0?ice:coral)
  }
  live(j,t=>{joints[k].rotation.y=.15*Math.sin(4.4*t-k*.53);joints[k].rotation.z=.038*Math.sin(3*t-k*.7)})
 }
 let glow=panel(root,-.77,0,0,3.4,1.42,halo('#00efff'),'Koi phosphor')
 glow.material.opacity=.11
 for(let i=0;i<7;i++){
  let streak=flat(root,0,0,0,.22,.009,.009,i%3?ice:coral,'Koi trace '+i)
  live(streak,t=>{const u=(t*.61+i/7)%1;streak.position.set(-1.64-.99*u,.24*Math.sin(5*u+i*5),0);streak.scale.x=.24*(1-u)+.001})
 }
 live(root,t=>{root.position.set(9.88+1.15*Math.sin(t*.58),3.86+.32*Math.sin(1.45*t),-23.23-.58*Math.sin(t*.8));root.rotation.set(.1*Math.sin(t*1.3),.25*Math.sin(t*.76),.09*Math.cos(t*1.45));root.scale.setScalar(.62+.018*Math.sin(t*12))})
 koiBeams(city,root,live,pulse)
}
export function tokyo(){
 const sky=scene.getObjectByName('Skyline'),road=scene.getObjectByName('Night district')
 const moving=[],steps=[],lights=[]
 const live=(o,fn)=>{moving.push(o);steps.push(fn)}
 const pulse=(o,fn)=>{lights.push(o);steps.push(t=>o.material.color.setScalar(fn(t)))}
 koi(sky,live,pulse)
 giant(sky,live,pulse)
 shoggoth(sky,live)
 pedestrians(road,live,pulse)
 incident(road,live,pulse)
 // The glass catches occasional rivulets. A long translucent tail and a bright lip
 // stay close to the pane while the denser curtain falls at street depth.
 const drop=paint(48,384,(q,w,h)=>{
   const a=q.createLinearGradient(0,0,0,h)
   a.addColorStop(0,'#ffffff00');a.addColorStop(.87,'#ffffff51');a.addColorStop(1,'#ffffffcf')
   q.strokeStyle=a;q.lineWidth=3;q.beginPath();q.moveTo(22,0);q.bezierCurveTo(26,160,12,210,23,361);q.stroke()
   q.lineWidth=4;q.strokeStyle='#151c3045';q.beginPath();q.ellipse(24,358,11,17,.1,0,7);q.stroke()
   q.strokeStyle='#d9efffcf';q.beginPath();q.ellipse(24,358,10,16,.1,.15,2.7);q.stroke()
   q.fillStyle='white';q.beginPath();q.arc(20,353,4,0,7);q.fill()
 },true)
 for(let i=0;i<42;i++){
  const x=((i*31)%43)/43*5.5-2.75,phase=i*.713
  const o=panel(sky,x,1,-2.405,.022+.004*(i%4),.12+.065*(i%5),drop,'Glass drop '+i)
  live(o,t=>{
   const u=(phase+t*(.091+.022*(i%5)))%1
   o.position.y=2.91-3.95*u+.032*Math.sin(t*3.6+phase)
   o.position.x=x+.012*Math.sin(t*2+phase)
  })
 }
 let tags=0
 function sign(p,x,y,z,height,txt,color,w=height/(txt.length+.66)){
 const k=tags++, tex=paint(192,192*txt.length+96,(q,W,H)=>{
 q.fillStyle='#0b101f';q.fillRect(0,0,W,H)
 q.shadowColor=color;q.shadowBlur=22;q.lineWidth=6;q.strokeStyle=color
 q.beginPath();q.roundRect(9,10,W-18,H-20,21);q.stroke();q.stroke()
 q.textAlign='center';q.textBaseline='middle';q.font='700 134px "Hiragino Sans", sans-serif'
 txt.split('').forEach((l,i)=>{q.fillStyle=color;for(let it=0;it<3;it++)q.fillText(l,96,145+192*i);q.fillStyle='#ffffffbb';q.fillText(l,96,145+192*i)})
 })
 flat(p,x,y,z-.051,w+.036,height+.036,.096,ink)
 if(p===sky){
  for(const u of [-1,1])flat(p,x+u*w*.34,y*.5-height*.25,z-.08,.018,Math.max(.1,y-height*.5),.018,0x121522)
 }
 let o=panel(p,x,y,z,w,height,tex,'Tokyo '+k+' '+txt)
 let aura=panel(p,x,y,z+.01,w*4.8,height*1.63,halo(color),'Tokyo glow '+k)
 aura.material.opacity=.15
 let f=t=>.47+.13*Math.sin(t*2+k)-((t*1.03+k*1.4)%5.73<.12?.34:0)
 pulse(o,f);pulse(aura,f)
 }
 sign(road,-5.77,3.43,-9.86,2.43,'ラーメン','#ff4958')
 sign(road,5.64,3.37,-9.86,2.45,'珈琲','#41faff')
 const flicker=(t,i)=>{
  const u=t%5.63
  if((u>2.08&&u<2.16)||(u>2.25&&u<2.38))return .012
  const phase=(t+[.59,3.14,1.39,2.73,0,4.35,.25][i])%4.91
  const noise=Math.sin(Math.floor(t*24)*76.53+37.6*i)*398.5
  const v=noise-Math.floor(noise)
  if(phase<.63)return v<.62?.019:.34+.6*v
  if(phase<.95||i===4&&phase>3.86)return .032
  return (.86+.09*v)*(i===4?.71:1)
 }
 const spill=t=>Array.from({length:7},(_,i)=>flicker(t,i)).reduce((a,b)=>a+b)/7
 for(let i=0;i<7;i++)pulse(road.getObjectByName('anomoly circuit '+i),t=>flicker(t,i))
 for(const name of ['anomoly aura','anomoly spill'])pulse(road.getObjectByName(name),spill)
 const hinge=road.getObjectByName('anomoly hinge')
 live(hinge,t=>hinge.rotation.z=-.618+.013*Math.sin(2.2*t)+.005*Math.sin(4.7*t))
 pulse(sky.getObjectByName('anthropics • neon'),t=>.86+.135*Math.sin(t*1.37))
 pulse(road.getObjectByName('SpaceXAI wordmark'),t=>.86+.11*Math.sin(t*2.1))
 pulse(road.getObjectByName('Orbital • beacon'),t=>.26+.74*Math.pow(Math.max(0,Math.cos(t*Math.PI)),8))
 const train=group(sky,'Midnight express')
 let tex=paint(768,128,(q,w,h)=>{
 q.fillStyle='#131e2f';q.fillRect(0,0,w,h);q.fillStyle='#979aa6';q.fillRect(7,7,w-14,h-14)
 q.fillStyle='#99787d';q.fillRect(7,83,w-14,12);q.fillStyle='#2c3546';q.fillRect(7,100,w-14,18)
 for(let i=0;i<13;i++){let x=17+57*i;q.fillStyle='#121829';q.fillRect(x,15,51,61);q.fillStyle=i%4===0?'#c0b7a5':'#b5bdc2';q.fillRect(x+4,19,43,53)
 if(i%4===1){q.fillStyle='#111823';q.fillRect(x+12,56,20,16);q.beginPath();q.arc(x+22,49,9,0,tau);q.fill()}
 if(i%4===0){q.fillStyle='#1e2028';q.fillRect(x+24,15,3,98)}}
 })
 express(train,tex,live,halo)
 let count=0
 for(let a of [...sky.children]){
  if(!a.isGroup||a.name.startsWith('Old')||a.name.startsWith('Koi')||a===train)continue
  let lamp=a.children.find(n=>n.geometry?.type==='SphereGeometry')
  if(!lamp)continue
  let k=count++
  let light=panel(a,lamp.position.x,lamp.position.y,.09,.61,.61,halo('#d46468'),'Beacon '+k)
  live(light,t=>light.scale.setScalar(.045+.39*Math.pow(Math.max(0,Math.sin(2.98*t+k*.91)),12)))
  let face=a.children.find(n=>n.name==='Curtain wall')
  if(!face)continue
  let windows=paint(128,512,(q,w,h)=>{
   for(let j=0;j<21;j++)for(let i=0;i<6;i++)if((i*19+j*7+k*34)%13<2){q.fillStyle=j%5?'#c8cacf':'#e1ddd4';q.fillRect(i*21+5,j*24+3,12,4)}
  },true)
  let strip=panel(a,0,-2.53,face.scale.z*.5+.009,face.scale.x*.96,4.9,windows,'Offices '+k)
  pulse(strip,t=>.5+.45*Math.tanh(Math.cos(t*.95+k*2.1)*6))
 }
 tequila(sky,live,pulse,halo)
 for(let [i,x,z] of [[0,-3.17,-3.49],[1,-.48,-9.12]]){
 for(let k=0;k<3;k++){
 const lamp=group(road,'Signal '+i+' '+k,x,2.22-.17*k,z)
 let col=['#ff344f','#ffbf48','#00ffd0'][k]
 flat(lamp,0,0,0,.301,.102,.302,col)
 panel(lamp,0,0,.18,1.15,1.15,halo(col))
 live(lamp,t=>{let u=(t+1.24)%10;lamp.scale.setScalar((u<3.5?2:u<4.35?1:u<6.3?0:2)===k?1:.0001)})
 }
 }
 for(let [i,car] of road.children.filter(o=>o.name.startsWith('car:')).entries()){
 let spray=paint(256,96,(q,w,h)=>{for(let j=0;j<84;j++){q.fillStyle='#deecff55';let u=(Math.sin(j*729)*.5+.5);q.fillRect(w*u,(j*57)%93,6+u*14,1)}},true)
 const mist=top(car,-1.56,.109,0,1.25,1.19,spray,'Spray '+i)
 live(mist,t=>{mist.scale.x=1.15+.18*Math.sin(t*35+i);mist.position.x=-1.74+.1*Math.sin(t*41+i)})
 }
 return {moving,lights,run:t=>steps.forEach(fn=>fn(t))}
}