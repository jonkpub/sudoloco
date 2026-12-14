import init, { Manual } from "./target/js/reader.js";
let manual;
const find = document.querySelector("#search"),
  items = [...document.querySelectorAll("#results a")],
  pages = [...document.querySelectorAll("article")];
function filter() {
  const query = find.value.toLowerCase().trim();
  const results = manual?.search(query);
  items.forEach((a, i) => {
    a.hidden = results
      ? !results.includes(i)
      : !query
          .split(/\s+/)
          .every((term) => pages[i].textContent.toLowerCase().includes(term));
  });
  document.querySelector("#missing").hidden = items.some((a) => !a.hidden);
  document
    .querySelectorAll("#results strong")
    .forEach((el) => (el.hidden = !!query));
}
function read() {
  const requested = Math.max(
    0,
    pages.findIndex((el) => "#" + el.id === location.hash),
  );
  find.value = "";
  filter();
  const index = manual?.select(requested) ?? requested;
  pages.forEach((el, i) => {
    el.hidden = i !== index;
    if (i === index) items[i].setAttribute("aria-current", "page");
    else items[i].removeAttribute("aria-current");
  });
  document.title = items[index].textContent + " · Sudoloco Docs";
  document.querySelector("#results").scrollLeft = items[index].offsetLeft - 32;
  window.scrollTo(0, 0);
}
addEventListener("hashchange", read);
find.oninput = filter;
addEventListener("keydown", (event) => {
  if (event.key === "/" && document.activeElement !== find) {
    event.preventDefault();
    find.focus();
  } else if (document.activeElement === find) {
    if (event.key === "Escape") {
      find.value = "";
      filter();
      find.blur();
    }
    if (event.key === "Enter") {
      const first = items.find((a) => !a.hidden);
      if (first) {
        find.blur();
        first.click();
        read();
      }
    }
  }
});
for (const b of document.querySelectorAll(".code button"))
  b.onclick = async () => {
    const box = b.previousElementSibling;
    try {
      await navigator.clipboard.writeText(box.textContent);
      b.textContent = "Copied";
    } catch {
      getSelection().selectAllChildren(box);
      b.textContent = "Selected";
    }
    setTimeout(() => (b.textContent = "Copy"), 1500);
  };
read();

// Keep links and in-progress input usable while the Rune runtime streams in.
init()
  .then(() => {
    manual = new Manual(
      items.map((a) => a.textContent),
      pages.map((p) => p.textContent),
    );
    manual.select(
      Math.max(
        0,
        pages.findIndex((p) => !p.hidden),
      ),
    );
    filter();
    document.querySelector("#results").dataset.rune = "ready";
  })
  .catch(() => {
    /* Native search remains available offline. */
  });
