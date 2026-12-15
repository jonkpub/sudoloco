import {lamp} from './lamp.js'
import {batch} from "./batch.js"
import {T} from '../kit.js'
import {watch} from './model.js'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
const scene=new T.Scene(),root=watch(),r=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true}),cam=new T.OrthographicCamera(-1,1,1,-1,.001,1)
scene.background=new T.Color(0xfffaee);scene.add(root);cam.position.z=.2
document.body.appendChild(r.domElement)
let x=.96,y=-.56,z=-.17,w=.096
function draw(){
 const a=innerWidth/innerHeight,b=w*.5
 r.setSize(innerWidth,innerHeight)
 cam.top=b*Math.max(1,1/a);cam.bottom=-cam.top;cam.right=b*Math.max(1,a);cam.left=-cam.right;cam.updateProjectionMatrix()
 root.rotation.set(x,y,z,'ZXY');r.render(scene,cam)
}
window.view=(...v)=>{[x,y,z,w]=v;draw()}
window.save=async(small)=>{if(small)batch(root)
 root.rotation.set(0,0,0)
 const data=await new GLTFExporter().parseAsync(root,{binary:true})
 let reader=new FileReader()
 return await new Promise(ok=>{reader.onload=()=>ok(reader.result.split(',')[1]);reader.readAsDataURL(new Blob([data]))})
}
const lampRig=lamp(root)
let night=true,on=true
const nav=document.querySelector('nav')
const room=document.createElement('button'),light=document.createElement('button')
nav.append(room,light)
function lighting(n,l){
 night=n;on=l;lampRig.set(n,l)
 scene.background.setHex(n?0x0c1019:0xfffaee)
 room.textContent=n?'Daylight':'Dark room'
 light.textContent=l?'Light on':'Light off'
 light.style.background=l?'#71f7d7':'#fffaee'
 light.style.color='#14201e'
 draw()
}
window.lighting=lighting
window.maps=()=>[lampRig.lit,lampRig.glow].map(m=>m.map.image.toDataURL().split(',')[1])
room.onclick=()=>lighting(!night,on)
light.onclick=()=>lighting(night,!on)
onkeydown=e=>{if(e.key.toLowerCase()==='l')light.click()}
onresize=draw;lighting(true,true)
const cv=r.domElement
cv.onpointerdown=e=>cv.setPointerCapture(e.pointerId)
cv.onpointermove=e=>{if(cv.hasPointerCapture(e.pointerId)){x+=e.movementY*.008;y+=e.movementX*.008;draw()}}
cv.onwheel=e=>{e.preventDefault();w=Math.max(.028,Math.min(.2,w*Math.exp(e.deltaY*.001)));draw()}
for(const [s,p] of Object.entries({Face:[Math.PI/2,0,0,.089],Angle:[.96,-.56,-.17,.096],Clasp:[-1.2,.3,0,.094],Profile:[0,1.57,0,.092]})){
 let b=document.createElement('button');b.textContent=s;b.onclick=()=>view(...p);document.querySelector('nav').append(b)
}
