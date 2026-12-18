#!/usr/bin/env bash
# Exercise only a temporary v2 identity and widget directory.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export SUDO_TOUCH_DATA_DIR="$tmp/state" SUDO_TOUCH_HOSTNAME="test-box"
export SUDO_TOUCH_WORKER_URL=https://pwa.example SUDO_TOUCH_RP_ID=pwa.example
export XDG_STATE_HOME="$tmp/widget" PATH="$PWD/target/debug:$PATH"
helper=desktop-plugin/dev.sudoloco.widget/sudoloco-widget-helper.sh
test -x target/debug/sudo-touchd
if [[ -x /usr/local/bin/sudo-touchd ]]; then
  echo "Use the test build in the isolated helper directory" >&2
  cp "$helper" "$tmp/helper"
  sed -i 's|/usr/local/bin/sudo-touchd|/nonexistent/sudo-touchd|g' "$tmp/helper"
  helper="$tmp/helper"
fi
test "$(command -v sudo-touchd)" = "$PWD/target/debug/sudo-touchd"
sudo-touchd status --json | jq -e '.initialized == false' >/dev/null
"$helper" qr | jq -e '.url | startswith("https://pwa.example/#/pair?")' >/dev/null
test "$(stat -c %a "$XDG_STATE_HOME/sudoloco/pair.png")" = 600
test "$(stat -c %a "$SUDO_TOUCH_DATA_DIR/state.json")" = 600
before="$(sha256sum "$XDG_STATE_HOME/sudoloco/pair.url")"
"$helper" status | jq -e '.hostname == "test-box" and .demo_preview == false' >/dev/null
test "$before" = "$(sha256sum "$XDG_STATE_HOME/sudoloco/pair.url")"
"$helper" toggle armed false | jq -e '.armed == false' >/dev/null
"$helper" toggle forward false | jq -e '.forward_enabled == false' >/dev/null
"$helper" qr >/dev/null
test "$before" != "$(sha256sum "$XDG_STATE_HOME/sudoloco/pair.url")"
echo 'Widget status, QR rotation, private file modes and toggles passed.'
