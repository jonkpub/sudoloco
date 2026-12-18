import bpy,math,os
from mathutils import Vector,Matrix
from pathlib import Path
out=Path('deliverables/Rowan').resolve()
bpy.ops.wm.open_mainfile(filepath=str(Path('output/night/deliverables/Rainroom.blend').resolve()))
s=bpy.context.scene;o=bpy.data.objects
with bpy.data.libraries.load(str(Path('output/Character.blend').resolve())) as (a,b):
 b.collections=['Rowan • performance']
cast=b.collections[0]
stage=bpy.data.collections.new('00   /   Rowan')
s.collection.children.link(stage)
actor=o.new('Rowan • seat mount',None);stage.objects.link(actor)
actor.instance_type='COLLECTION';actor.instance_collection=cast
actor.parent=o['SeatAnchor'];actor.location=(0,0,-.8495);actor.rotation_euler.z=math.pi;actor.scale=(1.57,)*3
lift=o['SeatLift'];lift.constraints[0].min_z=.50;lift.location.z=.5045
o['Desk chair'].location.y=-2.46
o['Writing desk'].scale=(.66,.55,1);o['Writing desk'].location.y=-1.094
for name,scale,x,y,z in [('Notebook',.355,.008,-1.766,.0014),('Phone',.365,.496,-1.793,.001),('Desk tequila',.42,-.635,-1.33,.002),('Desk caballito',.41,-.478,-1.675,.002),('Reflected MacBook',.355,.008,6.16,.036)]:
 a=o[name];a.scale=(scale,)*3;a.location=(x,y,z)
for name in ['Seated reader','Seated reader • secondary']:
 a=o[name];a.scale*=.57;a.location.z=.78
for name in ['Display hinge','Reflected MacBook']:
 o[name].animation_data_clear()
o['Display hinge'].rotation_euler.x=-1.69
o['Reflected MacBook'].rotation_euler.x=1.69-math.pi/2
for a in o:
 if a.name.startswith('Cap_'):a.animation_data_clear();a.location.z=.006
for mrk in list(s.timeline_markers):s.timeline_markers.remove(mrk)
caps=['KeyF','KeyD','KeyS','KeyA','Space','KeyK','KeyL','Semicolon','Quote','Space']
seq=[(5,0),(10,6),(15,2),(20,5),(25,4),(30,8),(35,1),(40,7),(45,3),(50,9),(56,0),(61,5),(66,6)]
for f,i in seq:
 key=o['Cap_'+caps[i]]
 s.timeline_markers.new(caps[i],frame=f)
 for j in range(-3,4):
  key.location.z=.006*(1-(1-abs(j)/3)**1.35)
  key.keyframe_insert(data_path='location',index=2,frame=f+j)
def camera(name,x,y,z,p,a,f):
 data=bpy.data.cameras.new(name);cam=o.new(name,data);stage.objects.link(cam)
 cam.location=(x,-z,y);cam.rotation_euler=(math.pi/2+p,0,a)
 data.sensor_fit='VERTICAL';data.sensor_height=24;data.clip_start=.008;data.display_size=.06;data.lens=12/math.tan(math.radians(f/2))
 return cam
s.camera=camera('Rowan • Window',1.87,.83,3.58,-.21,.91,47)
camera('Rowan • Profile',1.3,.96,1.3,-.2,2.17,38)
camera('Rowan • Keys',-.34,.83,2.05,-1.2,-.43,44)
camera('Rowan • Casio',.173,.477,2.091,-.738,1.175,31)
camera('Rowan • Wide',2.98,1.35,4.84,-.256,.798,47)
camera('Rowan • Fit',3.78,.45,2.58,-.115,1.433,44)
camera('Rowan • West',0,1.48,-2.17,-.09,1.03,54)
camera('Rowan • East',0,1.48,-2.17,-.09,-1.03,54)
camera('Rowan • Junction',8,-3,-4.5,-.84,-1.12,52)
camera('Rowan • Patrol',3.5,-9.48,-5.81,-.564,0,62)
camera('Rowan • Towers',0,1.48,-2.22,.205,.025,65)
camera('Rowan • Ruin',-8.45,-7.93,-4.99,-.34,.096,57)
camera('Rowan • Depot',11.9,-1.62,-3.23,-.024,-.77,70)
camera('Rowan • Corner',14.46,-9.66,-7.12,-.498,.68,49)
camera('Rowan • Crowd',-3.79,-10.55,-7.62,-.24,-.877,47)
camera('Rowan • Action',4.44,-9.74,-4.78,-.421,-.283,56)
from neon import unmodulated_tubes
unmodulated_tubes(o)
camera('Rowan • Face',0,1.48,-2.23,.26,.732,36)
from shoggoth import outlines
outlines(o['Shoggoth'])
camera('Rowan • Shoggoth',-1.1,13.7,-7,.112,.045,48)
camera('Rowan • Laugh',3.7,2.6,-3.3,.15,.962,52)
camera('Rowan • Giant',0,1.48,-2.23,.042,.67,59)
camera('Rowan • Origin',0,1.48,-2.23,-.1,.73,86)
from beacon import transmission
transmission(o)
from streetbake import bake_cast
bake_cast(o)
for frame,label in [(72,'Point'),(171,'Cheek contact'),(217,'Cobalt'),(318,'Laugh')]:
 s.timeline_markers.new(label,frame=frame)
s.frame_end=432;s.frame_set(15);s.cycles.samples=12
bpy.data.texts['START HERE'].clear()
bpy.data.texts['START HERE'].write('Choose Rowan • Giant for the 432-frame hologram loop. Play frames 1–72 for the Rowan typing take. Choose the Rowan cameras. The Rowan • seat mount instance follows SeatAnchor. The editable Rowan armature lives in the Rowan • performance collection. Use a separate scene to edit the source collection. See README.md.')
bpy.context.preferences.filepaths.save_version=0
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=str(out/'Rainroom-Rowan.blend'),compress=True)
s.cycles.samples=4;s.render.resolution_percentage=64
for n in ['Shoggoth','Laugh','Giant','Origin','Towers','Ruin','Depot','Action','Corner','Crowd','Profile','Junction','Patrol','East','West','Window','Keys','Casio','Fit','Wide']:
 if os.getenv("ROWAN_CAMERAS") and n not in os.environ["ROWAN_CAMERAS"].split(","):continue
 s.frame_set(52 if n=="Action" else 318 if n=="Laugh" else 217 if n=='Giant' else 72 if n=='Origin' else 42 if n=='Ruin' else 15);s.camera=o['Rowan • '+n];s.render.filepath=str(out/(n+'.png'));bpy.ops.render.render(write_still=True)
