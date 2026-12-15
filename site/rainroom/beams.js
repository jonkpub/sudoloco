import {T,cyl,flat,paint,group,add,panel} from './kit.js'

const up=new T.Vector3(0,1,0)
const colors=['#8be8f9','#f0a4ba','#bcf3fd']
const v=(...a)=>new T.Vector3(...a)
// Portable textured shafts. The cone, trace and highlights share an animated
// coordinate system whose origin remains fixed to the lens.
function emitter(parent,name,at,i,aim,live,pulse,blink){
 const mount=group(parent,name+' mount',...at)
 cyl(mount,0,-.041,0,.091,.064,0x0e1218,name+' shroud')
 cyl(mount,0,-.008,0,.069,.017,0x44525c,name+' collar')
 cyl(mount,0,.004,0,.046,.009,0xd6faff,name+' iris')
 const color=colors[i%3]
 const mist=paint(128,256,(q,w,h)=>{
  const g=q.createLinearGradient(0,h,0,0)
  g.addColorStop(0,color+'51');g.addColorStop(.14,color+'28')
  g.addColorStop(.58,color+'12');g.addColorStop(.89,color+'09');g.addColorStop(1,color+'00')
  q.fillStyle=g;q.fillRect(0,0,w,h)
  for(let j=0;j<23;j++){
   q.fillStyle=color+'0b'
   q.fillRect(j*71%128,(j*37)%212,1,48)
  }
 },true)
 const flare=paint(96,96,q=>{
  const g=q.createRadialGradient(48,48,0,48,48,48)
  g.addColorStop(0,'#ffffff');g.addColorStop(.13,color+'ba')
  g.addColorStop(.44,color+'48');g.addColorStop(1,color+'00')
  q.fillStyle=g;q.fillRect(0,0,96,96)
 },true)
 const glow=panel(mount,0,.015,.069,.47,.42,flare,name+' lens glow')
 pulse(glow,t=>blink(t)*(.7+.17*Math.sin(11*t+i*2.7)))
 const scan=group(mount,name+' scan axis')
 // Bottom rim fixed to the projector. The cone diverges in proportion
 // to the angle subtended by the illuminated slice of the hologram.
 const cone=new T.CylinderGeometry(.202,.027,1,18,1,true)
 add(scan,new T.Mesh(cone,mist),0,.5,0,name+' haze')
 const tracer=paint(16,128,(q,w,h)=>{
  const g=q.createLinearGradient(0,h,0,0)
  g.addColorStop(0,color+'69');g.addColorStop(.67,color+'3d');g.addColorStop(1,color+'24')
  q.fillStyle=g;q.fillRect(0,0,w,h)
 },true)
 cyl(scan,0,.5,0,.009,1,tracer,name+' ray')
 const mote=panel(scan,0,.7,0,.104,.104,flare.clone(),name+' scattering')
 live(scan,t=>{
    const end=aim(t).sub(mount.position)
    const strength=blink(t)
    scan.scale.set(strength,end.length(),strength)
    scan.quaternion.setFromUnitVectors(up,end.normalize())
 })
 live(mote,t=>{
   const u=(i*.27+t*.91)%1
   mote.position.y=u
   const size=.001+.097*Math.sin(Math.PI*u)**1.5
   mote.scale.set(size,size/Math.max(.1,scan.scale.y),1)
 })
}
export function agaveBeams(rig,body,words,timing,live,pulse){
 for(let i=0;i<3;i++){
  const angle=(i-.5)*2*Math.PI/3
  const at=[.63*Math.sin(angle),.18,.63*Math.cos(angle)]
  const aim=t=>{
    const u=.5+.5*Math.sin(t*3.5+2.1*i)
    if(timing(t).text){
      return v((u-.5)*2.13,i===1?-.62:.33,.02).applyQuaternion(words.quaternion).add(words.position)
    }
    const y=.11+u*2.39
    const r=y>1.78?.18:.54
    return v(r*Math.sin(t*2+angle),y,r*Math.cos(t*2+angle)).multiply(body.scale).applyQuaternion(body.quaternion).add(body.position)
  }
  emitter(rig,'Agave projector '+i,at,i,aim,live,pulse,t=>timing(t).glitch?.22:1)
 }
}
export function koiBeams(city,root,live,pulse){
 const mount=group(city,'Koi projector station',9.26,2.01,-23.26)
 flat(mount,0,-7.11,0,.23,14,.23,0x20232a,'Koi mast')
 cyl(mount,0,-.14,0,.51,.13,0x12161e,'Koi plinth')
 cyl(mount,0,-.079,0,.39,.033,0x43565b,'Koi projector bed')
 for(let i=0;i<2;i++){
  const aim=t=>{
    const u=.5+.5*Math.sin(t*3.8+3.14*i)
    return v(-.06-1.64*u,.1*Math.sin(6.1*t+i),0).multiply(root.scale).applyQuaternion(root.quaternion).add(root.position).sub(mount.position)
  }
  emitter(mount,'Koi projector '+i,[i?.261:-.261,0,0],i,aim,live,pulse,()=>1)
 }
}
