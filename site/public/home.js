const toggle = document.querySelector("#toggle");
const closeNav = () => toggle.setAttribute("aria-expanded", "false");
toggle.onclick = () =>
  toggle.setAttribute(
    "aria-expanded",
    String(toggle.getAttribute("aria-expanded") !== "true"),
  );
document.querySelector("#nav").onclick = closeNav;
addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeNav();
});
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let entering = false;
const art = document.querySelector(".art");
function dive(e) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || reduced.matches)
    return;
  e.preventDefault();
  if (entering) return;
  entering = true;
  const source = e.currentTarget;
  const glass = source.classList.contains("last")
    ? source
    : document.querySelector(".portal") || source;
  const frame = glass.getBoundingClientRect();
  const x = frame.left + frame.width / 2,
    y = frame.top + frame.height / 2;
  const z =
    Math.max(innerWidth / frame.width, innerHeight / frame.height) * 1.27;
  // Clone the ink plate at its original coordinates so a page scroll cannot
  // shift the centre of the zoom.
  const original = glass.classList.contains("portal") ? art : glass;
  const el = original.cloneNode(true);
  const r = original.getBoundingClientRect();
  Object.assign(el.style, {
    position: "fixed",
    inset: "auto",
    left: r.left + "px",
    top: r.top + "px",
    width: r.width + "px",
    height: r.height + "px",
    maxWidth: "none",
    margin: "0",
    zIndex: 80,
    transformOrigin: x - r.left + "px " + (y - r.top) + "px",
    pointerEvents: "none",
  });
  el.querySelector(".scribble")?.remove();
  const wipe = document.createElement("div");
  wipe.className = "wipe";
  wipe.innerHTML = "<span>02:13 AM &nbsp; / &nbsp; BUILD FAILED</span>";
  document.body.append(el, wipe);
  document.body.classList.add("diving");
  original.style.visibility = "hidden";
  el.animate(
    [
      { transform: "none" },
      {
        transform:
          "translate(" +
          (innerWidth / 2 - x) +
          "px," +
          (innerHeight / 2 - y) +
          "px) scale(" +
          z +
          ") rotate(-2deg)",
        filter: "contrast(2)",
      },
    ],
    { duration: 1050, easing: "cubic-bezier(.65,0,.28,1)", fill: "forwards" },
  );
  const timer = setTimeout(() => location.assign(source.href), 1430);
  addEventListener(
    "pagehide",
    () => {
      clearTimeout(timer);
      entering = false;
      el.remove();
      wipe.remove();
      original.style.visibility = "";
      document.body.classList.remove("diving");
    },
    { once: true },
  );
}
document
  .querySelectorAll(".portal,.scribble,.last,.dive")
  .forEach((a) => (a.onclick = dive));

const capture = document.querySelector("#capture");
if (capture) {
  document.querySelector(".mobile").onclick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    capture.showModal();
    capture.scrollTop = 0;
  };
  capture.querySelector("button").onclick = () => capture.close();
  capture.onclick = (event) => {
    if (event.target === capture) capture.close();
  };
}
