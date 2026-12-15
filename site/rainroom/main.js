import {doorControls} from './entry.js'
import {apartmentLights} from './lighting.js'
import {streetPhases} from './streetcast.js'
import {renderFigureDepth} from './occlusion.js'
import {giantReady,sampleSkin} from './giant.js'
import {typing} from './typing.js'
import {spirits} from './spirits.js'
import {glazing} from './reflections.js'
import {tokyo} from './tokyo.js'
import {city} from './city.js'
import {street} from './street.js'
import {weather} from './weather.js'
import {T,scene,camera,loaded,shadow} from './kit.js'
import {devices} from './devices.js'
import {apartment} from './apartment.js'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
import {poseAt} from './tour.js'
const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true})
renderer.setSize(1400,1050);document.body.appendChild(renderer.domElement)
Promise.all([loaded,giantReady]).then(async()=>{
apartment();city();const drive=street(),rain=weather(),district=tokyo()
const {laptop,phone,lid}=devices();spirits();const reflections=glazing()
laptop.position.set(0,.004,.57);phone.position.set(1.27,.004,.69)
lid.rotation.x=-1.69
shadow(laptop,.015,-.002,.042,1.74,1.19);shadow(phone,.01,-.002,.03,.43,.86)
const demo=typing()
const illuminate=apartmentLights(renderer)
const viewDoor=doorControls(renderer.domElement)
camera.aspect=4/3
const pose=(x,y,z,p,a,l,f=42,t=0)=>{
 camera.position.set(x,y,z);camera.rotation.set(p,a,0,'YXZ');lid.rotation.x=l;reflections.update(l);camera.fov=f;viewDoor();demo.arrival?.(t);camera.updateProjectionMatrix()
 demo.run(t);rain(t);drive(t);district.run(t);
 for(const name of ['NEON Pink']){
   const r=name.endsWith('Pink')?1:.72
   const val=1+.12*Math.sin(t*4*r)-((t*r%4.3>1.28&&t*r%4.3<1.39)||(t*r%4.3>1.48&&t*r%4.3<1.54)?.63:0)
   scene.getObjectByName(name).material.color.setScalar(.64*val)
   scene.getObjectByName(name+' bloom').material.opacity=.105*val
 }
 illuminate(t)
 renderFigureDepth(renderer,camera)
 renderer.render(scene,camera)
}
window.sampleBeacon=t=>{district.run(t);return sampleSkin(scene)}
window.tracks=(recordCast=false)=>{
 if(recordCast)window.streetFrames=[]
 let tracks={}
 const cars=scene.getObjectByName('Night district').children.filter(o=>o.name.startsWith('car:'))
 for(let i=0;i<=480;i++){
  const t=i/24;demo.run(t);district.run(t);drive(t)
  if(recordCast)window.streetFrames.push(streetPhases())
  for(const o of [...district.moving,...demo.moving,...cars]){
    const key=o.name
    ;(tracks[key]??=[]).push([...o.position,...o.quaternion,...o.scale].map(n=>+n.toFixed(6)))
  }
  for(const o of district.lights)(tracks[o.name]??=[]).push(+o.material.color.r.toFixed(4))
 }
 demo.run(0);district.run(0);drive(0)
 return tracks
}
window.shoot=pose
pose(0,1.48,4.95,-.113,0,-1.69)
window.movie=t=>{pose(...poseAt(t));return renderer.domElement.toDataURL('image/jpeg',.97).split(',')[1]}
window.keys=t=>{
 if(t<3)pose(-.37,.259,.76,-.435,-.21,-1.69,34,t)
 else if(t<6)pose(.06,.68,1.42,-.106,.04,-1.69,46,t-3)
 else pose(1.27,1.17,1.01,-1.28,0,-1.69,46,t-6)
 return renderer.domElement.toDataURL('image/jpeg',.98).split(',')[1]
}
window.detail=t=>{pose(-1.22,1.99,-2,-.006,.183,-1.69,11,t);return renderer.domElement.toDataURL('image/jpeg',.96).split(',')[1]}
window.size=(w,h)=>renderer.setSize(w,h)
window.ready=true
window.exportObject=async(name)=>{
 const root=name?scene.getObjectByName(name):scene, pos=root.position.clone()
 if(name)root.position.set(0,0,0)
 const data=await new GLTFExporter().parseAsync(root,{binary:true,onlyVisible:true})
 root.position.copy(pos)
 let blob=new Blob([data]); const reader=new FileReader()
 return await new Promise(ok=>{reader.onload=()=>{window.result=reader.result.split(',')[1];ok(window.result.length)};reader.readAsDataURL(blob)})
}
})
