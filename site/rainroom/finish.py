from motion import *
from studio import *
# Parent transforms are kept separate from the exported meshes and from camera animation.
def key(o,k,v,f):
 setattr(o,k,v);o.keyframe_insert(data_path=k,frame=f)
def move_tree(o,coll):
 if coll not in o.users_collection:coll.objects.link(o)
 for c in tuple(o.users_collection):
  if c!=coll:c.objects.unlink(o)
 for child in o.children:move_tree(child,coll)
def collection(name):
 c=bpy.data.collections.new(name);sc.collection.children.link(c);return c
cameras=collection('01   /   Cameras')
move_tree(cam,cameras)
for title,pose in [('02 • At the desk',tour[0]),('03 • Three quarter',tour[180]),('04 • Lounge',tour[204]),('05 • Crosswalk',tour[404]),('06 • Kitchen',[-.7,1.43,1.7,-.14,-2.65,0,60,0]),('07 • Keyboard',[.4,1.57,2.13,-.675,.19,45,44,0]),('08 • Night window',[0,1.48,-1.71,-.04,0,0,44,0]),('09 • SudoLoco projection',[-1.22,1.99,-2,-.006,.183,0,11,0])]:
 c=camera(title);place(c,pose);move_tree(c,cameras)
for c in cameras.objects:c.data.display_size=.14
for title,names in [
('03   /   Tequila',['Desk tequila']),('03   /   Shot glass',['Desk caballito']),('08   /   Reflections',['Window • virtual interior']),
('02   /   Laptop',['Notebook']),('03   /   Phone',['Phone']),('04   /   Architecture',['Apartment']),('05   /   Skyline',['Skyline']),('06   /   Street & vehicles',['Night district']),('07   /   Weather & wildlife',['Rain','Swift'])]:
 coll=collection(title)
 for n in names:move_tree(ob[n],coll)
for name in ('Writing desk','Desk chair','Lounge','Gallery kitchen','Paper palm','Orb mobile','Pivot door'):
 move_tree(ob[name],collection('04   /   '+name))
for o in ob:
 if o.type=='EMPTY':o.empty_display_size=.05
from seat_setup import prepare_seat
prepare_seat(ob)
for obj in [ob['Notebook'],ob['Phone'],ob['Display hinge'],ob['Desk tequila'],ob['Desk caballito']]:
 obj.empty_display_type='CIRCLE';obj.empty_display_size={'Notebook':.98,'Phone':.49,'Display hinge':.16,'Desk tequila':.26,'Desk caballito':.14}[obj.name]
 obj.show_in_front=True;obj.show_name=True
 obj.color=(1,.36,.12,1)
for n in ['Phone','Notebook','Desk tequila','Desk caballito']:
 obj=ob[n]
 for child in obj.children_recursive:
  if child.name.startswith('Contact shadow'):
   # Keep floor ink on the desk, fade it when the object is lifted.
   constraint=child.constraints.new('LIMIT_LOCATION')
   constraint.owner_space='WORLD';constraint.use_min_z=True;constraint.use_max_z=True;constraint.min_z=.0018;constraint.max_z=.0018
   m=child.active_material
   mix=m.node_tree.nodes.get('Mix Shader.001')
   if mix and mix.inputs[0].links:
    prev=mix.inputs[0].links[0].from_socket
    fade=m.node_tree.nodes.new('ShaderNodeMath');fade.operation='MULTIPLY'
    m.node_tree.links.new(prev,fade.inputs[0]);m.node_tree.links.new(fade.outputs[0],mix.inputs[0])
    d=fade.inputs[1].driver_add('default_value').driver;d.type='SCRIPTED'
    var=d.variables.new();var.name='height';var.type='TRANSFORMS';var.targets[0].id=obj;var.targets[0].transform_type='LOC_Z'
    d.expression='max(0, min(1, 1.02-height*6))'
hinge=ob['Display hinge'];hinge.rotation_mode='XYZ'
ob['Reflected MacBook'].rotation_mode='XYZ'
for i,pose in enumerate(tour):
 f=i+1;place(cam,pose)
 cam.keyframe_insert(data_path='location',frame=f)
 cam.keyframe_insert(data_path='rotation_euler',frame=f)
 cam.data.keyframe_insert(data_path='lens',frame=f)
 if i==0 or pose[5]!=tour[i-1][5] or i<480 and pose[5]!=tour[i+1][5]:
  key(ob['Reflected MacBook'],'rotation_euler',(-pose[5]-math.pi/2,0,0),f)
  key(hinge,'rotation_euler',(pose[5],0,0),f)
for f,name in [(1,'Open'),(121,'Lid'),(193,'Lounge'),(237,'Kitchen'),(277,'To the window'),(382,'Street'),(424,'Home')]:
 sc.timeline_markers.new(name,frame=f)
