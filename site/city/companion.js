// Monochrome companion for the desk demo. Its controls only send fixed event
// names. Terminal text and notification bodies are static local examples.
const paths = {
  brand:
    "M6 11Q8 2 10 3Q12 4 14 3Q16 2 18 11M7 8Q12 10 17 8M2 9Q12 14 22 9Q22 16 12 15Q2 16 2 9ZM6 15Q8 22 12 22Q16 22 18 15M10 17v.2m4-.2v.2M11 20h2",
  peek: "M1.5 12Q12 -4 22.5 12Q12 28 1.5 12ZM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0Z",
  shell: "m4 5 7 7-7 7M13 19h7",
  host: "M3 4h18v13H3zM1 20h22",
  activity: "M2 13h4l4-9 4 16 3-7h5",
  audit: "M5 3h14v18l-3-2-4 2-4-2-3 2ZM9 8h6m-6 4h5",
  vault:
    "M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm1 0V7a5 5 0 0 1 10 0v3m-5 4v3",
  settings:
    "M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0a2.5 2.5 0 1 1 5 0Z",
  git: "M6 3v12m0-1c0-6 12-2 12-8M9 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0ZM21 5a3 3 0 1 1-6 0a3 3 0 1 1 6 0Z",
  slack: "M9 3 6 21M18 3l-3 18M3 9h18M3 15h18",
  mute: "M4 16h16l-2-3V9a6 6 0 1 0-12 0v4zM10 20q2 2 4 0",
  unmute: "M3 3l18 18M8 5a6 6 0 0 1 10 4v3M6 9v4l-2 3h11M10 20q2 2 4 0",
  changes: "M8 5 1 12l7 7m8-14 7 7-7 7M14 4l-4 16",
  check: "m4 12 5 5L20 6",
  close: "M6 6l12 12M6 18 18 6",
  next: "m9 6 6 6-6 6",
  archive: "M2 4h20v5H2zM4 9v11h16V9M9 13h6",
  files: "M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2Z",
};
function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}
function button(key, label, content = label, cls = "", attrs = "") {
  return `<button type="button" data-action="${key}" class="${cls}" aria-label="${label}" ${attrs}>${content}</button>`;
}

// Adapted from the app's preview data in crates/app/src/state.rs and its
// safe-area handling in ui.rs. The values never enter the guest shell.
const commands = {
  shell: ["git status -sb", "## main...origin/main\n M crates/app/src/ui.rs"],
  changes: [
    "git diff -- crates/app/src/ui.rs",
    `<i>@@ -112,1 +112,1 @@</i>
<del>- let tab_bar = tab_bar(s, k, bottom);</del><ins>+ let tab_bar = tab_bar(s, k, [top, right, bottom, left]);</ins>`,
  ],
  disk: [
    "df -h /",
    "Filesystem   Size  Used Avail Use%\n/dev/vda1     64G   22G   42G  35%",
  ],
  uptime: [
    "uptime",
    "02:13:09 up 4 days, 8:32, 1 user\nload average: 0.24, 0.18, 0.11",
  ],
};
const notices = [
  ["git", "Git", "Release checks passed", "All 12 jobs completed.", "1m"],
  [
    "slack",
    "Slack",
    "#eng · Deploy window",
    "Rollout starts in 30 minutes.",
    "12m",
  ],
  [
    "shell",
    "Antigravity",
    "Cargo build finished",
    "214 crates compiled, 0 warnings.",
    "26m",
  ],
];
const apps = { terminal: "Terminal", editor: "Editor", files: "Files" };
const tabs = {
  activity: "Activity",
  audit: "Audit",
  vault: "Vault",
  settings: "Settings",
};
const titles = {
  ...tabs,
  peek: "Live Peek",
  shell: "Quick Shell",
  changes: "Changes",
};

