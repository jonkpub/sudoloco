import { connect, paired, selectionKey, approveControl } from "./auth.js";
import { Terminal } from "./vendor/xterm.mjs";
import { FitAddon } from "./vendor/addon-fit.mjs";

const $ = (id) => document.getElementById(id);
const encoder = new TextEncoder();
let ws,
  terminal,
  fit,
  isReady = false,
  bootTimer,
  run = 0;
let directory = "/root/Desktop",
  currentFile = "",
  waiting = false;
const pairingURL = location.pathname.startsWith("/app/")
  ? "/app/?pair=machine"
  : "https://sudoloco-mesh-preview.newbpwn.workers.dev/app/?pair=machine";
function openPairing() {
  location.replace(pairingURL);
}
const mode = (message, live = false) => {
  $("status").textContent = message;
  $("status").classList.toggle("live", live);
};
const announce = (id, message = "") => {
  $(id).textContent = message;
  $(id).hidden = !message;
};
if (location.pathname.startsWith("/app/machine")) $("tasks").hidden = false;

let connection, view, leaseTick, approval;
let scopes = new Set();
const writable = () =>
  isReady && !!view?.id && view.control === "writer" && view.until > Date.now();
function input(data) {
  if (writable()) send({ type: "input", id: view.id, data });
}
function reportSize() {
  if (writable() && view.resize)
    send({
      type: "resize",
      id: view.id,
      cols: terminal.cols,
      rows: terminal.rows,
    });
}
function updateLease() {
  if (!view || !terminal) return;
  const write = writable();
  const seconds = Math.max(0, Math.ceil((view.until - Date.now()) / 1000));
  const wait = view.control === "observer";
  const time =
    Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  $("lease").textContent = write
    ? "Control · " + time
    : !view.id
      ? "Detached"
      : wait
        ? "Viewing · " + time
        : "View only";
  $("lease").classList.toggle("writing", write);
  $("control").hidden =
    !view.id || write || wait || (!view.claim && !connection.canApproveControl);
  $("control").textContent = view.claim ? "Take control" : "Enable control";
  $("release").hidden = !write;
  if (terminal.options.disableStdin === write)
    terminal.options.disableStdin = !write;
  for (const button of $("keys").children) button.disabled = !write;
  if (!write) terminal.blur();
  if (!seconds) clearInterval(leaseTick);
}
function controls(message) {
  const previous = view;
  const changed = message.reset || previous?.id !== message.id;
  if (changed) {
    if (previous && message.reset) {
      terminal.dispose();
      startTerminal();
    }
    const key = selectionKey(connection.machine);
    if (message.id) sessionStorage.setItem(key, message.id);
    else sessionStorage.removeItem(key);
  }
  view = message;
  const chosen = view.items.find((t) => t.id === view.id);
  $("shellbar").hidden = false;
  $("shell-name").textContent = chosen ? "Shell " + chosen.number : "Shells";
  $("detach").hidden = !chosen;
  $("detached").hidden = !!chosen;
  $("detached").textContent = view.items.length
    ? "Choose a shell to reattach. Running commands continue while the machine is online."
    : scopes.has("terminal.spawn")
      ? "No active shells. Start one with +."
      : "No active shells. This device can only observe.";
  $("new-shell").hidden =
    !view.spawn &&
    !(connection.canApproveControl && view.items.length < 4) &&
    !(!view.items.length && scopes.has("terminal.spawn"));
  $("session-help").textContent = chosen
    ? "Shell " +
      chosen.number +
      " · " +
      chosen.cols +
      " × " +
      chosen.rows +
      " · " +
      chosen.viewers +
      " attached. Detaching leaves this shell running while the guest is active."
    : "Choose a shell to view its recent output. Take control before typing.";
  const list = $("session-list");
  list.replaceChildren();
  for (const item of view.items) {
    const button = document.createElement("button");
    button.textContent = "Shell " + item.number;
    button.setAttribute("aria-pressed", String(item.id === view.id));
    button.setAttribute("aria-label", "Shell " + item.number);
    const detail = document.createElement("small");
    detail.textContent =
      "PID " +
      item.pid +
      " · " +
      (item.viewers ? item.viewers + " attached" : "Detached");
    button.append(detail);
    button.onclick = () => {
      $("sessions").close();
      if (view.id !== item.id) send({ type: "attach", id: item.id });
    };
    list.append(button);
  }
  clearInterval(leaseTick);
  if (view.until) leaseTick = setInterval(updateLease, 1000);
  updateLease();
  if (changed || view.control !== previous?.control) {
    if (changed && previous) announce("notice");
    resize();
    reportSize();
    if (writable() && matchMedia("(pointer:fine)").matches) terminal.focus();
  }
}
function permission() {
  if (!connection?.canApproveControl) return;
  $("permission-scope").textContent =
    "Allow extra shells and taking control on this Linux machine until " +
    new Date(connection.expiresAt).toLocaleTimeString() +
    ".";
  announce("permission-error");
  $("permission").showModal();
}
$("approve-control").onclick = async () => {
  if (!connection || approval) return;
  const pending = (approval = new AbortController());
  const current = run;
  $("approve-control").disabled = true;
  try {
    await approveControl(
      connection.machine,
      connection.expiresAt,
      pending.signal,
    );
    if (current !== run || pending.signal.aborted) return;
    reset();
    await attempt();
  } catch {
    if (current === run && !pending.signal.aborted)
      announce(
        "permission-error",
        "Couldn’t confirm access. You can retry or continue viewing.",
      );
  } finally {
    if (approval === pending) approval = null;
    $("approve-control").disabled = false;
  }
};
$("permission").onclose = () => approval?.abort();
$("shells").onclick = () => $("sessions").showModal();
$("new-shell").onclick = () => {
  if (view?.spawn) send({ type: "new" });
  else if (!view?.items.length && scopes.has("terminal.spawn")) {
    reset();
    attempt();
  } else permission();
};
$("control").onclick = () => {
  if (view?.claim) send({ type: "control", id: view.id });
  else permission();
};
for (const button of document.querySelectorAll("[data-close]"))
  button.onclick = () => button.closest("dialog").close();
