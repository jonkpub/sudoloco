#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

ICON_PATH="${ROOT_DIR}/assets/icons/master/sudoloco-icon-1024x1024.png"
IMG_DIR="${ROOT_DIR}/docs/images"
MEDIA_DIR="${ROOT_DIR}/docs/media"

HERO_OUT="${IMG_DIR}/showcase-hero.png"
MP4_OUT="${MEDIA_DIR}/sudoloco-launch.mp4"
GIF_OUT="${IMG_DIR}/demo-preview.gif"

for cmd in rsvg-convert ffmpeg python3; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "error: required tool '${cmd}' not found in PATH" >&2
    exit 1
  fi
done

for required in \
  "${ICON_PATH}" \
  "${IMG_DIR}/install_pwa.png" \
  "${IMG_DIR}/setup.png" \
  "${IMG_DIR}/feed.png" \
  "${IMG_DIR}/shell.png" \
  "${IMG_DIR}/live_peek.png" \
  "${IMG_DIR}/deadbolt.png" \
  "${IMG_DIR}/desktop-bar-widget.png"; do
  if [[ ! -f "${required}" ]]; then
    echo "error: missing required input '${required}'" >&2
    exit 1
  fi
done

mkdir -p "${IMG_DIR}" "${MEDIA_DIR}"
WORK_DIR="$(mktemp -d -t sudoloco-media-XXXXXX)"
trap 'rm -rf "${WORK_DIR}"' EXIT

echo "==> Generating SVG compositions in ${WORK_DIR}..."
python3 - "${ROOT_DIR}" "${WORK_DIR}" <<'PYEOF'
import base64
import html
import os
import sys

root_dir = sys.argv[1]
work_dir = sys.argv[2]

SANS = "'Adwaita Sans', 'Noto Sans', 'Liberation Sans', sans-serif"
MONO = "'JetBrainsMono Nerd Font', 'Adwaita Mono', 'Liberation Mono', monospace"

def b64_png(path: str) -> str:
    with open(path, "rb") as f:
        data = base64.b64encode(f.read()).decode("ascii")
    return f"data:image/png;base64,{data}"

ASSETS = {
    "icon": b64_png(os.path.join(root_dir, "assets/icons/master/sudoloco-icon-1024x1024.png")),
    "install_pwa": b64_png(os.path.join(root_dir, "docs/images/install_pwa.png")),
    "setup": b64_png(os.path.join(root_dir, "docs/images/setup.png")),
    "feed": b64_png(os.path.join(root_dir, "docs/images/feed.png")),
    "shell": b64_png(os.path.join(root_dir, "docs/images/shell.png")),
    "live_peek": b64_png(os.path.join(root_dir, "docs/images/live_peek.png")),
    "deadbolt": b64_png(os.path.join(root_dir, "docs/images/deadbolt.png")),
    "desktop_widget": b64_png(os.path.join(root_dir, "docs/images/desktop-bar-widget.png")),
}

def esc(text: str) -> str:
    return html.escape(text, quote=True)

def clipped_icon(cid: str, x: float, y: float, size: float, rx_ratio: float = 0.22, border: str = "#2a2d35") -> str:
    rx = size * rx_ratio
    # Slight zoom (2%) inside clip path trims the outer #323232 corner pixels of the master icon PNG.
    pad = size * 0.018
    return f"""
    <defs>
      <clipPath id="{cid}">
        <rect x="{x:.1f}" y="{y:.1f}" width="{size:.1f}" height="{size:.1f}" rx="{rx:.1f}" ry="{rx:.1f}"/>
      </clipPath>
    </defs>
    <g clip-path="url(#{cid})">
      <image href="{ASSETS['icon']}" x="{x - pad:.1f}" y="{y - pad:.1f}" width="{size + 2*pad:.1f}" height="{size + 2*pad:.1f}" preserveAspectRatio="xMidYMid slice"/>
    </g>
    <rect x="{x:.1f}" y="{y:.1f}" width="{size:.1f}" height="{size:.1f}" rx="{rx:.1f}" ry="{rx:.1f}" fill="none" stroke="{border}" stroke-width="1.5"/>
    """

