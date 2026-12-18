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
  if [[ -x /usr/local/bin/sudo-touchd ]]; then
    printf '%s\n' "/usr/local/bin/sudo-touchd"
    return 0
  fi
  if command -v sudo-touchd >/dev/null 2>&1; then
    command -v sudo-touchd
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

cmd_status() {
  local extra_note="${1:-}"


  local daemon_bin="" daemon_running agent_running v1_active
  daemon_running="$(svc_active sudo-touchd system)"
  agent_running="$(svc_active sudo-touch-agent user)"
  v1_active="$(svc_active sudo-touch system)"

  if daemon_bin="$(find_daemon_bin)"; then
    local live_json
    if live_json="$("$daemon_bin" status --json 2>/dev/null)" && printf '%s' "$live_json" | jq -e 'type == "object" and (.initialized == true) and (.iroh_node_id != null or .host_id != null)' >/dev/null 2>&1; then
      printf '%s' "$live_json" | jq \
        --argjson daemon_running "$daemon_running" \
        --argjson agent_running "$agent_running" \
        --argjson v1_active "$v1_active" \
        --arg note "$extra_note" \
        '. + {
          demo_preview: false,
          armed: (.armed // (.disarmed | not)),
          forward_enabled: (.forward_enabled // .rules.forward_enabled // false),
          screenshot_mode: (
            if (.screenshot_mode // "") != "" then .screenshot_mode
            elif (.rules.screenshot_mode // "") == "ActiveWindow" then "window"
            elif (.rules.screenshot_mode // "") == "FullDisplay" then "display"
            elif (.rules.screenshot_mode // "") == "Off" then "off"
            else "window" end
          ),
          worker_mode: (if (.worker_url // "") != "" then "Worker URL" else "Direct P2P" end),
          paired_peers: [(.paired_peers // [])[] | . + {
            passkey_enrolled: (.passkey_enrolled // .webauthn_enrolled // false)
          }],
          daemon_running: $daemon_running,
          agent_running: $agent_running,
          v1_active: $v1_active,
          permission_note: (if $note != "" then $note else (.permission_note // "") end)
        }'
      return 0
    fi

  fi
  jq -n --argjson v1 "$v1_active" --argjson running "$daemon_running" \
    '{armed:false,forward_enabled:false,v1_active:$v1,daemon_running:$running,
      permission_note:"v2 status unavailable. Check the daemon and permissions."}'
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
    *)
      jq -n '{error: "Unknown action"}'
      exit 1
      ;;
  esac
}

main "$@"
