# After Hours

## Route and camera plan

The review build implements one continuous, roughly 107 m street. The “six blocks” line is story time. The street is a compressed set with storefronts. There are no explorable interiors or drivable vehicles.

1. Start on the sidewalk at (4.45, 0, 6). Enter the city, then follow the street toward negative Z. Move with WASD, turn with the arrow keys or drag to look. Hold Shift to run. Press Space just before a striped rail. A phone uses the left stick, full deflection to sprint, drag to look and Jump on the right.
2. Switch between the right shoulder and eye level with V or the camera button. Look right at Live Peek near Z −12. The first-person arms follow the pose of the same running rig. Cross between cars or keep to the sidewalk. Cars travel in two directions and push the player clear on contact.
3. Pass the night clinic, poker bar and taco truck. Meet El Sudo Papi near Z −72. Look up at the invoice and pass under the collectors. Reach Hotel Root at Z −101 to open the demo menu. Pair a phone there or from the footer at any point. The bottle label is a story prop. The on-screen laptop and interactive desk create one-use demo invitations. See [the desk guide](DESK.md).
4. Play film for a 103-second narrated pass. The audio clock drives the camera cuts, traffic, rain scene, handset, cards, bottle offer, PWA insert, captions and reveal. Take control keeps the current location and view. Use the logo to start over. The menu also has the earlier animated short and the Rune companion.
5. For the next expansion, test a side-street intersection with moving cross traffic, a doorway into Live Peek and a collision-aware camera boom before repeating the block. Add a stop, pivot, lateral and backward locomotion set for strafing. Currently the body faces the view and reuses forward strides. Test sustained frame rate and touch response on physical phones before expanding the scene.

## Motion pipeline

The build runs entirely from checked-in assets. Visiting the site, testing and deploying never start a GPU job. The [NVIDIA MotionBricks source](https://github.com/NVlabs/motionbricks/tree/54fc563aeaaf819a753d72cc9fdc6713989cdd43) is pinned. Adapted example code and converted SOMA assets are credited in the exporter and pose metadata. See [upstream license and notices](public/motionbricks-license.txt). The input BVH files are converted, sampled and normalized. The walk, run and vault use generated poses. The fourth clip is the source jump sampled for comparison.

To regenerate from this directory on the authenticated workstation, use Python 3, Azure CLI with Container Apps support and OpenSSL with CMS support. The default runner directory is ~/Projects/labs/motionbricks-azure. Check its HANDOFF.md before rerunning.

```sh
# One billable execution on the existing West US T4
python3 -u motion/azure.py --start
node motion/check.mjs
npm run build
```

The launcher checks the manual job and profile, rejects concurrent executions, and supplies a one-run override to the start endpoint. It reuses the saved container and local bootstrap. It never creates or updates a job. The remote batch loads one SOMA engine, computes world poses, then compresses and encrypts a small JSON artifact to a fresh local recipient. The client reassembles ciphertext from the execution logs, checks its SHA-256 for transfer integrity and decrypts locally. This small-batch transport depends on live log availability. Keep the collector connected. Use `python3 motion/azure.py --resume RUN_NUMBER` with the printed numeric directory to retry collection without starting another execution. The collector cannot restore missing chunks after log expiry. Keep target/motion private and out of source control. For larger batches use dedicated artifact storage.

public/soma.json holds 30 Hz frames of 77 absolute XYZ joint positions in meters, +Y up, −Z forward. city/motion.js removes horizontal root travel, aligns the soles, chooses cyclic strides, interpolates frames and blends poses. Space and directed jumps use the generated vault. The controller applies the jump arc once and owns world movement. The 40-frame source clip is retained as a numerical baseline. city/actor.js places rigid mesh segments between joint endpoints. Idle breathing, hands, secondary characters and tentacles use procedural animation.

## Verification

From site/ with the local preview running, run npm test, then `node city.test.mjs http://127.0.0.1:4418/ webkit`. The test accepts a review URL as its first argument. See [README](README.md) for guest and deployment checks. For visual checks seek to 7 seconds for the failed prompt, 35 for the bottle, 48 for the recording, 64 for cards, 81 for the bill, 88 for the collectors and 100 for the sign-off. When changing the narration, update city/director.js, public/night.vtt and the timed props together. Rebuild the alternate narration with film/desk-voice.py after film/voice.py.
