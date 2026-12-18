#!/usr/bin/env bash
# End-to-end verification suite for SudoLoco.
# Runs Rust unit/integration tests, optional deadbolt-plugin tests, workspace
# clippy, the Rune+iroh WASM PWA build, headless UI preview renders, Cloudflare
# Worker checks, and installer dry-runs.

set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

export CARGO_PROFILE_DEV_DEBUG=0

echo "==> 1/7 Rust workspace tests"
cargo test --workspace

echo "==> 2/7 Agent Deadbolt plugin tests"
cargo test -p sudoloco-agent --features deadbolt-plugin

echo "==> 3/7 Workspace clippy"
cargo clippy --workspace --all-targets -- -D warnings

echo "==> 4/7 Rune + iroh WASM PWA build"
./scripts/build-web.sh
for f in app.js app_bg.wasm bridge.js index.html manifest.webmanifest sw.js favicon.ico icon-192x192.png icon-512x512.png icon-512x512-maskable.png apple-touch-icon.png; do
    test -f "dist/web/$f" || { echo "missing dist/web/$f" >&2; exit 1; }
done
test -d "dist/web/snippets" || { echo "missing dist/web/snippets" >&2; exit 1; }

echo "==> 5/7 Headless Rune preview renders"
cargo run -p sudoloco-app --bin headless_preview
for img in activity.png feed.png audit.png deadbolt.png settings.png live_peek.png shell.png setup.png install_pwa.png; do
    test -s "target/preview/$img" || { echo "missing target/preview/$img" >&2; exit 1; }
done

node --test scripts/browser-bridge.test.mjs scripts/notification-runtime.test.mjs scripts/push-frame.test.mjs scripts/sandbox-results.test.mjs
(cd scripts/mesh && python3 -m unittest)
if command -v jq >/dev/null && command -v qrencode >/dev/null; then
    cargo build -p sudoloco-daemon --bin loco
    ./scripts/check-widget.sh
fi
if command -v omarchy >/dev/null; then
    omarchy plugin validate "$root/desktop-plugin/dev.sudoloco.widget"
fi

echo "==> 6/7 Cloudflare Worker typecheck, tests & cf build"
(
    cd worker
    npm run typecheck
    npm test
    npx cf build
)

echo "==> 7/7 Installer / setup / uninstaller dry-run checks"
./scripts/setup.sh --dry-run >/dev/null
./scripts/install.sh --dry-run >/dev/null
./scripts/uninstall.sh --dry-run >/dev/null

echo "ALL CHECKS PASSED."
