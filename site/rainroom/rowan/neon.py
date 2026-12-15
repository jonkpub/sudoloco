def unmodulated_tubes(objects):
 # The importer's static color multiplier captures a dark instant at t=0.
 # Animate only emission strength, using the full tube color at every frame.
 for i in range(7):
  tree=objects['anomoly circuit '+str(i)].active_material.node_tree
  source=next(n for n in tree.nodes if n.type=='TEX_IMAGE')
  tree.links.new(source.outputs['Color'],tree.nodes['Emission'].inputs['Color'])