for (const op of ["detach", "release"])
  $(op).onclick = () => {
    $("sessions").close();
    send({ type: op, id: view.id });
  };

function send(data) {
  if (!isReady || ws?.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(data));
}
function resize() {
  if (!terminal || $("terminal-pane").hidden || $("workspace").hidden) return;
  const size = fit.proposeDimensions();
  if (size?.cols && size?.rows)
    terminal.resize(Math.min(size.cols, 400), Math.min(size.rows, 200));
}
function setHeight() {
  const v = window.visualViewport;
  if (v && v.scale === 1) {
    const root = document.querySelector("main");
    root.style.height = v.height + "px";
    root.style.transform = "translateY(" + v.offsetTop + "px)";
  }
  resize();
}
window.visualViewport?.addEventListener("resize", setHeight);
window.visualViewport?.addEventListener("scroll", setHeight);
window.addEventListener("resize", setHeight);
new ResizeObserver(resize).observe($("console"));
setHeight();

function startTerminal() {
  $("console").replaceChildren();
  terminal = new Terminal({
    fontFamily: 'Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: window.innerWidth < 560 ? 14 : 16,
    lineHeight: 1.24,
    cursorBlink: true,
    cursorStyle: "bar",
    scrollback: 1000,
    theme: {
      background: "#0b0b0d",
      foreground: "#f3f0e8",
      cursor: "#f3cd87",
      selectionBackground: "#624929",
      green: "#94daa6",
      yellow: "#f3cd87",
    },
    allowProposedApi: false,
    allowTransparency: false,
    disableStdin: true,
  });
  fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open($("console"));
  // BusyBox ash can swallow the first command when a cursor report arrives
  // alongside keystrokes. PTY sizing uses resize events instead of CSI 6 n.
  terminal.parser.registerCsiHandler(
    { final: "n" },
    (params) => params[0] === 6,
  );
  const textarea = terminal.textarea;
  textarea.setAttribute("autocapitalize", "none");
  textarea.setAttribute("autocorrect", "off");
  textarea.setAttribute("autocomplete", "off");
  textarea.spellcheck = false;
  terminal.onData((data) => {
    if (encoder.encode(data).length > 4096) {
      announce("notice", "Paste up to 4 KiB at a time.");
      return;
    }
    input(data);
  });
  terminal.onResize(reportSize);
}
const sequences = {
  esc: "\x1b",
  tab: "\t",
  ctrl: "\x03",
  up: "\x1b[A",
  down: "\x1b[B",
  left: "\x1b[D",
  right: "\x1b[C",
  enter: "\r",
};
$("keys").addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) e.preventDefault();
});
$("keys").onclick = (e) => {
  const key = e.target.closest("button")?.dataset.key;
  if (!key || !writable()) return;
  terminal.focus();
  if (sequences[key]) input(sequences[key]);
};
function filesView(on) {
  $("terminal-tab").setAttribute("aria-pressed", String(!on));
  $("files-tab").setAttribute("aria-pressed", String(on));
  $("terminal-pane").hidden = on;
  $("files-pane").hidden = !on;
  announce("notice");
  if (on) {
    terminal.blur();
    browse(directory);
  } else {
    resize();
    if (writable()) terminal.focus();
  }
}
$("terminal-tab").onclick = () => filesView(false);
$("files-tab").onclick = () => filesView(true);

