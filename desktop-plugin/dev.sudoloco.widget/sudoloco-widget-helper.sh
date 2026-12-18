#!/usr/bin/env bash
set -euo pipefail

# Safe helper for dev.sudoloco.widget Omarchy bar widget.
# All actions, keys, values, paths, and URLs are strictly validated.
# Never interpolates untrusted values into shell commands.

umask 077
readonly STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/sudoloco"
readonly QR_PNG="$STATE_DIR/pair.png"
readonly LINK="$STATE_DIR/pair.url"

find_daemon_bin() {
  if [[ -x /usr/local/bin/loco ]]; then
    printf '%s\n' "/usr/local/bin/loco"
    return 0
  fi
  if command -v loco >/dev/null 2>&1; then
    command -v loco
    return 0
  fi
  return 1
}

validate_url() {
  local u="$1"
  if [[ ${#u} -lt 8 || ${#u} -gt 1024 ]]; then
    return 1
  fi
  local re='^https?://[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+$'
  if [[ "$u" =~ $re ]]; then
    return 0
  fi
  return 1
}

svc_active() {
  local unit="$1"
  local scope="${2:-system}"
  if [[ "$scope" == "user" ]]; then
    systemctl --user is-active --quiet "$unit" 2>/dev/null && printf 'true' || printf 'false'
  else
    systemctl is-active --quiet "$unit" 2>/dev/null && printf 'true' || printf 'false'
  fi
}

# Detect local Linux fingerprint reader availability and enrollment via fprintd / D-Bus.
# Prints two space-separated booleans: "<available> <enrolled>"
detect_fingerprint() {
  local user_name="${USER:-$(id -un)}"
  local fp_out=""
  if command -v fprintd-list >/dev/null 2>&1; then
    if fp_out="$(fprintd-list "$user_name" 2>/dev/null)"; then
      if [[ -n "$fp_out" ]] && ! grep -qiE 'no devices available|list_devices failed' <<<"$fp_out"; then
        if grep -qE '^[[:space:]]+-[[:space:]]+' <<<"$fp_out"; then
          printf 'true true\n'
          return 0
        fi
        printf 'true false\n'
        return 0
      fi
    fi
  elif command -v busctl >/dev/null 2>&1; then
    if busctl --system call net.reactivated.Fprint /net/reactivated/Fprint/Manager \
      net.reactivated.Fprint.Manager GetDefaultDevice >/dev/null 2>&1; then
      printf 'true false\n'
      return 0
    fi
  fi
  printf 'false false\n'
}

cmd_verify_fp() {
  if ! command -v fprintd-verify >/dev/null 2>&1; then
    jq -n '{verified: false, error: "fprintd-verify not installed"}'
    return 1
  fi
  local out=""
  if out="$(timeout 15 fprintd-verify 2>&1)" && grep -qi 'verify-match' <<<"$out"; then
    jq -n '{verified: true}'
    return 0
  fi
  jq -n '{verified: false, error: "Fingerprint verification did not match"}'
  return 1
}

find_pending_pair_file() {
  local d1="${SUDOLOCO_GUI_DIR:-/run/sudoloco/gui}"
  local d2="${SUDOLOCO_DATA_DIR:-/var/lib/sudoloco}"
  if [[ -r "$d1/pending_pair.json" ]]; then
    printf '%s\n' "$d1/pending_pair.json"
    return 0
  fi
  if [[ "$d2" != "$d1" && -r "$d2/pending_pair.json" ]]; then
    printf '%s\n' "$d2/pending_pair.json"
    return 0
  fi
  return 1
}

read_pending_pair() {
  local pfile="" parsed=""
  if pfile="$(find_pending_pair_file)"; then
    if parsed="$(jq -c 'select(type == "object" and (.peer_node_id | type == "string") and (.fingerprint | type == "string") and (.fingerprint | test("^[0-9a-fA-F]{16,128}$"))) | {peer_node_id, fingerprint}' "$pfile" 2>/dev/null)" && [[ -n "$parsed" ]]; then
      printf '%s\n' "$parsed"
      return 0
    fi
  fi
  printf 'null\n'
}

cmd_status() {
  local extra_note="${1:-}"

  local daemon_bin="" daemon_running agent_running fp_avail fp_enrolled
  local pam_wired wl_copy_available grim_available notify_send_available pending_pair
  daemon_running="$(svc_active sudoloco.service system)"
  agent_running="$(svc_active sudoloco-agent.service user)"
  read -r fp_avail fp_enrolled <<<"$(detect_fingerprint)"

  if grep -Eq '^[[:space:]]*auth[[:space:]]+.*(sudoloco-pam|pam_sudoloco\.so)' /etc/pam.d/sudo 2>/dev/null; then
    pam_wired="true"
  else
    pam_wired="false"
  fi
  if command -v wl-copy >/dev/null 2>&1 && [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
    wl_copy_available="true"
  else
    wl_copy_available="false"
  fi
  if command -v grim >/dev/null 2>&1; then
    grim_available="true"
  else
    grim_available="false"
  fi
  if command -v notify-send >/dev/null 2>&1; then
    notify_send_available="true"
  else
    notify_send_available="false"
  fi
  pending_pair="$(read_pending_pair)"

  if daemon_bin="$(find_daemon_bin)"; then
    local live_json
    if live_json="$("$daemon_bin" status --json 2>/dev/null)" && printf '%s' "$live_json" | jq -e 'type == "object" and (.initialized == true) and (.iroh_node_id != null or .host_id != null)' >/dev/null 2>&1; then
      printf '%s' "$live_json" | jq \
        --argjson daemon_running "$daemon_running" \
        --argjson agent_running "$agent_running" \
        --argjson fp_avail "$fp_avail" \
        --argjson fp_enrolled "$fp_enrolled" \
        --argjson pam_wired "$pam_wired" \
        --argjson wl_copy_available "$wl_copy_available" \
        --argjson grim_available "$grim_available" \
        --argjson notify_send_available "$notify_send_available" \
        --argjson pending_pair "$pending_pair" \
        --arg note "$extra_note" \
        '. + {
          demo_preview: false,
          armed: (.armed // (.disarmed | not)),
          forward_enabled: (.forward_enabled // .rules.forward_enabled // false),
          screenshot_mode: (
            if (.screenshot_mode // "") != "" then .screenshot_mode
            elif (.rules.screenshot_mode // "") == "ActiveWindow" or (.rules.screenshot_mode // "") == "active_window" then "window"
            elif (.rules.screenshot_mode // "") == "FullDisplay" or (.rules.screenshot_mode // "") == "full_display" then "display"
            elif (.rules.screenshot_mode // "") == "Off" or (.rules.screenshot_mode // "") == "off" then "off"
            else "window" end
          ),
          worker_mode: (if (.worker_url // "") != "" then "Worker URL" else "Direct P2P" end),
          paired_peers: [(.paired_peers // [])[] | . + {
            passkey_enrolled: (.passkey_enrolled // .webauthn_enrolled // false)
          }],
          daemon_running: $daemon_running,
          agent_running: $agent_running,
          fingerprint_available: $fp_avail,
          fingerprint_enrolled: $fp_enrolled,
          pam_wired: $pam_wired,
          wl_copy_available: $wl_copy_available,
          grim_available: $grim_available,
          notify_send_available: $notify_send_available,
          pending_pair: $pending_pair,
          permission_note: (if $note != "" then $note else (.permission_note // "") end)
        }'
      return 0
    fi

  fi
  jq -n \
    --argjson daemon_running "$daemon_running" \
    --argjson agent_running "$agent_running" \
    --argjson fp_avail "$fp_avail" \
    --argjson fp_enrolled "$fp_enrolled" \
    --argjson pam_wired "$pam_wired" \
    --argjson wl_copy_available "$wl_copy_available" \
    --argjson grim_available "$grim_available" \
    --argjson notify_send_available "$notify_send_available" \
    --argjson pending_pair "$pending_pair" \
    '{armed:false,forward_enabled:false,daemon_running:$daemon_running,agent_running:$agent_running,
      fingerprint_available:$fp_avail,fingerprint_enrolled:$fp_enrolled,
      pam_wired:$pam_wired,wl_copy_available:$wl_copy_available,
      grim_available:$grim_available,notify_send_available:$notify_send_available,
      pending_pair:$pending_pair,
      permission_note:"Status unavailable. Check the loco daemon and permissions."}'
}

cmd_qr() {
  mkdir -p "$STATE_DIR"
  chmod 700 "$STATE_DIR"
  local daemon_bin live_qr
  daemon_bin="$(find_daemon_bin)" || return 1
  live_qr="$("$daemon_bin" qr --json --png "$QR_PNG")" || return 1
  [[ -s "$QR_PNG" ]] || return 1
  chmod 600 "$QR_PNG"
  jq -r '.pairing_url // ""' <<<"$live_qr" > "$LINK"
  jq --arg qr_png "$QR_PNG" '{url:(.pairing_url // ""),qr_png:$qr_png}' <<<"$live_qr"
}

cmd_toggle() {
  local key="${1:-}"
  local value="${2:-}"


  case "$key" in
    armed|forward)
      case "$value" in
        true|false) ;;
        *)
          jq -n --arg err "Invalid boolean value" '{error: $err}'
          return 1
          ;;
      esac
      ;;
    screenshots)
      case "$value" in
        window|display|off) ;;
        *)
          jq -n --arg err "Invalid screenshot mode" '{error: $err}'
          return 1
          ;;
      esac
      ;;
    *)
      jq -n --arg err "Unsupported toggle key" '{error: $err}'
      return 1
      ;;
  esac

  local daemon_bin
  daemon_bin="$(find_daemon_bin)" || return 1
  "$daemon_bin" toggle "--${key}" "$value" >/dev/null || return 1
  cmd_status
}

cmd_copy_url() {
  local url
  IFS= read -r url < "$LINK" || return 1
  if ! validate_url "$url"; then
    jq -n '{copied: false, error: "Invalid pairing URL"}'
    return 1
  fi

  if ! command -v wl-copy >/dev/null 2>&1; then
    jq -n '{copied: false, error: "wl-copy not available"}'
    return 1
  fi

  printf '%s' "$url" | wl-copy
  jq -n '{copied: true}'
}

cmd_start_agent() {
  if ! command -v systemctl >/dev/null 2>&1; then
    jq -n '{error: "systemctl not available"}'
    return 1
  fi
  if ! systemctl --user daemon-reload >/dev/null 2>&1 || \
     ! systemctl --user enable --now sudoloco-agent.service >/dev/null 2>&1; then
    jq -n '{error: "Failed to start sudoloco-agent.service"}'
    return 1
  fi
  cmd_status
}

cmd_test_notify() {
  if ! command -v notify-send >/dev/null 2>&1; then
    jq -n '{sent: false, error: "notify-send not available"}'
    return 1
  fi
  if ! notify-send -a "SudoLoco" -u normal "SudoLoco Test Alert" "Your Linux -> iPhone notifications are live!"; then
    jq -n '{sent: false, error: "Failed to send test notification"}'
    return 1
  fi
  jq -n '{sent: true}'
}

cmd_pair_decision() {
  local decision="${1:-}"
  local fingerprint="${2:-}"
  local approved="false"

  case "$decision" in
    approve) approved="true" ;;
    deny) approved="false" ;;
    *)
      jq -n '{decided: false, error: "Invalid decision"}'
      return 1
      ;;
  esac

  local fp_re='^[0-9a-fA-F]{16,128}$'
  if [[ ! "$fingerprint" =~ $fp_re ]]; then
    jq -n '{decided: false, error: "Invalid pairing fingerprint"}'
    return 1
  fi

  local pfile="" pdir="" dec_path="" tmp_path=""
  if ! pfile="$(find_pending_pair_file)"; then
    jq -n '{decided: false, error: "No pending pairing request"}'
    return 1
  fi
  pdir="$(dirname "$pfile")"
  dec_path="$pdir/pending_pair_decision.json"
  tmp_path="$pdir/.pending_pair_decision.json.$$"

  jq -n --arg fingerprint "$fingerprint" --argjson approved "$approved" \
    '{fingerprint: $fingerprint, approved: $approved}' > "$tmp_path"
  chmod 600 "$tmp_path"
  mv -f "$tmp_path" "$dec_path"
  jq -n '{decided: true}'
}

main() {
  local action="${1:-status}"
  case "$action" in
    status)
      cmd_status
      ;;
    qr)
      cmd_qr
      ;;
    toggle)
      if [[ $# -ne 3 ]]; then
        jq -n '{error: "Usage: toggle <armed|forward|screenshots> <value>"}'
        exit 1
      fi
      cmd_toggle "$2" "$3"
      ;;
    copy-url)
      cmd_copy_url
      ;;
    verify-fp)
      cmd_verify_fp
      ;;
    start-agent)
      cmd_start_agent
      ;;
    test-notify)
      cmd_test_notify
      ;;
    pair-decision)
      if [[ $# -ne 3 ]]; then
        jq -n '{decided: false, error: "Usage: pair-decision <approve|deny> <fingerprint>"}'
        exit 1
      fi
      cmd_pair_decision "$2" "$3"
      ;;
    *)
      jq -n '{error: "Unknown action"}'
      exit 1
      ;;
  esac
}

main "$@"
