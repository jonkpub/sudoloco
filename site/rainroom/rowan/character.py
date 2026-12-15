exec(open('rowan/prepare.py').read())
from pathlib import Path
coll=bpy.data.collections.new('Rowan • performance')
s.collection.children.link(coll)
for obj in [arm]+objs:
 coll.objects.link(obj)
 for c in tuple(obj.users_collection):
  if c!=coll:c.objects.unlink(obj)
def rgb(hex):
 return tuple(((int(hex[i:i+2],16)/255+.055)/1.055)**2.4 for i in (0,2,4))+(1.,)
palette=dict(cloth='f7f0de',coat='e1d7c4',denim='babbb8',skin='ffefd9',nail='fff6e8',leather='eee6d7',sole='cebea6',knit='dbcdb6',white='fffdf5',ink='121114',seam='453e36')
for key,col in palette.items():
 m=bpy.data.materials[key];t=m.node_tree
 e=t.nodes.new('ShaderNodeEmission');e.inputs[0].default_value=rgb(col)
 t.links.new(e.outputs[0],t.nodes.get('Material Output').inputs[0])
outline=bpy.data.materials.new('Contour • Rowan');outline.use_nodes=True
t=outline.node_tree
node=lambda k:t.nodes.new('ShaderNode'+k)
e=node('Emission');e.inputs[0].default_value=rgb('151313')
mix=node('MixShader')
t.links.new(node('NewGeometry').outputs['Backfacing'],mix.inputs[0])
t.links.new(e.outputs[0],mix.inputs[2]);t.links.new(node('BsdfTransparent').outputs[0],mix.inputs[1])
t.links.new(mix.outputs[0],t.nodes.get('Material Output').inputs[0])
for o in objs:
 if o.active_material.name in ['ink','seam'] or o.name.startswith(('Nails','Catchlight','Sclera')):continue
 edge=o.copy();edge.name='Ink | '+o.name
 coll.objects.link(edge)
 for slot in edge.material_slots:
  slot.link='OBJECT';slot.material=outline
 m=edge.modifiers.new('Contour','DISPLACE');m.mid_level=0;m.direction='NORMAL';m.strength=.00105 if o.name.startswith(('Hand','Nasal','Nose','Chin','Ala','Auricle')) else .00215
with bpy.data.libraries.load(str(Path('deliverables/Watch/Casio.blend').resolve())) as (a,b):
 b.collections=[n for n in a.collections if 'Casio' in n]
coll.children.link(b.collections[0])
w=bpy.data.objects['WristMount']
w.parent=arm;w.parent_type='BONE';w.parent_bone='forearm.L'
w.matrix_parent_inverse=Matrix.Identity(4)
w.matrix_basis=(fore.matrix@Matrix.Translation((0,fore.length,0))).inverted()@watchMatrix
bpy.context.view_layer.update()
assert (w.matrix_world.translation-watchMatrix.translation).length<.0001
bpy.data.libraries.write(str(Path('output/Character.blend').resolve()),{coll},compress=True)