const styles = `<style>
  :host {all:initial; display:block; width:100%; height:100%; min-height:0; overflow:hidden; color-scheme:dark; background:#090909; color:#fafafa; font:14px/1.32 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif; -webkit-font-smoothing:antialiased; -webkit-tap-highlight-color:transparent; -webkit-text-size-adjust:100%}
  * {box-sizing:border-box}
  :host,button {user-select:none}
  .phone {height:100%; display:flex; flex-direction:column; gap:12px; padding:0 13px 14px; background:linear-gradient(155deg,#181818 0,#090909 40%)}
  button {font:inherit; color:inherit; border:none; background:none; padding:0; min-height:40px; border-radius:14px; cursor:pointer; font-weight:550; display:flex; align-items:center; justify-content:center; gap:7px; transition:background-color .15s,transform .12s; touch-action:manipulation}
  button:focus-visible {outline:2px solid white; outline-offset:-3px}
  button:active {transform:scale(.96)}
  button:disabled {cursor:default; color:#aaa}
  @media(hover:hover){button:not(:disabled):hover {background-color:#ffffff20}}
  .status,.line,header,.split,.controls,nav,.segment {display:flex; align-items:center}
  .status,.split {justify-content:space-between}
  .status {padding:14px 13px 0; height:33px; font-weight:650; font-size:13px; font-variant-numeric:tabular-nums}
  .badge {display:inline-flex; align-items:center; gap:6px; font-size:10px; letter-spacing:.1em; text-transform:uppercase; font-weight:700}
  .badge:before,.unread:before{content:""; width:6px; height:6px; border-radius:50%; background:currentColor; display:inline-block}
  header {gap:10px}
  svg {flex-shrink:0}
  h2,h3,p,pre {margin:0}
  h2 {font-size:20px; font-weight:650; letter-spacing:-.03em}
  h3 {font-size:16px; font-weight:590; letter-spacing:-.02em}
  small,p,i,time {color:#aaa; font-style:normal}
  small,time {font-size:12px}
  p {font-size:13px; line-height:1.45}
  strong {font-weight:600}
  .icon,.round {display:grid; place-items:center; background:linear-gradient(#373737,#242424); border-radius:11px; width:34px; height:34px; flex-shrink:0; box-shadow:0 1px 0 #fff2 inset}
  .round {border-radius:50%; width:42px; height:42px}
  .grow {flex:1; min-width:0}
  .mono,code,pre {font:12px/1.6 ui-monospace,Menlo,Consolas,monospace; white-space:pre-wrap; overflow-wrap:anywhere}
  .controls,.line,.split {gap:9px}
  .controls>button {flex:1; min-height:46px; background:#292929; border:1px solid #ffffff12}
  .controls>button.primary,button.primary {background:#f7f7f7; color:#0c0c0c}
  .controls>button.primary:hover,button.primary:hover {background:#dcdcdc}
  main {flex:1; min-height:0; overflow-y:auto; scrollbar-width:none; overscroll-behavior:contain; display:flex; flex-direction:column; gap:12px; padding-bottom:3px}
  main::-webkit-scrollbar {display:none}
  main>* {flex-shrink:0}
  .panel {background:#191919; border:1px solid #ffffff0e; border-radius:21px; overflow:hidden}
  .pad {padding:15px; display:grid; gap:13px}
  .row {width:100%; padding:10px 13px; min-height:46px; border-radius:0; text-align:left; gap:10px; font-weight:400}
  .row+.row, .rule {border-top:1px solid #ffffff12}
  .row b {font-weight:570; display:block; margin:2px 0}
  .row small {display:block; font-size:12px; color:#b4b4b4}
  .unread:before {margin-right:5px;color:#fff}
  .label {font-size:12px; color:#bbb; font-weight:580; padding:0 4px}
  .compact {min-height:36px; font-size:12px; padding:0 6px}
  nav,.segment {background:#202020; border:1px solid #ffffff15; border-radius:32px; padding:4px}
  nav button,.segment button {flex:1; font-size:12px; color:#adadad; border-radius:30px; min-height:36px}
  nav button {flex-direction:column; gap:3px; min-height:52px; font-size:11px}
  button[aria-pressed="true"] {color:white; background:#404040}
  .bar {margin:0 auto; width:112px; height:4px; background:white; border-radius:4px}
  .dark,pre {background:#070707; padding:12px; border-radius:12px}
  pre {white-space:pre-wrap; width:100%; text-align:left; color:#eee; font-size:12px}
  pre b {color:#fff}
  del,ins {display:block; padding:6px 7px; text-decoration:none; margin-top:6px}
  del {color:#aaa; background:#181818}
  ins {color:#fff; background:#303030}
  .console {min-height:260px; flex:1 0 auto; display:flex; flex-direction:column; justify-content:space-between; gap:12px}
  .cursor {display:inline-block; width:7px; height:13px; background:#aaa; vertical-align:middle}
  .display {background:#040404; border-radius:14px; width:100%; aspect-ratio:4/3; overflow:auto; display:grid; grid-template-columns:minmax(0,1fr); place-items:center; overscroll-behavior:contain}
  .display canvas {width:100%; height:auto; filter:grayscale(1)}
  .wide canvas,.wide pre {width:200%; max-width:none; justify-self:start}
  .wide pre {font-size:19px}
  [hidden] {display:none!important}
  .center {text-align:center; justify-items:center; align-content:center; flex:1}
  .space {margin-top:auto}
  .big {width:100%; min-height:48px; background:#262626; border-radius:24px}
</style>`;

