import init, { Dispatch } from "../target/js/reader.js";
import { runShift } from "./shift.js";
// One local side story. The street is always traversable, even if the player
// outruns an alert. Each stop unlocks once, including on a film takeover.
const stops = [
  [2, "Activity", "Live Peek", "M1 13h5L10 4l4 16 4-7h5"],
  [-20, "Changes", "Clinic", "m8 5-7 7 7 7m8-14 7 7-7 7m-2-16-4 18"],
  [
    -37,
    "Patch",
    "Poker Row",
    "M6 3v12m0-1c0-6 12-2 12-8M9 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0M21 5a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  ],
  [
    -50,
    "Live Peek",
    "Taco stand",
    "M1 12Q12-4 23 12Q12 28 1 12ZM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0Z",
  ],
  [-66, "Agent count", "Alley", "M2 5h20v13H2ZM9 22h6M6 9l3 3-3 3m6 0h6"],
  [
    -84,
    "Request",
    "Hotel Root",
    "M4 10h16v12H4ZM7 10V7a5 5 0 1 1 10 0v3m-5 4v4",
  ],
];

export function buildMissions(main) {
  const box = document.createElement("aside");
  box.id = "missions";
  box.hidden = true;
  box.setAttribute("aria-label", "Night shift missions");
  box.innerHTML = `
    <button type="button" class="dispatch" aria-expanded="true" aria-controls="missionBody">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg>
      <span></span><small></small><i aria-hidden="true"></i>
    </button>
    <div id="missionBody">
      <div role="status" aria-atomic="true"><p></p><samp></samp></div>
      <div class="decisions"></div>
    </div>`;
  main.append(box);
  const find = (s) => box.querySelector(s);
  const toggle = find(".dispatch"),
    body = find("#missionBody");
  const buttons = [1, 2].map((n) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-keyshortcuts", String(n));
    button.innerHTML = `<kbd aria-hidden="true">${n}</kbd><span></span>`;
    find(".decisions").append(button);
    return button;
  });
  let step, reached, now, due, scheduled, choices, panel, controller, arriveAt;
  let spared = false,
    ready;
  function show(text, sample, labels = []) {
    panel.present(stops[step][1], labels);
    find("p").textContent = text;
    find("samp").textContent = sample;
    for (const [i, button] of buttons.entries()) {
      button.hidden = !labels[i];
      if (labels[i]) button.lastChild.textContent = labels[i];
    }
    if (!labels.length && buttons.includes(document.activeElement))
      toggle.focus({ preventScroll: true });
    box.dataset.state = labels.length ? "choice" : "result";
  }
  function arrive(index) {
    step = index;
    box.hidden = true;
    return new Promise((resolve) => {
      arriveAt = resolve;
    });
  }
  function ask(text, sample, labels) {
    show(text, sample, labels);
    return new Promise((resolve) => {
      choices = labels.map((_, i) => () => {
        if (!panel.choose(i)) return;
        choices = [];
        resolve(i);
      });
    });
  }
  function report(text, sample, kind) {
    show(text, sample);
    if (kind === "safe") spared = true;
    due = now + (kind === "frame" ? 0.86 : step === stops.length - 1 ? 7 : 3.2);
    return new Promise((resolve) => {
      scheduled = () => {
        if (kind !== "frame") box.hidden = true;
        resolve(null);
      };
    });
  }
  async function start(signal) {
    await (ready ??= init());
    if (signal.aborted) return;
    panel = new Dispatch();
    box.dataset.rune = "ready";
    await runShift({ arrive, ask, report }, signal);
    step = stops.length;
  }
  function open() {
    const [, source, place, icon] = stops[step];
    box.dataset.step = String(step + 1);
    find("path").setAttribute("d", icon);
    find(".dispatch span").textContent = source;
    find("small").textContent = place + " · " + (step + 1) + "/" + stops.length;
    box.hidden = false;
    const resume = arriveAt;
    arriveAt = null;
    resume(null);
  }

  const active = () =>
    !box.hidden &&
    main.dataset.mode === "play" &&
    !main.ownerDocument.querySelector("dialog[open]");
  toggle.onclick = () => {
    body.hidden = panel.toggle();
    toggle.setAttribute("aria-expanded", String(!body.hidden));
  };
  for (const [i, button] of buttons.entries())
    button.onclick = () => {
      if (active() && !body.hidden) choices[i]?.();
    };
  window.addEventListener("keydown", (e) => {
    const index = ["Digit1", "Digit2"].indexOf(e.code);
    if (
      index < 0 ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.defaultPrevented ||
      e.target?.isContentEditable ||
      e.target?.matches?.("input,textarea,select") ||
      body.hidden ||
      !choices[index] ||
      !active()
    )
      return;
    e.preventDefault();
    buttons[index].click();
  });
  function hide() {
    box.hidden = true;
  }
  function reset() {
    spared = false;
    hide();
    step = 0;
    reached = -1;
    choices = [];
    scheduled = null;
    controller?.abort();
    controller = null;
    panel?.free();
    panel = null;
    arriveAt = null;
    delete box.dataset.rune;
    body.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    toggle.disabled = false;
    delete box.dataset.step;
  }
  function update(pos, time) {
    if (!controller) {
      controller = new AbortController();
      const { signal } = controller;
      start(signal).catch((error) => {
        if (signal.aborted) return;
        console.error(error);
        box.hidden = false;
        toggle.disabled = true;
        find("p").textContent =
          "Dispatch offline. Return to the menu and retry.";
        find("samp").textContent = "";
        buttons.forEach((button) => (button.hidden = true));
      });
    }
    now = time;
    while (reached + 1 < stops.length && pos.z <= stops[reached + 1][0])
      reached++;
    if (scheduled && now >= due) {
      const run = scheduled;
      scheduled = null;
      run();
    }
    if (step <= reached && box.hidden) {
      if (Number(box.dataset.step) === step + 1) box.hidden = false;
      else if (arriveAt) open();
    }
  }
  reset();
  return {
    update,
    reset,
    hide,
    get spared() {
      return spared;
    },
  };
}
