import bpy,math,os,sys
from mathutils import Vector,Matrix
from pathlib import Path
sys.path.insert(0,os.getcwd())
from seat_setup import prepare_seat
out=Path('deliverables/Chair').resolve()
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(out.parent/'assets/Chair.glb'))
s=bpy.context.scene;o=bpy.data.objects
prepare_seat(o)
coll=bpy.data.collections.new('Desk chair • seated rig mount')
s.collection.children.link(coll)
for ob in tuple(o):
 for c in tuple(ob.users_collection):c.objects.unlink(ob)
 coll.objects.link(ob)
 if ob.type=='EMPTY' and not ob.show_name:ob.empty_display_size=.025
coll.asset_mark()
s.world=bpy.data.worlds.new('Warm paper');s.world.color=(1,.955,.86)
s.render.engine='CYCLES';s.cycles.samples=6;s.cycles.max_bounces=0;s.view_settings.view_transform='Standard'
s.render.resolution_x=1050;s.render.resolution_y=1050;s.render.resolution_percentage=100
bpy.ops.object.camera_add();cam=s.camera=bpy.context.object;cam.data.type='ORTHO'
def view(pos,target,size):
 cam.location=pos;cam.rotation_euler=(Vector(target)-cam.location).to_track_quat('-Z','Y').to_euler();cam.data.ortho_scale=size
 for screen in bpy.data.screens:
  for a in screen.areas:
   if a.type=='VIEW_3D':
    v=a.spaces.active;v.overlay.show_overlays=False;v.shading.type='MATERIAL';v.region_3d.view_rotation=cam.rotation_euler.to_quaternion()
    v.region_3d.view_location=target;v.region_3d.view_distance=size*1.55
view((2.7,3.8,2.58),(0,0,.73),1.93)
bpy.context.preferences.filepaths.save_version=0
bpy.ops.object.select_all(action='DESELECT');o['Desk chair'].select_set(True);bpy.context.view_layer.objects.active=o['Desk chair']
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=str(out/'Chair.blend'),compress=True)
def render(n):
 s.render.filepath=str(out/(n+'.png'));bpy.ops.render.render(write_still=True)
render('Chair')
ns={'__name__':'fit'};exec(bpy.data.texts['seat_character.py'].as_string(),ns)
def mat(name,color):
 m=bpy.data.materials.new(name);m.use_nodes=True;t=m.node_tree;e=t.nodes.new('ShaderNodeEmission')
 e.inputs[0].default_value=(*color,1);t.links.new(e.outputs[0],t.nodes.get('Material Output').inputs[0]);return m
dark=mat('Joint',(.029,.026,.021));body=mat('Fit model',(.23,.215,.184));rim=mat('Ash',(.72,.54,.29));paper=mat('Desk',(.94,.89,.78))
bones=[('Pelvis',(0,-.05,.895),(0,-.03,1.07),None),('Spine',(0,-.03,1.07),(0,.056,1.722),'Pelvis'),('Head',(0,.056,1.722),(0,.122,2.16),'Spine')]
for k,d in [('L',1),('R',-1)]:
 hip=(.145*d,-.05,.895);knee=(.166*d,.65,.87);ankle=(.182*d,.756,.125)
 shoulder=(.29*d,.055,1.61);elbow=(.336*d,.14,1.17);wrist=(.238*d,.59,1.278)
 bones.extend([('Thigh'+k,hip,knee,'Pelvis'),('Shin'+k,knee,ankle,'Thigh'+k),('Foot'+k,ankle,(d*.185,1.05,.07),'Shin'+k),('Arm'+k,shoulder,elbow,'Spine'),('Forearm'+k,elbow,wrist,'Arm'+k),('Hand'+k,wrist,(.22*d,.83,1.245),'Forearm'+k)])
bpy.ops.object.armature_add(enter_editmode=True)
rig=bpy.context.object;rig.name='Seating test';eb=rig.data.edit_bones;eb.remove(eb[0])
for name,a,b,parent in bones:
 q=eb.new(name);q.head=a;q.tail=b
 if parent:q.parent=eb[parent]
bpy.ops.object.mode_set(mode='OBJECT')
def part(bone,loc,radii,m,vec=None):
 bpy.ops.mesh.primitive_uv_sphere_add(segments=28,ring_count=16,location=loc)
 a=bpy.context.object;a.scale=radii;a.data.materials.append(m);a.name='Fit • '+bone
 if vec is not None:a.rotation_euler=vec.to_track_quat('Z','Y').to_euler()
 bpy.context.view_layer.update();world=a.matrix_world.copy()
 a.parent=rig;a.parent_type='BONE';a.parent_bone=bone;a.matrix_world=world
 return a
part('Pelvis',(0,-.05,.895),(.255,.171,.165),body)
part('Spine',(0,.016,1.363),(.307,.158,.412),body,Vector((0,.088,.7)))
part('Head',(0,.078,1.768),(.105,.105,.13),dark)
part('Head',(0,.125,1.981),(.145,.176,.204),body)
part('Head',(0,.283,1.97),(.061,.039,.035),rim)
for name,a,b,parent in bones[3:]:
 a,b=Vector(a),Vector(b)
 r={'Thigh':.121,'Shin':.091,'Arm':.087,'Forearm':.071,'Hand':.052,'Foot':.075}[name[:-1]]
 if name.startswith('Foot'):
  part(name,(a.x,.875,.077),(.099,.209,.077),dark)
 else:
  part(name,(a+b)*.5,(r,r,(a-b).length*.55),body,b-a)
 part(name,a,(r*.83,)*3,dark)
rig.location.x=1.5
ns['seat_character'](rig,'Pelvis')
pivot=o['ChairSwivel'];anchor=o['SeatAnchor']
for frame,angle in [(1,0),(25,.38),(49,-.38),(73,0)]:
 pivot.rotation_euler.z=angle;pivot.keyframe_insert(data_path='rotation_euler',frame=frame)
s.frame_end=72
for f in range(1,74):
 s.frame_set(f);assert ((rig.matrix_world@rig.pose.bones['Pelvis'].head)-anchor.matrix_world.translation).length<1e-5
s.frame_set(1)
# A section through the original desk, behind the mannequin's outer arm.
def desk(dims,loc,m):
 bpy.ops.mesh.primitive_cube_add(size=1,location=loc);a=bpy.context.object;a.dimensions=dims;a.data.materials.append(m);a.name='Desk section'
desk((1.55,1.08,.142),(-.295,.89,1.109),dark)
desk((1.56,1.084,.123),(-.295,.89,1.109),paper)
desk((1.54,1.06,.014),(-.295,.89,1.175),paper)
for k in ['L','R']:
 leg=o['Fit • Thigh'+k];foot=o['Fit • Foot'+k]
 verts=lambda a:[a.matrix_world@v.co for v in a.data.vertices]
 assert min(v.z for v in verts(foot))>-.0001 and min(v.z for v in verts(foot))<.0001
 assert max(v.z for v in verts(leg) if v.y>.35)<1.038
view((4.9,2.36,2.51),(0,.292,1.08),2.61)
bpy.ops.wm.save_as_mainfile(filepath=str(out/'Seated.blend'),compress=True)
render('Seated')
print('PASSED seat, floor and desk')