def phone_frame(cid: str, asset_key: str, x: float, y: float, w: float, h: float, highlight: bool = False, caption: str = "") -> str:
    rx = max(20.0, w * 0.085)
    border = "#4a4333" if highlight else "#262626"
    outer_border = "#d8b263" if highlight else "#2e323b"
    outer_op = "0.55" if highlight else "0.45"
    shadow_pad = 10
    cap_svg = ""
    if caption:
        cap_svg = f"""
        <text x="{x + w/2:.1f}" y="{y + h + 32:.1f}" text-anchor="middle" font-family="{SANS}" font-size="18" font-weight="600" fill="#a1a1aa" letter-spacing="0.2">{esc(caption)}</text>
        """
    return f"""
    <defs>
      <clipPath id="{cid}">
        <rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx:.1f}" ry="{rx:.1f}"/>
      </clipPath>
    </defs>
    <rect x="{x - 4:.1f}" y="{y - 4:.1f}" width="{w + 8:.1f}" height="{h + 8:.1f}" rx="{rx + 4:.1f}" ry="{rx + 4:.1f}" fill="#050608" stroke="{outer_border}" stroke-opacity="{outer_op}" stroke-width="1.2"/>
    <g clip-path="url(#{cid})">
      <image href="{ASSETS[asset_key]}" x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" preserveAspectRatio="xMidYMid slice"/>
    </g>
    <rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx:.1f}" ry="{rx:.1f}" fill="none" stroke="{border}" stroke-width="2"/>
    {cap_svg}
    """

def pill(x: float, y: float, w: float, h: float, label: str, dot_color: str = "#22c55e", font: str = MONO, font_size: int = 17, bg: str = "#11141a", border: str = "#262a34", text_color: str = "#eceff4") -> str:
    cy = y + h / 2.0
    dot_x = x + 20
    text_x = x + 36 if dot_color else x + w / 2.0
    anchor = "start" if dot_color else "middle"
    dot_svg = f'<circle cx="{dot_x:.1f}" cy="{cy:.1f}" r="4.5" fill="{dot_color}"/>' if dot_color else ""
    return f"""
    <rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{h/2:.1f}" ry="{h/2:.1f}" fill="{bg}" stroke="{border}" stroke-width="1.2"/>
    {dot_svg}
    <text x="{text_x:.1f}" y="{cy + font_size * 0.35:.1f}" text-anchor="{anchor}" font-family="{font}" font-size="{font_size}" font-weight="600" fill="{text_color}">{esc(label)}</text>
    """

def base_canvas(w: int, h: int, glow_x: float = 0.72, glow_y: float = 0.48, extra_defs: str = "") -> str:
    grid_lines = []
    step = 64
    for gx in range(step, w, step):
        grid_lines.append(f'<line x1="{gx}" y1="20" x2="{gx}" y2="{h-20}" stroke="#12151b" stroke-width="1"/>')
    for gy in range(step, h, step):
        grid_lines.append(f'<line x1="20" y1="{gy}" x2="{w-20}" y2="{gy}" stroke="#12151b" stroke-width="1"/>')
    grid_str = "\n    ".join(grid_lines)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">
  <defs>
    <radialGradient id="bgGlow1" cx="{glow_x:.2f}" cy="{glow_y:.2f}" r="0.58">
      <stop offset="0%" stop-color="#d8b263" stop-opacity="0.13"/>
      <stop offset="55%" stop-color="#22c55e" stop-opacity="0.04"/>
      <stop offset="100%" stop-color="#07080a" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="bgGlow2" cx="0.18" cy="0.24" r="0.48">
      <stop offset="0%" stop-color="#60a5fa" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#07080a" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="frameClip">
      <rect x="20" y="20" width="{w-40}" height="{h-40}" rx="24" ry="24"/>
    </clipPath>
    {extra_defs}
  </defs>
  <rect width="{w}" height="{h}" fill="#07080a"/>
  <rect width="{w}" height="{h}" fill="url(#bgGlow1)"/>
  <rect width="{w}" height="{h}" fill="url(#bgGlow2)"/>
  <g clip-path="url(#frameClip)" opacity="0.65">
    {grid_str}
  </g>
  <rect x="20" y="20" width="{w-40}" height="{h-40}" rx="24" ry="24" fill="none" stroke="#1e222b" stroke-width="1.5"/>
