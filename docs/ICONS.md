# SudoLoco Icon, Mascot & Asset Inventory

> **Maturity: 🟢 Reference Inventory** — Verified against source files and asset directories on disk. Known asset duplications and unused build-output files are tracked in Section 5 and [IMPROVEMENTS.md](IMPROVEMENTS.md).

Canonical inventory of every custom SVG, mascot animation, `rune_theme_opencode` glyph, platform icon, and system-tray symbol across SudoLoco.

---

## 1. Rune UI Custom Marks (`crates/app/src/ui/marks.rs`)

| Name | ViewBox | Description | Used In |
| :--- | :---: | :--- | :--- |
| `FACE_ID` | `24` | Sombrero mascot inside Face ID brackets | Onboarding/pairing passkey CTA, Vault unlock, Settings security rows |
| `TERMINAL_ICON` | `24` | Cloud/dome terminal prompt (`>_`) | Header quick-shell, Terminal empty state, Activity quick-shell, Devices "Terminals" tile |
| `EYES` | `24` | Wide cartoon eyes | Live Peek header button, Live Peek CTA, Live Peek toast |
| `KINGS` | `24` | Pocket Kings (two fanned playing cards) | Pair CTA (`crates/app/src/ui.rs`) |
| `SAUCE` | `24` | Hot sauce packet with flame | Activity bottom tab, default toast |
| `SAFE` | `24` | Locked safe with dial | Vault tab (locked), Vault locked state, Vault toast |
| `SAFE_OPEN` | `24` | Open safe door with gold bars | Vault tab (unlocked & direct), detail toast |
| `RECEIPT` | `24` | Zigzag receipt with checkmark | Audit bottom tab |
| `MIXER` | `24` | Three horizontal mixer sliders | Settings bottom tab |
| `COMPUTERS` | `24` | Desktop monitor + phone | Host selector, Activity host chip, Settings Devices row, pairing/host sheet |
| `TABLE` / `CHIP` / `SURFACE` / `BACK` | `280` / `30` / `24` / `210` | Pairing felt scene (poker chips, tequila shot, rippling surface, sombrero card back) | `marks::pocket()` pairing sheet |

---

## 2. Other Rune UI Custom SVGs & Scenes (`crates/app/src/`)

- **`crates/app/src/ui.rs`:** `APP_TERMINAL` (`16`), `QR_ICON` (`16`), `MAIL`, `CAL`, `CHANNEL`, `SEND`, `CHAT` (`24`), plus embedded `BRAND_ICON_PNG` (`crates/app/web/icon-192x192.png`).
- **`crates/app/src/ui/dashboard.rs`:** `TASKS` (`"workflow"`, `24`).
- **`crates/app/src/ui/arrival.rs`:** `BACK` (`"papi-back"`, `40`) + `crates/app/src/ui/sip-strip.png` (8-frame atlas packed at build time by `crates/app/build.rs` for the Live Peek lobby).
- **`crates/app/src/ui/status.rs`:** `TRUCK`, `PAPI`, `GOLD`, `PACKET`, 5 mascot expressions (`READY`, `OPEN`, `BITE`, `HAPPY`, `WORRIED`), and Vault `BOTTLE` + `SEAL` ("100 PROOF" tequila bottle).
- **`crates/app/src/ui/safe.rs`:** Animated Vault safe (`CASE`, `DOOR`, `DIAL`).
- **`crates/app/src/ui/pour.rs`:** Pull-to-refresh tequila pour (`TILTED`, `SPIN[0..24]`, `GLASS`, `CONNECTING_ANIMATED`, `CONNECTING_STILL`, and procedural liquid stream).
- **`crates/app/src/ui/peek.rs`:** Live Peek storefront lobby (`STREET`, `FLOOR`, `LIGHT`, `SIGN`, `TUBE`, `OPEN`, `LOUNGE`, `DRAPE`, `EYES`, `PUPILS`).
- **External `rune_theme_opencode::icons`:** `ARROW_RIGHT`, `ARROW_UP`, `BRAIN`, `BRANCH`, `CHECK`, `CHECKLIST`, `CHEVRON_DOWN`, `CHEVRON_LEFT`, `CHEVRON_RIGHT`, `CLOSE`, `CLOUD_UPLOAD`, `COPY`, `DOT_GRID`, `EYE`, `FLASK`, `FOLDER`, `GITHUB`, `GLOBE`, `INFO`, `LOCK`, `MAGNIFYING_GLASS`, `MONITOR`, `NOTIFICATIONS`, `PHOTO`, `SERVER`, `SHIELD`, `SLIDERS`, `STOP`, `TRASH`, plus `rune_theme_opencode::provider_icons` and `rune_theme_opencode::app_icons`.

---

## 3. Web PWA Shell (`crates/app/web/`)

- **Inline SVGs:**
  - `crates/app/web/index.html`: `#status` loading splash (`svg.papi` winking mascot + `svg.pour` tilting "AUTH 100 PROOF" bottle & shot glass).
  - `crates/app/web/bridge.js`: Pairing card-flip overlay (front K♠/K♥ Papi card + back gold sombrero card).
- **Static Icons:** `favicon.ico`, `favicon-16x16.png`, `favicon-32x32.png`, `favicon-48x48.png`, `icon-192x192.png`, `icon-512x512.png`, `icon-512x512-maskable.png`, `apple-touch-icon.png`, `apple-touch-icon-120x120.png`, `apple-touch-icon-152x152.png`, `apple-touch-icon-167x167.png`, `apple-touch-icon-180x180.png`.

