import {walkers} from './walkers.js'
import {T,add,flat,group,panel,top,paint,ink,mat} from './kit.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

// A single vertex-colour batch per rigid assembly. Preserve the named joints
// so the same movements survive a glTF export and the live browser version.
function join(o){
 const pieces=[]
 for(const mesh of [...o.children]){
  if(!mesh.isMesh || mesh.material.map)continue
  mesh.updateMatrix()
  const g=mesh.geometry.index?mesh.geometry.toNonIndexed():mesh.geometry.clone()
  g.applyMatrix4(mesh.matrix);g.deleteAttribute('uv');g.deleteAttribute('normal')
  const colors=new Float32Array(3*g.attributes.position.count)
  for(let j=0;j<colors.length;j+=3)mesh.material.color.toArray(colors,j)
  g.setAttribute('color',new T.BufferAttribute(colors,3));pieces.push(g)
  o.remove(mesh)
 }
 if(pieces.length)add(o,new T.Mesh(mergeGeometries(pieces),new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide})),0,0,0,o.name+' • cel')
 pieces.forEach(g=>g.dispose())
}
function drum(p,x,y,z,a,b,h,c,n=10){
 return add(p,new T.Mesh(new T.CylinderGeometry(a,b,h,n),mat(c)),x,y,z)
}
const silver=0xc5c8c5, amber=0xf8ad45, red=0xd44e43, navy=0x1b2838, skin=0xb69782
function glow(col){
 const m=paint(96,96,q=>{
   let ramp=q.createRadialGradient(48,48,0,48,48,48)
   for(const [u,v] of [[0,'ff'],[.27,'82'],[1,'00']])ramp.addColorStop(u,col+v)
   q.fillStyle=ramp;q.fillRect(0,0,96,96)
 },true)
 m.blending=T.AdditiveBlending
 return m
}
export function pedestrians(base,live,pulse){
 const road=group(base,'Night shift')
 function person(name,x,z,ang,coat,job){
   const p=group(road,name,x,z>-3.56||z<-9?.119:.016,z)
   const police=job==='officer',works=job==='crew'
   p.rotation.y=ang
   for(const s of [-1,1]){
     flat(p,0,.195,s*.067,.089,.336,.081,0x17181e)
     flat(p,.027,.035,s*.067,.152,.059,.088,ink)
     drum(p,.034,.536,.14*s,.048,.041,.268,coat,7).rotation.z=.28
   }
   drum(p,0,.50,0,.14,.126,.309,coat,8).scale.x=.78
   drum(p,0,.645,0,.081,.151,.073,coat,8).scale.x=.75
   drum(p,0,.682,0,.055,.061,.08,skin)
   drum(p,0,.754,0,.092,.072,.146,skin)
   drum(p,-.018,.8,0,.084,.101,.09,ink)
   if(police||works){
     drum(p,.012,.844,0,.074,.107,.068,works?amber:ink)
     drum(p,.026,.82,0,.115,.12,.019,works?amber:navy)
     drum(p,0,.48,0,.147,.146,.034,works?0xf6e9b0:ink).scale.x=.79
     for(let d of [-1,1]) flat(p,.086,.573,d*.059,.029,.167,.025,works?silver:navy)
     if(police)flat(p,.109,.609,-.059,.012,.043,.034,0xeebc6a)
   }
   join(p)
   return p
 }
 walkers(road,live)
 const unit=group(road,'Patrol',3.71,0,-8.557)
 flat(unit,0,.036,0,2.375,.047,.782,ink)
 flat(unit,0,.331,0,2.269,.363,.804,ink)
 flat(unit,0,.427,0,2.261,.19,.816,silver)
 flat(unit,.07,.606,0,1.398,.188,.731,0x28313e)
 flat(unit,.081,.709,0,1.013,.073,.694,silver)
 for(let s of [-1,1]){
   flat(unit,s*.532,.633,0,.302,.035,.695,0x414952).rotation.z=-s*.352
   flat(unit,-1.14,.409,s*.265,.028,.138,.196,0xfff4d1)
   flat(unit,1.14,.41,s*.26,.029,.108,.201,red)
   flat(unit,.04,.604,s*.369,.041,.18,.022,ink)
   for(let j of [-1,1]){
     drum(unit,.754*j,.185,s*.385,.177,.177,.088,ink).rotation.x=1.571
     drum(unit,.754*j,.185,s*.43,.093,.093,.02,0x6e7278).rotation.x=1.571
   }
 }
 flat(unit,-.306,.756,0,.152,.046,.603,ink)
 for(let s of [-1,1]){
   const color=s===1?'#ff3349':'#6ca4ff'
   flat(unit,-.306,.821,.165*s,.127,.101,.254,color)
   const beat=t=>((t*2.5+(s===1?.5:0))%1<.37?1:.034)
   pulse(panel(unit,-.306,.846,s*.20,1.23,1.22,glow(color),'Patrol strobe '+s),beat)
   pulse(top(unit,-.306,.836,s*.20,1.46,1.48,glow(color),'Patrol roof flash '+s),beat)
   pulse(top(unit,0,.027,s*.653,3.7,1.417,glow(color),'Patrol puddle '+s),t=>beat(t)*.60)
 }
 top(unit,.173,.75,0,.573,.348,paint(256,128,q=>{q.fillStyle='#c5c8c5';q.fillRect(0,0,256,128);q.fillStyle='#15161d';q.font='900 64px sans-serif';q.fillText('POLICE',6,85)}))
 join(unit)
 const backup=person('Officer 01',2.177,-8.712,.12,navy,'officer')
 const partner=person('Officer 02',2.688,-9.055,-3.89,navy,'officer')
 live(backup,t=>{
  const u=t%10,duck=T.MathUtils.smoothstep(u,1.21,1.57)-T.MathUtils.smoothstep(u,7.55,8.9)
  backup.scale.y=1-duck*.32
  backup.rotation.z=-.24*duck
 })
 live(partner,t=>{
  const u=t%10,turn=T.MathUtils.smoothstep(u,1.04,1.88)-T.MathUtils.smoothstep(u,7.3,9.23)
  partner.rotation.y=-3.89-2.28*turn
  partner.position.x=2.688-turn*.47
  partner.scale.y=1-.22*turn
 })
 const site=group(road,'Night works',-5.8,0,-4.024)
 for(let j=0;j<6;j++){
   const x=j*.665-1.642
   flat(site,x,.039,-.246,.232,.068,.232,ink)
   drum(site,x,.196,-.246,.029,.108,.302,red,8)
   drum(site,x,.22,-.246,.057,.084,.079,0xfff0d1,8)
 }
 drum(site,0,.014,0,.292,.292,.029,ink,18)
 drum(site,-.386,.038,0,.274,.274,.041,0x565960,18)
 for(let j=-2;j<=2;j++)flat(site,-.39,.061,j*.066,.365,.009,.025,ink)
 for(let s of [-1,1]){
   flat(site,1.583*s,.232,.081,.052,.457,.057,silver)
   flat(site,1.583*s,.37,.081,.077,.139,.631,amber)
   for(let i=-1;i<2;i++)flat(site,1.583*s,.376,i*.18+.081,.083,.122,.078,ink).rotation.x=.4
   drum(site,1.583*s,.52,.081,.041,.045,.119,amber)
   pulse(panel(site,1.583*s,.56,.124,.647,.663,glow('#ff9842'),'Works '+s),t=>.03+.81*Math.pow(Math.max(0,Math.cos(3.14159*t)),5))
 }
 join(site)
 const foreman=person('Drain crew 01',-6.686,-3.932,-.046,0xcd792c,'crew')
 const worker=person('Drain crew 02',-5.265,-3.9,3.1,0xb16c30,'crew')
 // A warm vent exhales in the rain. The crew pull back from each surge.
 const steam=paint(128,128,q=>{
  for(let i=0;i<21;i++){
   const a=2.4*i,r=22*Math.sin(i*16),x=64+Math.sin(a)*r,y=64+Math.cos(a)*r
   const fog=q.createRadialGradient(x,y,0,x,y,38)
   fog.addColorStop(0,'#f9f9ed1e');fog.addColorStop(1,'#cedae100')
   q.fillStyle=fog;q.fillRect(0,0,128,128)
  }
 },true)
 steam.side=T.DoubleSide
 const surge=t=>Math.max(0,Math.sin(2*Math.PI*t/5))**3
 for(let j=0;j<6;j++){
  const wisp=panel(site,0,0,0,1,1,steam,'Drain vapour '+j)
  live(wisp,t=>{
   const u=(t*.8+j/6)%1,h=surge(t-u*1.25)
   const r=.001+(.39+.78*h)*Math.sin(Math.PI*u)**2
   wisp.position.set(-.36*u*u+.086*Math.sin(j+5*t),.04+u*(.85+.77*h),.08*Math.cos(j))
   wisp.scale.set(r,r*1.53,1)
   wisp.rotation.set(-.36,j*.96,-u*.9)
  })
 }
 live(foreman,t=>foreman.rotation.z=-.12+.18*surge(t-.22))
 live(worker,t=>worker.rotation.z=-.21+.24*surge(t-.37))
 const a=person('Contact',-7.33,-9.063,-.21,0x1b1d25,'meeting')
 const b=person('Courier',-6.70,-9.065,3.13,0x44434b,'meeting')
 live(a,t=>a.rotation.z=-.058+.047*Math.cos(1.57*t))
 live(b,t=>b.rotation.z=-.04+.041*Math.sin(1.57*t))
 flat(road,-7.01,.502,-9.055,.44,.059,.071,0x23252e)
 flat(road,-7.01,.426,-9.055,.235,.16,.059,0xb7b0a0)
}
