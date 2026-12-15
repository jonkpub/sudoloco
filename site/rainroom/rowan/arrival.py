"""Bake Rowan's standing rig and the entrance choreography. Run with bpy 4.5.4."""
import bpy,sys,json,base64
import numpy as np
from math import pi,sin,cos,sqrt
from mathutils import Matrix,Vector as V
from pathlib import Path
bpy.ops.wm.open_mainfile(filepath=str(Path(sys.argv[1] if len(sys.argv)>1 else '../ink-man/Rowan-Swag/Rowan-Studio-Swag.blend').resolve()),use_scripts=False)
a=bpy.data.objects['Rowan'];pb=a.pose.bones
if a.animation_data:a.animation_data.action=None
a.data.pose_position='REST'
for o in bpy.context.scene.objects:
 for m in o.modifiers:
  if m.type in ('CLOTH','SMOOTH'):m.show_viewport=False
  if m.type=='SUBSURF':m.levels=1
bpy.context.view_layer.update()
bones=[b.name for b in a.data.bones if b.use_deform]
def pack(data,dtype):
 return base64.b64encode(np.asarray(data,dtype).tobytes()).decode()
palette=dict(cloth=0xf7f0de,coat=0xe1d7c4,denim=0xbabbb8,skin=0xffefd9,nail=0xfff6e8,leather=0xeee6d7,sole=0xcebea6,knit=0xdbcdb6,white=0xfffdf5,ink=0x121114,seam=0x453e36)
pos=[];idx=[];colors=[];weights=[];joints=[]
dg=bpy.context.evaluated_depsgraph_get()
for obj in bpy.context.scene.objects:
 if obj.type!='MESH' or obj.hide_render or not obj.vertex_groups:continue
 o=obj.evaluated_get(dg);m=o.data;m.calc_loop_triangles()
 mapping={g.index:bones.index(g.name) for g in o.vertex_groups if g.name in bones}
 if not mapping:continue
 lookup={}
 for tri in m.loop_triangles:
  color=palette.get(m.materials[tri.material_index].name,0xfffaec)
  for i in tri.vertices:
   key=(i,color)
   if key not in lookup:
    lookup[key]=len(pos)
    v=m.vertices[i];pos.append(tuple(o.matrix_world@v.co))
    colors.append((color>>16,(color>>8)&255,color&255))
    g=sorted([(w.weight,mapping[w.group]) for w in v.groups if w.group in mapping and w.weight>0],reverse=True)[:4] or [(1,0)]
    g+=[(0,0)]*(4-len(g));joints.append([j for w,j in g])
    total=sum(w for w,j in g);weights.append([round(255*w/total) for w,j in g])
   idx.append(lookup[key])
 obj.hide_viewport=True
model=dict(xyz=pack(np.rint(np.array(pos)*16000),'<i2'),rgb=pack(colors,'u1'),idx=pack(idx,'<u4'),weights=pack(weights,'u1'),bones=pack(joints,'u1'),count=len(bones))
print(len(pos),len(idx),len(bones),np.min(pos,axis=0),np.max(pos,axis=0))
a.data.pose_position='POSE'
for p in pb:p.matrix_basis=Matrix.Identity(4)
pb['wrist.L']['sleeve']=1.
def rz(t):return Matrix.Rotation(t,3,'Z')
def rx(t):return Matrix.Rotation(t,3,'X')
def move(n,v):
 p=pb[n];p.location=p.bone.matrix_local.to_3x3().transposed()@(V(v)-p.bone.head_local)
def orient(n,q):
 p=pb[n];r=p.bone.matrix_local.to_quaternion();p.rotation_mode='QUATERNION'
 p.rotation_quaternion=r.inverted()@q.to_quaternion()@r
def S(t,l,h):
 u=max(0,min(1,(t-l)/(h-l)));return u*u*(3-2*u)
def door(t):return 1.49*(S(t,4.32,5.65)-S(t,8.35,10.35))
# Footfalls in apartment coordinates. Each planted foot stays fixed while its partner swings.
steps=[(-5.47,11.23,1.57),(-4.62,11.22,1.6),(-3.76,11.16,1.72),(-2.88,11,1.86),(-2.13,10.67,2.15),(-1.54,10.25,2.59),(-.84,10.01,3.12),(-.84,10.01,3.12)]
cross=[(-.84,10.01,3.12),(-.84,10.01,3.12),(-1.17,9.73,3.47),(-1.57,9.22,3.36),(-1.62,8.55,3.18),(-1.61,7.83,3.05),(-1.54,7.15,3.4),(-1.46,6.75,4.02),(-1.44,6.7,4.91),(-2.04,6.65,4.93),(-2.04,6.65,4.93)]
close=[(-2.04,6.65,4.93),(-2.04,6.65,4.93),(-1.97,6.8,5.51),(-1.81,7.12,5.89),(-1.63,7.59,6.2),(-1.56,8.03,6.48),(-1.56,8.03,6.48)]
kitchen=[close[-1],close[-1],(-1.32,7.92,7.26),(-1.05,7.46,8.14),(-.73,6.94,8.38),(-.36,6.37,8.31),(-.12,6.05,7.94),(-.12,6.05,7.94)]
scale=1.56
def foot(path,phase,s):
 offset=1 if s>0 else 0
 i=max(0,min(len(path)-2,int(phase)))
 j=i if i%2==offset else i+1
 k=min(j+2,len(path)-1)
 if j==len(path)-1:k=j
 u=S(phase,j,j+1)
 x,z,h=path[j];X,Z,H=path[k]
 if i==len(path)-2 or phase>=len(path)-2:u=0
 h+=(H-h)*u
 return V((x+(X-x)*u+s*.16*cos(h),z+(Z-z)*u-s*.16*sin(h),h)),.086*sin(u*pi)
