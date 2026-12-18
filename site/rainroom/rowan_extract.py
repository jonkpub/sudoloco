import bpy,os,sys,json,numpy as np
from pathlib import Path
from mathutils import Vector
exec(open('rowan/prepare.py').read())
s=bpy.context.scene
arm=bpy.data.objects['Rowan']
objs=[o for o in objs if not o.hide_render]
out=Path('output/sidepane/rowan')
s.frame_set(1)
for o in objs:
 for m in o.modifiers:
  if m.type=='SUBSURF':m.levels=min(m.levels,1)
def category(o):
 return o.name.startswith(('Camper','Patch','Hand •','Creases','Nails','Nail outline','Lid','Sclera','Iris','Catchlight','Brow','Sleeve.','Cuff','Drape','Portrait','Ala','Nasal','Nose','Mouth','Chin','Hair','Beanie','Crown seam','Sideburn','Helix','Concha','Nape','Nostril','Jaw','Auricle','Binding','Fold','Neck'))
objs.sort(key=lambda o:not category(o))
def coords(m):
 a=np.empty((len(m.vertices),3),'f');m.vertices.foreach_get('co',a.ravel())
 return a
def get(o):
 ob=o.evaluated_get(dg)
 return ob.data
def getpts(o):
 return coords(get(o))
dg=bpy.context.evaluated_depsgraph_get()
info=[];start=0
with (out/'rig.bin').open('wb') as f:
 for o in objs:
  m=get(o);v=coords(m);m.calc_loop_triangles()
  tri=np.empty((len(m.loop_triangles),3),'i');m.loop_triangles.foreach_get('vertices',tri.ravel())
  groups=[]
  for slot,material in enumerate(m.materials):
   if len(m.materials)==1:break
   ids=np.array([t.material_index for t in m.loop_triangles])
   if np.any(ids==slot):groups.append([material.name,len(tri[ids==slot])])
  if groups:tri=tri[np.argsort(ids,kind='stable')]
  info.append([o.name,o.active_material.name,len(v),len(tri),category(o),groups])
  v.tofile(f);tri.tofile(f)
  if category(o):start+=len(v)
  if not o.matrix_world.is_identity:print('TRANS',o.name,o.matrix_world.translation[:])
print('MOVING',start)
base=np.vstack([getpts(o) for o in objs if category(o)])
mounts=[]
local=fore.matrix.inverted()@watchMatrix
with (out/'motion.bin').open('wb') as f:
 for i in range(1,73):
  s.frame_set(i);dg=bpy.context.evaluated_depsgraph_get()
  mounts.append([list(r) for r in fore.matrix@local])
  xyz=np.vstack([getpts(o) for o in objs if category(o)])
  delta=np.rint((xyz-base)*100000)
  assert abs(delta).max()<32767
  delta.astype('<i2').tofile(f)
(out/'rig.json').write_text(json.dumps(info))

(out/'wrist.json').write_text(json.dumps(mounts))
