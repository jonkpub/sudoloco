import { mount, phone } from "./pair.js";
import init, { Reader } from "./target/js/reader.js";
import { Runtime } from "psychoscript";
const $ = (s) => document.querySelector(s),
  by = (id) => document.getElementById(id),
  stage = by("stage"),
  scene = by("scene"),
  modal = $("dialog"),
  sheet = by("sheet"),
  article = $("article");
const pages = [
  null,
  [
    "mateo",
    "2:13 AM  /  Barrio Root",
    "Access denied.",
    "I was six blocks from my keyboard when my agent hit a sudo prompt. I had a phone, two dead thumbs and a sudden, crushing sadness.",
    "See a doctor",
  ],
  [
    "doctor",
    "The night clinic",
    "Sudo dysfunction.",
    "“Can’t get your auth up when the moment calls for it? Try smooving your shoulders.” I did. He billed me for both.",
    "Check the feed",
  ],
  [
    "panic",
    "Dax  /  Parody tweet",
    "“Deadbolt isn’t even close to ready.”",
    "My last hope, in six words. I ran three red lights on foot, tripped over a taco cart and landed in the wrong alley.",
    "Look up",
  ],
  [
    "loco",
    "Callejón 404  /  El Sudo Loco",
    "Tranquilo, vato.",
    "“Everything’s good, man. Just use Sudoloco.” He handed me a bottle of tequila. “Scan the code, güey. Don’t drink the documentation.”",
    "Take the bottle",
  ],
  [
    "video",
    "PWA  /  Development build",
    "Back at my desk.",
    "On a test Linux host, open the pairing code. Add the PWA to your phone, scan the code, verify the host and confirm your passkey.",
    "Hit the club",
  ],
  [
    "side",
    "Live Peek  /  Strip club",
    "All in.",
    "I approved from a taco truck. From the back of a cop car. From a poker table at the strip club. The dealer slid me four aces and a sudo prompt.",
    "Play the hand",
  ],
  [
    "panic",
    "Anthropic  /  Fictional invoice",
    "$4,206,969.00",
    "The bartender asked if I wanted to close my tab. I showed him the other one. The music stopped. Somebody locked the door.",
    "Open the door",
  ],
  [
    "twins",
    "Chad & Derek  /  Collections",
    "Repo men.",
    "Two Anthropic badges. Forty tentacles. The shoggoths took my house, my rig, the poker table and the last taco al pastor. One kept the lime.",
    "Last call",
  ],
  [
    "loco",
    "El Sudo Papi  /  Fin",
    "Always auth responsibly.",
    "“You can approve a request from anywhere, mijo. You still gotta read it.” He left me the sombrero.",
    "Read again",
  ],
];
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
let reader,
  names = [
    "Cover",
    "Access denied",
    "Doctor’s orders",
    "Deadbolt",
    "The alley",
    "The setup",
    "Local hero",
    "The bill",
    "Collections",
    "Last call",
  ],
  page = 0,
  beat = 0,
  dispose = () => {};
