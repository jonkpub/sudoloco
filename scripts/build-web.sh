#!/usr/bin/env bash
# SudoLoco web build: compile `crates/app` for wasm32-unknown-unknown, run
# wasm-bindgen (pinned 0.2.130 to match the CLI) into dist/web/, and copy the
# PWA shell (index.html, manifest, service worker, icons, JS bridge).
#
# Usage: scripts/build-web.sh [--alpha] [--dev] [--out DIR] [--opt] [--serve]
#
#   --alpha  direct sudo only, writes a fresh dist/alpha-web/ or empty --out
#   --dev    fast debug-profile build (bigger wasm; never ship it)
#   --opt    additionally run wasm-opt -Oz when installed
#   --serve  start a local HTTPS-less dev server afterwards (localhost only)
#
# Verified by this build: iroh 1.7 (tls-ring) + rune + rune-kit compile
# together on wasm32-unknown-unknown with wasm-bindgen 0.2.130 — no getrandom
# conflict (protocol's getrandom 0.2 `js` and iroh's 0.4 `wasm_js` are separate
# major versions that coexist).

set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
package=sudoloco-app
out=""
alpha=false
dev=false
opt=false
serve=false

while (($#)); do
    case "$1" in
        --alpha) alpha=true; shift ;;
        --dev) dev=true; shift ;;
        --out) out=${2:?--out needs a directory}; shift 2 ;;
        --opt) opt=true; shift ;;
        --serve) serve=true; shift ;;
        -h|--help) grep '^#' "$0" | sed 's/^# \{0,2\}//'; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
done

if $alpha; then
    out=${out:-"$root/dist/alpha-web"}
    if $serve || [[ ${SUDOLOCO_DESIGN_LAB:-0} == 1 || ${RUSTFLAGS:-} == *site_preview* ]]; then
        echo "alpha requires standalone HTTPS hosting without --serve, design-lab or site_preview" >&2
        exit 2
    fi
    if [[ -e "$out" ]] && [[ -n $(ls -A "$out") ]]; then
        echo "use an empty --out directory to keep the alpha bundle isolated" >&2
        exit 2
    fi
else
    out=${out:-"$root/dist/web"}
fi

# The toolchain's own cargo: a cargo wrapper on PATH may build elsewhere and
# leave no local wasm. Set CARGO to choose a cargo binary.
cargo=${CARGO:-$(rustup which cargo 2>/dev/null || command -v cargo)}
if [[ -z ${RUSTUP_TOOLCHAIN:-} ]] && toolchain=$(rustup show active-toolchain 2>/dev/null); then
    export RUSTUP_TOOLCHAIN=${toolchain%% *}
fi

# wasm32-unknown-unknown must be installed.
if ! rustup target list --installed 2>/dev/null | grep -q '^wasm32-unknown-unknown$'; then
    echo "missing target: rustup target add wasm32-unknown-unknown" >&2
    exit 2
fi

# wasm-bindgen-cli must match the pinned wasm-bindgen exactly.
bindgen_version=$(python3 -c 'import sys,tomllib; print(next(p["version"] for p in tomllib.load(open(sys.argv[1],"rb"))["package"] if p["name"]=="wasm-bindgen"))' "$root/Cargo.lock")
if ! command -v wasm-bindgen >/dev/null || [[ $(wasm-bindgen --version) != "wasm-bindgen $bindgen_version" ]]; then
    echo "Install the matching CLI: cargo install wasm-bindgen-cli --version $bindgen_version --locked" >&2
    exit 2
fi

# Apple ar/ranlib can silently discard wasm objects from ring's archive.
# Keep native builds on Xcode and respect explicit cross-tool overrides.
if [[ $(uname -s) == Darwin && -z ${AR_wasm32_unknown_unknown:-} && -z ${TARGET_AR:-} ]]; then
    llvm_ar=$(command -v llvm-ar || true)
    if [[ -z $llvm_ar ]] && command -v brew >/dev/null; then
        llvm_ar="$(brew --prefix llvm)/bin/llvm-ar"
    fi
    if [[ ! -x $llvm_ar ]]; then
        echo 'Install LLVM with brew install llvm or set AR_wasm32_unknown_unknown to llvm-ar.' >&2
        exit 2
    fi
    export AR_wasm32_unknown_unknown="$llvm_ar"
    if [[ -z ${CC_wasm32_unknown_unknown:-} && -z ${TARGET_CC:-} && -x $(dirname "$llvm_ar")/clang ]]; then
        export CC_wasm32_unknown_unknown="$(dirname "$llvm_ar")/clang"
    fi
fi

profile=release
build=(--release)
if $dev; then
    profile=web-dev
    build=(--profile web-dev --config 'profile.web-dev.inherits="dev"' --config 'profile.web-dev.debug=0'
        --config 'profile.web-dev.package."*".opt-level=1')
    opt=false