def pose(t):
 if t<4: path,phase=steps,t/.43
 elif t<8.24:path,phase=cross,(t-4.15)/.42
 elif t<11.3:path,phase=close,(t-8.24)/.52
 else:path,phase=kitchen,(t-11.3)/.425
 phase=min(len(path)-2,max(0,phase))
 feet=[foot(path,phase,s) for s in [-1,1]]
 # Filter the center independently of heel strikes.
 center=V((0,0,0))
 for j in range(-5,6):
  for s in [-1,1]:center+=foot(path,max(0,min(len(path)-2,phase+j*.084)),s)[0]/22
 x,z,h=center
 swing=sin(pi*phase);walk=S(phase,0,.42)*(1-S(phase,len(path)-2.6,len(path)-2))
 sway=.024*swing*walk
 x+=sway*cos(h);z-=sway*sin(h)
 def local(X,Y,Z):
  return V(((X-x)*cos(h)-(Z-z)*sin(h),-(X-x)*sin(h)-(Z-z)*cos(h),Y+1.18))/scale
 hip=.901-.015*walk*abs(cos(phase*pi))+.002*sin(4*t)
 for s,suf,(f,lift) in zip([-1,1],['.R','.L'],feet):
  v=local(f.x,-1.18,f.y);v.z=.102+lift
  hip=min(hip,v.z+sqrt(max(.37,.806**2-(v.x-.106*s)**2-v.y**2)))
  move('ankle'+suf,v);orient('ankle'+suf,rz(f.z-h-s*.30)@rx(lift*2))
  move('knee'+suf,(s*.15,-.45,.46))
 move('hips',(0,0,hip))
 scan=S(t,2.24,3.02)*(1-S(t,3.39,3.98))
 push=S(t,3.92,4.34)*(1-S(t,4.61,5.23))
 pull=S(t,7.42,8.29)*(1-S(t,10.42,11.05))
 wind=S(t,13.57,14.27)*(1-S(t,14.27,14.63))
 toss=S(t,14.23,14.76)*(1-S(t,14.9,15.49))
 pocket=S(t,15.49,16.18)*(1-S(t,16.37,17.04))
 draw=S(t,16.37,17.04)*(1-S(t,17.04,17.81))
 read=S(t,17.04,17.81)
 hold=1-S(t,14.625,14.82)
 reach=scan+push+pull+toss

 orient('chest',rz(-.09*cos(phase*pi)*walk+.16*(scan-push-pull+toss)-.1*wind)@rx(.04+.115*reach))
 orient('head',rz(-.19*scan+.28*pull+.38*S(t,10.55,11.6)*(1-S(t,11.7,12.84))-.2*pocket-.09*read)@rx(.18*reach+.36*pocket+.29*read+.16*draw+.035*sin(3*t)))
 for s,suf in [(-1,'.R'),(1,'.L')]:
  v=V((s*.285,-.083+s*.185*cos(phase*pi)*walk,hip-.041+.03*walk))
  angle=-.15
  if s>0:
   a=door(t)
   # Wrist follows the handle's rotating arc, stopping a palm length short.
   for weight,dx,dz,dy in [(push,-1.16,9.21,.57),(pull,-1.031,8.765,.54)]:
    X=-2.62+(dx+2.62)*cos(a)+(dz-8.94)*sin(a)
    Z=8.94-(dx+2.62)*sin(a)+(dz-8.94)*cos(a)
    dest=local(X,dy,Z)
    direction=(dest-V((.21,0,hip+.48))).normalized()
    v=v.lerp(dest-direction*.108,weight)
   angle-=(push+pull)*1.43
   twist=-.49-.65*(push+pull)
   pb['hand.L']['grip']=.18+.56*pull
  else:
   v.x-=.027*hold
   v=v.lerp(local(-.48,.585,9.265),scan)
   v=v.lerp(V((-.345,.119,1.046)),wind)
   v=v.lerp(V((-.30,-.492,1.16)),toss)
   v=v.lerp(V((-.151,.042,.949)),pocket)
   v=v.lerp(V((-.327,-.153,1.172)),draw)
   v=v.lerp(V((-.145,-.4,1.24)),read)
   angle=-.1+wind*.36-toss*1.58-.3*draw-2.23*read
   twist=.43+scan*1.09+toss*.77-.32*pocket-.66*draw-1.87*read
   hand=pb['hand.R']
   hand['grip']=.16+.21*hold+.1*(draw+read)
   hand['index']=-.345*hold-.215*(draw+read)
   hand['middle']=-.24*hold-.18*(draw+read)
   hand['thumb']=-.37*hold-.25*(draw+read)
   hand['oppose']=.33*hold+.55*(draw+read)
  move('wrist'+suf,v)
  orient('wrist'+suf,rx(angle)@rz(twist))
  move('elbow'+suf,(s*.44,.25,hip+.08))
 bpy.data.objects['Rowan'].update_tag()
 bpy.context.view_layer.update()
 return [x,z,h,door(t)]
poses=[];roots=[]
for frame in range(457):
 roots.append(pose(frame/24))
 poses.append([np.array(pb[n].matrix@a.data.bones[n].matrix_local.inverted())[:3] for n in bones])
model.update(poses=pack(poses,'<f4'),roots=roots)
for key,n in [('hand','hand.R'),('watch','forearm.L')]:
 b=a.data.bones[n];model[key]=[bones.index(n),list(b.head_local),list(b.tail_local)]
model['feet']=[[bones.index(n),list(a.data.bones[n].head_local),list(a.data.bones[n].tail_local)] for n in ['foot.L','foot.R']]
Path('art/arrival.json').write_text(json.dumps(model,separators=(',',':')))
