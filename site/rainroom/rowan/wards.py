import bpy,math
from pathlib import Path
out=Path('deliverables/Rowan').resolve()
path=out/'Rainroom-Rowan.blend'
bpy.ops.wm.open_mainfile(filepath=str(path))
s=bpy.context.scene
ob=bpy.data.objects
sky=ob['Skyline']
for a in list(sky.children):
 if a.name.startswith(('Low mist','Outer wards')):
  for child in reversed(a.children_recursive):ob.remove(child,do_unlink=True)
  ob.remove(a,do_unlink=True)
bpy.ops.import_scene.gltf(filepath=str(Path('output/wards.glb').resolve()))
belt=ob['Outer wards']
belt.parent=sky
coll=sky.users_collection[0]
for a in [belt]+belt.children_recursive:
 for c in list(a.users_collection):c.objects.unlink(a)
 coll.objects.link(a)
 if a.type=='EMPTY':a.empty_display_size=.05
views=[]
for title,yaw in [('West',1.03),('East',-1.03)]:
 name='Rowan • '+title
 if name not in ob:
  a=ob.new(name,bpy.data.cameras.new(name));ob['Rowan • Window'].users_collection[0].objects.link(a)
 a=ob[name];a.location=(0,2.17,1.48);a.rotation_euler=(math.pi/2-.09,0,yaw)
 a.data.sensor_fit='VERTICAL';a.data.sensor_height=24;a.data.lens=12/math.tan(math.radians(27));a.data.clip_start=.008;a.data.clip_end=200;a.data.display_size=.06
 views.append((a,title))
bpy.ops.file.pack_all()
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(path),compress=True)
s.cycles.samples=4;s.render.resolution_percentage=55
for a,title in views:
 s.camera=a;s.render.filepath=str(out/(title+'.png'));bpy.ops.render.render(write_still=True)
