def transmission(objects):
    from loft import bake,interference
    frames=bake(objects)
    # In Cycles the imported unlit texture feeds a transparent mix.
    tree=objects['Beacon • cobalt'].active_material.node_tree
    texture=next(n for n in tree.nodes if n.type=='TEX_IMAGE')
    alpha=texture.outputs['Alpha']
    links=[link.to_socket for link in alpha.links]
    assert links, 'Cobalt mask lost its transparency'
    gate=tree.nodes.new('ShaderNodeMath')
    gate.operation='MULTIPLY'
    gate.label='Blue after cheek contact'
    tree.links.new(alpha,gate.inputs[0])
    for target in links:
        tree.links.new(gate.outputs[0],target)
    for f,pose in enumerate(frames):
        gate.inputs[1].default_value=pose['blue']
        gate.inputs[1].keyframe_insert(data_path='default_value',frame=f+1)

    # The beard and both moustache wings share a single fibre material.
    hair=objects['Beacon • beard'].active_material.node_tree
    color=hair.nodes['Emission'].inputs[0]
    texture=next(n for n in hair.nodes if n.type=='TEX_IMAGE')
    dye=hair.nodes.new('ShaderNodeMixRGB')
    dye.blend_type='MULTIPLY'
    dye.inputs[0].default_value=1
    hair.links.new(texture.outputs['Color'],dye.inputs[1])
    hair.links.new(dye.outputs[0],color)
    hair.nodes['Emission'].inputs[1].default_value=1.8
    for i,pose in enumerate(frames):
        u=pose['blue']
        dye.inputs[2].default_value=(1-.979*u,.133+.204*u,.25+.75*u,1)
        dye.inputs[2].keyframe_insert(data_path='default_value',frame=i+1)

    for name in ('near forearm','near digit 0'):
        tree=objects['Beacon • '+name].active_material.node_tree
        normal=tree.nodes.new('ShaderNodeLayerWeight')
        glow=tree.nodes.new('ShaderNodeValToRGB')
        glow.color_ramp.elements[0].position=.46
        glow.color_ramp.elements[0].color=(.86,.032,.098,1)
        glow.color_ramp.elements[1].position=.79
        glow.color_ramp.elements[1].color=(2,1.35,1.23,1)
        tree.links.new(normal.outputs['Facing'],glow.inputs[0])
        tree.links.new(glow.outputs[0],tree.nodes['Emission'].inputs[0])

    for name in ('near forearm','near digit 0','contours','chest','cobalt'):
        interference(objects['Beacon • '+name].active_material.node_tree,frames)

    # A straight transmission ray can see the city but skips the remaining
    # figure. This gives Cycles the same one-surface rule as the WebGL pass.
    import bpy
    scene=bpy.context.scene
    scene.cycles.max_bounces=1
    scene.cycles.transmission_bounces=1
    def mask_children(obj):
        obj.visible_transmission=False
        for child in obj.children:
            mask_children(child)
    mask_children(objects['Beacon • figure'])
    for name in ('near forearm','near digit 0'):
        tree=objects['Beacon • '+name].active_material.node_tree
        # Continue the camera ray just behind the projection. No refraction
        # or secondary lighting should be added to the skyline.
        new=tree.nodes.new
        link=tree.links.new
        geo=new('ShaderNodeNewGeometry')
        def vector(mode,a,b):
            op=new('ShaderNodeVectorMath')
            op.operation=mode
            link(a,op.inputs[0])
            if isinstance(b,tuple):op.inputs[1].default_value=b
            else:link(b,op.inputs[1])
            return op.outputs['Value' if mode=='DOT_PRODUCT' else 'Vector']
        forward=(.637,-.771,0)
        delta=vector('SUBTRACT',geo.outputs['Position'],(-10.02,12.9,0))
        dist=vector('DOT_PRODUCT',delta,forward)
        angle=vector('DOT_PRODUCT',geo.outputs['Incoming'],forward)
        ratio=new('ShaderNodeMath')
        ratio.operation='DIVIDE'
        link(dist,ratio.inputs[0])
        link(angle,ratio.inputs[1])
        advance=new('ShaderNodeVectorMath')
        advance.operation='SCALE'
        link(geo.outputs['Incoming'],advance.inputs[0])
        link(ratio.outputs[0],advance.inputs['Scale'])
        origin=vector('SUBTRACT',geo.outputs['Position'],advance.outputs[0])
        ref=new('ShaderNodeBsdfRayPortal')
        link(origin,ref.inputs['Position'])
        ref.inputs['Color'].default_value=(.55,.55,.55,1)
        emit=tree.nodes['Emission']
        emit.inputs['Strength'].default_value=.45
        combine=tree.nodes.new('ShaderNodeAddShader')
        tree.links.new(emit.outputs[0],combine.inputs[0])
        tree.links.new(ref.outputs[0],combine.inputs[1])
        out=next(n for n in tree.nodes if n.type=='OUTPUT_MATERIAL')
        tree.links.new(combine.outputs[0],out.inputs['Surface'])