"""

def slide_chrome(step_label: str) -> str:
    return f"""
  {clipped_icon("topIcon", 64, 48, 36, 0.22, "#2f333d")}
  <text x="114" y="73" font-family="{SANS}" font-size="23" font-weight="700" fill="#f3efe6" letter-spacing="-0.3">sudoloco</text>
  <rect x="1552" y="48" width="304" height="36" rx="18" fill="#101319" stroke="#232834" stroke-width="1.2"/>
  <text x="1704" y="71" text-anchor="middle" font-family="{MONO}" font-size="14" font-weight="600" fill="#d8b263" letter-spacing="0.8">{esc(step_label)}</text>
  <line x1="64" y1="104" x2="1856" y2="104" stroke="#181c24" stroke-width="1"/>
"""

def feature_card(x: float, y: float, w: float, h: float, title: str, lines: list[str], accent: str = "#d8b263") -> str:
    line_svgs = []
    ly = y + 76
    for ln in lines:
        line_svgs.append(f'<text x="{x + 30:.1f}" y="{ly:.1f}" font-family="{SANS}" font-size="21" fill="#a8b0bd">{esc(ln)}</text>')
        ly += 30
    return f"""
    <rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="18" fill="#0d1016" stroke="#222732" stroke-width="1.4"/>
    <rect x="{x:.1f}" y="{y + 22:.1f}" width="4" height="{h - 44:.1f}" rx="2" fill="{accent}"/>
    <text x="{x + 30:.1f}" y="{y + 44:.1f}" font-family="{SANS}" font-size="25" font-weight="700" fill="#f5f3ed">{esc(title)}</text>
    {''.join(line_svgs)}
    """

# ---------------------------------------------------------------------------
# 1. Showcase Hero Banner (1600x900)
# ---------------------------------------------------------------------------
hero = base_canvas(1600, 900, glow_x=0.74, glow_y=0.50)
hero += f"""
  {clipped_icon("heroIcon", 72, 92, 128, 0.22, "#353944")}
  <rect x="224" y="138" width="218" height="36" rx="18" fill="#12151c" stroke="#2a2f3a" stroke-width="1.2"/>
  <circle cx="244" cy="156" r="4.5" fill="#22c55e"/>
  <text x="259" y="162" font-family="{MONO}" font-size="14" font-weight="600" fill="#cbd5e1" letter-spacing="0.6">DIRECT IROH P2P</text>

  <text x="72" y="306" font-family="{SANS}" font-size="74" font-weight="800" fill="#f7f5ef" letter-spacing="-1.8">sudoloco</text>

  <text x="72" y="366" font-family="{SANS}" font-size="25" font-weight="500" fill="#b4bac5">Zero-trust remote sudo approvals,</text>
  <text x="72" y="402" font-family="{SANS}" font-size="25" font-weight="500" fill="#b4bac5">Live Peek, and Quick Shell over</text>
  <text x="72" y="438" font-family="{SANS}" font-size="25" font-weight="600" fill="#f3efe6">direct iroh P2P</text>

  <line x1="72" y1="484" x2="548" y2="484" stroke="#20242e" stroke-width="1.5"/>

  {pill(72, 522, 294, 46, "0.487 ms p50 iroh QUIC", "#22c55e", MONO, 15, "#0f1318", "#272c37")}
  {pill(380, 522, 236, 46, "47.4 us fail-fast", "#d8b263", MONO, 15, "#0f1318", "#272c37")}
  {pill(72, 584, 268, 46, "2-step QR + Face ID", "#60a5fa", MONO, 15, "#0f1318", "#272c37")}

  <text x="72" y="814" font-family="{MONO}" font-size="15" fill="#6b7280">Linux PAM · WebAuthn ES256 · Ghostty Quick Shell · Deadbolt Vault</text>

  <!-- Right/Center 3 Phones Side-by-Side (zero overlap) -->
  {phone_frame("heroShell", "shell", 640, 164, 264, 571, highlight=False, caption="Quick Shell")}
  {phone_frame("heroFeed", "feed", 926, 91, 332, 718, highlight=True, caption="Live Feed & Approvals")}
  {phone_frame("heroSetup", "setup", 1280, 164, 264, 571, highlight=False, caption="2-Step Pair & Face ID")}
