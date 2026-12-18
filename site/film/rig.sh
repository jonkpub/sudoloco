#!/bin/bash
# All work happens in a fresh, uniquely named Baku session.
set -eu
mkdir -p target
session="sudoloco-$$"
ba --session "$session" session.reset --width 1280 --height 720 --fps 24
trap 'ba --session "$session" session.shutdown' EXIT
ba --session "$session" script --root "$PWD" - < bottle.baku.js
mv bottle.glb public/bottle.glb
ba --session "$session" script --root "$PWD" - < film/rig.baku.js > target/rig.json
ba --session "$session" session.save --path "$PWD/target/puppet.blend"
node -e "const p=require('./target/rig.json').result;if(p.length!==97)throw Error('Incomplete action');require('fs').writeFileSync('film/poses.json',JSON.stringify(p))"
