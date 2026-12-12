#!/usr/bin/env bash
set -euo pipefail

# Safe helper for jon.sudoloco Omarchy bar widget.
# All actions, keys, values, paths, and URLs are strictly validated.
# Never interpolates untrusted values into shell commands.

readonly QR_PNG="/tmp/sudoloco-bar-qr.png"
readonly STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/sudoloco"
readonly WIDGET_STATE="$STATE_DIR/widget-state.json"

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

safe_hostname() {
  local h
  h="$(hostname -s 2>/dev/null || printf 'linux-host')"
  h="${h//[^a-zA-Z0-9._-]/}"
  if [[ -z "$h" ]]; then
    h="linux-host"
  fi
  printf '%s\n' "${h:0:64}"
}

stable_demo_node_id() {
  local seed
  if [[ -r /etc/machine-id ]]; then
    seed="$(cat /etc/machine-id 2>/dev/null || true):$(safe_hostname)"
  else
    seed="$(safe_hostname)"
  fi
  printf '%s' "$seed" | sha256sum | awk '{print $1}'
}

random_b64url_32() {
  head -c 32 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '='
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

read_env_worker_url() {
  local f line val
  for f in "${XDG_CONFIG_HOME:-$HOME/.config}/sudoloco/env" "/etc/sudo-touch/env"; do
    if [[ -r "$f" ]]; then
      line="$(grep -E '^SUDO_TOUCH_WORKER_URL=' "$f" 2>/dev/null | tail -n1 || true)"
      if [[ -n "$line" ]]; then
        val="${line#SUDO_TOUCH_WORKER_URL=}"
        val="${val%\"}"
        val="${val#\"}"
        val="${val%\'}"
        val="${val#\'}"
        if validate_url "$val"; then
          printf '%s\n' "$val"
          return 0
        fi
      fi
    fi
  done
  return 1
}

ensure_state_file() {
  mkdir -p "$STATE_DIR"
  chmod 700 "$STATE_DIR" 2>/dev/null || true
  if [[ ! -f "$WIDGET_STATE" ]] || ! jq -e . "$WIDGET_STATE" >/dev/null 2>&1; then
    local node_id host worker_url token pub_b64url url
    node_id="$(stable_demo_node_id)"
    host="$(safe_hostname)"
    worker_url="$(read_env_worker_url || printf '')"
    token="$(random_b64url_32)"
    pub_b64url="$(printf '%s' "pub:$node_id" | sha256sum | awk '{print $1}' | head -c 43)"
    if [[ -n "$worker_url" ]]; then
      url="${worker_url%/}/#/pair?node=${node_id}&pub=${pub_b64url}&token=${token}&rp=${host}"
    else
      url="https://sudoloco.workers.dev/#/pair?node=${node_id}&pub=${pub_b64url}&token=${token}&rp=${host}"
    fi
    local tmp
    tmp="$(mktemp "$STATE_DIR/widget-state.XXXXXX.json")"
    jq -n \
      --arg host "$host" \
      --arg node_id "$node_id" \
      --arg worker_url "$worker_url" \
      --arg pairing_url "$url" \
      --arg peer_node "$(printf '%s' "iphone:$node_id" | sha256sum | awk '{print $1}')" \
      '{
        hostname: $host,
        iroh_node_id: $node_id,
        worker_url: $worker_url,
        armed: true,
        forward_enabled: true,
        screenshot_mode: "window",
        pairing_url: $pairing_url,
        paired_peers: [
          {
            device_name: "Jon'\''s iPhone",
            peer_node_id: $peer_node,
            passkey_enrolled: true,
            online: true
          }
        ]
      }' > "$tmp"
    chmod 600 "$tmp" 2>/dev/null || true
    mv -f "$tmp" "$WIDGET_STATE"
  fi
}

