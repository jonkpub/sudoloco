#!/bin/sh
set -eu
mkdir -p output deliverables/assets
node build.js
node check.js export >output/latest-export.log
node check.js movie >output/latest-movie.log
for frame_dir in frames output/detail output/keys; do
  name=Rainroom
  if test "$frame_dir" = output/detail; then name=Projection; fi
  if test "$frame_dir" = output/keys; then name=Typing; fi
  ffmpeg -hide_banner -loglevel error -framerate 24 -i "$frame_dir/%04d.jpg" -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart -y "deliverables/$name.mp4"
done
