#!/bin/sh
# OpenCode accepts only the bundled walkthrough instruction. Never evaluate
# visitor input or paste into a shell on the host.
set -eu
cd /home/user
printf '\033[1;36m%s\033[0m\n' '  SUDOLOCO   /   ALPINE'
uname -sr
printf '\n$ opencode\n\n'
echo 'Loading local setup provider...'
until test -s /tmp/prompt; do sleep .2; done
prompt=$(cat /tmp/prompt)
printf '\033[33m> %s\033[0m\n\n' "$prompt"
sleep 2
until test -f /tmp/oc-ready || test -f /tmp/invite; do sleep .2; done
if ! test -f /tmp/invite; then
  export OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_DEFAULT_PLUGINS=1
  export OPENCODE_MODELS_URL=http://127.0.0.1:8888
  printf 'OpenCode / offline walkthrough\n'
  timeout 160 opencode run --model local/setup "$prompt" > /tmp/op-out 2>/tmp/op-log &
  agent=$!
  elapsed=0
  while kill -0 "$agent" 2>/dev/null && ! test -s /tmp/invite; do
    printf '\rRunning setup... %ss' "$elapsed"
    sleep 1
    elapsed=$((elapsed + 1))
  done
  printf '\n'
  if ! test -f /tmp/invite; then echo 'OpenCode unavailable.'; touch /tmp/fallback; fi
fi
until test -f /tmp/invite; do sleep .2; done
sudo sudo-touchd --version
printf '\n\033[32mInstalled.\033[0m\n$ sudo sudo-touchd qr --json\n\niroh link ready.\nScan in SudoLoco to pair.\n'
exec sh -i
