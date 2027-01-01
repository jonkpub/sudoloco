#!/usr/bin/env bash
# Rebuild one alpha target twice. Use a clean, disposable toolchain. This
# command never installs a helper, writes PAM files or publishes artifacts.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 1 || ( $1 != linux && $1 != web && $1 != macos ) ]]; then
    echo "usage: $0 {linux|web|macos}" >&2
    exit 2
fi
platform='Linux x86_64'
if [[ $1 == macos ]]; then platform='Darwin arm64'; fi
if [[ $EUID == 0 || $(uname -sm) != "$platform" ]]; then
    echo "Use an unprivileged account on $platform." >&2
    exit 2
fi
case "$1" in
    linux)
        [[ -x target/tools/casket && ! -L target/tools/casket ]] || { echo 'Prepare the pinned Casket runner first.' >&2; exit 1; }
        # Unpacked Linux x64 executable from the verified 0.1.0 archive.
        echo '6eba43b51f9a4672dccaeafed743cdc5896b88e4f38ea476d62749dfcb6f9953  target/tools/casket' | sha256sum --check -
        export CASKET="$PWD/target/tools/casket" PROFILE=release DEADBOLT=0
        ;;
    macos)
        sw_vers -productVersion
        clang --version
        ;;
    web)
        wasm-bindgen --version
        node --version
        ;;
esac
export CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0 TZ=UTC
git diff --quiet --exit-code HEAD -- || { echo "Start from a clean revision." >&2; exit 1; }
untracked=$(git ls-files --others -- crates macos)
if [[ -n $untracked ]]; then
    echo 'Use a fresh checkout without extra or ignored crate or Mac inputs.' >&2
    exit 1
fi
git rev-parse --verify HEAD
rustc -Vv
cargo --version
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
# Hosted Jammy runners can create user namespaces, but their glibc predates
# Casket's GLIBC_2.36 requirement. Run only Casket with the verified Noble
# loader. No package installation, change to host policy or fallback build.
if [[ $1 == linux && -n ${CASKET_LIBC_DEB:-} ]]; then
    digest=d8a19cfaa7f524f8027ba84763c984c2ca1667cc73f22c8bf9b9f8160e1019b6
    cp -- "$CASKET_LIBC_DEB" "$tmp/libc.deb"
    (cd "$tmp" && echo "$digest  libc.deb" | sha256sum --check -)
    dpkg-deb -x "$tmp/libc.deb" "$tmp/runtime"
    # Casket re-executes its own path to start the helper. Both processes
    # must see the same loader. Relocate a temporary copy, keeping the
    # pinned executable and the host toolchain untouched.
    lib="$tmp/runtime/usr/lib/x86_64-linux-gnu"
    patchelf --set-interpreter "$lib/ld-linux-x86-64.so.2" --set-rpath "$lib" \
        --output "$tmp/casket" "$CASKET"
    chmod 700 "$tmp/casket"
    [[ $(patchelf --print-interpreter "$tmp/casket") == "$lib/ld-linux-x86-64.so.2" ]] || exit 1
    [[ $(patchelf --print-rpath "$tmp/casket") == "$lib" ]] || exit 1
    for section in .text .rodata; do
        objcopy -O binary --only-section="$section" "$CASKET" "$tmp/original"
        objcopy -O binary --only-section="$section" "$tmp/casket" "$tmp/relocated"
        [[ -s $tmp/original ]] || exit 1
        cmp "$tmp/original" "$tmp/relocated"
    done
    export CASKET="$tmp/casket"
    echo 'Casket: verified loader, runtime search path, code and read-only data.'
fi
for n in a b; do
    if [[ $1 == linux ]]; then
        python3 scripts/casket-build.py "$tmp/$n" --alpha
        root="$tmp/$n/host"
        python3 scripts/check-alpha-host.py "$root"
    elif [[ $1 == macos ]]; then
        root="$tmp/$n"
        CARGO_TARGET_DIR="$tmp/target-$n" bash scripts/build-alpha-mac.sh "$root"
        if [[ $n == a ]]; then
            CARGO_PROFILE_DEV_DEBUG=0 python3 scripts/check-alpha-host.py "$root" --check-phone
        fi
    else
        root="$tmp/$n"
        CARGO_TARGET_DIR="$tmp/target-$n" RUSTFLAGS="--remap-path-prefix=$tmp/target-$n=/build" \
            scripts/build-web.sh --alpha --out "$root"
        node scripts/check-alpha-web.mjs "$root"
    fi
    python3 - "$root" "$tmp" > "$tmp/$n.sha256" <<'PY'
import hashlib, os, pathlib, sys
root = pathlib.Path(sys.argv[1])
# Reject literal build paths without copying them or binary data into CI
# logs. The final review still needs to inspect the exact release files.
prefixes = [os.fsencode(str(p) + '/') for p in (pathlib.Path.home(), pathlib.Path.cwd(),
            pathlib.Path(sys.argv[2]).resolve()) if p.parent != p]
if root.is_symlink() or not root.is_dir():
    sys.exit("missing output directory")
count = 0
for entry in sorted(root.rglob("*")):
    if entry.is_symlink() or not (entry.is_file() or entry.is_dir()):
        sys.exit("unexpected file type")
    if entry.is_dir():
        continue
    name = entry.relative_to(root).as_posix()
    if any(not c.isascii() or not (c.isalnum() or c in "._/-") for c in name):
        sys.exit("unexpected file name")
    data = entry.read_bytes()
    if any(prefix in data for prefix in prefixes):
        sys.exit("unexpected builder path in release files")
    print(hashlib.sha256(data).hexdigest(), name, sep="  ")
    count += 1
if not count:
    sys.exit("empty output directory")
PY
done
if ! cmp -s "$tmp/a.sha256" "$tmp/b.sha256"; then
    echo "alpha $1: file lists or build bytes differ" >&2
    exit 1
fi
cat "$tmp/a.sha256"
manifest=$(python3 -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$tmp/a.sha256")
echo "alpha $1: tree $(git rev-parse --verify 'HEAD^{tree}'), manifest $manifest"
echo "alpha $1: two fresh builds have matching files and SHA-256 digests"
