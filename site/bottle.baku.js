const rings=[[.01,-1.52],[.7,-1.52],[.83,-1.43],[.85,-1.31],[.85,.45],[.82,.55],[.72,.65],[.33,.78],[.27,.86],[.23,1.32],[.29,1.34],[.29,1.48],[.22,1.52],[.01,1.52]]
const v=[],f=[],N=32
for(let j=0;j<rings.length;j++){
 const [r,z]=rings[j]
 const edge=x=>Math.sign(x)*Math.pow(Math.abs(x),j<7?.48:1)
 for(let i=0;i<N;i++){
  const a=i*2*Math.PI/N,k=i+j*N,l=(i+1)%N+j*N
  v.push([r*edge(Math.cos(a)),r*edge(Math.sin(a))*(j<7?.68:1),z])
  if(j)f.push([k-N,l-N,l,k])
 }
}
const mesh=D.meshes.new("Reposado")
mesh.from_pydata(v,[],f)
mesh.update()
const ob=D.objects.new("SudoLoco",mesh)
C.scene.collection.objects.link(ob)
bpy.ops.mesh.primitive_cylinder_add({vertices:32,radius:.235,depth:.25,location:[0,0,1.58]})
C.object.name="Cork"
return await ba.asset.export({path:"bottle.glb",format:"GLB"})
