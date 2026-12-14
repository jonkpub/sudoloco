import * as T from "three";
import QRCode from "qrcode";
import { buildDesk } from "./desk.js";
import { mountCompanion } from "./companion.js";
import { connect } from "../pair.js";

// Map a DOM rectangle onto the four projected screen corners. Keep the browser
// controls live so touch, keyboard, text selection and QR scans still work.
function anchor(el, mesh, camera, w, h) {
  const { width, height } = mesh.geometry.parameters;
  function point(x, y) {
    const p = mesh
      .localToWorld(new T.Vector3(x * width, y * height, 0))
      .project(camera);
    return [((1 + p.x) * w) / 2, ((1 - p.y) * h) / 2];
  }
  const [a, b] = point(-0.5, 0.5),
    [c, d] = point(0.5, 0.5),
    [e, f] = point(0.5, -0.5),
    [g, i] = point(-0.5, -0.5);
  const dx = a - c + e - g,
    dy = b - d + f - i,
    det = (c - e) * (i - f) - (g - e) * (d - f);
  const u = (dx * (i - f) - dy * (g - e)) / det,
    v = (dy * (c - e) - dx * (d - f)) / det;
  const W = el.offsetWidth,
    H = el.offsetHeight;
  // WebKit flattens perspective on filtered parents. Use the two midlines
  // for an affine fit so the display stays inside the moving bezel.
  if (
    CSS.supports("-webkit-touch-callout", "none") ||
    (/AppleWebKit/.test(navigator.userAgent) &&
      !/(Chrome|Chromium)/.test(navigator.userAgent))
  ) {
    const X = (c + e - a - g) / 2,
      Y = (d + f - b - i) / 2,
      L = (g + e - a - c) / 2,
      M = (i + f - b - d) / 2;
    el.style.transform =
      "matrix(" +
      [
        X / W,
        Y / W,
        L / H,
        M / H,
        (a + c + e + g) / 4 - (X + L) / 2,
        (b + d + f + i) / 4 - (Y + M) / 2,
      ].join(",") +
      ")";
    return;
  }
  el.style.transform =
    "matrix3d(" +
    [
      (c - a + u * c) / W,
      (d - b + u * d) / W,
      0,
      u / W,
      (g - a + v * g) / H,
      (i - b + v * i) / H,
      0,
      v / H,
      0,
      0,
      1,
      0,
      a,
      b,
      0,
      1,
    ].join(",") +
    ")";
}
const screen = (target, width, height) =>
  (target.style.transform =
    "translate(-50%,-50%) scale(" +
    Math.min((innerWidth - 24) / width, (innerHeight - 150) / height) +
    ")");
const mini = '<img src="/hat.svg" alt=""><strong>Sudoloco</strong>';
const start =
  '<div class="mobileWelcome">' +
  mini +
  '<span>02:13 AM &nbsp; · &nbsp; MATEO</span><h2>Bring your<br>desktop along.</h2><p>Follow notifications, see the active window and check what changed.</p><button id="virtual">Pair this iPhone ↗</button><small>Interactive preview · Demo data</small></div>';
