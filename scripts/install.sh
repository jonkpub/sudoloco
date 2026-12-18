#!/usr/bin/env bash
# Install sudo-touch-v2 binaries, systemd services (root sudo-touchd + user
# sudo-touch-agent), and PAM integration on Linux.
#
# Usage: scripts/install.sh [--dry-run] [--with-deadbolt] [--prefix DIR] [--user NAME]

set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
prefix=/usr/local/bin
target_user=${SUDO_USER:-${USER:-$(id -un)}}
dry_run=false
with_deadbolt=false

usage() {
    cat <<'EOF'
Usage: scripts/install.sh [OPTIONS]

Options:
  --dry-run         Print every action without building or modifying the system
  --with-deadbolt   Build sudo-touch-agent with `--features deadbolt-plugin`
  --prefix DIR      Binary install directory (default: /usr/local/bin)
  --user NAME       Desktop user running sudo-touch-agent (default: SUDO_USER/USER)
  -h, --help        Show this help text
EOF
}

while (($#)); do
    case "$1" in
        --dry-run) dry_run=true; shift ;;
        --with-deadbolt) with_deadbolt=true; shift ;;
        --prefix) prefix=${2:?--prefix requires a directory}; shift 2 ;;
        --user) target_user=${2:?--user requires a username}; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

run_step() {
    if $dry_run; then
        printf '[dry-run] %s\n' "$*"
    else
        eval "$*"
    fi
}

user_home=$(getent passwd "$target_user" 2>/dev/null | cut -d: -f6 || echo "/home/$target_user")
target_group=$(id -gn "$target_user" 2>/dev/null || echo "$target_user")
if ! target_uid=$(id -u "$target_user" 2>/dev/null); then
    echo "unknown desktop user: ${target_user}" >&2
    exit 2
fi
pam_file="/etc/pam.d/sudo"
pam_line="auth       sufficient   pam_exec.so quiet ${prefix}/sudo-touch-pam"
daemon_unit="/etc/systemd/system/sudo-touchd.service"
agent_unit_dir="${user_home}/.config/systemd/user"
agent_unit="${agent_unit_dir}/sudo-touch-agent.service"
env_dir="/etc/sudo-touch"
env_file="${env_dir}/env"

if ! $dry_run && grep -qF sudo-touch-pam "$pam_file" && ! grep -Fxq "$pam_line" "$pam_file"; then
    echo "Existing sudo-touch PAM integration detected. Review migration before replacing its helper." >&2
    exit 1
fi

deadbolt=0
if $with_deadbolt; then
    deadbolt=1
fi

echo "==> sudo-touch-v2 installer (dry_run=${dry_run}, prefix=${prefix}, user=${target_user}, deadbolt=${with_deadbolt})"

for alias in sudoloco loco; do
    existing=$(readlink "$prefix/$alias" 2>/dev/null || true)
    if [[ -e "$prefix/$alias" || -L "$prefix/$alias" ]] && [[ "$existing" != sudo-touchd ]]; then
        echo "Refusing to replace existing $prefix/$alias" >&2
        exit 1
    fi
done

echo "==> 1/5 Building release binaries"
if $dry_run; then
    build_dir=/tmp/sudoloco-build-preview
    echo "[dry-run] DEADBOLT=$deadbolt python3 $root/scripts/casket-build.py $build_dir/result"
else
    build_dir=$(mktemp -d)
    trap 'rm -rf -- "$build_dir"' EXIT
    DEADBOLT=$deadbolt PROFILE=release python3 "$root/scripts/casket-build.py" "$build_dir/result"
fi

echo "==> 2/5 Installing binaries to ${prefix}"
run_step "sudo install -d -m 0755 \"${prefix}\""
run_step "sudo install -m 0755 \"$build_dir/result/host/sudo-touch-pam\" \"${prefix}/sudo-touch-pam\""
run_step "sudo install -m 0755 \"$build_dir/result/host/sudo-touchd\" \"${prefix}/sudo-touchd\""
for alias in sudoloco loco; do
    if [[ ! -L "$prefix/$alias" ]]; then
        run_step "sudo ln -sT sudo-touchd \"$prefix/$alias\""
    fi
