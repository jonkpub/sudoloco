// Suspended marquees, hand-cut papel picado and the collections department.
import * as T from "three";
import { canvasMap, seed } from "./world-art.js";

const V = (x, y, z) => new T.Vector3(x, y, z);
const tau = 2 * Math.PI;
const ink = (color) => new T.MeshBasicMaterial({ color });
function mesh(parent, shape, surface, x = 0, y = 0, z = 0) {
  const m = new T.Mesh(shape, surface);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

// The rails and cables are batched in one geometry.
function cables(parent) {
  const lines = [];
  function line(a, b, drop = 0) {
    const point = (u) => [
      a[0] + (b[0] - a[0]) * u,
      a[1] + (b[1] - a[1]) * u - 4 * drop * u * (1 - u),
      a[2] + (b[2] - a[2]) * u,
    ];
    for (let n = 0; n < 20; n++)
      lines.push(...point(n / 20), ...point((n + 1) / 20));
    return point;
  }
  const g = new T.BufferGeometry();
  const wire = new T.LineSegments(
    g,
    new T.LineBasicMaterial({ color: 0x858585 }),
  );
  parent.add(wire);
  return {
    line,
    finish() {
      g.setAttribute("position", new T.Float32BufferAttribute(lines, 3));
    },
  };
}

function pennants(group, cable) {
  const [map, c] = canvasMap(192, 192);
  c.fillStyle = "#fff";
  c.fillRect(0, 0, 192, 153);
  for (let i = 0; i < 6; i++) {
    c.beginPath();
    c.arc(16 + 32 * i, 151, 16, 0, Math.PI);
    c.fill();
  }
  c.globalCompositeOperation = "destination-out";
  // Pierced rosette with two rows of small diamond cuts.
  for (let i = 0; i < 12; i++) {
    const a = (i * tau) / 12;
    c.beginPath();
    c.ellipse(96 + Math.cos(a) * 36, 83 + Math.sin(a) * 36, 17, 6, a, 0, tau);
    c.fill();
  }
  for (let i = 0; i < 12; i++)
    for (const y of [19, 146]) {
      c.save();
      c.translate(i * 16 + 8, y);
      c.rotate(Math.PI / 4);
      c.fillRect(-4, -4, 8, 8);
      c.restore();
    }
  for (const x of [18, 174])
    for (const y of [49, 82, 115]) {
      c.beginPath();
      c.arc(x, y, 8, 0, tau);
      c.fill();
    }
  const flags = new T.InstancedMesh(
    new T.PlaneGeometry(0.64, 0.79, 1, 5),
    new T.MeshBasicMaterial({ map, alphaTest: 0.4, side: T.DoubleSide }),
    51,
  );
  flags.material.onBeforeCompile = (shader) => {
    shader.uniforms.wind = wind;
    shader.vertexShader =
      "uniform float wind;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        `vec3 transformed=position;
       float phase=wind*3.+instanceMatrix[3].x-.35*instanceMatrix[3].z;
       transformed.z+=(1.-uv.y)*(.19*sin(phase+uv.y*2.)+.09*sin(phase*1.6+uv.x*4.));`,
      );
  };
  const wind = { value: 0 };
  for (let j = 0; j < 3; j++) {
    const h = 7.4 + j * 0.75,
      z = -52 - j * 2.3,
      skew = j % 2 ? 1.1 : -1.1;
    const line = cable([-7, h, z + skew], [7, h, z - skew], 1.36);
    for (let n = 0; n < 17; n++) {
      const u = (n + 0.5) / 17,
        [x, y, depth] = line(u),
        i = j * 17 + n;
      const m = new T.Matrix4().makeRotationFromEuler(
        new T.Euler(
          0,
          Math.atan(skew / 7),
          Math.atan(((2 * u - 1) * 5.44) / 14),
        ),
      );
      flags.setMatrixAt(i, m.setPosition(x, y - 0.395, depth));
      flags.setColorAt(i, new T.Color([0xeeeeee, 0x5d5d5d, 0x9c9c9c][i % 3]));
    }
  }
  group.add(flags);
  return (t) => {
    wind.value = t;
  };
}

function billboard(group, cable) {
  const [map, c] = canvasMap(1024, 512);
  c.fillStyle = "#090909";
  c.fillRect(0, 0, 1024, 512);
  c.strokeStyle = "#eee";
  c.lineWidth = 6;
  c.strokeRect(14, 14, 996, 484);
  c.strokeStyle = "#777";
  c.lineWidth = 2;
  c.strokeRect(24, 24, 976, 464);
  c.fillStyle = "#ededed";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.font = "bold 72px monospace";
  c.fillText("A N T H R O P I C", 512, 96, 820);
  c.font = "900 176px Impact, sans-serif";
  c.fillText("$4,206,969", 512, 255, 924);
  c.fillRect(54, 350, 916, 104);
  c.fillStyle = "#080808";
  c.font = "900 88px monospace";
  c.fillText("P A S T   D U E", 512, 407, 852);
  for (let i = 0; i < 512; i += 5) {
    c.fillStyle = "rgba(0,0,0,.28)";
    c.fillRect(0, i, 1024, 1);
  }
  const surface = new T.MeshBasicMaterial({ map });
  const scan = { value: 0 };
  surface.onBeforeCompile = (shader) => {
    shader.uniforms.sweep = scan;
    shader.fragmentShader =
      "uniform float sweep;\n" +
      shader.fragmentShader.replace(
        "#include <map_fragment>",
        `#include <map_fragment>
      float band=1.-smoothstep(.0,.041,abs(vMapUv.y-sweep));
      diffuseColor.rgb+=vec3(.095*band);`,
      );
  };
  mesh(group, new T.BoxGeometry(7.72, 3.92, 0.29), ink(0x161616), 0, 6.95, -89);
  const plane = new T.PlaneGeometry(7.54, 3.77);
  mesh(group, plane, surface, 0, 6.95, -88.85);
  mesh(group, plane, surface, 0, 6.95, -89.15).rotation.y = Math.PI;
  for (const side of [-1, 1]) {
    for (const dz of [-0.1, 0.1])
      cable([3.24 * side, 8.9, -89 + dz], [7 * side, 11.3, -89 + dz * 10]);
    cable([3.8 * side, 5.2, -89], [7 * side, 6, -89], 0.23);
  }
  return (t) => {
    scan.value = ((t * 0.33) % 1) * 1.16 - 0.08;
    surface.color.setScalar(
      t % 5.8 < 0.14 && Math.sin(t * 78) > 0
        ? 0.22
        : 0.95 + 0.05 * Math.sin(t * 28),
    );
  };
}

// Two rows of suckers, ragged white contour streaks and stippling follow
// the skin's UVs as the limbs flex. No per-frame canvas uploads.
function skin() {
  const [map, c] = canvasMap(512, 1536),
    random = seed(149);
  c.fillStyle = "#111";
  c.fillRect(0, 0, 512, 1536);
  for (let i = 0; i < 3200; i++) {
    const x = random() * 512,
      y = random() * 1536;
    c.fillStyle = random() > 0.94 ? "#a7a7a7" : "#333";
    c.fillRect(x, y, 1 + random() * 2, random() * 10);
  }
  for (let i = 0; i < 50; i++) {
    const x = (i % 2 ? 136 : 376) + random() * 42 - 21,
      y = random() * 1536;
    c.strokeStyle = i % 3 ? "#707070" : "#eee";
    c.lineWidth = 1 + random() * 3;
    c.beginPath();
    c.moveTo(x, y);
    c.quadraticCurveTo(x + 8, y + 48, x - 1, y + 116);
    c.stroke();
  }
  for (let i = 0; i < 22; i++)
    for (const side of [-1, 1]) {
      const y = 26 + i * 69 + side * 9,
        x = 256 + side * 28 + 8 * Math.sin(y * 0.012);
      for (const [r, color, dy] of [
        [25, "#070707", 0],
        [22, "#eeeeee", 0],
        [17, "#777", 3],
        [13, "#0b0b0b", 1],
        [6, "#444", -3],
      ]) {
        c.fillStyle = color;
        c.beginPath();
        c.ellipse(x, y + dy, r * 0.91, r, 0, 0, tau);
        c.fill();
      }
    }
  return map;
}

function monster(group) {
  const material = new T.MeshBasicMaterial({ map: skin(), side: T.DoubleSide });
  // Break the ink into halftone dots near the lens when someone walks right
  // through a tentacle on the pavement. Applies to the eyeballs as well.
  const fade = `float proximity = smoothstep(1.15, 2.65, -vViewZ);
      if (proximity < fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))) discard;`;
  function lens(shader) {
    shader.vertexShader =
      "varying float vViewZ;\n" +
      shader.vertexShader.replace(
        "#include <project_vertex>",
        "#include <project_vertex>\n vViewZ=mvPosition.z;",
      );
    shader.fragmentShader =
      "varying float vViewZ;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        fade + "\n#include <opaque_fragment>",
      );
  }
  material.onBeforeCompile = (shader) => {
    lens(shader);
    shader.vertexShader =
      "varying vec3 edgeNormal;\nvarying vec3 eyeDir;\n" +
      shader.vertexShader.replace(
        "#include <project_vertex>",
        `#include <project_vertex>
      edgeNormal=normalMatrix*normal;
      eyeDir=-mvPosition.xyz;`,
      );
    shader.fragmentShader =
      "varying vec3 edgeNormal;\nvarying vec3 eyeDir;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `float ndv=abs(dot(normalize(edgeNormal),normalize(eyeDir)));
      outgoingLight+=vec3(.13*pow(1.-ndv,3.)+.6*(1.-smoothstep(.02,.19,ndv)));
      #include <opaque_fragment>`,
      );
  };
  const sphere = new T.SphereGeometry(1, 18, 12),
    white = ink(0xf4f4f4),
    black = ink(0x080808);
  white.onBeforeCompile = black.onBeforeCompile = lens;
  const movers = [];
  // A small number of precomputed parallel-transport cross-sections per
  // arm. Only lateral displacement changes while their bases stay rooted.
  for (let k = 0; k < 6; k++) {
    const side = k % 2 ? 1 : -1,
      layer = Math.floor(k / 2),
      z = -94.4 - 3.2 * layer - 0.55 * side;
    const height = [5.4, 9.2, 7.5][layer] + 0.45 * side;
    const curve = new T.CatmullRomCurve3([
      V(4.62 * side, -0.27, z),
      V(4.96 * side, 1.59, z + 0.46),
      V(4.1 * side, height * 0.66, z - 0.3),
      V(3.33 * side, height * 0.9, z + 0.14),
      V((layer === 1 ? 0.9 : 2.35) * side, height, z + 0.46),
      V((layer === 1 ? 0.12 : 1.86) * side, height - 0.88, z + 0.24),
      V((layer === 1 ? 0.75 : 2.09) * side, height - 1.54, z - 0.22),
    ]);
    const N = 48,
      M = 16;
    const rings = curve.computeFrenetFrames(N, false);
    const points = curve.getSpacedPoints(N),
      positions = [],
      normals = [],
      uvs = [],
      index = [];
    for (let j = 0; j <= N; j++) {
      const u = j / N,
        r = (0.68 + layer * 0.05) * Math.pow(1 - u, 0.7) + 0.008;
      const a = rings.normals[j],
        b = rings.binormals[j];
      for (let i = 0; i <= M; i++) {
        const phase = (i / M) * tau + Math.PI * 1.5 + u * 1.1 + side * 0.4;
        const radial = a
          .clone()
          .multiplyScalar(Math.cos(phase))
          .addScaledVector(b, Math.sin(phase));
        positions.push(
          ...points[j]
            .clone()
            .addScaledVector(radial, r * (1 + 0.047 * Math.sin(u * 49)))
            .toArray(),
        );
        normals.push(...radial.toArray());
        uvs.push(i / M, u);
        if (j && i) {
          const v = j * (M + 1) + i;
          index.push(v - M - 2, v - M - 1, v, v - M - 2, v, v - 1);
        }
      }
    }
    const g = new T.BufferGeometry(),
      pos = new T.Float32BufferAttribute(positions, 3).setUsage(
        T.DynamicDrawUsage,
      );
    g.setAttribute("position", pos);
    g.setAttribute("normal", new T.Float32BufferAttribute(normals, 3));
    g.setAttribute("uv", new T.Float32BufferAttribute(uvs, 2));
    g.setIndex(index);
    mesh(group, g, material);
    const eye = new T.Group(),
      pupil = new T.Group();
    group.add(eye);
    eye.add(pupil);
    mesh(eye, sphere, white).scale.set(0.36, 0.21, 0.14);
    mesh(pupil, sphere, black, 0, 0, 0.119).scale.set(0.076, 0.187, 0.044);
    mesh(pupil, sphere, white, 0.037, 0.055, 0.161).scale.setScalar(0.034);
    const eyeRing = 15 + layer * 3;
    movers.push((t, player) => {
      for (let j = 1; j <= N; j++) {
        const u = j / N;
        const dx =
          side *
          u *
          (0.49 * Math.sin(6 * u - 1.3 * t + k) +
            0.22 * Math.cos(12 * u - 2.1 * t));
        const dy = u * 0.36 * Math.cos(5 * u - 1.7 * t + k);
        const dz = u * 0.85 * Math.sin(4 * u - 1.2 * t + 2 * k);
        for (let i = 0; i <= M; i++) {
          const a = j * (M + 1) + i,
            base = a * 3;
          pos.setXYZ(
            a,
            positions[base] + dx,
            positions[base + 1] + dy,
            positions[base + 2] + dz,
          );
        }
        if (j === eyeRing) {
          eye.position.copy(points[j]);
          eye.position.x += dx - side * 0.18;
          eye.position.y += dy;
          eye.position.z += dz + 0.45;
        }
      }
      pos.needsUpdate = true;
      eye.rotation.y = -side * 0.46;
      eye.scale.y =
        0.02 + 0.98 * Math.min(1, 24 * Math.abs(Math.sin(t * 0.92 + 1.47 * k)));
      pupil.position.x =
        0.12 *
        Math.tanh(
          ((player?.x || 0) - eye.position.x) * 0.24 +
            0.53 * Math.sin(t * 2.32 + k),
        );
    });
  }
  return (t, player) => {
    for (const move of movers) move(t, player);
  };
}

export function buildProps(scene) {
  const cable = cables(scene),
    flags = pennants(scene, cable.line);
  const collectors = new T.Group();
  scene.add(collectors);
  const wires = cables(collectors);
  const screen = billboard(collectors, wires.line),
    limbs = monster(collectors);
  wires.finish();
  cable.finish();
  return (t, player) => {
    flags(t);
    collectors.visible = !player || player.z < -24;
    if (collectors.visible) {
      screen(t);
      limbs(t, player);
    }
  };
}
