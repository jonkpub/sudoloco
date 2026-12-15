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
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.shiftKey ||
    e.altKey ||
    reduced.matches ||
    document.documentElement.classList.contains("still")
  )
    return;
  e.preventDefault();
  if (entering) return;
  entering = true;
  const source = e.currentTarget;
  const glass = document.querySelector(".portal") || source;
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
  .querySelectorAll(".scribble,.dive")
  .forEach((a) => (a.onclick = dive));

// Keep the menu and deep links working before the interactive runtime loads.
if (art) {
  const palette = document.createElement("dialog");
  palette.id = "commands";
  palette.setAttribute("aria-label", "Jump to");
  palette.innerHTML =
    '<form method="dialog"><button>Close ×</button></form><input type="search" placeholder="Jump to…" aria-label="Search destinations" autofocus><div></div>';
  document.body.append(palette);
  const search = palette.querySelector("input");
  const links = [
    ...document.querySelectorAll("nav a,.nightlinks a,.open li a,#features a"),
  ].map((link) => {
    const a = document.createElement("a");
    a.href = link.href;
    a.textContent = link.textContent.trim();
    a.onclick = () => palette.close();
    palette.querySelector("div").append(a);
    return a;
  });
  for (const trigger of document.querySelectorAll(".toybar button[data-fx]")) {
    const a = document.createElement("a");
    a.href = "#showcase";
    a.textContent = "Play " + trigger.lastChild.textContent + " animation";
    a.onclick = (e) => {
      e.preventDefault();
      palette.close();
      document.querySelector(".art").scrollIntoView({ block: "center" });
      trigger.click();
    };
    links.push(a);
  }
  const titles = links.map((a) => a.textContent);
  let rank,
    results = [],
    cursor = 0;
  function highlight() {
    results.forEach((a, i) => a.classList.toggle("picked", i === cursor));
    if (palette.open) results[cursor]?.scrollIntoView({ block: "nearest" });
  }
  search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    results = rank
      ? Array.from(rank(q, titles), (i) => links[i])
      : links.filter((a) => a.textContent.toLowerCase().includes(q));
    palette.querySelector("div").replaceChildren(...results);
    cursor = 0;
    highlight();
  };
  search.onkeydown = (e) => {
    if (e.key === "Enter") results[cursor]?.click();
    if (results.length && ["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      cursor =
        (cursor + (e.key === "ArrowUp" ? -1 : 1) + results.length) %
        results.length;
      highlight();
    }
  };
  document.addEventListener("studio-rank", (e) => {
    rank = e.detail;
    search.oninput();
  });
  const jump = document.createElement("button");
  jump.textContent = "Jump to…";
  jump.title = "⌘ K or Ctrl K";
  document.querySelector("footer").append(jump);
  jump.onclick = () => {
    search.value = "";
    search.oninput();
    palette.showModal();
    document.dispatchEvent(new Event("open-palette"));
    search.focus();
  };
  addEventListener("keydown", (e) => {
    if (
      (e.metaKey || e.ctrlKey) &&
      e.key === "k" &&
      !document.querySelector("dialog[open]")
    ) {
      e.preventDefault();
      jump.click();
    }
  });
}

const tour = document.getElementById("tour");
if (tour) {
  const video = tour.querySelector("video");
  const chapters = [...tour.querySelectorAll("#chapters button")];
  document.getElementById("watch").onclick = () => {
    tour.showModal();
    if (!video.src) video.src = "/tour.mp4";
    video.play().catch(() => {
      /* Native controls remain available. */
    });
  };
  tour.onclose = () => video.pause();
  chapters.forEach(
    (button, index) =>
      (button.onclick = () => {
        video.currentTime = index * 5;
        video.play().catch(() => {});
      }),
  );
  video.ontimeupdate = () =>
    chapters.forEach((button, index) =>
      button.setAttribute(
        "aria-current",
        String(index === Math.floor(video.currentTime / 5)),
      ),
    );
}
