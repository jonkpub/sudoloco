# SudoLoco Icon, Mascot & Asset Inventory

Canonical inventory of every custom SVG, mascot animation, `rune_theme_opencode` glyph, platform icon, and system-tray symbol across SudoLoco.

---

## 1. Rune UI Custom Marks (`crates/app/src/ui/marks.rs`)

| Name | ViewBox | Description | Used In |
| --- | --- | --- | --- |
| `FACE_ID` | `24` | Sombrero mascot inside Face ID brackets | Onboarding/pairing passkey CTA, Vault unlock, Settings security rows |
| `TERMINAL_ICON` | `24` | Cloud/dome terminal prompt (`>_`) | Header quick-shell, Terminal empty state, Activity quick-shell, Devices "Terminals" tile |
| `EYES` | `24` | Wide cartoon eyes | Live Peek header button, Live Peek CTA, Live Peek toast |
| `KINGS` | `24` | Pocket Kings (two fanned playing cards) | Pair CTA (`ui.rs`) |
| `SAUCE` | `24` | Hot sauce packet with flame | Activity bottom tab, default toast |
| `SAFE` | `24` | Locked safe with dial | Vault tab (locked), Vault locked state, Vault toast |
| `SAFE_OPEN` | `24` | Open safe door with gold bars | Vault tab (unlocked & direct), detail toast |
| `RECEIPT` | `24` | Zigzag receipt with checkmark | Audit bottom tab |
| `MIXER` | `24` | Three horizontal mixer sliders | Settings bottom tab |
| `COMPUTERS` | `24` | Desktop monitor + phone | Host selector, Activity host chip, Settings Devices row, pairing/host sheet |
| `TABLE` / `CHIP` / `SURFACE` / `BACK` | `280` / `30` / `24` / `210` | Pairing felt scene (poker chips, tequila shot, rippling surface, sombrero card back) | `marks::pocket()` pairing sheet |

## 2. Other Rune UI Custom SVGs & Scenes (`crates/app/src/`)

- **`crates/app/src/ui.rs`**: `APP_TERMINAL` (`16`), `QR_ICON` (`16`), `MAIL`, `CAL`, `CHANNEL`, `SEND`, `CHAT` (`24`), plus embedded `BRAND_ICON_PNG` (`crates/app/web/icon-192x192.png`).
- **`crates/app/src/ui/dashboard.rs`**: `TASKS` (`"workflow"`, `24`).
- **`crates/app/src/ui/arrival.rs`**: `BACK` (`"papi-back"`, `40`) + `sip-strip.png` (8-frame atlas packed by `crates/app/build.rs` for Live Peek lobby).
- **`crates/app/src/ui/status.rs`**: `TRUCK`, `PAPI`, `GOLD`, `PACKET`, 5 mascot expressions (`READY`, `OPEN`, `BITE`, `HAPPY`, `WORRIED`), and Vault `BOTTLE` + `SEAL` ("100 PROOF" tequila bottle).
- **`crates/app/src/ui/safe.rs`**: Animated Vault safe (`CASE`, `DOOR`, `DIAL`).
- **`crates/app/src/ui/pour.rs`**: Pull-to-refresh tequila pour (`TILTED`, `SPIN[0..24]`, `GLASS`, procedural liquid stream).
- **`crates/app/src/ui/peek.rs`**: Live Peek storefront lobby (`STREET`, `FLOOR`, `LIGHT`, `SIGN`, `TUBE`, `OPEN`, `LOUNGE`, `DRAPE`, `EYES`, `PUPILS`).
- **External `rune_theme_opencode::icons` (29 icons)**: `ARROW_RIGHT`, `ARROW_UP`, `BRAIN`, `BRANCH`, `CHECK`, `CHECKLIST`, `CHEVRON_DOWN`, `CHEVRON_LEFT`, `CHEVRON_RIGHT`, `CLOSE`, `CLOUD_UPLOAD`, `COPY`, `DOT_GRID`, `EYE`, `FLASK`, `FOLDER`, `GITHUB`, `GLOBE`, `INFO`, `LOCK`, `MAGNIFYING_GLASS`, `MONITOR`, `NOTIFICATIONS`, `PHOTO`, `SERVER`, `SHIELD`, `SLIDERS`, `STOP`, `TRASH`, plus `provider_icons` & `app_icons`.

## 3. Web PWA Shell (`crates/app/web/`)

- **Inline SVGs**:
  - `index.html`: `#status` loading splash (`svg.papi` winking mascot + `svg.pour` tilting "AUTH 100 PROOF" bottle & shot glass).
  - `bridge.js`: Pairing card-flip overlay (front K♠/K♥ Papi card + back gold sombrero card).
- **Static Icons**: `favicon.ico`, `favicon-{16,32,48}x*.png`, `icon-192x192.png`, `icon-512x512.png`, `icon-512x512-maskable.png`, `apple-touch-icon.png`, `apple-touch-icon-{120,152,167,180}x*.png`.

## 4. Platform & Daemon Assets

- **Master Icon Pack (`assets/icons/`)**: `master/sudoloco-icon-1024x1024.png`, `desktop/macos-icon-*.png`, `desktop/windows-app.ico`, `ios/` (`Contents.json` + 16 PNGs), `android/`, `web_pwa/`.
- **macOS Host (`macos/main.swift`)**: Apple SF Symbols (`exclamationmark.shield`, `checkmark.shield.fill`, `shield`) + runtime `CIQRCodeGenerator` QR; `App.icns` generated at packaging time by `scripts/package-mac.sh`.
- **iOS Preview (`ios/`)**: Shares Rust Rune UI icons; `assets/icons/ios/` is **not yet wired** into `ios/project.yml`.
- **Linux Bar Widget (`desktop-plugin/jon.sudoloco/`)**: Nerd Font / Material Design glyphs (`\u{F0237}` fingerprint, `\u{F099E}` shield-off, `\u{F0450}` refresh, `\u{F0432}` QR, `\u{F012C}` check, `\u{F018F}` copy).
- **Daemon Pairing Cards (`crates/daemon/src/pairing/`)**: `card.svg` (800×800 felt-green QR frame) and `ticket.svg` (800×190 winking Papi header).

## 5. Known Icon Inconsistencies & Cleanup Items

1. **Desktop top-bar branding mismatch**: macOS uses generic SF Symbols (`shield`), Linux uses Nerd Font fingerprint/shield-off — neither uses the SudoLoco mascot or `marks::KINGS` Pair icon yet.
2. **Duplicated bespoke SVG paths**: Playing card back (`marks.rs` vs `bridge.js`), Papi mascot (`status.rs`, `index.html`, `bridge.js`, `ticket.svg`), and tequila pour (`pour.rs` vs `index.html`) are defined in multiple places.
3. **In-app icon pairs to unify**: `marks::TERMINAL_ICON` vs `APP_TERMINAL`; `marks::EYES` vs `ic::EYE`; `marks::SAFE` vs `ic::LOCK` (Deadbolt tile); `marks::MIXER` vs `ic::SLIDERS`.
4. **Unused/drifted PWA files**: `assets/icons/web_pwa/` duplicates `crates/app/web/` with a drifted `manifest.webmanifest`; `favicon-48x48.png` and `apple-touch-icon-180x180.png` are copied to `dist/web/` without being referenced; `sw.js` uses full-color `icon-192x192.png` for the push `badge` (Android expects monochrome alpha).
5. **Unwired iOS `AppIcon`**: `assets/icons/ios/` exists with `Contents.json` but isn't referenced by `ios/project.yml`.
