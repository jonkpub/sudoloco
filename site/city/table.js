// Four aces sweep past the lens and scatter over the street.
import * as T from "three";
export function buildTable(camera) {
  const cards = Array.from("♠♥♦♣").map((mark) => {
    const page = document.createElement("canvas");
    page.width = 256;
    page.height = 360;
    const ink = page.getContext("2d");
    ink.fillStyle = "white";
    ink.fillRect(0, 0, 256, 360);
    ink.lineWidth = 4;
    ink.strokeRect(6, 6, 244, 348);
    ink.fillStyle = "black";
    ink.font = "bold 64px Georgia";
    ink.fillText("A", 17, 65);
    ink.textAlign = "center";
    ink.font = "144px serif";
    ink.fillText(mark, 128, 224);
    const mesh = new T.Mesh(
      new T.PlaneGeometry(0.15, 0.21),
      new T.MeshBasicMaterial({
        map: new T.CanvasTexture(page),
        side: T.DoubleSide,
      }),
    );
    camera.add(mesh);
    return mesh;
  });
  return (t, film) => {
    cards.forEach((card, i) => {
      const local = t - 63.35 - 0.09 * i;
      card.visible = film && local >= 0 && local < 4;
      if (!card.visible) return;
      const k = i - 1.5,
        up = T.MathUtils.smoothstep(local, 0, 0.37),
        fly = Math.max(0, local - 1.85);
      const scale = Math.min(1, camera.aspect * 1.85);
      card.scale.setScalar(scale);
      card.position.set(
        scale * k * (0.085 + 0.45 * fly),
        -0.5 + 0.51 * up - 0.014 * k * k + fly * (1.9 - fly * 1.6),
        -0.47 + i * 0.003 - fly * 4,
      );
      card.rotation.set(fly * (i + 3), 0.02, -k * 0.29 + fly * 8);
    });
  };
}
