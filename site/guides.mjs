// Generate one searchable manual. Every topic works with a direct URL.
import { readFileSync, writeFileSync } from "node:fs";
const template = readFileSync("public/index.html", "utf8");
const laptop =
  '<a class="btn" href="/after-hours#desk">Open the demo <svg><use href="#arrow"/></svg></a>';
const code = (s) =>
  '<div class="code"><pre>' +
  s +
  '</pre><button type="button">Copy</button></div>';
const version = readFileSync("../Cargo.toml", "utf8").match(
  /^version = "([^"]+)"/m,
)[1];
const guides = [
  [
    "Start here",
    "intro",
    "Overview",
    "Sudoloco brings the work happening on your Linux desktop to your phone.",
    `
 <h2>Try a failed build</h2>
 <p>Mateo left his agent working on a tab bar. A change to one argument broke the layout. Find the line, fix it, and watch the result reach the phone.</p>
 <ol><li>Open the demo and select <strong>Use virtual iPhone</strong>. You can also scan the one-use code on a separate phone.</li><li>Wait for the laptop to show <strong>Tiny Core · X11</strong>. Open the failed check in Activity, then inspect <strong>Changes</strong>.</li><li>Choose <strong>Fix sample</strong> on the laptop. Watch the result change on the phone.</li></ol>
 ${laptop}
 <h2>What runs where?</h2>
 <p>The demo boots a disposable Linux desktop in your browser. The full application runs an agent and a system service on your Linux host. Pair your phone with that host to work with your own files and notifications.</p>
 <aside>Development preview. Test the full app on an isolated Linux machine with a fallback login. The disposable demo needs no installation.</aside>
 <a class="incident dive" href="/after-hours?play=1"><span>02:13 AM · TERMINAL</span><strong>Build failed. You're six blocks away.</strong>Follow the alert into After Hours ↗</a>`,
  ],
  [
    "Start here",
    "requirements",
    "Requirements",
    "Choose the environment that fits your test.",
    `<table><thead><tr><th>Experience</th><th>Requirements</th></tr></thead><tbody>
  <tr><td>Sample scenes</td><td>Current browser with WebAssembly on HTTPS or localhost</td></tr>
  <tr><td>Linux demo</td><td>Browser with room for the disposable Linux guest. Use the virtual phone or a second device.</td></tr>
  <tr><td>Host installation</td><td>Linux with systemd, PAM and an independent fallback login</td></tr>
  <tr><td>Live Peek</td><td>Hyprland, hyprctl and grim for the documented capture path</td></tr>
  <tr><td>Phone</td><td>HTTPS and passkeys. Physical device verification is pending.</td></tr></tbody></table>`,
  ],
  [
    "Start here",
    "quick",
    "Quick start",
    "Follow a failed build without installing anything.",
    `<ol><li>Open the <a href="/after-hours#desk">interactive desk</a> and choose Use virtual iPhone.</li><li>Wait for Tiny Core · X11. Open Activity and find the failed build.</li><li>Inspect Changes to see the tab bar arguments.</li><li>Select Fix sample. Check the result on the phone.</li></ol><p>For a separate phone, choose Pair and scan the one-use code. Use test data only.</p><button class="btn" id="print">Print this guide</button>`,
  ],
  [
    "Start here",
    "setup",
    "Linux setup",
    "Prepare an isolated test host for the development build.",
    `
 <h2>Setup checklist</h2><fieldset id="checklist"><legend>Saved on this browser</legend>
<label><input type="checkbox" value="host"> Prepare an isolated host and verify fallback login</label>
<label><input type="checkbox" value="app"> Build and serve the phone app</label>
<label><input type="checkbox" value="plan"> Review the proposed changes</label>
<label><input type="checkbox" value="pair"> Pair and test the phone</label>
</fieldset><h2>Before you begin</h2><p>Start in a checkout of the Sudoloco project. Use a Linux test machine with systemd, PAM, a desktop session, and a second way to log in. The installer changes authentication and system services.</p>
 <p>Install Rust with edition 2024 support, Node.js 22 or later, qrencode and jq. For window capture use Hyprland with hyprctl and grim.</p>
 <h2>Build the phone app</h2>
 ${code("rustup target add wasm32-unknown-unknown\ncargo install wasm-bindgen-cli --version 0.2.130 --locked\n./scripts/build-web.sh")}
 <p>Serve <code>dist/web/</code> from a dedicated HTTPS origin you control. The site you’re reading hosts the demo only.</p>
 <h2>Review the install plan</h2>${code("./scripts/setup.sh --dry-run")}
 <p>Read the proposed changes. For a direct connection without deploying a Worker, run the local setup from the same checkout.</p>${code("./scripts/setup.sh --skip-deploy")}
 <p>Set <code>SUDO_TOUCH_RP_ID</code> in <code>/etc/sudo-touch/env</code> to the phone app’s hostname without a scheme, port or path. Restart the service after changing its environment. Keep the fallback login open until pairing and reconnection work.</p>`,
  ],
  [
    "Start here",
    "pair",
    "Pair a phone",
    "Connect your phone to the right host and check that it reconnects.",
    `
 <h2>Full app</h2><ol><li>On iPhone, open your hosted PWA in Safari, add it to the Home Screen, then launch it there.</li><li>Generate a fresh pairing code in the terminal on the test host.</li></ol>
 ${code("sudo sudoloco qr")}
 <p>In Setup, scan the code or paste its payload. Compare the host identity shown on both devices before confirming the passkey prompt. Enable alerts if you configured the optional Worker, or choose <strong>Continue without alerts</strong>.</p>
 <p>Close and reopen the phone app. Check that the same host reconnects.</p>
 <h2>Browser demo</h2><p>Choose <strong>Scan with my phone</strong> on the laptop. Use your phone camera to open the invitation. The demo pairs a browser session for up to ten minutes. It does not enroll your phone with a real host.</p>${laptop}`,
  ],
  [
    "Phone tools",
    "activity",
    "Activity feed",
    "Follow the information that matters when your agents keep working after you leave.",
    `
 <h2>Read a build alert</h2><p>Open Activity and select a host. Review the source app, timestamp and message. Use the priority filter for urgent items, or archive a notice to clear it from the main view.</p>
 <p>In the demo, Linux checks the call to <code>tab_bar</code> inside <code>crates/app/src/ui.rs</code>. The agent supplied four insets where the sample expects the bottom inset. Changes shows the example diff.</p>
 <h2>Reproduce it in Linux</h2><p>Run these in the demo laptop’s terminal. The first command edits the file. The second displays its diff. The last fixes the call and runs the check again.</p>${code("demo break\ndemo diff\ndemo fix")}
 <p>The check uses awk to inspect the argument. It does not compile a Rust workspace. Run <code>demo check</code> to test a manual edit.</p>
 <h2>Quiet a noisy app</h2><p>Use Mute beside Slack in the sample feed. Unmute to restore it. Your demo preferences disappear when you close the session.</p>${laptop}`,
  ],
  [
    "Phone tools",
    "peek",
    "Live Peek",
    "See what the active window is doing before you decide whether to intervene.",
    `
 <h2>Follow a window</h2><p>Open Live Peek for your connected host. On a supported Hyprland desktop, the desktop agent captures the focused window. Switch windows on the computer to change the view. Stop Live Peek when you’re finished.</p>
 <h2>Try the desktop mirror</h2><p>The virtual iPhone mirrors the Linux guest display. On the laptop, choose Terminal and move a window. Watch the phone follow the change.</p>
 <h2>Viewing on your own phone</h2><p>Open Live Peek on the paired phone. On the laptop, select <strong>Share Linux</strong> to send the guest’s visible screen through the demo relay for up to one minute. The phone gets a view-only, 400 × 300 monochrome preview. Select <strong>Stop sharing</strong> to end it early.</p>
 <aside>Anyone holding the paired phone can see text visible inside the demo VM while sharing is active. Keep personal data out of the guest. The demo never captures your computer’s desktop.</aside>${laptop}`,
  ],
  [
    "Phone tools",
    "shell",
    "Quick Shell",
    "Explore disposable Linux environments and inspect changes from your phone.",
    `
 <h2>Preview environment access</h2><p>In the <a href="/?scene=2#showcase">Quick Shell preview</a>, choose <strong>New shell</strong> for each task. Share a read-only file or grant access to a masked environment variable. Switch shells to compare their permissions. Discarding a shell removes its grants.</p>
 <p>In Vault, turn the dial and choose which devices can use the sample variable. In <a href="/?scene=3#showcase">Approvals</a>, try a PsychoScript rule against different devices and request types. These controls simulate decisions locally. They never provision machines or read real files or secrets.</p>
 <h2>Check the branch</h2><p>On a paired test host, open Quick Shell and choose the project directory. See which files changed, then narrow the diff to a single file.</p>
 ${code("git status -sb\ngit diff -- crates/app/src/ui.rs")}
 <h2>Read the diff</h2><p>Lines prefixed with a minus sign show the old code. Lines with a plus sign show the proposed change. In the desk exercise, compare the expected bottom inset to the new four-element array.</p>
 <pre class="diff">− let tab_bar = tab_bar(s, k, bottom);\n+ let tab_bar = tab_bar(s, k, [top, right, bottom, left]);</pre>
 <p>The demo offers a fixed set of examples. The sample file check runs on the Linux guest. Other example output is illustrative. To enter your own commands in the guest, use Terminal on the demo laptop.</p>${laptop}`,
  ],
  [
    "Phone tools",
    "approvals",
    "Approvals & audit",
    "Inspect who asked, what they requested and where the request came from.",
    `
 <h2>Review the context</h2><p>Read the host, user, command and working directory together. Check the parent processes and the requesting window when available. If you don’t recognize the action, deny it.</p>
 <h2>Test a decision</h2><p>In the demo terminal, run the command below. Answer on the paired phone, then check the terminal and the Audit tab.</p>
 ${code("sudoloco request")}<p>This demo records a yes or no in the temporary guest. It grants no system privileges. The full application uses passkeys for real approvals and the host records signed decisions.</p>`,
  ],
  [
    "Reference",
    "architecture",
    "Architecture",
    "Three components share the work.",
    `<h2>Linux host</h2><p>The desktop agent observes the session. The host service handles decisions and talks to the phone over iroh.</p><h2>Phone</h2><p>The web app displays activity, window previews and requests. Use the approval screen to review each request.</p><h2>Optional Worker</h2><p>Background alerts and encrypted history help you catch up after reconnecting. <a href="/#architecture">Trace an event</a>.</p>`,
  ],
  [
    "Reference",
    "trouble",
    "Troubleshooting",
    "Start with what you see.",
    `<h2>The code has expired</h2><p>Leave both screens open. Select Pair again and scan the new code once.</p><h2>The laptop is still starting</h2><p>Allow time for the Linux image to download. Try the <a href="/#showcase">sample scenes</a> on a slower device.</p><h2>The phone shows no window</h2><p>In the demo, choose Share Linux on the laptop. Sharing stops after one minute. On a test host, check the <a href="#requirements">capture requirements</a>.</p>`,
  ],
  [
    "Reference",
    "project",
    "Project notes",
    "Sudoloco " + version + " · Development build · MIT",
    `<h2>In this preview</h2><p>Explore four linked sample scenes, trace three connection paths and follow the interactive desk walkthrough. The website uses Rune controls and PsychoScript for the simulations.</p><h2>Next verification</h2><p>Physical phone enrollment and end-to-end approval on a Linux test host remain verification priorities. See docs/DEVICE-CHECK.md in the checkout.</p><h2>Contributing</h2><p>Start with CONTRIBUTING.md. The phone interface lives in crates/app, the host service in crates/daemon and the website in site. Include the browser, device, reproduction steps and expected result with a bug report. Remove private data from screenshots.</p><a href="#about">License and credits →</a>`,
  ],
  [
    "Reference",
    "faq",
    "FAQ",
    "Answers for both the browser demo and the Linux app.",
    `
 <h2>Do I need to install anything?</h2><p>Use the browser demo without installing anything. The laptop downloads a roughly 20 MB Linux image and boots it locally. Allow a minute or more on slower devices. For your own workstation, follow <a href="#setup">Linux setup</a>.</p>
 <h2>Why is my code expired?</h2><p>Demo codes work once. Closing either side ends the connection. Select Pair again and scan the new code. Keep both devices on the preview site.</p>
 <h2>What leaves the demo?</h2><p>The relay carries predefined events, including the result of the sample check. Only choosing Share Linux also sends snapshots of the guest screen. The guest disk is temporary.</p>
 <h2>Does the full app need Cloudflare?</h2><p>The phone and host can connect directly with iroh. An optional Worker provides background delivery and activity history. The interactive demo uses a separate temporary Worker room.</p>
 <h2>What is After Hours?</h2><p>A playable noir story about losing track of a coding agent. Use WASD, Shift and Space, or the phone controls. Drag to look around and switch views with V. <a href="/after-hours?play=1" class="dive">Start the night shift ↗</a></p>`,
  ],
  [
    "Reference",
    "about",
    "License & credits",
    "Sudoloco is an open-source development project.",
    `
 <h2>Project license</h2><pre class="legal">${readFileSync("../LICENSE", "utf8")}</pre>
 <h2>Demo components</h2><p>The game uses Three.js, Rune and motion generated with NVIDIA MotionBricks. The laptop runs Tiny Core under v86. Third-party components have their own licenses.</p>
 <p><a href="/linux/sources.txt">Linux and emulator sources</a> · <a href="/motionbricks-license.txt">MotionBricks license</a> · <a href="/source-serif-4-license.txt">Source Serif</a> · <a href="/dm-sans-license.txt">DM Sans</a> · <a href="/caveat-license.txt">Caveat</a></p>`,
  ],
];
const anchor = ([, id, title]) => `<a href="#${id}">${title}</a>`;
const list = guides
  .map(
    (g, i) =>
      (g[0] !== guides[i - 1]?.[0] ? `<strong>${g[0]}</strong>` : "") +
      anchor(g),
  )
  .join("");
