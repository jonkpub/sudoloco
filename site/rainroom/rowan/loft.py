import json
import numpy as np

def bake(objects):
    frames=json.load(open('output/beacon.json'))
    for name in frames[0]['shapes']:
        obj=objects[name]
        mesh=obj.data
        count=len(frames[0]['shapes'][name])//3
        sides=14 if 'digit' in name else 32 if ('forearm' in name or 'mantle' in name) else 0
        def coordinates(i):
            a=np.asarray(frames[i]['shapes'][name],dtype=np.float32).reshape(-1,3)
            return np.stack((a[:,0],-a[:,2],a[:,1]),axis=1)
        faces=[]
        if sides:
            for a in range(count-sides):
                b=a+1 if (a+1)%sides else a+1-sides
                faces.extend([(a,b,a+sides),(b,b+sides,a+sides)])
        else:
            for a in range(0,count,2):
                if a%50!=48:faces.extend([(a,a+1,a+2),(a+1,a+3,a+2)])
        mesh.clear_geometry()
        mesh.from_pydata(coordinates(0).tolist(),[],faces)
        mesh.update()
        for poly in mesh.polygons:poly.use_smooth=True
        obj.shape_key_add(name='Basis',from_mix=False)
        keys=mesh.shape_keys
        keys.use_relative=False
        step=3 if sides else 1
        for i in range(step,len(frames),step):
            k=obj.shape_key_add(name=f'Pose {i+1}',from_mix=False)
            k.interpolation='KEY_LINEAR'
            k.data.foreach_set('co',coordinates(i).ravel())
        for i in (0,len(frames)-1):
            keys.eval_time=i/step*10
            keys.keyframe_insert(data_path='eval_time',frame=i+1)
        for f in keys.animation_data.action.fcurves:
            for k in f.keyframe_points:k.interpolation='LINEAR'
    return frames

def interference(tree,frames):
    # Localize each tint to a narrow patch in projector space.
    new=tree.nodes.new
    link=tree.links.new
    pos=new('ShaderNodeNewGeometry').outputs['Position']
    delta=new('ShaderNodeVectorMath')
    delta.operation='SUBTRACT'
    link(pos,delta.inputs[0])
    stretch=new('ShaderNodeVectorMath')
    stretch.operation='MULTIPLY'
    stretch.inputs[1].default_value=(.77,.77,4.6)
    link(delta.outputs[0],stretch.inputs[0])
    length=new('ShaderNodeVectorMath')
    length.operation='LENGTH'
    link(stretch.outputs[0],length.inputs[0])
    mask=new('ShaderNodeMath')
    mask.operation='LESS_THAN'
    mask.inputs[1].default_value=1.0
    link(length.outputs['Value'],mask.inputs[0])
    mix=new('ShaderNodeMixRGB')
    link(mask.outputs[0],mix.inputs[0])
    source=tree.nodes['Emission'].inputs[0]
    if source.links:link(source.links[0].from_socket,mix.inputs[1])
    else:mix.inputs[1].default_value=source.default_value
    link(mix.outputs[0],source)
    last=None
    for i,f in enumerate(frames):
        x,y,on,_=f['tear']
        value=(x,y) if on else (0,90)
        if last==value:continue
        last=value
        delta.inputs[1].default_value=(-9+.771*x,11.67+.637*x,y)
        mix.inputs[2].default_value=(*f['tint'],1)
        for socket in [delta.inputs[1],mix.inputs[2]]:
            socket.keyframe_insert(data_path='default_value',frame=i+1)
    for fc in tree.animation_data.action.fcurves:
        for key in fc.keyframe_points:key.interpolation='CONSTANT'
