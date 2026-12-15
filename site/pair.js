import {
  compose,
  guestDecision,
  messageLimit,
  readDecision,
} from "./decision.js";
import QRCode from "qrcode";

const styles = `<style>
#sheet .pair-grid{display:grid;grid-template-columns:minmax(0,1fr) 240px;gap:18px}
#sheet .pair-grid iframe{height:clamp(300px,60svh,580px)}
#sheet .pair-ui{display:flex;flex-direction:column;gap:12px;align-items:stretch;font-size:13px;line-height:1.5}
#sheet .pair-ui small{font-size:11px}
#sheet .pair-ui button{padding:9px 14px;justify-content:center;border:1px solid var(--hot);font-weight:bold;font-size:14px}
#sheet .pair-ui button:enabled:hover,#sheet .pair-ui button.main{background:var(--hot);color:#080508}
#sheet .pair-ui button:disabled{opacity:.4;cursor:default}
#sheet .pair-ui a{color:var(--paper);text-decoration:underline}
#sheet .pair-ui canvas{width:clamp(135px,25svh,210px)!important;height:auto!important}
#sheet .pair-ui [role=status]{color:var(--paper);font-size:15px}
#sheet .phone-view{max-width:450px;margin:auto;padding:24px 0}
#sheet .phone-view textarea{font:16px system-ui;border:1px solid #777;border-radius:8px;background:#121212;color:white;padding:10px;resize:vertical}
#sheet .phone-view code{display:block;color:var(--paper);font-size:18px}
@media(max-width:720px){
  #sheet .pair-grid{grid-template-columns:1fr;gap:10px}
  #sheet .pair-grid iframe{height:34svh;min-height:215px}
  #sheet .pair-ui{gap:8px}
  #sheet .pair-ui canvas{width:155px!important}
  #sheet .pair-ui:has(#invite:not([hidden])) #request{display:none}
}
</style>`;

export function connect(id) {
  const url = new URL(id ? "/pair/join" : "/pair/open", location.origin);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return id ? new WebSocket(url, "sl." + id) : new WebSocket(url);
}

export function mount(sheet) {
  sheet.innerHTML =
    styles +
    `<h3>Linux sandbox</h3>
  <p>A temporary Linux VM runs in this tab. Only demo signals and decision messages cross devices. Closing erases the VM.</p>
  <div class="pair-grid">
    <iframe title="Linux terminal" src="/linux/index.html" sandbox="allow-scripts allow-same-origin"></iframe>
    <div class="pair-ui">
      <small>Phone pairing · Demo</small>
      <div id="pairStatus" role="status">Pair a phone to answer a test request.</div>
      <button class="main" id="pair">Pair a phone</button>
      <canvas hidden aria-label="Scan this demo invitation"></canvas>
      <a hidden id="invite" target="_blank" rel="noopener noreferrer">Open phone view in a new tab ↗</a>
      <button id="request" disabled>Send request</button>
      <span>One phone per demo. Expires in 10 minutes.</span>
      <a href="/linux/sources.txt" target="_blank" rel="noopener">Linux sources ↗</a>
    </div>
  </div>`;
  const find = (s) => sheet.querySelector(s);
  const frame = find("iframe"),
    status = find("#pairStatus"),
    pair = find("#pair");
  const request = find("#request"),
    invite = find("#invite"),
    qr = find("canvas");
  let ws,
    ready = false,
    paired = false,
    pending = false,
    timer;
  const post = (type, approved) =>
    frame.contentWindow?.postMessage({ type, approved }, location.origin);
  const refresh = () => {
    request.disabled = !ready || !paired || pending;
  };
  function stop() {
    clearTimeout(timer);
    if (pending) post("sl-decision", false);
    pending = paired = false;
    pair.hidden = pair.disabled = false;
    invite.hidden = qr.hidden = true;
    invite.removeAttribute("href");
    if (ws) {
      ws.onmessage = ws.onclose = null;
      ws.close();
      ws = null;
    }
    refresh();
  }
  function guest(event) {
    if (
      event.origin !== location.origin ||
      event.source !== frame.contentWindow
    )
      return;
    switch (event.data?.type) {
      case "sl-ready":
        if (pending) stop();
        ready = true;
        refresh();
        break;
      case "sl-cancel":
        if (pending) {
          stop();
          status.textContent = "Request cancelled. Pair again to retry.";
        }
        break;
      case "sl-request":
        clearTimeout(timer);
        if (!paired || ws?.readyState !== WebSocket.OPEN) {
          post("sl-decision", false);
          status.textContent = "Denied. Pair a phone first.";
        } else if (!pending) {
          pending = true;
          refresh();
          status.textContent = "Waiting for phone…";
          ws.send("request");
        }
    }
  }
  window.addEventListener("message", guest);
  request.onclick = () => {
    request.disabled = true;
    status.textContent = "Starting demo request…";
    post("sl-start");
    timer = setTimeout(() => {
      status.textContent = "Return to the Linux prompt and retry.";
      refresh();
    }, 8000);
  };
  pair.onclick = () => {
    pair.disabled = true;
    status.textContent = "Creating a one-use invitation…";
    ws = connect();
    ws.onclose = () => {
      stop();
      status.textContent = "Demo offline or expired. Pair again to retry.";
    };
    ws.onmessage = ({ data }) => {
      if (data.startsWith("invite:")) {
        invite.href = location.origin + "/#phone=" + data.slice(7);
        status.textContent = "Scan with your phone or open a second tab.";
        invite.hidden = false;
        pair.hidden = true;
        QRCode.toCanvas(qr, invite.href, { width: 360 }).then(() => {
          if (!invite.hidden) qr.hidden = false;
        });
      } else if (data === "paired") {
        paired = true;
        invite.hidden = qr.hidden = true;
        invite.removeAttribute("href");
        status.textContent = "Phone paired. Send a demo request.";
        refresh();
      } else if (pending) {
        const answer = readDecision(data);
        if (!answer) return;
        frame.contentWindow?.postMessage(
          guestDecision(answer),
          location.origin,
        );
        pending = false;
        const label = answer.reply
          ? "Replied without approval"
          : answer.approved
            ? "Approved"
            : "Declined";
        status.textContent =
          label + (answer.message ? " · " + answer.message : " in the demo.");
        refresh();
      }
    };
  };
  return () => {
    window.removeEventListener("message", guest);
    stop();
  };
}