const pages = guides
  .map(
    ([group, id, title, desc, body], i) =>
      `<article id="${id}"><div class="kicker"><svg aria-hidden="true"><use href="#${{ peek: "eye", approvals: "shield", activity: "feed", shell: "term", pair: "handset" }[id] || "book"}"/></svg> ${String(i + 1).padStart(2, "0")} / ${group}</div><h1>${title}</h1><p class="lead">${desc}</p>${id === "quick" ? '<div class="plates"><img src="/tiny-desktop.png" alt="Tiny Core Linux reporting the failed tab bar check"><img src="/activity.png" alt="Activity on the phone"></div>' : ""}${body}<div class="next">${i ? anchor(guides[i - 1]) : '<a href="/">Home</a>'}${guides[i + 1] ? anchor(guides[i + 1]) : '<a href="/">Home</a>'}</div></article>`,
  )
  .join("");
writeFileSync(
  "public/docs.html",
  template
    .split("<main")[0]
    .replace(/<title>.*?<\/title>/, "<title>Documentation · Sudoloco</title>")
    .replace(
      "</head>",
      '<link rel="stylesheet" href="/manual.css"><script type="module" src="/manual.js"></script></head>',
    ) +
    `<main class="wrap manual"><aside><div class="rail"><label for="search">Field manual</label><button id="theme">Dark mode</button></div><progress aria-label="Chapter position" max="${guides.length}" value="1"></progress><input type="search" id="search" aria-label="Search documentation" placeholder="Search docs   /"><div id="results">${list}</div><p id="missing" hidden>No matching guides.</p></aside><div class="articles">${pages}</div></main><footer` +
    template.split("<footer")[1],
);
