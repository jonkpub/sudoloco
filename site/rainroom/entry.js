import {T,group,flat,panel,paint,ink,milk,shade,scene,camera} from './kit.js'

const eye=new T.Vector3(-1.775,1.32,8.97)
const bore=.028

// Cut one aligned sightline through both faces of the door.
function leaf(parent,name,x,y,z,w,h,d,color,outline){
 const shape=new T.Shape()
 shape.moveTo(-w/2,-h/2);shape.lineTo(w/2,-h/2);shape.lineTo(w/2,h/2);shape.lineTo(-w/2,h/2);shape.closePath()
 const hole=new T.Path()
 hole.absarc(-.025-x,eye.y-y,bore,0,Math.PI*2,true)
 shape.holes.push(hole)
 const geo=new T.ExtrudeGeometry(shape,{depth:d,bevelEnabled:false,curveSegments:24})
 geo.translate(0,0,-d/2)
 const mesh=new T.Mesh(geo,new T.MeshBasicMaterial({color}))
 mesh.name=name;mesh.position.set(x,y,z);parent.add(mesh)
 if(outline)for(const side of [-1,1]){
  flat(mesh,side*w/2,0,-d/2,.009,h,.009,ink)
  flat(mesh,0,side*h/2,-d/2,w,.009,.009,ink)
 }
}

export function entry(parent,room){
 // Full-height jambs leave a clear passage when the leaf swings inward.
 for(const [left,right] of [[-6.5,-2.65],[-.89,6.5]]){
  flat(room,(left+right)/2,1.14,9.06,right-left,4.72,.12,milk,'Back')
 }
 flat(room,-1.77,2.84,9.06,1.76,1.32,.12,milk,'Lintel')
 for(const x of [-2.65,-.89])flat(room,x,.5,9.045,.031,3.37,.18,ink)
 flat(room,-1.77,2.18,9.045,1.79,.032,.18,ink)
 flat(room,-1.77,-1.17,9.04,1.76,.022,.22,shade)
 const hinge=group(parent,'Entry hinge',-2.62,0,8.94)
 const door=group(hinge,'Pivot door',.87,0,.03)
 leaf(door,'Reveal',-.025,.50,.062,1.708,3.32,.133,shade,true)
 leaf(door,'Leaf',-.025,.50,-.034,1.707,3.32,.05,milk,true)
 flat(door,.719,.38,-.204,.044,1.24,.075,ink,'Pull')
 for(const y of [-.1,.88])flat(door,.719,y,-.13,.045,.052,.15,ink)
 flat(door,.59,.38,.238,.046,1.24,.075,ink,'Outer pull')
 for(const y of [-.1,.88])flat(door,.59,y,.184,.045,.052,.12,ink)
 const lens=group(door,'Peephole',-.025,eye.y,-.059)
 function rim(r,t,z,c){
  const m=new T.Mesh(new T.TorusGeometry(r,t,10,48),new T.MeshBasicMaterial({color:c}))
  m.position.z=z;lens.add(m)
 }
 rim(.045,.008,-.003,ink)
 rim(.037,.008,-.009,0xb49d7b)
 rim(.029,.005,-.014,ink)
 const tube=new T.Mesh(new T.CylinderGeometry(bore,bore,.23,48,1,true),new T.MeshBasicMaterial({color:ink,side:T.DoubleSide}))
 tube.rotation.x=Math.PI/2;tube.position.z=.095;lens.add(tube)
 const glass=new T.Mesh(new T.SphereGeometry(.026,32,16),new T.MeshBasicMaterial({color:0x406585,transparent:true,opacity:.54}))
 glass.scale.z=.4;glass.position.z=-.014;lens.add(glass)
 flat(lens,.009,.01,-.024,.009,.005,.002,new T.MeshBasicMaterial({color:0xe2f5ff}),'Screen_Glint')

 const reader=group(parent,'Card reader',-.59,.4,8.946)
 flat(reader,0,0,0,.174,.276,.05,ink)
 flat(reader,0,0,-.026,.157,.259,.008,0x373840)
 const led=flat(reader,0,.089,-.032,.119,.019,.006,new T.MeshBasicMaterial(),'Screen_Status')
 const icon=panel(reader,0,-.022,-.032,.115,.115,paint(192,192,q=>{
  q.strokeStyle='#fff';q.fillStyle='#fff';q.lineWidth=10;q.lineCap='round'
  q.beginPath();q.roundRect(20,66,86,66,9);q.stroke()
  q.fillRect(22,81,82,10)
  for(const r of [21,40,59]){
   q.beginPath();q.arc(111,99,r,-.72,.72);q.stroke()
  }
 },true),'Screen_Card')
 icon.rotation.y=Math.PI
 const glow=panel(reader,0,.089,-.037,.32,.17,paint(128,128,q=>{
  const g=q.createRadialGradient(64,64,0,64,64,64)
  g.addColorStop(0,'#ffffffaa');g.addColorStop(1,'#ffffff00')
  q.fillStyle=g;q.fillRect(0,0,128,128)
 },true),'Screen_Glow')
 glow.rotation.y=Math.PI;glow.material.blending=T.AdditiveBlending
 const outer=reader.clone()
 outer.name='Landing reader';outer.rotation.y=Math.PI;outer.position.z=9.152;parent.add(outer)
 reader.userData.locked=true
 // Short enclosed landing visible through the outer end of the viewer.
 const hall=group(scene,'Landing',eye.x,0,9.13)
 flat(hall,0,.95,3.6,12,4.4,.1,0xb2ab9e)
 flat(hall,0,-1.2,1.78,12,.04,3.66,0x494750)
 flat(hall,0,3.1,1.78,12,.04,3.66,0xe8dfcf)
 flat(hall,0,-1.10,3.52,12,.15,.04,ink)
 for(const x of [-3.7,0,3.7]){
  flat(hall,x,.5,3.5,1.84,3.4,.08,ink)
  flat(hall,x,.49,3.45,1.76,3.34,.04,0x635e5b)
  const number=panel(hall,x,1.39,3.425,.52,.23,paint(256,112,q=>{
   q.fillStyle='#ebd3a7';q.font='56px monospace';q.textAlign='center'
   q.fillText(String(1804-Math.sign(x)*2),128,76)
  },true))
  number.rotation.y=Math.PI
  flat(hall,x+.68,.37,3.39,.046,1.19,.075,ink)
  flat(hall,x+1.27,1.8,3.46,.2,.5,.14,ink)
  flat(hall,x+1.27,1.8,3.38,.155,.43,.024,0xffe6b3)
  flat(hall,x,3.066,1.68,1.4,.03,.13,milk)
 }
 // Isolate the optics from exterior meshes that continue behind the apartment.
 const mask=new T.Mesh(new T.RingGeometry(.028,.12,96),new T.MeshBasicMaterial({color:0x0a090d,side:T.DoubleSide}))
 mask.position.set(0,eye.y,-.008)
 hall.add(mask)
 const shadeGlass=panel(hall,0,eye.y,-.007,.06,.06,paint(512,512,q=>{
  const fade=q.createRadialGradient(256,256,84,256,256,249)
  fade.addColorStop(0,'#110e1b00');fade.addColorStop(.84,'#110e1b55');fade.addColorStop(1,'#06040bef')
  q.fillStyle=fade;q.fillRect(0,0,512,512)
 },true))
 shadeGlass.rotation.y=Math.PI
 hall.traverse(o=>o.layers.enable(1))
 mask.layers.set(1);shadeGlass.layers.set(1)
 for(const x of [-4.7,4.1]){
  flat(hall,x,.95,1.76,.1,4.4,3.62,0x68645f)
  flat(hall,x,-1.105,1.76,.14,.15,3.62,ink)
 }
 for(const x of [-3.7,3.7]){
  flat(hall,x,.5,.012,1.77,3.36,.036,ink)
  flat(hall,x,.5,.04,1.72,3.31,.04,0x857e76)
  flat(hall,x,1.27,.064,.059,.059,.01,ink)
  flat(hall,x+.99,.4,.043,.15,.24,.06,ink)
  flat(hall,x+.99,.47,.076,.12,.018,.008,0xff4644)
  flat(hall,x+.63,.38,.09,.05,1.24,.08,ink)
 }

 for(const x of [-4,0,3.7]){
  flat(hall,x,-1.174,1.76,.012,.006,3.54,0x333136)
  flat(hall,x,3.055,1.68,1.52,.015,.176,0xffefca)
 }
 flat(hall,0,-1.175,.3,12,.006,.015,ink)
 flat(hall,0,-1.175,3.14,12,.006,.015,ink)
 hall.visible=false
}