---

## 4. Platform & Daemon Assets

- **Master Icon Pack (`assets/icons/`):**
  - `assets/icons/master/sudoloco-icon-1024x1024.png`
  - `assets/icons/desktop/macos-icon-{16,32,64,128,256,512,1024}x*.png` and `assets/icons/desktop/windows-app.ico`
  - `assets/icons/android/mipmap-{mdpi-48,hdpi-72,xhdpi-96,xxhdpi-144,xxxhdpi-192}x*.png` and `assets/icons/android/playstore-512x512.png`
- **macOS Host (`macos/`):**
  - `macos/main.swift` (`Icons.sombrero(armed:)`): Custom monochrome template `NSImage` **Papi-in-Face-ID-brackets** sombrero mark used in both the macOS menu bar and the popover header (thicker stroke when armed; SF Symbol `exclamationmark.shield` when unavailable).
  - `macos/main.swift` (`Icons.playingCards()`): Custom two-playing-cards template icon used on the **Pair Phone via QR…** footer row.
  - `macos/main.swift` (`Icons.qrImage(_:)` + `drawMedallionPapi`): Styled `CIQRCodeGenerator` QR with a centered dark/gold medallion rotating across Papi Sombrero + gold chain, 🌮, 🥃, and 🌶️ (all 4/4 verified decodable by `CIDetector` in `--self-test`).
  - App bundle icon: `macos/AppIcon.icns` is copied into `Contents/Resources/AppIcon.icns` by `macos/bundle.sh` (and loaded directly by `macos/Permissions.swift` for the Lift-Off drag row), while `scripts/package-mac.sh` also regenerates `Contents/Resources/App.icns` from `assets/icons/desktop/macos-icon-*.png` and sets `CFBundleIconFile` to `App.icns` (see Section 5.1).
- **iOS Preview (`ios/`):** Shares Rust Rune UI icons; native `AppIcon` asset catalog wired at `ios/Preview/Assets.xcassets/AppIcon.appiconset/` via `ios/project.yml`.
- **Linux Omarchy Bar Widget (`desktop-plugin/dev.sudoloco.widget/`):**
  - `desktop-plugin/dev.sudoloco.widget/PapiMark.qml`: Custom 24×24 QtQuick Canvas **Papi-in-Face-ID-brackets** sombrero mark used in the top bar (`BarWidget.qml`), popover header (`PopupContent.qml`), and centered QR medallion (rotating across `PAPI`, 🌮, 🥃, and 🌶️).
  - Secondary UI glyphs in `PopupContent.qml` use Nerd Font / Material Design code points: `\u{F0317}` (paired-devices mesh), `\u{F0140}`/`\u{F0142}` (expand/collapse chevron), `\u{F011C}` (phone peer), `\u{F0237}` (fingerprint card), `\u{F0432}` (Pair QR footer action), and `\u{F0450}` (Refresh).
- **Daemon Pairing Cards (`crates/daemon/src/pairing/`):** `card.svg` (felt-green QR frame) and `ticket.svg` (winking Papi header), rendered by `crates/daemon/src/pairing/card.rs`.

---

## 5. Known Icon Inconsistencies & Cleanup Items

1. **Remaining desktop icon polish (mascot parity achieved):** Both macOS (`Icons.sombrero` + `drawMedallionPapi` + `Icons.playingCards`) and the Linux Omarchy widget (`PapiMark.qml` + QR medallion) now use the Papi Sombrero mascot in the top bar, popover header, and QR medallion. Two minor desktop cleanups remain:
   - The Linux widget footer Pair button still uses the generic QR Nerd Font glyph (`\u{F0432}`) rather than a two-playing-cards (`marks::KINGS`) mark.
   - macOS currently carries two app-icon `.icns` files in packaged bundles: tracked `macos/AppIcon.icns` (used by `macos/bundle.sh` and `macos/Permissions.swift`) alongside `App.icns` regenerated by `scripts/package-mac.sh` (tracked in [IMPROVEMENTS.md](IMPROVEMENTS.md)).
2. **Duplicated bespoke vector paths:** The Papi-in-Face-ID sombrero mark (`crates/app/src/ui/marks.rs`, `macos/main.swift`, `desktop-plugin/dev.sudoloco.widget/PapiMark.qml`), playing card back (`marks.rs` vs `bridge.js`), Papi mascot (`status.rs`, `index.html`, `bridge.js`, `ticket.svg`), and tequila pour (`pour.rs` vs `index.html`) are maintained independently across languages.
3. **In-app icon pairs to unify:** `marks::TERMINAL_ICON` vs `APP_TERMINAL`; `marks::EYES` vs `ic::EYE`; `marks::SAFE` vs `ic::LOCK` (Deadbolt tile); `marks::MIXER` vs `ic::SLIDERS`.
4. **Unused PWA icons & monochrome push badge:** `scripts/build-web.sh` copies `favicon-48x48.png` and `apple-touch-icon-180x180.png` into `dist/web/` even though neither is referenced by `index.html`, `manifest.webmanifest`, or `sw.js`. Additionally, `crates/app/web/sw.js` sets `badge: './icon-192x192.png'` (full-color) instead of a monochrome alpha-channel badge expected by Android Web Push.
