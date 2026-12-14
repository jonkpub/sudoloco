#!/bin/bash
set -eu
export JOBS=4
pids=()
for idx in 0 1 2 3; do
  SLOT=$idx node film/render.mjs "$@" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
ffmpeg -y -v error -f concat -safe 0 -i target/shots.txt -i target/mix.wav -c:v libx264 -preset fast -b:v 1470k -maxrate 1620k -bufsize 3000k -pix_fmt yuv420p -c:a aac -b:a 128k -movflags faststart public/noir.mp4
