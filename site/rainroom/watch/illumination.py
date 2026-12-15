import bpy
from pathlib import Path
def install(root):
 for prop in ['Dark room','Illuminator']:
  root[prop]=0.0
  root.id_properties_ui(prop).update(min=0,max=1)
 def driven(socket,expr):
  d=socket.driver_add('default_value').driver
  for name,prop in [('night','Dark room'),('lamp','Illuminator')]:
   v=d.variables.new();v.name=name;v.type='SINGLE_PROP';v.targets[0].id=root;v.targets[0].data_path='["'+prop+'"]'
  d.expression=expr
 screen=bpy.data.objects['Screen_Watch']
 for m in bpy.data.materials:
  if not m.use_nodes:continue
  for n in m.node_tree.nodes:
   if n.type=='EMISSION':driven(n.inputs['Strength'],'1-0.944*night')
 t=screen.active_material.node_tree
 emit=next(n for n in t.nodes if n.type=='EMISSION')
 emit.inputs['Strength'].driver_remove('default_value')
 driven(emit.inputs['Strength'],'(1-0.944*night)*(1-lamp)+1.0*lamp')
 img=t.nodes.new('ShaderNodeTexImage');img.image=bpy.data.images.load(str(Path('output/lcd_on.png').resolve()))
 img.label='Illuminator'
 uv=t.nodes.new('ShaderNodeTexCoord');flip=t.nodes.new('ShaderNodeVectorMath');flip.operation='MULTIPLY_ADD'
 flip.inputs[1].default_value=(1,-1,1);flip.inputs[2].default_value=(0,1,0)
 t.links.new(uv.outputs['UV'],flip.inputs[0]);t.links.new(flip.outputs[0],img.inputs[0])
 mix=t.nodes.new('ShaderNodeMixRGB')
 t.links.new(emit.inputs[0].links[0].from_socket,mix.inputs[1])
 t.links.new(img.outputs[0],mix.inputs[2]);t.links.new(mix.outputs[0],emit.inputs[0])
 driven(mix.inputs[0],'lamp')
 # A thin spill layer sits directly above the crystal and follows the watch.
 halo=screen.copy();halo.name='Afterglow';halo.data=screen.data.copy()
 root.users_collection[0].objects.link(halo)
 halo.location.z+=.10;halo.scale.x*=46/22.35;halo.scale.z*=36/12.96
 m=bpy.data.materials.new('Crystal spill');m.use_nodes=True;halo.data.materials.clear();halo.data.materials.append(m)
 t=m.node_tree;t.nodes.clear()
 def node(kind):return t.nodes.new('ShaderNode'+kind)
 img=node('TexImage');img.image=bpy.data.images.load(str(Path('output/spill.png').resolve()))
 e=node('Emission');a=node('Math');a.operation='MULTIPLY';driven(a.inputs[1],'lamp*(0.32+0.68*night)')
 mix=node('MixShader');tr=node('BsdfTransparent');out=node('OutputMaterial')
 for src,dst in [(img.outputs[0],e.inputs[0]),(img.outputs[1],a.inputs[0]),(a.outputs[0],mix.inputs[0]),(tr.outputs[0],mix.inputs[1]),(e.outputs[0],mix.inputs[2]),(mix.outputs[0],out.inputs[0])]:t.links.new(src,dst)
 halo.visible_shadow=False
