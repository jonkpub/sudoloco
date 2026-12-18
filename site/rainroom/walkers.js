import {T,add,group,paint,top,ink} from './kit.js'
import {residents,routeAt} from './footpaths.js'
import {streetActor} from './streetcast.js'

// Eight stitched gores. Each rib ends a little lower than the stretched
// fabric between the ribs. The shaft pivots about the actor's closed hand.
function umbrella(parent,name,color){
 const o=group(parent,name+' • umbrella')
 const points=[],colors=[]
 const vertex=(p,c)=>{points.push(...p);colors.push(...c)}
 const edge=new T.Color(ink),base=new T.Color(color)
 function canopy(a,r){
  const rib=Math.cos(8*a)
  return [Math.cos(a)*r,.557-1.27*r*r-.013*r/.32*rib,Math.sin(a)*r]
 }
 for(let j=0;j<64;j++){
  const a=j*Math.PI/32,b=(j+1)*Math.PI/32
  const c=base.clone().multiplyScalar(.88+.17*Math.sin(a)+.08*Math.cos(a*8))
  for(let k=1;k<=6;k++){
   const r=k===6?.322:k*.063
   const p=canopy(a,(k-1)*.063),q=canopy(b,(k-1)*.063),s=canopy(a,r),t=canopy(b,r)
   const m=k===6?edge:c
   vertex(p,m);vertex(t,m);vertex(s,m)
   if(k>1){vertex(p,m);vertex(q,m);vertex(t,m)}
  }
 }
 for(const [r,y,h,tint] of [[.008,-.052,.62,0xbfc1bd],[.016,-.064,.112,ink],[.017,.55,.034,ink]]){
  const shaft=new T.CylinderGeometry(r,r,h,8).translate(0,y+h/2,0).toNonIndexed()
  points.push(...shaft.attributes.position.array)
  for(let i=0;i<shaft.attributes.position.count;i++)colors.push(...new T.Color(tint))
  shaft.dispose()
 }
 const g=new T.BufferGeometry()
 g.setAttribute('position',new T.Float32BufferAttribute(points,3))
 g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
 add(o,new T.Mesh(g,new T.MeshBasicMaterial({side:T.DoubleSide,vertexColors:true})),0,0,0,name+' • rain silk')
 return o
}
export function walkers(road,live){
 const contact=paint(128,64,(q,w,h)=>{
  q.scale(1,.5)
  const g=q.createRadialGradient(64,64,0,64,64,64)
  g.addColorStop(0,'#101018b0');g.addColorStop(1,'#10101800')
  q.fillStyle=g;q.fillRect(0,0,w,2*h)
 },true)
 for(const [id,path,offset,speed,tint] of residents){
  const name='Night walker '+String(id).padStart(2,'0')
  const pivot=group(road,name)
  const actor=streetActor(pivot,id,name+' • cast')
  const shade=tint?umbrella(pivot,name,tint):null
  const jog=id===7
  const stride=jog?actor.jogStride:actor.stride
  top(pivot,-.04,.004,0,.61,.34,contact,name+' • contact')
  live(pivot,t=>{
   // The gait is driven by distance travelled, including through corners.
   const [x,z,yaw,d]=routeAt(id,path,offset,speed,t)
   pivot.position.set(x,.115,z)
   pivot.rotation.y=yaw
   actor.pose(d/stride,jog?'jog':'walk')
  })
  if(shade)live(shade,t=>{
   shade.position.copy(actor.hand)
   shade.rotation.z=.135+.035*Math.sin(t*3+id)
   shade.rotation.x=-Math.sign(actor.hand.z)*.17+.042*Math.sin(t*2+id)
   shade.scale.y=1.005+.092*Math.cos(pivot.rotation.y)
  })
 }
}
