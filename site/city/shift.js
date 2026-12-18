// Static program interpreted by Psychoscript. Only the three bindings supplied
// by runShift cross into the game. No VM, phone or network access.
import { Host, Runtime } from "psychoscript";
const script = String.raw`
await arrive(0)
const diff = await ask("My build died outside Live Peek. I had one bar of signal.",
  "Build failed · ui.rs", ["Changes", "Quick Shell"]) === 0
await report(diff ? "One line changed. My agent gave the tab bar four insets." :
  "One dirty file. My agent had touched the tab bar.",
  diff ? "ui.rs  − bottom\n       + [top, right, bottom, left]" :
  "$ demo check\nFAIL · expected one bottom inset")

await arrive(1)
let retry = false
while (await ask(retry ? "Same error. The doctor billed me twice." :
  "“I prescribed one dose,” the doc said. “You gave it four.”",
  "ui.rs · expected 1 inset, got 4", ["Retry build", "Fix insets"]) === 0) retry = true
await report("One inset. The one beside the home indicator.", "tab_bar() · patch queued")

await arrive(2)
let edge = await ask("“Keep the tabs clear of the home bar,” said the dealer.",
  "ui.rs · tab_bar(s, k, ?)", ["Bottom", "Top"]) === 0 ? "bottom" : "top"
const patch = "+ tab_bar(s, k, " + edge + ")"
await report("I laid my cards on the table. Time to test the hand.", patch)

await arrive(3)
if (await ask("The fix is in. My phone can watch the tests back at the desk.",
  "Live Peek · view only", ["Start Peek", "Check diff"]) === 1)
  await ask("One line in ui.rs. Will it survive landscape mode?", patch, ["Start Peek"])
const tests = [["No notch",0,0], ["Portrait",47,34], ["Landscape",0,21]]
let i = 0
while (i < tests.length) {
  const [name,top,bottom] = tests[i]
  const actual = edge === "bottom" ? bottom : top
  const line = name + " · bottom " + bottom + "px · got " + actual + "px"
  if (actual !== bottom) {
    if (await ask("My tabs floated too high. I’d used the top inset.", line,
      ["Use bottom","Replay"]) === 0) edge = "bottom"
    i = 0
  } else {
    await report("Watching the phone tests from the taco queue.", line + "  ✓", "frame")
    i++
  }
}
await report("Every tab in sight. I tipped the taco guy.", tests.length + "/3 layouts passed · ui.rs")

await arrive(4)
const solo = await ask("“How many agents to ship a one-line fix, vato?”",
  "El Sudo Papi · release budget $5", ["1 agent","16,000"]) === 0
await report(solo ? "One agent on the job. The rest can sleep." :
  "I went all in. Sixteen thousand agents wanted overtime.", "Release queued · awaiting approval")

await arrive(5)
const approve = await ask("Approve the release? The collectors are already downstairs.",
  solo ? "Demo · 1 agent · $4" : "Demo · 16,000 agents · $4,206,969", ["Approve","Deny"]) === 0
if (!approve) await report("I kept the patch local. The collectors went hungry.", "Denied · $0 spent", "safe")
else if (solo) await report("The patch shipped. I got home with the last taco.", "Approved · 1 agent · $4", "safe")
else await report("The patch shipped. Chad and Derek took my desk. And the lime.", "Approved · $4,206,969 due", "debt")
return !approve ? 0 : solo ? 4 : 4206969
`;

export async function runShift({ arrive, ask, report }, signal) {
  const bind = (fn) =>
    Host.fn((args, call) => {
      call.signal.throwIfAborted();
      return fn(...args);
    });
  const runtime = Runtime.make({
    globals: () => ({
      arrive: bind(arrive),
      ask: bind(ask),
      report: bind(report),
    }),
  });
  const result = await runtime.execute(script, { signal });
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}
