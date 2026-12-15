import marks from "./target/marks.js";
const $ = (id) => document.getElementById(id);
const media = matchMedia("(prefers-reduced-motion: reduce)");
const moving = () =>
  !media.matches && !document.documentElement.classList.contains("still");
const surfaces = [...document.querySelectorAll(".display")];

// The VM decides the cue, duration, and caption for each Rune key.
const cues = `return [
 ["pour",2950,"Activity refreshed"],
 ["street",3400,"A sip at Live Peek"],
 ["serve",2850,"Packet delivered"],
 ["vault",3300,"Vault unlocked"]
][effect]`;
const frames = {
  pour: "0 0 240 180",
  street: "0 9 360 306",
  serve: "0 0 360 255",
  vault: "-18 -5 100 74",
};
function draw(screen, name) {
  const id = surfaces.indexOf(screen);
  const svg = marks[name]
    .replaceAll("cone", "cone" + id)
    .replaceAll("pool", "pool" + id);
  screen.dataset.art = name;
  screen.innerHTML =
    '<svg aria-hidden="true" viewBox="' +
    frames[name] +
    '">' +
    svg +
    "</svg>" +
    (name === "street"
      ? '<span class="grip"></span>'
      : name === "serve"
        ? '<span class="serving">NOW SERVING</span>'
        : "");
}

const seen = new Set();
let timeout,
  serial = 0,
  raf,
  playing = false;
const clamp = (t) => Math.max(0, Math.min(1, t));
// Same 8 registered poses and timing as crates/app/src/ui/arrival.rs.
function sip(start) {
  const hands = surfaces.map((el) => el.querySelector(".grip")).filter(Boolean);
  function tick(now) {
    const age = (now - start) / 1000;
    const turn = clamp((age - 0.19) / 0.88) - clamp((age - 1.55) / 1.02);
    const ease = (t) => clamp(t) ** 2 * (3 - 2 * clamp(t));
    const near = ease(age / 1.14) - ease((age - 1.5) / 1.3);
    for (const hand of hands) {
      hand.style.backgroundPosition = (Math.round(turn * 7) * 100) / 7 + "% 0";
      hand.style.transform = "scale(" + (1 + near * 0.49) + ")";
    }
    if (age < 2.8 && moving()) raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);
}
function end() {
  clearTimeout(timeout);
  cancelAnimationFrame(raf);
  serial++;
  playing = false;

  document.body.removeAttribute("data-effect");
  for (const el of surfaces) {
    if (
      el.dataset.art !== "street" ||
      el.querySelector(".grip")?.style.transform
    )
      draw(el, "street");
  }
  document
    .querySelectorAll(".fxkeys button")
    .forEach((b) => b.setAttribute("aria-pressed", "false"));
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && playing) end();
});
export function wire({ load, choose, fail }) {
  const message = document.querySelector(".fxmessage");
  for (const el of surfaces) draw(el, "street");
  async function play(index) {
    end();
    const version = serial;
    message.textContent = "Loading…";
    try {
      const { panel, run } = await load();
      if (version !== serial) return;
      const effect = panel.play(index);
      if (effect === undefined) throw Error("Unknown key");
      const result = await run(cues, effect);
      if (version !== serial) return;
      if (!result.ok) throw Error(result.error.message);
      const [name, duration, title] = result.value;
      playing = true;
      document.querySelector(".art").classList.remove("ping");
      document.body.dataset.effect = name;
      for (const el of surfaces) draw(el, name);
      document
        .querySelectorAll(".fxkeys button")
        .forEach((b) =>
          b.setAttribute("aria-pressed", String(+b.dataset.fx === index)),
        );
      if (name === "street" && moving()) sip(performance.now());

      seen.add(name);

      message.textContent =
        seen.size === 4 ? "All four found!" : seen.size + " / 4 found";

      timeout = setTimeout(end, moving() ? duration : 1900);
    } catch (error) {
      message.textContent = "Try again";
      fail(error);
    }
  }
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-fx]");
    if (t) play(Number(t.dataset.fx));
  });
  let next = 0;
  $("returnKey").onclick = () => play(next++ % 4);
  document.addEventListener("keydown", (e) => {
    if (
      e.repeat ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      document.querySelector("dialog[open]") ||
      e.target.closest("canvas,input,textarea,[contenteditable]")
    )
      return;
    if (/^[1-4]$/.test(e.key)) play(Number(e.key) - 1);
  });
}
