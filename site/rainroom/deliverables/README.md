# Rainroom

Open Rainroom.blend in Blender 4.5 or newer. The scene uses packed textures, unlit materials and Standard color management. Press Space for the 480-frame tour at 24 fps. Use Rendered shading or F12 to see the transparency and animated neon.

## Explore

Use Numpad 0 to leave the camera, then Shift + grave accent for Walk Navigation. Move with WASD and aim with the mouse. The window has a clear path behind the desk. Use Escape to leave Walk Navigation. A fixed street camera is also available.

Select Phone, Notebook, Desk tequila or Desk caballito in the Outliner, then G to move or R to rotate the assembly. Display hinge is a child of Notebook. Its local X angle runs from 0 closed to −1.69 radians open. The keyframes control the lid while the parent stays free. The screen images are illustrative. To replace them, change the image textures on the display meshes. No app or operating system is included.

## Useful frames and cameras

| Frame | View |
| --- | --- |
| 1 | Open laptop and distant bottle |
| 46 | Liquid flowing into the shot glass |
| 96 | AUTH RESPONSIBLY, swift and night train |
| 180 | Closed laptop and sticker |
| 204 | Lounge |
| 257 | Kitchen |
| 402 | Crossing from above |

Camera 01 has the animated tour. Choose camera 02 for a locked desk shot, 05 for traffic, 06 for the kitchen or 09 for a close study of the six-second hologram cycle.

## Window reflections

The Reflections collection places blurred layers at different depths behind the glass. The seated figure is a silhouette visible only in the reflection. The reflected screen follows the lid animation. If you reposition the desk or notebook, adjust Reflected MacBook separately to match. Hide the collection to clear the window.

## Files

Rainroom.mp4 and Projection.mp4 are silent previews from the same geometry rendered with the authoring renderer. Transparency, light and antialiasing can differ slightly from Cycles.

Rainroom.glb has a fixed interior camera and transform animation. Select the camera when a viewer initially frames the entire city. The Blender file also includes camera animation and material intensity curves.

The assets folder contains standalone GLBs. DeskBottle.glb and ShotGlass.glb are the physical desk props. Tequila.glb is the distant animated advertisement. Apartment includes furnishings. Skyline includes the projection and koi. Laptop, Tequila, Koi, Street and Skyline include animation clips. The portable assets use unlit materials. Play animation in a glTF viewer or import into Blender.

## Keyboard and displays

The 78 key assemblies are named Cap_KeyA, Cap_Enter, Cap_Space and so on using KeyboardEvent.code names, plus Fn and Power. Each cap carries its legend. Local height runs from 0.006 at rest to 0 when pressed, on Z in Blender and Y in glTF. The demo types sudoloco followed by Return. The full scene and Laptop.glb include key motion. Typing.mp4 shows the same sequence three times, first on the keyboard and then on each screen. The default scene textures are stills. Dynamic content comes from the renderer.

Screen_Mac (1586 × 1002) and Screen_Phone (780 × 1654) are separate UV-mapped surfaces. Match these aspect ratios to avoid stretching. Leave space for the camera cutout and home indicator on the phone.

### Blender

In the Scripting workspace open the embedded device_controls.py, edit the examples at the end and run the text. Use clear_keys() before programming your own sequence. strike('KeyA', 12) starts a press on frame 12. screen('Mac', '//desktop.mp4') uses a movie beside the blend file. screen('Phone', '//phone.png') sets a still. Use 24 fps for movies. Keep external media with your scene. You can also replace the Image Texture in Mac_Display or Phone_Display directly.

### Three.js

For direct control stop the sample animation or exclude Cap_ tracks from your mixer. Load the GLB with GLTFLoader, then use the included module.

```js
import { controls } from './controls.mjs'
const rig = controls(gltf.scene, THREE)
const desktop = rig.display('Mac', desktopCanvas)
const phone = rig.display('Phone', playingVideo)
rig.press('KeyA', 1) // full press, 0 releases
// After drawing each new canvas frame
desktop.map.needsUpdate = true
// When finished, call desktop.restore() and phone.restore()
```

Interpolate depth from 0 to 1 and back to animate a key. The display helper accepts canvas, video or a Three.js texture. Video playback is controlled by the caller. The helper preserves UV orientation for loaded glTF assets.

## Desk chair

The empty desk chair includes SeatAnchor for the pelvis, SeatSurface for the cushion, ChairSwivel and SeatLift. See Chair/README.md and Chair/Seated.blend for the test rig and attachment instructions.
