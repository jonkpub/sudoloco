import {T,scene,camera,group,flat,shadow,ink,milk} from '../kit.js'
import data from '../art/arrival.json' with {type:'json'}
import {watch} from '../watch/model.js'
import {batch} from '../watch/batch.js'

const get=n=>scene.getObjectByName(n)
const decode=(key,Type)=>new Type(Uint8Array.from(atob(data[key]),c=>c.charCodeAt(0)).buffer)
const vec=(...a)=>new T.Vector3(...a)
const smooth=(t,a,b)=>T.MathUtils.smoothstep(t,a,b)
function actor(){
 const root=group(scene,'Rowan arriving'),model=group(root,'Standing rig')
 model.rotation.x=-Math.PI/2;model.scale.setScalar(1.56)
 const g=new T.BufferGeometry()
 const linear=Array.from({length:256},(_,x)=>new T.Color(x/255,0,0).convertSRGBToLinear().r)
 const xyz=Float32Array.from(decode('xyz',Int16Array),v=>v/16000)
 g.setAttribute('position',new T.BufferAttribute(xyz,3))
 g.setAttribute('color',new T.BufferAttribute(Float32Array.from(decode('rgb',Uint8Array),x=>linear[x]),3))
 g.setAttribute('skinIndex',new T.BufferAttribute(decode('bones',Uint8Array),4))
 g.setAttribute('skinWeight',new T.BufferAttribute(decode('weights',Uint8Array),4,true))
 g.setIndex(new T.BufferAttribute(decode('idx',Uint32Array),1))
 g.computeVertexNormals()
 const bones=Array.from({length:data.count},()=>{const b=new T.Bone();b.matrixAutoUpdate=false;model.add(b);return b})
 const rig=new T.Skeleton(bones)
 const mesh=new T.SkinnedMesh(g,new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide,shadowSide:T.BackSide}))
 mesh.bind(rig,new T.Matrix4());mesh.frustumCulled=false;mesh.castShadow=mesh.receiveShadow=true
 model.add(mesh)
 const outline=new T.MeshBasicMaterial({color:ink,side:T.BackSide})
 outline.onBeforeCompile=s=>{s.vertexShader=s.vertexShader.replace('#include <begin_vertex>','vec3 transformed = position + normal * .00165;')}
 const edge=new T.SkinnedMesh(g,outline)
 edge.frustumCulled=false;edge.bind(rig,new T.Matrix4());model.add(edge)
 const casio=watch();batch(casio)
 const [arm,,tail]=data.watch
 bones[arm].add(casio);casio.position.set(...tail);casio.position.z+=.012
 casio.rotation.set(Math.PI/2,0,Math.PI/2);casio.scale.setScalar(1.17)
 const card=group(scene,'Apartment pass')
 flat(card,0,0,0,.134,.084,.002,ink)
 for(const side of [-1,1]){
  flat(card,0,0,side*.0012,.131,.081,.0005,milk)
  flat(card,0,.018,side*.00155,.131,.013,.0003,ink)
  flat(card,-.042,-.013,side*.00155,.022,.016,.0003,0xc6a269)
 }
 const passShadow=shadow(scene,0,.151,0,.142,.09,.35)
 const phone=get('Phone').clone()
 phone.name='Pocket handset'
 scene.add(phone)
 phone.scale.setScalar(.26)
 const pivot=vec(...data.hand[1])
 const grip=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(vec(0,1,0),vec(0,0,1),vec(1,0,0)))
 grip.multiply(new T.Quaternion().setFromAxisAngle(vec(1,0,0),.156))
 const cradle=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(vec(0,1,0),vec(1,0,0),vec(0,0,-1)))
 // Use the same baked hand transform for both the held card and its release.
 const release=14.625,land=15.04
 function handAt(t){
  const f=t*24,a=Math.floor(f),b=Math.min(data.roots.length-1,a+1)
  const [x,z,yaw]=data.roots[a].map((v,i)=>T.MathUtils.lerp(v,data.roots[b][i],f-a))
  const m=new T.Matrix4()
  for(let j=0;j<12;j++){
   const k=data.hand[0]*12+j
   m.elements[(j%4)*4+(j>>2)]=T.MathUtils.lerp(poses[a*bones.length*12+k],poses[b*bones.length*12+k],f-a)
  }
  return new T.Matrix4().makeRotationY(yaw).setPosition(x,-1.18,z)
   .multiply(new T.Matrix4().makeRotationX(-Math.PI/2)).scale(vec(1.56,1.56,1.56)).multiply(m)
 }
 function carry(m){
  card.position.copy(pivot).add(vec(.0193,-.069,-.105)).applyMatrix4(m)
  card.quaternion.setFromRotationMatrix(new T.Matrix4().extractRotation(m)).multiply(grip).normalize()
 }
 function props(t){
  const m=bones[data.hand[0]].matrixWorld
  card.visible=true
  carry(t<release?m:handAt(release))
  passShadow.visible=t>release
  if(t>release){
   const dt=t-release,duration=land-release,u=Math.min(1,dt/duration)
   const settle=smooth(t,land,land+.23)
   card.position.lerp(vec(1.29,.153,6.32),u)
   card.position.y+=.5*15.3*duration*duration*u*(1-u)
   card.position.x+=.124*settle
   const bounce=Math.max(0,1-(t-land)/.15)
   card.position.y+=.018*Math.abs(Math.sin(bounce*Math.PI))*bounce
   card.quaternion.slerp(new T.Quaternion().setFromEuler(new T.Euler(-Math.PI/2,0,.38)),u)
   card.rotateZ(Math.PI*2*u-.23*settle)
   passShadow.position.x=card.position.x;passShadow.position.z=card.position.z
   passShadow.rotation.z=.38-.23*settle
   passShadow.material.opacity=smooth(t,land-.09,land)
  }
  phone.visible=t>=16.34
  phone.position.copy(pivot).add(vec(.026,-.034,-.131)).applyMatrix4(m)
  phone.quaternion.setFromRotationMatrix(new T.Matrix4().extractRotation(m)).multiply(cradle).normalize()
  phone.translateY(-.015)
 }
 const contact=group(scene,'Footfall shadows')
 const pads=['left','right'].map(()=>shadow(contact,0,-1.167,0,.236,.465,.31))
 const poses=decode('poses',Float32Array)

 return {root,card,contact,phone,passShadow,pose(t){
  const f=Math.min(data.roots.length-1,t*24),a=Math.floor(f),b=Math.min(data.roots.length-1,a+1),u=f-a
  const [x,z,yaw,angle]=data.roots[a].map((v,i)=>T.MathUtils.lerp(v,data.roots[b][i],u))
  root.position.set(x,-1.18,z);root.rotation.y=yaw

  for(let i=0;i<bones.length;i++){
   const bone=bones[i],m=bone.matrix.elements
   for(let j=0;j<12;j++){
    const k=i*12+j
    m[(j%4)*4+(j>>2)]=T.MathUtils.lerp(poses[a*bones.length*12+k],poses[b*bones.length*12+k],u)
   }
   bone.matrixWorldNeedsUpdate=true
  }
  root.updateMatrixWorld(true)
  data.feet.forEach(([i,base,tip],j)=>{
   const m=bones[i].matrixWorld
   const p=vec(...base).applyMatrix4(m),q=vec(...tip).applyMatrix4(m)
   const foot=pads[j]
   foot.position.set((p.x+q.x)/2,-1.168,(p.z+q.z)/2)
   foot.rotation.order='YXZ';foot.rotation.y=Math.atan2(q.x-p.x,q.z-p.z)
   foot.material.opacity=1-smooth(p.y,-1.02,-.885)
  })
  props(t)
  return t<=4.32||t>=10.35?0:angle
 }}
}

