const form = document.querySelector("form"),
  stop = document.querySelector("#stop"),
  report = document.querySelector("output");
let worker;
function finish(message) {
  worker?.terminate();
  worker = null;
  form.hidden = false;
  stop.hidden = true;
  stop.style.display = "none";
  report.textContent = message;
}
stop.onclick = () =>
  finish("Disconnected. Check the task status before retrying.");
form.onsubmit = (e) => {
  e.preventDefault();
  if (worker) return;
  const transfer = form.querySelector("details").open
    ? Object.fromEntries(
        ["transferId", "source", "taskId", "sha256", "bytes"].map((k) => [
          k,
          form.elements[k].value.trim(),
        ]),
      )
    : null;
  if (transfer) {
    if (!Object.values(transfer).every(Boolean))
      return finish("Complete all transfer fields before connecting.");
    transfer.bytes = Number(transfer.bytes);
  }
  worker = new Worker("/kernel.js", { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data.done) finish(data.message);
    else report.textContent = data.message;
  };
  worker.onerror = () => finish("The kernel worker could not start.");
  worker.postMessage({
    id: form.elements.workflow.value,
    transfer,
    secret: form.elements.secret.value,
  });
  form.elements.secret.value = "";
  form.hidden = true;
  stop.hidden = false;
  stop.style.display = "block";
};
