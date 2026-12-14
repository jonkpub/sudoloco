import * as T from "three";
import { buildMissions } from "./city/missions.js";
import { buildWorld } from "./city/world.js";
import { buildActor } from "./city/actor.js";
import { buildProps } from "./city/props.js";
import { buildMotion } from "./city/motion.js";
import { buildPapi } from "./city/papi.js";
import { buildTable } from "./city/table.js";
import { buildPhone } from "./city/phone.js";
import { direct } from "./city/director.js";
import { createWorkspace, joinDesk } from "./city/workspace.js";
import { mount, phone } from "./pair.js";

const $ = (id) => document.getElementById(id),
  main = $("night"),
  canvas = $("city"),
  dialog = document.querySelector("dialog"),
  sheet = $("sheet");
const { sin, cos, hypot, abs, min, max } = Math,
  clamp = T.MathUtils.clamp;
const voice = new Audio("/night.m4a"),
  keys = new Set(),
  pos = new T.Vector3();
let workspace, prior, wasPlaying;
let mode,
  cleanup,
  resume = false,
  first = false,
  manual = null,
  muted = true,
  context,
  gain,
  started = false;
let yaw,
  pitch,
  air,
  speed,
  action,
  time = 0,
  joyX = 0,
  joyY = 0,
  finished = false;
function sound(enabled) {
  muted = !enabled;
  if (enabled && !context) {
    context = new AudioContext();
    const buffer = context.createBuffer(
        1,
        context.sampleRate * 3,
        context.sampleRate,
      ),
      samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    const source = context.createBufferSource(),
      filter = context.createBiquadFilter();
    source.loop = true;
    source.buffer = buffer;
    filter.frequency.value = 1150;
    gain = context.createGain();
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(context.destination);
    source.start();
  }
  if (context) {
    if (enabled) context.resume();
    gain.gain.setTargetAtTime(enabled ? 0.065 : 0, context.currentTime, 0.08);
  }
  voice.muted = muted;
  $("audio").querySelector("span").textContent = enabled
    ? "Sound on"
    : "Sound off";
  $("audio").setAttribute("aria-pressed", String(enabled));
}
$("audio").onclick = () => {
  sound(muted);
  if (mode === "film" && !paused && !muted) runFilm();
};
function view(v) {
  first = v;
  $("view").querySelector("span").textContent = v ? "1st person" : "3rd person";
  $("view").title = (v ? "First" : "Third") + " person · switch with V";
}
$("view").onclick = () => {
  view(!first);
  if (mode === "film") manual = first;
};
function reset() {
  yaw = 0;
  pitch = -0.04;
  air = speed = 0;
  action = "idle";
  pos.set(4.45, 0, 6);
  finished = false;
}
// The film, captions and Rune choices use the same clock. A silent visual
// clock keeps the entire route playable when the browser blocks autoplay.
let silent = false,
  paused = true,
  deskShown = false,
  playback = 0;
