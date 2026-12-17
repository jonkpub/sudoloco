// sudo-touch browser bridge: the JS half of `crates/app/src/bridge.rs`.
//
// Loaded by index.html before app.js; exposes `globalThis.stBridge`. Rust calls
// these through wasm-bindgen externs. Three rules live here:
//
//   1. WebAuthn (Face ID) assertions for the paired host's challenge.
//   2. Web Push subscriptions and blind wakes — `{ type: "wake", ... }` payloads
//      only; never a command or secret in the push plane.
//   3. WebCrypto AES-256-GCM for `EncryptedEnvelope`s fanned out through the
//      Cloudflare Durable Object (the DO stores only ciphertext).
//
// No auth token, password, or vault secret ever leaves this page through
// Cloudflare: approvals and vault RPCs go straight back over the iroh stream.

(() => {
  const b64 = {
    enc: (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''),
    raw: (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))),
    dec: (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)),
  };

  const CRED_KEY = 'sudo-touch.webauthn.credId';

  // # WebAuthn
  //
  // The pairing handshake (IrohMessage::PairComplete) registers the device's
  // credential with the host; the cred id is kept here until the daemon's own
  // PairAck pins it. If none exists yet, create one with the platform
  // authenticator — this is the demo path; production pairs via QR.
  async function ensureCredential(rpId) {
    const stored = localStorage.getItem(CRED_KEY);
    if (stored) return { id: b64.dec(stored) };

    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'sudo-touch', id: rpId },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'sudo-touch device', displayName: 'sudo-touch device' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'required' },
        timeout: 60_000,
        attestation: 'none',
      },
    });
    localStorage.setItem(CRED_KEY, b64.enc(credential.rawId));
    return { id: new Uint8Array(credential.rawId) };
  }

  async function webauthnAssert(challengeB64, rpId) {
    const allow = await ensureCredential(rpId);
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: b64.dec(challengeB64),
        rpId,
        allowCredentials: [{ type: 'public-key', id: allow.id }],
        userVerification: 'required',
        timeout: 60_000,
      },
    });
    const response = assertion.response;
    return JSON.stringify({
      credentialId: b64.raw(assertion.rawId),
      authenticatorData: b64.raw(response.authenticatorData),
      clientDataJSON: b64.raw(response.clientDataJSON),
      signature: b64.raw(response.signature),
    });
  }

  // # Web Push (blind wakes only)
  async function pushSubscribe() {
    const registration = await navigator.serviceWorker.ready;
    const keyRes = await fetch('/api/push/vapid');
    if (!keyRes.ok) throw new Error(`vapid: ${keyRes.status}`);
    const { public_key: publicKey } = await keyRes.json();
    if (!publicKey) throw new Error('vapid: missing public key');
    const applicationServerKey = b64.dec(publicKey);
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
    const serialized = subscription.toJSON();
    if (!serialized.endpoint || !serialized.keys?.p256dh || !serialized.keys?.auth) {
      throw new Error('subscribe: browser returned incomplete keys');
    }
    const res = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        endpoint: serialized.endpoint,
        p256dh: serialized.keys.p256dh,
        auth: serialized.keys.auth,
      }),
    });
    if (!res.ok) throw new Error(`subscribe: ${res.status}`);
    return `endpoint ${new URL(subscription.endpoint).host}`;
  }

  async function pushWake() {
    const res = await fetch('/api/push/wake', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The whole payload: nothing here names a command, a user, or a secret.
      body: JSON.stringify({ kind: 'notification', id: 'test' }),
    });
    if (!res.ok) throw new Error(`wake: ${res.status}`);
    return 'blind wake queued';
  }

  // # WebCrypto: open an EncryptedEnvelope fanned out via the Cloudflare DO.
  async function decryptEnvelope(rawKeyB64, nonceB64, ctB64) {
    const key = await crypto.subtle.importKey('raw', b64.dec(rawKeyB64), 'AES-GCM', false, ['decrypt']);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64.dec(nonceB64) },
      key,
      b64.dec(ctB64),
    );
    return new TextDecoder().decode(plaintext);
  }

  // # voxl Live Peek (Phase 3)
  //
  // An overlay <canvas id="voxl-canvas"> positioned exactly over the Rune
  // sheet's frame area (Rust reports its laid-out rect; on the web host view
  // points are CSS pixels, so the mapping is identity). `StreamFrame`s arrive
  // over the direct iroh stream and decode here: H.264 through a WebCodecs
  // `VideoDecoder` (avc1.42001f), JPEG through `createImageBitmap` as the
  // fallback. Touch/key capture forwards `IrohMessage::StreamInput` back into
  // Rust — via `globalThis.stWasm.stream_input_event(json)` — only while the
  // Remote Input opt-in is enabled; otherwise the canvas is pointer-transparent
  // so the sheet stays draggable.
  const VOXL_H264_CODEC = 'avc1.42001f'; // baseline profile, level 3.1
  let voxl = null;

  function voxlRectCss(x, y, w, h) {
    const canvas = voxlEnsure();
    Object.assign(canvas.style, {
      left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`,
      display: 'block', borderRadius: '10px',
    });
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
  }

  function voxlEnsure() {
    if (voxl?.canvas?.isConnected) return voxl.canvas;
    let canvas = document.getElementById('voxl-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'voxl-canvas';
      Object.assign(canvas.style, {
        position: 'fixed', display: 'none', background: '#050505', zIndex: 30,
        pointerEvents: 'none', touchAction: 'none',
      });
      document.body.appendChild(canvas);
      // Remote input capture. Pointer events only land while the opt-in gives the
      // canvas `pointer-events: auto`; the window-level key/paste hooks check the
      // same flag so they stay inert otherwise.
      canvas.addEventListener('pointerdown', (e) => voxlPointer(e, 'down'));
      canvas.addEventListener('pointermove', (e) => voxlPointer(e, 'move'));
      canvas.addEventListener('pointerup', (e) => voxlPointer(e, 'up'));
      canvas.addEventListener('pointercancel', (e) => voxlPointer(e, 'up'));
      canvas.addEventListener('wheel', (e) => {
        if (!voxlInputAllowed()) return;
        e.preventDefault();
        voxlSendInput({ kind: 'scroll', dx: e.deltaX, dy: e.deltaY });
      }, { passive: false });
    }
    if (!voxl) {
      voxl = { canvas, decoder: null, decoderCodec: null, allowInput: false, lastSeq: 0 };
      window.addEventListener('keydown', (e) => {
        if (!voxlInputAllowed()) return;
        e.stopPropagation();
        e.preventDefault();
        voxlSendInput({ kind: 'key_down', key: e.key });
      });
      window.addEventListener('keyup', (e) => {
        if (!voxlInputAllowed()) return;
        e.stopPropagation();
        voxlSendInput({ kind: 'key_up', key: e.key });
      });
      window.addEventListener('paste', (e) => {
        if (!voxlInputAllowed()) return;
        const text = e.clipboardData?.getData('text/plain') ?? '';
        if (text) voxlSendInput({ kind: 'clipboard_paste', text });
      });
    }
    return canvas;
  }

  function voxlInputAllowed() {
    return Boolean(voxl?.allowInput && voxl.canvas.style.display !== 'none');
  }

  function voxlSendInput(event) {
    const wasm = globalThis.stWasm;
    if (voxlInputAllowed() && typeof wasm?.stream_input_event === 'function') {
      wasm.stream_input_event(JSON.stringify(event));
    }
  }

  function voxlPointer(e, phase) {
    if (!voxlInputAllowed()) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = voxl.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xNorm = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const yNorm = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const button = e.button === 2 ? 2 : e.button === 1 ? 1 : 0;
    if (phase === 'down') voxlSendInput({ kind: 'pointer_down', x_norm: xNorm, y_norm: yNorm, button });
    else if (phase === 'up') voxlSendInput({ kind: 'pointer_up', x_norm: xNorm, y_norm: yNorm, button });
    else voxlSendInput({ kind: 'pointer_move', x_norm: xNorm, y_norm: yNorm });
  }

  // Cover-fit any decoded frame (VideoFrame or ImageBitmap) into the canvas.
  function voxlDraw(source) {
    const ctx = voxl.canvas.getContext('2d');
    const [cw, ch] = [voxl.canvas.width, voxl.canvas.height];
    const [fw, fh] = [source.displayWidth ?? source.width, source.displayHeight ?? source.height];
    if (!fw || !fh) return;
    const scale = Math.max(cw / fw, ch / fh);
    const dw = fw * scale, dh = fh * scale;
    ctx.drawImage(source, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
  }

  async function voxlFrame(seq, tsUs, width, height, keyframe, codec, dataB64) {
    if (!voxl?.canvas?.isConnected) return; // no layout yet: drop, more follow
    if (seq <= voxl.lastSeq) return; // stale reorder guard
    voxl.lastSeq = seq;
    const bytes = b64.dec(dataB64);
    const codecLower = String(codec).toLowerCase();
    if ((codecLower.includes('264') || codecLower.includes('avc')) && typeof VideoDecoder !== 'undefined') {
      try {
        if (!voxl.decoder || voxl.decoderCodec !== 'h264') {
          voxl.decoder?.close();
          voxl.decoder = new VideoDecoder({
            output: (frame) => { try { voxlDraw(frame); } finally { frame.close(); } },
            error: (e) => console.warn('voxl: decode error', e),
          });
          voxl.decoder.configure({ codec: VOXL_H264_CODEC, optimizeForLatency: true });
          voxl.decoderCodec = 'h264';
          voxl.lastSeq = 0;
        }
        voxl.decoder.decode(new EncodedVideoChunk({
          type: keyframe ? 'key' : 'delta',
          timestamp: Math.max(0, Math.round(tsUs)),
          data: bytes,
        }));
      } catch (e) {
        console.warn('voxl: H.264 path failed', e);
      }
    } else {
      // JPEG (or a browser without WebCodecs): decode the whole frame as an image.
      try {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        voxlDraw(bitmap);
        bitmap.close?.();
      } catch {
        // ignore a torn frame; the next one is a keyframe away
      }
    }
  }

  async function sandboxCheck(command, boxId) {
    const res = await fetch('/api/sandbox/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command, box_id: boxId || 'edge-check' }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`sandbox(${res.status}): ${text}`);
    return text;
  }

  async function setAppBadge(count) {
    const n = Math.max(0, Number(count) || 0);
    try {
      if (n > 0 && typeof navigator.setAppBadge === 'function') {
        await navigator.setAppBadge(n);
      } else if (n === 0 && typeof navigator.clearAppBadge === 'function') {
        await navigator.clearAppBadge();
      }
    } catch { /* ignore unsupported browsers */ }
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: 'badge', count: n });
    } catch { /* ignore */ }
  }

  async function enrollPasskey(rpId) {
    const host = rpId && rpId !== 'localhost' ? rpId : location.hostname;
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'sudo-touch', id: host },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'sudo-touch device',
          displayName: 'sudo-touch Face ID',
        },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'required',
        },
        timeout: 60_000,
        attestation: 'none',
      },
    });
    localStorage.setItem(CRED_KEY, b64.enc(credential.rawId));
    const spki = credential.response?.getPublicKey?.();
    const spkiBytes = spki ? new Uint8Array(spki) : null;
    // WebAuthn returns DER SubjectPublicKeyInfo. For an ES256 credential its
    // final 65 bytes are the uncompressed SEC1 point (0x04 || x || y). Send
    // only canonical x || y so the device and host fingerprint identical
    // bytes and the daemon can reject malformed or non-P-256 keys.
    if (!spkiBytes || spkiBytes.length < 65 || spkiBytes[spkiBytes.length - 65] !== 0x04) {
      throw new Error('Authenticator did not return an ES256 P-256 public key');
    }
    const publicKeyXY = spkiBytes.slice(spkiBytes.length - 64);
    return JSON.stringify({
      credentialId: b64.raw(credential.rawId),
      publicKeyB64: b64.raw(publicKeyXY),
    });
  }

  function notificationStatus() {
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (isIos && navigator.standalone === false) return 'needs-homescreen';
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
    return Notification.permission;
  }

  function isStandalonePwa() {
    return Boolean(
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      navigator.standalone === true,
    );
  }

  function readPairingHash() {
    const h = window.location.hash || '';
    if (!h.startsWith('#/pair?')) return '';
    try {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch { /* ignore */ }
    return h;
  }

  async function scanQrCode() {
    if (typeof BarcodeDetector === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Use your iPhone Camera app on the terminal QR, or paste the pairing URL.');
    }
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const overlay = document.createElement('div');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', background: 'rgba(5,6,8,0.92)', zIndex: '90',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '14px',
      fontFamily: 'system-ui, sans-serif', color: '#e8e8e8',
    });
    const video = document.createElement('video');
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    Object.assign(video.style, { width: 'min(82vw, 320px)', borderRadius: '16px', border: '1px solid #3f3f46' });
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel Scan';
    Object.assign(cancel.style, {
      padding: '10px 18px', borderRadius: '10px', border: '1px solid #3f3f46',
      background: '#161616', color: '#e8e8e8', fontSize: '14px',
    });
    overlay.append(video, cancel);
    document.body.appendChild(overlay);
    await video.play();
    return await new Promise((resolve, reject) => {
      let done = false;
      const cleanup = () => {
        done = true;
        stream.getTracks().forEach((t) => t.stop());
        overlay.remove();
      };
      cancel.onclick = () => { cleanup(); reject(new Error('Scan cancelled')); };
      const tick = async () => {
        if (done) return;
        try {
          const hits = await detector.detect(video);
          if (hits.length > 0 && hits[0].rawValue) {
            cleanup();
            resolve(hits[0].rawValue);
            return;
          }
        } catch { /* ignore frame error */ }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  globalThis.stBridge = {
    webauthnAssert,
    enrollPasskey,
    pushSubscribe,
    pushWake,
    notificationStatus,
    isStandalonePwa,
    setAppBadge,
    readPairingHash,
    scanQrCode,
    sandboxCheck,
    decryptEnvelope,
    // voxl Live Peek: Rust drives the overlay canvas through these.
    streamLayout: (x, y, w, h) => voxlRectCss(x, y, w, h),
    streamFrame: voxlFrame,
    streamHide: () => {
      if (!voxl) return;
      voxl.allowInput = false;
      voxl.lastSeq = 0;
      try { voxl.decoder?.close(); } catch { /* already closed */ }
      voxl.decoder = null;
      voxl.decoderCodec = null;
      voxl.canvas.style.display = 'none';
      voxl.canvas.style.pointerEvents = 'none';
    },
    streamSetInput: (enabled) => {
      if (!voxl) { if (!enabled) return; voxlEnsure(); }
      voxl.allowInput = Boolean(enabled);
      voxl.canvas.style.pointerEvents = voxl.allowInput ? 'auto' : 'none';
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    nowSecs: () => Date.now() / 1000,
  };
})();
