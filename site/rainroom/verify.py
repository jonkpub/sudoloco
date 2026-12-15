import bpy,os
bpy.ops.wm.open_mainfile(filepath=os.path.abspath('deliverables/Rainroom.blend'))
s=bpy.context.scene;o=bpy.data.objects
assert all(i.packed_file for i in bpy.data.images if i.source=='FILE'),[(i.name,i.filepath) for i in bpy.data.images if i.source=='FILE' and not i.packed_file]
assert len([i for i in o if i.name.startswith('car:')])==8
assert len([i for i in o if i.type=='CAMERA'])==9
assert o['Display hinge'].parent==o['Notebook']
assert o["SeatAnchor"].parent==o["ChairSwivel"]
assert s.frame_end==480
assert len([x for x in o if x.name.startswith('Cap_')])==78
for f,z in [(1,.006),(10,0),(14,.006)]:
 s.frame_set(f)
 assert abs(o['Cap_KeyS'].location.z-z)<.00001
assert o['Legend_KeyS'].parent==o['Cap_KeyS']
s.cycles.samples=10
for f in (1,180,402,96,46,204,257):
 s.frame_set(f)
 assert abs(o['Reflected MacBook'].rotation_euler.x+o['Display hinge'].rotation_euler.x+1.5707963)<.01
 assert o['Desk tequila'].children and o['Desk caballito'].children
 print('VIEW',f,s.camera.location[:],o['Display hinge'].rotation_euler.x,next(x for x in o if x.name.startswith('car:3')).location[:],o['Swift'].location[:])
 if f==180:assert abs(o['Display hinge'].rotation_euler.x)<.001
 if f==96:assert o["Auth responsibly"].scale.x>.9 and o["Agave hologram"].scale.x<.001
 if f==1:assert abs(o['Display hinge'].rotation_euler.x+1.69)<.001
 s.render.resolution_percentage=65 if f!=1 else 100
 s.render.filepath=os.path.abspath('output/blender-'+str(f)+'.png')
 bpy.ops.render.render(write_still=True)
print('PASS')
