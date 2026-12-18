import json,struct,math
from pathlib import Path
d=Path('deliverables/Rowan')
with (d/'Rainroom-Rowan.glb').open('rb') as f:
 n=struct.unpack('<5I',f.read(20))[3]
 g=json.loads(f.read(n))
objects={node.get('name'):node for node in g['nodes']}
for logo in ['Beacon • contours','OpenAI • pearl','Google • neon','anthropics • neon',*['anomoly circuit '+str(i) for i in range(7)],'SpaceXAI wordmark']:
 node=objects[logo]
 mesh=g['meshes'][node['mesh']]
 mat=g['materials'][mesh['primitives'][0]['material']]
 assert 'baseColorTexture' in mat['pbrMetallicRoughness']
 print(logo,'ok')
