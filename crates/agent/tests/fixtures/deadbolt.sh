#!/bin/sh
# Synthetic process for the catalog test. Never read settings or run a real CLI.
vault=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
item=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
if [ "$1" = mcp ]; then
    read -r frame || exit 1
    case "$frame" in
      *deadbolt_status*) body='{"state":"unlocked"}';;
      *deadbolt_list_vaults*) body='{"vaults":[{"id":"'"$vault"'","name":"Personal","member":true,"default":true}]}';;
      *deadbolt_list_items*) body='{"items":[{"id":"'"$item"'","title":"Test","kind":"login","favorite":true,"tags":[],"password":"discard-me"}],"truncated":true}';;
      *deadbolt_health_summary*) body='{"counts":{"weak":1,"risk_items":1,"reused":0},"items":["discard-me"]}';;
      *) exit 1;;
    esac
    printf '{"id":1,"result":{"structuredContent":%s}}\n' "$body"
elif [ "$#" = 6 ] && [ "$*" = "--vault $vault get $item --field username" ]; then
    echo fixture-user
elif [ "$#" = 4 ] && [ "$*" = "--vault $vault code $item" ]; then
    echo 123456
else
    exit 1
fi