function playbackState(stopped) {
  paused = stopped;
  $("pause").textContent = stopped ? "▶" : "Ⅱ";
  $("pause").ariaLabel = stopped ? "Resume film" : "Pause film";
}
function pauseFilm() {
  playback++;
  playbackState(true);
  voice.pause();
}
function runFilm() {
  const attempt = ++playback;
  playbackState(false);
  voice.muted = muted;
  if (silent) voice.currentTime = time;
  voice
    .play()
    .then(() => {
      if (attempt === playback) silent = false;
    })
    .catch(() => {
      if (attempt !== playback) return;
      silent = true;
      sound(false);
    });
}
function takeControl() {
  if (mode !== "film") return;
  if (time >= 40.23 && time < 55) enterDesk();
  else change("play");
}
const missions = buildMissions(main, takeControl);
let deskClock = 0;
function enterDesk(guided = false) {
  if (!workspace) {
    pair();
    return;
  }
  deskClock = time;
  prior = mode;
  wasPlaying = mode === "film" && !paused;
  keys.clear();
  stopStick();
  change("desk");
  deskShown = true;
  workspace.enter(
    guided === true
      ? () => {
          if (mode !== "desk") return;
          if (prior === "film") leaveDesk();
          else {
            history.replaceState(null, "", "/after-hours");
            change("film", true);
            deskShown = true;
          }
        }
      : undefined,
  );
}
function leaveDesk() {
  workspace.stop();
  if (workspace && location.hash === "#desk")
    history.replaceState(null, "", "/after-hours");
  if (prior === "film") {
    main.dataset.mode = mode = "film";
    if (wasPlaying) runFilm();
  } else change(prior === "play" ? "play" : "title");
}
function change(next, automatic = false) {
  if (next === "title") missions.reset();
  else if (next !== "play") missions.hide();
  if (next !== "desk") workspace?.stop();
  $("daxPost").hidden = true;
  main.dataset.mode = mode = next;
  pauseFilm();
  $("insert").replaceChildren();
  $("sub").textContent = "";
  $("hint").textContent = "";
  if (mode === "title") {
    if (workspace && location.hash === "#desk")
      history.replaceState(null, "", "/after-hours");
    reset();
    view(false);
  }
  if (mode === "film") {
    missions.reset();
    manual = null;
    scrubbed = false;
    deskShown = false;
    time = 0;
    silent = false;
    // A browser may block unprompted narration. Keep captions and the
    // silent clock ticking, then sync the voice on the first sound tap.
    if (!automatic) sound(true);
    else if (!context) {
      muted = false;
      $("audio").querySelector("span").textContent = "Sound on";
      $("audio").setAttribute("aria-pressed", "true");
    }
    voice.currentTime = 0;
    runFilm();
  }
  if (mode === "play") {
    air = pos.y = speed = 0;
    action = "idle";
  }
}
let scrubbed = false;
change("title");
$("enter").onclick = () => change("play");
$("film").onclick = () => change("film");
$("home").onclick = () => {
  if (mode === "title") location.href = "/";
  else change("title");
};
$("control").onclick = takeControl;
$("pause").onclick = () => (paused ? runFilm() : pauseFilm());
function endFilm() {
  if (mode !== "film") return;
  change("title");
  menu();
}
voice.onended = endFilm;
$("seek").oninput = (e) => {
  time = voice.currentTime = +e.target.value;
  deskShown = time >= 55;
  // Explicit scrubbing skips the automated decisions and goes to the shot.
  missions.hide();
  scrubbed = true;
};
document.addEventListener("visibilitychange", () => {
  if (mode !== "film" || paused) return;
  if (document.hidden) {
    playback++;
    voice.pause();
  } else runFilm();
});
let captions = [];
const seconds = (s) => s.split(":").reduce((a, b) => 60 * a + Number(b), 0);
fetch("/night.vtt")
  .then((r) => r.text())
  .then(
    (t) =>
      (captions = t
        .trim()
        .split(/\n\n+/)
        .slice(1)
        .map((c) => {
          const [range, ...words] = c.split("\n");
          return [...range.split(" --> ").map(seconds), words.join(" ")];
        })),
  );