function busy(value) {
  waiting = value;
  $("files-pane").setAttribute("aria-busy", String(value));
  $("refresh-folder").disabled = value;
  $("back").disabled = value || (!currentFile && directory === "/root");
}
function browse(path, read = false) {
  if (waiting || !isReady) return;
  announce("notice");
  busy(true);
  send({ type: read ? "read" : "list", path });
}
$("back").onclick = () =>
  browse(
    currentFile
      ? directory
      : directory.substring(0, directory.lastIndexOf("/")),
  );
$("refresh-folder").onclick = () =>
  browse(currentFile || directory, !!currentFile);
function icon(id) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"),
    use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#" + id);
  svg.append(use);
  return svg;
}
function entries(message) {
  const { path, entries } = message;
  $("path").textContent = directory = path;
  currentFile = "";
  busy(false);
  $("entries").hidden = false;
  $("content").hidden = true;
  $("entries").replaceChildren();
  $("entries").scrollTop = 0;
  if (!entries.length) {
    const hint = document.createElement("p");
    hint.textContent =
      "This folder is empty. Create a file in Terminal, then open Files again.";
    $("entries").append(hint);
  }
  for (const entry of entries) {
    const row = document.createElement("button");
    const dir = entry.kind === "directory";
    row.setAttribute("aria-label", entry.name);
    if (dir) row.className = "dir";
    row.disabled =
      !dir && (entry.kind !== "file" || !scopes.has("filesystem.read"));
    const name = document.createElement("span");
    name.textContent = entry.name;
    const size = document.createElement("small");
    size.textContent = dir
      ? ""
      : row.disabled
        ? "Other"
        : entry.size.toLocaleString() + " B";
    row.onclick = () => browse(path + "/" + entry.name, !dir);
    row.append(icon(dir ? "folder" : "sheet"), name, size, icon("right"));
    $("entries").append(row);
  }
}
function received(message) {
  switch (message.type) {
    case "ready":
      clearTimeout(bootTimer);
      isReady = true;
      $("boot").textContent = String(message.boot ?? "Temporary");
      $("machine").textContent = message.machine || $("machine").textContent;
      $("intro").hidden = true;
      $("workspace").hidden = false;
      $("more").hidden = false;
      scopes = new Set(message.scopes ?? connection.scopes ?? []);
      $("terminal-tab").disabled = !scopes.has("terminal.read");
      $("files-tab").disabled = !scopes.has("filesystem.list");
      $("terminal-pane").hidden = $("terminal-tab").disabled;
      $("files-pane").hidden = true;
      $("terminal-tab").setAttribute("aria-pressed", "true");
      $("files-tab").setAttribute("aria-pressed", "false");
      mode("Online", true);
      announce(
        "notice",
        "Temporary Linux session · Files can be lost on disconnect.",
      );
      setHeight();
      if ($("terminal-tab").disabled) {
        if (!$("files-tab").disabled) filesView(true);
        else
          announce(
            "notice",
            "No active interface access. Return to Activity to review permissions.",
          );
      }
      break;
    case "terminals":
      controls(message);
      break;
    case "output":
      if (message.id === view?.id && typeof message.data === "string")
        terminal.write(message.data);
      break;
    case "files":
      entries(message);
      break;
    case "file":
      $("path").textContent = currentFile = message.path;
      $("content").textContent = message.data || "Empty file · 0 B";
      $("entries").hidden = true;
      $("content").hidden = false;
      $("content").scrollTop = 0;
      busy(false);
      break;
    case "error":
      busy(false);
      announce(
        isReady ? "notice" : "problem",
        message.message || "Request failed.",
      );
      break;
  }
}

