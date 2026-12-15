// One worker and one non-persistent kernel per desktop. Only packaged
// binaries are mounted. No net backend, host mounts or clipboard.
import { createKernel } from "/guest/web.mjs";
import { Runtime } from "psychoscript";
let vm,
  pty,
  linked = false,
  waiting = false;
const send = (type, data) => postMessage({ type, data });
const notify = (line) => {
  const msg = String(line)
    .replace(/[^ -~]/g, " ")
    .slice(0, 180);
  pty?.write("n " + msg + "\n");
  send("notice", String(line).slice(0, 180));
};
const policy = Runtime.make({ globals: () => ({ linked, waiting }) });
async function run(command) {
  const r = await vm.exec("/bin/sh", ["-c", command]);
  if (r.exitCode !== 0)
    throw Error(
      r.stderr.trim().slice(-240) || "Command failed (" + r.exitCode + ")",
    );
  return r.stdout.trim();
}
async function boot() {
  vm = await createKernel({
    distro: new URL("/guest/alpine.erofs", self.location).href,
    worker: false,
    memoryMiB: 768,
    display: { width: 640, height: 480 },
    commands: {
      "notify-send": ({ args }) => {
        notify(args.join(" · "));
        return 0;
      },
    },
  });
  const system = await run(
    'printf "Alpine %s · Linux %s · %s" "$(cat /etc/alpine-release)" "$(uname -r)" "$(uname -m)"',
  );
  const files = await Promise.all(
    [
      "x.tgz",
      "desk",
      "twmrc",
      "agent.sh",
      "browser.sh",
      "provider",
      "opencode.json",
      "setup.sh",
    ].map(async (f) => {
      const r = await fetch("/guest/" + f);
      if (!r.ok) throw Error("Missing Linux desktop component " + f);
      return [f, new Uint8Array(await r.arrayBuffer())];
    }),
  );
  const site = await fetch("/").then((r) => r.text());
  await vm.mount(
    "/mnt/gui",
    {
      ...Object.fromEntries(files),
      "index.html": new TextEncoder().encode(site),
    },
    { readOnly: true },
  );
  send("progress", system);
  await run(
    "set -e; sudo tar xzf /mnt/gui/x.tgz -C /; cd /usr/share/fonts/misc; sudo mkfontscale -b -s; sudo mkdir -p /tmp/.X11-unix; sudo chmod 1777 /tmp/.X11-unix; cp /mnt/gui/desk /tmp/desk; chmod +x /tmp/desk",
  );
  await vm.spawn("sh", [
    "-c",
    "exec Xvfb :0 -screen 0 640x480x24 -nolisten tcp -extension GLX -fp /usr/share/fonts/misc >/tmp/X.log 2>&1",
  ]);
  pty = await vm.spawn("sh", [
    "-c",
    "export DISPLAY=:0 LANG=C; until test -S /tmp/.X11-unix/X0; do sleep .1; done; twm -f /mnt/gui/twmrc >/tmp/twm.log 2>&1 & sleep .45; exec /tmp/desk",
  ]);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("X11 did not start")), 20000);
    let log = "";
    pty.output
      .pipeTo(
        new WritableStream({
          write(b) {
            log = (log + new TextDecoder().decode(b)).slice(-250);
            if (log.includes("ready")) {
              clearTimeout(timer);
              resolve();
            }
          },
        }),
      )
      .catch(() => reject(Error("Linux display closed")));
  });
  send("progress", "Starting X11 and OpenCode…");
  await run(`set -e
    mkdir -p /tmp/site/cgi-bin ~/.cache/opencode
    printf 18 > ~/.cache/opencode/version
    echo '{}' > ~/.cache/opencode/models.json
    cp /mnt/gui/opencode.json /mnt/gui/setup.sh .
    cp /mnt/gui/index.html /tmp/site/index.html
    cp /mnt/gui/provider /tmp/site/cgi-bin/ai
    chmod +x /tmp/site/cgi-bin/ai
    echo '127.0.0.1 sudolo.co' | sudo tee -a /etc/hosts >/dev/null
    sudo ln -s /bin/busybox-extras /usr/local/bin/httpd
    httpd -p 127.0.0.1:8888 -h /tmp/site
    sudo httpd -p 127.0.0.1:80 -h /tmp/site
    links -dump -width 36 http://sudolo.co/ | grep -i sudolo >/dev/null`);
  const terminal = async (args) =>
    vm.spawn("sh", [
      "-c",
      "DISPLAY=:0 TERM=xterm exec xterm -fn 8x13 -geometry " + args,
    ]);
  await terminal(
    "37x28+8+61 -bg '#111820' -fg ivory -title OpenCode -e sh /mnt/gui/agent.sh",
  );
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await terminal(
    "37x28+323+61 -bg '#f8f5ed' -fg black -title 'Links | sudolo.co' -e sh /mnt/gui/browser.sh",
  );
  await new Promise((resolve) => setTimeout(resolve, 1200));
  send("booted", system);
  stageAgent().catch(() => {
    fast = true;
    send("agentError");
  });
}
async function stageAgent() {
  const chunks = {};
  for (const suffix of ["aa", "ab", "ac", "ad"]) {
    const r = await fetch("/guest/oc-" + suffix);
    if (!r.ok) throw Error("OpenCode archive unavailable");
    chunks[suffix] = new Uint8Array(await r.arrayBuffer());
  }
  const mount = await vm.mount("/mnt/oc", chunks, { readOnly: true });
  try {
    await run(
      "cat /mnt/oc/a* | sudo tar xzf - -C /tmp package/bin/opencode && sudo mv /tmp/package/bin/opencode /usr/local/bin/ && touch /tmp/oc-ready",
    );
  } finally {
    await mount.unmount();
  }
}
let fast = false,
  paired = false;