export function doorControls(canvas){
 const reader=scene.getObjectByName('Card reader'),lens=scene.getObjectByName('Peephole')
 const hall=scene.getObjectByName('Landing')
 function lock(value){
  reader.userData.locked=!!value
  for(const name of ['Screen_Status','Screen_Card','Screen_Glow'])
   reader.getObjectByName(name).material.color.setHex(value?0xff3737:0x39ff91)
 }
 lock(true)
 window.apartmentDoor={get locked(){return reader.userData.locked},setLocked:lock}
 const ray=new T.Raycaster(),pointer=new T.Vector2()
 let start,peeking=false
 canvas.addEventListener('pointerdown',e=>{start=[e.clientX,e.clientY]})
 canvas.addEventListener('pointerup',e=>{
  if(!start||Math.hypot(e.clientX-start[0],e.clientY-start[1])>6)return
  if(window.arrival?.active)return
  if(peeking){peeking=false;return}
  const r=canvas.getBoundingClientRect()
  pointer.set(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height)
  ray.setFromCamera(pointer,camera)
  const hit=ray.intersectObjects(scene.getObjectByName('Apartment').children,true)[0]
  for(let o=hit?.object;o;o=o.parent){
   if(o===reader){lock(!reader.userData.locked);return}
   if(o===lens){peeking=true;return}
  }
 })
 document.querySelector('nav')?.addEventListener('click',()=>{peeking=false})
 window.addEventListener('keydown',e=>{if(e.key==='Escape')peeking=false})
 return ()=>{
  hall.visible=peeking
  camera.layers.set(peeking?1:0)
  if(!hall.visible)return
  camera.position.set(eye.x,eye.y,9.094)
  camera.rotation.set(0,Math.PI,0,'YXZ')
  camera.fov=96
 }
}