done
run_step "sudo install -m 0755 \"$build_dir/result/host/sudo-touch-agent\" \"${prefix}/sudo-touch-agent\""

echo "==> 3/5 Preparing state directories & default environment file (${env_file})"
run_step "sudo install -d -m 0700 /var/lib/sudo-touch"
run_step "sudo install -d -m 0755 \"${env_dir}\""
if $dry_run; then
    echo "[dry-run] create ${env_file} (0600) if absent with SUDO_TOUCH_WORKER_URL / SUDO_TOUCH_RP_ID placeholders"
else
    if [[ ! -f "${env_file}" ]]; then
        sudo tee "${env_file}" >/dev/null <<'EOF'
# Configure your deployed Cloudflare Worker origin & WebAuthn Relying Party ID:
# SUDO_TOUCH_WORKER_URL=https://sudo-touch-hub.example.workers.dev
# SUDO_TOUCH_RP_ID=sudo-touch-hub.example.workers.dev
# Copy only the two relay tokens from worker/.dev.vars for a Worker deployment.
# SUDO_TOUCH_HOST_TOKEN=
# SUDO_TOUCH_PHONE_TOKEN=
SUDO_TOUCH_DATA_DIR=/var/lib/sudo-touch
EOF
        sudo chmod 0600 "${env_file}"
    fi
fi

echo "==> 4/5 Installing systemd units"
if $dry_run; then
    echo "[dry-run] write root unit ${daemon_unit} (User=root, Group=${target_group}, AgentUID=${target_uid}, RuntimeDirectory=sudo-touch 0750)"
    echo "[dry-run] write user unit ${agent_unit}"
    echo "[dry-run] sudo systemctl daemon-reload && sudo systemctl enable --now sudo-touchd.service"
else
    sudo tee "${daemon_unit}" >/dev/null <<EOF
[Unit]
Description=sudo-touch zero-trust root approval daemon
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
Group=${target_group}
EnvironmentFile=-${env_file}
Environment=SUDO_TOUCH_AGENT_UID=${target_uid}
RuntimeDirectory=sudo-touch
RuntimeDirectoryMode=0750
StateDirectory=sudo-touch
StateDirectoryMode=0700
ExecStart=${prefix}/sudo-touchd serve
Restart=on-failure
RestartSec=2s
NoNewPrivileges=no

[Install]
WantedBy=multi-user.target
EOF

    install -d -m 0755 "${agent_unit_dir}"
    cat > "${agent_unit}" <<EOF
[Unit]
Description=sudo-touch desktop notification & context agent
After=graphical-session.target

[Service]
Type=simple
ExecStart=${prefix}/sudo-touch-agent
Restart=on-failure
RestartSec=2s

[Install]
WantedBy=graphical-session.target
EOF

    sudo systemctl daemon-reload
    sudo systemctl enable --now sudo-touchd.service
    echo "    To enable the desktop user agent in your session, run:"
    echo "      systemctl --user daemon-reload && systemctl --user enable --now sudo-touch-agent.service"
fi

echo "==> 5/5 Configuring PAM (${pam_file})"
if $dry_run; then
    echo "[dry-run] backup ${pam_file} with timestamp and prepend if absent:"
    echo "          ${pam_line}"
else
    stamp=$(date +%Y%m%d-%H%M%S)
    sudo cp -a "${pam_file}" "${pam_file}.bak.${stamp}"
    if sudo grep -qF "sudo-touch-pam" "${pam_file}"; then
        echo "    sudo-touch-pam already present in ${pam_file}; skipping."
    else
        tmp_pam=$(mktemp)
        {
            printf '%s\n' "${pam_line}"
            sudo cat "${pam_file}"
        } > "${tmp_pam}"
        sudo install -m 0644 "${tmp_pam}" "${pam_file}"
        rm -f "${tmp_pam}"
        echo "    Backup saved to ${pam_file}.bak.${stamp}"
    fi
fi

echo "Done. Next: configure ${env_file}, restart sudo-touchd, and run: sudo ${prefix}/loco pair (or sudo ${prefix}/sudoloco qr)"