</svg>
"""
with open(os.path.join(work_dir, "hero.svg"), "w") as f:
    f.write(hero)

# ---------------------------------------------------------------------------
# 2. Slide 1 — Intro (1920x1080)
# ---------------------------------------------------------------------------
s1 = base_canvas(1920, 1080, glow_x=0.50, glow_y=0.35)
s1 += f"""
  {clipped_icon("s1Icon", 840, 118, 240, 0.22, "#3a3e49")}
  <text x="960" y="454" text-anchor="middle" font-family="{SANS}" font-size="92" font-weight="800" fill="#f7f5ef" letter-spacing="-2.2">sudoloco</text>
  <text x="960" y="520" text-anchor="middle" font-family="{SANS}" font-size="38" font-weight="600" fill="#e2e6ee">Two-Plane Zero-Trust Sudo, Shell &amp; Desktop Control</text>
  <text x="960" y="576" text-anchor="middle" font-family="{MONO}" font-size="24" font-weight="600" fill="#d8b263">Direct iroh 1.7 QUIC P2P + Optional Cloudflare Edge History</text>

  <rect x="260" y="656" width="668" height="248" rx="20" fill="#0d1016" stroke="#242934" stroke-width="1.5"/>
  <circle cx="304" cy="706" r="6" fill="#22c55e"/>
  <text x="322" y="714" font-family="{MONO}" font-size="20" font-weight="700" fill="#4ade80" letter-spacing="0.6">PLANE 1 · DIRECT IROH P2P</text>
  <text x="300" y="766" font-family="{SANS}" font-size="26" font-weight="700" fill="#f3efe6">Sub-millisecond Signed Control Plane</text>
  <text x="300" y="808" font-family="{SANS}" font-size="22" fill="#9ca3af">Face ID sudo approvals (/auth/1), Ghostty PTY</text>
  <text x="300" y="842" font-family="{SANS}" font-size="22" fill="#9ca3af">shell (/stream/1), Live Peek &amp; Deadbolt (/vault/1)</text>
  <text x="300" y="878" font-family="{MONO}" font-size="16" fill="#6b7280">Zero cloud relay for secrets or screen frames</text>

  <rect x="992" y="656" width="668" height="248" rx="20" fill="#0d1016" stroke="#242934" stroke-width="1.5"/>
  <circle cx="1036" cy="706" r="6" fill="#d8b263"/>
  <text x="1054" y="714" font-family="{MONO}" font-size="20" font-weight="700" fill="#d8b263" letter-spacing="0.6">PLANE 2 · OPTIONAL EDGE HISTORY</text>
  <text x="1032" y="766" font-family="{SANS}" font-size="26" font-weight="700" fill="#f3efe6">Cloudflare Workers &amp; Durable Objects</text>
  <text x="1032" y="808" font-family="{SANS}" font-size="22" fill="#9ca3af">Web Push wake notifications, icon badges,</text>
  <text x="1032" y="842" font-family="{SANS}" font-size="22" fill="#9ca3af">and signed Ed25519 audit chain history</text>
  <text x="1032" y="878" font-family="{MONO}" font-size="16" fill="#6b7280">Optional — direct P2P runs standalone too</text>
</svg>
"""
with open(os.path.join(work_dir, "slide_1.svg"), "w") as f:
    f.write(s1)

# ---------------------------------------------------------------------------
# 3. Slide 2 — Two-Step Phone Pairing (1920x1080)
# ---------------------------------------------------------------------------
s2 = base_canvas(1920, 1080, glow_x=0.50, glow_y=0.55)
s2 += slide_chrome("02 / 07 · ONBOARDING")
s2 += f"""
  <text x="960" y="168" text-anchor="middle" font-family="{SANS}" font-size="50" font-weight="800" fill="#f7f5ef" letter-spacing="-1">Zero-Nonsense 2-Step Setup</text>
  <text x="960" y="210" text-anchor="middle" font-family="{SANS}" font-size="24" fill="#9ca3af">Pair direct iroh QUIC, WebAuthn ES256 Face ID, and Home Screen push badges</text>

  {phone_frame("s2Install", "install_pwa", 316, 250, 316, 684, highlight=False)}
  <rect x="264" y="958" width="420" height="52" rx="26" fill="#10131a" stroke="#292e3b" stroke-width="1.3"/>
  <text x="474" y="990" text-anchor="middle" font-family="{SANS}" font-size="20" font-weight="600" fill="#f3efe6">Scan 1: Install Home Screen PWA</text>

  <!-- Arrow + step summary between phones -->
  <rect x="706" y="476" width="508" height="196" rx="20" fill="#0d1016" stroke="#242936" stroke-width="1.4"/>
  <text x="960" y="528" text-anchor="middle" font-family="{MONO}" font-size="18" font-weight="700" fill="#d8b263">TWO SCANS · FULL BINDING</text>
  <line x1="766" y1="574" x2="1126" y2="574" stroke="#d8b263" stroke-width="4" stroke-linecap="round"/>
  <polyline points="1110,558 1134,574 1110,590" fill="none" stroke="#d8b263" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="960" y="624" text-anchor="middle" font-family="{SANS}" font-size="21" fill="#cbd5e1">1. Open Safari Share -> Add to Home Screen</text>
  <text x="960" y="654" text-anchor="middle" font-family="{SANS}" font-size="21" fill="#cbd5e1">2. Launch PWA &amp; scan terminal QR to bind</text>

  {phone_frame("s2Setup", "setup", 1288, 250, 316, 684, highlight=True)}
  <rect x="1178" y="958" width="536" height="52" rx="26" fill="#10131a" stroke="#4a4333" stroke-width="1.3"/>
  <text x="1446" y="990" text-anchor="middle" font-family="{SANS}" font-size="20" font-weight="600" fill="#f3efe6">Scan 2: Direct iroh + Face ID + Push Badges</text>
