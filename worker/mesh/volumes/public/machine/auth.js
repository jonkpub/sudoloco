const endpoint = "https://sudoloco-mesh-volumes-preview.newbpwn.workers.dev";

const slot = "sl.device.session.v1";
const credentialSlot = "sl.device.credential.v1";
function active() {
  if (!location.pathname.startsWith("/app/")) return null;
  const session = JSON.parse(sessionStorage.getItem(slot));
  return session &&
    session.credentialId === localStorage.getItem(credentialSlot) &&
    session.expiresAt > Date.now() + 1000
    ? session
    : null;
}
export async function paired() {
  return !!active();
}
async function request(current, path, body) {
  const r = await fetch(path, {
    method: "POST",
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "same-origin",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Passkey " + current.session,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    if (r.status === 401) sessionStorage.removeItem(slot);
    throw Error("Machine unavailable");
  }
  return r.json();
}
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const encode = (data) => btoa(String.fromCharCode(...new Uint8Array(data)));

// Use this PWA's existing credential. The assertion is bound to the requested
// operation, machine and end of the current session, never another enrollment.
export async function approveControl(machine, expiresAt, signal) {
  const current = active();
  if (
    !current ||
    !window.isSecureContext ||
    window !== window.top ||
    signal.aborted
  )
    throw Error();
  const path = "/v1/passkeys/machine-control";
  const body = { machine, operation: "terminal.control", expiresAt };
  const { credentialId } = current;
  const { challengeB64 } = await request(current, "/v1/passkeys/challenge", {
    credentialId,
    path,
    body,
  });
  const credential = await navigator.credentials.get({
    signal,
    publicKey: {
      challenge: decode(challengeB64),
      rpId: location.hostname,
      allowCredentials: [{ type: "public-key", id: decode(credentialId) }],
      userVerification: "required",
      timeout: 60000,
    },
  });
  if (signal.aborted || active()?.session !== current.session) throw Error();
  const { authenticatorData, clientDataJSON, signature } = credential.response;
  const assertion = {
    credentialId: encode(credential.rawId),
    authenticatorData: encode(authenticatorData),
    clientDataJSON: encode(clientDataJSON),
    signature: encode(signature),
  };
  const result = await request(current, path, {
    challengeB64,
    assertion,
    body,
  });
  if (!result.ok) throw Error();
}
export const selectionKey = (machine) => "sl.terminal.v1." + machine;
export async function connect() {
  const current = active();
  if (!current) throw Error("Sign in again.");
  const { machine, ticket, expiresAt, canApproveControl, scopes } =
    await request(current, "/v1/passkeys/machine", {});
  const socket = new WebSocket(
    endpoint.replace("https:", "wss:") + "/v2/socket",
    ["sudoloco-v2", "device." + machine + "." + ticket],
  );
  await new Promise((resolve, reject) => {
    const fail = () => {
      clearTimeout(timer);
      reject(Error("Could not attach. Reconnect to try again."));
    };
    const timer = setTimeout(() => {
      socket.close();
      fail();
    }, 15000);
    socket.addEventListener("error", fail, { once: true });
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        socket.removeEventListener("error", fail);
        resolve();
      },
      { once: true },
    );
  });
  const saved = sessionStorage.getItem(selectionKey(machine));
  const id = saved && /^[a-f0-9-]{36}$/.test(saved) ? saved : undefined;
  socket.send(JSON.stringify({ type: "start", id }));
  return { socket, machine, expiresAt, canApproveControl, scopes };
}
