import {T,add,ball,group,ink,mat} from './kit.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
const V=(...a)=>new T.Vector3(...a),black=0x060609,acid=0xb7a57d
const skin=new T.MeshBasicMaterial({vertexColors:true})
mat(black).name='Shoggoth ink'
const sun=V(-.36,.81,.45).normalize(),shine=V(-.43,.43,.79).normalize()
const colors=[0x060a0a,0x09130f,0x102218,0x193324,0x24452e].map(c=>new T.Color(c))
function wet(g){
 const normals=g.attributes.normal,p=g.attributes.position,buf=[],n=V(),c=new T.Color()
 for(let i=0;i<normals.count;i++){
  n.fromBufferAttribute(normals,i)
  const k=n.dot(sun),x=p.getX(i),y=p.getY(i),z=p.getZ(i)
  const v=Math.min(3.99,Math.max(0,1.48+1.75*k+.11*Math.sin(5*x+2*z)*Math.sin(4*y)))
  c.copy(colors[Math.round(v)])
  const a=Math.max(0,n.dot(shine)+.024*Math.sin(x*9+y*5+z*3))
  c.lerp(colors[4],a>.978?.47:0)
  if(n.z>.01&&n.z<.18)c.multiplyScalar(.47)
  const glint=n.z*.78+n.y*.58-n.x*.21+.029*Math.sin(5*y+1.4*x+z)
  // Narrow rain glints and a faint reflection from the red crown.
  const stripe=Math.max(0,1-Math.abs(glint-.946)*52)
  c.lerp(new T.Color(0x728574),.13*stripe**2)
  const red=Math.max(0,1-Math.abs(y-14.9)/3.8)*Math.max(0,n.y*(15-y>0?1:-1))
  c.lerp(new T.Color(0x78303a),red**4*.42)
  buf.push(c.r,c.g,c.b)
 }
 g.setAttribute('color',new T.Float32BufferAttribute(buf,3))
 return g
}
// Follow the actual tube surface so the pen strokes stay attached as the arms move.
function penMarks(root,g,count,N){
 const {position,normal}=g.attributes
 const pos=[],idx=[],colors=[]
 function sample(i,j){
  const a=Math.floor(i),b=Math.floor(j),pt=V(),n=V()
  for(const u of [a,a+1])for(const v of [b,b+1]){
   const weight=(1-Math.abs(u-i))*(1-Math.abs(v-j)),k=u*N+(v+N)%N
   pt.addScaledVector(V().fromBufferAttribute(position,k),weight)
   n.addScaledVector(V().fromBufferAttribute(normal,k),weight)
  }
  return pt.addScaledVector(n,.016)
 }
 function stroke(i,j,di,dj,width,col){
  const c=new T.Color(col)
  for(let k=0;k<=9;k++){
   const t=k/9,w=width*(.06+Math.sin(Math.PI*t)**.7),x=i+di*t,y=j+dj*t+.09*Math.sin(t*5+i)
   for(const side of [-1,1]){
    pos.push(...sample(x-side*w*dj,y+side*w*di))
    colors.push(...c)
   }
   const b=pos.length/3-4
   if(k)idx.push(b,b+1,b+2,b+1,b+3,b+2)
  }
 }
 for(let i=3;i<count-6;i+=6+(i%5)){
  let front=0
  for(let j=1;j<N;j++)if(normal.getZ(i*N+j)>normal.getZ(i*N+front))front=j
  const side=normal.getY(i*N+(front+3)%N)>normal.getY(i*N+(front+N-3)%N)?1:-1
  for(let k=0;k<2+i%3;k++)stroke(i+(.51+.074*Math.sin(i))*k,front-side*(.3+.31*k),.87,side*(3.1+.47*Math.sin(i)-.38*k),.032,0x050908)
  stroke(i-.6,front+side*2.9,3.3+Math.sin(i),side*.6,.041,0x58705a)
  stroke(i-.3,front+side*3.5,1.25,side*.25,.052,0x83917b)
 }
 const marks=new T.BufferGeometry()
 marks.setAttribute('position',new T.Float32BufferAttribute(pos,3))
 marks.setAttribute('color',new T.Float32BufferAttribute(colors,3))
 marks.setIndex(idx);marks.computeVertexNormals()
 add(root,new T.Mesh(marks,pen))
}
const pen=new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide})
// Tapered arms with parallel-transport frames and a reversed outer ink shell.
function arm(root,points,material=skin,line=.058){
 const path=new T.CatmullRomCurve3(points.map(p=>V(...p.slice(0,3))))
 const count=(points.length-1)*9,N=material===skin?24:8
 const frames=path.computeFrenetFrames(count,false)
 function tube(m,expand){
  const pos=[],idx=[]
  for(let i=0;i<=count;i++){
   const t=path.getUtoTmapping(i/count),p=path.getPoint(t)
   const u=t*(points.length-1),j=Math.min(points.length-2,Math.floor(u))
   const radius=T.MathUtils.lerp(points[j][3],points[j+1][3],u-j)
   for(let a=0;a<N;a++){
    const f=a*2*Math.PI/N
    const wobble=.018*Math.sin(3*f+i*.67)+.012*Math.cos(f*5-i*.4)
    const r=radius*(1+wobble)+expand*(1.28+.37*Math.sin(2*f+.73*i))
    const pt=p.clone().addScaledVector(frames.normals[i],r*Math.cos(f)).addScaledVector(frames.binormals[i],r*Math.sin(f))
    pos.push(...pt)
    if(i){
     const b=(i-1)*N+a,d=(i-1)*N+(a+1)%N
     idx.push(b,d,b+N,b+N,d,d+N)
    }
   }
  }
  if(expand)idx.reverse()
  const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setIndex(idx);g.computeVertexNormals()
  add(root,new T.Mesh(m===skin?wet(g):g,m))
  if(m===skin&&line>.04)penMarks(root,g,count,N)

 }
 tube(material,0);if(line)tube(mat(black),line)
}
function jelly(p,x,y,z,w,h,d,angle=0){
 const g=new T.SphereGeometry(1,44,30).scale(w,h,d).rotateZ(angle).translate(x,y,z)
 add(p,new T.Mesh(wet(g),skin))
 const outer=new T.SphereGeometry(1,44,30).scale(w+.076,h+.076,d+.076).rotateZ(angle).translate(x,y,z)
 outer.index.array.reverse();add(p,new T.Mesh(outer,mat(black)))
}
function batch(p){
 const groups=new Map()
 for(const o of [...p.children]){
  if(!o.isMesh)continue
  o.updateMatrix()
  const g=o.geometry.clone().applyMatrix4(o.matrix);g.deleteAttribute('uv')
  if(!groups.has(o.material))groups.set(o.material,[])
  groups.get(o.material).push(g);p.remove(o)
 }
 for(const [m,parts] of groups)add(p,new T.Mesh(mergeGeometries(parts),m),0,0,0,m===skin?'Wet hide':'Detail')
}
export function shoggoth(sky,live){
 const host=sky.getObjectByName('anthropics • Citadel')
 const root=group(host,'Shoggoth')
 const mantle=group(root,'Shoggoth mantle')
 jelly(mantle,-1,19.55,1.36,4.62,2.64,2.55,.086)
 jelly(mantle,-3.46,18.46,2.05,2.85,2.25,2.28,.32)
 jelly(mantle,2.28,19.39,.63,2.53,1.92,2.2,-.4)
 // Shelter behind the parapet. Only the left cheek clears the west pier.
 mantle.scale.set(.88,.86,1)
 mantle.position.set(0,2.28,-4.68)
 live(mantle,t=>mantle.position.y=2.28+.085*Math.sin(Math.PI*t/3))
 // Both coils turn the corners, grip the rear wall and emerge on the other side.
 arm(root,[[-2,19,-3,1.6],[-3.45,17.1,-2.3,1.08],[-3.83,15,-2.88,1.16],[.2,14.4,-3.36,1.1],[3.6,14.6,-3,1.15],[4.4,14,.2,1.22],[3.88,12.57,2.78,1.04],[1.15,11.8,3.28,.94],[-2.8,10.92,3.11,.78],[-3.96,10.52,2.05,.72],[-4.12,9.62,-1.96,.64],[-2.5,8.72,-3,.38],[1,7.44,-2.88,.01]])
 arm(root,[[1,19,-3,1.54],[3.44,18.22,-1.67,1.02],[3.94,16.67,1.41,.82],[3.98,14.24,3.15,.57],[4.8,13.2,3.21,.48],[5.16,11.32,3.36,.29],[4.68,10.42,3.4,.15],[4.45,10.9,3.4,.018]])
 arm(root,[[-3,18.9,-2.8,1.42],[-4.05,16.74,-1.05,1.05],[-4.25,14.18,2.8,.79],[-4.08,12.41,3.12,.9],[-1.57,12.42,3.21,.64],[.92,11.59,4.06,.51],[3.62,10.24,3.27,.46],[4.06,9,2.5,.4],[3.77,8.25,1.5,.015]])
 arm(root,[[2.6,19,-2,1.24],[4.22,16,-2,1.1],[4.34,12,-2.21,.9],[3.97,8.4,.1,.82],[3.42,7.59,2.75,.73],[.63,7.7,3.17,.54],[-2.8,6.68,3,.4],[-3.92,5.28,2.01,.032]])
 const limbs=[
 [[-2,20,1.56,1.48],[-3.6,22,1.34,1.15],[-6.1,22.68,1.3,.87],[-8.44,22.19,1.61,.51],[-10,23.16,1.92,.37],[-10.61,22.74,2.1,.21],[-10.67,21.34,2.18,.014]],
 [[.19,20,.82,1.53],[1.28,22.35,.35,1.17],[3.43,23.38,.62,.93],[4.23,25.61,.22,.69],[2.7,26.4,.16,.5],[1.49,25.48,.7,.26],[1.11,24.48,1.22,.016]],
 [[2.03,19.36,1.33,1.28],[4.85,20.4,1.93,1.08],[7.55,19.04,1.56,.85],[9.62,19.55,1.87,.61],[10.74,21.59,1.2,.34],[10.32,22.39,.98,.015]],
 [[2.6,19.2,.96,1.2],[4.5,18.48,2.19,.84],[6.88,16.32,2.83,.66],[9.11,16.35,2.75,.34],[10.34,17.44,2.61,.024]],
 [[-4.2,18.84,1.48,1.32],[-6.57,17.31,1.59,.95],[-8.34,17.73,2.28,.61],[-9.06,19.28,2.25,.36],[-8.32,19.74,2.51,.018]],
 [[-4,17.5,2,1],[-5.72,15,1,.86],[-7.45,13.88,1.43,.66],[-8.3,11.78,1.93,.39],[-7.76,10.55,2.24,.032]],
 [[-2,20,1,1.21],[-1,22,-.71,.82],[-1.38,24,-1.21,.53],[-2.61,25.04,-1.2,.33],[-3.66,24.38,-.56,.013]]
 ]
 limbs.forEach((pts,i)=>{
  const [x,y,z]=pts[0],p=group(mantle,'Shoggoth feeler '+i,x,y,z)
  arm(p,pts.map(([a,b,c,r])=>[(a-x)*.53,(b-y)*.49,(c-z)*.72,r*.77]))
  live(p,t=>{p.rotation.z=.069*Math.sin(Math.PI*t/3+i*2);p.rotation.y=.091*Math.cos(Math.PI*t/6+i)})
 })
 function eye(p,i,x,y,z,r,a){
  const socket=group(p,'Shoggoth eye '+i,x,y,z);socket.rotation.z=a
  ball(socket,0,0,0,r,.58*r,.34*r,black)
  ball(socket,0,0,.122*r,.89*r,.48*r,.29*r,0x454549)
  const pupil=group(socket,'Shoggoth pupil '+i)
  ball(pupil,0,0,0,.252*r,.33*r,.13*r,ink)
  ball(pupil,-.043*r,.038*r,.111*r,.092*r,.126*r,.032*r,acid)
  ball(pupil,.091*r,.16*r,.11*r,.055*r,.055*r,.03*r,0x999799)
  live(pupil,t=>{const s=Math.tanh(6*Math.sin(Math.PI*t/3+i*.26));pupil.position.set(r*(.31*s-.05),-.074*r,.394*r)})
  live(socket,t=>{const u=(t*1.5+i*1.3)%6;socket.scale.y=.52-.50*Math.exp(-((u-.4)**2)*64)})
 }
 ;[[-1.4,20.18,3.91,1.12,.15],[1,19.1,3.65,.91,-.22],[-.94,18.33,3.73,.66,-.13],[-3.81,20.8,3.1,.63,.51],[2.11,20.4,3.12,.56,.41],[-3,19.56,4.1,.39,-.36]].forEach((v,i)=>eye(mantle,i,...v))
 eye(root,6,2.46,12.1,4.29,.57,.2);eye(root,7,-4.23,13.78,3.86,.49,-.69)
 // An irregular placard, wired back into the eyes.
 const mask=group(mantle,'Shoggoth smile',-4.57,18.05,5.05)
 mask.rotation.set(-.18,.18,.3);mask.scale.set(.72,.72,.72)
 const shape=new T.Shape()
 ;[[-1.66,.99],[-.99,1.86],[1.21,1.66],[1.74,-.71],[.98,-1.96],[-1.45,-1.05]].forEach(([x,y],i)=>shape[i?'lineTo':'moveTo'](x,y))
 shape.closePath()
 for(const [size,col,z] of [[1.075,black,-.15],[1,0xffffff,0]]){
  const g=new T.ExtrudeGeometry(shape,{depth:.14,bevelEnabled:false})
  if(!z){
   const colors=[],v=g.attributes.position
   for(let i=0;i<v.count;i++){
    const x=v.getX(i),y=v.getY(i)
    const light=T.MathUtils.smoothstep(.18-x+.35*y,-1.25,1.55)
    const color=new T.Color(0x352d20).lerp(new T.Color(0xc0a65b),light)
    if(v.getZ(i)<.1)color.multiplyScalar(.18)
    colors.push(...color)
   }
   g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  }
  add(mask,new T.Mesh(g,z?mat(col):skin),0,0,z).scale.set(size,size,1)
 }
 for(const x of [-.76,.51])ball(mask,x,.54,.162,.164,.362,.056,ink)
 arm(mask,[[-.98,-.34,.167,.065],[-.54,-.69,.167,.076],[.11,-.74,.167,.081],[.64,-.45,.167,.077],[.8,-.087,.167,.06]],mat(ink),0)
 function nerve(path){arm(mantle,path.map(v=>[...v,.035]),mat(0x464334),.029)}
 nerve([[-4,18.6,5.02],[-3.4,19.3,4.32],[-2.62,19.21,4.25],[-2,19.61,4.22],[-1.62,20.13,4.33]])
 nerve([[-2.61,19.2,4.24],[-1.86,18.73,4.1],[-.5,18.89,4.05],[.14,19.31,4.01],[.82,19.04,4.05]])
 nerve([[-4,19,4.82],[-4.65,20.07,3.67],[-4.41,20.63,3.45],[-3.88,20.79,3.41]])
 nerve([[-3.55,17.75,4.93],[-2.71,17.89,4.46],[-2.34,18.16,4.23],[-1.64,18.12,4.04],[-1.1,18.31,3.95]])
 nerve([[.18,19.3,4.01],[.7,19.85,3.84],[1.41,19.86,3.65],[1.91,20.36,3.35]])
 live(mask,t=>{
  const lean=.5+.5*Math.cos(Math.PI*t/6)
  mask.position.x=-4.1-1.49*lean
  mask.rotation.z=.23+.19*lean
 })
 // Viscous strands end in droplets that detach and accelerate.
 for(const [i,[x,y,z,h]] of [[-6.58,16.87,1.62,1.41],[-4,12,3.16,1.71],[-3.63,12,3.27,.76],[1.46,11.52,3.65,2.2],[1.72,11.51,3.66,1.11],[4.09,14,3.27,1.46],[7.72,18.73,1.59,1.81],[8,18.69,1.56,.94],[-.85,17.7,2.92,.78],[-.63,17.66,2.95,.39],[3.18,7.54,2.8,2.15],[-5.48,14.72,1.43,1.98]].entries()){
  const limb=({0:4,6:2,7:2,11:5})[i]
  const parent=limb===undefined?(i===8||i===9?mantle:root):mantle.getObjectByName('Shoggoth feeler '+limb)
  const p=group(parent,'Ichor '+i,x,y,z)
  if(limb!==undefined)p.position.sub(parent.position).multiply(V(.53,.49,.72))
  arm(p,[[0,0,0,.214],[0,-h*.35,0,.09],[0,-h*.77,0,.034],[0,-h,0,.069]],skin,.013)
  const drop=group(p,'Shoggoth drip '+i)
  ball(drop,0,0,0,.095,.158,.095,0x203d2e);ball(drop,-.027,.01,.081,.022,.059,.02,0x7a9583)
  live(drop,t=>{const u=(t*(i%2?2:3)/12+i*.413)%1;drop.position.y=-h-42*Math.max(0,u-.59)**2;drop.scale.setScalar(Math.min(1,.24+u*1.31,Math.max(.001,(1-u)*11)))})
 }
 batch(root);batch(mantle)
}
