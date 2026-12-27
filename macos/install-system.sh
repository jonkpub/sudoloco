#!/bin/bash
# Run from the unpacked distribution only for optional system-wide sudo support.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 077
cd "$(dirname "$0")"
# shellcheck source=upgrade-identity.sh
source ./upgrade-identity.sh
base=/private/var/db/sudoloco
helper=/Library/PrivilegedHelperTools/dev.sudoloco.host
job=/Library/LaunchDaemons/dev.sudoloco.host.plist
pam=/etc/pam.d/sudo_local
line="auth       sufficient     $base/pam_sudoloco.so"
[[ $EUID == 0 ]] || { echo 'Administrator access required.' >&2; exit 1; }
case ${1:-} in
  install)
    uid=${SUDO_UID:?Run from the desktop account using sudo}
    domain=${2:?Supply the PWA hostname}
    [[ "$uid" =~ ^[0-9]+$ && $uid -ge 501 && "$domain" =~ ^[a-z0-9.-]+\.[a-z0-9-]+$ ]] || exit 1
    worker=0
    migrate=0
    shift 2
    for arg in "$@"; do
      case $arg in
        --worker) worker=1 ;;
        --migrate-identity) migrate=1 ;;
        *) echo 'Use install PWA_HOST [--worker] [--migrate-identity].' >&2; exit 64 ;;
      esac
    done
    upgrade=0
    if [[ -e $base || -e $job || -e $helper ]]; then
      [[ -d $base && ! -L $base && -d $base/private && ! -L $base/private ]] || {
        echo 'Existing installation is incomplete; refusing to overwrite.' >&2
        exit 1
      }
      check_upgrade_identity "$base" "$uid" "$domain" "$migrate" || exit 1
      upgrade=1
    fi
    if [[ -d ../SudoLoco.app ]]; then
      app=../SudoLoco.app  # sibling (zip) layout
    elif [[ $(basename "$(cd ../../.. && pwd)") == SudoLoco.app ]]; then
      app=$(cd ../../.. && pwd)  # bundled Contents/Resources/System layout
    else
      echo 'SudoLoco.app not found.' >&2; exit 1
    fi
    codesign --verify --deep --strict "$app"
    codesign --verify pam_sudoloco.so
    if [[ $upgrade == 0 ]]; then
      install -d -m 0711 -o root -g wheel "$base"
      install -d -m 0700 -o root -g wheel "$base/private"
    fi
    install -d -m 0700 -o "$uid" -g wheel "$base/gui"
    install -m 0700 -o root -g wheel "$app/Contents/MacOS/loco" "$base/"
    install -m 0755 -o root -g wheel pam_sudoloco.so "$base/"
    if [[ $upgrade == 0 || $migrate == 1 ]]; then
      printf %s "$uid" >"$base/owner"
      chmod 644 "$base/owner"
      printf %s "$domain" >"$base/domain"
    fi
    if [[ $upgrade == 0 ]]; then
      : >"$base/worker"
    fi
    if [[ $worker == 1 ]]; then printf 'https://%s' "$domain" >"$base/worker"; fi
    if [[ ! -d /Library/PrivilegedHelperTools ]]; then install -d -m 0755 /Library/PrivilegedHelperTools; fi
    install -m 0700 -o root -g wheel system-host "$helper"
    install -m 0644 -o root -g wheel dev.sudoloco.host.plist "$job"
    if [[ $upgrade == 1 ]]; then
      launchctl bootout system "$job" >/dev/null 2>&1 || true
    fi
    launchctl bootstrap system "$job"
    for _ in $(seq 1 30); do [[ -S $base/pam.sock ]] && break; sleep 1; done
    [[ -S $base/pam.sock ]] || echo 'Warning: pam.sock not ready; check launchctl print system/dev.sudoloco.host.' >&2
    if [[ $upgrade == 1 ]]; then
      echo 'System host upgraded. Private state under the system data directory was preserved.'
    else
      echo 'System host registered, disarmed. PAM unchanged. Restart the app and pair the system identity.'
    fi
    echo 'Optional Worker tokens: install root-readable host-token and phone-token files beside the system data directory.'
    ;;
  enable-pam)
    [[ -S $base/pam.sock && -f $base/pam_sudoloco.so && ! -L $pam ]]
    grep -Eq '^auth[[:space:]]+include[[:space:]]+sudo_local' /etc/pam.d/sudo
    if [[ -f $pam ]] && grep -Fq pam_sudoloco "$pam"; then exit 1; fi
    tmp=$(mktemp /etc/pam.d/sudoloco.XXXXXX)
    trap 'rm -f "$tmp"' EXIT
    if [[ -f $pam ]]; then cat "$pam" >"$tmp"; fi
    printf '\n%s\n' "$line" >>"$tmp"
    chmod 644 "$tmp"
    mv "$tmp" "$pam"
    ;;
  disable-pam|uninstall)
    [[ ! -L $pam ]]
    if [[ -f $pam ]] && grep -Fxq "$line" "$pam"; then
      tmp=$(mktemp /etc/pam.d/sudoloco.XXXXXX)
      trap 'rm -f "$tmp"' EXIT
      awk -v line="$line" '$0 != line' "$pam" >"$tmp"
      chmod 644 "$tmp"
      mv "$tmp" "$pam"
    fi
    if [[ $1 == uninstall && -f $job ]]; then
      if [[ -f $pam ]] && grep -Fq pam_sudoloco "$pam"; then echo 'Review customized PAM entry first.'; exit 1; fi
      launchctl bootout system "$job"
      rm -f "$job" "$helper" "$base/owner" "$base/pam_sudoloco.so" "$base/loco"
      echo "Preserved private state under $base."
    fi
    ;;
  *) echo 'Use install PWA_HOST [--worker] [--migrate-identity], enable-pam, disable-pam, or uninstall. Re-running install upgrades binaries and preserves private state and identity.'; exit 64 ;;
esac
