import { readDecision, guestDecision } from "../decision.js";
import * as T from "three";
import QRCode from "qrcode";
import { buildDesk } from "./desk.js";
import { exercise, mountCompanion } from "./companion.js";
import { connect } from "../pair.js";

// Map a DOM rectangle onto the four projected screen corners. Keep the browser
// controls live so touch, keyboard, text selection and QR scans still work.
export function anchor(el, mesh, camera, w, h) {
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
const mini = '<img src="/icon-192x192.png" alt=""><strong>Sudoloco</strong>';
const start =
  '<div class="mobileWelcome">' +
  mini +
  '<span>02:13 AM &nbsp; · &nbsp; MATEO</span><h2>Bring your<br>desktop along.</h2><p>Follow notifications, see the active window and check what changed.</p><button id="virtual">Pair this iPhone ↗</button><small>Interactive preview · Demo data</small></div>';
const tips = {
  peek: "Live Peek · Watch the desktop",
  shell: "Quick Shell · Inspect the working tree",
  changes: "Changes · demo diff",
  activity: "Activity · Linux check",
  mute: "Slack notifications muted",
  unmute: "Slack notifications resumed",
  approved: "Demo approved",
  replied: "Replied without approval",
  denied: "Demo declined",
};
// A fixed-size raw frame keeps the opt-in preview limited to guest pixels.
// The digital display is local to the in-tab VM. There is no host capture.
const WIDTH = 400,
  HEIGHT = 300,
  FRAME_BYTES = (WIDTH * HEIGHT) / 2;
function previewCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  return canvas;
}
function packFrame(ctx, source) {
  ctx.drawImage(source, 0, 0, WIDTH, HEIGHT);
  const rgba = ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
  const pixels = new Uint8Array(FRAME_BYTES);
  const gray = (i) => ((rgba[i] * 3 + rgba[i + 1] * 6 + rgba[i + 2]) / 10) >> 4;
  for (let i = 0; i < pixels.length; i++)
    pixels[i] = (gray(i * 8) << 4) | gray(i * 8 + 4);
  return pixels;
}
function drawFrame(canvas, bytes) {
  const ctx = canvas.getContext("2d");
  const frame = ctx.createImageData(WIDTH, HEIGHT);
  const pixels = new Uint8Array(bytes);
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const byte = pixels[i >> 1];
    const level = (i % 2 ? byte & 15 : byte >> 4) * 17;
    frame.data[i * 4] = frame.data[i * 4 + 1] = frame.data[i * 4 + 2] = level;
    frame.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(frame, 0, 0);
}

