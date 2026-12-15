# Gold Casio calculator watch

Casio.blend contains a packed asset collection named Casio • Gold Data Bank and a separate inspection camera. Casio.glb retains separate links. Casio-Light.glb combines fixed metal parts and uses fewer segments for character shots. All three use the same centered WristMount. The gold finish uses illustrated colors and fixed highlights.

## Fitting in Blender

Append the watch collection into your character scene. Open attach.py in the Text Editor. Select the forearm bone in Pose Mode and run the script. It parents WristMount to the bone and places its center 24 mm toward the elbow from the bone tail. This assumes an applied armature scale and local +Z toward the back of the hand. Change offset_mm, roll_deg and scale in the final attach call for your rig. Use roll_deg=180 for the opposite surface and rotate the mount around its local Z by 180 degrees to reverse dial reading direction.

Play FitTest.blend to see a sample cuff and 64 × 39 mm wrist turn over 72 frames. The wrist is a fit guide. Check your own skin, cuffs and extreme poses. The bracelet follows rigidly and does not auto-resize. The dimensions were estimated from the references.

## Other renderers

GLB units are meters. Parent WristMount to the forearm or wrist socket. Its local −X points toward the fingers, +Y faces out of the dial and −Z points toward twelve. In Blender the dial faces +Z and twelve points along +Y.

The 16 Calc_ parents carry the keypad legends. Move a key down by up to 0.32 in its local millimeter space, on Z in Blender or Y in glTF. The four Pusher_ groups each hold one side control. Screen_Watch uses a static 1300 × 750 LCD texture. Replace it to show other content. The calculator and timekeeping logic are external to the model.

## Illuminator

Open Casio-Night.blend to start in the dark. Select WristMount and open Object Properties → Custom Properties. Set Illuminator from 0 to 1 to light the dial. Dark room independently dims the gold, keypad and unlit display. Both sliders can be keyframed. They affect the watch only. For a larger scene, set the surroundings and world lighting separately. The glow is a stylized layer over the bezel.

Casio-Night.glb captures the illuminated look with a dimmed case. Casio.glb and Casio-Light.glb retain daylight colors. In the interactive preview, press L to toggle the backlight. Drag to rotate and scroll to zoom.
