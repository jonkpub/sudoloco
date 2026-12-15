# Rainroom source

The finished files are in deliverables. See deliverables/README.md for scene controls.

This repository uses Three.js as an offline procedural modeling and preview renderer. The generated HTML is an intermediate for headless rendering. It is not needed to use the exported scene.

To rebuild into a fresh checkout with Node, Playwright WebKit, FFmpeg, uv and Python available, run npm ci, then sh render.sh, then sh assemble.sh. The second script loads the unanimated GLB first and adds standalone glTF animation after assembling the Blender project. Run render.sh again before repeating assembly. The Blender Python module is pinned to 4.5.4. Original user-supplied reference artwork is under art. The working output, frames and package dependencies are excluded from the scene bundle.

## Run the Rowan street scene

From site/rainroom, run `npm ci`, `node rowan/build.js`, then `python3 -m http.server 52928 --bind 127.0.0.1 --directory output/sidepane`. Open http://127.0.0.1:52928/rowan/ and select Corner, Crowd or Action. Run `node rowan/routes-test.js` to check pedestrian paths.

The viewer uses the bundled rig and motion data in rowan/runtime. For Blender regeneration, see rowan/rebuild-night.sh and supply the original Rowan-Swag.zip as its first argument. Copy newly extracted rig and motion files from output/sidepane/rowan into rowan/runtime before rebuilding the viewer. The large rendered exports and input archives are kept separately.
