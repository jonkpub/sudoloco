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
 flat(card,0,0,0,.157,.102,.006,ink)
 flat(card,0,0,.0036,.15,.095,.002,milk)
 flat(card,0,.021,.005,.15,.016,.002,ink)
 flat(card,-.048,-.018,.005,.028,.021,.002,0xcdab68)
 const contact=group(scene,'Footfall shadows')
 const pads=['left','right'].map(()=>shadow(contact,0,-1.167,0,.236,.465,.31))
 const poses=decode('poses',Float32Array)
 const hand=vec(...data.hand[2])
 return {root,card,contact,pose(t){
  const f=Math.min(288,t*24),a=Math.floor(f),b=Math.min(288,a+1),u=f-a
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
  card.visible=t<3.81
  card.position.copy(hand).applyMatrix4(bones[data.hand[0]].matrixWorld)
  const scan=smooth(t,2.25,3)*(1-smooth(t,3.4,3.96))
  card.position.x+=.06;card.position.y+=.028
  card.quaternion.setFromEuler(new T.Euler(-1.1*(1-scan),yaw-Math.PI,.13*(1-scan)))
  return t<=4.32||t>=10.35?0:angle
 }}
}

export function arrival(){
 const hinge=get('Entry hinge'),hall=get('Landing'),seated=get('Rowan seated')
 const excluded=scene.children.filter(o=>!['Apartment','Notebook','Phone','Desk tequila','Desk caballito','Apartment lighting','Landing'].includes(o.name)&&o.visible)
 const fill=new T.PointLight(0xffe8c9,12,6)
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
  person.card.visible=false
  hinge.rotation.y=0
  window.apartmentDoor.setLocked(true)
 }
 window.arrival={select,get active(){return active},get time(){return elapsed},get angle(){return hinge.rotation.y}}
 function shot(pos,look,fov){
  camera.position.set(...pos);camera.lookAt(...look);camera.fov=fov
 }
 return time=>{
  if(!active)return
  const t=Math.min(12,Math.max(0,time))
  elapsed=t
  hall.visible=true
  const angle=person.pose(t)
  hinge.rotation.y=angle
  window.apartmentDoor.setLocked(t<3.13||(t>=10.62&&angle===0))
  const {x,z}=person.root.position
  if(t<2.38)shot([x+2.51,1.03,12.36],[x+.1,.45,z-.18],65)
  else if(t<3.81)shot([.32,.91,10.19],[-.73,.42,9.27],33)
  else if(t<5.24)shot([.52,.82,12.28],[-1.57,.52,9.45],56)
  else if(t<7.42)shot([.26,1.03,4.07],[-1.64,.44,8.38-.8*smooth(t,5.24,7)],59)
  else if(t<9.92)shot([-2.93-1.13*smooth(t,8.16,9.82),2.08,4.98],[-1.92,.64,7.26+.69*smooth(t,8.35,10)],51)
  else shot([.39,.86,6.85],[-1.01,.49,8.8],43)
 }
}
