import bpy,os,json
from mathutils import Vector,Matrix
bpy.ops.wm.open_mainfile(filepath=os.path.abspath('output/Rowan-Desk-Swag.blend'))
s=bpy.context.scene
arm=bpy.data.objects['Rowan']
objs=list(s.objects);objs=[o for o in objs[:objs.index(bpy.data.objects['Oak desk'])] if o.type=='MESH']
wardrobe=bpy.data.collections['SUDOLOCO  |  Wardrobe']
objs+= [o for o in wardrobe.all_objects if o.type=='MESH' and o not in objs]
for o in objs:
 if o.name.startswith('Sleeve.'):
  for m in list(o.modifiers):
   if m.type=='CLOTH':o.modifiers.remove(m)
arm.pose.bones['wrist.L']['sleeve']=1.0
arm.update_tag();s.frame_set(1)
fore=arm.pose.bones['forearm.L']
x=-fore.y_axis.normalized();y=Vector((0,0,1)).cross(x).normalized();z=x.cross(y)
watchMatrix=Matrix((-x,-y,z)).transposed().to_4x4()@Matrix.Scale(1.17,4)
watchMatrix.translation=fore.tail+.013*x+Vector((0,0,.001))
print('WATCH',watchMatrix)
json.dump([list(r) for r in watchMatrix],open('output/sidepane/rowan/mount.json','w'))
# Compensate for the straight key rows and closer spacebar on the laptop.
seq=[(5,0),(10,6),(15,2),(20,5),(25,4),(30,8),(35,1),(40,7),(45,3),(50,9),(56,0),(61,5),(66,6)]
for j,d in enumerate(['.L','.R']):
 p=arm.pose.bones['wrist'+d]
 original=p.location.copy()
 for f in range(1,73):
  dy=0
  for t,k in seq:
   if k//5!=j:continue
   u=max(0,1-abs(f-t)/5)
   dy+=[-.001,.006,.005,-.006,-.023][k%5]*u*u*(3-2*u)
  p.location=original+p.bone.matrix_local.to_3x3().inverted()@Vector((0,dy,0))
  p.keyframe_insert(data_path='location',frame=f)
s.frame_set(1)
