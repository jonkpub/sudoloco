#!/bin/sh
/usr/bin/sethostname sudoloco
stty -F /dev/ttyS0 raw -echo 115200
chown tc /dev/ttyS0
mkdir -p /home/tc/.X.d
cat > /home/tc/.X.d/backroom <<'GUEST'
#!/bin/sh
export DISPLAY=:0
cd /home/tc
printf 'Tacos al pastor     $3\nTequila             $7\nInference    $4,200,000\n' > menu.txt
mkdir -p crates/app/src
cat > ui.base.rs <<'SAMPLE'
// The third argument to tab_bar is the bottom inset in pixels.
fn layout(s: State, k: Key, insets: [u32; 4]) {
 let [top, right, bottom, left] = insets;
 let tab_bar = tab_bar(s, k, bottom);
}
SAMPLE
cp ui.base.rs crates/app/src/ui.rs
open_shell() {
  aterm -geometry 78x24+60+42 -bg black -fg white -title 'Sudoloco' -e sh -c "$1; exec sh -i" &
}
open_shell 'echo "SUDOLOCO  /  THE BACK ROOM"; uname -a; echo "Try sudoloco request or cat menu.txt"; demo break'
echo SL_READY > /dev/ttyS0
while IFS= read -r msg; do
  case "$msg" in
    t) aterm -bg black -fg white -geometry 68x22+200+115 & ;;
    r) open_shell 'sudoloco request' ;;
    b) open_shell 'demo break' ;;
    f) open_shell 'demo fix' ;;
    c) open_shell 'demo check' ;;
    d) open_shell 'demo diff' ;;
    y:*|n:*|q:*) [ ! -d /tmp/sl-request ] || printf '%s\n' "$msg" > /tmp/sl-request/result ;;
  esac
done < /dev/ttyS0
GUEST
chmod +x /home/tc/.X.d/backroom
chown -R tc /home/tc/.X.d
