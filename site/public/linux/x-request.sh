#!/bin/sh
if [ "$1" != request ]; then echo "Usage: sudoloco request"; exit 1; fi
if ! mkdir /tmp/sl-request 2>/dev/null; then echo "A request is already pending";exit 1;fi
trap 'rm -f /tmp/sl-request/result; rmdir /tmp/sl-request' EXIT
trap 'echo SL_CANCEL > /dev/ttyS0;exit 1' INT HUP TERM
echo 'Demo: waiting for phone...'
echo SL_REQUEST > /dev/ttyS0
ticks=0
while [ ! -s /tmp/sl-request/result ]; do
  sleep .25
  ticks=$((ticks+1))
  if [ "$ticks" -ge 480 ]; then echo SL_CANCEL > /dev/ttyS0; echo Denied; exit 1;fi
done
IFS= read -r result < /tmp/sl-request/result || exit 1
case "$result" in
  y:*) echo Approved; status=0 ;;
  q:*) echo 'Replied without approval'; status=2 ;;
  *) echo Declined; status=1 ;;
esac
message=${result#*:}
if [ -n "$message" ]; then printf 'Message: %b\n' "$message"; fi
exit "$status"
