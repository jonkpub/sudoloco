import sys
sys.path.insert(0,'watch')
import bpy,math,os
from mathutils import Vector
from pathlib import Path
out=Path('deliverables/Watch').resolve()
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(out/'Casio.glb'))
s=bpy.context.scene
o=bpy.data.objects
root=o['WristMount']
s.unit_settings.system='METRIC'
s.unit_settings.length_unit='MILLIMETERS'
coll=bpy.data.collections.new('Casio • Gold Data Bank')
s.collection.children.link(coll)
for a in list(o):
 for c in tuple(a.users_collection):c.objects.unlink(a)
 coll.objects.link(a)
 if a.type=='EMPTY':a.empty_display_size=.002 if a==root else .7
 if a.name.startswith('Calc_'):
  stop=a.constraints.new('LIMIT_LOCATION')
  stop.owner_space='LOCAL';stop.use_min_z=stop.use_max_z=True
  stop.min_z=a.location.z-.32;stop.max_z=a.location.z;stop.use_transform_limit=True
  a.lock_location=(True,True,False)
root.empty_display_type='CIRCLE';root.empty_display_size=.014
root['Fit']='Center of wrist. Fingers along local -X, dial normal +Z.'
coll.asset_mark()
bpy.data.texts.load(str(out/'attach.py'),internal=True)
s.world=bpy.data.worlds.new('Paper')
s.world.color=(1,.956,.88)
s.view_settings.view_transform='Standard'
s.render.engine='CYCLES';s.cycles.samples=6;s.cycles.max_bounces=0
s.render.resolution_x=1200;s.render.resolution_y=1200;s.render.resolution_percentage=100
cam=bpy.data.cameras.new('Product');cam.type='ORTHO';cam.ortho_scale=.095;cam.clip_start=.0001
c=bpy.data.objects.new('Inspection',cam);s.collection.objects.link(c);s.camera=c
c.location=(.068,-.083,.129);c.rotation_euler=(-c.location).to_track_quat('-Z','Y').to_euler()
for a in o:a.select_set(False)
root.select_set(True);bpy.context.view_layer.objects.active=root
for screen in bpy.data.screens:
 for area in screen.areas:
  if area.type=='VIEW_3D':
   v=area.spaces.active;v.clip_start=.0001;v.region_3d.view_distance=.123
   v.region_3d.view_location=(0,0,0);v.region_3d.view_rotation=c.rotation_euler.to_quaternion()
   v.overlay.show_overlays=False;v.shading.type='MATERIAL'
from illumination import install
install(root)
bpy.ops.file.pack_all()
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(out/'Casio.blend'),compress=True)
s.render.filepath=str(out/'Studio.png')
bpy.ops.render.render(write_still=True)

root['Dark room']=1.0;root['Illuminator']=1.0
s.world.color=(.0037,.0052,.0097)
root.update_tag();bpy.context.view_layer.update()
bpy.ops.wm.save_as_mainfile(filepath=str(out/'Casio-Night.blend'),compress=True)
s.render.filepath=str(Path('output/night_render.png').resolve())
bpy.ops.render.render(write_still=True)
