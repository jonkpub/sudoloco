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
 const hall=group(scene,'Landing',eye.x,0,9.13)
 corridor(hall,hinge)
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
 hall.visible=false
}


// Timber bays, brushed brass and slatted lanterns on the eighteenth floor.
// Leave a passage through the near wall for the real door and moving pull.
function corridor(hall,hinge){
 const pieces=[],pitch=3.7,half=7.5*pitch
 const add=(x,y,z,w,h,d,color,emit=0)=>pieces.push([x,y,z,w,h,d,color,emit])
 const plaster=0xa6a7a7,ash=0x837c74,oak=0x625950,trim=0x36363c,brass=0xc3a17a
 add(0,-1.2,1.78,half*2,.04,3.66,0x777884)
 add(0,3.1,1.78,half*2,.04,3.66,0xa19d95)
 add(0,.95,3.60,half*2,4.4,.1,plaster)
 for(const side of [-1,1]){
  add(side*half,.95,1.78,.1,4.4,3.7,ink)
  add(side*(half+.88)/2,.95,-.026,half-.88,4.4,.05,plaster)
 }
 add(0,2.64,-.026,1.76,.92,.05,plaster)
 // Tile expansion joints and narrow floor inlays continue into the unlit bays.
 for(const z of [.33,3.22]){
  add(0,-1.176,z,half*2,.004,.024,ink)
  add(0,-1.176,z+.044,half*2,.004,.012,brass)
 }
 for(let i=-7;i<=7;i++){
  const x=i*pitch
  for(const step of [-.5,0])add(x+step*pitch,-1.178,1.78,.013,.004,3.55,trim)
  add(x,2.976,1.78,.112,.2,3.55,trim)
  add(x,2.87,1.78,.082,.018,1.44,0xffeac9,.6)
  for(const far of [false,true]){
   const wall=far?3.55:0,sign=far?-1:1
   const strip=(dx,y,offset,w,h,d,color,emit)=>add(x+dx,y,wall+sign*offset,w,h,d,color,emit)
   strip(0,2.9,.095,pitch,.345,.19,trim)
   strip(0,2.73,.106,pitch,.032,.211,ink)
   strip(0,2.706,.135,pitch,.016,.028,0xffe4bc,.28)
   strip(-1.84,.78,.006,.019,3.94,.012,ink)
   strip(0,2.3,.006,pitch,.018,.012,ink)
   for(const side of [-1,1]){
    strip(side*1.365,-1.09,.026,.97,.18,.052,trim)
    strip(side*1.365,-1.03,.055,.97,.012,.012,ink)
   }
   if(far||i!==0){
    strip(0,.49,.033,1.825,3.34,.064,ink)
    strip(0,.48,.07,1.757,3.30,.034,i%3?ash:oak)
    strip(.666,.37,.145,.045,1.19,.075,ink)
    for(const y of [-.12,.86])strip(.666,y,.104,.043,.051,.074,ink)
    strip(0,1.31,.092,.055,.055,.012,ink)
    strip(1.14,.4,.046,.15,.24,.08,ink)
    strip(1.14,.47,.091,.106,.015,.006,0xff5145,.49)
    strip(0,-1.168,.042,1.71,.018,.072,brass,i%3===0?.17:.013)
   }
   // Offset the near and far lanterns to alternate their pools of light.
   const at=far?1.36:-1.36
   strip(at,.77,.012,.595,3.99,.022,oak)
   for(let j=-3;j<=3;j++)strip(at+j*.083,.77,.035,.037,3.99,.036,trim)
   strip(at,1.48,.087,.225,.70,.106,ink)
   strip(at,1.48,.165,.168,.603,.114,0xffd59e,.93)
   for(const y of [1.215,1.745])strip(at,y,.169,.182,.018,.13,ink)
   if(Math.abs(i)<=1){
    const label=paint(288,116,q=>{
     q.fillStyle='#18191d';q.fillRect(0,0,288,116)
     q.fillStyle='#d7b78d';q.font='57px monospace';q.textAlign='center'
     q.fillText(String((far?1804:1803)-2*i),144,78)
    })
    const plate=panel(hall,x+at,.91,wall+sign*.062,.41,.165,label)
    if(far)plate.rotation.y=Math.PI
   }
  }
 }
 const g=new T.BoxGeometry()
 g.setAttribute('lamp',new T.InstancedBufferAttribute(Float32Array.from(pieces,p=>p[7]),1))
 const mat=new T.MeshBasicMaterial()
 const corridorMesh=new T.InstancedMesh(g,mat,pieces.length)
 corridorMesh.name='Twilight corridor'
 for(const [i,[x,y,z,w,h,d,color]] of pieces.entries()){
  corridorMesh.setMatrixAt(i,new T.Matrix4().makeScale(w,h,d).setPosition(x,y,z))
  corridorMesh.setColorAt(i,new T.Color(color))
 }
 hall.add(corridorMesh)
 // Analytic pools keep dozens of distant fixtures in a single draw call.
 // Both the paper shades and their reflected light use the same dimmer.
 const power={value:new T.Vector3(1,1,0)}
 mat.onBeforeCompile=shader=>{
  shader.uniforms.power=power
  shader.vertexShader='attribute float lamp; varying float emission; varying vec3 place;\n'+shader.vertexShader.replace('#include <project_vertex>',`
   #include <project_vertex>
   place=(instanceMatrix*vec4(transformed,1.)).xyz;
   emission=lamp;`)
  shader.fragmentShader='uniform vec3 power; varying float emission; varying vec3 place;\n'+shader.fragmentShader.replace('#include <opaque_fragment>',`
   float side=place.z<1.775 ? -1. : 1.;
   float wall=min(place.z,3.55-place.z);
   float dx=mod(place.x-side*1.36+1.85,3.7)-1.85;
   float row=place.x-dx-side*1.36;
   float dim=(side<0. && abs(row)<.1) || abs(row+3.7)<.1 ? power.x : power.y;
   float pool=exp(-2.8*dx*dx-1.9*wall*wall-.85*pow(abs(place.y-1.48),2.));
   float ceiling=.32*exp(-3.*wall*wall-4.*abs(place.y-2.68));
   float floorGlow=.16*exp(-3.*dx*dx-1.4*wall*wall-7.*abs(place.y+1.18));
   float edge=1.-smoothstep(2.2,18.,abs(place.x));
   vec3 warm=vec3(1.,.69,.44);
   vec3 light=vec3(.068,.079,.119)+dim*warm*(pool*1.28+ceiling+floorGlow);
   light+=power.z*vec3(.24,.27,.33)*exp(-.85*place.x*place.x-1.2*place.z*place.z);
   outgoingLight=mix(vec3(.0014,.0016,.0024),outgoingLight*(light+emission*dim),edge*edge);
   #include <opaque_fragment>`)
 }
 const warm=new T.PointLight(0xffd2a0,2.1,3.8,2)
 warm.position.set(-1.36,1.5,.39)
 hall.add(warm)
 hall.userData.update=t=>{
  const phase=t%7.2
  const dip=(a,b)=>T.MathUtils.smoothstep(phase,a,a+.055)*(1-T.MathUtils.smoothstep(phase,b,b+.065))
  const flicker=.76+.05*Math.sin(t*3)-.55*dip(.53,.67)-.32*dip(.86,.94)
  power.value.set(flicker,.86+.05*Math.sin(t*1.46),Math.sin(hinge.rotation.y))
  warm.intensity=2.3*flicker
 }
 hall.userData.update(0)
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
