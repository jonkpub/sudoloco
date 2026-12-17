// On-demand graphical observation for a headless machine (FR-023).
// Viewing is a separate, explicit capability: terminal or file grants never
// imply display access. Frames are captured only while an authorized viewer
// is attached, and blocked secret-manager windows are never described.
export const DEFAULT_DISPLAY_BLOCKLIST = Object.freeze([
  "deadbolt",
  "1password",
  "keepassxc",
  "bitwarden",
  "gnome-keyring",
]);

const DISPLAY_SCOPE = "display.observe";
const BLOCKED_EVENT = Object.freeze({
  type: "display_blocked",
  reason: "Blocked window visible",
});

const positiveInt = (value) =>
  value === undefined || value === null
    ? null
    : Number.isInteger(value) && value > 0
      ? value
      : NaN;

function hasExpired(peer, now) {
  if (peer.expired === true) return true;
  if (typeof peer.isExpired === "function") {
    try {
      if (peer.isExpired() === true) return true;
    } catch {
      return true;
    }
  }
  for (const value of [
    peer.expiresAt,
    peer.expires,
    peer.expiresOn,
    peer.leaseExpiresAt,
    peer.leaseUntil,
    peer.until,
  ])
    if (typeof value === "number" && Number.isFinite(value) && value <= now)
      return true;
  const lease = peer.lease;
  if (
    lease &&
    typeof lease === "object" &&
    typeof lease.expiresAt === "number" &&
    lease.expiresAt <= now
  )
    return true;
  return false;
}

function allowsDisplay(peer, now) {
  if (!peer || typeof peer !== "object" || hasExpired(peer, now)) return false;
  // If a peer advertises a scope list, display.observe must be in it. Peers
  // without a list are checked through their allows() capability callback.
  if (Array.isArray(peer.scopes) && !peer.scopes.includes(DISPLAY_SCOPE))
    return false;
  if (Array.isArray(peer.grants) && !peer.grants.includes(DISPLAY_SCOPE))
    return false;
  if (typeof peer.allows === "function") {
    try {
      return peer.allows(DISPLAY_SCOPE) === true;
    } catch {
      return false;
    }
  }
  return (
    (Array.isArray(peer.scopes) && peer.scopes.includes(DISPLAY_SCOPE)) ||
    (Array.isArray(peer.grants) && peer.grants.includes(DISPLAY_SCOPE))
  );
}

function strings(value, output, depth = 0) {
  if (depth > 8 || value == null) return;
  if (typeof value === "string") {
    output.push(value);
    return;
  }
  if (typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) strings(item, output, depth + 1);
    return;
  }
  for (const item of Object.values(value)) strings(item, output, depth + 1);
}

