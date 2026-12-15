import bpy,math,os
from mathutils import Vector
bpy.ops.wm.open_mainfile(filepath=os.path.abspath('deliverables/Rainroom.blend'))
sc=bpy.context.scene
cam=bpy.data.objects['02 • At the desk']
sc.camera=cam
sc.frame_set(1)
for o in sc.objects:
 if o.parent is None and o.name not in ['Phone','Notebook',cam.name]:o.hide_render=True
 if 'Contact shadow' in o.name:o.hide_render=True
sc.world.color=(1,.955,.857)
sc.render.resolution_x=1360;sc.render.resolution_y=920
sc.cycles.samples=12
def shoot(n,eye,target,lens):
 cam.location=eye;cam.rotation_euler=(Vector(target)-cam.location).to_track_quat('-Z','Y').to_euler()
 cam.data.lens=lens
 sc.render.filepath=os.path.abspath('output/'+n+'.png')
 bpy.ops.render.render(write_still=True)
phone=bpy.data.objects['Phone'];book=bpy.data.objects['Notebook']
phone.location=(1.19,-.74,.19)
phone.rotation_mode='XYZ';phone.rotation_euler=(.45,-.32,-.16)
shoot('hardware',(2.47,-4.6,3.28),(.26,-.46,.44),47)
for o in book.children_recursive:o.hide_render=True
phone.location=(0,0,.2);phone.rotation_euler=(0,math.pi,.13)
shoot('cameras',(-.74,-1.56,2.03),(0,0,.2),53)
