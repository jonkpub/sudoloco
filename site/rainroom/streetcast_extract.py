"""Build the pedestrian LODs from Street-Motion-14.zip using Blender's Python.
uv run --no-project --python 3.11 --with bpy==4.5.4 python streetcast_extract.py
"""
from pathlib import Path
import bpy
from mathutils import Matrix, Vector
from base64 import b64encode
from zipfile import ZipFile
import numpy as np, subprocess, json, sys

cache=Path(subprocess.check_output(['dev-storage','path','temporary','--checkout','.'],text=True).strip())/'streetcast'
cache.mkdir(exist_ok=True,parents=True)
scale=.475
# Three.js +X along the sidewalk, +Y up, +Z on the carrier's right.
to_street=Matrix(((0,-scale,0,0),(0,0,scale,0),(-scale,0,0,0),(0,0,0,1)))
coats=[0,0x29394b,0x354459,0xc28536,0xc86c38,0x635244,0x563c47,0xa44942,0x394e59,0x83715f,0xede4d5,0x23232d,0x525165,0x353740,0x494651]
colors={'ink':0x111220,'seam':0x262631,'skin':0xe1c7a8,'sole':0xa49787,'denim':0x2a3041,'leather':0x372e2d,'knit':0xb88a3d,'Rose':0xaf3544,'pink':0xaa3665,'Lime':0x798a4c,'Oro':0xf5be54}
def pigment(o,m,id):
    if o.name.startswith('Ribbed hard hat') and m!='ink':return 0xfab33f
    if o.name.startswith(('Tailored uniform','Patrol cap','Noir • pinstripe','Noir • dinner','Ribbed hard hat')) and m=='ink':
        base=0xfab33f if o.name.startswith('Ribbed hard hat') else coats[id]
        return ((base & 0xfcfcfc)>>1)+((base & 0xfcfcfc)>>2)
    if m in colors:return colors[m]
    if o.name.startswith(('Sneaker','Sclera')):return 0xd6d3c8
    if m=='white' and o.name.startswith('Noir'):return 0xb4ad9e if id==12 else 0x40404a
    return coats[id]

def reduce_mesh(arm,bones,id):
    pts=[];rgb=[];weights=[];tris=[];start=0
    for o in bpy.context.scene.objects:
        if o.type!='MESH' or o.hide_render:continue
        if o.name.startswith(('Creases','Drape','Nail','Cuff rib','Sneaker • stitches','Freckle','Hem rib','Topstitch','Noir • holstered')):continue
        data=o.data
        local=arm.matrix_world.inverted()@o.matrix_world
        v=np.empty((len(data.vertices),3),'f')
        data.vertices.foreach_get('co',v.ravel())
        v=v@np.array(local.to_3x3()).T+np.array(local.translation)
        data.calc_loop_triangles()
        tri=np.empty((len(data.loop_triangles),3),'i')
        mi=np.empty(len(tri),'i')
        data.loop_triangles.foreach_get('vertices',tri.ravel())
        data.loop_triangles.foreach_get('material_index',mi)
        # Merge nearby points per part, then split colour boundaries.
        grid=.028 if len(v)>800 or o.name.startswith(('Denim','Sneaker')) else .023
        if o.name.startswith(('Portrait','Hair','Patrol','Noir • felt','Noir • tilted','Ribbed hard hat','Noir • eight-panel')):grid=.018
        if o.name.startswith(('Optical','Iris','Lid','Brow','Lip','Sclera')):grid=.008
        x,y,z=np.rint(v/grid).astype('i').T
        cells,rep,inv=np.unique((z*1024+y)*1024+x,return_index=True,return_inverse=True)
        xyz=np.column_stack([np.bincount(inv,weights=c) for c in v.T])/np.bincount(inv)[:,None]
        tri=inv[tri]
        use=(tri[:,0]!=tri[:,1])&(tri[:,0]!=tri[:,2])&(tri[:,1]!=tri[:,2])
        tri=tri[use];mi=mi[use]
        if not len(tri):continue
        # Keep a single shell where cloth trim would occupy the same triangle.
        key=np.sort(tri,axis=1).astype(np.int64)
        _,use=np.unique((key[:,0]*65536+key[:,1])*65536+key[:,2],return_index=True)
        tri=tri[use];mi=mi[use]
        groups={}
        for g in o.vertex_groups:
            b=g.name
            if b not in bones:b='hand.'+b[-1]
            if b in bones:groups[g.index]=bones.index(b)
        for slot in np.unique(mi):
            ids,idx=np.unique(tri[mi==slot].ravel(),return_inverse=True)
            c=pigment(o,data.materials[slot].name,id)
            rgb.extend([(c>>16,(c>>8)&255,c&255)]*len(ids))
            pts.append(xyz[ids]);tris.append(idx+start);start+=len(ids)
            for j in rep[ids]:
                attached={}
                for g in data.vertices[int(j)].groups:
                    if g.group in groups:
                        k=groups[g.group];attached[k]=attached.get(k,0)+g.weight
                pairs=sorted([(v,k) for k,v in attached.items() if v>0],reverse=True)
                if not pairs:pairs=[(1,bones.index('chest'))]
                a,w=pairs[0];b,v=pairs[1] if len(pairs)>1 else (0,w)
                weights.append((w,v,round(255*a/(a+b))))
    assert start<65536
    return np.vstack(pts),np.array(weights,'u1'),np.array(rgb,'u1'),np.concatenate(tris).astype('<u2')