export function createDisplaySession({
  machineId,
  blocklist = DEFAULT_DISPLAY_BLOCKLIST,
  maxViewers = 4,
  headlessJobs,
  capture,
  now = Date.now,
} = {}) {
  if (typeof machineId !== "string" || machineId.length === 0)
    throw Error("Invalid machine identifier");
  if (!Number.isInteger(maxViewers) || maxViewers < 1 || maxViewers > 32)
    throw Error("Invalid viewer limit");
  if (typeof now !== "function") throw Error("Invalid clock");
  const blocked = [
    ...new Set(
      [...(blocklist ?? [])].map((item) => {
        if (typeof item !== "string" || item.trim().length === 0)
          throw Error("Invalid display blocklist");
        return item.trim().toLowerCase();
      }),
    ),
  ];
  if (headlessJobs !== undefined && !(headlessJobs instanceof Set))
    if (typeof headlessJobs?.[Symbol.iterator] !== "function")
      throw Error("Invalid headless jobs");
  const jobs =
    headlessJobs instanceof Set ? headlessJobs : new Set(headlessJobs ?? []);
  const viewers = new Map();
  const revoked = new WeakSet();
  let seq = 0;
  let stopped = false;

  function prune() {
    if (stopped) {
      viewers.clear();
      return [];
    }
    const at = now();
    for (const [peer, view] of viewers) {
      if (
        revoked.has(peer) ||
        (view.expiresAt !== null && view.expiresAt <= at) ||
        !allowsDisplay(peer, at)
      ) {
        clearTimeout(view.timer);
        viewers.delete(peer);
      }
    }
    return [...viewers.values()];
  }
  function detach(peer) {
    const view = viewers.get(peer);
    if (!view) return false;
    clearTimeout(view.timer);
    viewers.delete(peer);
    return true;
  }
  function revoke(peer) {
    if (peer === undefined) {
      let count = 0;
      for (const p of [...viewers.keys()]) {
        if (p && (typeof p === "object" || typeof p === "function"))
          revoked.add(p);
        if (detach(p)) count++;
      }
      return count;
    }
    if (peer && (typeof peer === "object" || typeof peer === "function"))
      revoked.add(peer);
    return detach(peer);
  }
  function attach(peer, options = {}) {
    if (stopped) throw Error("Display session stopped");
    if (
      !peer ||
      typeof peer !== "object" ||
      typeof peer.send !== "function" ||
      revoked.has(peer)
    )
      throw Error("Invalid viewer");
    prune();
    if (!allowsDisplay(peer, now())) throw Error("display.observe scope required");
    if (viewers.has(peer)) throw Error("Viewer already attached");
    if (viewers.size >= maxViewers) throw Error("Viewer limit reached");
    const maxWidth = positiveInt(options?.maxWidth);
    const maxHeight = positiveInt(options?.maxHeight);
    if (Number.isNaN(maxWidth) || Number.isNaN(maxHeight))
      throw Error("Invalid resolution cap");
    const at = now();
    let expiresAt = null;
    if (options?.expiresAt !== undefined) {
      if (
        typeof options.expiresAt !== "number" ||
        !Number.isFinite(options.expiresAt)
      )
        throw Error("Invalid display lease");
      expiresAt = options.expiresAt;
    } else {
      const lease =
        options?.leaseMs !== undefined ? options.leaseMs : options?.ttlMs;
      if (lease !== undefined) {
        if (!Number.isFinite(lease) || lease <= 0)
          throw Error("Invalid display lease");
        expiresAt = at + lease;
      }
    }
    if (expiresAt !== null && expiresAt <= at)
      throw Error("Expired display lease");
    const view = {
      id: crypto.randomUUID(),
      peer,
      maxWidth,
      maxHeight,
      attachedAt: at,
      expiresAt,
      timer: null,
    };
    if (expiresAt !== null) {
      view.timer = setTimeout(() => {
        if (viewers.get(peer) === view) detach(peer);
      }, Math.max(0, expiresAt - now()));
      view.timer.unref?.();
    }
    viewers.set(peer, view);
    return {
      id: view.id,
      maxWidth: view.maxWidth,
      maxHeight: view.maxHeight,
      attachedAt: view.attachedAt,
      expiresAt: view.expiresAt,
    };
  }
  function isBlocked(frame) {
    if (!blocked.length || !frame || typeof frame !== "object") return false;
    const titles = [];
    strings(frame.activeWindow, titles);
    strings(frame.visibleWindows, titles);
    return titles.some((title) => {
      const lower = title.toLowerCase();
      return blocked.some((word) => lower.includes(word));
    });
  }
  function send(peer, event) {
    if (typeof peer.send !== "function") return false;
    try {
      peer.send(event);
      return true;
    } catch {
      return false;
    }
  }
  function emitFrame(input) {
    const active = prune();
    if (active.length === 0) return { delivered: 0, active: false };
    let frame = input;
    if (frame === undefined) {
      frame = typeof capture === "function" ? capture() : {};
    } else if (typeof frame === "function") {
      frame = frame();
    } else if (frame && typeof frame.capture === "function") {
      frame = frame.capture();
    }
    if (!frame || typeof frame !== "object") frame = {};
    seq += 1;
    let delivered = 0;
    if (isBlocked(frame)) {
      for (const view of active)
        if (send(view.peer, { type: BLOCKED_EVENT.type, reason: BLOCKED_EVENT.reason }))
          delivered += 1;
      return { delivered, active: true, blocked: true };
    }
    // Drop raw window descriptors from normal frames as well; viewers receive
    // pixels/metadata, never host window inventory.
    const { capture: ignoredCapture, activeWindow, visibleWindows, ...rest } =
      frame;
    for (const view of active) {
      const event = {
        ...rest,
        type: "frame",
        seq,
        maxWidth: view.maxWidth,
        maxHeight: view.maxHeight,
      };
      if (send(view.peer, event)) delivered += 1;
    }
    return { delivered, active: true };
  }
  function addHeadlessJob(job) {
    jobs.add(job);
    return job;
  }
  function stop() {
    stopped = true;
    for (const view of viewers.values()) clearTimeout(view.timer);
    viewers.clear();
  }

  return {
    machineId,
    blocklist: Object.freeze(blocked),
    maxViewers,
    viewers,
    headlessJobs: jobs,
    get viewerCount() {
      return prune().length;
    },
    get stopped() {
      return stopped;
    },
    attach,
    attachViewer: attach,
    hasViewer: (peer) => viewers.has(peer),
    detach,
    detachViewer: detach,
    revoke,
    revokeViewer: revoke,
    emitFrame,
    addHeadlessJob,
    attachHeadlessJob: addHeadlessJob,
    startHeadlessJob: addHeadlessJob,
    stop,
  };
}