export function mountCompanion(el, send, getDisplay) {
  const wrapper = document.createElement("div");
  el.replaceChildren(wrapper);
  const dom = wrapper.attachShadow({ mode: "open" });
  dom.innerHTML =
    styles +
    '<div class="phone" role="region" aria-label="Sudoloco demo"></div>';
  const phone = dom.querySelector(".phone");
  let page = "activity",
    command = "shell",
    active = "terminal",
    filter = "All";
  let muted = false,
    ready = false,
    decision = "",
    timer,
    disposed = false;
  const history = [],
    read = new Set([2]),
    archived = new Set([2]);
  const actionButton = (name, cls = "") =>
    button(name, titles[name], icon(name) + titles[name], cls);
  const muteButton = () =>
    button(
      muted ? "unmute" : "mute",
      muted ? "Unmute Slack" : "Mute Slack",
      icon(muted ? "unmute" : "mute", 17) + (muted ? "Unmute" : "Mute"),
      "compact",
    );

  function approval() {
    if (decision === "request" || decision === "sending") {
      const lock = decision === "sending" ? "disabled" : "";
      return `<section class="panel pad">
      <div class="line">${icon("vault")} <h3>Approve this demo request?</h3></div>
      <pre>$ sudoloco request\n<i>sudoloco-test · Demo only</i></pre>
      <div class="controls">${button("approve", "Approve", icon("check") + "Approve", "primary", lock)}
      ${button("deny", "Deny", "Deny", "", lock)}</div></section>`;
    }
    const pending = decision === "waiting";
    const status = pending
      ? ready
        ? "Starting request…"
        : "Waiting for Linux…"
      : decision || "Send demo request";
    return button(
      "request",
      pending ? status : "Send demo request",
      `${icon("vault", 17)} <span role="status">${status}</span> ${decision && !pending ? "· Try again" : ""}`,
      "big",
      pending ? "disabled" : "",
    );
  }

  function activity() {
    const filters = ["All", "Requests", "Priority", "Archive"];
    const unread = notices.filter(
      (_, i) => !read.has(i) && !archived.has(i),
    ).length;
    const visible = notices
      .map(([glyph, name, subject, body, age], i) => {
        if (
          archived.has(i) !== (filter === "Archive") ||
          filter === "Priority" ||
          filter === "Requests"
        )
          return "";
        return `<div class="line row">
        <span class="icon">${icon(glyph, 18)}</span>
        <span class="grow"><small class="${read.has(i) ? "" : "unread"}">${name} · ${age}${i === 1 && muted ? " · Muted" : ""}</small>
          <b>${subject}</b><small>${body}</small></span>
        ${i === 1 ? muteButton() : button("archive-" + i, archived.has(i) ? "Restore " + name : "Archive " + name, icon(archived.has(i) ? "activity" : "archive", 17), "compact")}</div>`;
      })
      .join("");
    const build =
      filter === "Requests" || filter === "Archive"
        ? ""
        : `<section class="panel">
      <div class="row line"><span class="icon">${icon("shell")}</span><div class="grow">
        <small class="${read.has("build") ? "" : "unread"}">Terminal · now · Priority</small>
        <b>Build failed</b><small>Check the last change to ui.rs</small></div></div>
      ${button("changes", "Changes", `${icon("changes", 18)} Changes <span class="grow"></span><small>1 file modified</small>${icon("next", 16)}`, "row rule")}
      </section>`;
    const urgent = decision === "request" || decision === "sending";
    return `${urgent ? approval() : ""}<div class="controls">${actionButton("peek", "primary")}${actionButton("shell")}</div>
      <div class="segment" role="group" aria-label="Feed filters">${filters.map((f) => button("filter-" + f, f, f, "", `aria-pressed="${filter === f}"`)).join("")}</div>
      <div class="split label"><span class="line">${icon("host", 16)} sudoloco-test</span>
        ${unread || !read.has("build") ? button("read", "Mark all read", "Mark all read", "compact") : "All read"}</div>
      ${build}${visible ? '<section class="panel">' + visible + "</section>" : ""}
      ${filter === "Archive" && !visible ? '<p class="center">No archived notifications</p>' : ""}
      ${!urgent && ["All", "Requests"].includes(filter) ? approval() : ""}
      ${filter === "Requests" ? records(history) : ""}`;
  }
  function records(rows) {
    return rows
      .map(
        ([state, text]) =>
          `<div class="panel pad"><div class="split"><strong>${state}</strong><small>Demo · sudoloco-test</small></div><code>${text}</code></div>`,
      )
      .join("");
  }
  function quickShell() {
    const [cmd, output] = commands[command];
    return `<div class="line label">${icon("files", 17)} ~/sudoloco</div>
      <section class="panel pad console">
      <pre><b>$ ${cmd}</b>\n\n${output}\n\n<i>$ </i><span class="cursor"></span></pre>
      <div class="split"><small>Sample output</small><small>Completed · exit 0</small></div>
      </section>
      <h3>Sample commands</h3><section class="panel">${Object.entries(commands)
        .map(([key, [name]]) =>
          button(
            key,
            key === "changes" ? "Changes" : name,
            `${icon(key === "changes" ? "changes" : "shell", 16)} <span class="mono grow">${name}</span>${icon(command === key ? "check" : "next", 16)}`,
            "row",
          ),
        )
        .join("")}</section>
      <p>Sample output only. Nothing runs on the laptop.</p>`;
  }

  function peek() {
    const preview = {
      terminal:
        "$ git status -sb\n" +
        commands.shell[1] +
        "\n\n$ cargo test\nBuild failed · Check ui.rs",
      editor:
        "ui.rs\n\n110  let header = header(s, k, space[0]);\n111\n112  let tab_bar = tab_bar(s, k,\n     [top, right, bottom, left]);",
      files:
        "~/sudoloco\n\n  crates/\n  docs/\n  scripts/\n  Cargo.toml\n  README.md",
    };
    return `<div class="panel pad">
      <div class="split"><h3 data-title>${apps[active]}</h3><small class="badge" data-source>Sample</small></div>
      <div class="display"><canvas hidden aria-label="Live view of local Linux demo"></canvas><pre>${preview[active]}</pre></div>
      <div class="split"><small data-caption>Sample window · View only</small>${button("zoom", "Zoom in", "Zoom in", "compact")}</div></div>
      <div class="pad"><h3>View the active window</h3>
      <p data-note>This preview follows the sample app on the laptop. The demo sends no screen images between devices.</p></div>
      <div class="controls space">${button("activity", "Stop Live Peek", "Stop Live Peek", "primary")}</div>`;
  }
  function showDisplay() {
    if (!getDisplay) return;
    const canvas = dom.querySelector("canvas");
    const context = canvas.getContext("2d");
    function copy() {
      if (disposed || !canvas.isConnected) return;
      const source = getDisplay();
      const available = Boolean(
        context &&
        source?.width &&
        source.height &&
        !source.hidden &&
        // v86 starts in text mode with a hidden, blank canvas.
        getComputedStyle(source).display !== "none",
      );
      if (available) {
        if (canvas.width !== source.width || canvas.height !== source.height) {
          canvas.width = source.width;
          canvas.height = source.height;
        }
        context.drawImage(source, 0, 0);
      }
      if (canvas.hidden === available) {
        canvas.hidden = !available;
        canvas.nextElementSibling.hidden = available;
        dom.querySelector("[data-source]").textContent = available
          ? "Live"
          : "Sample";
        dom.querySelector("[data-title]").textContent = available
          ? "Linux desktop"
          : apps[active];
        dom.querySelector("[data-caption]").textContent = available
          ? "Local VM · View only"
          : "Sample window · View only";
        dom.querySelector("[data-note]").textContent = available
          ? "This is the local Linux demo. Switch to your laptop to interact with its desktop."
          : "The sample window follows your laptop while Linux starts.";
      }
    }
    copy();
    timer = setInterval(copy, 100);
  }

  function content() {
    if (page === "activity") return activity();
    if (page === "peek") return peek();
    if (page === "changes" || page === "shell") return quickShell();
    if (page === "audit")
      return `<h3>Request history</h3><p>Sample records and your demo decisions.</p>${records([...history, ["Approved", "systemctl restart docker.service"], ["Denied", "usermod -aG docker alice"], ["Timeout", "journalctl --vacuum-time=7d"]])}`;
    if (page === "vault")
      return `<section class="center pad">${icon("vault", 48)}<h2>Vault sealed</h2><p>Deadbolt needs a paired host to open your vault. This demo contains no vault data.</p></section>${button("activity", "Back to Activity", "Back to Activity", "big")}`;
    return `<h3>Notifications</h3><section class="panel"><div class="row line"><span class="icon">${icon("slack")}</span><span class="grow">Slack<small>${muted ? "Muted" : "Normal"}</small></span>${muteButton()}</div></section><p>Muted apps keep new notifications on the computer.</p>
    <h3>Devices</h3><section class="panel"><div class="row line">${icon("host")}<span class="grow">sudoloco-test<small>${ready ? "Linux ready" : "Demo laptop"}</small></span>${icon("check", 16)}</div></section>
    <h3>About this demo</h3><p>Quick Shell and notifications use sample data. Demo decisions apply only to a test request in the temporary Linux guest.</p>`;
  }

  function render(reset = false) {
    clearInterval(timer);
    const oldScroll = dom.querySelector("main")?.scrollTop || 0;
    const focused = dom.activeElement?.dataset.action;
    const sheet = !Object.hasOwn(tabs, page);
    phone.innerHTML = `<div class="status">02:13 <span class="badge">Demo</span></div>
      <header>${sheet ? button("activity", "Back to Activity", icon("close"), "round") : '<div class="icon">' + icon("brand", 26) + "</div>"}
        <div class="grow"><h2>${titles[page]}</h2><small>${sheet ? "sudoloco-test" : "sudoloco"}</small></div>
        ${sheet ? "" : button("settings", "Device settings", icon("host", 16) + " 23 ms", "compact")}
      </header>
      <main>${content()}</main>
      ${
        !sheet
          ? `<nav aria-label="Sudoloco tabs">${Object.entries(tabs)
              .map(([key, label]) =>
                button(
                  key,
                  label,
                  icon(key) + label,
                  "",
                  `aria-pressed="${page === key}"`,
                ),
              )
              .join("")}</nav>`
          : ""
      }<div class="bar"></div>`;
    if (!reset) {
      dom.querySelector("main").scrollTop = oldScroll;
      if (focused)
        dom
          .querySelector(`[data-action="${focused}"]`)
          ?.focus({ preventScroll: true });
    }
    if (page === "peek") showDisplay();
  }
  function click(e) {
    const b = e.target.closest("button");
    if (!b || disposed) return;
    const key = b.dataset.action;
    let signal;
    const previous = page;
    if (Object.hasOwn(titles, key)) {
      page = key;
      if (["activity", "peek", "changes", "shell"].includes(key)) signal = key;
      if (key === "shell" || key === "changes") command = key;
      if (key === "changes") read.add("build");
    } else if (key === "zoom") {
      const expanded = dom.querySelector(".display").classList.toggle("wide");
      b.ariaLabel = b.textContent = expanded ? "Zoom out" : "Zoom in";
      return;
    } else if (key === "disk" || key === "uptime") {
      command = key;
      page = "shell";
    } else if (key.startsWith("filter-")) filter = key.slice(7);
    else if (key.startsWith("archive-")) {
      const index = +key.slice(8);
      if (archived.has(index)) archived.delete(index);
      else archived.add(index);
      read.add(index);
    } else if (key === "read") {
      notices.forEach((_, i) => read.add(i));
      read.add("build");
    } else if (key === "mute" || key === "unmute") {
      muted = key === "mute";
      read.add(1);
      signal = key;
    } else if (key === "request") {
      decision = "waiting";
      signal = "request";
    } else if (
      (key === "approve" || key === "deny") &&
      decision === "request"
    ) {
      decision = "sending";
      signal = key;
    }
    render(previous !== page);
    if (signal) send(signal);
  }
  function receive(event) {
    if (disposed) return;
    if (event === "ready") ready = true;
    else if (Object.hasOwn(apps, event)) {
      active = event;
      if (page !== "peek") return;
    } else if (event === "request") {
      decision = "request";
      page = "activity";
      filter = "All";
    } else if (event === "approved" || event === "denied") {
      decision = event === "approved" ? "Approved" : "Denied";
      history.unshift([decision, "sudoloco request"]);
      if (history.length > 12) history.pop();
      if (page === "activity") filter = "Requests";
    } else return;
    render(event === "request" || event === "approved" || event === "denied");
  }
  dom.addEventListener("click", click);
  render();
  return {
    receive,
    destroy() {
      disposed = true;
      clearInterval(timer);
      dom.removeEventListener("click", click);
      wrapper.remove();
    },
  };
}
