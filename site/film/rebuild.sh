#!/bin/bash
# Run from site/ after setting VOICE_MODELS and installing Python dependencies.
set -eu
mkdir -p target/demo
python3 film/voice.py
python3 film/mix.py
ffmpeg -y -v error -i public/setup.mp4 -vf fps=24 -q:v 3 target/demo/%03d.jpg
bash film/render.sh
