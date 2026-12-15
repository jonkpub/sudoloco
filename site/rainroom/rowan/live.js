import {arrival} from './arrival.js'
import {T,group,scene,shadow} from '../kit.js'
import {watch} from '../watch/model.js'
import {batch} from '../watch/batch.js'
const palette={cloth:0xf7f0de,coat:0xe1d7c4,denim:0xbabbb8,skin:0xffefd9,nail:0xfff6e8,leather:0xeee6d7,sole:0xcebea6,knit:0xdbcdb6,white:0xfffdf5,ink:0x121114,seam:0x453e36}
const get=n=>scene.getObjectByName(n)
const seq=[[5,0],[10,6],[15,2],[20,5],[25,4],[30,8],[35,1],[40,7],[45,3],[50,9],[56,0],[61,5],[66,6]]
export async function rowan(){
 const [info,bin,motion,mount]=await Promise.all(['rig.json','rig.bin','motion.bin','wrist.json'].map(n=>fetch(n).then(r=>n.endsWith('json')?r.json():r.arrayBuffer())))
 const root=group(get('SeatAnchor'),'Rowan seated',0,-.8495,0)
 get('Desk chair').position.z=2.46
 get('Writing desk').scale.set(.66,1,.55);get('Writing desk').position.z=1.094
 get('SeatLift').position.y=.5045
 root.scale.setScalar(1.57)
 const axes=new T.Matrix4().set(-1,0,0,0, 0,0,1,0, 0,1,0,0, 0,0,0,1)
 const model=group(root,'Rowan');model.applyMatrix4(axes)
 const moving=[],delta=new Int16Array(motion)
 let offset=0,stride=0
 for(const [name,key,n,nt,animated,groups=[]] of info){
  const rest=new Float32Array(bin,offset,n*3);offset+=12*n
  const idx=new Uint32Array(bin,offset,nt*3);offset+=12*nt
  const geo=new T.BufferGeometry(),position=new T.BufferAttribute(rest.slice(),3)
  geo.setIndex(new T.BufferAttribute(idx,1));geo.setAttribute('position',position);geo.computeVertexNormals()
  const color=palette[key]??0xfffaec
  let offsetTri=0
  const materials=groups.map(([m,count],i)=>{
   geo.addGroup(offsetTri,count*3,i);offsetTri+=count*3
   return new T.MeshBasicMaterial({color:palette[m]??palette.ink,side:T.DoubleSide})
  })
  const mesh=new T.Mesh(geo,groups.length?materials:new T.MeshBasicMaterial({color,side:T.DoubleSide}));model.add(mesh);mesh.name=name
  const line=!['ink','seam'].includes(key)&&!/^Nails|Catchlight|Sclera/.test(name)
  let outer,shift
  if(line){
   const g=new T.BufferGeometry(),normal=geo.attributes.normal.array
   const r=/Hand|Nasal|Nose|Chin|Ala|Auricle/.test(name)?.00095:.0019
   shift=normal.map(f=>f*r)
   outer=new T.BufferAttribute(rest.map((v,i)=>v+shift[i]),3)
   g.setIndex(geo.index);g.setAttribute('position',outer)
   const contour=new T.Mesh(g,new T.MeshBasicMaterial({color:0x151313,side:T.BackSide}));mesh.add(contour)
  }
  if(animated){moving.push({position,outer,shift,rest,k:stride});stride+=n*3}
 }
 const casio=watch();batch(casio);model.add(casio)
 casio.matrixAutoUpdate=false
 const props=[['Notebook',.355,.008,.0014,1.766],['Phone',.365,.496,.001,1.793],['Desk tequila',.42,-.635,.002,1.33],['Desk caballito',.41,-.478,.002,1.675],['Reflected MacBook',.355,.008,.036,-6.16]]
 for(const [n,s,x,y,z] of props){const a=get(n);a.scale.setScalar(s);a.position.set(x,y,z)}
 for(const n of ['Seated reader','Seated reader • secondary']){const o=get(n);o.scale.multiplyScalar(.57);o.position.y=.78}
 for(const x of [-.269,.269])shadow(root,x/1.57,.004,-.54,.135,.304,.17)
 const keys=[]
 get('Notebook').traverse(o=>{if(o.name.startsWith('Cap_'))keys.push(o)})
 scene.updateMatrixWorld(true)
 const hits=[]
 for(const s of [-1,1])for(const [x,z] of [[.0439,.503],[.0645,.5159],[.0877,.5132],[.1132,.4944],[.0199,.4377]]){
  const dist=o=>{const p=o.getWorldPosition(new T.Vector3());return Math.hypot(p.x-s*1.57*x,p.z-(2.51-1.57*z))}
  hits.push(z<.46?get('Cap_Space'):keys.slice().sort((a,b)=>dist(a)-dist(b))[0])
 }
 window.hits=hits.map(o=>o.name)
 let last=-1
 return {arrival:arrival(),run(t){
  let frame=Math.floor(t*24+.00001)%72
  if(frame===last)return
  last=frame
  casio.matrix.set(...mount[frame].flat()).multiply(new T.Matrix4().makeRotationX(Math.PI/2));casio.matrixWorldNeedsUpdate=true
  for(const {position,outer,shift,rest,k} of moving){
   let j=frame*stride+k
   for(let i=0;i<rest.length;i++){
    const v=rest[i]+delta[j+i]*.00001
    position.array[i]=v;if(outer)outer.array[i]=v+shift[i]
   }
   position.needsUpdate=true;if(outer)outer.needsUpdate=true
  }
  for(const o of hits)o.position.y=.006
  for(const [f,i] of seq)if(Math.abs(frame+1-f)<3)hits[i].position.y=.006*(1-Math.max(0,1-Math.abs(frame+1-f)/3)**1.35)
 }}
}
