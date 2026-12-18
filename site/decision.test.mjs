import assert from "node:assert/strict";
import { compose, guestDecision, readDecision } from "./decision.js";

for (const bad of [
  "reply",
  "reply:",
  "reply:   ",
  "approve:a\nb",
  "deny:\x1b",
  "approve:\u202E",
  "deny:" + "p".repeat(281),
  "allow",
  "request",
  null,
]) {
  assert.equal(readDecision(bad), undefined);
}
assert.equal(compose("reply", "\n \t"), null);
for (const action of ["approve", "deny", "reply"]) {
  const value = "Check: $(echo literal); %s \\n <a> · taco 🌮";
  const answer = readDecision(compose(action, "  " + value + "\n"));
  assert.equal(answer.message, value);
  assert.equal(answer.approved, action === "approve");
  assert.equal(answer.reply, action === "reply");
  const guest = guestDecision(answer);
  assert.match(guest.octets, /^(?:\\[0-3][0-7]{2})+$/);
  assert.equal(
    Buffer.from(
      guest.octets
        .split("\\")
        .slice(1)
        .map((s) => parseInt(s, 8)),
    ).toString(),
    value,
  );
}
for (const action of ["approve", "deny"]) {
  assert.equal(compose(action, ""), action);
  assert.equal(readDecision(action).message, "");
}
console.log(
  "PASS demo decision messages, wire validation and guest octet encoding",
);
