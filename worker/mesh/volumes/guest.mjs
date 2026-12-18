import { createKernel, MemoryFs } from "unkernel/web";

export async function boot(kernel, read) {
  const vm = await createKernel({
    kernel,
    worker: false,
    memoryMiB: 64,
    jit: false,
    cpus: 1,
  });
  const run = async (path, args) => {
    const result = await vm.exec(path, args);
    if (result.exitCode !== 0)
      throw Error("Guest exec failed " + path + " " + result.exitCode);
    return result.stdout.trim();
  };
  const os = await run("/bin/uname", ["-srm"]);
  if (!os.startsWith("Linux ")) throw Error("Missing guest");
  const mounts = {};
  for (const slot of ["shared", "own"]) {
    mounts[slot] = new MemoryFs();
    await vm.mount("/mnt/" + slot, mounts[slot], { readOnly: true });
  }
  const output = new MemoryFs();
  await vm.mount("/mnt/out", output);
  return {
    os,
    async receive(message) {
      output.writeFile("/message", message);
      return run("/bin/busybox", ["cat", "/mnt/out/message"]);
    },
    async propose() {
      await run("/bin/busybox", ["cp", "/mnt/own/rev-1", "/mnt/out/proposal"]);
      return output.readText("/proposal");
    },
    async read(slot) {
      const result = await read(slot);
      if (result.status !== "read") throw Error("Detached");
      const name = "/rev-" + result.revision;
      mounts[slot].writeFile(name, result.value);
      return run("/bin/busybox", ["cat", "/mnt/" + slot + name]);
    },
    stop: () => vm.stop(),
  };
}
export { machineProof } from "./machine.mjs";
export { createSession } from "./session.mjs";
