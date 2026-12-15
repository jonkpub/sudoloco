import bpy, os
bpy.ops.wm.open_mainfile(filepath=os.path.abspath('deliverables/Rainroom.blend'))
exec(bpy.data.texts['device_controls.py'].as_string())
clear_keys()
strike('KeyA',12)
s=bpy.context.scene
s.frame_set(13)
assert abs(bpy.data.objects['Cap_KeyA'].location.z)<1e-5
for d in ['Mac','Phone']:
 assert screen(d,'//Projection.mp4').source=='MOVIE'
 assert screen(d,'//Rainroom.mp4').frame_duration==480
screen('Phone',os.path.abspath('output/mobile.png'))
s.camera=bpy.data.objects['07 • Keyboard']
s.cycles.samples=3
s.render.resolution_percentage=50
s.render.filepath=os.path.abspath('output/replacement.png')
bpy.ops.render.render(write_still=True)
print('Screen and key test passed')
from math import pi
cam=s.camera
cam.location=(1.27,-1.01,1.17)
cam.rotation_euler=(pi/2-1.28,0,0)
cam.data.lens=12/__import__('math').tan(__import__('math').radians(23))
s.render.filepath=os.path.abspath('output/phone-test.png')
bpy.ops.render.render(write_still=True)
