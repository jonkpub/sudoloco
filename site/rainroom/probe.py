import bpy,os,sys,math
from mathutils import Vector,Euler
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath('deliverables/Rainroom.glb'))
sc=bpy.context.scene
ob=bpy.data.objects
if __name__=='__main__':
 print('COUNT',len(ob))
 for o in ob:
  if o.name.startswith(('NEON','Rain_0_0','Wing','Swift','car:')) or o.name in ['Display hinge','Notebook','Phone','Night district','Skyline','Apartment','Wet crossing','Facets']:
   print(o.name,o.parent and o.parent.name,tuple(round(v,3) for v in o.location),tuple(round(v,3) for v in o.rotation_quaternion))
   if o.type=='MESH':print([(n.type,n.name) for n in o.active_material.node_tree.nodes])
 print([(n.name,n.type) for n in bpy.data.materials[0].node_tree.nodes])