def packed(array):
    return b64encode(array.tobytes()).decode('ascii')
def quant(a):
    assert abs(a).max()<3.999
    return packed(np.rint(a*8192).astype('<i2'))
def build(path,id):
    bpy.ops.wm.open_mainfile(filepath=str(path),load_ui=False,use_scripts=False)
    scene=bpy.context.scene
    arm=next(o for o in scene.objects if o.type=='ARMATURE')
    for o in scene.objects:
        if o.type=='MESH':o.hide_viewport=True
        for m in o.modifiers:
            if m.type in ('CLOTH','SUBSURF'):m.show_viewport=False
    bones=[b.name for b in arm.data.bones if b.use_deform and b.name.count('.')<2]
    bind=[arm.data.bones[n].matrix_local.inverted() for n in bones]
    pos,weights,rgb,idx=reduce_mesh(arm,bones,id)
    world=to_street@arm.matrix_world
    def frame(f):
        scene.frame_set(int(f),subframe=f-int(f))
        p=arm.pose.bones
        if id in (5,6,9,10,13):
            # Carry the umbrella by the right wrist. Use the rig's own elbow IK.
            wrist=p['wrist.R']
            m=Matrix.Rotation(-3.23,4,'X')
            m.translation=p['chest'].head+Vector((-.241,-.272,.036))
            wrist.matrix=m
            p['hand.R']['grip']=.83
            bpy.context.view_layer.update()
        return p
    def stride(action):
        clip=bpy.data.actions[action+' Travel'];arm.animation_data.action=clip
        u=(world@frame(1)['hips'].head).x
        return round((world@frame(clip.frame_range[1])['hips'].head).x-u,5)
    model=dict(name=path.stem[3:].split(' - ')[0],joints=len(bones),stride=stride('Walk'),jogStride=stride('Jog'),
               xyz=quant(pos),weight=packed(weights),rgb=packed(rgb),idx=packed(idx))
    for kind,samples in [('Walk',16),('Jog',14),('Idle',10)]:
        clip=bpy.data.actions[kind];arm.animation_data.action=clip
        matrices=[];grips=[]
        for i in range(samples):
            p=frame(1+(clip.frame_range[1]-1)*i/samples)
            matrices.append([np.array(world@p[n].matrix@inv)[:3] for n,inv in zip(bones,bind)])
            grips.append(world@p['hand.R'].head.lerp(p['hand.R'].tail,.82))
        model[kind.lower()]=[samples,quant(np.array(matrices)),quant(np.array(grips))]
    print(id,model['name'],len(pos),len(idx)//3,model['stride'],model['jogStride'],grips[0],flush=True)
    return model

if __name__=='__main__':
    with ZipFile(sys.argv[1] if len(sys.argv)>1 else '../ink-man/Street-Motion-14.zip') as archive:
        names=sorted(n for n in archive.namelist() if n.startswith('Street-Motion/Rigs/') and n.endswith('.blend'))
        assert len(names)==14
        actors={}
        for n in names:
            id=int(Path(n).stem[:2])
            path=cache/Path(n).name
            path.write_bytes(archive.read(n))
            actors[id]=build(path,id)
            (cache/f'actor-{id}.json').write_text(json.dumps(actors[id]))
    Path('art/streetcast.json').write_text(json.dumps(actors,separators=(',',':')))