export function createWorkspace(root, exit, joinFilm) {
  const room = buildDesk();
  root.innerHTML =
    '<section id="laptop"><div id="guest"></div><div id="deskTask"></div><div id="deskNotice" role="status"></div></section><section id="handset"></section><nav id="deskNav"><button data-focus="laptop">Laptop</button><button data-focus="phone">iPhone</button><button id="linkPhone">Pair my phone</button><button id="leaveDesk">Back ↗</button></nav>';
  root.insertAdjacentHTML(
    "beforeend",
    '<aside id="deskGuide" hidden><div role="status"><small></small><strong></strong></div><button type="button" id="takeDesk">Take control</button></aside>',
  );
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
    buildState = "booting",
    shareTimer,
    shareExpiry,
    noticeTimer,
    guide,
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
  const display = () =>
    ready && frame?.contentDocument?.querySelector("#screen canvas");
  function finishSharing() {
    if (shareTimer) {
      clearInterval(shareTimer);
      clearTimeout(shareExpiry);
      shareTimer = null;
      send("share-stop");
      $("linkPhone").textContent = "Pair again";
      $("linkPhone").style.cssText = "";
      $("linkPhone").onclick = link;
      notice("Linux sharing stopped");
    }
    if ($("shareLinux")) task.replaceChildren();
  }
  function startSharing() {
    if (connected !== "real" || !ready || !$("shareLinux") || document.hidden)
      return;
    const ctx = previewCanvas().getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    task.replaceChildren();
    $("linkPhone").textContent = "Stop sharing";
    $("linkPhone").style.cssText =
      "background:#fff;color:#000;text-shadow:none";
    $("linkPhone").onclick = finishSharing;
    const capture = () => {
      if (!ready || document.hidden || ws?.readyState !== 1) {
        finishSharing();
        return;
      }
      const source = display();
      if (source?.width && source.height && !ws.bufferedAmount)
        ws.send(packFrame(ctx, source));
    };
    shareTimer = setInterval(capture, 1050);
    shareExpiry = setTimeout(finishSharing, 60000);
    send("share-start");
    capture();
  }
  function offerSharing() {
    if (focus === "phone") setFocus("laptop");
    task.innerHTML =
      '<section class="deskWindow"><small>LIVE PEEK · VIEW ONLY</small><h2>Share Linux?</h2><p>Send the demo VM screen to your paired phone through the relay for one minute. Anything visible in the VM will appear on the phone.</p><button id="shareLinux">Share Linux</button><button id="keepPrivate">Keep private</button></section>';
    $("shareLinux").disabled = !ready;
    if (!ready) $("shareLinux").textContent = "Waiting for Linux…";
    $("shareLinux").onclick = startSharing;
    $("keepPrivate").onclick = () => {
      finishSharing();
      send("share-stop");
    };
  }
  function visibility() {
    if (document.hidden && shareTimer) finishSharing();
  }
  function build(state) {
    buildState = state;
    send(state === "booting" ? "booting" : "build-" + state);
    if (connected && state !== "booting") notice(exercise(state).title);
  }
  function guest(e) {
    if (e.origin !== location.origin || e.source !== frame?.contentWindow)
      return;
    if (e.data?.type === "sl-ready") {
      ready = true;
      if ($("shareLinux")) {
        $("shareLinux").disabled = false;
        $("shareLinux").textContent = "Share Linux";
      }
      send("ready");
      if (current === "interactive") notice("Linux desktop ready");
    } else if (
      e.data?.type === "sl-build" &&
      ["passed", "failed"].includes(e.data.state)
    ) {
      build(e.data.state);
    } else if (e.data?.type === "sl-request") {
      takeover();
      finishSharing();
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
    if (
      ["share-stop", "activity", "changes", "shell", "request"].includes(event)
    )
      finishSharing();
    if (event === "fix" || event === "break") {
      if (
        !ready ||
        pending ||
        buildState !== (event === "fix" ? "failed" : "passed")
      ) {
        // A guest-side edit can overtake a phone tap. Send the latest
        // state even when the requested transition no longer applies.
        send(buildState === "booting" ? "booting" : "build-" + buildState);
        return;
      }
      task.replaceChildren();
      build("checking");
      post(event === "fix" ? "sl-fix" : "sl-break");
      return;
    }
    const answer = readDecision(event);
    if (answer) {
      if (!pending) return;
      pending = false;
      frame?.contentWindow?.postMessage(guestDecision(answer), location.origin);
      send(answer.result);
      notice(
        tips[answer.result] + (answer.message ? " · " + answer.message : ""),
      );
    } else if (event === "request") {
      if (!pending) {
        task.replaceChildren();
        post("sl-start");
        notice(ready ? "Starting demo request…" : "Waiting for Linux…");
      }
    } else if (Object.hasOwn(tips, event)) {
      notice(tips[event]);
      if (["shell", "changes", "activity"].includes(event)) {
        task.replaceChildren();
        if (event === "shell" && ["failed", "passed"].includes(buildState)) {
          build("checking");
          post("sl-check");
        } else if (event === "changes" && ready) post("sl-diff");
        send(
          event === "shell"
            ? "terminal"
            : event === "changes"
              ? "editor"
              : "files",
        );
      } else if (event === "peek") {
        task.replaceChildren();
        if (connected === "real") offerSharing();
      }
    }
  }
  function resetPair() {
    takeover();
    finishSharing();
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
      app = mountCompanion(phone, incoming, display);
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
    if (buildState !== "booting") send("build-" + buildState);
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
      '<section class="deskWindow pairingCard"><div><small>ONE-USE INVITE · 10 MIN</small><h2>Pair your phone</h2><p>Scan to follow the Linux exercise and try its controls. Screen sharing starts only if you approve it here.</p><button id="useLocal">Use virtual iPhone</button><a id="deskInvite" target="_blank" rel="noopener" hidden>Open phone view ↗</a></div><canvas id="deskQR" hidden></canvas><span id="waiting">Connecting…</span></section>';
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
  // The guide only visits the local phone. User input cancels at capture
  // time without swallowing the event that hands control to the viewer.
  function takeover() {
    if (!guide) return;
    clearInterval(guide.interval);
    guide.abort.abort();
    guide = null;
    delete root.dataset.guide;
    $("deskGuide").hidden = true;
  }
  $("takeDesk").onclick = takeover;
  function watchInput(target) {
    if (!guide || !target) return;
    const options = {
      capture: true,
      passive: true,
      signal: guide.abort.signal,
    };
    for (const name of ["pointerdown", "keydown", "wheel", "touchstart"])
      target.addEventListener(
        name,
        (event) => {
          // Keep the button in place until its native click is complete.
          if (event.target !== $("takeDesk") || name === "wheel") takeover();
        },
        options,
      );
    target.addEventListener(
      "click",
      (e) => {
        if (e.isTrusted && e.target !== $("takeDesk")) takeover();
      },
      options,
    );
  }
  function startGuide(onDone) {
    const ui = $("deskGuide");
    const focused = () => setFocus("phone");
    const showBoth = () =>
      setFocus(innerWidth / innerHeight < 1.1 ? "phone" : "");
    const steps = [
      ["pair", "Pair the virtual iPhone", 2300],
      [
        "boot",
        "Start Linux in this tab",
        900,
        () => {
          paired("local");
          showBoth();
        },
        () => ready && buildState === "failed",
      ],
      ["activity", "A failed check lands in Activity", 3000, focused],
      [
        "changes",
        "Inspect the change to ui.rs",
        3200,
        () => app.guideStep("changes"),
      ],
      [
        "shell",
        "Run the check in Quick Shell",
        2500,
        () => app.guideStep("shell"),
        () => buildState === "failed",
      ],
      [
        "peek",
        "Watch Linux through Live Peek",
        3600,
        () => {
          showBoth();
          return app.guideStep("peek");
        },
        () => display()?.width >= 640,
      ],
      [
        "review",
        "Review the demo fix",
        1600,
        () => {
          focused();
          return app.guideStep("activity") && app.guideStep("changes");
        },
      ],
      [
        "repair",
        "Apply the fix in Linux",
        1600,
        () => app.guideStep("fix"),
        () => buildState === "passed",
      ],
      [
        "passed",
        "The check passes in Activity",
        3000,
        () => {
          showBoth();
          return app.guideStep("activity");
        },
      ],
    ];
    let index = -1,
      started = 0,
      confirmed;
    const tour = (guide = { abort: new AbortController() });
    watchInput(window);
    watchInput(frame?.contentWindow);
    ui.hidden = false;
    function tick() {
      if (guide !== tour || document.hidden) return;
      const now = performance.now();
      if (index >= 0) {
        if (pending || connected === "real" || now - started > 240000) {
          takeover();
          return;
        }
        const [, , duration, , confirmedByGuest] = steps[index];
        if (confirmedByGuest && !confirmedByGuest()) return;
        confirmed ??= now;
        if (now - confirmed < duration) return;
      }
      if (++index === steps.length) {
        takeover();
        onDone();
        return;
      }
      started = now;
      confirmed = undefined;
      const [id, title, , begin] = steps[index];
      root.dataset.guide = id;
      ui.querySelector("small").textContent =
        "Live demo  /  " + (index + 1) + " of " + steps.length;
      ui.querySelector("strong").textContent = title;
      if (begin?.() === false) takeover();
    }
    tour.interval = setInterval(tick, 100);
    tick();
  }
  function stop(keepGuest = false) {
    resetPair();
    clearTimeout(noticeTimer);
    note.textContent = "";
    if (!keepGuest) {
      window.removeEventListener("message", guest);
      document.removeEventListener("visibilitychange", visibility);
      frame?.remove();
      frame = null;
      ready = false;
      buildState = "booting";
    }
    task.replaceChildren();
    phone.replaceChildren();
    phone.style.visibility = "";
    root.hidden = true;
    current = "off";
  }
  // Warm the disposable guest behind the film. Leave it in the same DOM
  // parent so its session survives the transition to the interactive desk.
  function prepare() {
    if (frame) return;
    $("guest").hidden = true;
    frame = document.createElement("iframe");
    frame.title = "Disposable Linux desktop";
    frame.src = "/linux/desktop.html";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.onload = () => {
      watchInput(frame?.contentWindow);
      if (!ready) return;
      finishSharing();
      ready = false;
      build("booting");
    };
    window.addEventListener("message", guest);
    document.addEventListener("visibilitychange", visibility);
    $("guest").append(frame);
  }
  function enter(onDone) {
    stop(current !== "interactive");
    current = "interactive";
    root.hidden = false;
    root.dataset.cut = "interactive";
    setFocus(innerWidth / innerHeight < 1.1 ? "laptop" : "");
    $("linkPhone").textContent = "Pair my phone";
    prepare();
    $("guest").hidden = false;
    welcome();
    prompt();
    if (typeof onDone === "function") startGuide(onDone);
  }
  function cinematic(t) {
    if (current !== "film") {
      stop(true);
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
    prepare,
    stop,
    takeover,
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
  ws.binaryType = "arraybuffer";
  let app,
    preview,
    sharing = false,
    peeking = false;
  function display() {
    return preview;
  }
  display.remote = true;
  function forget() {
    sharing = false;
    preview = null;
  }
  const message = (text) =>
    (device.innerHTML =
      '<div class="mobileWelcome">' +
      mini +
      '<p role="status">' +
      text +
      '</p><a href="/?demo#desk">Start a desk demo ↗</a></div>');
  message("Joining the desktop…");
  ws.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) {
      if (peeking && sharing && data.byteLength === FRAME_BYTES) {
        preview ??= previewCanvas();
        drawFrame(preview, data);
      }
    } else if (data === "share-start" && peeking) {
      sharing = true;
    } else if (data === "share-stop") {
      forget();
      app?.receive(data);
    } else if (data === "paired") {
      device.replaceChildren();
      app = mountCompanion(
        device,
        (event) => {
          if (
            ["peek", "activity", "changes", "shell", "request"].includes(event)
          ) {
            peeking = event === "peek";
            forget();
          }
          if (ws.readyState === 1) {
            // Until the Linux result comes back, the old result must not
            // allow a conflicting edit on a high-latency connection.
            if (["shell", "fix", "break"].includes(event))
              app?.receive("build-checking");
            ws.send(event);
          }
        },
        display,
      );
    } else if (data === "unavailable")
      message("This invitation has expired or was already used.");
    else {
      if (data === "request" || data === "booting") forget();
      app?.receive(data);
    }
  };
  ws.onclose = () => {
    forget();
    app?.destroy();
    message("Demo ended. This invitation has expired or was already used.");
  };
}
