import jsQR from "jsqr";
import { Runtime } from "psychoscript";
let last,
  connected = false,
  approved = false;
const policy = Runtime.make({ globals: () => ({ connected, approved }) });
const emit = (kind, data) =>
  parent.postMessage({ phone: kind, data }, location.origin);
function report(screen) {
  if (last === screen || !screen) return;
  last = screen;
  parent.postMessage({ sudoloco: screen }, location.origin);
}
addEventListener("error", () => report("error"));
addEventListener("unhandledrejection", () => report("error"));
try {
  const api = await import("/phone/phone.js");
  await api.default();
  if (location.hash === "#setup") api.guest_event("standby", "");
  const mirror = document.createElement("canvas");
  mirror.style.cssText =
    "position:fixed;left:0;top:50%;transform:translateY(-50%);width:100%;height:auto;max-height:88%;object-fit:contain;pointer-events:none;z-index:10";
  mirror.hidden = true;
  document.body.append(mirror);
  const lens = document.createElement("section");
  lens.hidden = true;
  lens.style.cssText =
    "position:fixed;inset:0;background:#101013;color:white;font:18px system-ui;text-align:center;z-index:12;padding-top:17%";
  lens.innerHTML =
    '<strong>Pair this device</strong><p style="font-size:15px;color:#dfd8ca">Scan the code on your computer</p><div style="position:relative;overflow:hidden;border-radius:23px;margin:54px 12px 24px"><canvas width="640" height="480" style="display:block;width:100%"></canvas><div style="position:absolute;inset:31% 13% 22% 53%;border:3px solid #ffcd87;border-radius:14px;box-shadow:0 0 0 500px #0004"></div></div><span style="color:#ffcd87">Looking for a QR code…</span>';
  document.body.append(lens);
  const camera = lens
    .querySelector("canvas")
    .getContext("2d", { willReadFrequently: true });
  const browser = document.createElement("section");
  browser.style.cssText =
    "position:fixed;inset:0;z-index:11;background:#fbf9f2;color:#1b1a17;font:19px system-ui;overflow:hidden";
  document.body.append(browser);
  let advance;
  function tour(content) {
    browser.hidden = false;
    browser.innerHTML =
      '<div style="padding:26px"><b>sudoloco</b><h1 style="font:52px/1 Georgia;margin:38px 0 16px;letter-spacing:-3px"></h1><p></p><img alt="" style="width:100%" src="' +
      location.origin +
      '/workstation.webp"></div><div style="position:absolute;bottom:0;width:100%;background:#edece9;padding:16px;box-sizing:border-box;text-align:center"><div style="border-radius:16px;background:white;padding:13px">sudolo.co</div><button style="border:none;color:#1469c8;font-size:22px;padding:16px;background:none">↑ Share</button></div>';
    browser.querySelector("h1").textContent = content.title;
    browser.querySelector("p").textContent = content.summary;
    const sheet = document.createElement("div");
    sheet.style.cssText =
      "position:absolute;bottom:0;left:0;right:0;background:#eeeef3;border-radius:26px 26px 0 0;padding:30px 22px;box-shadow:0 -250px 0 180px #0005";
    function next(button, fn) {
      clearTimeout(advance);
      button.onclick = fn;
      advance = setTimeout(fn, 2300);
    }
    next(browser.querySelector("button"), () => {
      browser.append(sheet);
      sheet.innerHTML =
        '<strong>Sudoloco</strong><p>sudolo.co</p><button style="width:100%;background:white;border:none;border-radius:16px;text-align:left;padding:24px;font-size:21px">⊞　Add to Home Screen</button>';
      next(sheet.querySelector("button"), () => {
        sheet.innerHTML =
          '<b>Add to Home Screen</b><button style="float:right;border:none;color:#1469c8;font:600 21px system-ui">Add</button><p style="background:white;padding:22px;border-radius:14px">Sudoloco<br><small>https://sudolo.co/</small></p><p>Open as Web App　✓</p>';
        next(sheet.querySelector("button"), () => {
          browser.innerHTML =
            '<div style="height:100%;padding:38px;background:linear-gradient(145deg,#2c635f,#091724);color:white"><button style="font:18px system-ui;color:white;background:none;border:none"><img width="86" style="border-radius:20px" src="' +
            location.origin +
            '/icon-192x192.png"><br>Sudoloco</button></div>';
          next(browser.querySelector("button"), () => {
            clearTimeout(advance);
            browser.hidden = true;
            api.guest_event("scan", "");
            emit("added");
          });
        });
      });
    });
  }
  browser.hidden = location.hash !== "#setup";
  browser.innerHTML =
    '<div style="height:100%;text-align:center;padding-top:100px;color:#fff4dc;background:radial-gradient(ellipse at 90% 80%,#ed8b48,transparent 53%),linear-gradient(145deg,#102a39,#277870 55%,#342141)"><div style="font:600 88px system-ui;letter-spacing:-5px"></div><p>Scan to get started</p></div>';
  browser.firstChild.firstChild.textContent = new Date().toLocaleTimeString(
    [],
    { hour: "2-digit", minute: "2-digit", hour12: false },
  );
  for (const event of ["pointerdown", "keydown"])
    addEventListener(
      event,
      () => {
        if (approved) emit("takeover");
      },
      true,
    );
  let scanAt = 0;
  window.addEventListener("message", ({ source, origin, data }) => {
    if (source !== parent || origin !== location.origin || !data) return;
    if (data.kind === "safari") {
      tour(data.value);
      return;
    }
    if (data.kind === "scan") {
      browser.hidden = true;
      clearTimeout(advance);
      lens.querySelector("strong").textContent =
        data.value === "site" ? "Open in Safari" : "Pair this device";
      if (data.value !== "site") api.guest_event("scan", "");
      scanAt = performance.now() + 1150;
      return;
    }
    if (data.kind === "stop" || data.kind === "link") {
      scanAt = 0;
      lens.hidden = true;
    }
    if (data.kind === "camera") {
      const elapsed = performance.now() - scanAt;
      if (scanAt && elapsed >= 0) {
        camera.drawImage(data.image, 0, 0);
        lens.hidden = false;
        if (elapsed > 1500) {
          const qr = jsQR(camera.getImageData(0, 0, 640, 480).data, 640, 480, {
            inversionAttempts: "dontInvert",
          });
          if (qr) emit("scan", qr.data);
        }
      }
      data.image.close();
      return;
    }
    if (data.kind === "frame") {
      if (api.guest_viewing() && data.image) {
        mirror.width = data.image.width;
        mirror.height = data.image.height;
        mirror.getContext("2d").drawImage(data.image, 0, 0);
        mirror.hidden = false;
      }
      data.image?.close();
      return;
    }
    if (data.kind === "link") {
      browser.hidden = true;
      clearTimeout(advance);
      connected = true;
      approved = false;
    }
    if (data.kind === "linked") approved = true;
    if (["tour", "link", "ok", "fail", "notice"].includes(data.kind))
      api.guest_event(data.kind, String(data.value || ""));
  });
  let viewing = false;
  setInterval(async () => {
    report(api.preview_screen());
    const active = api.guest_viewing() && approved;
    if (viewing !== active) {
      viewing = active;
      mirror.hidden = true;
      emit("view", active);
    }
    const action = api.guest_action();
    if (!action) return;
    const shell = action.startsWith("shell:");
    const result = await policy.execute(
      shell ? "return connected && approved" : "return connected && !approved",
    );
    if (result.ok && result.value)
      emit(shell ? "shell" : action, shell ? action.slice(6) : null);
    else if (shell) api.guest_event("fail", "Complete desktop setup first.");
  }, 120);
} catch (error) {
  console.error(error);
  report("error");
}