const engine = Runtime.make({ globals: () => ({}) });
const num = (n) => String(n).padStart(2, "0");
const btn = (label, action, parent) => {
  const el = document.createElement("button");
  el.textContent = label;
  el.onclick = action;
  parent.append(el);
  return el;
};
// Rune's web accessibility mirror emits keyed controls. Project its labels,
// descriptions and states onto real buttons, preserving native keyboard focus.
function controls() {
  return JSON.parse(reader.controls())
    .filter((item) => item.k === "button")
    .map((item) => ({
      key: item.p.split("/").pop(),
      label: item.t,
      selected: item.c === "true",
      current: item.cu,
      read: item.d === "Read",
      disabled: !!item.dis,
    }));
}
const track = by("track");
names.forEach((n, i) =>
  btn("", () => go(i), track).setAttribute("aria-label", n),
);
function syncNavigation() {
  const items = controls();
  const steps = items.filter((item) => item.key.startsWith("track-"));
  const current = steps.findIndex((item) => item.selected);
  if (current !== page) throw Error("Rune chapter mismatch");
  for (const item of items) {
    if (item.key === "prev" || item.key === "next") {
      by(item.key).disabled = item.disabled;
      by(item.key).setAttribute("aria-label", item.label);
    }
  }
  steps.forEach(({ selected, label }, i) => {
    const button = track.children[i];
    button.classList.toggle("lit", i <= current);
    if (selected) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
    button.title = label + " · " + names[i];
  });
}
init().then(() => {
  reader = new Reader();
  reader.select(page);
  names = controls()
    .filter((item) => item.key.startsWith("chapter-"))
    .map((item) => item.label);
  syncNavigation();
  stage.dataset.rune = "ready";
  if (modal.open && modal.className === "chapters") chapterMenu();
});
function show(i) {
  modal.close();
  dispose();
  dispose = () => {};
  page = i;
  beat = 0;
  stage.classList.toggle("play", !!i);
  stage.dataset.page = i;
  by("cover").hidden = !!i;
  by("chapter").hidden = !i;
  by("number").textContent = num(i);
  if (reader) syncNavigation();
  else {
    by("prev").disabled = !i;
    by("next").setAttribute("aria-label", i === 9 ? "Restart" : "Next chapter");
    by("skip").textContent = "Pair a phone ↗";
    [...by("track").children].forEach((b, n) =>
      b.classList.toggle("lit", n <= i),
    );
  }
  scene.replaceChildren();
  article.replaceChildren();
  if (!i) return;
  const [cast, slug, title, line, action] = pages[i];
  article.innerHTML =
    "<small>" + slug + "</small><h2>" + title + "</h2><p>" + line + "</p>";
  if (i === 5) {
    const video = document.createElement("video");
    video.controls = true;
    video.muted = true;
    video.playsInline = true;
    video.src = "setup.mp4";
    scene.append(video);
    video.play().catch(() => {});
    const swap = btn(
      "See feature reel ▶",
      () => {
        const features = video.src.endsWith("setup.mp4");
        video.src = features ? "features.mp4" : "setup.mp4";
        swap.textContent = features ? "Show setup ▶" : "See feature reel ▶";
        video.play().catch(() => {});
      },
      scene,
    );
    article.insertAdjacentHTML(
      "beforeend",
      '<div class="note">Browser recording through pairing input · Feature reel uses sample data</div>',
    );
    btn("Open Linux sandbox ↗", linux, article).className = "lab";
  } else {
    scene.innerHTML =
      '<img class="character" src="' +
      cast +
      ".svg" +
      (reduce ? "#still" : "") +
      '" alt="' +
      (i === 9
        ? "El Sudo Papi"
        : cast === "loco"
          ? "El Sudo Loco"
          : cast === "twins"
            ? "Chad and Derek"
            : cast === "doctor"
              ? "Doctor"
              : "Mateo") +
      '">';
    if (i === 8) scene.append(scene.firstChild.cloneNode());
  }
  if (i === 6)
    scene.insertAdjacentHTML(
      "afterbegin",
      '<img class="club" alt="" src="club.svg' +
        (reduce ? "#still" : "") +
        '">',
    );
  if (i === 7)
    scene.insertAdjacentHTML(
      "beforeend",
      '<div class="receipt">ANTHROPIC<br>·············<br>Token usage<br>$4,206,969.00<br><br>DUE YESTERDAY</div>',
    );
  if (i === 9) btn("Watch setup ↗", () => go(5), article).className = "lab";
  btn(action + "  →", advance, article).className = "cta";
  if (!reduce)
    scene.animate(
      [
        { opacity: 0, transform: "translateX(5%)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 340 },
    );
}
function go(i, key) {
  i = (i + pages.length) % pages.length;
  const target = reader ? (key ? reader.press(key) : reader.select(i)) : i;
  show(target);
  history.replaceState(
    null,
    "",
    target ? "#" + (target === 5 ? "demo" : target) : location.pathname,
  );
}
async function advance() {
  if (page === 4 && !beat) {
    beat = 1;
    article.querySelector(".cta").textContent = "Scan the code →";
    article.querySelector("p").textContent =
      "Turn the bottle. Scan the label with your phone or tap below to jump back to Mateo’s computer.";
    const token = scene.firstChild;
    const { bottle } = await import("./bottle.js");
    if (scene.contains(token)) dispose = await bottle(scene, reduce);
  } else if (page === 6 && !beat) {
    beat = 1;
    scene.insertAdjacentHTML("beforeend", '<div id="cards"></div>');
    article.querySelector("p").textContent =
      "A gunfight broke out over the last taco. The fifth card hit the felt. Call with four aces or fold?";
    article.querySelector(".cta").textContent = "Call →";
    btn("Fold", () => finish(false), article).className = "fold";
    for (const suit of ["♥", "♠", "♦", "♣", "?"])
      by("cards").insertAdjacentHTML(
        "beforeend",
        "<span>" + (suit === "?" ? "?" : "A" + suit) + "</span>",
      );
  } else if (page === 6 && beat === 1) finish(true);
  else go(page + 1, "next");
}
async function finish(call) {
  beat = 2;
  article.querySelector(".fold").remove();
  const r = await engine.execute(
    "const call=" +
      call +
      '; let total=1; for(let i=0;i<(call?14:12);i++) total*=2; return [total,call?"K♠":"×",call?"I won the pot.":"I folded. The dealer tipped me in compute."]',
  );
  if (page !== 6 || !r.ok || !by("cards")) return;
  const [total, card, line] = r.value;
  by("cards").lastChild.textContent = card;
  article.querySelector("h2").textContent =
    total.toLocaleString("en-US") + " agents.";
  article.querySelector("p").textContent =
    line +
    " I pushed more PRs than anyone alive. They carried me down the Strip on their shoulders, chanting my name. Then my phone buzzed.";
  article.querySelector(".cta").textContent = "Check the bill →";
  scene.insertAdjacentHTML("beforeend", '<div class="pow">BLAM!</div>');
  for (let i = 0; i < 14; i++)
    scene.insertAdjacentHTML(
      "beforeend",
      '<div class="taco" style="left:' +
        Math.random() * 95 +
        "%;animation-delay:" +
        Math.random() * 2 +
        's">🌮</div>',
    );
}
let cleanup = () => {};
function linux() {
  modal.className = "terminal";
  cleanup = mount(sheet);
  modal.showModal();
}
modal.onclose = () => {
  cleanup();
  cleanup = () => {};
  sheet.replaceChildren();
  modal.className = "";
};
by("close").onclick = () => modal.close();
function chapterMenu(filterKey) {
  if (reader) reader.press(filterKey || "filter-0");
  const items = reader
    ? controls()
    : names.map((label, i) => ({
        label,
        key: "chapter-" + i,
        current: page === i ? "page" : null,
      }));
  const chapters = items.filter((item) => item.key.startsWith("chapter-"));
  const section = by("chapterMenu").content.cloneNode(true);
  const list = section.querySelector(".chapterList");
  const filters = section.querySelector(".chapterFilters");
  for (const item of items.filter((item) => item.key.startsWith("filter-"))) {
    const el = btn(item.label, () => chapterMenu(item.key), filters);
    el.setAttribute("aria-pressed", item.selected);
  }
  if (!chapters.length) list.textContent = "All chapters read.";
  for (const item of chapters) {
    const i = Number(item.key.split("-")[1]);
    const el = btn("", () => go(i, item.key), list);
    el.dataset.chapter = i;
    if (item.current) el.setAttribute("aria-current", item.current);
    const number = document.createElement("span"),
      status = document.createElement("span");
    number.textContent = num(i);
    status.textContent = item.current ? "Current" : item.read ? "Read" : "";
    el.append(number, item.label, status);
  }
  section.querySelector(".chapterLab").onclick = linux;
  sheet.replaceChildren(section);
  if (filterKey) sheet.querySelector('[aria-pressed="true"]').focus();
}
by("index").onclick = () => {
  modal.className = "chapters";
  chapterMenu();
  modal.showModal();
  sheet.querySelector('[aria-current="page"]')?.focus();
};
by("demo").onclick = () => go(5);
by("skip").onclick = linux;
by("start").onclick = playFilm;
by("home").onclick = () => go(0);
by("next").onclick = advance;
by("prev").onclick = () => go(page - 1, "prev");
onkeydown = (e) => {
  if (modal.open) {
    if (
      modal.className !== "chapters" ||
      !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
    )
      return;
    const rows = [...sheet.querySelectorAll(".chapterList button")];
    if (!rows.length) return;
    e.preventDefault();
    const i = rows.indexOf(document.activeElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? rows.length - 1
          : e.key === "ArrowDown"
            ? (i + 1) % rows.length
            : (i <= 0 ? rows.length : i) - 1;
    rows[next].focus();
    return;
  }
  if (e.target.closest("video")) return;
  if (e.key === "ArrowRight") advance();
  if (e.key === "ArrowLeft" && page) go(page - 1, "prev");
};
show(
  location.hash === "#demo"
    ? 5
    : /^#[1-9]$/.test(location.hash)
      ? +location.hash.slice(1)
      : 0,
);
let audio;
by("audio").onclick = async () => {
  if (!audio) {
    audio = new AudioContext();
    const buffer = audio.createBuffer(
        1,
        audio.sampleRate * 4,
        audio.sampleRate,
      ),
      d = buffer.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 0.16 - 0.08;
    const noise = audio.createBufferSource(),
      filter = audio.createBiquadFilter();
    noise.buffer = buffer;
    noise.loop = true;
    filter.frequency.value = 1350;
    noise.connect(filter).connect(audio.destination);
    noise.start();
    const note = () => {
      if (audio.state === "running") {
        const o = audio.createOscillator(),
          g = audio.createGain();
        o.frequency.value = [55, 82.41, 110, 130.81, 164.81, 196][
          Math.floor(Math.random() * 6)
        ];
        g.gain.value = 0.001;
        g.gain.exponentialRampToValueAtTime(0.06, audio.currentTime + 0.12);
        g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 3);
        o.connect(g).connect(audio.destination);
        o.start();
        o.stop(audio.currentTime + 3);
      }
    };
    setInterval(note, 900);
    note();
    await audio.resume();
  } else if (audio.state === "running") await audio.suspend();
  else await audio.resume();
  const on = audio.state === "running";
  by("audio").setAttribute("aria-pressed", on);
  $("#audio span").textContent = on ? "Sound on" : "Sound off";
};
const rain = by("rain"),
  ctx = rain.getContext("2d");
function resize() {
  rain.width = stage.clientWidth;
  rain.height = stage.clientHeight;
}
resize();
addEventListener("resize", resize);
function draw(t) {
  ctx.clearRect(0, 0, rain.width, rain.height);
  ctx.strokeStyle = "#fff3dc40";
  ctx.beginPath();
  for (let i = 1; i < 115; i++) {
    const y = (i * 97 + t * (0.48 + (i % 5) * 0.1)) % (rain.height + 50),
      x = ((i * 271) % (rain.width + 300)) - y * 0.3;
    ctx.moveTo(x, y);
    ctx.lineTo(x - 5, y + 17);
  }
  ctx.stroke();
  requestAnimationFrame(draw);
}
if (!reduce) requestAnimationFrame(draw);

function playFilm() {
  modal.className = "cinema";
  sheet.innerHTML =
    '<video controls playsinline preload="auto" src="noir.mp4"><track default kind="captions" label="English" srclang="en" src="noir.vtt"></video><div class="filmActions"></div>';
  const player = sheet.querySelector("video");
  const controls = sheet.querySelector(".filmActions");
  const mutedBefore = audio?.state === "running";
  if (mutedBefore) audio.suspend();
  btn(
    "Pair a phone ↗",
    () => {
      modal.close();
      modal.addEventListener("close", linux, { once: true });
    },
    controls,
  );
  btn("Interactive story →", () => go(1), controls);
  cleanup = () => {
    player.pause();
    if (mutedBefore) audio.resume();
  };
  modal.showModal();
  player.play().catch(() => {});
}
if (location.hash === "#linux") linux();
if (location.hash.startsWith("#phone=")) {
  cleanup = phone(sheet);
  modal.showModal();
}
