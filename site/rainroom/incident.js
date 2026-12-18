import {T,add,flat,group,ink,mat,paint,panel,top} from './kit.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

// A ten-second, non-graphic encounter just past the stopped cruiser. Event
// times are absolute so seeking the film or baking the animation is repeatable.
const beats=[[2.1,2.44,5.18,7.37],[1.18,1.51,4.43,6.65,6.93]]
const age=(t,side)=>{
 const now=(t+10)%10
 let a=now+10-beats[side].at(-1)
 for(const time of beats[side])if(now>=time)a=now-time
 return a
}
const clamp=u=>Math.max(0,Math.min(1,u))
const smooth=u=>(u=clamp(u),u*u*(3-2*u))
const flash=t=>Math.max(0,1-(t/.19)**1.36)**2
const amber=0xffb45b,slate=0x343846,metal=0xa5a9ad
const axis=new T.Vector3(0,1,0)
function drum(p,x,y,z,a,b,h,c){
 return add(p,new T.Mesh(new T.CylinderGeometry(a,b,h,12),mat(c)),x,y,z)
}
function line(p,a,b,r,c){
 const d=new T.Vector3(...b).sub(new T.Vector3(...a))
 const mid=d.clone().multiplyScalar(.5).add(new T.Vector3(...a))
 const o=drum(p,...mid,r,r,d.length(),c)
 o.quaternion.setFromUnitVectors(axis,d.normalize())
}
// One vertex-colour mesh per moving part.
function batch(parent){
 const src=[]
 for(const mesh of [...parent.children]){
  if(!mesh.isMesh||mesh.material.map)continue
  mesh.updateMatrix()
  const g=mesh.geometry.toNonIndexed().applyMatrix4(mesh.matrix)
  g.deleteAttribute('normal');g.deleteAttribute('uv')
  const colors=new Float32Array(g.attributes.position.count*3)
  for(let j=0;j<colors.length;j+=3)mesh.material.color.toArray(colors,j)
  g.setAttribute('color',new T.BufferAttribute(colors,3));src.push(g)
  parent.remove(mesh)
 }
 if(src.length)add(parent,new T.Mesh(mergeGeometries(src),new T.MeshBasicMaterial({vertexColors:true})),0,0,0,parent.name+' ink')
}
function shadow(p,x,y,z,length,width){
 const o=drum(p,x,y,z,.5,.5,.0015,0x15151b)
 o.scale.set(length,1,width)
}
function scooter(p){
 const bike=group(p,'Curb • scooter',8.08,.02,-8.6)
 bike.rotation.y=-.19
 shadow(bike,0,-.006,0,1.02,.29)
 for(const x of [-.379,.36]){
  for(const [r,w,c] of [[.147,.081,ink],[.108,.083,metal],[.095,.085,slate],[.043,.087,ink]])
   drum(bike,x,.147,0,r,r,w,c).rotation.x=Math.PI/2
 }
 const enamel=0x8e322d
 flat(bike,.03,.173,0,.644,.039,.195,ink)
 flat(bike,.248,.305,0,.45,.218,.223,enamel)
 flat(bike,.228,.412,0,.386,.069,.256,ink)
 flat(bike,.228,.451,0,.374,.024,.246,slate)
 flat(bike,.112,.214,0,.073,.024,.286,metal)
 flat(bike,.475,.36,0,.04,.057,.206,0xff4d45)
 flat(bike,-.249,.325,0,.075,.386,.23,enamel).rotation.z=-.32
 line(bike,[-.375,.146,0],[-.15,.606,0],.025,ink)
 line(bike,[-.12,.606,-.206],[-.12,.606,.206],.021,ink)
 for(const s of [-1,1]){
  line(bike,[-.143,.606,s*.111],[-.171,.74,s*.17],.007,metal)
  flat(bike,-.171,.74,s*.17,.026,.05,.07,ink)
  flat(bike,.25,.326,s*.114,.269,.019,.006,0xffcf86)
 }
 drum(bike,-.24,.579,0,.083,.083,.126,ink).rotation.z=1.571
 drum(bike,-.307,.579,0,.06,.06,.012,0xffebc5).rotation.z=1.571
 batch(bike)
}
function figure(stage,index,live){
 const rider=index===1
 const name=rider?'Curb • rider':'Curb • patrol'
 const steel=rider?0x974333:0x324763,coat=rider?0x602a2a:0x1e2c41,trousers=0x20222b
 const person=group(stage,name,rider?7.38:5.125,.016,-8.594)
 person.rotation.y=rider?Math.PI:0
 const body=group(person,name+' shoulders')
 drum(body,0,.126,0,.155,.139,.27,coat).scale.x=.69
 drum(body,0,.267,0,.084,.153,.069,steel).scale.x=.69
 drum(body,0,.033,0,.145,.149,.034,ink).scale.x=.72
 flat(body,.103,.034,0,.012,.026,.048,metal)
 flat(body,.102,.155,0,.007,.204,.008,ink)
 flat(body,.117,.213,.066,.011,.036,.026,rider?0xdca891:amber)
 drum(body,0,.31,0,.086,.085,.062,ink)
 drum(body,.014,.387,0,.09,.074,.137,rider?ink:0xc49c80)
 if(rider){
  drum(body,-.01,.421,0,.111,.119,.117,ink)
  drum(body,-.01,.496,0,.058,.112,.041,slate)
  drum(body,.012,.413,0,.108,.113,.057,0x353847)
  drum(body,.012,.431,0,.11,.113,.011,0xb3b8bf)
  drum(body,0,.318,0,.111,.143,.058,steel)
 }else{
  drum(body,-.017,.425,0,.092,.094,.07,ink)
  drum(body,.047,.45,0,.124,.117,.021,ink)
  drum(body,0,.49,0,.097,.11,.073,coat)
  drum(body,0,.51,0,.102,.107,.014,steel)
  flat(body,.104,.484,0,.013,.032,.036,amber)
  for(const s of [-1,1])flat(body,.095,.394,.038*s,.012,.01,.023,ink)
 }
 const arms=group(body,name+' sleeves',0,.242,0)
 for(const s of [-1,1]){
  shadow(person,-s*.127+.025,-.004,s*.076,.196,.118)
  const arm=[0,0,s*.137],elbow=[.137,-.092,s*.111],wrist=[.303,-.011,s*.031]
  line(arms,arm,elbow,.047,coat);line(arms,elbow,wrist,.043,steel)
  line(arms,[.053,-.036,s*.126],[.075,-.05,s*.123],.05,rider?0xd5806d:metal)
  line(arms,[.254,-.036,s*.056],wrist,.043,coat)
  flat(arms,.322,-.004,s*.024,.068,.069,.05,ink)
  flat(person,-s*.127+.025,.033,s*.076,.145,.065,.095,ink)
  flat(person,-s*.127+.028,.016,s*.076,.147,.019,.096,rider?metal:slate)
 }
 batch(person);batch(body);batch(arms)
 const legs=[]
 for(const s of [-1,1]){
  const leg=group(person,name+' leg '+s,-s*.127,.048,s*.076)
  const knee=group(leg,name+' knee '+s,0,.195,0)
  drum(leg,0,.096,0,.055,.041,.217,trousers)
  drum(knee,0,.096,0,.069,.055,.227,trousers)
  legs.push([s,leg,knee])
 }
 live(body,t=>{
  const a=age(t,index),other=age(t,1-index)
  const tense=smooth((t%10-.3)/.65)-smooth((t%10-8.2)/1.1)
  const recoil=Math.sin(Math.min(Math.PI,a*13.2))
  const duck=smooth((other-.04)/.198)*(1-smooth((other-.27)/.45))
  const bend=.54*duck+.14*(1-tense)+.039*(1+Math.cos(Math.PI*.6*t+index))
  const x=-.04*duck-.022*recoil, y=.349-.172*bend
  body.position.set(x,.048+y,0)
  body.rotation.z=-.145-.42*duck+.171*recoil
  arms.rotation.z=-body.rotation.z-.65*(1-tense)-.39*duck+.23*recoil
  for(const [s,leg,knee] of legs){
   const dx=x+s*.127, half=Math.acos(clamp(Math.hypot(dx,y)/.39))
   leg.rotation.z=-Math.atan2(dx,y)-half
   knee.rotation.z=2*half
  }
 })
 // Export the attached transforms with the same time sample as the torso.
 for(const joint of [arms,...legs.flatMap(([,leg,knee])=>[leg,knee])])live(joint,()=>{})
 return person
}
function light(kind){
 const m=paint(256,256,(q,w,h)=>{
  const ramp=q.createRadialGradient(128,128,0,128,128,128)
  for(const [u,c] of [[0,'#fffbdbff'],[.14,'#ffd594c0'],[.38,'#ff843668'],[1,'#ff5f0c00']])ramp.addColorStop(u,c)
  q.fillStyle=ramp;q.fillRect(0,0,w,h)
  if(kind==='flare'){
   q.beginPath()
   for(let i=0;i<24;i++){
    const a=i*Math.PI/12,r=i%2?9:[91,27,57,25,39,51][i/2%6]
    q.lineTo(128+r*Math.cos(a),128+r*Math.sin(a))
   }
   q.closePath();q.fillStyle='#fffbe4';q.fill()
  }
  if(kind==='wet'){
   q.globalCompositeOperation='destination-out'
   for(let j=0;j<240;j++)q.fillRect((j*129)%256,j*77%256,65,1+(j%4))
  }
 },true)
 m.side=T.DoubleSide;m.blending=T.AdditiveBlending
 return m
}
export function incident(root,live,pulse){
 const stage=group(root,'Curb • midnight exchange')
 scooter(stage)
 for(const i of [0,1]){
  const p=figure(stage,i,live),name=p.name
  // Draw a brief star with an amber corona and elongated rain reflection.
  const fire=panel(p,.462,.638,0,1.065,.924,light('flare'),name+' flash')
  fire.rotation.x=i?.52:-.52
  const spill=top(p,.44,.026,.04,1.56,2.35,light('wet'),name+' reflection')
  // The exported neutral pose must keep the texture intact. Collapse
  // unlit cards to a point and animate their size in the baked tracks.
  for(const [card,speed,gain] of [[fire,1,1.75],[spill,.78,1.08]]){
   const rest=card.scale.clone()
   live(card,t=>{
    const power=flash(age(t,i)*speed)
    card.scale.copy(rest).multiplyScalar(.0001+Math.sqrt(power))
    card.material.color.setScalar(power?gain*Math.sqrt(power):1)
   })
  }
  const contact=group(p,name+' sparks',i?-.35:-.281,.49,i?.014:-.15)
  const glint=panel(contact,0,0,0,.675,.653,light('flare'),name+' glint')
  glint.rotation.x=i?.56:-.56
  for(let k=0;k<12;k++){
   const a=k*2.4,len=.089+.07*(k%4)
   const shard=flat(contact,len*Math.cos(a),len*Math.sin(a),.066*Math.sin(3*a),.045+.024*(k%3),.01,.01,k%2?0xffc079:0xfff6cf)
   shard.rotation.z=a
  }
  batch(contact)
  live(contact,t=>{
   const a=age(t-.087,1-i),v=clamp(a/.31)
   contact.scale.setScalar(.0001+Math.sin(Math.PI*v)**.56)
   contact.position.y=.47+.18*v-.355*v*v
   contact.rotation.z=v*.44
  })
 }
}
