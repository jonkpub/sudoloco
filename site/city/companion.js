import { compose, messageLimit } from "../decision.js";
const paths = {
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

// Mirror the fixed Tiny Core exercise without transmitting terminal text.
// The guest reports only a result, so label these as summaries and never
// pretend a hand-edited file can be reconstructed from that result.
export function exercise(state) {
  if (state === "failed")
    return {
      title: "Build failed",
      detail: "Check the last change to ui.rs",
      summary: "Review ui.rs",
      check: "FAIL   tab_bar expects a single bottom inset.",
      diff: "crates/app/src/ui.rs\n@@ -1,5 +1,5 @@\n- let tab_bar = tab_bar(s, k, bottom);\n+ let tab_bar = tab_bar(s, k, [top, right, bottom, left]);",
    };
  if (state === "passed")
    return {
      title: "Build passed",
      detail: "The bottom inset check passed.",
      summary: "Check passed",
      check: "PASS   tab_bar receives the bottom inset.",
      diff: "ui.rs · Expected argument restored\n  let tab_bar = tab_bar(s, k, bottom);",
    };
  const title = state === "checking" ? "Checking ui.rs…" : "Starting Linux…";
  return {
    title,
    detail: "Waiting for the guest check",
    summary: "Pending",
    check: title,
    diff: title,
  };
}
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
  .message {width:100%; color:inherit; background:#101010; padding:10px; border-radius:10px; border:1px solid #666; font:inherit; font-size:16px; resize:vertical; user-select:text}
  .actions {gap:5px}
  .actions button {font-size:14px}
  .actions button:disabled {opacity:.5}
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
    buildState = "booting",
    active = "terminal",
    filter = "All";
  let muted = false,
    ready = false,
    screenPrivate = false,
    decision = "",
    draft = "",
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
      <textarea class="message" rows="2" maxlength="${messageLimit}" aria-label="Message to agent" placeholder="Message to agent…" ${lock}></textarea>
      <small>Reply sends a message without approving. Use demo data only.</small>
      <div class="controls actions">${button("approve", "Approve", "Approve", "primary", lock)}
      ${button("reply", "Reply", "Reply", "", lock || (!compose("reply", draft) ? "disabled" : ""))}
      ${button("deny", "Decline", "Decline", "", lock)}</div></section>`;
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
    const result = exercise(buildState);
    const build =
      filter === "Requests" || filter === "Archive"
        ? ""
        : `<section class="panel">
      <div class="row line"><span class="icon">${icon("shell")}</span><div class="grow">
        <small class="${read.has("build") ? "" : "unread"}">Linux · demo check · Priority</small>
        <b data-build="${buildState}" role="status">${result.title}</b><small>${result.detail}</small></div></div>
      ${button("changes", "Changes", `${icon("changes", 18)} Changes <span class="grow"></span><small>${result.summary}</small>${icon("next", 16)}`, "row rule")}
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
    const changes = page === "changes";
    const result = exercise(buildState);
    const waiting = buildState === "checking" || buildState === "booting";
    const passed = buildState === "passed";
    const cmd = changes ? "demo diff" : "demo check";
    const output = changes
      ? result.diff
          .split("\n")
          .map((line) =>
            line.startsWith("+")
              ? `<ins>${line}</ins>`
              : line.startsWith("-")
                ? `<del>${line}</del>`
                : line,
          )
          .join("\n")
      : result.check;
    const action = passed ? "break" : "fix";
    const label = passed ? "Restore demo failure" : "Apply demo fix";
    return `<div class="line label">${icon("files", 17)} ~ · Linux demo</div>
      <section class="panel pad console">
      <pre><b>$ ${cmd}</b>\n\n${output}\n\n<i>$ </i><span class="cursor"></span></pre>
      <div class="split"><small>${changes ? "Exercise diff" : "Last guest check"}</small><strong role="status" data-build="${buildState}">${result.title}</strong></div>
      </section>
      <div class="controls">${button(changes ? "shell" : "changes", changes ? "Quick Shell" : "Changes", icon(changes ? "shell" : "changes") + (changes ? "Quick Shell" : "Changes"))}${actionButton("peek")}</div>
      ${button(action, label, waiting ? result.title : label, "big primary", waiting ? "disabled" : "")}
      <p>${waiting ? "Results appear when Linux finishes its check." : `Runs <code>demo ${action}</code> in the temporary VM. Edits the sample argument and checks the file again.`}</p>`;
  }

  function peek() {
    const result = exercise(buildState);
    const preview = {
      terminal: "$ demo check\n" + result.check,
      editor: result.diff,
      files: "~\n  crates/app/src/ui.rs\n\n" + result.check,
    };
    return `<div class="panel pad">
      <div class="split"><h3 data-title>${apps[active]}</h3><small class="badge" data-source>Summary</small></div>
      <div class="display"><canvas hidden aria-label="Live view of the Linux demo"></canvas><pre>${preview[active]}</pre></div>
      <div class="split"><small data-caption>Exercise summary · View only</small>${button("zoom", "Zoom in", "Zoom in", "compact")}</div></div>
      <div class="pad"><h3 data-build="${buildState}" role="status">${result.title}</h3>
      <p data-note>${!getDisplay?.remote ? "Live Peek will start when the Linux desktop is ready." : screenPrivate ? "Screen sharing is off. Reopen Live Peek to ask the laptop to share again." : "For a live view, choose Share Linux on the laptop. Otherwise only the exercise summary appears here."}</p></div>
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
        if (!available) canvas.width = canvas.height = 0;
        canvas.hidden = !available;
        canvas.nextElementSibling.hidden = available;
        dom.querySelector("[data-source]").textContent = available
          ? "Live"
          : "Summary";
        dom.querySelector("[data-title]").textContent = available
          ? "Linux desktop"
          : apps[active];
        dom.querySelector("[data-caption]").textContent = available
          ? getDisplay.remote
            ? "Paired VM · View only"
            : "Local VM · View only"
          : "Exercise summary · View only";
        dom.querySelector("[data-note]").textContent = available
          ? getDisplay.remote
            ? "The laptop is sharing only the Linux demo. Sharing ends after one minute or when you leave Live Peek."
            : "Live view of the Linux demo. Switch to the laptop to interact with its desktop."
          : getDisplay.remote
            ? "Live sharing stopped. Choose Share Linux on the laptop to resume."
            : "Live Peek will start when the Linux desktop is ready.";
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
    <h3>About this demo</h3><p>Quick Shell shows the Linux exercise result. Other messages are examples. Demo decisions affect only the temporary guest.</p>`;
  }

  function render(reset = false) {
    clearInterval(timer);
    const oldScroll = dom.querySelector("main")?.scrollTop || 0;
    const focused = dom.activeElement?.dataset.action;
    const sheet = !Object.hasOwn(tabs, page);
    phone.innerHTML = `<div class="status">02:13 <span class="badge">Demo</span></div>
      <header>${sheet ? button("activity", "Back to Activity", icon("close"), "round") : '<div class="icon">' + '<img src="/icon-192x192.png" width="31" height="31" style="border-radius:22%" alt="Sudoloco">' + "</div>"}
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
    const message = dom.querySelector(".message");
    if (message) {
      message.value = draft;
      message.oninput = () => {
        draft = message.value;
        dom.querySelector('[data-action="reply"]').disabled = !compose(
          "reply",
          draft,
        );
      };
      message.onkeydown = (event) => event.stopPropagation();
    }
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
      if (key === "peek") screenPrivate = false;
      if (["activity", "peek", "changes", "shell"].includes(key)) signal = key;

      if (key === "changes") read.add("build");
    } else if (key === "zoom") {
      const expanded = dom.querySelector(".display").classList.toggle("wide");
      b.ariaLabel = b.textContent = expanded ? "Zoom out" : "Zoom in";
      return;
    } else if (
      (key === "fix" && buildState === "failed") ||
      (key === "break" && buildState === "passed")
    ) {
      signal = key;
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
      ["approve", "reply", "deny"].includes(key) &&
      decision === "request"
    ) {
      signal = compose(key, draft);
      if (!signal) return;
      decision = "sending";
    }
    render(previous !== page);
    if (signal) send(signal);
  }
  function receive(event) {
    if (disposed) return;
    if (event === "ready") ready = true;
    else if (event === "share-stop" && page === "peek") screenPrivate = true;
    else if (event === "booting") {
      ready = false;
      buildState = "booting";
    } else if (
      ["build-failed", "build-passed", "build-checking"].includes(event)
    ) {
      buildState = event.slice(6);
      read.delete("build");
    } else if (Object.hasOwn(apps, event)) {
      active = event;
      if (page !== "peek") return;
    } else if (event === "request") {
      draft = "";
      decision = "request";
      page = "activity";
      filter = "All";
    } else if (["approved", "replied", "denied"].includes(event)) {
      draft = "";
      decision = {
        approved: "Approved",
        replied: "Replied",
        denied: "Declined",
      }[event];
      history.unshift([decision, "sudoloco request"]);
      if (history.length > 12) history.pop();
      if (page === "activity") filter = "Requests";
    } else return;
    render(
      event === "request" || ["approved", "replied", "denied"].includes(event),
    );
  }
  dom.addEventListener("click", click);
  render();
  return {
    receive,
    // Reuse the real phone controls. No pairing or approval actions are
    // exposed to the walkthrough, including when a request interrupts it.
    guideStep(action) {
      if (
        disposed ||
        getDisplay?.remote ||
        !["activity", "changes", "shell", "peek", "fix"].includes(action)
      )
        return false;
      const button = dom.querySelector(`[data-action="${action}"]`);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    },
    destroy() {
      disposed = true;
      clearInterval(timer);
      dom.removeEventListener("click", click);
      wrapper.remove();
    },
  };
}