generate_qr_png() {
  local payload="$1"
  if ! validate_url "$payload"; then
    return 1
  fi
  if ! command -v qrencode >/dev/null 2>&1; then
    return 1
  fi
  local tmp_png
  tmp_png="$(mktemp /tmp/sudoloco-bar-qr.XXXXXX.png)"
  if qrencode -s 6 -m 2 -o "$tmp_png" -- "$payload"; then
    chmod 644 "$tmp_png" 2>/dev/null || true
    mv -f "$tmp_png" "$QR_PNG"
    return 0
  fi
  rm -f "$tmp_png"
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
  ensure_state_file

  local daemon_bin="" daemon_running agent_running v1_active permission_note=""
  daemon_running="$(svc_active sudo-touchd system)"
  agent_running="$(svc_active sudo-touch-agent user)"
  v1_active="$(svc_active sudo-touch system)"

  if daemon_bin="$(find_daemon_bin)"; then
    local live_json cur_url=""
    if live_json="$("$daemon_bin" status --json 2>/dev/null)" && printf '%s' "$live_json" | jq -e 'type == "object" and (.initialized == true) and (.iroh_node_id != null or .host_id != null)' >/dev/null 2>&1; then
      if [[ ! -s "$QR_PNG" ]]; then
        local qr_init=""
        if qr_init="$("$daemon_bin" qr --json --png "$QR_PNG" 2>/dev/null)"; then
          cur_url="$(printf '%s' "$qr_init" | jq -r '.pairing_url // .qr_payload // empty' 2>/dev/null || true)"
        fi
      fi
      printf '%s' "$live_json" | jq \
        --argjson daemon_running "$daemon_running" \
        --argjson agent_running "$agent_running" \
        --argjson v1_active "$v1_active" \
        --arg qr_png "$QR_PNG" \
        --arg cur_url "$cur_url" \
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
          pairing_url: (if ($cur_url != "") then $cur_url else (.pairing_url // "") end),
          qr_png: (if (.qr_png // "") != "" then .qr_png else $qr_png end),
          permission_note: (if $note != "" then $note else (.permission_note // "") end)
        }'
      return 0
    fi

    # Check if /var/lib/sudo-touch/state.json is root-owned 0600 or daemon status failed permission check
    local plain_out=""
    plain_out="$("$daemon_bin" status 2>&1 || true)"
    if [[ "$plain_out" == *"Permission denied"* || "$plain_out" == *"permission denied"* ]] || [[ -d /var/lib/sudo-touch && ! -r /var/lib/sudo-touch/state.json ]]; then
      permission_note="Run sudo sudo-touchd pair or add polkit/group rule"
    fi
  else
    # Even without sudo-touchd in PATH yet, check if root-owned /var/lib/sudo-touch exists
    if [[ -e /var/lib/sudo-touch && ! -r /var/lib/sudo-touch ]]; then
      permission_note="Run sudo sudo-touchd pair or add polkit/group rule"
    fi
  fi

  if [[ -n "$extra_note" ]]; then
    permission_note="$extra_note"
  fi

  local stored_url
  stored_url="$(jq -r '.pairing_url // empty' "$WIDGET_STATE")"
  if [[ -z "$stored_url" ]] || ! validate_url "$stored_url"; then
    local node_id host token pub_b64url
    node_id="$(stable_demo_node_id)"
    host="$(safe_hostname)"
    token="$(random_b64url_32)"
    pub_b64url="$(printf '%s' "pub:$node_id" | sha256sum | awk '{print $1}' | head -c 43)"
    stored_url="https://sudoloco.workers.dev/#/pair?node=${node_id}&pub=${pub_b64url}&token=${token}&rp=${host}"
  fi

  if [[ ! -s "$QR_PNG" ]]; then
    generate_qr_png "$stored_url" || true
  fi

  jq \
    --argjson daemon_running "$daemon_running" \
    --argjson agent_running "$agent_running" \
    --argjson v1_active "$v1_active" \
    --arg qr_png "$QR_PNG" \
    --arg permission_note "$permission_note" \
    --arg pairing_url "$stored_url" \
    '. + {
      demo_preview: true,
      daemon_running: $daemon_running,
      agent_running: $agent_running,
      v1_active: $v1_active,
      worker_mode: (if (.worker_url // "") != "" then "Worker URL" else "Direct P2P" end),
      pairing_url: $pairing_url,
      qr_png: $qr_png,
      permission_note: $permission_note
    }' "$WIDGET_STATE"
}

cmd_qr() {
  ensure_state_file
  local daemon_bin=""
  if daemon_bin="$(find_daemon_bin)"; then
    local live_qr live_url live_png
    if live_qr="$("$daemon_bin" qr --json --png "$QR_PNG" 2>/dev/null)" && printf '%s' "$live_qr" | jq -e 'type == "object" and ((.pairing_url // .url // .qr_payload) != null)' >/dev/null 2>&1; then
      live_url="$(printf '%s' "$live_qr" | jq -r '.pairing_url // .url // .qr_payload // empty')"
      live_png="$(printf '%s' "$live_qr" | jq -r '.png_path // .qr_png // empty')"
      [[ -z "$live_png" ]] && live_png="$QR_PNG"
      if [[ -n "$live_url" ]]; then
        if [[ ! -s "$live_png" ]]; then
          generate_qr_png "$live_url" || true
        fi
        printf '%s' "$live_qr" | jq \
          --arg url "$live_url" \
          --arg qr_png "$live_png" \
          '{
            url: $url,
            qr_png: $qr_png,
            host: (.hostname // .host // "host"),
            node_id: (.iroh_node_id // .node_id // ""),
            pairing_json: .pairing_json
          }'
        return 0
      fi
    fi
  fi

  local host node_id worker_url token pub_b64url url rp_id
  host="$(jq -r '.hostname // empty' "$WIDGET_STATE")"
  [[ -z "$host" ]] && host="$(safe_hostname)"
  node_id="$(jq -r '.iroh_node_id // empty' "$WIDGET_STATE")"
  [[ -z "$node_id" ]] && node_id="$(stable_demo_node_id)"
  worker_url="$(jq -r '.worker_url // empty' "$WIDGET_STATE")"
  token="$(random_b64url_32)"
  pub_b64url="$(printf '%s' "pub:$node_id" | sha256sum | awk '{print $1}' | head -c 43)"

  if [[ -n "$worker_url" ]] && validate_url "$worker_url"; then
    rp_id="${worker_url#https://}"
    rp_id="${rp_id#http://}"
    rp_id="${rp_id%%/*}"
    url="${worker_url%/}/#/pair?node=${node_id}&pub=${pub_b64url}&token=${token}&rp=${rp_id}"
  else
    url="https://sudoloco.workers.dev/#/pair?node=${node_id}&pub=${pub_b64url}&token=${token}&rp=sudoloco.workers.dev"
  fi

  generate_qr_png "$url"

  local tmp
  tmp="$(mktemp "$STATE_DIR/widget-state.XXXXXX.json")"
  jq --arg url "$url" '.pairing_url = $url' "$WIDGET_STATE" > "$tmp"
  chmod 600 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$WIDGET_STATE"

  jq -n \
    --arg url "$url" \
    --arg qr_png "$QR_PNG" \
    --arg host "$host" \
    --arg node_id "$node_id" \
    '{url: $url, qr_png: $qr_png, host: $host, node_id: $node_id}'
}

cmd_toggle() {
  local key="${1:-}"
  local value="${2:-}"
  ensure_state_file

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

  local daemon_bin="" note=""
  if daemon_bin="$(find_daemon_bin)"; then
    local out=""
    if ! out="$("$daemon_bin" toggle "--${key}" "$value" 2>&1)"; then
      if [[ "$out" == *"Permission denied"* || "$out" == *"permission denied"* ]]; then
        note="Run sudo sudo-touchd pair or add polkit/group rule"
      fi
    fi
  fi

  local tmp
  tmp="$(mktemp "$STATE_DIR/widget-state.XXXXXX.json")"
  case "$key" in
    armed)
      jq --argjson val "$value" '.armed = $val' "$WIDGET_STATE" > "$tmp"
      ;;
    forward)
      jq --argjson val "$value" '.forward_enabled = $val' "$WIDGET_STATE" > "$tmp"
      ;;
    screenshots)
      jq --arg val "$value" '.screenshot_mode = $val' "$WIDGET_STATE" > "$tmp"
      ;;
  esac
  chmod 600 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$WIDGET_STATE"

  cmd_status "$note"
}

cmd_copy_url() {
  local url="${1:-}"
  if [[ -z "$url" || "$url" == "-" ]]; then
    IFS= read -r -n 1025 url || true
  fi
  url="${url//$'\r'/}"
  url="${url//$'\n'/}"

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
      cmd_copy_url "${2:-}"
      ;;
    *)
      jq -n '{error: "Unknown action"}'
      exit 1
      ;;
  esac
}

main "$@"
