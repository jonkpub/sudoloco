# SudoLoco UX & Polish Roadmap (TODO)

Tracked follow-up items captured during physical device testing and launch prep.

## Pairing & Onboarding Experience

- [ ] **Liquor-pouring connecting animation during pairing**:
  Add a themed liquor-pouring animation in the pairing sheet while the phone waits to connect and complete the iroh/passkey handshake after scanning a QR code (respecting `prefers-reduced-motion`).

- [ ] **Terminal + GUI top-bar QR pairing flow**:
  Support generating pairing QR codes from both the terminal (`sudoloco qr`) and a desktop GUI:
  - Show the SudoLoco icon in the macOS/Linux top menu bar / system tray.
  - During initial setup, show a small onboarding popup walking through pairing (pointing to the top-bar icon).
  - Clicking the top-bar icon opens a quick dropdown menu with general info, settings, and a **Pair** button (two playing cards icon).
  - Clicking **Pair** renders the single-use QR code inline inside the dropdown, and once paired it automatically disappears / transitions to showing the connected devices list.