</svg>
"""
with open(os.path.join(work_dir, "slide_2.svg"), "w") as f:
    f.write(s2)

# ---------------------------------------------------------------------------
# 4. Slide 3 — Live Feed & Face ID Approvals (1920x1080)
# ---------------------------------------------------------------------------
s3 = base_canvas(1920, 1080, glow_x=0.68, glow_y=0.52)
s3 += slide_chrome("03 / 07 · APPROVALS & LIVE PEEK")
s3 += f"""
  <text x="88" y="168" font-family="{SANS}" font-size="48" font-weight="800" fill="#f7f5ef" letter-spacing="-1">Live Feed &amp; Face ID Approvals</text>
  <text x="88" y="208" font-family="{SANS}" font-size="23" fill="#9ca3af">Inspect command context, terminal screenshot, and live window before tapping Approve</text>

  {feature_card(88, 254, 740, 158, "WebAuthn ES256 Approvals", ["Hardware-bound Face ID passkeys locked inside your", "phone's Secure Enclave sign every /auth/1 decision."], "#22c55e")}
  {feature_card(88, 434, 740, 158, "Optional Deny Note", ["Reject a prompt and send a reason straight back to the", "waiting terminal session over the PAM hook."], "#ef4444")}
  {feature_card(88, 614, 740, 158, "Live Peek Window Stream", ["Watch real-time voxl H.264 active-window frames at 60 fps", "over direct iroh P2P — never routed via Cloudflare."], "#d8b263")}
  {feature_card(88, 794, 740, 158, "Skip-R2 Direct Captures", ["On-demand window screenshots stream straight from host", "to phone in sub-millisecond P2P transfers."], "#60a5fa")}

  {phone_frame("s3Feed", "feed", 912, 244, 342, 740, highlight=True, caption="Sudo Feed & Decision Card")}
  {phone_frame("s3Peek", "live_peek", 1324, 244, 342, 740, highlight=False, caption="Live Peek (voxl over iroh)")}
</svg>
"""
with open(os.path.join(work_dir, "slide_3.svg"), "w") as f:
    f.write(s3)

# ---------------------------------------------------------------------------
# 5. Slide 4 — Ghostty Quick Shell & Vault (1920x1080)
# ---------------------------------------------------------------------------
s4 = base_canvas(1920, 1080, glow_x=0.30, glow_y=0.52)
s4 += slide_chrome("04 / 07 · QUICK SHELL & VAULT")
s4 += f"""
  <text x="88" y="168" font-family="{SANS}" font-size="48" font-weight="800" fill="#f7f5ef" letter-spacing="-1">Ghostty Quick Shell &amp; Deadbolt Vault</text>
  <text x="88" y="208" font-family="{SANS}" font-size="23" fill="#9ca3af">Run commands in your host PTY or ephemeral unkernel, and unlock credentials with Face ID</text>

  {phone_frame("s4Shell", "shell", 104, 244, 342, 740, highlight=True, caption="Quick Shell (/stream/1)")}
  {phone_frame("s4Vault", "deadbolt", 500, 244, 342, 740, highlight=False, caption="Deadbolt Vault (/vault/1)")}

  {feature_card(924, 268, 908, 206, "Ghostty-Style Quick Shell (/stream/1)", ["Execute interactive commands directly inside the user session PTY", "over iroh QUIC with one-tap status, disk, and uptime chips."], "#22c55e")}
  {feature_card(924, 508, 908, 206, "Ephemeral unkernel Check", ["Switch target mode to edge-check · unkernel for isolated", "sandboxed verification without touching your host environment."], "#d8b263")}
  {feature_card(924, 748, 908, 206, "Isolated Deadbolt Vault (/vault/1)", ["Face ID-gated personal credential vault with 5-minute TTL", "auto-lock — secrets stay E2E over iroh and never touch Cloudflare."], "#60a5fa")}
