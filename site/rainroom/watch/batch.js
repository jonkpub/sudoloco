import {T} from '../kit.js'
import {mergeGeometries,mergeVertices} from 'three/addons/utils/BufferGeometryUtils.js'
// Rigid hardware can share a vertex-colored mesh while controls remain independent.
export function batch(root){
 root.updateMatrixWorld(true)
 const mount=root.children[0],inv=mount.matrixWorld.clone().invert(),parts=[],remove=[]
 root.traverse(o=>{
  if(!o.isMesh||o.material.map)return
  for(let p=o;p;p=p.parent)if(/^(Calc_|Pusher_)/.test(p.name))return
  let g=o.geometry
  if(g.type==='CylinderGeometry')g=new T.CylinderGeometry(1,1,1,12)
  if(g.type==='ExtrudeGeometry')g=new T.ExtrudeGeometry(g.parameters.shapes,{...g.parameters.options,curveSegments:2}).rotateX(-Math.PI/2).translate(0,-g.parameters.options.depth/2,0)
  g=g.index?g.toNonIndexed():g.clone()
  g.deleteAttribute('normal');g.deleteAttribute('uv')
  g.applyMatrix4(inv.clone().multiply(o.matrixWorld))
  const colors=new Float32Array(g.attributes.position.count*3)
  for(let i=0;i<colors.length;i+=3)o.material.color.toArray(colors,i)
  g.setAttribute('color',new T.BufferAttribute(colors,3))
  parts.push(g);remove.push(o)
 })
 remove.forEach(o=>o.removeFromParent())
 const mesh=new T.Mesh(mergeVertices(mergeGeometries(parts),.0001),new T.MeshBasicMaterial({vertexColors:true}))
 mesh.name='Fixed hardware';mount.add(mesh)
}
