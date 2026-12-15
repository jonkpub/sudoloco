# Rainroom source

The finished files are in deliverables. See deliverables/README.md for scene controls.

This repository uses Three.js as an offline procedural modeling and preview renderer. The generated HTML is an intermediate for headless rendering. It is not needed to use the exported scene.

To rebuild into a fresh checkout with Node, Playwright WebKit, FFmpeg, uv and Python available, run npm ci, then sh render.sh, then sh assemble.sh. The second script loads the unanimated GLB first and adds standalone glTF animation after assembling the Blender project. Run render.sh again before repeating assembly. The Blender Python module is pinned to 4.5.4. Original user-supplied reference artwork is under art. The working output, frames and package dependencies are excluded from the scene bundle.

## Run the Rowan street scene

From site/rainroom, run `npm ci`, `node rowan/build.js`, then `python3 -m http.server 52928 --bind 127.0.0.1 --directory output/sidepane`. Open http://127.0.0.1:52928/rowan/ and select Corner, Crowd or Action. Run `node rowan/routes-test.js` to check pedestrian paths.

The viewer uses the bundled rig and motion data in rowan/runtime. For Blender regeneration, see rowan/rebuild-night.sh and supply the original Rowan-Swag.zip as its first argument. Copy newly extracted rig and motion files from output/sidepane/rowan into rowan/runtime before rebuilding the viewer. The large rendered exports and input archives are kept separately.

### Apartment lights

Open **Lights** in the Rowan viewer to toggle the desk, kitchen, lounge or gallery independently. The scene starts with the desk and lounge on. **All off** leaves the city, screens and window spill visible. Scripts can call `window.roomLights.set({Desk:false, Kitchen:true})` and read `window.roomLights.state`. With the viewer running, use `node rowan/lighting-test.js` to check the four switches and compare rendered brightness in WebKit.

### Walk in

Select **Walk in** to play or replay the 19-second arrival. Rowan tosses the pass onto the kitchen island and draws his phone after locking the door. Any other camera cancels the sequence and restores the seated scene. The two readers share the same state. The card unlocks the door at 3.13 seconds, the door settles at 10.35 seconds and the lock engages at 10.62 seconds.

Run `node rowan/arrival-test.js` against the local preview. To regenerate the standing rig and choreography, run `uv run --no-project --python 3.11 --with bpy==4.5.4 python rowan/arrival.py /path/to/Rowan-Studio-Swag.blend` with the studio file from Rowan-Swag.zip, then rebuild the viewer.
