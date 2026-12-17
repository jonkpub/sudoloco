#!/usr/bin/env bash
# Guided one-command setup for sudoloco (sudo-touch-v2):
#   1. Checks Rust / wasm32 / wasm-bindgen / Node / Cloudflare CLI prerequisites
#   2. Builds the Rune + iroh WASM PWA and generates P-256 VAPID keys if absent
#   3. Deploys the Cloudflare Worker + PWA static bundle (unless --skip-deploy)
#   4. Installs host binaries, systemd units, and PAM module via scripts/install.sh
#
# Usage: scripts/setup.sh [--dry-run] [--skip-deploy] [--with-deadbolt]

set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
dry_run=false
skip_deploy=false
with_deadbolt=false

usage() {
    cat <<'EOF'
Usage: scripts/setup.sh [OPTIONS]

Options:
  --dry-run         Preview every setup command without modifying the system or deploying
  --skip-deploy     Build PWA and install host services without running `cf deploy`
  --with-deadbolt   Enable the optional `deadbolt-plugin` cargo feature on sudo-touch-agent
  -h, --help        Show this help text
EOF
}

while (($#)); do
    case "$1" in
        --dry-run) dry_run=true; shift ;;
        --skip-deploy) skip_deploy=true; shift ;;
        --with-deadbolt) with_deadbolt=true; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

run_cmd() {
    if $dry_run; then
        printf '[dry-run] %s\n' "$*"
    else
        eval "$*"
    fi
}

echo "==> sudoloco guided setup (dry_run=${dry_run}, skip_deploy=${skip_deploy}, deadbolt=${with_deadbolt})"

echo "==> 1/4 Checking toolchain prerequisites"
for tool in cargo rustup wasm-bindgen node npx; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "missing required tool: $tool" >&2
        exit 1
    fi
done
if ! rustup target list --installed | grep -qx 'wasm32-unknown-unknown'; then
    echo "missing rust target: wasm32-unknown-unknown (run: rustup target add wasm32-unknown-unknown)" >&2
    exit 1
fi
echo "    ok: cargo, rustup (wasm32-unknown-unknown), wasm-bindgen, node, npx"

echo "==> 2/4 Building Rune + iroh WASM PWA & checking VAPID secrets"
run_cmd "cd \"$root\" && ./scripts/build-web.sh"

vars_file="$root/worker/.dev.vars"
if [[ ! -f "$vars_file" ]]; then
    if $dry_run; then
        echo "[dry-run] generate P-256 VAPID keys and a control-plane auth secret in $vars_file"
    else
        node -e "const {generateKeyPairSync,randomBytes}=require('crypto');const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log('VAPID_PRIVATE_KEY='+privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));const spki=publicKey.export({type:'spki',format:'der'});console.log('VAPID_PUBLIC_KEY='+spki.subarray(spki.length-65).toString('base64url'));console.log('VAPID_SUBJECT=mailto:admin@localhost');console.log('CONTROL_PLANE_AUTH_SECRET='+randomBytes(32).toString('base64url'))" > "$vars_file"
        chmod 0600 "$vars_file"
        echo "    generated P-256 VAPID keys and control-plane auth secret at worker/.dev.vars"
    fi
else
    echo "    reusing existing worker/.dev.vars"
    if ! grep -q '^CONTROL_PLANE_AUTH_SECRET=.' "$vars_file"; then
        echo "worker/.dev.vars is missing CONTROL_PLANE_AUTH_SECRET; add at least 32 random bytes" >&2
        exit 1
    fi
fi

echo "==> 3/4 Deploying Cloudflare Worker & PWA assets"
if $skip_deploy; then
    echo "    skipped (--skip-deploy)"
else
    run_cmd "cd \"$root/worker\" && npm install && npx cf deploy --secrets-file .dev.vars"
fi

echo "==> 4/4 Installing Linux host daemon, desktop agent, and PAM hook"
install_args=()
$dry_run && install_args+=("--dry-run")
$with_deadbolt && install_args+=("--with-deadbolt")
"$root/scripts/install.sh" "${install_args[@]}"

cat <<'EOF'

========================================================================
sudoloco host setup complete. Next, set up your phone in 3 steps:

  Before enabling Worker sync, issue a tenant token as documented in
  worker/README.md and set SUDO_TOUCH_WORKER_URL plus
  SUDO_TOUCH_WORKER_TOKEN in /etc/sudo-touch/env.

  1. Pair Host via QR Code:
       Run `sudo sudo-touchd pair` on this computer.
       Open your Worker PWA URL on your phone (or scan the terminal QR
       with your iPhone Camera -> open link -> tap Confirm Pairing).

  2. Install on Home Screen (required on iOS for Push & App Icon Badges):
       In Safari, tap Share -> "Add to Home Screen", then open sudoloco
       from the new Home Screen icon.

  3. Enroll Face ID Passkey & Push Badges:
       Open Prefs -> Pair / Setup (QR), tap "Enroll Face ID Passkey",
       then tap "Enable Push & Badges" to receive instant sudo alerts
       and live numeric badges on your home-screen icon.
========================================================================
EOF
