import bpy,math
from pathlib import Path

def outlines(root):
 # Cycles renders both sides of imported outline hulls by default.
 mats={m for o in root.children_recursive if o.type=='MESH' for m in o.data.materials if m and m.name.startswith('Shoggoth ink')}
 assert mats
 for mat in mats:
  tree=mat.node_tree
  out=next(n for n in tree.nodes if n.type=='OUTPUT_MATERIAL')
  shader=out.inputs[0].links[0].from_socket
  mix=tree.nodes.new('ShaderNodeMixShader')
  tree.links.new(tree.nodes.new('ShaderNodeNewGeometry').outputs['Backfacing'],mix.inputs[0])
  tree.links.new(shader,mix.inputs[1])
  tree.links.new(tree.nodes.new('ShaderNodeBsdfTransparent').outputs[0],mix.inputs[2])
  tree.links.new(mix.outputs[0],out.inputs[0])

if __name__=='__main__':
 d=Path('deliverables/Rowan').resolve()
 path=d/'Rainroom-Rowan.blend'
 bpy.ops.wm.open_mainfile(filepath=str(path))
 o=bpy.data.objects;s=bpy.context.scene
 if 'Shoggoth' in o:
  old=o['Shoggoth']
  obsolete=[old,*old.children_recursive,o['Rowan • Shoggoth']]
  actions={a.animation_data.action for a in obsolete if a.animation_data and a.animation_data.action}
  for a in obsolete[::-1]:o.remove(a,do_unlink=True)
  for act in actions:
   if not act.users:bpy.data.actions.remove(act)
  col=bpy.data.collections.get('05   /   Shoggoth')
  if col and not col.objects:bpy.data.collections.remove(col)
 bpy.ops.import_scene.gltf(filepath=str(d/'Shoggoth.glb'))
 root=o['Shoggoth'];root.parent=o['anthropics • Citadel']
 act=o['Shoggoth pupil 0'].animation_data.action
 if act.frame_range[0]==0:
  for curve in [f for bag in act.layers[0].strips[0].channelbags for f in bag.fcurves]:
   for point in curve.keyframe_points:point.co_ui.x+=1
   curve.update()
 outlines(root)
 c=bpy.data.collections.new('05   /   Shoggoth')
 s.collection.children.link(c)
 for a in [root]+root.children_recursive:
  for col in tuple(a.users_collection):col.objects.unlink(a)
  c.objects.link(a)
  if a.type=='EMPTY':a.empty_display_size=.085
 cam=o.new('Rowan • Shoggoth',bpy.data.cameras.new('Shoggoth portrait'))
 c.objects.link(cam);cam.location=(-1.1,7,13.7);cam.rotation_euler=(math.pi/2+.112,0,.045)
 cam.data.sensor_fit='VERTICAL';cam.data.sensor_height=24;cam.data.lens=12/math.tan(math.radians(24));cam.data.display_size=.1
 assert o['Shoggoth pupil 0'].animation_data.action
 s.frame_set(15)
 bpy.context.preferences.filepaths.save_version=0
 bpy.ops.wm.save_as_mainfile(filepath=str(path),compress=True)
 s.cycles.samples=5;s.render.resolution_percentage=68
 for name in ['Shoggoth','Towers']:
  s.camera=o['Rowan • '+name];s.render.filepath=str(d/(name+'.png'));bpy.ops.render.render(write_still=True)
