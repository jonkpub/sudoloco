#!/bin/sh
# A local contract check on a Rust snippet. Never evaluate the edited source.
cd /home/tc || exit 1
file=crates/app/src/ui.rs
case "$1" in
  diff) echo '$ demo diff'; if diff -u ui.base.rs "$file"; then echo 'No changes from baseline.'; fi; exit ;;
  check) ;;
  break) sed -i 's/tab_bar(s, k, bottom)/tab_bar(s, k, [top, right, bottom, left])/' "$file" ;;
  fix) sed -i 's/tab_bar(s, k, \[top, right, bottom, left\])/tab_bar(s, k, bottom)/' "$file" ;;
  *) echo 'Usage: demo check | diff | break | fix'; exit 2 ;;
esac
echo
echo "  demo $1  /  $file"
echo '  --------------------------------------------'
if [ "$1" != check ]; then
  echo '$ demo diff'
  if diff -u ui.base.rs "$file"; then echo 'No changes from baseline.'; fi
fi
echo '$ demo check'
if awk '
  { gsub(/[[:space:]]/, "") }
  /^lettab_bar=tab_bar\(/ {
    calls++
    if ($0 == "lettab_bar=tab_bar(s,k,bottom);") valid++
  }
  END { exit !(calls == 1 && valid == 1) }
' "$file"; then
  echo 'PASS   tab_bar receives the bottom inset.'
  echo SL_BUILD_PASSED > /dev/ttyS0
  result=0
else
  echo 'FAIL   tab_bar expects bottom, not an array of insets.'
  echo SL_BUILD_FAILED > /dev/ttyS0
  result=1
fi
echo
echo "  vi $file"
echo '  demo check  /  demo diff  /  demo break  /  demo fix'
exit "$result"
