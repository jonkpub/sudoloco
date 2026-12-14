#!/bin/bash
set -eu
export PATH="$PWD/node_modules/.bin:$PATH"
cf deploy --dry-run
node --input-type=module <<'JS'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const dir='.cloudflare/output/v1/workers/default/'
const config=JSON.parse(fs.readFileSync(dir+'worker.config.json'))
assert.equal(config.name,'sudoloco-noir-review')
assert.equal(config.workersDev,true)
assert(!config.domains?.length && !config.triggers?.length)
assert(fs.statSync(dir+'assets/noir.mp4').size>1e6)
for (const file of ['favicon.ico','favicon-32x32.png','apple-touch-icon.png','icon-192x192.png']) {
  assert(fs.readFileSync(dir+'assets/'+file).equals(fs.readFileSync('../assets/icons/web_pwa/'+file)), 'Wrong app asset '+file)
}
for (const file of ['index.html','after-hours.html','docs.html','manual.js','reader_bg.wasm','story.js','home.js','home.css','workstation.svg','activity.png','missions.css','linux/x-demo.sh','night.js','night.m4a','soma.json','chapters.html','setup.mp4','night.vtt','desk.css','linux/desktop.js','linux/desktop.html','linux/TinyCore-11.0.iso']) {
  const asset='assets/'+file
  assert(fs.readFileSync(dir+asset).equals(fs.readFileSync('dist/'+file)), 'Missing or changed '+file)
}
JS
if [[ "${1:-}" == "--publish" ]]; then
  cf deploy --prebuilt
fi
