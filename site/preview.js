import { mountPhone } from "./phone-app.js";
import { wire } from "./linked.js";
let ready;
function load() {
  return (ready ??= Promise.all([
    import("./target/js/reader.js"),
    import("psychoscript"),
  ]).then(async ([reader, { Runtime }]) => {
    await reader.default();
    document.dispatchEvent(
      new CustomEvent("studio-rank", { detail: reader.destinations }),
    );
    const vm = Runtime.make({ globals: () => ({}) });
    return {
      panel: new reader.StudioConsole(),
      run: (code, i) => vm.execute("const effect=" + i + ";" + code),
    };
  }));
}
wire({ load, fail: console.error });
document.addEventListener("open-palette", () => load().catch(console.error));
const lamp = document.getElementById("lamp");
lamp.onclick = () =>
  lamp.setAttribute(
    "aria-pressed",
    document.querySelector(".art").classList.toggle("midnight"),
  );
const phone = mountPhone();
for (const el of document.querySelectorAll("#bootDesktop,#features button"))
  el.onclick = (e) => {
    e.preventDefault();
    phone.open();
    document.getElementById("showcase").scrollIntoView({ block: "start" });
  };
phone.open();
