const sc=C.scene
sc.frame_start=1
sc.frame_end=97
sc.render.fps=24
const rigData=D.armatures.new('Noir puppet')
const rig=D.objects.new('Noir puppet',rigData)
sc.collection.objects.link(rig)
C.view_layer.objects.active=rig
rig.select_set(true)
bpy.ops.object.mode_set({mode:'EDIT'})
const joints=[
 ['body',[0,0,0],[0,0,1.3],null],
 ['head',[0,0,1.3],[0,0,2.1],'body'],
 ['jaw',[0,0,1.55],[0,0,1.32],'head'],
 ['arm',[.12,0,1.14],[.53,0,.55],'body'],
 ['wrist',[.53,0,.55],[.22,0,.76],'arm']]
for(const [key,head,tail,parent] of joints){
 const b=rigData.edit_bones.new(key)
 b.head=head;b.tail=tail
 if(parent)b.parent=rigData.edit_bones.get(parent)
}
bpy.ops.object.mode_set({mode:'OBJECT'})
const keys={body:[0,-1.5,-.8,1.6,0,1.3,-1,0,0],head:[-3,2,-1,-5,3,1,-2,4,-3],arm:[0,7,2,-2,0,4,8,3,0],jaw:[0,9,1,6,3,7,2,9,0]}
for(const key of Object.keys(keys)){
 const b=rig.pose.bones.get(key)
 b.rotation_mode='XYZ'
 for(let i=0;i<9;i++){
  b.rotation_euler=[0,0,keys[key][i]*Math.PI/180]
  b.keyframe_insert('rotation_euler',{index:2,frame:i*12+1})
 }
}
const poses=[]
for(let i=1;i<=97;i++){
 sc.frame_set(i)
 const p={}
 for(const key of Object.keys(keys))p[key]=Math.round(rig.pose.bones.get(key).rotation_euler[2]*18000/Math.PI)/100
 poses.push(p)
}
return poses
