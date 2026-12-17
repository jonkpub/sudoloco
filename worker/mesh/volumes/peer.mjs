import module from "./probe_bg.wasm";
import { initSync, open } from "./probe.js";
import { boot } from "./vm-bundle.mjs";
import kernel from "./unkernel.wasm";
async function bounded(work, ms) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("timeout")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function exchange(host, side) {
  let stage = "init",
    ep,
    guest;
  try {
    initSync({ module });
    stage = "linux";
    guest = await boot(kernel, (slot) => host.page(slot));
    stage = "bind";
    ep = await bounded(open(), 2500);
    const id = ep.id();
    const mounts = await host.ctx.storage.get("volumes");
    const shared = host.env.VOLUMES.getByName(mounts.shared);
    stage = "signal";
    let peer;
    for (let i = 0; i < 15 && !peer; i++) {
      peer = await shared.signal(host.ctx.id.toString(), side, id);
      if (!peer) await new Promise((r) => setTimeout(r, 120));
    }
    if (!peer) throw Error("No peer");
    stage = "online";
    await bounded(ep.online(), 5000);
    stage = side === 0 ? "listen" : "send";
    const message = await bounded(ep[stage](peer), 6000);
    stage = "guest";
    const seen = await guest.receive(message);
    return { os: guest.os, id, peer, message, seen };
  } catch (err) {
    return {
      stage,
      failure: String(err).slice(0, 180),
      source: String(err.stack).split("\n").slice(1, 3),
    };
  } finally {
    guest?.stop();
    if (ep)
      try {
        await bounded(ep.close(), 500);
      } catch {}
  }
}
