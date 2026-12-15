import { readDecision } from "./decision.js";
import { videoResponse } from "./media.js";
// Rooms carry fixed demo events and short decision notes. A paired viewer in Live Peek can also
// receive opt-in, low-rate grayscale frames of the disposable VM.
import { DurableObject } from "cloudflare:workers";

const ttl = 10 * 60 * 1000;
const protocol = /^sl\.([a-f0-9]{64})$/;

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (
      ["/night.m4a", "/setup.mp4", "/features.mp4", "/noir.mp4"].includes(
        url.pathname,
      )
    )
      return videoResponse(request, env.ASSETS);
    if (!["/pair/open", "/pair/join"].includes(url.pathname))
      return new Response(null, { status: 404 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response(null, { status: 426 });
    if (request.headers.get("Origin") !== url.origin)
      return new Response(null, { status: 403 });
    // Keep the room reference out of request paths and access logs.
    let id;
    if (url.pathname === "/pair/open") {
      id = env.ROOMS.newUniqueId();
    } else {
      const match = protocol.exec(
        request.headers.get("Sec-WebSocket-Protocol") ?? "",
      );
      if (!match) return new Response(null, { status: 400 });
      try {
        id = env.ROOMS.idFromString(match[1]);
      } catch {
        return new Response(null, { status: 400 });
      }
    }
    return env.ROOMS.get(id).fetch(request);
  },
};

export class DemoRoom extends DurableObject {
  desktop = null;
  phone = null;
  pending = false;
  ended = false;
  peeking = false;
  sharing = false;
  nextFrame = 0;

  stopSharing() {
    clearTimeout(this.shareTimer);
    if (!this.sharing) return;
    this.sharing = false;
    for (const peer of [this.desktop, this.phone]) {
      if (peer?.readyState === WebSocket.OPEN) peer.send("share-stop");
    }
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.expiry);
    clearTimeout(this.shareTimer);
    for (const peer of [this.desktop, this.phone]) {
      if (peer?.readyState === WebSocket.OPEN) peer.close(1000, "Demo ended");
    }
  }

  fetch(request) {
    const desktop = new URL(request.url).pathname === "/pair/open";
    const [client, socket] = Object.values(new WebSocketPair());
    socket.binaryType = "arraybuffer";
    socket.accept();
    const headers = desktop
      ? {}
      : {
          "Sec-WebSocket-Protocol": request.headers.get(
            "Sec-WebSocket-Protocol",
          ),
        };
    const response = new Response(null, {
      status: 101,
      webSocket: client,
      headers,
    });
    if (this.ended || (desktop ? this.desktop : !this.desktop || this.phone)) {
      socket.send("unavailable");
      socket.close(1000, "Unavailable");
      return response;
    }

    socket.addEventListener("close", () => this.end());
    socket.addEventListener("error", () => this.end());
    if (desktop) {
      this.desktop = socket;
      this.expiry = setTimeout(() => this.end(), ttl);
      socket.send("invite:" + this.ctx.id.toString());
    } else {
      this.phone = socket;
      socket.send("paired");
      this.desktop.send("paired");
    }
    socket.addEventListener("message", ({ data }) => {
      if (this.ended || !this.phone) return;
      if (typeof data !== "string") {
        // Two 4-bit grayscale pixels per byte. Drop excess frames instead
        // of queuing video for a disconnected or slow phone.
        if (
          desktop &&
          this.sharing &&
          this.peeking &&
          data instanceof ArrayBuffer &&
          data.byteLength === 60000 &&
          Date.now() >= this.nextFrame &&
          !(this.phone.bufferedAmount > 0)
        ) {
          this.nextFrame = Date.now() + 1000;
          this.phone.send(data);
        }
        return;
      }
      if (desktop && data === "share-start" && this.peeking && !this.sharing) {
        this.sharing = true;
        this.shareTimer = setTimeout(() => this.stopSharing(), 60000);
        this.phone.send(data);
      } else if (data === "share-stop") {
        // The desktop may decline before any pixels have been sent.
        if (desktop && this.peeking && !this.sharing) this.phone.send(data);
        this.stopSharing();
      } else if (
        desktop &&
        [
          "ready",
          "terminal",
          "files",
          "editor",
          "approved",
          "denied",
          "replied",
          "build-failed",
          "build-passed",
          "build-checking",
          "booting",
        ].includes(data)
      ) {
        if (["approved", "replied", "denied"].includes(data))
          this.pending = false;
        if (data === "booting") this.stopSharing();
        this.phone.send(data);
      } else if (
        !desktop &&
        [
          "peek",
          "activity",
          "changes",
          "shell",
          "mute",
          "unmute",
          "request",
          "fix",
          "break",
        ].includes(data)
      ) {
        if (
          ["peek", "activity", "changes", "shell", "request"].includes(data)
        ) {
          this.stopSharing();
          this.peeking = data === "peek";
        }
        this.desktop.send(data);
      } else if (desktop && !this.pending && data === "request") {
        this.peeking = false;
        this.stopSharing();
        this.pending = true;
        this.phone.send("request");
      } else if (!desktop && this.pending && readDecision(data)) {
        this.pending = false;
        this.desktop.send(data);
      }
    });
    return response;
  }
}
