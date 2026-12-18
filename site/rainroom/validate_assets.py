import bpy,os,glob
for f in sorted(glob.glob('deliverables/assets/*.glb'))+['deliverables/Rainroom.glb']:
 bpy.ops.wm.read_factory_settings(use_empty=True)
 bpy.ops.import_scene.gltf(filepath=os.path.abspath(f))
 s=bpy.context.scene;o=bpy.data.objects
 assert len(o)>0
 if 'Display hinge' in o:
  s.frame_set(0); assert abs(o['Display hinge'].rotation_quaternion[1])>.5
  s.frame_set(180); assert abs(o['Display hinge'].rotation_quaternion[1])<.001
  assert len([x for x in o if x.name.startswith('Cap_')])==78
  assert 'Screen_Mac' in o
  s.frame_set(9);assert abs(o['Cap_KeyS'].location.z)<.00001
  s.frame_set(13);assert abs(o['Cap_KeyS'].location.z-.006)<.00001
 if 'Desk chair' in o:assert o['SeatAnchor'].parent==o['ChairSwivel'] and o['SeatLift'].parent==o['Desk chair']
 if 'Phone' in o:assert 'Screen_Phone' in o
 if 'Swift' in o:
  s.frame_set(81);assert abs(o['Swift'].location.x)<1
 print('PASSED',f,len(o),len(bpy.data.images))
