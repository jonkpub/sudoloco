// Independent graphical sessions on one machine (FR-037).
// Each desktop is backed by its own display session, viewer list and
// exclusive input lease. Frames, blocklist events and input never cross
// between sessions, and closing one desktop leaves sibling desktops and
// headless jobs untouched.
import { createDisplaySession } from "./display.mjs";

const DISPLAY_SCOPE = "display.observe";
const INPUT_SCOPE = "display.input";
const DEFAULT_INPUT_LEASE_MS = 30000;

function resolveNow(option) {
  if (option === undefined) return Date.now();
  if (typeof option === "function") {
    let value;
    try {
      value = option();
    } catch {
      throw Error("Invalid clock");
    }
    if (typeof value !== "number" || !Number.isFinite(value))
      throw Error("Invalid clock");
    return value;
  }
  if (typeof option === "number" && Number.isFinite(option)) return option;
  throw Error("Invalid clock");
}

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

function allowsScope(peer, scope, now) {
  if (!peer || typeof peer !== "object" || hasExpired(peer, now)) return false;
  if (Array.isArray(peer.scopes) && !peer.scopes.includes(scope)) return false;
  if (Array.isArray(peer.grants) && !peer.grants.includes(scope)) return false;
  if (typeof peer.allows === "function") {
    try {
      return peer.allows(scope) === true;
    } catch {
      return false;
    }
  }
  return (
    (Array.isArray(peer.scopes) && peer.scopes.includes(scope)) ||
    (Array.isArray(peer.grants) && peer.grants.includes(scope))
  );
}

function allowsInput(peer, now) {
  return (
    allowsScope(peer, DISPLAY_SCOPE, now) &&
    allowsScope(peer, INPUT_SCOPE, now)
  );
}

function validateBlocklist(blocklist) {
  if (blocklist === undefined || blocklist === null) return;
  let list;
  try {
    list = [...blocklist];
  } catch {
    throw Error("Invalid display blocklist");
  }
  for (const item of list)
    if (typeof item !== "string" || item.trim().length === 0)
      throw Error("Invalid display blocklist");
}

function clearInputLease(state) {
  if (state.inputTimer) {
    clearTimeout(state.inputTimer);
    state.inputTimer = null;
  }
  state.inputHolder = null;
  state.inputExpiresAt = null;
}

function pruneInputLease(state, at) {
  if (!state.inputHolder) return null;
  if (
    state.inputExpiresAt === null ||
    state.inputExpiresAt <= at ||
    state.closed ||
    state.display.stopped ||
    !allowsInput(state.inputHolder, at)
  ) {
    clearInputLease(state);
    return null;
  }
  return state.inputHolder;
}

