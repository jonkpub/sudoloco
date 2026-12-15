// Pass a Three.js scene or loaded glTF root and its THREE namespace.
export function controls(root,THREE) {
 const keys=new Map(), surfaces={}
 root.traverse(o=>{
  if(o.name.startsWith('Cap_')) keys.set(o.name.slice(4),o)
  if(['Screen_Mac','Screen_Phone'].includes(o.name))surfaces[o.name.slice(7)]=o
 })
 function press(code,depth=1){
  const cap=keys.get(code)
  if(!cap)return false
  cap.position.y=.006*(1-Math.min(1,Math.max(0,depth)))
  return true
 }
 function display(device,source){
  const mesh=surfaces[device]
  if(!mesh)throw Error('Missing screen '+device)
  const old=mesh.material.map
  const map=source.isTexture?source:source.tagName==='VIDEO'?new THREE.VideoTexture(source):new THREE.CanvasTexture(source)
  map.colorSpace=THREE.SRGBColorSpace
  map.flipY=old.flipY
  map.needsUpdate=true
  mesh.material.map=map
  mesh.material.needsUpdate=true
  return {map,restore(){mesh.material.map=old;if(!source.isTexture)map.dispose()}}
 }
 return {keys,surfaces,press,display}
}
