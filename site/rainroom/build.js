import {build} from 'esbuild'
import fs from 'node:fs'
const src=await build({entryPoints:['main.js'],bundle:true,write:false,minify:true,loader:{'.png':'dataurl','.webp':'dataurl'},legalComments:'inline'})
fs.writeFileSync('Rainroom.html',fs.readFileSync('shell.html','utf8').replace('/*BUNDLE*/',()=>src.outputFiles[0].text.replaceAll('</script','<\\/script')))
