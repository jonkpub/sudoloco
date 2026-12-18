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

umask 077
vars_file="$root/worker/.dev.vars"
if [[ ! -f "$vars_file" ]]; then
    if $dry_run; then
        echo "[dry-run] generate P-256 VAPID keypair in $vars_file"
    else
        node -e "const {generateKeyPairSync}=require('crypto');const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log('VAPID_PRIVATE_KEY='+privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));const spki=publicKey.export({type:'spki',format:'der'});console.log('VAPID_PUBLIC_KEY='+spki.subarray(spki.length-65).toString('base64url'));console.log('VAPID_SUBJECT=mailto:admin@localhost')" > "$vars_file"
        chmod 0600 "$vars_file"
        echo "    generated P-256 VAPID keys at worker/.dev.vars"
    fi
else
    echo "    reusing existing worker/.dev.vars"
fi

if ! $dry_run && ! $skip_deploy; then
    for key in SUDO_TOUCH_HOST_TOKEN SUDO_TOUCH_PHONE_TOKEN; do
        if ! grep -q "^$key=" "$vars_file"; then
            printf '%s=%s\n' "$key" "$(node -p 'require("crypto").randomBytes(32).toString("hex")')" >> "$vars_file"
        fi
    done
    chmod 0600 "$vars_file"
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

if $dry_run; then
    echo "Preview complete. No services were installed."
    exit 0
fi
cat <<'EOF'
Before pairing, set SUDO_TOUCH_RP_ID to your trusted PWA hostname in /etc/sudo-touch/env.
If using the Worker, also set SUDO_TOUCH_WORKER_URL and copy the separate
SUDO_TOUCH_HOST_TOKEN and SUDO_TOUCH_PHONE_TOKEN from worker/.dev.vars.
Keep the environment file private. Restart the v2 test service after configuration.

Open the PWA in Safari, add it to the Home Screen and reopen it from there.
Run sudo sudoloco qr on the test host and scan the code or paste the payload.
Confirm the passkey prompt. Alerts require the optional Worker.
Follow docs/DEVICE-CHECK.md before relying on the device.
EOF