export function createDesktopMultiplexer({
  machineId,
  maxSessions = 4,
  blocklist,
} = {}) {
  if (typeof machineId !== "string" || machineId.length === 0)
    throw Error("Invalid machine identifier");
  if (!Number.isInteger(maxSessions) || maxSessions < 1 || maxSessions > 32)
    throw Error("Invalid desktop session limit");
  validateBlocklist(blocklist);

  const sessions = new Map();

  function getState(sessionId) {
    if (typeof sessionId !== "string" || sessionId.length === 0)
      throw Error("Invalid desktop session identifier");
    const state = sessions.get(sessionId);
    if (!state) throw Error("Unknown desktop session");
    return state;
  }

  function createDesktop(
    sessionId,
    { workspaceRoot = "/root/Desktop", headlessJobs } = {},
  ) {
    if (typeof sessionId !== "string" || sessionId.trim().length === 0)
      throw Error("Invalid desktop session identifier");
    if (sessions.has(sessionId)) throw Error("Desktop session already exists");
    if (sessions.size >= maxSessions) throw Error("Desktop session limit reached");
    if (
      typeof workspaceRoot !== "string" ||
      workspaceRoot.trim().length === 0
    )
      throw Error("Invalid workspace root");
    const display = createDisplaySession({
      machineId,
      blocklist,
      headlessJobs,
    });
    const state = {
      sessionId,
      machineId,
      workspaceRoot,
      display,
      closed: false,
      inputHolder: null,
      inputExpiresAt: null,
      inputTimer: null,
      inputSeq: 0,
      inputs: [],
    };

    const releaseHolder = (peer) => {
      if (peer !== undefined && state.inputHolder !== peer) return false;
      if (state.inputHolder === null) return false;
      clearInputLease(state);
      return true;
    };
    const originalRevoke = display.revoke.bind(display);
    const revoke = (peer) => {
      if (peer === undefined) releaseHolder();
      else releaseHolder(peer);
      return originalRevoke(peer);
    };
    display.revoke = revoke;
    display.revokeViewer = revoke;

    const desktop = {
      sessionId,
      machineId,
      workspaceRoot,
      display,
      get headlessJobs() {
        return display.headlessJobs;
      },
      get viewers() {
        return display.viewers;
      },
      get closed() {
        return state.closed;
      },
      get inputLeaseHolder() {
        return state.inputHolder;
      },
      get inputLeaseExpiresAt() {
        return state.inputExpiresAt;
      },
      get inputSeq() {
        return state.inputSeq;
      },
      get inputEvents() {
        return state.inputs;
      },
    };
    state.desktop = desktop;
    sessions.set(sessionId, state);
    return desktop;
  }

  function attachViewer(sessionId, peer, opts) {
    const state = getState(sessionId);
    return state.display.attachViewer(peer, opts);
  }

  function detachViewer(sessionId, peer) {
    const state = getState(sessionId);
    const released = state.inputHolder === peer;
    if (released) clearInputLease(state);
    const detached = state.display.detachViewer(peer);
    return detached || released;
  }

  function revokeViewer(sessionId, peer) {
    const state = getState(sessionId);
    if (peer === undefined) clearInputLease(state);
    else if (state.inputHolder === peer) clearInputLease(state);
    return state.display.revokeViewer(peer);
  }

  function emitDesktopFrame(sessionId, frame) {
    const state = getState(sessionId);
    return state.display.emitFrame(frame);
  }

  function claimInputLease(
    sessionId,
    peer,
    { leaseMs = DEFAULT_INPUT_LEASE_MS, now } = {},
  ) {
    const state = getState(sessionId);
    if (typeof leaseMs !== "number" || !Number.isFinite(leaseMs) || leaseMs <= 0)
      throw Error("Invalid input lease");
    const at = resolveNow(now);
    if (!allowsInput(peer, at))
      throw Error("display.input and display.observe scopes required");
    if (!state.display.hasViewer(peer))
      throw Error("Viewer must be attached to claim input lease");
    pruneInputLease(state, at);
    if (state.inputHolder && state.inputHolder !== peer)
      throw Error("Input lease already held");
    const expiresAt = at + leaseMs;
    if (!Number.isFinite(expiresAt)) throw Error("Invalid input lease");
    if (state.inputTimer) clearTimeout(state.inputTimer);
    state.inputHolder = peer;
    state.inputExpiresAt = expiresAt;
    state.inputTimer = null;
    if (now === undefined) {
      const timer = setTimeout(() => {
        if (
          state.inputHolder === peer &&
          state.inputExpiresAt === expiresAt
        )
          clearInputLease(state);
      }, Math.max(0, leaseMs));
      timer.unref?.();
      state.inputTimer = timer;
    }
    return {
      sessionId,
      holder: peer,
      inputLeaseHolder: peer,
      expiresAt,
      inputLeaseExpiresAt: expiresAt,
    };
  }

  function releaseInputLease(sessionId, peer) {
    const state = getState(sessionId);
    if (state.inputHolder !== peer) return false;
    clearInputLease(state);
    return true;
  }

  function sendDesktopInput(sessionId, peer, event, { now } = {}) {
    const state = getState(sessionId);
    const at = resolveNow(now);
    pruneInputLease(state, at);
    if (
      state.inputHolder !== peer ||
      !state.display.hasViewer(peer) ||
      !allowsInput(peer, at)
    )
      throw Error("Input lease required");
    if (!event || typeof event !== "object")
      throw Error("Invalid desktop input");
    state.inputSeq += 1;
    const record = { sessionId, seq: state.inputSeq, event };
    state.inputs.push(record);
    return record;
  }

  function closeDesktop(sessionId) {
    if (typeof sessionId !== "string" || sessionId.length === 0)
      throw Error("Invalid desktop session identifier");
    const state = sessions.get(sessionId);
    if (!state) return false;
    state.closed = true;
    clearInputLease(state);
    state.display.stop();
    sessions.delete(sessionId);
    return true;
  }

  const multiplexer = {
    machineId,
    maxSessions,
    sessions,
    desktops: sessions,
    get sessionCount() {
      return sessions.size;
    },
    getDesktop(sessionId) {
      if (typeof sessionId !== "string" || sessionId.length === 0)
        throw Error("Invalid desktop session identifier");
      return sessions.get(sessionId)?.desktop;
    },
    listDesktops() {
      return [...sessions.values()].map((state) => state.desktop);
    },
    createDesktop,
    attachViewer,
    detachViewer,
    revokeViewer,
    emitDesktopFrame,
    claimInputLease,
    releaseInputLease,
    sendDesktopInput,
    closeDesktop,
  };
  return multiplexer;
}