export function phone(sheet) {
  const id = location.hash.slice("#phone=".length);
  history.replaceState(null, "", location.pathname);
  sheet.innerHTML =
    styles +
    `<div class="pair-ui phone-view">
    <small>Sudoloco · Phone demo</small>
    <h3>Back room</h3>
    <div id="phoneStatus" role="status">Connecting…</div>
    <code hidden>sudoloco request</code>
    <textarea id="message" disabled rows="2" maxlength="${messageLimit}" aria-label="Message to agent" placeholder="Message to agent…"></textarea>
    <button id="approve" disabled class="main">Approve</button>
    <button id="reply" disabled>Reply</button>
    <button id="deny" disabled>Decline</button>
    <span>Reply sends a message without approval. Use demo data only.</span>
  </div>`;
  const status = sheet.querySelector("#phoneStatus"),
    command = sheet.querySelector("code");
  const message = sheet.querySelector("#message"),
    reply = sheet.querySelector("#reply"),
    approve = sheet.querySelector("#approve"),
    deny = sheet.querySelector("#deny");
  const unavailable = () => {
    status.textContent =
      "Invitation used or expired. Pair again on the desktop.";
  };
  if (!/^[a-f0-9]{64}$/.test(id)) {
    unavailable();
    return () => {};
  }
  const ws = connect(id);
  function lock() {
    message.value = "";
    message.disabled =
      reply.disabled =
      approve.disabled =
      deny.disabled =
      command.hidden =
        true;
  }
  ws.onmessage = ({ data }) => {
    if (data === "paired")
      status.textContent = "Paired. Waiting for a demo request…";
    if (data === "unavailable") unavailable();
    if (data === "request") {
      status.textContent = "Approve this demo request on sudoloco?";
      message.disabled =
        approve.disabled =
        deny.disabled =
        command.hidden =
          false;
    }
  };
  ws.onclose = () => {
    lock();
    unavailable();
  };
  function respond(choice) {
    const data = compose(choice, message.value);
    if (message.disabled || !data) return;
    lock();
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(data);
      status.textContent =
        {
          approve: "Approved.",
          reply: "Replied without approval.",
          deny: "Declined.",
        }[choice] + " Waiting for another request…";
    }
  }
  message.oninput = () => (reply.disabled = !compose("reply", message.value));
  approve.onclick = () => respond("approve");
  reply.onclick = () => respond("reply");
  deny.onclick = () => respond("deny");
  return () => ws.close();
}