async function install() {
  const names = ["sudo-touchd", "sudo-touch-agent", "site_phone"];
  const pkg = await Promise.all(
    names.map(async (name) => {
      const response = await fetch("/guest/" + name);
      if (!response.ok) throw Error(name + " is unavailable");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes[0] !== 127 || bytes[1] !== 69 || bytes[18] !== 183)
        throw Error("Expected an ARM64 executable");
      return [name, bytes];
    }),
  );
  const mount = await vm.mount("/mnt/sudoloco", Object.fromEntries(pkg), {
    readOnly: true,
  });
  try {
    await run("touch /tmp/install-start");
    let method = "opencode";
    for (let i = 0; i < 750; i++) {
      const state = await run(
        "if test -s /tmp/invite; then echo ready; elif test -f /tmp/fallback; then echo fallback; else echo waiting; fi",
      );
      if (state === "ready") break;
      if (state === "fallback" || fast || i === 749) {
        method = "direct";
        await run("killall opencode 2>/dev/null || true; sh setup.sh");
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    await run("sudo sudo-touchd status | grep 'forward=false'");
    const info = JSON.parse(await run("cat /tmp/invite"));
    send("installer", method);
    send("installed", info.qr_payload);
  } finally {
    await mount.unmount();
  }
}
// Start the real services after the CLI has committed the approved rules.
// Alpine has no session bus here. notify-send uses the kernel command bridge.
async function startServices() {
  await vm.spawn("/bin/sh", [
    "-c",
    "exec sudo sudo-touchd serve >/dev/null 2>&1",
  ]);
  await run(
    "for i in $(seq 1 80); do test -S /run/sudo-touch/agent.sock && break; sleep .1; done; sudo chgrp user /run/sudo-touch/agent.sock",
  );
  await vm.spawn("/bin/sh", ["-c", "exec sudo-touch-agent >/dev/null 2>&1"]);
  await run("sleep .2; pidof sudo-touchd && pidof sudo-touch-agent");
}
// The disposable desktop owns exactly one virtual handset. Rotate its
// guest-only identity before issuing another single-use invitation.
async function renew() {
  waiting = linked = paired = false;
  await run(
    "sudo killall sudo-touch-agent sudo-touchd 2>/dev/null || true; sleep .3; sudo sudo-touchd reset && sudo sudo-touchd toggle --forward false && sudo sudo-touchd qr --json >/tmp/new-invite && mv /tmp/new-invite /tmp/invite",
  );
  send("denied", JSON.parse(await run("cat /tmp/invite")).qr_payload);
}
async function event(type, data) {
  switch (type) {
    case "boot":
      return boot();
    case "install":
      await vm.mount(
        "/mnt/paste",
        { instructions: new TextEncoder().encode(data) },
        { readOnly: true },
      );
      await run("cp /mnt/paste/instructions /tmp/prompt");
      return install();
    case "quick":
      fast = true;
      return run("killall opencode 2>/dev/null || true");
    case "input":
      return pty?.write(data);
    case "disconnect":
      return renew();
    case "connect":
      await run("sudo sudo-touchd status | grep 'forward=false'");
      if (!paired) {
        await startServices();
        // iroh binds before its transient discovery sockets. /proc/net/udp
        // is hash ordered, so selecting the first row can dial DNS instead.
        // Wait for discovery to settle and use the oldest bound guest socket.
        const ack = await run(`
          for i in $(seq 1 60); do
            ports=$(awk '$2 ~ /^00000000:/ && $8==0 {split($2,a,":");print $10,a[2]}' /proc/net/udp | sort -n)
            test -n "$ports" && test "$(echo "$ports" | wc -l)" -eq 1 && break
            sleep .1
          done
          port=$(echo "$ports" | head -1 | cut -d' ' -f2)
          test -n "$port" || exit 23
          site_phone $((0x$port)) </tmp/invite && sudo sudo-touchd status | grep 'paired peers' | grep -E ':[[:space:]]*1'`);
        if (!ack.includes("Paired over iroh"))
          throw Error("No pairing receipt");
        paired = true;
        send("paired");
      }
      waiting = true;
      linked = false;
      send("request");
      return;
    case "allow":
    case "deny": {
      const check = await policy.execute("return waiting && !linked");
      if (!check.ok || !check.value) return;
      waiting = false;
      if (type === "deny") return renew();
      const status = await run(
        "sudo sudo-touchd toggle --forward true >/dev/null && sudo sudo-touchd status | grep 'forward=true'",
      );
      await run(
        "sudo killall sudo-touch-agent sudo-touchd 2>/dev/null || true; sleep .2",
      );
      await startServices();
      linked = true;
      send("linked", status);
      await run("notify-send SudoLoco 'Phone connected'");
      return;
    }
    case "capture": {
      if (!linked || !["off", "window", "display"].includes(data)) return;
      const state = await run(
        "sudo sudo-touchd toggle --screenshots " +
          data +
          " >/dev/null && sudo sudo-touchd status | grep screenshots=",
      );
      send("configured", state);
      return;
    }
    case "shell": {
      const check = await policy.execute("return linked && !waiting");
      if (!check.ok || !check.value)
        return send("fail", "Complete desktop setup first.");
      try {
        const text = await run(data);
        send("ok", text.slice(0, 12000) || "Done");
      } catch (e) {
        send("fail", e.message);
      }
      return;
    }
    case "test":
      return run("notify-send OpenCode 'Build finished · 12 checks passed'");
    case "frame": {
      const frame = vm?.frame();
      if (frame)
        send("pixels", {
          width: frame.width,
          height: frame.height,
          data: frame.data.slice(),
        });
      return;
    }
    case "shutdown":
      vm?.stop();
      close();
  }
}
self.onmessage = ({ data: { type, data } }) =>
  event(type, data).catch((error) => send("failure", error.message));
