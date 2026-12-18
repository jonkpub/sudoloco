#!/bin/bash
# Fetch the released Blood runner into a project-local directory.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) arch=macos-arm64; digest=2cfd08071230621bafa378ed1acb76ba3ab447e278b018d27a03c17b3376507a ;;
  Linux-x86_64) arch=linux-x64; digest=e516ec7fc9d4675de8ebc45266118bdedaaf3a9a6165f8f57dcf52bb4039727b ;;
  *) echo 'Set CASKET to a native build of anomalyco/casket.' >&2; exit 1 ;;
esac
name="casket-0.1.0-$arch.tar.gz"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
curl -fsSL "https://github.com/anomalyco/casket/releases/download/v0.1.0/$name" -o "$name"
if command -v sha256sum >/dev/null; then
    echo "$digest  $name" | sha256sum -c -
else
    echo "$digest  $name" | shasum -a 256 -c -
fi
tar xzf "$name" casket
mkdir -p "$root/target/tools"
install -m 0755 casket "$root/target/tools/casket"