</svg>
"""
with open(os.path.join(work_dir, "slide_4.svg"), "w") as f:
    f.write(s4)

# ---------------------------------------------------------------------------
# 6. Slide 5 — Desktop Top-Bar Widget (1920x1080)
# ---------------------------------------------------------------------------
s5 = base_canvas(1920, 1080, glow_x=0.25, glow_y=0.52)
s5 += slide_chrome("05 / 07 · DESKTOP INTEGRATION")
s5 += f"""
  <text x="88" y="168" font-family="{SANS}" font-size="48" font-weight="800" fill="#f7f5ef" letter-spacing="-1">Desktop Top-Bar Widget</text>
  <text x="88" y="208" font-family="{SANS}" font-size="23" fill="#9ca3af">First-class Omarchy / Quickshell bar popover for instant mesh visibility and QR pairing</text>

  <defs>
    <clipPath id="widgetClip">
      <rect x="132" y="246" width="460" height="740" rx="22" ry="22"/>
    </clipPath>
  </defs>
  <rect x="124" y="238" width="476" height="756" rx="26" fill="#050608" stroke="#3b3d46" stroke-width="1.5"/>
  <g clip-path="url(#widgetClip)">
    <image href="{ASSETS['desktop_widget']}" x="132" y="246" width="460" height="740" preserveAspectRatio="xMidYMid slice"/>
  </g>
  <rect x="132" y="246" width="460" height="740" rx="22" ry="22" fill="none" stroke="#2c303a" stroke-width="2"/>

  {feature_card(684, 268, 1148, 206, "Omarchy / Quickshell Bar Dropdown", ["Live Armed / Disarmed indicator right in your Hyprland top bar.", "Zero-latency popover panel matching your desktop theme."], "#22c55e")}
  {feature_card(684, 508, 1148, 206, "Live iroh Mesh & Paired Peers", ["Inspect local NodeID, direct P2P control-plane health, and every", "paired device passkey fingerprint at a glance."], "#d8b263")}
  {feature_card(684, 748, 1148, 206, "One-Click QR & Feature Toggles", ["Toggle Remote sudo, Notification Forwarding, and Screenshot mode", "(Window / Display / Off), or mint & copy a fresh Phone Setup QR."], "#60a5fa")}
