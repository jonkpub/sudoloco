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
open_shell() {
  aterm -geometry 78x24+60+42 -bg black -fg white -title 'Sudoloco' -e sh -c "$1; exec sh -i" &
}
open_shell 'echo "SUDOLOCO  /  THE BACK ROOM"; uname -a; echo "Try sudoloco request or cat menu.txt"'
echo SL_READY > /dev/ttyS0
while read -r msg; do
  case "$msg" in
    t) aterm -bg black -fg white -geometry 68x22+200+115 & ;;
    r) open_shell 'sudoloco request' ;;
    y|n) [ ! -d /tmp/sl-request ] || echo "$msg" > /tmp/sl-request/result ;;
  esac
done < /dev/ttyS0
GUEST
chmod +x /home/tc/.X.d/backroom
chown -R tc /home/tc/.X.d
