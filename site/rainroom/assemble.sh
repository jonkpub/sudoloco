#!/bin/sh
set -eu
run_blender(){
 uv run --no-project --python 3.11 --with bpy==4.5.4 python "$@"
}
run_blender finish.py >output/blend.log 2>&1
python3 portable.py
run_blender validate_assets.py >output/assets.log 2>&1
run_blender verify.py >output/verify.log 2>&1