else
    # Size-oriented release defaults; override any with CARGO_PROFILE_RELEASE_*.
    export CARGO_PROFILE_RELEASE_OPT_LEVEL=${CARGO_PROFILE_RELEASE_OPT_LEVEL:-s} \
        CARGO_PROFILE_RELEASE_LTO=${CARGO_PROFILE_RELEASE_LTO:-thin} CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 \
        CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=debuginfo
    # Keep the builder's home folder out of panic messages in a public wasm.
    export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/home --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
fi

artifact="${CARGO_TARGET_DIR:-$root/target}/wasm32-unknown-unknown/$profile/sudoloco_app.wasm"

echo "building $package for wasm32-unknown-unknown ($profile)…"
if [[ ${SUDOLOCO_DESIGN_LAB:-0} == 1 ]]; then build+=(--features design-lab); fi
if $alpha; then build+=(--features alpha --locked); fi
"$cargo" build -p "$package" --lib --target wasm32-unknown-unknown "${build[@]}"
if [[ ! -f $artifact ]]; then
    echo "cargo finished but $artifact is missing. If cargo ran on another machine, set CARGO to a local cargo binary." >&2
    exit 1
fi

# Stage into .next and rename into place so a page loading mid-build never mixes
# two builds' app.js and app_bg.wasm.
next="$out/.next"
rm -rf "$next"
mkdir -p "$out" "$next"

bindgen=(--target web --out-dir "$next" --out-name app)
if $alpha; then bindgen+=(--no-typescript); fi
$dev || bindgen+=(--remove-name-section)
wasm-bindgen "${bindgen[@]}" "$artifact"

if $opt; then
    if command -v wasm-opt >/dev/null; then
        wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
            "$next/app_bg.wasm" -o "$next/app_bg.opt.wasm"
        mv "$next/app_bg.opt.wasm" "$next/app_bg.wasm"
    else
        echo "wasm-opt not installed; skipping --opt" >&2
    fi
fi

# The PWA shell.
cp "$root/crates/app/web/index.html" \
   "$root/crates/app/web/manifest.webmanifest" \
   "$root/crates/app/web/favicon.ico" \
   "$root/crates/app/web/favicon-16x16.png" \
   "$root/crates/app/web/favicon-32x32.png" \
   "$root/crates/app/web/favicon-48x48.png" \
   "$root/crates/app/web/icon-192x192.png" \
   "$root/crates/app/web/icon-512x512.png" \
   "$root/crates/app/web/icon-512x512-maskable.png" \
   "$root/crates/app/web/apple-touch-icon.png" \
   "$root/crates/app/web/apple-touch-icon-120x120.png" \
   "$root/crates/app/web/apple-touch-icon-152x152.png" \
   "$root/crates/app/web/apple-touch-icon-167x167.png" \
   "$root/crates/app/web/apple-touch-icon-180x180.png" \
   "$root/crates/app/web/bridge.js" \
   "$root/crates/app/web/jsQR.js" \
   "$root/crates/app/web/jsQR.LICENSE" \
   "$next/"

if $alpha; then
    cp "$root/crates/app/web/sw-alpha.js" "$next/sw.js"
    python3 "$root/scripts/stage-alpha-web.py" "$next"
else
    cp "$root/crates/app/web/sw.js" \
       "$root/crates/app/web/signaling-client.mjs" \
       "$root/crates/app/web/signaling-presence.mjs" \
       "$next/"
fi

# Cache the matching wasm-bindgen snippets and rotate the shell as a unit.
python3 - "$next" "$alpha" <<'PYWEB'
from pathlib import Path
from hashlib import sha256
import sys
root = Path(sys.argv[1])
digest = sha256()
for path in sorted(root.rglob('*')):
    if path.is_file():
        digest.update(path.relative_to(root).as_posix().encode())
        digest.update(path.read_bytes())
sw = root / 'sw.js'
if sys.argv[2] == 'true':
    sw.write_text(sw.read_text().replace('sudoloco-alpha-v0.2.2', 'sudoloco-alpha-' + digest.hexdigest()[:16]))
else:
    snippets = sorted('./' + path.relative_to(root).as_posix() for path in (root/'snippets').rglob('*.js'))
    sw.write_text(sw.read_text().replace('sudoloco-v0.2.2', 'sudoloco-' + digest.hexdigest()[:16])
                  .replace('const SHELL = [', 'const SHELL = [' + ','.join(map(repr, snippets)) + (',' if snippets else '')))
PYWEB

for entry in "$next"/*; do
    if [[ -d $entry ]]; then rm -rf "${out:?}/$(basename "$entry")"; fi
    mv -f "$entry" "$out/"
done
rmdir "$next"

$dev || python3 -c 'import gzip,pathlib,sys; p=pathlib.Path(sys.argv[1]); b=p.read_bytes(); print(f"{p.name}: {len(b):,} bytes raw, {len(gzip.compress(b,mtime=0)):,} bytes gzip")' "$out/app_bg.wasm"
echo "PWA written to $out (serve it over HTTPS, or localhost for development)"

if $serve; then
    echo "serving http://localhost:8000 — WebGPU needs localhost or HTTPS"
    exec python3 -m http.server 8000 --bind 127.0.0.1 -d "$out"
fi