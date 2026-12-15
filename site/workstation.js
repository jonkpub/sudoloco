import QRCode from "qrcode";
const $ = (id) => document.getElementById(id);
const keys =
  "Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock F1 F2 F3 F4 F5 F6 F7 F8 F9 F10".split(
    " ",
  );
const keymap = {
  Home: 110,
  ArrowUp: 111,
  PageUp: 112,
  ArrowLeft: 113,
  ArrowRight: 114,
  End: 115,
  ArrowDown: 116,
  PageDown: 117,
  Insert: 118,
  Delete: 119,
  ControlRight: 105,
};
export function workstation(getPhone, isReady) {
  const box = $("computer"),
    root = $("showcase"),
    canvas = $("framebuffer"),
    ctx = canvas.getContext("2d"),
    status = $("status");
  const landing = "https://sudolo.co/";
  const prompt =
    "Install SudoLoco using the bundled setup.sh in this isolated Alpine demo. Generate the iroh QR and wait for phone approval.";
  let physicalInvite,
    agentCopy = "",
    agentTimer,
    tourTimer;
  const copy = $("copyAgent"),
    paste = $("pasteAgent"),
    quick = $("quickInstall");
  function copyInstructions(real) {
    agentCopy = prompt;
    if (real && navigator.clipboard)
      navigator.clipboard.writeText(prompt).catch(() => {});
    copy.textContent = "Copied to demo";
    if (phase === "copy") {
      paste.hidden = false;
      clearTimeout(agentTimer);
      agentTimer = setTimeout(pasteInstructions, 2500);
    }
  }
  function pasteInstructions() {
    if (phase !== "copy" || agentCopy !== prompt) return;
    step(
      "install",
      "OpenCode is running setup with an offline provider. This can take a minute.",
    );
    paste.hidden = true;
    quick.hidden = false;
    copy.hidden = true;
    send("install", agentCopy);
  }
  copy.onclick = () => copyInstructions(true);
  paste.onclick = pasteInstructions;
  quick.onclick = () => {
    send("quick");
    quick.hidden = true;
    status.textContent = "Installing directly in Alpine…";
  };
  function safari() {
    step("pwa", "Safari → Share → Add to Home Screen → Add");
    phone("safari", {
      title: document.querySelector("h1").innerText,
      summary: document.querySelector(".summary").textContent,
    });
  }
  function copiedTour() {
    input("s hide");
    step(
      "copy",
      "Copy the agent instructions here, then paste them into OpenCode.",
    );
    clearTimeout(agentTimer);
    agentTimer = setTimeout(() => copyInstructions(false), 2500);
  }
  let manual = false,
    offering;
  let worker,
    phase,
    invite,
    scanning = false,
    viewing = false,
    linked = false,
    room,
    remote = false,
    started = false,
    deadline = 0,
    last = 0;
  const send = (type, data) => worker?.postMessage({ type, data });
  const input = (s) => send("input", s + "\n");
  const phone = (kind, value) =>
    getPhone()?.contentWindow.postMessage({ kind, value }, location.origin);
  const tourButton = $("playTour");
  const capture = $("captureMode");
  capture.onchange = () => {
    if (!linked) return;
    capture.disabled = true;
    status.textContent = "Saving the screenshot rule in Alpine…";
    send("capture", capture.value);
  };
  const linkedText =
    "Paired over iroh · Forwarding enabled. Try Quick Shell, Live Peek or a key below.";
  function stopTour() {
    if (!tourTimer) return;
    clearTimeout(tourTimer);
    tourTimer = null;
    tourButton.textContent = "Play tour";
    if (linked) status.textContent = linkedText;
  }
  function playTour() {
    const steps = [
      ["settings", "Settings · Choose a guest screenshot rule below."],
      ["activity", "Activity · See a notification arrive from Linux."],
      ["shell", "Quick Shell · Run uname -sm on the desktop."],
      ["peek", "Live Peek · Watch the Linux desktop from your phone."],
      ["vault", "Deadbolt · Explore the vault."],
      [
        "activity",
        "Pour · Try Sip, Serve and Vault to see the other animations.",
      ],
    ];
    tourButton.textContent = "Stop tour";
    function next() {
      if (!linked || !steps.length) return stopTour();
      const [screen, text] = steps.shift();
      phone("tour", screen);
      status.textContent = text;
      if (screen === "activity") {
        if (steps.length) send("test");
        else document.querySelector('[data-fx="0"]').click();
      }
      tourTimer = setTimeout(next, 4600);
    }
    tourTimer = setTimeout(next, 1800);
  }
  tourButton.onclick = () => (tourTimer ? stopTour() : playTour());
  for (const type of ["pointerdown", "keydown"])
    document.addEventListener(
      type,
      (e) => {
        if (!tourButton.contains(e.target)) stopTour();
      },
      true,
    );
  function step(id, text) {
    tourButton.hidden = id !== "linked" || remote;
    $("captureRule").hidden = tourButton.hidden;
    if (id !== "linked") stopTour();
    phase = box.dataset.phase = id;
    status.textContent = text;
    $("retry").hidden = !["site", "pair", "reconnect"].includes(id);
    $("retry").textContent =
      id === "reconnect" ? "Retry pairing" : "Scan again";
    $("physical").hidden = !room || !["pair", "pending"].includes(id) || remote;
  }
  function stopScan() {
    scanning = false;
    root.classList.remove("lift");
    phone("stop");
  }
  function scan() {
    if (
      manual ||
      !isReady() ||
      !["site", "pair"].includes(phase) ||
      remote ||
      scanning
    )
      return;
    scanning = true;
    deadline = performance.now() + 14000;
    root.classList.add("lift");
    phone("scan", phase);
  }
  function showCode() {
    const qr = QRCode.create(manual ? physicalInvite : invite, {
      errorCorrectionLevel: "L",
    });
    if (qr.modules.size > 89) return fail("Pairing code too large");
    input("q " + qr.modules.size + " " + qr.modules.data.join(""));
  }
  function pair() {
    showCode();
    step(
      "pair",
      "In SudoLoco, choose Pair via QR Code and scan the iroh link on the desktop.",
    );
    if (remote) send("connect");
    else scan();
  }
  function fail(reason) {
    stopScan();
    step("error", reason);
    $("loading").hidden = false;
    $("loading").textContent = reason;
  }
  function socket(join) {
    const url = new URL(join ? "/pair/join" : "/pair/open", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return join ? new WebSocket(url, "sl." + join) : new WebSocket(url);
  }
  function offer() {
    if (
      !isSecureContext ||
      ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    )
      return;
    offering?.close();
    const ws = (offering = socket());
    ws.onmessage = ({ data }) => {
      if (ws !== offering) return;
      if (/^invite:[a-f0-9]{64}$/.test(data)) {
        room = ws;
        physicalInvite = location.origin + "/#join=" + data.slice(7);
        if (phase === "pair" || phase === "pending")
          $("physical").hidden = false;
      } else if (data === "paired" && room === ws) {
        manual = false;
        remote = true;
        stopScan();
        expand(false);
        $("physical").hidden = true;
        if (phase === "pending") ws.send("request");
        else if (phase === "pair") send("connect");
      } else if (
        remote &&
        phase === "pending" &&
        ["approve", "deny"].includes(data)
      )
        send(data === "approve" ? "allow" : "deny");
    };
    ws.onclose = () => {
      if (room !== ws) return;
      room = null;
      manual = false;
      remote = false;
      $("physical").hidden = true;
      if (phase === "pending") phone("link");
      if (phase === "pair") {
        offer();
        pair();
      }
    };
  }
  // A close-up of the same WebP and skewed live screen as the page. The
  // phone receives only pixels and has no access to the invitation string.
  const lens = document.createElement("canvas");
  lens.width = 640;
  lens.height = 480;
  function camera() {
    const g = lens.getContext("2d"),
      img = box.querySelector("img");
    if (phase === "pair" || !img.naturalWidth || box.classList.contains("big"))
      return canvas;
    g.fillStyle = "#f5f3ed";
    g.fillRect(0, 0, 640, 480);
    const w = 1220,
      h = w * 0.8,
      x = 320 - w * 0.4225,
      y = 240 - h * 0.4075 - 22;
    g.drawImage(img, x, y, w, h);
    g.save();
    g.translate(x + w * 0.199, y + h * 0.209);
    g.transform(1, 0.0826, 0, 1, 0, 0);
    g.drawImage(canvas, 0, 0, w * 0.447, h * 0.397);
    g.restore();
    return lens;
  }
  function guest({ data: { type, data } }) {
    switch (type) {
      case "progress":
        $("loading").textContent += "\n" + data;
        step("starting", data);
        break;
      case "booted":
        invite = landing;
        showCode();
        step("site", "Scan sudolo.co to open the site in Safari.");
        scan();
        break;
      case "agentError":
        if (phase === "install") quick.click();
        break;
      case "installer":
        root.dataset.installer = data;
        break;
      case "installed":
        invite = data;
        quick.hidden = true;
        copy.hidden = false;
        copy.textContent = "Copy agent instructions";
        pair();
        break;
      case "paired":
        root.dataset.transport = "iroh";
        break;
      case "denied":
        invite = data;
        delete root.dataset.transport;
        remote = false;
        room?.send("denied");
        room?.close();
        room = null;
        offer();
        pair();
        break;
      case "request":
        input("s pending");
        step(
          "pending",
          remote ? "Approve on your phone." : "Approve forwarding in Activity.",
        );
        if (remote) room.send("request");
        else phone("link");
        break;
      case "configured":
      case "linked":
        capture.value = data.includes("ActiveWindow")
          ? "window"
          : data.includes("FullDisplay")
            ? "display"
            : "off";
        capture.disabled = false;
        if (type === "configured") {
          status.textContent =
            "Saved in Alpine · Guest screenshots " +
            capture.selectedOptions[0].text.toLowerCase();
          break;
        }
        linked = true;
        input("s linked");
        step("linked", linkedText);
        phone("linked");
        if (!remote && !matchMedia("(prefers-reduced-motion: reduce)").matches)
          playTour();
        if (remote) room.send("approved");
        else offering?.close();
        break;
      case "notice":
        if (linked) phone("notice", data);
        break;
      case "ok":
      case "fail":
        phone(type, data);
        break;
      case "failure":
        if (phase === "handshake")
          step("reconnect", "Pairing failed. Retry with a new invitation.");
        else fail(data);
        break;
      case "pixels": {
        $("loading").hidden = true;
        ctx.putImageData(
          new ImageData(
            new Uint8ClampedArray(data.data),
            data.width,
            data.height,
          ),
          0,
          0,
        );
        const now = performance.now();
        if (scanning && now > deadline) {
          stopScan();
          status.textContent =
            "Scan paused. Bring the setup window forward and scan again.";
        }
        if ((scanning || (viewing && linked)) && now - last > 200) {
          last = now;
          const kind = scanning ? "camera" : "frame";
          createImageBitmap(scanning ? camera() : canvas).then((image) => {
            if (getPhone())
              getPhone().contentWindow.postMessage(
                { kind, image },
                location.origin,
                [image],
              );
            else image.close();
          });
        }
        break;
      }
    }
  }
  const join = location.hash.match(/^#join=([a-f0-9]{64})$/)?.[1];
  let pending = false;
  function start() {
    if (started) return;
    started = true;
    if (join) {
      document.documentElement.classList.add("companion");
      history.replaceState(null, "", "/");
      room = socket(join);
      room.onmessage = ({ data }) => {
        if (data === "request") {
          status.textContent = "Approve or decline the request above.";
          pending = true;
          if (isReady()) {
            pending = false;
            phone("link");
          }
        }
        if (data === "denied") {
          pending = false;
          status.textContent = "Request declined.";
        }
        if (data === "approved") {
          pending = false;
          phone("linked");
          status.textContent = "Connected to the Linux demo.";
        }
      };
      room.onclose = () =>
        (status.textContent = "Session ended. Scan a fresh code to reconnect.");
      status.textContent = "Connecting to the Linux demo…";
      return;
    }
    offer();
    step("boot", "Booting Alpine Linux and X11…");
    $("loading").textContent = "Unkernel / ARM64\nBooting Linux…";
    worker = new Worker("/guest-worker.js", { type: "module" });
    worker.onmessage = guest;
    worker.onerror = (e) => fail(e.message || "Linux failed to start");
    send("boot");
  }
  setInterval(() => {
    if (worker && !document.hidden && phase !== "boot" && phase !== "error")
      send("frame");
  }, 110);
  $("restartVM").onclick = () => {
    clearTimeout(agentTimer);
    stopTour();
    delete root.dataset.transport;
    delete root.dataset.installer;
    copy.hidden = false;
    copy.textContent = "Copy agent instructions";
    quick.hidden = paste.hidden = true;
    agentCopy = "";
    worker?.terminate();
    worker = null;
    started = false;
    manual = linked = viewing = remote = false;
    offering?.close();
    room = null;
    stopScan();
    step("boot", "Restarting Linux…");
    ctx.clearRect(0, 0, 640, 480);
    $("loading").hidden = false;
    $("loading").textContent = "Starting Linux…";
    $("resetPhone").click();
  };
  $("retry").onclick = () => {
    manual = false;
    stopScan();
    if (phase === "reconnect") {
      step("renew", "Generating a fresh invitation…");
      send("disconnect");
    } else if (phase === "site") {
      showCode();
      scan();
    } else pair();
  };
  $("physical").onclick = () => {
    manual = true;
    stopScan();
    remote = false;
    showCode();
    step("pair", "Scan the code with your phone camera.");
    box.classList.add("big");
    $("maximize").textContent = "Restore desktop";
  };
  function expand(on) {
    box.classList.toggle("big", on);
    $("maximize").textContent = on ? "Restore desktop" : "Expand desktop";
  }
  $("maximize").onclick = () => expand(!box.classList.contains("big"));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") expand(false);
  });
  function move(e) {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const h = box.classList.contains("big")
      ? 0
      : r.width * Math.tan((4.72 * Math.PI) / 180);
    const y = (e.clientY - r.top - x * h) / (r.height - h);
    input("m " + Math.round(x * 639) + " " + Math.round(y * 479));
  }
  canvas.onpointerdown = (e) => {
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    move(e);
    input("b " + (e.button + 1) + " 1");
  };
  canvas.onpointermove = move;
  canvas.onpointerup = (e) => {
    input("b " + (e.button + 1) + " 0");
    const r = canvas.getBoundingClientRect(),
      x = (e.clientX - r.left) / r.width,
      y = (e.clientY - r.top) / r.height;
    if (x > 0.22 && x < 0.46 && y < 0.09)
      setTimeout(() => input("m 240 185"), 350);
  };
  canvas.onpointercancel = () => input("b 1 0");
  canvas.oncontextmenu = (e) => e.preventDefault();
  const held = new Set();
  const keyboard = $("keyboard");
  function typeChar(char) {
    const base = "1234567890-=[];'`\\,./";
    const shifted = '!@#$%^&*()_+{}:"~|<>?';
    let shift = shifted.includes(char) || /^[A-Z]$/.test(char);
    if (shifted.includes(char)) char = base[shifted.indexOf(char)];
    const code = /^[a-z]$/i.test(char)
      ? "Key" + char.toUpperCase()
      : char === " "
        ? "Space"
        : char === "\n"
          ? "Enter"
          : keys[
              [
                1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 25, 26, 38, 39, 40, 42,
                50, 51, 52,
              ][base.indexOf(char)]
            ];
    const k = keys.indexOf(code) + 9;
    if (k < 9) return;
    if (shift) input("k 50 1");
    input("k " + k + " 1");
    input("k " + k + " 0");
    if (shift) input("k 50 0");
  }
  keyboard.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      for (const char of keyboard.value + "\n") typeChar(char);
      keyboard.value = "";
    }
  };

  canvas.onkeydown = canvas.onkeyup = (e) => {
    if (e.key === "Escape" && box.classList.contains("big")) {
      expand(false);
      return;
    }
    const k = keymap[e.code] ?? keys.indexOf(e.code) + 9;
    if (k < 9 || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "keydown") held.add(k);
    else held.delete(k);
    input("k " + k + " " + Number(e.type === "keydown"));
  };
  canvas.onblur = () => {
    for (const k of held) input("k " + k + " 0");
    held.clear();
  };
  return {
    start,
    ready() {
      if (join && pending) {
        pending = false;
        phone("link");
      } else if (phase === "pwa" && !join) safari();
      else scan();
    },
    phoneReset() {
      stopScan();
      viewing = false;
      if (phase === "pending" || linked || phase === "reconnect") {
        stopTour();
        linked = false;
        step("renew", "Generating a fresh invitation…");
        send("disconnect");
      }
    },
    receive(type, data) {
      if (join) {
        if (type === "shell")
          phone("fail", "This session supports approval only.");
        if (room.readyState === 1 && ["allow", "deny"].includes(type)) {
          room.send(type === "allow" ? "approve" : "deny");
          pending = false;
        }
        return;
      }
      if (type === "takeover") return stopTour();
      if (type === "added" && phase === "pwa") {
        copiedTour();
        return;
      }
      if (type === "scan" && scanning && phase === "site" && data === landing) {
        stopScan();
        safari();
        return;
      }
      if (type === "scan" && scanning && data === invite && phase === "pair") {
        stopScan();
        step("handshake", "Pairing the phone over iroh…");
        send("connect");
      }
      if (type === "view") viewing = !!data;
      if (
        !manual &&
        !remote &&
        phase === "pending" &&
        ["allow", "deny"].includes(type)
      )
        send(type);
      if (type === "shell" && linked && !remote && typeof data === "string")
        send(type, data);
      else if (type === "shell")
        phone("fail", "Quick Shell requires the paired virtual phone.");
    },
  };
}
