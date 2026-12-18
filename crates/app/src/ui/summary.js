// Bundled display-only panel. The host supplies aggregate counts only.
const ui = require("@rune/ui");
let online = 0, total = 0;
module.exports = {
  update(up, all) {
    online = Number(up);
    total = Number(all);
  },
  render() {
    const bars = [];
    const n = Math.min(24, Math.max(1, total));
    for (let i = 0; i < n; i++) {
      bars.push(ui.box({grow:1, h:5, radius:2, fill:i < Math.round(n*online/Math.max(1,total)) ? "#36BA86" : "#888895"}));
    }
    return ui.col({key:"fleet-count",w:"full",gap:9},[
      ui.text(online + " of " + total + " online", {size:14,weight:"semibold",color:"text"}),
      ui.row({w:"full",gap:4},bars)
    ]);
  }
};
