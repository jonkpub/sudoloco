"""Add native glTF transform clips to the scene and standalone moving assets."""
import struct,json,math
from pathlib import Path
from motion import *
def export(file):
 raw=Path(file).read_bytes()
 n=struct.unpack_from('<I',raw,12)[0]
 j=json.loads(raw[20:20+n])
 if j.get('animations'):return
 buf=bytearray(raw[28+n:])
 def data(vals,k):
  start=len(buf)
  for v in vals:buf.extend(struct.pack('<'+'f'*k,*v))
  j['bufferViews'].append(dict(buffer=0,byteOffset=start,byteLength=len(buf)-start))
  acc=dict(bufferView=len(j['bufferViews'])-1,componentType=5126,count=len(vals),type='SCALAR' if k==1 else 'VEC'+str(k))
  if k==1:acc.update(min=vals[0],max=vals[-1])
  j['accessors'].append(acc)
  return len(j['accessors'])-1
 timeline=json.load(open('output/tour.json'))
 times=[i/24 for i in range(481)]
 ti=data([[t] for t in times],1)
 clip=dict(name='Rainroom • 20s',channels=[],samplers=[])
 def track(i,path,values,step=False):
  clip['channels'].append(dict(sampler=len(clip['samplers']),target=dict(node=i,path=path)))
  clip['samplers'].append(dict(input=ti,output=data(values,len(values[0])),interpolation='STEP' if step else 'LINEAR'))
 def q(x):return [math.sin(x*.5),0.,0.,math.cos(x*.5)]
 for i,node in enumerate(j['nodes']):
  name=node.get('name','')
  if name in tracks and isinstance(tracks[name][0],list):
   node.pop('matrix',None)
   for path,vals in zip(['translation','rotation','scale'],components(tracks[name])):
    if name=='Koi • 錦鯉' and file.endswith('Koi.glb') and path=='translation':
     vals=[[v[k]-vals[0][k] for k in range(3)] for v in vals]
    node[path]=vals[0]
    if changed(vals):track(i,path,vals,path=='translation' and name.startswith(('Glass drop','car:')))
   continue
  if name not in ['Swift','Display hinge','Reflected MacBook'] and not name.startswith(('Rain_','Wing_','car:')):continue
  m=node.pop('matrix',None)
  if m:node['translation']=m[12:15]
  if name.startswith('car:'):
   v=float(name.split(':')[1]);x,y,z=node['translation']
   if v<0:node['rotation']=[0,1,0,0]
   track(i,'translation',[[(x+trip(t)*v+24)%48-24,y,z] for t in times],True)
  if name.startswith('Rain_'):
   _,l,h=name.split('_');l=int(l);h=int(h)
   shifts=[(t*(10.8+l*1.17)+l*.41)%8 for t in times]
   track(i,'translation',[[-r*.36,8*h-20-r,0] for r in shifts],True)
  if name.startswith('Wing_'):
   track(i,'rotation',[q(int(name[5:])*math.sin(t*31)*.67) for t in times])
  if name=='Swift':
   track(i,'translation',[[r*4.2,1.82+.3*math.cos(2*r)+.28*r,-7+math.sin(r)] for r in [t%14-3.4 for t in times]],True)
  if name=='Reflected MacBook':
   node['rotation']=q(1.69-math.pi/2)
   track(i,'rotation',[q(-v[5]-math.pi/2) for v in timeline])
  if name=='Display hinge':
   node['rotation']=q(-1.69)
   track(i,'rotation',[q(v[5]) for v in timeline])
 if file.endswith('Rainroom.glb'):
  j['cameras']=[dict(name='Desk',type='perspective',perspective=dict(yfov=math.radians(42),znear=.012,zfar=220,aspectRatio=4/3))]
  j['scenes'][0]['nodes'].append(len(j['nodes']))
  j['nodes'].append(dict(camera=0,translation=[0,1.48,4.95],rotation=q(-.113),name='Desk view'))
 j['animations']=[clip]
 j['buffers'][0]['byteLength']=len(buf)
 desc=json.dumps(j,separators=(',',':')).encode()
 desc+=b' '*(-len(desc)%4)
 Path(file).write_bytes(struct.pack('<4sIII4s',b'glTF',2,len(desc)+len(buf)+28,len(desc),b'JSON')+desc+struct.pack('<I4s',len(buf),b'BIN\0')+buf)
 print(file,len(clip['channels']))
for f in ['Rainroom','assets/Street','assets/Laptop','assets/Tequila','assets/Koi','assets/Skyline']:export('deliverables/'+f+'.glb')
