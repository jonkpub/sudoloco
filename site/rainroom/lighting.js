import {T,scene,group,cyl,ink,white} from './kit.js'

const zones=['Desk','Kitchen','Lounge','Gallery']

export function apartmentLights(renderer){
 const apartment=scene.getObjectByName('Apartment')
 const rig=group(scene,'Apartment lighting')
 renderer.shadowMap.enabled=true
 renderer.shadowMap.type=T.PCFShadowMap
 const switches={Desk:true,Kitchen:false,Lounge:true,Gallery:false}
 const levels=Object.fromEntries(zones.map(z=>[z,Number(switches[z])]))
 const fixtures=[],lamps=[],reflections=[]
 const surfaces=new Map()
 const warm=0xffdfb1
 // Leave the city, the luminous displays and the back-face ink shells unlit.
 // Kit materials are shared with the city, so only replace local references.
 function lit(m){
  if(!m.isMeshBasicMaterial||m.side===T.BackSide)return m
  if(!surfaces.has(m)){
   const surface=new T.MeshLambertMaterial()
   T.Material.prototype.copy.call(surface,m)
   surface.color.copy(m.color)
   // Roll highlights into the paper white instead of clipping detail when
   // a warm pool overlaps the cool light from the window.
   surface.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
     vec3 high=max(outgoingLight-vec3(.66),vec3(0.));
     outgoingLight=min(outgoingLight,vec3(.66))+.34*high/(high+.34);
     #include <opaque_fragment>`)
   }
   if(m.side===T.DoubleSide)surface.shadowSide=T.BackSide
   surface.map=m.map
   surface.alphaMap=m.alphaMap
   surfaces.set(m,surface)
  }
  return surfaces.get(m)
 }
 const bounds=new T.Box3(),size=new T.Vector3()
 scene.updateMatrixWorld(true)
 for(const name of ['Apartment','Notebook','Phone','Desk tequila','Desk caballito']){
  scene.getObjectByName(name).traverse(o=>{
   if(!o.isMesh||o.name.startsWith('Screen_')||o.name==='Contact shadow'||o.material.side===T.BackSide)return
   if(o.userData.circuit){
    o.material=o.material.clone()
    fixtures.push(o)
    return
   }
   o.material=Array.isArray(o.material)?o.material.map(lit):lit(o.material)
   o.receiveShadow=true
   const g=o.geometry
   if(!g.boundingBox)g.computeBoundingBox()
   bounds.copy(g.boundingBox).applyMatrix4(o.matrixWorld).getSize(size)
   // Skip lettering, thin ink rules and glass decals in the shadow passes.
   o.castShadow=!o.material.transparent&&Math.max(size.x,size.y,size.z)>.045&&
    Math.min(size.x+size.y,size.x+size.z,size.y+size.z)>.024
  })
 }
 scene.getObjectByName('Window • virtual interior').traverse(o=>{
  if(!o.isMesh)return
  const zone=o.name.startsWith('Kitchen')||o.name.startsWith('Cabinet')?'Kitchen':
    o.name.startsWith('Paper glow')?(o.position.x>0?'Gallery':'Lounge'):null
  if(zone)reflections.push([o.material,zone,o.material.opacity])
 })
 function light(l,position,zone,power){
  l.position.set(...position)
  rig.add(l)
  lamps.push([l,zone,power])
  return l
 }
 function shadows(l,res,far){
  l.castShadow=true
  const s=l.shadow
  s.mapSize.set(res,res)
  s.bias=-.00025
  s.normalBias=.008
  s.radius=3
  s.camera.near=.18
  s.camera.far=far
  s.camera.updateProjectionMatrix()
 }
 function spot(zone,pos,target,power,angle){
  const l=light(new T.SpotLight(warm,0,8,angle,.64,2),pos,zone,power)
  rig.add(l.target)
  l.target.position.set(...target)
  shadows(l,1024,8)
  return l
 }
 function bounce(zone,pos,power,range,color=warm){
  return light(new T.PointLight(color,0,range,2),pos,zone,power)
 }
 const ambient=new T.HemisphereLight(0xd5e0ff,0xb7a798,0)
 rig.add(ambient)
 // The actual shell masks the distant sky key, including the two mullions.
 const sky=new T.DirectionalLight(0xb1d4ff,1)
 sky.position.set(-3.4,4,-9)
 sky.target.position.set(.4,.2,0)
 rig.add(sky,sky.target)
 Object.assign(sky.shadow.camera,{left:-9,right:11,top:9,bottom:-6})
 shadows(sky,2048,28)
 const windowFill=bounce(null,[0,1.1,-2.12],1,7,0x8baeff)
 const neon=bounce(null,[-1.75,1,-2.18],1,6,0xff5989)
 const screen=bounce(null,[0,0,0],1,1.65,0x99ccff)
 const display=scene.getObjectByName('Screen_Mac')
 const center=new T.Vector3()
 const deskZ=scene.getObjectByName('Notebook').position.z
 cyl(apartment,0,3.44,deskZ,.17,.022,ink)
 const lens=cyl(apartment,0,3.425,deskZ,.14,.015,white)
 lens.userData.circuit='Desk'
 lens.material=lens.material.clone()
 fixtures.push(lens)
 spot('Desk',[0,3.38,deskZ],[0,0,deskZ],32,.87)
 bounce('Desk',[0,2.62,deskZ],4,5)
 spot('Kitchen',[2.57,1.83,6.98],[2.57,0,6.46],10,1.21)
 bounce('Kitchen',[2.57,1.3,7.47],3.1,4.8)
 spot('Lounge',[-4.4,1.84,6.076],[-4,-.74,4.55],19,1.14)
 bounce('Lounge',[-4.4,2.18,6.076],5,5.6)
 bounce('Lounge',[-4.93,.01,1.62],1.65,3.8,0xffb665)
 for(const x of [-4.4,4.4])for(const z of [.3,3.6,6.9]){
  if(z===3.6)spot('Gallery',[x,3.3,z],[x*.68,-.8,z],22,1.03)
  else bounce('Gallery',[x,3.23,z],6,6,0xfff0d6)
 }
 function set(changes){
  for(const zone of zones)if(zone in changes)switches[zone]=!!changes[zone]
  refresh()
 }
 let refresh=()=>{}
 window.roomLights={set,get state(){return {...switches}}}
 if(document.querySelector('nav'))refresh=controls(set,switches)
 let last
 return t=>{
  const now=performance.now(),fade=last===undefined?1:1-Math.exp(-(now-last)/95)
  last=now
  for(const z of zones)levels[z]=Math.abs(Number(switches[z])-levels[z])<.001?Number(switches[z]):levels[z]+(Number(switches[z])-levels[z])*fade
  const {Desk,Kitchen,Lounge,Gallery}=levels
  ambient.intensity=.115+.3*Desk+.24*Kitchen+.25*Lounge+.84*Gallery
  sky.intensity=2.08+.1*Math.sin(t*.84)
  windowFill.intensity=3.5+.25*Math.cos(t*1.74)
  neon.intensity=2.1*scene.getObjectByName('NEON Pink').material.color.r
  display.getWorldPosition(center)
  screen.position.copy(display.localToWorld(new T.Vector3(0,0,.24)))
  screen.intensity=.21*Math.max(0,screen.position.z-center.z)/.24
  for(const [l,zone,power] of lamps){
   if(zone)l.intensity=levels[zone]*power
   if(l.castShadow)l.shadow.autoUpdate=l.intensity>.001&&(zone!=="Kitchen"&&zone!=="Lounge"||!l.shadow.map)
  }
  for(const o of fixtures)o.material.color.setHex(0x474654).lerp(on,levels[o.userData.circuit])
  for(const [m,z,opacity] of reflections)m.opacity=opacity*levels[z]
 }
}
const on=new T.Color(0xfff2cd)
function controls(set,state){
 const wrap=document.createElement('details')
 wrap.style.cssText='position:fixed;z-index:2;top:10px;right:10px;background:#fffaee;border:1px solid;border-radius:16px;padding:7px 12px'
 wrap.innerHTML='<summary style="cursor:pointer">Lights</summary><div style="display:grid;grid-template-columns:auto auto;gap:5px;padding-top:8px"></div>'
 document.body.append(wrap)
 const buttons={}
 for(const label of [...zones,'All off','All on']){
  const b=document.createElement('button')
  b.textContent=label
  b.onclick=()=>set(zones.includes(label)?{[label]:!state[label]}:Object.fromEntries(zones.map(z=>[z,label==='All on'])))
  wrap.lastChild.append(b)
  buttons[label]=b
 }
 function refresh(){
  for(const z of zones){
   buttons[z].classList.toggle('active',state[z])
   buttons[z].setAttribute('aria-pressed',String(state[z]))
  }
 }
 refresh()
 return refresh
}
