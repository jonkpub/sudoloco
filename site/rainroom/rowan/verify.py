import bpy,os,numpy as np
from mathutils import Vector
bpy.ops.wm.open_mainfile(filepath=os.path.abspath('deliverables/Rowan/Rainroom-Rowan.blend'))
s=bpy.context.scene;o=bpy.data.objects
assert not len(bpy.data.libraries)
assert all(i.packed_file for i in bpy.data.images if i.source=='FILE')
assert o['Rowan • seat mount'].parent==o['SeatAnchor']
assert o['WristMount'].parent==o['Rowan']
assert o['WristMount'].parent_bone=='forearm.L'
def vertices(obj):
 m=obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
 a=np.empty((len(m.vertices),3),'f');m.vertices.foreach_get('co',a.ravel());return a
s.frame_set(1)
root=o['Rowan • seat mount'].matrix_world
for side in ['.L','.R']:
 sole=vertices(o['High-top • Rubber bumper and heel tab'+side])
 print('Floor',min(sole[:,2])*1.57+root.translation.z)
assert abs(root.translation.z+1.18)<.0001
idx={}
for d in ['.L','.R']:
 h=o['Hand • skin'+d]
 for digit in ['index','middle','ring','pinky','thumb']:
  id=h.vertex_groups[digit+'.03'+d].index
  idx[d,digit]=[v.index for v in h.data.vertices if any(g.group==id and g.weight>.48 for g in v.groups)]
seq=[(5,0),(10,6),(15,2),(20,5),(25,4),(30,8),(35,1),(40,7),(45,3),(50,9),(56,0),(61,5),(66,6)]
caps=['KeyF','KeyD','KeyS','KeyA','Space','KeyK','KeyL','Semicolon','Quote','Space']
for f,i in seq:
 s.frame_set(f)
 d='.R' if i>=5 else '.L';k=['index','middle','ring','pinky','thumb'][i%5]
 pts=vertices(o['Hand • skin'+d])[idx[d,k]]
 tip=root@Vector(pts[np.argmin(pts[:,2])])
 cap=o['Cap_'+caps[i]]
 off=tip-cap.matrix_world.translation-Vector((0,0,.008*.355))
 print(f,k,caps[i],np.round(np.array(off)*1000/1.57,3))
 assert abs(off.z)<.001
assert s.frame_end==432
gate=next(n for n in o['Beacon • cobalt'].active_material.node_tree.nodes if n.label=='Blue after cheek contact')
tip=o['Beacon • near digit 0']
poses=[]
for frame,blue in [(1,0),(86,0),(170,0),(217,1),(318,1),(433,0)]:
 s.frame_set(frame)
 assert abs(gate.inputs[1].default_value-blue)<.001
 poses.append(tip.matrix_world @ Vector(vertices(tip)[-1]))
assert (poses[0]-poses[-1]).length<.001
assert (poses[1]-poses[3]).length>3
assert o['Shoggoth'].parent==o['anthropics • Citadel']
assert o['Rowan • Shoggoth'].type=='CAMERA'
gaze=[]
for frame in [1,37,289]:
 s.frame_set(frame)
 gaze.append(o['Shoggoth pupil 0'].location.copy())
assert (gaze[0]-gaze[1]).length>.01
assert (gaze[0]-gaze[2]).length<.001
assert o['SpacexAI'].location.x>18 and o['Orbital • launch complex'].location.x>20
for name in ['Crowd','Corner','Action','Depot']:
 assert o['Rowan • '+name].type=='CAMERA'
walkers=[item for item in o if item.name.startswith('Night walker ') and item.type=='MESH' and ' • cast • ' in item.name]
assert len(walkers)==14
assert len([item for item in o if item.name.endswith(' • umbrella')])==5
s.frame_set(1)
starts=[vertices(item).copy() for item in walkers]
assert o['Curb • patrol flash'].scale.x<.01
s.frame_set(8)
for item,start in zip(walkers,starts):
 assert np.max(abs(start-vertices(item)))>.01,item.name
s.frame_set(52)
assert o['Curb • patrol flash'].scale.x>.8
s.frame_set(108)
assert o['Curb • rider flash'].scale.x>.8
assert o['Night walker 09'].location.y>11
print('PASS')
