import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import qr from "qrcode";
export async function bottle(parent, reduce) {
  const label = document.createElement("canvas");
  await qr.toCanvas(label, location.origin + "/#demo", { width: 512 });
  const gl = document.createElement("canvas");
  const context = gl.getContext("webgl2", { alpha: true, antialias: true });
  if (!context) {
    label.style.maxWidth = "80%";
    label.style.maxHeight = "90%";
    label.style.objectFit = "contain";
    parent.replaceChildren(label);
    return () => {};
  }
  const renderer = new T.WebGLRenderer({ canvas: gl, context });
  const { scene } = await new GLTFLoader().loadAsync("bottle.glb");
  if (!parent.querySelector('[src^="loco.svg"]')) {
    renderer.dispose();
    return () => {};
  }
  const root = new T.Scene(),
    camera = new T.PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.z = 6.3;
  root.add(scene);
  scene.traverse((m) => {
    if (m.isMesh)
      m.material = new T.MeshStandardMaterial({
        color: m.name === "Cork" ? 0xe5bc7b : 0xb04703,
        metalness: 0.46,
        roughness: 0.3,
      });
  });
  const tex = new T.CanvasTexture(label);
  tex.colorSpace = T.SRGBColorSpace;
  const tag = new T.Mesh(
    new T.PlaneGeometry(1.24, 1.24),
    new T.MeshBasicMaterial({ map: tex }),
  );
  tag.position.set(0, -0.43, 0.595);
  scene.add(tag);
  for (const [x, z, c] of [
    [-3, 2, 0xffc258],
    [2, 1, 0xff1460],
    [0, -3, 0xffffff],
  ]) {
    const light = new T.DirectionalLight(c, 4);
    light.position.set(x, 2, z);
    root.add(light);
  }
  const canvas = renderer.domElement;
  parent.replaceChildren(canvas);
  canvas.style = "width:100%;height:100%;cursor:grab;touch-action:none";
  const ob = new ResizeObserver(() => {
    const w = parent.offsetWidth,
      h = parent.offsetHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  });
  ob.observe(parent);
  let angle = reduce ? 0 : Math.PI * 2,
    start = 0;
  canvas.onpointerdown = (e) => {
    start = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (canvas.hasPointerCapture(e.pointerId)) {
      angle += (e.clientX - start) * 0.02;
      start = e.clientX;
    }
  };
  canvas.onpointerup = (e) => {
    canvas.releasePointerCapture(e.pointerId);
    if (reduce) angle = 0;
  };
  renderer.setAnimationLoop(() => {
    if (!canvas.matches(":active")) angle *= 0.95;
    scene.rotation.y = angle;
    renderer.render(root, camera);
  });
  return () => {
    ob.disconnect();
    renderer.setAnimationLoop(null);
    scene.traverse((m) => {
      if (m.isMesh) {
        m.geometry.dispose();
        m.material.dispose();
      }
    });
    tex.dispose();
    renderer.dispose();
  };
}
