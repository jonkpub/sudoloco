#!/bin/sh
set -eu
umask 077
mkdir /tmp/installing 2>/dev/null || exit 0
trap 'rmdir /tmp/installing' EXIT
test ! -s /tmp/invite || exit 0
sudo cp /mnt/sudoloco/sudo-touchd /mnt/sudoloco/sudo-touch-agent /mnt/sudoloco/site_phone /usr/local/bin/
sudo chmod 755 /usr/local/bin/sudo-touch* /usr/local/bin/site_phone
sudo sudo-touchd toggle --forward false >/dev/null
sudo sudo-touchd qr --json >/tmp/new-invite
mv /tmp/new-invite /tmp/invite
echo 'Installed SudoLoco. Scan the QR code in the phone app.'
