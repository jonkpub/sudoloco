# SudoLoco UX & Polish Roadmap (TODO)

Tracked follow-up items captured during physical device testing and launch prep.

## Pairing & Onboarding Experience

- [ ] **Liquor-pouring connecting animation during pairing**:
  Add a themed liquor-pouring animation in the pairing sheet while the phone waits to connect and complete the iroh/passkey handshake after scanning a QR code (respecting `prefers-reduced-motion`).

- [ ] **Smooth QR camera dismiss transition**:
  Fix the jerky animation when closing the QR scanner camera view back down into the pairing/connecting sheet right after a QR scan succeeds — use a clean eased/spring collapse without a layout jump (respecting `prefers-reduced-motion`).

- [ ] **Mascot login wink & mouth-curl animation polish**:
  Fix the mascot wink animation on app login/open so it always plays cleanly to completion (never stalling partway through in an awkward state) and rework the corner-of-mouth curl paired with the wink so the expression looks natural.

- [ ] **Onboarding welcome & next-steps push notifications**:
  Right after the user enables push notifications during setup, fire a welcome push notification (confirming end-to-end delivery immediately) followed by a brief "what to do next" notification/guide.

- [ ] **Re-evaluate `SCREENSHOTS_R2` (iroh-only screenshots option)**:
  Since live context screenshots already travel directly over the E2EE iroh P2P lane (`ContextFetch`/`ContextBlob`), decide whether to drop the optional R2 bucket (`SCREENSHOTS_R2`) used only for offline audit-history screenshots to simplify Worker bindings.

- [ ] **`loco` CLI alias (`sudo loco pair` / `loco pair`)**:
  Install a `loco` CLI symlink alongside `sudoloco` (no internal daemon rename churn) and make `loco pair` automatically detect whether the daemon is already running so users only need one memorable command (`loco pair` for user installs, `sudo loco pair` for system PAM installs).

- [ ] **Terminal + GUI top-bar QR pairing flow**:
  Support generating pairing QR codes from both the terminal (`sudoloco qr`) and a desktop GUI:
  - Show the SudoLoco icon in the macOS/Linux top menu bar / system tray.
  - During initial setup, show a small onboarding popup walking through pairing (pointing to the top-bar icon).
  - Clicking the top-bar icon opens a quick dropdown menu with general info, settings, and a **Pair** button (two playing cards icon).
  - Clicking **Pair** renders the single-use QR code inline inside the dropdown, and once paired it automatically disappears / transitions to showing the connected devices list.