function film(elapsed) {
  const t = silent
      ? Math.min(103.2, time + (paused ? 0 : elapsed))
      : voice.currentTime,
    d = direct(t);
  time = t;
  pos.set(d.x, d.y, d.z);
  yaw = d.yaw;
  pitch = d.pitch;
  air = d.air;
  speed = d.speed;
  action = d.action;
  if (first !== (manual ?? d.first)) view(manual ?? d.first);
  $("seek").value = t;
  $("sub").textContent = captions.find(([a, b]) => t >= a && t < b)?.[2] || "";
  const box = $("insert");
  if (t >= 43 && t < 55) {
    let video = box.firstChild;
    if (!video) {
      video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.poster = "/setup-poster.jpg";
      video.src = "/setup.mp4";
      box.append(video);
    }
    if (video.duration) {
      const target = ((t - 43) * video.duration) / 12;
      if (abs(target - video.currentTime) > 0.18) video.currentTime = target;
      video.playbackRate = clamp(video.duration / 12, 0.25, 4);
      if (paused) video.pause();
      else if (video.paused) video.play().catch(() => {});
    }
  } else if (box.firstChild) box.replaceChildren();
}
function openPanel(html, wide = false) {
  if (!dialog.open) {
    resume = mode === "film" && !paused;
    pauseFilm();
    $("insert").firstChild?.pause();
    keys.clear();
    stopStick();
    dialog.showModal();
  }
  cleanup?.();
  cleanup = null;
  sheet.innerHTML = html;
  dialog.classList.toggle("wide", wide);
}
$("close").onclick = () => dialog.close();
dialog.onclose = () => {
  cleanup?.();
  cleanup = null;
  sheet.replaceChildren();
  if (resume && mode === "film") runFilm();
  if (!started) boot();
};
function pair(join = false) {
  openPanel("", !join);
  cleanup = (join ? phone : mount)(sheet);
}
function demo(features = false) {
  openPanel(
    '<h3>Sudoloco</h3><video autoplay playsinline muted controls src="/' +
      (features ? "features" : "setup") +
      '.mp4"></video><button id="swap">' +
      (features ? "Show setup" : "See the PWA") +
      " ↗</button>",
    true,
  );
  const clip = sheet.querySelector("video");
  let guided = true;
  const interrupt = () => {
    guided = false;
  };
  clip.addEventListener("pointerdown", interrupt);
  clip.addEventListener("keydown", interrupt);
  clip.onended = () => {
    if (!guided || !clip.isConnected) return;
    if (!features) demo(true);
    else dialog.close();
  };
  $("swap").onclick = () => demo(!features);
}
function menu() {
  openPanel(
    "<h3>After Hours</h3><p>Follow the street to the hotel. Drag to look around. Use WASD or the stick to move. Hold Shift or push the stick all the way to sprint. Space jumps. V changes the camera.</p>",
  );
  for (const [label, fn] of [
    [
      "Enter city",
      () => {
        dialog.close();
        resume = false;
        change("play");
      },
    ],
    [
      "Play voiced chase",
      () => {
        dialog.close();
        resume = false;
        change("film");
      },
    ],
    [
      "Try Sudoloco at the desk",
      () => {
        resume = false;
        dialog.close();
        enterDesk(true);
      },
    ],
    ["Watch setup & PWA", () => demo()],
    ["Terminal-only Linux demo", () => pair()],
    [
      "Original animated film",
      () =>
        openPanel(
          '<video controls playsinline autoplay src="/noir.mp4"><track default kind="captions" src="/noir.vtt"></video>',
          true,
        ),
    ],
    ["Documentation ↗", () => (location.href = "/docs")],
    ["Sudoloco home ↗", () => (location.href = "/")],
    ["Explore chapters ↗", () => (location.href = "/chapters")],
  ]) {
    if (
      started &&
      !main.dataset.camera &&
      ["Enter city", "Play voiced chase"].includes(label)
    )
      continue;
    const b = document.createElement("button");
    b.textContent = label;
    b.onclick = fn;
    sheet.append(b);
  }
}
$("menu").onclick = menu;
$("pairing").onclick = enterDesk;

