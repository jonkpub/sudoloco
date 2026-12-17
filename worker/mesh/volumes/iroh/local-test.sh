#!/bin/bash
set -eu
cd "$(dirname "$0")"
"${WORKERD:-/tmp/slmesh/next/node_modules/.bin/workerd}" serve local.capnp &
pid=$!
trap 'kill $pid 2>/dev/null || true' EXIT
sleep 0.5
result=$(curl --fail -sS --max-time 15 http://127.0.0.1:18952/)
printf '%s\n' "$result"
test "$result" = '["hello","ack"]'