const tips = {
  peek: "Live Peek · Watch the desktop",
  shell: "Quick Shell · Inspect the working tree",
  changes: "Changes · One file modified",
  activity: "Activity · Build failed",
  mute: "Slack notifications muted",
  unmute: "Slack notifications resumed",
  approved: "Demo approved",
  denied: "Demo denied",
};
function fixture(action) {
  const preview =
    action === "changes"
      ? "git diff -- crates/app/src/ui.rs\n@@ -112 @@\n− let tab_bar = tab_bar(s, k, bottom);\n+ let tab_bar = tab_bar(s, k, [top, right, bottom, left]);"
      : action === "shell"
        ? "git status -sb\n## main...origin/main\n M crates/app/src/ui.rs"
        : "cargo test\nBuild failed · Check the last change to ui.rs\n1 file changed";
  return (
    '<section class="deskWindow"><small>SUDOLOCO-TEST &nbsp; / &nbsp; SAMPLE PROJECT</small><h2>' +
    tips[action].split(" · ")[0] +
    "</h2><pre>~/sudoloco $ " +
    preview +
    "</pre><button data-hide>Back to Linux ↗</button></section>"
  );
}
export function createWorkspace(root, exit, joinFilm) {
  const room = buildDesk();
  root.innerHTML =
    '<section id="laptop"><div id="guest"></div><div id="deskTask"></div><div id="deskNotice" role="status"></div></section><section id="handset"></section><nav id="deskNav"><button data-focus="laptop">Laptop</button><button data-focus="phone">iPhone</button><button id="linkPhone">Pair my phone</button><button id="leaveDesk">Back ↗</button></nav>';
  const $ = (id) => root.querySelector("#" + id);
  const laptop = $("laptop"),
    phone = $("handset"),
    task = $("deskTask"),
    note = $("deskNotice");
  let connected,
    ws,
    app,
    focus = "",
    frame,
    ready = false,
    pending = false,
    noticeTimer,
    current = "off";
  const post = (type, approved) =>
    frame?.contentWindow?.postMessage({ type, approved }, location.origin);
  function notice(text) {
    clearTimeout(noticeTimer);
    note.textContent = text;
    noticeTimer = setTimeout(() => (note.textContent = ""), 3200);
  }
  function send(event) {
    if (connected === "local") app?.receive(event);
    else if (connected === "real" && ws?.readyState === 1) ws.send(event);
  }
  function guest(e) {
    if (e.origin !== location.origin || e.source !== frame?.contentWindow)
      return;
    if (e.data?.type === "sl-ready") {
      ready = true;
      send("ready");
      notice("Linux desktop ready");
    } else if (e.data?.type === "sl-request") {
      if (!connected) {
        post("sl-decision", false);
        return;
      }
      pending = true;
      send("request");
      notice("Waiting for your phone");
    } else if (e.data?.type === "sl-cancel") {
      pending = false;
      send("denied");
    }
  }
  function incoming(event) {
    if (!connected) return;
    if (event === "approve" || event === "deny") {
      if (!pending) return;
      pending = false;
      post("sl-decision", event === "approve");
      const reply = event === "approve" ? "approved" : "denied";
      send(reply);
      notice(tips[reply]);
    } else if (event === "request") {
      if (!pending) {
        task.replaceChildren();
        post("sl-start");
        notice(ready ? "Starting demo request…" : "Waiting for Linux…");
      }
    } else if (Object.hasOwn(tips, event)) {
      notice(tips[event]);
      if (["shell", "changes", "activity"].includes(event)) {
        task.innerHTML = fixture(event);
        task.querySelector("button").onclick = () => task.replaceChildren();
        send(
          event === "shell"
            ? "terminal"
            : event === "changes"
              ? "editor"
              : "files",
        );
      } else if (event === "peek") task.replaceChildren();
    }
  }
  function resetPair() {
    if (pending) post("sl-decision", false);
    pending = false;
    if (ws) {
      ws.onmessage = ws.onclose = null;
      ws.close();
      ws = null;
    }
    app?.destroy();
    app = null;
    connected = null;
  }
  function setFocus(value) {
    focus = value;
    root.dataset.focus = value;
    root
      .querySelectorAll("[data-focus]")
      .forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.focus === value)),
      );
  }
  function paired(kind) {
    connected = kind;
    task.replaceChildren();
    phone.replaceChildren();
    if (kind === "local") {
      app = mountCompanion(
        phone,
        incoming,
        () => ready && frame?.contentDocument?.querySelector("#screen canvas"),
      );
      if (innerWidth / innerHeight < 1.1 || focus === "laptop")
        setFocus("phone");
    } else {
      phone.innerHTML =
        '<div class="mobileWelcome">' +
        mini +
        '<h2>Connected.</h2><p>Use your own phone to explore the app.</p><button id="switchLocal">Use this iPhone</button></div>';
      $("switchLocal").onclick = local;
      setFocus(innerWidth / innerHeight < 1.1 ? "laptop" : "");
    }
    $("linkPhone").textContent =
      kind === "local" ? "Pair my phone" : "Pair again";
    if (ready) send("ready");
    notice("Paired · sudoloco-test");
  }
  function local() {
    resetPair();
    paired("local");
  }
  function welcome() {
    phone.innerHTML = start;
    $("virtual").onclick = local;
  }
  function link() {
    resetPair();
    welcome();
    if (innerWidth / innerHeight < 1.1 || focus === "phone") setFocus("laptop");
    task.innerHTML =
      '<section class="deskWindow pairingCard"><div><small>ONE-USE INVITE · 10 MIN</small><h2>Pair your phone</h2><p>Scan with your camera. Your phone gets sample windows and alerts. For live Linux video, use the virtual iPhone.</p><button id="useLocal">Use virtual iPhone</button><a id="deskInvite" target="_blank" rel="noopener" hidden>Open phone view ↗</a></div><canvas id="deskQR" hidden></canvas><span id="waiting">Connecting…</span></section>';
    $("useLocal").onclick = local;
    invite(false);
  }
  function invite(movie) {
    ws = connect();
    ws.onmessage = ({ data }) => {
      if (data.startsWith("invite:")) {
        const href = location.origin + "/#deskphone=" + data.slice(7);
        if (movie) {
          const code = task.querySelector("canvas");
          QRCode.toCanvas(code, href, { width: 295, margin: 4 });
          code.dataset.invite = "ready";
          return;
        }
        $("deskInvite").href = href;
        $("deskInvite").hidden = false;
        $("waiting").hidden = true;
        QRCode.toCanvas($("deskQR"), href, { width: 320, margin: 4 });
        $("deskQR").hidden = false;
      } else if (data === "paired") {
        if (current === "film") {
          // Retain the one-use connection across the film → interactive cut.
          const socket = ws;
          ws = null;
          joinFilm();
          ws = socket;
        }
        paired("real");
      } else incoming(data);
    };
    ws.onclose = () => {
      resetPair();
      if (current === "film") {
        delete task.querySelector("canvas").dataset.invite;
        return;
      }
      welcome();
      prompt();
      notice("Phone disconnected · Pair again");
    };
  }
  function prompt() {
    task.innerHTML =
      '<section class="deskWindow"><small>02:13 AM &nbsp; / &nbsp; MATEO’S APARTMENT</small><h2>Pair a device</h2><p>Follow build alerts, open Live Peek and review changes from your phone.</p><div><button id="useLocal">Use virtual iPhone</button><button id="useReal">Scan with my phone</button></div><button class="bare" id="guestOnly">Explore Linux first →</button></section>';
    $("useLocal").onclick = local;
    $("useReal").onclick = link;
    $("guestOnly").onclick = () => task.replaceChildren();
  }
  $("linkPhone").onclick = link;
  $("leaveDesk").onclick = exit;
  root
    .querySelectorAll("[data-focus]")
    .forEach(
      (b) =>
        (b.onclick = () =>
          setFocus(
            focus === b.dataset.focus && innerWidth / innerHeight >= 1.1
              ? ""
              : b.dataset.focus,
          )),
    );
  function stop() {
    resetPair();
    clearTimeout(noticeTimer);
    note.textContent = "";
    window.removeEventListener("message", guest);
    frame?.remove();
    frame = null;
    ready = false;
    task.replaceChildren();
    phone.replaceChildren();
    phone.style.visibility = "";
    root.hidden = true;
    current = "off";
  }
  function enter() {
    stop();
    current = "interactive";
    root.hidden = false;
    root.dataset.cut = "interactive";
    setFocus(innerWidth / innerHeight < 1.1 ? "laptop" : "");
    $("linkPhone").textContent = "Pair my phone";
    frame = document.createElement("iframe");
    frame.title = "Disposable Linux desktop";
    frame.src = "/linux/desktop.html";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    window.addEventListener("message", guest);
    $("guest").append(frame);
    welcome();
    prompt();
  }
  function cinematic(t) {
    if (current !== "film") {
      stop();
      root.hidden = false;
      root.dataset.cut = current = "film";
      setFocus("");
      task.innerHTML =
        '<section class="deskWindow filmConsole"><small>MATEO@SUDOLOCO-TEST &nbsp; / &nbsp; ~/sudoloco</small><pre></pre><canvas></canvas></section>';
      invite(true);
      phone.innerHTML =
        '<div class="mobileWelcome">' +
        mini +
        "<h2>02:13</h2><p>Home · Sudoloco</p></div>";
    }
    const typed = "sudo sudoloco qr".slice(
      0,
      Math.max(0, Math.floor((t - 40.65) * 8)),
    );
    const available = task.querySelector("canvas").dataset.invite;
    task.querySelector("pre").textContent =
      "$ " +
      typed +
      (t < 43
        ? "▌"
        : t < 52.4
          ? "\n\nPair via QR code\n\nsudoloco-test\n\nScan to try the demo"
          : "\n\niPhone paired ✓\n\nNotifications online\nLive Peek ready\nQuick Shell ready");
    task.querySelector("canvas").hidden = t < 43 || t >= 52.4 || !available;
    if (!available && t >= 43 && t < 52.4)
      task.querySelector("pre").textContent =
        "$ " + typed + "\n\nChoose Try the desk for interactive setup.";
    phone.style.visibility = t >= 43 && t < 55 ? "hidden" : "";
  }
  function draw(renderer, t, film, insert) {
    if (film) cinematic(t);
    const w = innerWidth,
      h = innerHeight,
      ratio = w / h;
    room.camera.clearViewOffset();
    room.update(t, ratio);
    if (film && ratio >= 1.1) {
      const pull = 1 - T.MathUtils.smoothstep(t, 41.2, 44.4);
      const z = 1 + 0.46 * pull;
      room.camera.setViewOffset(
        w * z,
        h * z,
        w * (z - 1) * 0.08,
        h * (z - 1) * 0.29,
        w,
        h,
      );
    }
    renderer.render(room.scene, room.camera);
    const layer = film && t >= 43 && t < 55 ? insert : phone;
    const narrow = ratio < 1.1;
    const zoom = film
      ? narrow
        ? t < 43
          ? "laptop"
          : "phone"
        : ""
      : focus || (narrow ? "laptop" : "");
    root.dataset.zoom = zoom;
    laptop.inert = zoom === "phone";
    phone.hidden = zoom === "laptop";
    if (zoom)
      screen(
        zoom === "laptop" ? laptop : layer,
        zoom === "laptop" ? 960 : 360,
        zoom === "laptop" ? 600 : 740,
      );
    else {
      anchor(laptop, room.laptop, room.camera, w, h);
      anchor(layer, room.phone, room.camera, w, h);
    }
  }
  return {
    enter,
    stop,
    draw,
    get active() {
      return current !== "off";
    },
  };
}

export function joinDesk(root) {
  const id = location.hash.slice("#deskphone=".length);
  history.replaceState(null, "", location.pathname);
  root.innerHTML = '<div id="remote"></div>';
  const device = root.firstChild;
  function resize() {
    device.style.transform =
      "translate(-50%,-50%) scale(" +
      Math.min(innerWidth / 360, innerHeight / 740) +
      ")";
  }
  window.addEventListener("resize", resize);
  resize();
  const ws = connect(id);
  let app;
  const message = (text) =>
    (device.innerHTML =
      '<div class="mobileWelcome">' +
      mini +
      '<p role="status">' +
      text +
      '</p><a href="/#desk">Start a desk demo ↗</a></div>');
  message("Joining the desktop…");
  ws.onmessage = ({ data }) => {
    if (data === "paired") {
      device.replaceChildren();
      app = mountCompanion(device, (event) => {
        if (ws.readyState === 1) ws.send(event);
      });
    } else if (data === "unavailable")
      message("This invitation has expired or was already used.");
    else app?.receive(data);
  };
  ws.onclose = () => {
    app?.destroy();
    message("Demo ended. This invitation has expired or was already used.");
  };
}
