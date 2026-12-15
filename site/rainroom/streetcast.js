import * as T from 'three'
import cast from './art/streetcast.json' with {type:'json'}

// Keep three short bone palettes per pedestrian instead of hundreds of posed
// vertex buffers. Every mesh has one draw call and can be exported as posed.
const decoded=new Map(), phases=new Map()
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0))
const coords=s=>Float32Array.from(new Int16Array(bytes(s).buffer),q=>q/8192)
const clips=['walk','jog','idle']
function getCast(id){
 if(decoded.has(id))return decoded.get(id)
 const raw=cast[id]
 if(!raw)throw new RangeError('Invalid street cast member '+id)
 const {name,stride,jogStride,joints}=raw
 const data={name,stride,jogStride,joints,xyz:coords(raw.xyz),weights:bytes(raw.weight),
             index:new Uint16Array(bytes(raw.idx).buffer),colors:bytes(raw.rgb)}
 data.cycles=clips.map(key=>{
  const [count,poses,hands]=raw[key]
  return {count,poses:coords(poses),hands:coords(hands)}
 })
 decoded.set(id,data)
 return data
}
export function streetPhases(){
 return Object.fromEntries(phases)
}
const linear=Float32Array.from({length:256},(_,v)=>new T.Color(v/255,0,0).convertSRGBToLinear().r)
const material=new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide})
material.name='Night shift • painted cloth'
export function streetActor(parent,id,name){
 const {xyz,weights,index,colors,cycles,joints,stride,jogStride,name:person}=getCast(id)
 const root=new T.Group()
 root.name=name||'Pedestrian '+id
 parent.add(root)
 const geo=new T.BufferGeometry(),pos=new Float32Array(xyz.length)
 geo.setAttribute('position',new T.BufferAttribute(pos,3).setUsage(T.DynamicDrawUsage))
 geo.setIndex(new T.BufferAttribute(index,1))
 geo.boundingSphere=new T.Sphere(new T.Vector3(0,.45,0),.71)
 const mesh=new T.Mesh(geo,material)
 mesh.name=root.name+' • '+person
 root.add(mesh)
 const matrices=new Float32Array(joints*12)
 const hand=new T.Vector3()
 function pose(phase,kind='walk'){
  const clip=clips.indexOf(kind)
  const {count,poses,hands}=cycles[clip]
  const normalized=phase-Math.floor(phase)
  const sample=normalized*count,i=Math.floor(sample),j=(i+1)%count
  const b=sample-i,a=1-b,n=matrices.length
  hand.set(...[0,1,2].map(k=>a*hands[3*i+k]+b*hands[3*j+k]))
  for(let k=0;k<n;k++)matrices[k]=a*poses[i*n+k]+b*poses[j*n+k]
  for(let k=0;k<pos.length;k+=3){
   const x=xyz[k],y=xyz[k+1],z=xyz[k+2],w=weights[k+2]/255
   let u=weights[k]*12,v=weights[k+1]*12
   for(let c=0;c<3;c++,u+=4,v+=4){
    const main=matrices[u]*x+matrices[u+1]*y+matrices[u+2]*z+matrices[u+3]
    pos[k+c]=w===1?main:w*main+(1-w)*(matrices[v]*x+matrices[v+1]*y+matrices[v+2]*z+matrices[v+3])
   }
  }
  geo.attributes.position.needsUpdate=true
  phases.set(mesh.name,[id,normalized,clip])
 }
 pose(0,'idle')
 // Soft directional cel values in the rest pose read under the street lamps.
 geo.computeVertexNormals()
 const rgb=new Float32Array(colors.length),norm=geo.attributes.normal.array
 for(let k=0;k<rgb.length;k+=3){
  const light=.735+.26*norm[k+1]-.075*norm[k+2]
  for(let c=0;c<3;c++)rgb[k+c]=light*linear[colors[k+c]]
 }
 geo.deleteAttribute('normal')
 geo.setAttribute('color',new T.BufferAttribute(rgb,3))
 return {root,mesh,hand,pose,stride,jogStride}
}
