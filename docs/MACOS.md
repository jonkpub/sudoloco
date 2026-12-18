# SudoLoco desktop for macOS

Local development build for Apple Silicon, macOS 14 or later. The companion is the installed Rune web app. This build does not deploy a website, change the preview daemon or require native iOS.

## Install and pair

Open SudoLoco.pkg to place the menu app in Applications, or unpack SudoLoco.zip and move bundle/SudoLoco.app there. Use one copy. This local build is ad hoc signed. The installer is unsigned and the release has not been notarized. Review the source or build locally if macOS refuses it.

1. Open SudoLoco. Enter the exact HTTPS hostname where the PWA is installed, without a scheme, path or port. Select Worker only if that hostname also runs your configured SudoLoco Worker. Direct mode can send activity to an actively connected PWA. Background Web Push requires the Worker, a push subscription and permission on the phone.
2. Click the SudoLoco icon in the top menu bar (an initial onboarding helper points to it on first launch) and choose **Pair Phone via QR** (two-playing-cards icon) to render the single-use QR inline in the dropdown with **Copy Link** and **Rotate QR**. In the installed PWA, scan the QR and compare the host prefix before enrolling a passkey. Once paired, the inline QR hides automatically and your connected devices appear in the menu. Generating another code replaces the old one. Pairing data is sensitive. Copying it explicitly puts it on the local clipboard for up to a minute while the app runs.
3. Enable **Forward Notifications** and grant Accessibility to SudoLoco if desired. Enable **Start at Login** for normal desktop use. Reopen the app after changing macOS privacy settings if needed.
4. Screenshots and Live Peek start off. Choose Active Window or Full Display and authorize Screen Recording to use them. Full Display includes other visible windows. The blocklist checks the frontmost window only. Quick Shell is a separate opt-in and gives terminal-capable peers command execution as your user. Remote input requires the daemon's existing allow_remote_input rule, an active stream and Accessibility. Pointer input targets the focused window. Some Linux keys have no mapping.

Banner forwarding is best effort. Apple limits delivered-notification queries to the caller's own notifications. The adapter polls visible Accessibility elements and excludes widgets, unknown windows and locked sessions. Focus, hidden previews, banner grouping, localization and OS updates can suppress or change fields. Do not rely on it for every alert or exact app attribution. It does not scrape the notification database.

## Headless mode

The following commands use the same user profile as the menu. Configure only once. Skip configuration if you already opened the app. Quit the menu instance before starting another supervisor. Replace phone.example.org with the actual PWA hostname.

```sh
app=/Applications/SudoLoco.app/Contents/MacOS/SudoLoco
"$app" --configure phone.example.org
"$app" --headless
```

In another terminal, run the following commands as needed. The QR command rotates the pairing token and prints private JSON.

```sh
app=/Applications/SudoLoco.app/Contents/MacOS/SudoLoco
"$app" status
"$app" qr
"$app" toggle --forward true
"$app" toggle --screenshots window
```

Headless mode omits the menu. Banner reading and screen capture still depend on a logged-in, unlocked desktop and macOS permissions. The user profile is ~/.local/share/sudoloco with mode 0700. The preview profile is separate. Quit the app and disable Start at Login before removing it. Keep the profile private. Removing it loses the host identity and pairings.

## Optional system host and remote sudo

This integration is experimental and requires isolated testing before daily use. The regular installer never edits PAM. A user-owned daemon must never authorize sudo. The separate system installation uses a root LaunchDaemon, separate private identity, a root-only PAM socket and a desktop agent socket assigned to the installing user. The menu requests administrator authorization for system configuration and pairing. Quitting the desktop agent leaves the system daemon running. No phone pairing is migrated.

For testing on a disposable Mac with a recovery session available, review bundle/System/install-system.sh, system-host and the PAM module source before running any privileged command. Quit the user app. From the extracted bundle directory, the system installer accepts `sudo ./System/install-system.sh install phone.example.org` with optional `--worker`. Reopen SudoLoco and pair the new host. It starts disarmed. Check that a passkey is enrolled. The separate `enable-pam` action appends one sufficient module entry to sudo_local. The menu's Remote sudo switch arms the daemon. Both steps are required. macOS module signature policy can prevent loading an ad hoc module. Never disable system protections to load it.

Test sudo in a second session. Verify local password fallback, disarm, denial and offline behavior before relying on it. From the recovery session use `sudo ./System/install-system.sh disable-pam` to remove the exact added line. The `uninstall` action also removes the job and installed binaries while preserving private state in /private/var/db/sudoloco. An existing directory blocks a fresh system install to avoid overwriting keys. The PAM path has not been exercised on a live machine.

## Casket builds on Linux and Mac

Use Rust via rustup, Python 3.10+, a native C toolchain and full Xcode on Mac. On x86-64 Linux use glibc and a host that permits Casket's user and mount namespaces. The bootstrap verifies the v0.1.0 archive hash. Alternatively set CASKET to an existing absolute executable path. Fetch dependencies before the network-disabled actions. Keep the Cargo cache stable during the build.

```sh
scripts/get-casket.sh
cargo fetch --locked --target "$(rustc -vV | sed -n 's/^host: //p')"
build=$(mktemp -d)/sudoloco
python3 scripts/casket-build.py "$build"
```

Linux results are in $build/host (`loco`, `sudoloco-agent`, `sudoloco-pam`). The existing scripts/install.sh runs this Casket host build before installation. Use scripts/install.sh --dry-run to review the steps. DEADBOLT=1 adds the optional agent feature. On macOS continue with the following commands.

```sh
scripts/package-mac.sh "$build"
python3 scripts/test-mac-host.py "$build-mac/bundle/SudoLoco.app/Contents/MacOS/SudoLoco"
(cd "$build-mac" && shasum -a 256 -c SHA256SUMS)
```

The macOS action builds Swift, AppKit, ScreenCaptureKit and the optional PAM module. Signing and installer packaging run after Casket. The automated smoke test uses disposable state, briefly opens a status menu instance, starts the real daemon and exercises a synthetic notification against a local socket. No phone, privacy grants or sudo modifications are required. Physical PWA enrollment, real banner delivery, screen sharing, login persistence, push delivery and remote sudo still need device tests.

The shared host remains Rust. Casket is the released Blood component. The PWA uses the existing Rune, Rune Kit and OpenCode theme dependencies. OpenCode Rune is a separate application. Its notification feature depends on its own kernel and runtime and is not a cross-app Mac notification reader.

## Packaged host integration checks

With the preview running on loopback port 18765 from `node scripts/serve-preview.cjs`, use the following commands from the repository root. Node must be able to resolve Playwright with its full Chromium browser installed. Use a regular macOS account.

```sh
EXE="$build-mac/bundle/SudoLoco.app/Contents/MacOS/SudoLoco" node scripts/pwa-mac-pair.cjs
clang -Wall -Wextra -Werror scripts/test-mac-pam.c -lpam -o "$build-mac/check-pam"
"$build-mac/check-pam" "$build-mac/bundle/System/pam_sudoloco.so"
```

The pairing test creates an isolated profile, enrolls a virtual authenticator, checks that the PWA requests a badge for a synthetic notification, then stops the agent before enabling window mode. A fixture sends generated JPEGs through the daemon to the reconnected PWA. The test checks the rendered canvas pixels. Direct connections have no stored history and return an empty page. Set `KEEP_TEST_PROFILE=1` only for debugging. The retained private directory includes test keys and screenshots.

The unprivileged module test checks that other services and the root account fall through. It never invokes sudo or changes PAM configuration. Verify live authentication separately on a disposable system.
