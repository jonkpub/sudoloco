from pathlib import Path
import json,gzip,base64
d=Path('output/sidepane/rowan')
data={p.name:base64.b64encode(gzip.compress(p.read_bytes(),compresslevel=3)).decode() for p in d.iterdir() if p.name in ['wrist.json','motion.bin','rig.bin','rig.json']}
source=(d/'scene.js').read_text()
page=(d/'index.html').read_text()
script="""const localData=DATA;
const localFetch=async n=>{
 const bytes=Uint8Array.from(atob(localData[n]),c=>c.charCodeAt(0))
 delete localData[n]
 return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')))
}
""".replace('DATA',json.dumps(data))
src=script+';(function(fetch){'+source+'})(localFetch)'
start=page.index('<script src=')
end=page.index('</script>',start)
Path('deliverables/Rowan/Preview.html').write_text(page[:start]+'<script>'+src.replace('</script','<\\/script')+page[end:])