function jump() {
  if (mode === "play" && !air) air = 0.001;
}
$("jump").onpointerdown = jump;
window.onkeydown = (e) => {
  if (mode === "desk") {
    if (e.code === "Escape") leaveDesk();
    return;
  }
  if (
    dialog.open ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.target.type === "range"
  )
    return;
  if (e.code === "Space" && e.target.tagName === "BUTTON" && mode !== "play")
    return;
  if (
    mode === "film" &&
    /^(Key[WASD]|Arrow(Left|Right|Up|Down))$/.test(e.code)
  ) {
    takeControl();
    if (mode === "desk") return;
  }
  if (!e.repeat) {
    if (e.code === "KeyV") $("view").click();
    if (e.code === "Escape") menu();
    if (
      mode === "title" &&
      started &&
      main.dataset.camera &&
      ["KeyW", "ArrowUp", "Space"].includes(e.code)
    )
      change("play");
    if (e.code === "Space") {
      e.preventDefault();
      if (mode === "film") $("pause").click();
      else jump();
    }
  }
  keys.add(e.code);
};
window.onkeyup = (e) => keys.delete(e.code);
window.onblur = () => {
  keys.clear();
  stopStick();
};
const stick = $("stick");
function stopStick() {
  joyX = joyY = 0;
  stick.firstChild.style.transform = "";
}
stick.onpointerdown = (e) => {
  stick.setPointerCapture(e.pointerId);
  stick.onpointermove(e);
};
stick.onpointermove = (e) => {
  if (!stick.hasPointerCapture(e.pointerId)) return;
  const r = stick.getBoundingClientRect(),
    x = e.clientX - r.x - r.width / 2,
    y = e.clientY - r.y - r.height / 2,
    n = max(36, hypot(x, y));
  joyX = x / n;
  joyY = -y / n;
  stick.firstChild.style.transform =
    "translate(" + joyX * 34 + "px," + -joyY * 34 + "px)";
};
stick.onlostpointercapture = stopStick;
let lx, ly;
canvas.onpointerdown = (e) => {
  if (mode === "film") takeControl();
  if (mode === "desk") return;
  canvas.setPointerCapture(e.pointerId);
  lx = e.clientX;
  ly = e.clientY;
};
canvas.onpointermove = (e) => {
  if (canvas.hasPointerCapture(e.pointerId)) {
    yaw -= (e.clientX - lx) * 0.005;
    pitch = clamp(pitch - (e.clientY - ly) * 0.004, -0.69, 0.88);
    lx = e.clientX;
    ly = e.clientY;
  }
};
function travel(world, dt) {
  const down = (...codes) => +codes.some((k) => keys.has(k));
  yaw += dt * 2 * (down("ArrowLeft") - down("ArrowRight"));
  const f = joyY + down("KeyW", "ArrowUp") - down("KeyS", "ArrowDown"),
    s = joyX + down("KeyD") - down("KeyA");
  const n = hypot(f, s),
    running = down("ShiftLeft", "ShiftRight") || hypot(joyX, joyY) > 0.82;
  speed = min(1, n) * (running ? 6 : air ? 3.25 : 1.9);
  const step = (speed * dt) / (n || 1);
  if (air) {
    air += dt / 0.82;
    if (air >= 1) air = 0;
  }
  pos.y = 4.9 * air * (1 - air);
  const hit = (x, z) =>
    world.obstacles.some(
      (o) =>
        abs(x - o.x) < o.w / 2 + 0.24 &&
        abs(z - o.z) < o.d / 2 + 0.24 &&
        pos.y < o.h,
    );
  const x = clamp(pos.x + step * (s * cos(yaw) - f * sin(yaw)), -6.42, 6.42);
  const z = clamp(pos.z - step * (f * cos(yaw) + s * sin(yaw)), -110, 12);
  $("hint").textContent = "";
  if (hit(pos.x, pos.z)) {
    // A short landing on a rail should eject the player to its nearest edge.
    const o = world.obstacles.find(
      (o) =>
        abs(pos.x - o.x) < o.w / 2 + 0.24 &&
        abs(pos.z - o.z) < o.d / 2 + 0.24 &&
        pos.y < o.h,
    );
    pos.z = o.z + (pos.z >= o.z ? 1 : -1) * (o.d / 2 + 0.25);
    return;
  }
  if (!hit(x, pos.z)) pos.x = x;
  if (!hit(pos.x, z)) pos.z = z;
  else $("hint").textContent = "Jump or go around";
  for (const c of world.cars)
    if (
      abs(c.mesh.position.z - pos.z) < c.halfLength + 0.22 &&
      abs(pos.x - c.mesh.position.x) < c.halfWidth + 0.22
    ) {
      pos.x = Math.sign(c.mesh.position.x) * 3.2;
      $("hint").textContent = "Watch the traffic!";
    }
  action = air ? "jump" : speed > 2 ? "run" : speed ? "walk" : "idle";
  const dist = max(0, Math.ceil(101 + pos.z));
  $("location").textContent =
    pos.z > -19
      ? "Live Peek"
      : pos.z > -36
        ? "The clinic"
        : pos.z > -48
          ? "Poker row"
          : pos.z > -64
            ? "Taco stand"
            : pos.z > -83
              ? "The alley"
              : "Hotel Root";
  $("goal").textContent = dist
    ? "Hotel Root · " + dist + " m"
    : "You made it home";
  $("progress").firstChild.style.width = 100 * (1 - min(1, dist / 107)) + "%";
  if (dist > 4) finished = false;
  if (!dist && !finished) {
    finished = true;
    menu();
    sheet.querySelector("h3").textContent = "Home at last";
    sheet.querySelector("p").textContent =
      "Open the desk to pair your phone, follow a build and inspect the changes.";
  }
}
async function boot() {
  started = true;
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!gl) {
    canvas.style.background = "center / cover url(/street.jpg)";
    $("loading").textContent = "Enable WebGL 2 to enter the city";
    $("enter").hidden = $("view").hidden = true;
    openPanel(
      '<video controls muted autoplay playsinline src="/noir.mp4"><track default kind="captions" src="/noir.vtt"></video>',
      true,
    );
    $("film").onclick = () =>
      openPanel(
        '<video autoplay playsinline controls src="/noir.mp4"></video>',
        true,
      );
    return;
  }
  const renderer = new T.WebGLRenderer({
    canvas,
    context: gl,
    antialias: true,
  });
  workspace = createWorkspace($("room"), leaveDesk, enterDesk);
  if (location.hash === "#desk") enterDesk(true);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(65, 1, 0.023, 185);
  scene.background = new T.Color(0x494949);
  scene.fog = new T.Fog(0x494949, 10, 84);
  const key = new T.DirectionalLight(0xffffff, 2.45);
  key.position.set(-4, 6, -7);
  scene.add(camera, key, new T.HemisphereLight(0xffffff, 0x555555, 1.7));
  const world = buildWorld(scene),
    props = buildProps(scene),
    actor = buildActor(scene);
  camera.add(actor.arms);
  const post = $("daxPost");
  post.onclick = () => {
    if (mode === "film") pauseFilm();
  };
  const handset = buildPhone(camera, post),
    papi = buildPapi(scene),
    table = buildTable(camera);
  let motion;
  try {
    motion = buildMotion(await (await fetch("/soma.json")).json());
    main.dataset.motion = "soma";
  } catch (err) {
    console.error(err);
    main.dataset.motion = "fallback";
  }
  const drops = new Float32Array(6 * 1750),
    geometry = new T.BufferGeometry();
  for (let i = 0; i < drops.length; i += 6) {
    drops[i] = Math.random() * 25 - 12.5;
    drops[i + 1] = Math.random() * 15;
    drops[i + 2] = Math.random() * 25 - 12.5;
  }
  const attr = new T.BufferAttribute(drops, 3);
  geometry.setAttribute("position", attr);
  const rain = new T.LineSegments(
    geometry,
    new T.LineBasicMaterial({
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    }),
  );
  rain.frustumCulled = false;
  scene.add(rain);
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    renderer.setPixelRatio(min(devicePixelRatio, Math.sqrt(1500000 / (w * h))));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);
  let prev = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    let dt = clamp((now - prev) / 1000, 0, 0.09);
    const lastFrame = prev;
    prev = now;
    if (dialog.open || document.hidden) return;
    if (mode === "film") {
      film(Math.max(0, (now - lastFrame) / 1000));
      if (time >= 103.2 && silent) {
        endFilm();
        return;
      }
      if (!deskShown && time >= 8 && time < 55) workspace.prepare();
      if (!deskShown && !paused && time >= 54.8 && time < 58) {
        voice.currentTime = time = 55.15;
        enterDesk(true);
      }
      if (paused) dt = 0;
      if (!scrubbed && mode === "film" && !(time >= 40.23 && time < 55)) {
        missions.update(pos, time, true);
      }
      $("control").textContent =
        time >= 40.23 && time < 55 ? "Use the desk ↗" : "Take control ↗";
    } else if (mode === "desk") deskClock += dt;
    else time += dt;
    const deskShot = mode === "film" && time >= 40.23 && time < 55;
    if (deskShot || mode === "desk") {
      $("daxPost").hidden = true;
      workspace.draw(
        renderer,
        deskShot ? time : deskClock,
        deskShot,
        $("insert"),
      );
      $("loading").textContent = "";
      return;
    }
    if (workspace.active) workspace.stop();
    world.update(time, dt, pos);
    if (mode === "play") {
      travel(world, dt);
      missions.update(pos, time);
    }
    props(
      time,
      (mode === "film" && (time < 77.36 || time >= 96.61)) ||
        (mode === "play" && missions.spared)
        ? { z: 0 }
        : pos,
    );
    papi(time, pos, mode);
    table(time, mode === "film");
    const holding = handset(time, first && mode === "film");
    const floor = -0.09 * (1 - T.MathUtils.smoothstep(abs(pos.x), 3.35, 3.55));
    const foot = pos.clone();
    foot.y += floor;
    actor.update(
      foot,
      yaw,
      time,
      motion?.(action, dt, speed, air),
      first,
      action,
    );
    if (holding) actor.arms.visible = false;
    const title = mode === "title",
      narrow = camera.aspect < 1;
    const side = first
      ? 0
      : title
        ? narrow
          ? -0.18
          : -0.69
        : narrow
          ? 0.23
          : 0.52;
    const back = first ? -0.08 : title ? 1.52 : 1.26;
    const bob = first
      ? sin(time * (action === "run" ? 18 : 11)) * min(speed * 0.007, 0.034)
      : 0;
    let targetX = pos.x + cos(yaw) * side + sin(yaw) * back;
    if (abs(pos.x) < 0.3 && !first && abs(sin(yaw)) < 0.1)
      targetX = clamp(targetX, -0.58, 0.58);
    camera.position.set(
      clamp(targetX, -6.62, 6.62),
      foot.y + (first ? 1.58 : 1.7) + bob,
      pos.z - sin(yaw) * side + cos(yaw) * back,
    );
    camera.rotation.set(
      pitch + (title ? 0.104 : 0),
      yaw + (title ? 0.095 : 0),
      0,
      "YXZ",
    );
    const goalFov = (narrow ? 78 : 65) + (action === "run" ? 6 : 0);
    camera.fov = T.MathUtils.damp(camera.fov, goalFov, 9, dt);
    camera.updateProjectionMatrix();
    rain.position.set(Math.floor(pos.x), 0, Math.floor(pos.z));
    for (let i = 0; i < drops.length; i += 6) {
      const y = (drops[i + 1] = (drops[i + 1] + 15 - dt * 13) % 15);
      drops[i + 3] = drops[i] + 0.032;
      drops[i + 4] = y + 0.18;
      drops[i + 5] = drops[i + 2];
    }
    attr.needsUpdate = true;
    renderer.render(scene, camera);
    Object.assign(main.dataset, {
      action,
      x: pos.x.toFixed(2),
      y: pos.y.toFixed(2),
      z: pos.z.toFixed(2),
      camera: first ? "first" : "shoulder",
    });
    $("loading").textContent = "";
  }
  if (
    mode === "title" &&
    !new URLSearchParams(location.search).has("manual") &&
    (!location.hash || location.hash === "#demo")
  ) {
    change("film", true);
  }
  requestAnimationFrame(frame);
}
if (location.hash.startsWith("#deskphone=")) joinDesk(main);
else if (location.hash.startsWith("#phone=")) pair(true);
else if (location.hash === "#linux") pair();
else if (location.hash === "#demo") demo();
else boot();

// A just-disconnected phone already has this pathname. Following the desk
// link in that tab only changes the fragment, so restore the city first.
window.addEventListener("hashchange", () => {
  if (location.hash !== "#desk" || mode === "desk") return;
  if (!workspace || dialog.open) location.reload();
  else enterDesk(true);
});
