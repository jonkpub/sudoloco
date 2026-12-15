#!/bin/sh
set -eu
# Run in the rainroom project root with the supplied wardrobe archive.
run_blender(){
 uv run --no-project --python 3.11 --with bpy==4.5.4 python "$@"
}
mkdir -p output/night/deliverables/Chair output/night/output
unzip -p "${1:-../ink-man/Rowan-Swag.zip}" '*/Rowan-Desk-Swag.blend' >output/Rowan-Desk-Swag.blend
node build.js
node rowan/build.js
node rowan/base.js
cp output/tracks.json output/tour.json output/night/output/
cp deliverables/device_controls.py output/night/deliverables/
cp deliverables/Chair/seat_character.py output/night/deliverables/Chair/
(cd output/night && run_blender ../../finish.py)
run_blender rowan/character.py
run_blender rowan_extract.py
run_blender rowan/room.py
run_blender rowan/verify.py
python3 rowan/package.py
# Requires the sidepane preview server on port 52928.
node rowan/portable.js
node rowan/routes-test.js
node rowan/street-test.js
node rowan/street-clip.js
node rowan/creature.js
sh rowan/shoggoth-film.sh
node rowan/clip.js
ffmpeg -loglevel error -framerate 24 -i output/rowframes/%04d.jpg -frames:v 576 -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart -y deliverables/Rowan/Rowan.mp4
ffmpeg -loglevel error -ss 12 -i deliverables/Rowan/Rowan.mp4 -t 3 -c:v libx264 -pix_fmt yuv420p -movflags +faststart -y deliverables/Rowan/Ruin.mp4
node rowan/giant-clip.js --laugh
ffmpeg -loglevel error -framerate 24 -i output/laughframes/%04d.jpg -frames:v 192 -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart -y deliverables/Rowan/Laugh.mp4
node rowan/giant-clip.js
ffmpeg -loglevel error -framerate 24 -i output/giantframes/%04d.jpg -frames:v 432 -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart -y deliverables/Rowan/Giant.mp4
node rowan/giant-clip.js --face
ffmpeg -loglevel error -framerate 24 -i output/faceframes/%04d.jpg -frames:v 432 -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart -y deliverables/Rowan/Face.mp4
(cd deliverables && zip -qr ../Rainroom-Rowan.zip Rowan -x '*.small.png' '*.DS_Store')
