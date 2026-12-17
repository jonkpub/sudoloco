// Bounded authenticated live tests. Never deploy from this runner.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
const cwd = fileURLToPath(new URL(".", import.meta.url));
const proof = { testedAt: new Date().toISOString(), results: {} };
for (const [test, script] of [
  ["machine", "machine-test"],
  ["overlap", "overlap"],
  ["iroh", "peer-test"],
]) {
  console.error("Testing", test);
  const raw = execFileSync(process.execPath, [script + ".mjs"], {
    cwd,
    timeout: 45000,
    encoding: "utf8",
  });
  const result = JSON.parse(raw);
  if (test === "overlap") {
    delete result.run;
    for (const host of result.pair) delete host.host;
  }
  // Keep ephemeral transport IDs private. The test itself checks both pins.
  if (test === "iroh")
    for (const host of result) {
      delete host.id;
      delete host.peer;
    }
  proof.results[test] = result;
}
if (process.argv[2])
  writeFileSync(process.argv[2], JSON.stringify(proof, null, 2) + "\n", {
    flag: "wx",
  });
else console.log(JSON.stringify(proof, null, 2));
