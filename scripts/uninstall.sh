#!/usr/bin/env bash
# Uninstall sudo-touch-v2 PAM hook, systemd units, and binaries.
#
# Usage: scripts/uninstall.sh [--dry-run] [--purge] [--prefix DIR] [--user NAME]

set -euo pipefail

prefix=/usr/local/bin
target_user=${SUDO_USER:-${USER:-$(id -un)}}
dry_run=false
purge=false

usage() {
    cat <<'EOF'
Usage: scripts/uninstall.sh [OPTIONS]

Options:
  --dry-run      Print every action without modifying the system
  --purge        Also remove /var/lib/sudo-touch and /etc/sudo-touch
  --prefix DIR   Binary directory (default: /usr/local/bin)
  --user NAME    Desktop user running sudo-touch-agent (default: SUDO_USER/USER)
  -h, --help     Show this help text
EOF
}

while (($#)); do
    case "$1" in
        --dry-run) dry_run=true; shift ;;
        --purge) purge=true; shift ;;
        --prefix) prefix=${2:?--prefix requires a directory}; shift 2 ;;
        --user) target_user=${2:?--user requires a username}; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

user_home=$(getent passwd "$target_user" 2>/dev/null | cut -d: -f6 || echo "/home/$target_user")
pam_file="/etc/pam.d/sudo"
daemon_unit="/etc/systemd/system/sudo-touchd.service"
agent_unit="${user_home}/.config/systemd/user/sudo-touch-agent.service"

run_step() {
    if $dry_run; then
        printf '[dry-run] %s\n' "$*"
    else
        eval "$*"
    fi
}

echo "==> sudo-touch-v2 uninstaller (dry_run=${dry_run}, purge=${purge}, prefix=${prefix})"

echo "==> 1/4 Reverting PAM hook (${pam_file})"
if $dry_run; then
    echo "[dry-run] remove lines matching sudo-touch-pam from ${pam_file}"
else
    if sudo test -f "${pam_file}" && sudo grep -q "sudo-touch-pam" "${pam_file}"; then
        stamp=$(date +%Y%m%d-%H%M%S)
        sudo cp -a "${pam_file}" "${pam_file}.uninstall-bak.${stamp}"
        tmp_pam=$(mktemp)
        sudo grep -v "sudo-touch-pam" "${pam_file}" > "${tmp_pam}" || true
        sudo install -m 0644 "${tmp_pam}" "${pam_file}"
        rm -f "${tmp_pam}"
    fi
fi

echo "==> 2/4 Disabling and removing systemd units"
run_step "sudo systemctl disable --now sudo-touchd.service 2>/dev/null || true"
run_step "sudo rm -f \"${daemon_unit}\""
run_step "sudo systemctl daemon-reload || true"
run_step "rm -f \"${agent_unit}\""
echo "    Note: run 'systemctl --user disable --now sudo-touch-agent.service' in your user session if active."

echo "==> 3/4 Removing binaries from ${prefix}"
if [[ $(readlink "$prefix/sudoloco") == sudo-touchd ]]; then
    run_step "sudo unlink \"$prefix/sudoloco\""
fi
run_step "sudo rm -f \"${prefix}/sudo-touch-pam\" \"${prefix}/sudo-touchd\" \"${prefix}/sudo-touch-agent\""

echo "==> 4/4 Cleaning state"
if $purge; then
    run_step "sudo rm -rf /var/lib/sudo-touch /etc/sudo-touch /run/sudo-touch"
else
    echo "    Keeping /var/lib/sudo-touch and /etc/sudo-touch (pass --purge to remove)."
fi

echo "Uninstall complete."
