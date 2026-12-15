# Desk chair

Open Seated.blend and play frames 1–72 for the mannequin swivel test. The short tabletop represents the front section of the apartment desk at the same height. The mannequin is only a fit guide. Chair.blend and the apartment contain an empty chair.

## Attach an already seated character

1. Use the chair in Rainroom.blend or append the Desk chair collection from Chair.blend. Use a single chair so the anchor names remain unique.
2. Pose the character facing Blender +Y. Select the pelvis bone in Pose Mode. Its head is the point that will sit on the anchor. Use a top-level armature with no animated object transform. Keep the character animation on its bones.
3. In the Text Editor run the embedded seat_character.py or load the included script. The final call accepts a scale multiplier, a yaw in degrees and an optional hip_height in scene units above SeatSurface. A character modeled in meters needs scale=1.6 for this room. Run once on a copy of your rig.
4. Move Desk chair to roll the assembly. Rotate ChairSwivel around local Z to turn the seat and rider. Translate SeatLift on local Z to change height. Adjust foot and hand targets for your character when moving the chair. The script attaches the rig rigidly and does not create a seated pose, contact physics or automatic IK.

## Dimensions

Rainroom uses 1.6 units per meter. SeatSurface is 0.73 units above the floor, about 46 cm. SeatAnchor defaults to 0.895 units above the floor. The desk is 1.18 units high with 1.038 units of underside clearance. The standalone GLB uses the same numeric dimensions as the room. Scale the GLB by 0.625 for a meter-based scene. In glTF the seat faces −Z and lift is along +Y. Parent the character's placement group to SeatAnchor with an offset for its pelvis.
