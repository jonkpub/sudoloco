import icons from "./target/controls.js";
const $ = (id) => document.getElementById(id);
const devices = ["Studio", "Laptop", "Build server"];
const screens = [
  [
    "Terminal",
    "<pre><em>~ $</em> cargo test\n✓ navigation\n✓ safe area\n<strong>✗ tab_bar() · ui.rs</strong>\n  expected 1, got 4 ▍</pre>",
  ],
  [
    "Editor · ui.rs",
    "<pre><em>01  fn</em> layout() {\n02    let bar =\n03      tab_bar(s, k,\n<strong>04        insets</strong>\n05      ) ;\n06  }</pre>",
  ],
  [
    "Browser · CI",
    '<div class="checks"><b>fix/tabs</b> · 2/3<progress value="2" max="3"></progress>✓ Navigation<br>✓ Safe area<br><strong>✕ Tab bar</strong></div>',
  ],
];
function windowView(host, title, body) {
  return (
    '<div class="shared"><header>● ● ●　' +
    host +
    " / " +
    title +
    "</header>" +
    body +
    "</div>"
  );
}
function setupCards() {
  const deal = $("deal");
  $("pairDemo").onclick = async () => {
    const { default: qr } = await import("qrcode");
    const code = await qr.toString("Sudoloco demo", { type: "svg", margin: 2 });
    const back = '<svg viewBox="30 0 150 210">' + icons.BACK + "</svg>";
    deal.innerHTML =
      '<b>Pair a device</b><span class="felt"><svg viewBox="0 80 280 90">' +
      icons.TABLE +
      "</svg><i>" +
      back +
      "</i><i>" +
      back +
      '<span class="lens">' +
      code +
      "</span></i></span><strong>Scan QR code</strong><small>Tap to close</small>";
    deal.hidden = false;
  };
  deal.onclick = () => (deal.hidden = true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") deal.hidden = true;
  });
}
export function stage({ load }) {
  setupCards();
  ["SAUCE", "EYES", "TERMINAL_ICON", "FACE_ID"].forEach((key, i) => {
    document.querySelectorAll("#features a svg")[i].outerHTML = icons[key];
  });
  ["SAUCE", "RECEIPT", "SAFE", "MIXER"].forEach((key, i) => {
    $("dock").children[i].querySelector("svg").outerHTML = icons[key];
  });
  $("pairDemo").insertAdjacentHTML("afterbegin", icons.KINGS);
  const workspace = $("workspace"),
    push = $("push"),
    mirror = $("mirror");
  const monitor = document.querySelector(".monitor");
  const boxes = new Map();
  let count = 0,
    active,
    timer;
  function spin() {
    active = ++count;
    boxes.set(active, { file: false, secret: false });
  }
  spin();
  function shells() {
    const grants = boxes.get(active);
    workspace.innerHTML =
      '<div><select aria-label="Linux environment">' +
      [...boxes.keys()]
        .map(
          (id) =>
            "<option " +
            (active === id ? "selected" : "") +
            ' value="' +
            id +
            '">Linux #' +
            id +
            "</option>",
        )
        .join("") +
      '</select><button id="spin">+ New shell</button></div>';
    $("spin").onclick = () => {
      spin();
      shells();
    };
    workspace.querySelector("select").onchange = (e) => {
      active = +e.target.value;
      shells();
    };
    monitor.innerHTML = windowView(
      "Linux",
      active ? "Shell #" + active : "Idle",
      "<pre>" +
        (!grants
          ? "No active shells"
          : "<em>$ access</em>\n" +
            (grants.file ? "ui.rs · read only" : "No files") +
            "\n" +
            (grants.secret ? "BUILD_KEY · ••••" : "No secrets")) +
        "</pre>",
    );
    if (!grants) return;
    for (const [key, label] of [
      ["file", "ui.rs · read only"],
      ["secret", "BUILD_KEY · masked"],
    ]) {
      const button = document.createElement("button");
      button.innerHTML =
        label + "<b>" + (grants[key] ? "Revoke" : "Share") + "</b>";
      button.setAttribute("aria-pressed", grants[key]);
      button.onclick = () => {
        grants[key] = !grants[key];
        shells();
      };
      workspace.append(button);
    }
    workspace.insertAdjacentHTML(
      "beforeend",
      '<button id="discard">Discard shell & grants</button>',
    );
    $("discard").onclick = () => {
      boxes.delete(active);
      active = boxes.keys().next().value;
      shells();
    };
  }
  // Only enumerated sample choices enter the policy simulator.
  function policy() {
    workspace.innerHTML =
      '<small>PsychoScript · Test a rule</small><div><select aria-label="Request device">' +
      devices.map((d) => "<option>" + d + "</option>").join("") +
      '</select><select aria-label="Request type"><option>sudo</option><option>Env secret</option></select></div><label><input type="checkbox" checked> Ask only on Studio</label><label><input type="checkbox"> Deny secret requests</label><output></output>';
    let revision = 0;
    workspace.onchange = async () => {
      const id = ++revision;
      const [host, kind] = workspace.querySelectorAll("select");
      const [studio, deny] = workspace.querySelectorAll("input");
      const conditions = [];
      if (studio.checked) conditions.push('device !== "Studio"');
      if (deny.checked) conditions.push('request === "env"');
      const code =
        "return " +
        (conditions.join(" || ") || "false") +
        ' ? "Deny" : "Ask phone"';
      const { run } = await load();
      const result = await run(
        'const device=["Studio","Laptop","Build server"][effect % 3]; const request=effect >= 3 ? "env" : "sudo"; ' +
          code,
        host.selectedIndex + 3 * kind.selectedIndex,
      );
      if (
        id === revision &&
        workspace.isConnected &&
        workspace.querySelector("output")
      )
        workspace.querySelector("output").textContent =
          code + "\n→ " + (result.ok ? result.value : "Rule unavailable");
    };
    workspace.onchange();
  }
  push.onclick = () => {
    push.hidden = true;
    $("actions").firstChild.focus({ preventScroll: true });
  };
  return (scene, step, desktop, motion) => {
    clearTimeout(timer);
    push.hidden = $("deal").hidden = true;
    workspace.hidden = scene !== 2 && !(scene === 3 && step === 0);
    workspace.onchange = null;
    workspace.replaceChildren();
    mirror.hidden = scene !== 1;
    const host = scene === 1 ? devices[step] : "Studio";
    $("hostName").textContent = "● ● ●　  " + host + " · Linux";
    $("sourceMark").innerHTML = [
      '<img alt="" src="/opencode.svg">',
      icons.EYES,
      icons.TERMINAL_ICON,
      '<img alt="" src="/icon-192x192.png">',
    ][scene];
    monitor.innerHTML = windowView(
      host,
      scene === 3 ? "sudo" : "OpenCode",
      "<pre></pre>",
    );
    monitor.querySelector("pre").textContent = desktop;
    if (scene === 1) {
      monitor.innerHTML = mirror.innerHTML = windowView(host, ...screens[step]);
    }
    if (scene === 2) {
      $("inbox").prepend(workspace);
      shells();
    }
    if (scene === 3 && !step) {
      $("actions").after(workspace);
      policy();
      timer = setTimeout(
        () => {
          push.hidden = false;
          timer = setTimeout(() => (push.hidden = true), 3800);
        },
        motion ? 650 : 0,
      );
    }
  };
}
