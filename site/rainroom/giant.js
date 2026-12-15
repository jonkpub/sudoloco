import {beard} from './beard.js'
import {relief} from './visage.js'
import {registerFigure} from './occlusion.js'
import {expression} from './expression.js'
import source from './art/pointing.png'
import {T,add,group,paint,panel,cyl,flat} from './kit.js'
const sheet=new Image();sheet.src=source
export const giantReady=sheet.decode()
const clamp=v=>Math.max(0,Math.min(1,v))
const V=(...a)=>new T.Vector3(...a)
const mix=(a,b,u)=>a.clone().lerp(b,u)
const scale=.012
// Front portrait and chest share a registration point on the supplied pose sheet.
function portrait(parent,face,blue=false){
 const [x,y,w,h]=face?[360,165,326,420]:[218,480,610,630]
 const mat=paint(w,h,c=>{
  c.translate(-x,-y)
  const shape=new Path2D(face?
   'M418 362 C389 162 655 158 627 355 Q671 336 621 434 C614 566 446 614 424 435 Q378 376 418 362Z':
   'M443 483 L601 483 L606 535 Q645 561 733 599 Q789 635 791 703 L719 731 L698 810 702 1100 345 1100 341 810 323 730 248 703 Q250 620 315 597 L442 534Z')
  c.fill(shape)
  const mask=c.getImageData(0,0,w,h).data
  c.clearRect(x,y,w,h)
  c.drawImage(sheet,0,0)
  const im=c.getImageData(0,0,w,h),p=im.data
  for(let i=0;i<p.length;i+=4){
   const u=i/4%w+x,v=Math.floor(i/4/w)+y,a=Math.abs(u-523)
   const erase=face?(v>433||v>402&&a>61&&a<98||Math.abs(a-45)<25&&v>349&&v<380):(v<590||a>159&&v<645)
   const light=erase?0:clamp((p[i]-10)/245),core=erase?0:clamp((p[i+1]-15)/192)
   const base=mask[i+3]/255,scan=(.5+.5*Math.cos(v*.98))**5
   const cut=face?clamp((539-v)/22)*clamp((Math.min(138,143-.72*Math.max(0,v-425)-.58*Math.max(0,v-516))-a)/7)
    :clamp((1080-v)/217)*clamp((v-563)/36)*clamp((Math.max(187,207-(v-670)*.65)-a)/22)
   let alpha=clamp(light*1.3+base*((face?.21:.34)+.15*scan))*cut
   if(blue){
    
    const brow=clamp((v-326)/6)*clamp((350-v)/6)*clamp((83-a)/6)*clamp((a-11)/5)
    alpha=clamp(brow*light*1.5)*cut
    p[i]=6+135*core;p[i+1]=54+light*163+scan*30;p[i+2]=162+light*118+scan*53
   }else{
    p[i]=255;p[i+1]=57+core*177+light*18;p[i+2]=106+core*118+light*15
   }
   p[i+3]=255*alpha
  }
  c.putImageData(im,0,0)
 },true)
 const geo=new T.PlaneGeometry(w*scale,h*scale,face?128:64,face?160:80),p=geo.attributes.position
 for(let i=0;i<p.count;i++){
  const u=p.getX(i),v=p.getY(i)
  // Recess the bare jaw inside the beard, retaining the lip seat.
  if(face&&v<-.61&&Math.abs(u)>1)p.setX(i,u*(1-.3*clamp((-v-.61)*3)))
  const inset=clamp((-v-.54)*2.6)*clamp((Math.abs(u)-.33)*5+(-v-1.22)*4)
  p.setZ(i,face?relief(u,v)-.39*inset:.83*Math.sqrt(Math.max(0,1-(u/3.65)**2-(v/5.5)**2)))
 }
 geo.computeVertexNormals()
 const mesh=add(parent,new T.Mesh(geo,mat),0,0,blue?.015:0,blue?'Beacon • cobalt':face?'Beacon • contours':'Beacon • chest')
 mesh.renderOrder=blue?6:face?5:1
 return mesh
}
// Rounded, tapered limb sections. The grazing-angle emission follows the
// camera even when the index finger points straight down the viewing axis.
function plasma(hand=false){
 const m=new T.MeshBasicMaterial({color:0xff527c,transparent:true,opacity:.47,depthWrite:false})
 m.name=hand?'Beacon • fingertips':'Beacon • plasma'
 m.customProgramCacheKey=()=>m.name
 m.onBeforeCompile=s=>{
  const decl='varying vec3 vNorm, vEye; varying float level, along;\n'
  s.vertexShader=decl+s.vertexShader.replace('#include <project_vertex>',`#include <project_vertex>
   along=uv.x;vNorm=normalMatrix*normal; vEye=-mvPosition.xyz;level=(modelMatrix*vec4(position,1.)).y;`)
  s.fragmentShader=decl+s.fragmentShader.replace('#include <opaque_fragment>',`
   float n=abs(dot(normalize(vNorm),normalize(vEye)));
   float rim=1.-smoothstep(.1,.39,n);
   float scan=pow(.5+.5*cos(level*67.),5.);
   outgoingLight=mix(vec3(1.,.04,.135),vec3(1.,.36,.38),rim);
   diffuseColor.a=.37+.14*scan+.2*rim;
   ${hand?'diffuseColor.a=.48+.12*scan+.42*rim;outgoingLight=mix(vec3(.88,.04,.10),vec3(1.,.75,.71),rim);':''}
   #include <opaque_fragment>`)
 }
 return m
}
// Loft elliptical rings through the whole arm, including the wrist and palm.
// Parallel transport from the palm keeps the thumb side aligned during bends.
function skin(root,name,material,digit=false){
 const g=new T.BufferGeometry(),sides=digit?14:32
 const obj=add(root,new T.Mesh(g,material),0,0,0,'Beacon • '+name)
 obj.renderOrder=digit?8:4
 obj.frustumCulled=false
 obj.userData.loft=true
 return (rings,across)=>{
  const n=rings.length
  if(!g.attributes.position){
   const faces=[]
   for(let i=1;i<n;i++)for(let j=0;j<sides;j++){
    const a=(i-1)*sides+j,b=(i-1)*sides+(j+1)%sides
    faces.push(a,b,a+sides,b,b+sides,a+sides)
   }
   g.setIndex(faces)
   g.setAttribute('uv',new T.Float32BufferAttribute(Array.from({length:n*sides*2},(_,i)=>i%2?0:Math.floor(i/(sides*2))/(n-1)),2))
   g.setAttribute('position',new T.BufferAttribute(new Float32Array(n*sides*3),3))
  }
  const p=g.attributes.position
  let previous,normal=across.clone()
  for(let i=n-1;i>=0;i--){
   const [c,w,d=w]=rings[i]
   const axis=name==="mantle"?V(0,1,0):rings[Math.min(i+1,n-1)][0].clone().sub(rings[Math.max(i-1,0)][0]).normalize()
   if(previous)normal.applyQuaternion(new T.Quaternion().setFromUnitVectors(previous,axis))
   if(Math.abs(axis.dot(normal))>.999)normal=V(0,0,1)
   normal.addScaledVector(axis,-normal.dot(axis)).normalize()
   const binormal=V().crossVectors(axis,normal)
   for(let j=0;j<sides;j++){
    const a=j*2*Math.PI/sides,u=w*Math.cos(a),v=d*Math.sin(a)
    p.setXYZ(i*sides+j,c.x+normal.x*u+binormal.x*v,c.y+normal.y*u+binormal.y*v,c.z+normal.z*u+binormal.z*v)
   }
   previous=axis
  }
  p.needsUpdate=true
  g.computeVertexNormals()
  g.computeBoundingSphere()
 }
}
function armSurface(draw,s,e,w,axis,cross){
 const line=(a,b,t)=>mix(a,b,t)
 const hand=t=>w.clone().addScaledVector(axis,t)
 const rings=[]
 // A circular fillet keeps the inside of the elbow from folding through itself.
 const incoming=e.clone().sub(s).normalize(),outgoing=w.clone().sub(e).normalize()
 const theta=incoming.angleTo(outgoing),tan=Math.tan(theta/2)
 const cut=Math.min(.59*tan,.54*Math.min(s.distanceTo(e),w.distanceTo(e)))
 const a=e.clone().addScaledVector(incoming,-cut),b=e.clone().addScaledVector(outgoing,cut)
 const axisOfBend=V().crossVectors(incoming,outgoing).normalize()
 const radial=V().crossVectors(incoming,axisOfBend).multiplyScalar(cut/Math.max(.00001,tan))
 const center=a.clone().sub(radial)
 const elbowR=Math.min(.54,.98*radial.length())
 for(const [t,r] of [[-.26,.001],[-.245,.28],[-.19,.53],[-.11,.73],[0,.84]])
  rings.push([line(s,e,t),r])
 for(const [t,r] of [[.19,.875],[.41,.79],[.58,.74],[.74,.725],[.9,.62],[1,elbowR]])
  rings.push([line(s,a,t),r])
 for(let i=1;i<=16;i++){
  const t=i/16
  rings.push([center.clone().add(radial.clone().applyAxisAngle(axisOfBend,theta*t)),elbowR])
 }
 for(const [t,r] of [[.15,.59],[.29,.615],[.46,.56],[.7,.43],[.87,.35]])
  rings.push([line(b,w,t),r])
 rings.push([mix(line(e,w,.97),hand(.08),.5),.34,.28],
  [hand(.17),.39,.25],[hand(.36),.48,.245],[hand(.57),.5,.23],
  [hand(.7),.485,.2],[hand(.78),.42,.15],[hand(.83),.29,.09],[hand(.85),.001,.001])
 draw(rings,cross)
}
function fingerSurface(draw,points,cross,k){
 const curve=new T.CatmullRomCurve3(points)
 const r=k===4?.15:k===3?.106:.126
 const rings=[]
 for(let j=0;j<=15;j++){
  const t=j/15
  rings.push([curve.getPoint(t),r*(1.08-.32*t+.035*Math.cos(t*12))])
 }
 const tip=points[3],dir=curve.getTangent(1)
 for(const a of [.52,1.05,1.57])rings.push([tip.clone().addScaledVector(dir,.78*r*Math.sin(a)),r*.78*Math.cos(a)])
 draw(rings,cross)
}
// Deterministic per burst so scrubbing and movie export show the same glitches.
const tear={value:new T.Vector4()},tint={value:new T.Color()}
function faults(material){
 const prepare=material.onBeforeCompile
 material.onBeforeCompile=function(s,renderer){
  prepare.call(this,s,renderer)
  s.uniforms.tear=tear;s.uniforms.tint=tint
  const decl='varying vec2 fieldPos; uniform vec4 tear; uniform vec3 tint;\n'
  s.vertexShader=decl+s.vertexShader.replace('#include <project_vertex>',`
   vec3 loc=(modelMatrix*vec4(transformed,1.)).xyz-vec3(-9.,0.,-11.67);
   fieldPos=vec2(dot(loc.xz,vec2(.771,-.637)),loc.y);
   #include <project_vertex>`)
  s.fragmentShader=decl+s.fragmentShader.replace('#include <opaque_fragment>',`
   vec2 q=fieldPos-tear.xy;
   float bar=abs(q.y+0.028*sin(floor(q.x*6.)+tear.w));
   float band=max(1.-smoothstep(.06,.09,bar),.78*(1.-smoothstep(.17,.2,abs(q.y-.34))));
   float gate=(1.-smoothstep(.82,1.34,abs(q.x)))*band*tear.z;
   outgoingLight=mix(outgoingLight,tint*max(.56,max(outgoingLight.r,outgoingLight.b)),gate);
   #include <opaque_fragment>`)
 }
}
function scramble(t,restColor){
 const hash=x=>{const y=Math.sin(x*76.17+13.3)*15731.8;return y-Math.floor(y)}
 const k=Math.floor(t*2.7),age=t*2.7-k
 const on=age<.34&&hash(k)>.27
 const high=hash(k+73)>.56
 tear.value.set((hash(k+121)-.5)*(high?2:5.6),high?3.9+hash(k+7)*2.8:.45+hash(k+7)*3,on?.94:0,k)
 tint.value.setHex([0x5deeff,0xb18aff,0xff9954,0x63ffe0][Math.floor(hash(k+31)*4)])
 const u=t%18
 const flip=[[1.33,1.43],[3.32,3.51],[3.61,3.69],[6.7,6.83],[7.31,7.46],[7.57,7.67],[8.47,8.58],[8.66,8.75],[9.47,9.63],[10.03,10.12],[10.6,10.74],[11.12,11.22]].some(([a,b])=>u>=a&&u<b)
 return flip?1-restColor:restColor
}
export function sampleSkin(scene){
 const shapes={}
 scene.traverse(o=>{if(o.userData.loft)shapes[o.name]=Array.from(o.geometry.attributes.position.array,v=>+v.toFixed(5))})
 return {shapes,tear:tear.value.toArray(),tint:tint.value.toArray(),blue:scene.getObjectByName('Beacon • cobalt').material.opacity}
}
// The base rotates with the rib cage. The top moves under the jaw in
// head space. A broad trapezius spans the two deltoids without end caps.
function shoulders(draw,chest,body,head){
 const jaw=V(0,-.71,-.23).applyQuaternion(head.quaternion).add(head.position)
 const across=V(1,0,0).applyQuaternion(body.quaternion)
 const rings=[]
 for(const [height,width,depth,follow] of [
  [.24,1.88,.44,0],[.87,2.1,.62,0],[1.35,2.32,.71,0],
  [1.82,2.62,.74,0],[2.12,2.76,.75,0],[2.36,2.66,.75,0],
  [2.58,2.45,.74,0],[2.7,2.19,.73,0],[2.82,1.84,.73,.015],
  [2.92,1.51,.74,.05],[3.02,1.23,.75,.12],[3.14,1.03,.78,.24],
  [3.24,.94,.79,.42],[3.43,.92,.79,.6],[3.64,.95,.81,.8],
  [3.88,.98,.84,1],[4.12,.96,.8,1],[4.4,.76,.61,1],[4.6,.1,.1,1]
 ]){
  const center=V(0,height,-.12).applyQuaternion(body.quaternion).add(chest)
  const target=jaw.clone().add(V(0,height-3.88,0).applyQuaternion(head.quaternion))
  center.lerp(target,follow)
  rings.push([center,width,depth])
 }
 draw(rings,across)
}
function puppet(base,live,pulse){
 const root=group(base,'Beacon • figure',0,0,0)
 const body=group(root,'Beacon • ribs'),head=group(root,'Beacon • gaze')
 portrait(body,false)
 const face=portrait(head,true),blue=portrait(head,true,true)
 const animateFace=expression(head)
 pulse(face,t=>.975+.025*Math.sin(4*t))
 const mat=plasma(),flesh=plasma(true)
 const skullCap=add(head,new T.Mesh(new T.SphereGeometry(1,64,48),mat),0,.35,-.15,'Beacon • cranium')
 skullCap.scale.set(1.24,1.57,1.28)
 const jawCore=add(head,new T.Mesh(skullCap.geometry,mat),0,-.56,.09,'Beacon • jaw')
 jawCore.scale.set(1.13,.91,1.03)
 const hair=beard(head,live)
 const neck=skin(root,"mantle",mat)
 const arms=['near','far'].map(n=>({
  draw:skin(root,n+' forearm',mat),
  fingers:Array.from({length:5},(_,i)=>skin(root,n+' digit '+i,flesh,true))
 }))
 for(const m of [mat,hair.mat,flesh,face.material,blue.material,body.children[0].material])faults(m)
 registerFigure(root)
 live(root,t=>{
  const time=t%18

  const ease=(a,b)=>{const u=clamp((time-a)/(b-a));return u*u*(3-2*u)}
  // The inhale leads the hands. Each exhale drives the jaw before the
  // chest and shoulders recoil, with a second, quicker burst after a pause.
  const lift=ease(10.05,12.48)-ease(15.78,17.9)
  const laugh=ease(11.62,12.56)-ease(15.58,16.56)
  const inhale=ease(10.06,11.28)-ease(11.28,12.1)
  const beats=[[12.18,.34],[12.68,.3],[13.09,.27],[13.46,.22],[13.78,.18],[14.42,.33],[14.89,.27],[15.26,.23],[15.6,.29]]
  const burst=delay=>beats.reduce((v,[start,d])=>v+ease(start+delay,start+delay+d*.34)-ease(start+delay+d*.34,start+delay+d),0)
  const recoil=burst(.085)
  const open=animateFace(time,laugh,burst(0),inhale)
  const reach=ease(.55,2.7)-ease(4.2,6.45),rest=ease(4.25,7.1)-ease(10,11.94)
  const fold=ease(4.45,5.85)-ease(10.32,11.72)
  const color=ease(7.22,8.38)-ease(10.3,11.26)
  blue.material.opacity=scramble(t,Math.max(color,ease(11.12,11.8)-ease(16,17.35)))
  hair.pose(open,blue.material.opacity)
  // Finish the last half breath during recovery to close the 18 s cycle.
  const phase=(time+2*ease(16,18))*Math.PI/2
  const breath=.052*Math.sin(phase)
  const shift=-.65+.53*reach+.63*rest+.13*Math.sin(t*Math.PI/3)
  const chest=V(shift,1.05+breath-.26*rest,.34*reach+.36*rest)
  chest.x+=lift*(.55+.14*Math.sin(4*time))
  chest.y+=.18*inhale+.28*lift+.14*recoil
  chest.z-=.93*lift+.12*recoil
  body.position.copy(chest);body.rotation.set(-.06+.12*rest,.38*(1-reach-rest),-.07*rest)
  body.rotation.x-=.28*lift+.055*recoil;body.rotation.y-=.3*lift
  const skull=V(shift+.14+.86*rest,5.88+breath-.36*reach-1.05*rest,.56+1.06*reach+1.03*rest)
  skull.lerp(chest.clone().add(V(.08+.17*Math.sin(3*time),4.58+.14*recoil,-.64-.22*recoil)),lift)
  skull.y-=.32*inhale
  head.position.copy(skull);head.rotation.set(.14+.11*reach+.035*Math.sin(t*Math.PI),.46*(1-reach-rest)-.075*rest,-.18*rest+.032*Math.cos(phase))
  head.rotation.x+=.18*inhale-.80*laugh-.105*recoil
  head.rotation.y+=lift*( .115+.095*Math.cos(time*2.8))
  head.rotation.z+=laugh*.11*Math.sin(4*time)
  head.scale.y=1+.056*burst(0)*laugh
  shoulders(neck,chest,body,head)
  for(let i=0;i<2;i++){
   const arm=arms[i],side=i?-1:1
   const shoulder=V(shift+side*2.23,2.99+breath-.21*rest,chest.z-side*.72*(1-rest-reach))
   let elbow,wrist,axis,cross
   if(!i){
    elbow=mix(mix(V(2.65,.05,.6),V(1.9,1.16,2.94),reach),V(3.25,-1.45,1.68),rest)
    wrist=mix(mix(V(3.94,2.58,1.28),V(1.48,1.83,5.34),reach),skull.clone().add(V(1.3,-1.76,.89)),rest)
    axis=mix(mix(V(.68,.69,.28),V(-.27,.15,1),reach),V(-.08,.98,.15),fold).normalize()
    cross=mix(mix(V(-.58,.72,-.39),V(-.7,.84,-.17),reach),V(-.24,.16,-.96),fold)
   }else{
    elbow=mix(V(-3.44,-.15,1),V(-3.1,-.21,2.02),rest)
    wrist=mix(V(-3.1,-2.62,1.64),V(.04,.28,2.44),rest)
    axis=mix(V(.22,-1,.2),V(.97,-.4,.2),rest).normalize()
    cross=mix(V(1,.17,.24),V(.38,.58,-.93),rest)
   }
   const raise=i?ease(10.34,12.73)-ease(15.87,17.88):lift
   const spread=ease(10.54,12.15)-ease(16.01,17.64)
   if(raise>0){
    const sway=.1*Math.sin(5*time+side)+.07*recoil
    shoulder.lerp(chest.clone().add(V(side*2.08,2.46+.13*recoil,-.42)),raise)
    // Swing outward through the sides instead of shortening the upper arms.
    const arc=Math.sin(raise*Math.PI)
    elbow.lerp(shoulder.clone().add(V(side*(2.35+sway),1.98-.12*side,.48)),raise)
    elbow.x+=side*1.0*arc
    elbow.z+=.55*arc
    wrist.lerp(shoulder.clone().add(V(side*(3.49+sway),4.61-.12*side+.09*recoil,.86)),raise)
    wrist.x+=side*(i?2.55:1.54)*arc
    wrist.z+=1.16*arc
    axis.lerp(V(side*(.3+sway),.96,.14),raise)
    axis.x+=side*arc*(i?1.35:.3)
    axis.normalize()
    cross.lerp(V(-side,.28,0),raise)
    cross.z-=.86*arc
   }
   cross.addScaledVector(axis,-cross.dot(axis)).normalize()
   const bend=V().crossVectors(axis,cross).normalize()
   // Thumb-side vector points from the little finger to the index.
   // Left palm = distal axis × thumb side. Right hand is the mirror.
   const rightHand=i===1
   if(rightHand)bend.negate()
   armSurface(arm.draw,shoulder,elbow,wrist,axis,cross)
   arm.fingers.forEach((finger,k)=>{
    let joint=wrist.clone().addScaledVector(axis,k===4?.23:.665).addScaledVector(cross,k===4?.34:.35-.235*k)
    const curl=i?.095+(.17+k*.025)*rest:k===0?fold:1
    const points=[joint]
    for(let j=0;j<3;j++){
     const angle=[.82,2.18,3.32][j]*curl
     const flex=angle+(!i&&k<4?fold*[.17,.28,.17][j]+(k>0?(1-fold)*[.43,.52,.44][j]:0):0)
     const dir=axis.clone().multiplyScalar(Math.cos(flex)).addScaledVector(bend,Math.sin(flex))

     if(k===4){
      const thumbAngles=rightHand?[.36,.61,.78]:[.58,1.3,2.05]
      const angle=thumbAngles[j]
      dir.copy(axis).multiplyScalar(Math.cos(angle)).addScaledVector(bend,Math.sin(angle))
      dir.addScaledVector(cross,(rightHand?[.61,.14,-.28]:[.53,-.44,-1.02])[j])
     }
     if(!i&&k===0)dir.lerp(V(-.42+.29*ease(2.4,3.57)-.29*ease(3.8,4.7),-.06,1).normalize(),reach)
     if(spread>0){
      const fan=[.32,.09,-.12,-.42,1.56][k]
      const opened=axis.clone().addScaledVector(cross,fan).addScaledVector(bend,(k===4?.31:.03)+.075*j+.05*Math.sin(7*time+k))
      dir.lerp(opened.normalize(),spread)
     }
     const next=joint.clone().addScaledVector(dir.normalize(),[.39,.29,.23][j]*([.99,1.06,.97,.78,.76][k]))
     points.push(next);joint=next
    }
    fingerSurface(finger,points,cross,k)
   })
  }
 })
 for(const o of [body,head])live(o,()=>{})
}
export function giant(sky,live,pulse){
 const base=group(sky,'Anomoly • transmission',-9,0,-11.67)
 base.rotation.y=.69
 puppet(base,live,pulse)
 const power=t=>.94+.05*Math.cos(t*4.5)
 const veil=paint(384,384,c=>{
  const g=c.createRadialGradient(192,192,0,192,192,192)
  g.addColorStop(0,'#ff689388');g.addColorStop(.42,'#ff3e7844');g.addColorStop(1,'#ff337000')
  c.fillStyle=g;c.fillRect(0,0,384,384)
 },true)
 veil.blending=T.AdditiveBlending
 panel(base,0,5.8,-.44,6.5,6.7,veil,'Beacon • corona')
 panel(base,-.52,1,-.52,10,9,veil,'Beacon • diffusion')
 const head=group(base,'Beacon • roof array',0,-7.55,0)
 cyl(head,0,-1.28,0,.18,2.56,0x151522)
 cyl(head,0,-.16,0,.92,.25,0x15151b)
 cyl(head,0,-.043,0,.81,.034,0x844454)
 cyl(head,0,0,0,.71,.065,0x231727)
 const flare=panel(head,0,.05,.03,3.7,1.75,veil.clone(),'Beacon • source')
 pulse(flare,t=>1.7*power(t))
 const haze=paint(128,512,(q,w,h)=>{
  const grad=q.createLinearGradient(0,h,0,0)
  for(const [p,a] of [[0,'86'],[.11,'35'],[.49,'0c'],[1,'00']])grad.addColorStop(p,'#ff6294'+a)
  q.fillStyle=grad;q.fillRect(0,0,w,h)
 },true)
 haze.side=T.DoubleSide;haze.blending=T.AdditiveBlending
 add(head,new T.Mesh(new T.CylinderGeometry(3.25,.46,8.87,44,1,true),haze),-.1,4.45,0,'Beacon • light cone')
 const ray=paint(32,256,(c,w,h)=>{
  const g=c.createLinearGradient(0,h,0,0)
  g.addColorStop(0,'#ffccdfae');g.addColorStop(.5,'#ffaabc40');g.addColorStop(1,'#ff779900')
  c.fillStyle=g;c.fillRect(0,0,w,h)
 },true)
 for(let i=0;i<9;i++){
  const x=(i-4)*.139
  cyl(head,x,.07,0,.048,.09,0xffcbde)
  const shaft=group(head,'Beacon • trace '+i,x,.1,0)
  cyl(shaft,0,4.85,0,i%2?.008:.014,9.7,ray)
  live(shaft,t=>shaft.rotation.z=-x*.62+.052*Math.sin(1.8*t+i*3))
 }
 // Moving horizontal traces and soft diffraction streaks in the rain.
 const trace=paint(512,40,(c,w,h)=>{
  const g=c.createLinearGradient(0,0,w,0)
  g.addColorStop(0,'#ff497500');g.addColorStop(.51,'#ff86a984');g.addColorStop(1,'#ffa9bb00')
  c.fillStyle=g;c.fillRect(0,18,w,4);c.globalAlpha=.19;c.fillRect(0,5,w,31)
 },true)
 for(let i=0;i<10;i++){
  const line=panel(base,0,0,1.43,4+i%4,.11,trace,'Beacon • sweep '+i)
  live(line,t=>{
   const u=(t*.173+i*.379)%1
   line.position.set(-1.5+1.7*Math.sin(9*u+i),-3+11.12*u,1.43)
   line.scale.x=(5+i%4)*Math.sin(Math.PI*u)**2+.001
  })
 }
}