function reset() {
  run++;
  clearTimeout(bootTimer);
  clearInterval(leaseTick);
  approval?.abort();
  $("sessions").close();
  $("permission").close();
  $("shellbar").hidden = true;
  $("detached").hidden = true;
  view = connection = null;
  scopes.clear();
  ws?.close();
  ws = null;
  isReady = false;
  $("options").close();
  $("more").hidden = true;
  $("workspace").hidden = true;
  $("intro").hidden = false;
  terminal?.dispose();
  terminal = fit = null;
  $("console").replaceChildren();
  $("entries").replaceChildren();
  $("content").textContent = "";
  directory = "/root/Desktop";
  currentFile = "";
  waiting = false;
}
function promptKnown(known, problem = "") {
  if (!known && !problem) return openPairing();
  $("title").textContent = known
    ? "Reconnect to Linux"
    : "Sign in with your passkey";
  $("reconnect").hidden = !known;
  $("replace").hidden = false;
  mode("Disconnected");
  announce("problem", problem);
}
async function end(problem = "") {
  reset();
  const current = run;
  let known = false;
  try {
    known = await paired();
  } catch {}
  if (current === run) promptKnown(known, problem);
}
async function attempt() {
  const current = ++run;
  mode("Connecting…");
  $("reconnect").hidden = true;
  $("replace").hidden = true;
  $("title").textContent = "Connecting to Linux…";
  announce("problem");
  bootTimer = setTimeout(() => {
    if (current === run) end("Connection timed out. Try again.");
  }, 45000);
  try {
    const result = await connect();
    if (current !== run) {
      result.socket.close();
      return;
    }
    connection = result;
    ws = result.socket;
    ws.onmessage = (e) => {
      if (current === run) {
        try {
          received(JSON.parse(e.data));
        } catch {
          announce("notice", "Could not read the response.");
        }
      }
    };
    ws.onclose = () => {
      if (current === run)
        end("The session ended. Reconnect to use the machine.");
    };
    if (ws.readyState !== WebSocket.OPEN) throw Error("Connection lost");
    $("title").textContent = "Starting Linux…";
    $("machine").textContent = result.machine;
    $("expires").textContent = new Date(result.expiresAt).toLocaleString();
    startTerminal();
  } catch {
    if (current === run)
      await end("Check your connection or return to Activity to sign in.");
  }
}
$("reconnect").onclick = () => attempt();
$("more").onclick = () => $("options").showModal();
$("close").onclick = () => $("options").close();
$("disconnect").onclick = () => end();
$("replace").onclick = () => location.replace("/app/");
addEventListener("pagehide", () => reset());
addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
paired()
  .then((known) => (known ? attempt() : promptKnown(false)))
  .catch(() =>
    promptKnown(false, "Storage unavailable. Open in a normal browser window."),
  );
