#!/bin/bash
# Build only. The local cf 0.15 CLI expects v0 while Wrangler emits v1.
set -eu
cd "$(dirname "$0")"
if ! cf deploy --dry-run; then
  test -d .cloudflare/output/v1/workers/default/bundle
  if [ -L .cloudflare/output/v0 ]; then unlink .cloudflare/output/v0; fi
  mkdir -p .cloudflare/output/v0
  cp -R .cloudflare/output/v1/workers .cloudflare/output/v0/
  echo '{"buildContext":{"isPreview":false}}' >.cloudflare/output/v0/config.json
fi
cf deploy --prebuilt --dry-run