</svg>
"""
with open(os.path.join(work_dir, "slide_5.svg"), "w") as f:
    f.write(s5)

# ---------------------------------------------------------------------------
# 7. Slide 6 — Real Measured Host Benchmarks (1920x1080)
# ---------------------------------------------------------------------------
rows = [
    ("Direct iroh QUIC cold handshake", "10.636 ms", "First-packet P2P session", "#d8b263"),
    ("Signed /auth/1 round-trip (N=30)", "0.487 ms p50", "0.671 ms p95", "#4ade80"),
    ("64 KiB screenshot transfer (N=20)", "0.586 ms p50", "106.65 MiB/s", "#4ade80"),
    ("Ed25519 audit sign + chain verify", "62.54 us p50", "15,753 ops/s", "#60a5fa"),
    ("Offline fail-fast PAM fallback", "47.42 us p50", "1,265,396x vs 60 s", "#d8b263"),
]
row_svgs = []
ry = 342
for idx, (metric, primary, detail, color) in enumerate(rows):
    bg = "#10141c" if idx % 2 == 0 else "#0c0f15"
    row_svgs.append(f"""
    <rect x="112" y="{ry}" width="1696" height="114" rx="14" fill="{bg}" stroke="#1c212c" stroke-width="1"/>
    <text x="152" y="{ry + 66}" font-family="{SANS}" font-size="27" font-weight="600" fill="#f3efe6">{esc(metric)}</text>
    <text x="890" y="{ry + 66}" font-family="{MONO}" font-size="30" font-weight="700" fill="{color}">{esc(primary)}</text>
    <text x="1280" y="{ry + 66}" font-family="{MONO}" font-size="25" font-weight="600" fill="#cbd5e1">{esc(detail)}</text>
    """)
    ry += 126

s6 = base_canvas(1920, 1080, glow_x=0.50, glow_y=0.45)
s6 += slide_chrome("06 / 07 · BENCHMARKS")
s6 += f"""
  <text x="88" y="168" font-family="{SANS}" font-size="48" font-weight="800" fill="#f7f5ef" letter-spacing="-1">Real Measured Host Benchmarks</text>
  <rect x="1420" y="132" width="412" height="44" rx="22" fill="#10141c" stroke="#293040" stroke-width="1.2"/>
  <circle cx="1444" cy="154" r="5" fill="#22c55e"/>
  <text x="1462" y="160" font-family="{MONO}" font-size="18" font-weight="600" fill="#d8b263">Apple M1 Pro Linux aarch64</text>

  <rect x="88" y="238" width="1744" height="772" rx="22" fill="#0a0c11" stroke="#242a36" stroke-width="1.5"/>
  <text x="152" y="302" font-family="{MONO}" font-size="17" font-weight="700" fill="#6b7280" letter-spacing="1.2">BENCHMARK</text>
  <text x="890" y="302" font-family="{MONO}" font-size="17" font-weight="700" fill="#6b7280" letter-spacing="1.2">MEASURED LATENCY</text>
  <text x="1280" y="302" font-family="{MONO}" font-size="17" font-weight="700" fill="#6b7280" letter-spacing="1.2">TAIL / THROUGHPUT</text>
  <line x1="112" y1="322" x2="1808" y2="322" stroke="#222733" stroke-width="1.5"/>
  {''.join(row_svgs)}
  <text x="960" y="992" text-anchor="middle" font-family="{MONO}" font-size="16" fill="#6b7280">Exact measured values from host benchmark runs — zero synthetic extrapolation</text>
</svg>
"""
with open(os.path.join(work_dir, "slide_6.svg"), "w") as f:
    f.write(s6)

# ---------------------------------------------------------------------------
# 8. Slide 7 — Built With & Get Started (1920x1080)
# ---------------------------------------------------------------------------
credits_row1 = ["iroh", "Rune", "PsychoScript", "Cloudflare Workers/DO", "Ghostty"]
credits_row2 = ["Rex", "voxl", "Spore/unkernel", "Omarchy/Hyprland", "Deadbolt"]

def credit_row_svg(items: list[str], y: float) -> str:
    widths = [max(170, len(it) * 16 + 70) for it in items]
    gap = 20
    total_w = sum(widths) + gap * (len(items) - 1)
    cx = (1920 - total_w) / 2.0
    out = []
    for it, w in zip(items, widths):
        out.append(pill(cx, y, w, 58, it, "", MONO, 20, "#10141c", "#293040", "#f3efe6"))
        cx += w + gap
    return "\n".join(out)

s7 = base_canvas(1920, 1080, glow_x=0.50, glow_y=0.45)
s7 += slide_chrome("07 / 07 · GET STARTED")
s7 += f"""
  {clipped_icon("s7Icon", 885, 134, 150, 0.22, "#3a3e49")}
  <text x="960" y="348" text-anchor="middle" font-family="{SANS}" font-size="52" font-weight="800" fill="#f7f5ef" letter-spacing="-1">Built With &amp; Get Started</text>
  <text x="960" y="392" text-anchor="middle" font-family="{SANS}" font-size="24" fill="#9ca3af">Powered by open P2P, Linux desktop, and zero-trust primitives</text>

  {credit_row_svg(credits_row1, 442)}
  {credit_row_svg(credits_row2, 522)}

  <rect x="330" y="644" width="1260" height="292" rx="24" fill="#0d1016" stroke="#303644" stroke-width="1.6"/>
  <text x="960" y="704" text-anchor="middle" font-family="{MONO}" font-size="20" font-weight="700" fill="#d8b263" letter-spacing="1.2">CLONE &amp; DEPLOY IN SECONDS</text>
  <text x="960" y="762" text-anchor="middle" font-family="{MONO}" font-size="36" font-weight="700" fill="#f7f5ef">github.com/jonkpub/sudoloco</text>

  <rect x="610" y="798" width="700" height="70" rx="14" fill="#07090d" stroke="#22c55e" stroke-opacity="0.5" stroke-width="1.5"/>
  <text x="960" y="844" text-anchor="middle" font-family="{MONO}" font-size="30" font-weight="700" fill="#4ade80">$ ./scripts/setup.sh</text>

  <text x="960" y="908" text-anchor="middle" font-family="{SANS}" font-size="20" fill="#9ca3af">Installs PAM hook, sudo-touchd daemon, Omarchy top-bar widget &amp; QR pairing</text>