export function arrival(){
 const hinge=get('Entry hinge'),hall=get('Landing'),seated=get('Rowan seated')
 const excluded=scene.children.filter(o=>!['Apartment','Notebook','Phone','Desk tequila','Desk caballito','Apartment lighting','Landing'].includes(o.name)&&o.visible)
 const fill=new T.PointLight(0xffe8c9,5.5,6)
 fill.position.set(-1.9,2.78,10.86);fill.visible=false;scene.add(fill)
 let person,active=false,elapsed=0
 function select(on){
  if(!on&&!active)return
  person??=actor()
  elapsed=0
  active=on
  for(const o of excluded)o.visible=!on
  seated.visible=!on
  person.root.visible=person.contact.visible=fill.visible=hall.visible=on
  person.phone.visible=person.passShadow.visible=person.card.visible=false
  get('Phone').visible=!on
  hinge.rotation.y=0
  window.apartmentDoor.setLocked(true)
 }
 window.arrival={select,get active(){return active},get time(){return elapsed},get angle(){return hinge.rotation.y}}
 function shot(pos,look,fov){
  camera.position.set(...pos);camera.lookAt(...look);camera.fov=fov
 }
 return time=>{
  if(!active)return
  const t=Math.min(19,Math.max(0,time))
  elapsed=t
  hall.visible=true
  for(const o of excluded)if(o!==seated)o.visible=t>=11.38
  const angle=person.pose(t)
  hinge.rotation.y=angle
  hall.userData.update?.(t)
  window.apartmentDoor.setLocked(t<3.13||(t>=10.62&&angle===0))
  const {x,z}=person.root.position
  if(t<2.38)shot([x+2.51,1.03,12.36],[x+.1,.45,z-.18],65)
  else if(t<3.81)shot([.25,.12,9.82],[-.58,.43,9.24],36)
  else if(t<5.24)shot([.52,.82,12.28],[-1.57,.52,9.45],56)
  else if(t<7.42)shot([.26,1.03,4.07],[-1.64,.44,8.38-.8*smooth(t,5.24,7)],59)
  else if(t<9.92)shot([-2.93-1.13*smooth(t,8.16,9.82),2.08,4.98],[-1.92,.64,7.26+.69*smooth(t,8.35,10)],51)
  else if(t<11.38)shot([.39,.86,6.85],[-1.01,.49,8.8],43)
  else if(t<13.86)shot([1.91,1.47,3.79],[-.83+.83*smooth(t,11.4,13.86),.48,7.14-smooth(t,11.4,13.86)],54)
  else if(t<15.55)shot([1.83,1.19,7.71],[.39+.67*smooth(t,14.48,15.15),.46,6.19],46)
  else if(t<17.44)shot([.92,.59,7.45],[.045,.15+.65*smooth(t,16.36,17.42),6.39],38)
  else shot([-.79,1.47,6.86],[.36,.88,6.15],46)
 }
}
