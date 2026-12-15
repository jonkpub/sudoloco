import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
// Fill the chassis with a rounded back and OLED substrate. The outer
// chamfer, camera and controls all come from the Baku mesh.
function insert() {
  const outline = new T.Shape();
  const x = 3.69,
    y = 7.78,
    r = 1.08;
  outline.moveTo(-x + r, -y);
  outline.lineTo(x - r, -y);
  outline.absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  outline.lineTo(x, y - r);
  outline.absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  outline.lineTo(-x + r, y);
  outline.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  outline.lineTo(-x, -y + r);
  outline.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  return new T.ExtrudeGeometry(outline, { depth: 0.81, bevelEnabled: false });
}

// Same Baku chassis as the transparent homepage render. The screen and
// rear insert remain separate so animated content stays live during loading.
let hardware;
export function mountHandset(rig, width, height, z) {
  const scaleX = width / 7,
    scaleY = height / 15.18;
  const body = new T.Mesh(
    insert(),
    new T.MeshStandardMaterial({ color: 0x111113, roughness: 0.42 }),
  );
  body.scale.set(scaleX, scaleY, scaleX);
  body.position.z = z - 0.825 * scaleX;
  rig.add(body);
  hardware ??= new GLTFLoader().loadAsync("/handset.glb").then(({ scene }) => {
    scene.traverse((part) => {
      if (!part.isMesh) return;
      // The noir environment has no reflection probe. Leave some diffuse
      // response for its practical lights to pick up the metal edges.
      const m = part.material;
      if (m.metalness > 0.8) {
        m.metalness = 0.45;
        m.emissive.setHex(m.name.includes("Diamond") ? 0xb0ada8 : 0x55524f);
      } else if (m.name === "Sapphire") m.emissive.setHex(0x223043);
    });
    return scene;
  });
  hardware
    .then((model) => {
      const frame = model.clone();
      frame.scale.set(scaleX, scaleY, scaleX);
      frame.position.z = z;
      rig.add(frame);
    })
    .catch((error) => console.warn("Using plain phone housing", error));
}
