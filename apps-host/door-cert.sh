#!/bin/bash
# Asks Caddy for db.BASE_DOMAIN's certificate, which also renews it when it is due, and gives the door a copy.
set -euo pipefail
umask 077
NAME="db.${BASE_DOMAIN:?}"
curl -sS -o /dev/null -m 90 --resolve "$NAME:443:127.0.0.1" "https://$NAME/"
CRT=$(ls -t /var/lib/caddy/.local/share/caddy/certificates/*/"$NAME/$NAME.crt" | head -1)
install -d -m 750 -g scoutdoor /etc/scout-apps/door
# The new pair is swapped in together: the door looks again every ten minutes.
install -m 640 -g scoutdoor "$CRT" /etc/scout-apps/door/cert.new
install -m 640 -g scoutdoor "${CRT%.crt}.key" /etc/scout-apps/door/key.new
cmp -s /etc/scout-apps/door/cert.new /etc/scout-apps/door/cert.pem && { rm /etc/scout-apps/door/*.new; exit 0; }
mv /etc/scout-apps/door/key.new /etc/scout-apps/door/key.pem; mv /etc/scout-apps/door/cert.new /etc/scout-apps/door/cert.pem
