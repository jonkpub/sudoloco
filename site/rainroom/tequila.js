import {agaveBeams} from "./beams.js"
import {projection} from './projection.js'
import {T,add,group,paint,panel,cyl,flat,ink,images} from './kit.js'
const tau=2*Math.PI
export function tequila(sky,live,pulse,halo){
 const rig=group(sky,'SudoLoco Tequila',-5.02,.58,-22.55)
 rig.scale.setScalar(.85)
 const body=group(rig,'Agave hologram'), words=group(rig,'Auth responsibly')
 const aqua=0x69f9ff,rose=0xff68ba,honey=0xffc565
 function circle(p,y,r,thick,col,n='Laser contour'){
  let mesh=add(p,new T.Mesh(new T.TorusGeometry(r,thick,6,64),new T.MeshBasicMaterial({color:col})),0,y,0,n);mesh.rotation.x=1.571;return mesh
 }
 cyl(rig,0,0,0,.91,.17,ink,'Projection deck')
 cyl(rig,0,.095,0,.78,.04,0x17303e)
 circle(rig,.114,.68,.022,aqua)
 circle(rig,.119,.5,.014,rose)
 let beam=add(rig,new T.Mesh(new T.CylinderGeometry(.78,.41,2.97,48,1,true),new T.MeshBasicMaterial({color:0x31ddff,transparent:true,opacity:.061,depthWrite:false})),0,1.62,0,'Light volume')
 let aura=panel(rig,0,1.56,-.12,3.08,4.1,halo('#1ce8fe'),'Agave aura');aura.material.opacity=.43
 const section=[[.04,.49],[.11,.56],[.23,.57],[.52,.57],[.54,.561],[1.26,.561],[1.29,.57],[1.52,.57],[1.61,.54],[1.78,.28],[1.88,.185],[2.12,.155],[2.24,.16],[2.27,.226],[2.39,.23],[2.435,.18]]
 // Physical lathed shells are separated at scan boundaries to break sync during the blink.
 const glass=paint(512,256,(q,w,h)=>{
  let g=q.createLinearGradient(0,0,w,0)
  for(let i=0;i<=4;i++){let k=i/4;g.addColorStop(k,'#46edff');if(i<4){g.addColorStop(k+.025,'#92ffff');g.addColorStop(k+.065,'#fcd075');g.addColorStop(k+.193,'#c56837');g.addColorStop(k+.22,'#fe84b7')}}
  q.fillStyle=g;q.fillRect(0,0,w,h)
  q.fillStyle='#36134466';for(let i=0;i<h;i+=10)q.fillRect(0,i,w,3)
 },true)
 glass.opacity=.65
 const seg=[]
 for(let i=1;i<section.length;i++){
 const [a,r]=section[i-1],[b,s]=section[i],piece=group(body,'Scan band '+i)
 seg.push(piece)
 add(piece,new T.Mesh(new T.CylinderGeometry(s,r,b-a,48,1,true),glass),0,(a+b)/2,0,'Crystal')
 circle(piece,a,r,.013,i%3===0?rose:aqua)
 if(i<9)cyl(piece,0,(a+b)/2,0,Math.min(s,r)*.9,b-a,0xddb185,'Añejo')
 for(let j=0;j<8;j++){
  const angle=j*tau/8
  const m=flat(piece,Math.sin(angle)*(s+r)/2,(a+b)/2,Math.cos(angle)*(s+r)/2,.015,Math.hypot(s-r,b-a),.015,j%2===0?0xfff3bd:aqua)
  m.rotation.order='YXZ';m.rotation.y=angle;m.rotation.x=Math.atan2(s-r,b-a)
 }
 }
 const cap=group(body,"Cork",0,2.54,0);cyl(cap,0,0,0,.238,.213,0x523546,'Stopper')
 for(let i=0;i<5;i++)circle(cap,-.09+.047*i,.243,.014,i%2===0?honey:rose)
 const label=paint(900,640,(q,w,h)=>{
 q.fillStyle='#fff1c5';q.fillRect(0,0,w,h)
 q.strokeStyle='#68313b';q.lineWidth=16;q.strokeRect(13,14,w-26,h-28)
 q.textAlign='center';q.fillStyle='#24182a'
 q.font='900 italic 142px Arial';q.fillText('SUDOLOCO',450,367,706)
 q.font='bold 76px Arial';q.fillText('T E Q U I L A',450,467)
 q.font='bold 36px monospace';q.fillText('100% AGAVE   /   AÑEJO',450,565)
 q.translate(450,222)
 for(let i=-4;i<=4;i++){q.save();q.rotate(i*.325);q.fillStyle=i%2?'#b14f3d':'#2f5452';q.beginPath();q.moveTo(0,0);q.quadraticCurveTo(-36,-58,0,-164+Math.abs(i)*15);q.quadraticCurveTo(28,-58,0,0);q.fill();q.restore()}
 })
 add(seg[4],new T.Mesh(new T.CylinderGeometry(.577,.577,.83,48,1,true,-1.27,2.54),label),0,.959,0,'SudoLoco • Añejo')
 const timing=projection(rig,body,words,live,circle,cap)
 seg.forEach((p,i)=>live(p,t=>{p.position.x=timing(t).glitch?.162*Math.sin(i*131+t*112):0}))
 for(let k=0;k<11;k++){
 let glitch=flat(rig,0,.4,.69,1,.018,.009,k%2?aqua:rose,'RGB tear '+k)
 live(glitch,t=>{glitch.position.set(.47*Math.cos(71*t+k*17),.32+((k*19+t*8)%11)*.24,.68);glitch.scale.x=timing(t).glitch?.2+Math.abs(Math.sin(k+t*27)):.0001})
 }
 for(let k=0;k<3;k++){
 let ring=circle(rig,0,.72,.009,k===0?rose:aqua,'Agave laser '+k)
 live(ring,t=>{let u=(t*.39+k/3)%1;ring.position.y=.135+2.98*u;ring.scale.setScalar(.006+Math.sin(Math.PI*u)**.3*(timing(t).text?.0001:1-.76*timing(t).lean))})
 }
 pulse(aura,t=>timing(t).text?.02:timing(t).glitch?.22:1+.25*Math.sin(4*t))
 live(beam,t=>beam.scale.setScalar(timing(t).text?.0001:1))

 const variants=new Map()
 function vapor(m){
   if(variants.has(m))return variants.get(m)
   const a=m.clone()
   a.transparent=true;a.depthWrite=false
   a.opacity=m===glass?.135:m.opacity*(m.map?.38:.24)
   a.blending=T.NormalBlending
   const l=.24*a.color.r+.64*a.color.g+.12*a.color.b
   a.color.lerp(new T.Color(l,l,l),.42)
   variants.set(m,a);return a
 }
 rig.traverse(o=>{
   if(!o.isMesh)return
   o.material=Array.isArray(o.material)?o.material.map(vapor):vapor(o.material)
   if(['Crystal','Añejo','Light volume'].includes(o.name))o.material.opacity=.095
   if(o.name==='Light volume')o.material.opacity=.018
   if(o.name.startsWith('Pour '))o.material.opacity=.44
   if(o.name==='SudoLoco • Añejo')o.material.opacity=.35
 })
 cyl(rig,0,-.014,0,.906,.132,0x23252b,'Projector chassis')
 cyl(rig,0,.059,0,.797,.048,0x3b4650,'Projector platform')
 cyl(rig,0,-.114,0,.634,.086,0x34363b,'Projector ballast')
 flat(sky,-5.02,-5.78,-22.55,.209,12.49,.209,0x20232a,'Projector mast')
 agaveBeams(rig,body,words,timing,live,pulse)
}
