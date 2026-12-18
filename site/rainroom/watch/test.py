import bpy,math
from pathlib import Path
from mathutils import Vector
out=Path('deliverables/Watch').resolve()
bpy.ops.wm.open_mainfile(filepath=str(out/'Casio.blend'))
o=bpy.data.objects;s=bpy.context.scene
assert all(i.packed_file for i in bpy.data.images if i.source=='FILE')
for prefix,count in [('Link_',42),('Calc_',16),('Pusher_',4)]:
 assert len([a for a in o if a.name.startswith(prefix)])==count
ns={'__name__':'fixture'}
exec(bpy.data.texts['attach.py'].as_string(),ns)
bpy.ops.object.armature_add(enter_editmode=True)
rig=bpy.context.object
bone=rig.data.edit_bones[0];bone.name='Forearm';bone.head=(0,.196,0);bone.tail=(0,-.024,0);bone.align_roll(Vector((0,0,1)))
bpy.ops.object.mode_set(mode='OBJECT')
root=ns['attach'](rig,'Forearm')
p=rig.pose.bones['Forearm'];p.rotation_mode='XYZ'
assert root.matrix_world.translation.length<1e-6,root.matrix_world
print('Root',root.matrix_world)
# Check the watch against a 64 x 39 mm oval wrist along the forearm.
clearance=min(((v.x/.032)**2+(v.z/.0195)**2)**.5 for a in root.children_recursive if a.type=='MESH' for v in (a.matrix_world@pt.co for pt in a.data.vertices))
print('MIN RATIO',clearance)
assert clearance>1
for f,a in [(1,0),(25,65),(49,180),(73,0)]:
 p.rotation_euler.y=math.radians(a);p.keyframe_insert(data_path='rotation_euler',frame=f)
s.frame_end=72
for i in range(1,74):
 s.frame_set(i)
 assert root.matrix_world.translation.length<1e-6
 assert ((root.matrix_world.to_3x3()@Vector((0,0,1)))-p.z_axis).length<1e-5
print('PASS WRIST')
s.frame_set(1)
def ink(name,color):
 m=bpy.data.materials.new(name);m.use_nodes=True;tree=m.node_tree
 e=tree.nodes.new('ShaderNodeEmission');e.inputs[0].default_value=(*color,1)
 tree.links.new(e.outputs[0],tree.nodes.get('Material Output').inputs[0]);return m
line=ink('Ink',(.006,.005,.004));paper=ink('Cuff',(.974,.933,.841));skin=ink('Wrist',(1,.951,.841))
def shape(name,rows,m):
 v=[];f=[]
 for j,(y,w,h) in enumerate(rows):
  for i in range(96):
   a=i*math.pi/48
   v.append((w*math.cos(a)*.001,y*.001,h*math.sin(a)*.001))
   if j:
    k=j*96+i;l=j*96+(i+1)%96
    f.append((k-96,k,l,l-96))
 mesh=bpy.data.meshes.new(name);mesh.from_pydata(v,[],f);mesh.materials.append(m)
 a=bpy.data.objects.new(name,mesh);s.collection.objects.link(a);a.parent=root;a.rotation_euler.z=-math.pi/2
shape('Wrist',[(-110,45,17),(-66,41,17),(-40,35,18),(-20,32,19.5),(24,32,19.5),(75,39,23)],skin)
shape('Cuff seam',[(22,34,22),(24,36,25),(56,38,26),(58,37,26)],line)
shape('Rib knit',[(23.4,35.7,24),(25,36.5,25.5),(55,38.6,26.6),(56,38,26)],paper)
shape('Sleeve seam',[(56,38,26),(59,43,30),(64,47,33),(110,50,35)],line)
shape('Sweatshirt',[(57.5,38,26),(60,44,31),(65,48,34),(110,51,36)],paper)
for i in range(52):
 a=i*math.pi/26
 curve=bpy.data.curves.new('Rib','CURVE');curve.dimensions='3D';curve.bevel_depth=.00031;curve.bevel_resolution=1
 spline=curve.splines.new('POLY');spline.points.add(2)
 for pt,(y,w,h) in zip(spline.points,[(24,36.5,25.5),(39,37.65,26.1),(55,38.75,26.7)]):
  pt.co=(w*.001*math.cos(a),y*.001,h*.001*math.sin(a),1)
 a1=bpy.data.objects.new('Rib',curve);s.collection.objects.link(a1);curve.materials.append(line);a1.parent=root;a1.rotation_euler.z=-math.pi/2
cam=s.camera;cam.location=(0,0,.2);cam.rotation_euler=(0,0,0);cam.data.ortho_scale=.125
s.world.color=(.77,.723,.63)
s.render.resolution_x=840;s.render.resolution_y=1000;s.cycles.samples=4
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(out/'FitTest.blend'),compress=True)
for f in [1,25,49]:
 s.frame_set(f);s.render.filepath=str(Path('output').resolve()/('fit%d.png'%f))
 bpy.ops.render.render(write_still=True)
