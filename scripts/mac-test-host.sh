#!/bin/bash
# Local pairing test only. No PAM installation, desktop agent or Worker.
set -euo pipefail
[[ $(uname -s) == Darwin && $EUID != 0 ]] || { echo 'Run as your macOS user.' >&2; exit 1; }
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
home="$HOME/.local/share/sudoloco-mac-test"
label=dev.sudoloco.mac-test
bin="$home/sudo-touchd"
mkdir -p "$home"
[[ ! -L "$home" && -O "$home" && $(stat -f %Lp "$home") == 700 ]] || exit 1
export SUDO_TOUCH_DATA_DIR="$home" SUDO_TOUCH_HOSTNAME='sudoLoco Mac Test'
export SUDO_TOUCH_SOCKET="$home/pam.sock" SUDO_TOUCH_AGENT_SOCKET="$home/agent.sock"
export SUDO_TOUCH_DISARMED=1 SUDO_TOUCH_WORKER_URL=''
hub_env="$HOME/.config/sudoloco/hub-secrets.env"
if [[ -f "$hub_env" && ! -L "$hub_env" && -O "$hub_env" ]]; then
  set -a; source "$hub_env"; set +a
fi
running() { launchctl list "$label" >/dev/null 2>&1; }
case ${1:-} in
  start)
    if running; then echo "Already registered. Use status."; exit 0; fi
    if [[ -n "${SUDO_TOUCH_WORKER_URL:-}" ]]; then
      rp=$(python3 -c 'import os,urllib.parse; print(urllib.parse.urlparse(os.environ["SUDO_TOUCH_WORKER_URL"]).hostname or "")')
      [[ -n "$rp" ]] || exit 1
    else
      rp=$(tailscale status --json | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["BackendState"]=="Running"; print(d["Self"]["DNSName"].rstrip("."))')
      [[ "$rp" == *.ts.net ]] || exit 1
    fi
    printf '%s\n' "$rp" > "$home/rp"
    export SUDO_TOUCH_RP_ID="$rp"
    [[ -x "$root/target/debug/sudo-touchd" ]] || { echo 'Build sudo-touchd first.' >&2; exit 1; }
    install -m 700 "$root/target/debug/sudo-touchd" "$bin"
    "$bin" toggle --armed false --forward false --screenshots off >/dev/null
    "$bin" status --json | python3 -c 'import json,sys
d=json.load(sys.stdin)
print("sudoLoco Mac Test\nConfirm host "+d["iroh_node_id"][:12]+"…")' >"$home/confirm.txt"
    launchctl submit -l "$label" -- /bin/bash "$root/scripts/mac-test-host.sh" run
    ;;
  run)
    export SUDO_TOUCH_RP_ID="$(cat "$home/rp")"
    export RUST_LOG=sudo_touchd::iroh_node=debug
    rm -f "$home/online"
    exec "$bin" serve >/dev/null 2> >(while IFS= read -r line; do
      if [[ "$line" == *"iroh endpoint is online"* ]]; then touch "$home/online"; fi
    done)
    ;;
  qr)
    running && [[ -S "$home/pam.sock" && -f "$home/online" ]] || { echo 'Host not ready' >&2; exit 1; }
    export SUDO_TOUCH_RP_ID="$(cat "$home/rp")"
    "$bin" qr --png "$home/pair.png" >/dev/null
    echo "Compare the host prefix in $home/confirm.txt before confirming."
    echo "Private single-use pairing card: $home/pair.png"
    ;;
  status)
    if running && [[ -S "$home/pam.sock" && -S "$home/agent.sock" ]]; then
      echo 'Test host running'
      if [[ -f "$home/online" ]]; then echo 'iroh reached relay'; fi
    else echo 'Test host unavailable'; exit 1; fi
    export SUDO_TOUCH_RP_ID="$(cat "$home/rp")"
    "$bin" status --json | python3 -c 'import sys,json
d=json.load(sys.stdin)
assert d["disarmed"]
print("Approvals disabled. Worker configured:", bool(d["worker_url"]), "Pairing pending:", d["active_pairing"])
print("Paired devices:",len(d["paired_peers"]),"Passkeys:",sum(p["webauthn_enrolled"] for p in d["paired_peers"]))'
    ;;
  stop)
    if running; then launchctl remove "$label"; fi
    ;;
  *) echo "Usage: $0 start|status|qr|stop" >&2; exit 2 ;;
esac