for o in ob:
 if o.name.startswith('Rain_'):
  _,l,j=o.name.split('_');l,j=int(l),int(j)
  speed=10.8+l*1.17
  # A continuously falling strip wraps only after leaving the full street volume.
  for i in range(481):
   u=(8*j-20-i*speed/24-l*.41+20)%40-20
   x=-((speed*i/24+l*.41)%8)*.36
   if i==0 or i==480 or abs(u-prev)>20 or abs(x-px)>1:
    if i:key(o,'location',(px,0,prev),i)
    key(o,'location',(x,0,u),i+1)
   prev=u;px=x
bird=ob['Swift']
for s in [-1,1]:ob['Wing_'+str(s)].rotation_mode='XYZ'
for i in range(481):
 t=i/24;r=t%14-3.4
 key(bird,'location',(r*4.2,7-math.sin(r),1.82+.3*math.cos(2*r)+.28*r),i+1)
 for side in [-1,1]:
  key(ob['Wing_'+str(side)],'rotation_euler',(side*math.sin(t*31)*.67,0,0),i+1)
 for name,r in [('NEON Pink',1)]:
  v=.64*(1+.12*math.sin(t*4*r)-(.63 if 1.28<t*r%4.3<1.39 or 1.48<t*r%4.3<1.54 else 0))
  for suffix in ('',' bloom'):
   socket=ob[name+suffix].active_material.node_tree.nodes['Emission'].inputs[1]
   key(socket,'default_value',v,i+1)
for n,values in tracks.items():
 obj=ob[n]
 if isinstance(values[0],list):
  xyz,rot,scale=components(values)
  for kind,seq,convert in [('location',xyz,lambda v:(v[0],-v[2],v[1])),('rotation_quaternion',rot,lambda v:(v[3],v[0],-v[2],v[1])),('scale',scale,lambda v:(v[0],v[2],v[1]))]:
   if changed(seq):
    for j,v in enumerate(seq):
     if 0<j<480 and seq[j-1]==v==seq[j+1]:continue
     key(obj,kind,convert(v),j+1)
 else:
  node=obj.active_material.node_tree.nodes.get('Emission')
  assert node,n
  for j,v in enumerate(values):key(node.inputs[1],'default_value',v,j+1)
for o in ob:
 if o.name.startswith('Cap_'):
  o.lock_location=(True,True,False)
  o.empty_display_size=.012
  stop=o.constraints.new('LIMIT_LOCATION')
  stop.owner_space='LOCAL';stop.use_min_z=stop.use_max_z=True
  stop.min_z=0;stop.max_z=.006;stop.use_transform_limit=True
for device in ['Mac','Phone']:
 mat=ob['Screen_'+device].active_material
 mat.name=device+'_Display'
 next(n for n in mat.node_tree.nodes if n.type=='TEX_IMAGE').label='Replace '+device+' content'
bpy.data.texts.load(os.path.abspath('deliverables/device_controls.py'),internal=True)
for action in bpy.data.actions:
 for fc in action.fcurves:
  for k in fc.keyframe_points:k.interpolation='LINEAR'
sc.frame_set(1)
sc.cycles.samples=32
for screen in bpy.data.screens:
 for area in screen.areas:
  if area.type=='VIEW_3D':
   space=area.spaces.active
   space.clip_start=.01;space.clip_end=260
   space.shading.type='MATERIAL'
   space.overlay.show_overlays=False
   space.region_3d.view_perspective='CAMERA'
   space.region_3d.view_camera_zoom=12
   space.region_3d.view_distance=5
   space.region_3d.view_location=(0,0,.5)
   space.region_3d.view_rotation=cam.rotation_euler.to_quaternion()
for c in cameras.objects:c.data.passepartout_alpha=1
for o in bpy.context.selected_objects:o.select_set(False)
bpy.context.view_layer.objects.active=ob['Phone']
ob['Phone'].select_set(True)

# Keep complete hierarchies available as collection assets.
for coll in sc.collection.children:
 if coll.name.startswith(('02','03','04','05','06')):coll.asset_mark()
bpy.data.texts.new('START HERE').write("""RAINROOM    /    20 seconds at 24 fps
Play the timeline for the tour. Render using Cycles and Standard color management.
The Phone, Notebook, Desk tequila and Desk caballito empties control their full assemblies. Select them via the Outliner. G moves, R rotates, Alt-G clears location. Undo or reopen to return to the composed position. Display hinge is a child of Notebook. Its local X angle is zero when closed and -1.69 radians open. Edit its action for other timings.
For free navigation leave camera view with Numpad 0, then Shift + grave accent to walk in the viewport. Press Esc to exit. Toggle overlays from the viewport header. No game engine or interaction scripts are required.
Use device_controls.py in the Text Editor to animate Cap_ objects and change the Screen_Mac and Screen_Phone images or movies.
Use camera 02 for a fixed full view. Set active camera from the scene properties. Camera 09 isolates the glitching tequila projection. Compare frames 1, 45 and 96. Frame 180 has the closed sticker view. Frame 402 overlooks traffic.
""")
bpy.context.preferences.filepaths.save_version=0
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath('deliverables/Rainroom.blend'),compress=True)
print('SAVED',len(ob),len(bpy.data.images),len(bpy.data.actions))
