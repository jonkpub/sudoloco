// Only this small envelope may carry viewer text through a demo room.
// Messages are display-only. Never put a message in HTML or a command.
export const messageLimit = 280;
function note(value) {
  return value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
}

export function readDecision(data) {
  if (typeof data !== "string" || data.length > messageLimit + 8) return;
  const [action, message] = data.split(/:(.*)/s);
  if (!["approve", "reply", "deny"].includes(action)) return;
  if (message === undefined) {
    // Preserve older demo clients with binary decisions.
    if (action === "reply") return;
  } else if (
    message.length > messageLimit ||
    note(message) !== message ||
    !message
  )
    return;
  return {
    approved: action === "approve",
    reply: action === "reply",
    result: { approve: "approved", reply: "replied", deny: "denied" }[action],
    message: message || "",
  };
}

// The serial line is also a terminal. The guest reads these fixed-width
// UTF-8 octets with read -r and prints them using a constant printf format.
export function guestDecision(decision) {
  const { approved, reply, message } = decision;
  const octets = Array.from(
    new TextEncoder().encode(message),
    (b) => "\\" + b.toString(8).padStart(3, "0"),
  ).join("");
  return { type: "sl-decision", approved, reply, octets };
}

export function compose(action, value) {
  const message = note(value);
  const data = message ? action + ":" + message : action;
  return readDecision(data) ? data : null;
}
