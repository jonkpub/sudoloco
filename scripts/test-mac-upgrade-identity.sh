#!/bin/bash
# Exercise upgrade identity checks without touching a live macOS install.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../macos/upgrade-identity.sh
source "$root/macos/upgrade-identity.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf 501 >"$tmp/owner"
printf 'phone.example.org' >"$tmp/domain"

check_upgrade_identity "$tmp" 501 phone.example.org 0
if check_upgrade_identity "$tmp" 502 phone.example.org 0; then
  echo 'owner mismatch should fail' >&2
  exit 1
fi
if check_upgrade_identity "$tmp" 501 other.example.org 0; then
  echo 'domain mismatch should fail' >&2
  exit 1
fi
check_upgrade_identity "$tmp" 502 other.example.org 1
echo 'upgrade identity checks passed'
