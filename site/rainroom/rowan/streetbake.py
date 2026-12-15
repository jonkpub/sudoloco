"""Bake compact absolute pose libraries for the Street Motion crowd."""
from base64 import b64decode
from pathlib import Path
import json
import numpy as np

def binary(raw,kind):
    return np.frombuffer(b64decode(raw),dtype=kind)

def poses(model):
    xyz=binary(model['xyz'],'<i2').reshape(-1,3).astype('f')/8192
    weights=binary(model['weight'],'u1').reshape(-1,3)
    w=weights[:,2:3].astype('f')/255
    xyz=np.column_stack((xyz,np.ones(len(xyz),'f')))
    clips=[]
    for kind in ['walk','jog','idle']:
        count,data,_=model[kind]
        transforms=binary(data,'<i2').reshape(count,model['joints'],3,4).astype('f')/8192
        points=[]
        for matrix in transforms:
            a=np.einsum('ijk,ik->ij',matrix[weights[:,0]],xyz)
            b=np.einsum('ijk,ik->ij',matrix[weights[:,1]],xyz)
            v=w*a+(1-w)*b
            points.append(np.stack([v[:,0],-v[:,2],v[:,1]],axis=1))
        clips.append(points)
    return clips

def bake_cast(objects):
    models=json.loads(Path('art/streetcast.json').read_text())
    frames=json.loads(Path('output/street-phases.json').read_text())
    assert frames and frames[0]
    for name in frames[0]:
        model=models[str(frames[0][name][0])]
        obj=objects[name]
        mesh=obj.data
        samples=poses(model)
        triangles=binary(model['idx'],'<u2').reshape(-1,3)
        assert len(mesh.vertices)==len(samples[0][0]),name
        # glTF's Blender importer may reorder the position stream. Recreate the
        # indexed surface so all pose samples share the source vertex order.
        mesh.clear_geometry()
        mesh.from_pydata(samples[2][0].tolist(),[],triangles.tolist())
        mesh.update()
        normal=np.zeros_like(samples[2][0])
        p=samples[2][0]
        a,b,c=p[triangles].transpose(1,0,2)
        face=np.cross(b-a,c-a)
        for idx in triangles.T:np.add.at(normal,idx,face)
        normal/=np.maximum(np.linalg.norm(normal,axis=1,keepdims=True),1e-12)
        ink=binary(model['rgb'],'u1').reshape(-1,3).astype('f')/255
        ink=np.where(ink<.04045,ink/12.92,((ink+.055)/1.055)**2.4)
        ink*=.735+.26*normal[:,2:3]+.075*normal[:,1:2]
        attr=mesh.color_attributes.get('Color')
        if attr is None:attr=mesh.color_attributes.new('Color','FLOAT_COLOR','POINT')
        if attr.domain=='CORNER':ink=ink[[loop.vertex_index for loop in mesh.loops]]
        attr.data.foreach_set('color',np.column_stack([ink,np.ones(len(ink),'f')]).ravel())
        mesh.color_attributes.active_color=attr
        mat=obj.active_material
        for n in mat.node_tree.nodes:
            if n.type=='VERTEX_COLOR':n.layer_name=attr.name
        obj.shape_key_add(name='Basis',from_mix=False)
        keys=mesh.shape_keys
        keys.use_relative=False
        offsets={}
        for kind in sorted({f[name][2] for f in frames}):
            cycle=samples[kind]
            offsets[kind]=len(keys.key_blocks)
            for i,sample in enumerate(cycle+cycle[:1]):
                key=obj.shape_key_add(name=f"{('Walk','Jog','Idle')[kind]} {i:02d}",from_mix=False)
                key.interpolation='KEY_LINEAR'
                key.data.foreach_set('co',sample.ravel())
        for i,frame in enumerate(frames):
            _,phase,kind=frame[name]
            keys.eval_time=10*(offsets[kind]+phase*len(samples[kind]))
            keys.keyframe_insert(data_path='eval_time',frame=i+1)
        for fc in keys.animation_data.action.fcurves:
            for point in fc.keyframe_points:point.interpolation='LINEAR'
    print('Street actors baked',len(frames[0]),'frames',len(frames))
