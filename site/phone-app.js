// The website owns the bezel and workstation. The iframe owns the app's event
// loop, including keyboard focus, scrolling, gestures and the Rune canvas.
import { workstation } from "./workstation.js";
const $ = (id) => document.getElementById(id);
const states = Object.fromEntries(
  "pending approved declined activity audit settings vault unlocked peek shell devices"
    .split(" ")
    .map((k) => [k, true]),
);
export function mountPhone() {
  const root = $("showcase"),
    glass = $("nativeGlass");
  const bar = $("barTemplate")
    .content.querySelector(".statusbar")
    .cloneNode(true);
  bar.querySelector("span").removeAttribute("id");
  bar.setAttribute("aria-hidden", "true");
  glass.prepend(bar);
  let frame, timeout, screen, blob;
  const desktop = workstation(
    () => frame,
    () => !!states[screen],
  );
  function detach(on) {
    root.classList.toggle("detached", on);
    $("floatPhone").textContent = on ? "Reattach phone" : "Pop out phone";
    const d = glass.parentElement;
    d.style.removeProperty("left");
    d.style.removeProperty("top");
  }
  $("floatPhone").onclick = () => detach(!root.classList.contains("detached"));
  $("dockPhone").onclick = () => detach(false);
  const handle = $("grabPhone"),
    device = glass.parentElement;
  handle.onpointerdown = (e) => {
    if (e.target.closest("button")) return;
    const r = device.getBoundingClientRect();
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = (v) => {
      device.style.left =
        Math.max(
          0,
          Math.min(innerWidth - r.width, r.left + v.clientX - e.clientX),
        ) + "px";
      device.style.top =
        Math.max(
          44,
          Math.min(innerHeight - r.height, r.top + v.clientY - e.clientY),
        ) + "px";
    };
    handle.onlostpointercapture = () => (handle.onpointermove = null);
  };
  window.addEventListener("resize", () => {
    if (root.classList.contains("detached")) detach(true);
  });
  window.addEventListener("pagehide", (e) => {
    if (!e.persisted && blob) URL.revokeObjectURL(blob);
  });
  async function launch(target, standby) {
    try {
      const r = await fetch("/phone.html");
      if (!r.ok) throw Error("Phone unavailable");
      const doc = (await r.text()).replace(
        'src="/phone-runtime.js"',
        'src="' + location.origin + '/phone-runtime.js"',
      );
      if (frame !== target) return;
      blob = URL.createObjectURL(new Blob([doc], { type: "text/html" }));
      target.src = blob + (standby ? "#setup" : "");
    } catch (e) {
      if (frame === target) {
        screen = "error";
        sync();
      }
    }
  }
  function sync() {
    $("nativeStatus").hidden = !!states[screen];
    $("nativeStatus").textContent =
      screen === "error"
        ? "Couldn’t open the app. Reset to retry."
        : "Opening Sudoloco…";
    root.dataset.screen = screen || "loading";
  }
  function scale() {
    if (frame) frame.style.transform = "scale(" + glass.clientWidth / 390 + ")";
  }
  new ResizeObserver(scale).observe(glass);
  function open(reset = false, standby = true) {
    bar.querySelector("span").textContent = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    root.classList.add("inApp");
    $("openPhone").setAttribute("aria-pressed", "true");
    $("resetPhone").hidden = false;
    $("floatPhone").hidden = false;
    desktop.start();
    if (!frame || reset || screen === "error") {
      if (frame) desktop.phoneReset();
      frame?.remove();
      if (blob) URL.revokeObjectURL(blob);
      screen = null;
      frame = document.createElement("iframe");
      frame.title = "SudoLoco virtual iPhone";
      frame.allow =
        "camera 'none'; microphone 'none'; publickey-credentials-get 'none'; publickey-credentials-create 'none'";
      launch(frame, standby);
      glass.append(frame);
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        if (!screen) {
          screen = "error";
          if (active()) sync();
        }
      }, 45000);
    }
    scale();
    sync();
  }
  function active() {
    return root.classList.contains("inApp");
  }
  window.addEventListener("message", (e) => {
    if (
      !frame ||
      e.source !== frame.contentWindow ||
      e.origin !== location.origin
    )
      return;
    if (e.data?.phone) {
      desktop.receive(e.data.phone, e.data.data);
      return;
    }
    const key = e.data?.sudoloco;
    if (key !== "error" && !Object.hasOwn(states, key)) return;
    screen = key;
    desktop.ready();
    clearTimeout(timeout);
    if (active()) sync();
  });
  $("openPhone").onclick = () => open();
  $("resetPhone").onclick = () => open(true);
  return { open };
}