</svg>
"""
with open(os.path.join(work_dir, "slide_7.svg"), "w") as f:
    f.write(s7)

print("SVGs generated successfully.")
PYEOF

echo "==> Rasterizing SVGs via rsvg-convert..."
rsvg-convert -w 1600 -h 900 -o "${HERO_OUT}" "${WORK_DIR}/hero.svg"
for i in 1 2 3 4 5 6 7; do
  rsvg-convert -w 1920 -h 1080 -o "${WORK_DIR}/slide_${i}.png" "${WORK_DIR}/slide_${i}.svg"
done

echo "==> Rendering 1080p30 launch video via ffmpeg (xfade transitions)..."
# 7 slides x 4.5s each with 0.5s xfade = 28.5s total
ffmpeg -y -hide_banner -loglevel warning \
  -loop 1 -t 4.5 -i "${WORK_DIR}/slide_1.png" \
  -loop 1 -t 4.5 -i "${WORK_DIR}/slide_2.png" \
  -loop 1 -t 4.5 -i "${WORK_DIR}/slide_3.png" \
  -loop 1 -t 4.5 -i "${WORK_DIR}/slide_4.png" \
  -loop 1 -t 4.5 -i "${WORK_DIR}/slide_5.png" \
  -loop 1 -t 4.5 -i "${WORK_DIR}/slide_6.png" \
  -loop 1 -t 4.5 -i "${WORK_DIR}/slide_7.png" \
  -filter_complex "\
    [0:v]fps=30,format=yuv420p,setsar=1[v0]; \
    [1:v]fps=30,format=yuv420p,setsar=1[v1]; \
    [2:v]fps=30,format=yuv420p,setsar=1[v2]; \
    [3:v]fps=30,format=yuv420p,setsar=1[v3]; \
    [4:v]fps=30,format=yuv420p,setsar=1[v4]; \
    [5:v]fps=30,format=yuv420p,setsar=1[v5]; \
    [6:v]fps=30,format=yuv420p,setsar=1[v6]; \
    [v0][v1]xfade=transition=fade:duration=0.5:offset=4.0[x1]; \
    [x1][v2]xfade=transition=slideright:duration=0.5:offset=8.0[x2]; \
    [x2][v3]xfade=transition=fade:duration=0.5:offset=12.0[x3]; \
    [x3][v4]xfade=transition=slideright:duration=0.5:offset=16.0[x4]; \
    [x4][v5]xfade=transition=fade:duration=0.5:offset=20.0[x5]; \
    [x5][v6]xfade=transition=fade:duration=0.5:offset=24.0,format=yuv420p[vout]" \
  -map "[vout]" \
  -c:v libx264 -preset slow -crf 19 -pix_fmt yuv420p -movflags +faststart \
  "${MP4_OUT}"

echo "==> Generating optimized README preview GIF via 2-pass palettegen/paletteuse..."
ffmpeg -y -hide_banner -loglevel warning \
  -i "${MP4_OUT}" \
  -vf "fps=6,scale=820:461:flags=lanczos,palettegen=max_colors=96:stats_mode=diff" \
  -update 1 "${WORK_DIR}/palette.png"

ffmpeg -y -hide_banner -loglevel warning \
  -i "${MP4_OUT}" -i "${WORK_DIR}/palette.png" \
  -lavfi "fps=6,scale=820:461:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=2:diff_mode=rectangle" \
  -loop 0 \
  "${GIF_OUT}"

echo "==> Done! Output sizes:"
ls -lh "${HERO_OUT}" "${GIF_OUT}" "${MP4_OUT}"
