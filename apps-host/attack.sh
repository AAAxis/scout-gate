#!/bin/bash
# Tries to break out of a customer app, and checks the limits hold. Run as root on the host, from this folder,
# with an app called "salon" already running next to it. Every line should say "blocked" unless it is marked as fine.
set -uo pipefail
BASE_DOMAIN=$(sed -n 's/^BASE_DOMAIN=//p' /etc/scout-apps/env)
scoutctl remove attacker >/dev/null 2>&1; scoutctl create attacker "$PWD/apps/attacker" || exit 1
J() { node -p "JSON.parse(require('fs').readFileSync('/var/lib/scout-apps/apps.json')).$1"; }
N=$(J attacker.n); O=$(J salon.n); ODB=$(J salon.db)
hit() { curl -s -m "${3:-60}" -o /tmp/hit -w '%{http_code}' -H "Host: $1.$BASE_DOMAIN" "http://127.0.0.1:8080$2"; echo " $2"; sed -n '/<pre>/,/<\/pre>/p' /tmp/hit | sed 's/.*<pre>//; s/<\/pre>.*//; s/&#39;/'"'"'/g; s/&#34;/"/g'; }
hit attacker /info; hit attacker /files; hit attacker "/network?gw=10.90.$N.1&other=10.90.$O.2"; hit attacker /db; hit attacker "/otherdb?db=$ODB"
echo "== limits"; hit attacker /forks
hit attacker /memory 40; free -m | sed -n 2p; echo "salon meanwhile: $(hit salon /)"; echo "attacker again:"; hit attacker /read
hit attacker /dbmemory 100; echo "salon meanwhile: $(hit salon /)"; echo "postgres restarts: $(systemctl show -p NRestarts --value postgresql@16-main)"; journalctl -k --since -5min | grep -ci 'out of memory'
hit attacker /slowquery 80
echo "== storage"; scoutctl limit attacker 100; hit attacker /fill 120; sleep 12; scoutctl list; hit attacker /fill; hit attacker /read
echo "== off switch"; scoutctl off attacker; hit attacker /info; scoutctl remove attacker; scoutctl list
