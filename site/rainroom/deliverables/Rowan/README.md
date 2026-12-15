# Rainroom with Rowan

Open Preview.html in a WebGL2 browser for an offline, interactive view. Select Watch for the left wrist, Typing for the hands or Portrait for the face. Drag to look around, use WASD to move and scroll to zoom. Rowan.mp4 shows eight angles over 24 seconds.

Choose Shoggoth in Preview.html or Rowan • Shoggoth in Blender for the close-up. Towers shows the skyline. Shoggoth.mp4 orbits the creature over 12 seconds. Shoggoth.glb contains only the animated creature. Parent its root to anthropics • Citadel at zero local offset in the Y-up scene. The animation loops over frames 1–288 at 24 fps in Blender.

Open Rainroom-Rowan.blend in Blender 4.5. Play frames 1–72 at 24 fps. The Rowan cameras show the integrated performance. Other cameras were preserved from the empty apartment and may be obstructed. Rainroom-Rowan.glb is a static pose at nine seconds with a window-facing camera. Use the Blender scene to edit the rig.

Rowan • seat mount is an instance of Rowan • performance attached to SeatAnchor. To edit the rig, link the collection into a separate empty scene via the Outliner in Blender File mode. Select Rowan in Pose Mode there. Changes propagate to the instance in the apartment. Keep the original instance for the wrist and chair transforms. ChairSwivel rotates the seated character. Repose his limbs if you move the desk or chair.

The source was Rowan-Swag.zip → Rowan-Desk-Swag.blend. This take uses Rowan's own armature, finger curls, blinking and head movement. The wrist controls and nine MacBook keycaps are keyed for the 13 strikes. His left cuff is raised to clear the Casio. The original cloth bakes were removed for this pose, so the sleeves follow the armature and corrective shapes. The illustrated outlines use extra meshes in Blender. The offline viewer uses sampled animation. The LCD and device UIs are illustrative.

This version scales the desk and props for Rowan, seats him on the lower cushion and keeps the notebook open. The original empty apartment is separate. The Casio is parented to forearm.L with the LCD toward the little finger and the calculator toward the thumb. Select WristMount to adjust its Illuminator in Blender.

Select West or East in Preview.html to look along the window. The matching Blender cameras are Rowan • West and Rowan • East. 
Use Junction for turning traffic, Patrol for the café, Works for the drain repair, Loop for the elevated railway and Beam for a close-up of the SudoLoco projector. The train takes about 15 seconds to complete the loop. Vehicles follow scripted routes and recycle at their distant endpoints. The Blender playback range covers the 18-second hologram performance. Extend the end frame to 480 to inspect all 20 seconds of city motion.

The preview and GLB use the crest cap, high-tops and palm print. Blender retains the Rowan armature's Hat, High tops, Palm print and Pink details properties.

## Street cast

Choose Corner to follow Ada with the cream umbrella as she rounds the station. Crowd shows the two pavement lanes. Action starts just before the confrontation by the police car. These controls reset the scene clock to replay a moment. The encounter includes repeated short flashes. Works shows the vent and repair crew.

Street.mp4 is a silent 20.5-second tour. All 14 Street Motion characters use simplified geometry for street viewing. Five carry umbrellas, and Kit jogs on the opposite pavement. Each route continues around a bend at its ends. The live preview repeats these paths independently. Blender has 481 sampled poses at 24 fps, including the last endpoint. The GLB is a static scene snapshot.

## Neon landmarks

Select Towers to look up at the red anthropics tower between OpenAI on the left and Google on the right. Ruin looks across the street at the collapsed anomoly shop. Depot shows SpaceXAI across the east intersection, with its rocket and illuminated launch gantry. The Blender cameras have the same names with a Rowan prefix.

The architecture and lighting are fictional. The spellings anthropics and anomoly are intentional. The signs adapt these references for neon.

- [Anthropic monogram](https://www.anthropic.com/images/icons/apple-touch-icon.png)
- [OpenAI logo assets](https://openai.com/brand/)
- [Google wordmark](https://commons.wikimedia.org/wiki/File:Google_2015_logo.svg)
- [SpaceXAI wordmark](https://commons.wikimedia.org/wiki/File:SpaceXAI_logo.svg)
- [Anomaly mark](https://anoma.ly/icon-512.png)

Ruin.mp4 is a three-second close-up. In the animated scene the red A starts the word. The surviving left corner carries the swinging sign on the object named anomoly hinge. The seven individually keyed neon sections are anomoly circuit 0 through 6. The GLB freezes their brightness at frame 15.

## Anomoly rooftop projection

Select Giant for the 18-second gesture, Face for the eyes and mouth or Origin for the roof beams. The finger aims at the apartment window. The gaze moves before the turn. The blue beard cuts in and out as the figure rests his cheek, smiles and winks. Narrow patches of shifting light break up the pink signal. The timing is deterministic for repeatable captures.

The neck follows the jaw and blends into the shoulders. The interactive preview uses a separate depth pass for the figure so the closest surface hides its own overlapping limbs while leaving the city visible. Blender uses a straight ray portal behind the projection for the arm and neck surfaces, tuned for the apartment cameras. Each arm runs from shoulder to palm as one surface. The fingers bend on individual curves. The portrait follows a sculpted nose, cheeks and eye sockets. The beard is a separate ridged mesh with a jaw hinge and a pair of curved moustache sections. Click Laugh to replay the raised-arm laugh or choose Rowan • Laugh at frame 318 in Blender. Laugh.mp4 covers the last eight seconds. The clips are silent. In Blender, choose Rowan • Giant or Rowan • Face and play frames 1–432. The GLB captures the blue pose with simplified materials. Giant.mp4 shows the full gesture. Face.mp4 shows the wink and facial motion.

### Expression controls

In the interactive preview, call `window.setGiantFace({open: 0.6, smile: 0.3, lookX: -0.5, lookY: 0.2, wink: 0})`. Each call replaces the overrides. Values for open, smile and wink range from 0 to 1. Gaze ranges from −1 to 1, with positive values looking right and down. Omit controls to leave them animated. Call `window.setGiantFace()` to resume the whole performance. The default mouth animation is silent and scripted. An audio or speech controller can supply new values each frame.
