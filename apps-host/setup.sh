#!/bin/bash
# Sets up a host for customer apps (Ubuntu 24.04). Safe to run again. Run as root from this folder.
# Needs: BASE_DOMAIN (apps answer at <app>.BASE_DOMAIN, the console at console.BASE_DOMAIN) and
# GATE_HASH (bcrypt hash of the password in front of GATED_DOMAIN) and SCOUT_KEY (what Scout Web's server
# shows to api.BASE_DOMAIN; empty turns that off), or an existing /etc/scout-apps/env.
# Optional there: GATED_DOMAIN, OLD_DOMAIN, GOOGLE_URL (see README.md).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
cd "$(dirname "$0")"
install -d -m 755 /etc/scout-apps
if [ -n "${BASE_DOMAIN:-}" ]; then
  (umask 077; printf 'BASE_DOMAIN=%s\nGATE_HASH=%s\nSCOUT_KEY=%s\n' "$BASE_DOMAIN" "${GATE_HASH:?}" "${SCOUT_KEY:-}" > /etc/scout-apps/env)
fi
[ -f /etc/scout-apps/env ] || { echo "Set BASE_DOMAIN and GATE_HASH"; exit 1; }

# ---- Packages: Docker, gVisor, PostgreSQL, Caddy, Node, all from their own signed repositories
install -d -m 755 /etc/apt/keyrings
key() { [ -f "/etc/apt/keyrings/$1.gpg" ] || curl -fsSL "$2" | gpg --dearmor -o "/etc/apt/keyrings/$1.gpg"; }
key docker https://download.docker.com/linux/ubuntu/gpg
key gvisor https://gvisor.dev/archive.key
key caddy https://dl.cloudsmith.io/public/caddy/stable/gpg.key
key node https://deb.nodesource.com/gpgkey/nodesource.gpg.key
cat > /etc/apt/sources.list.d/scout-apps.list <<L
deb [signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu noble stable
deb [signed-by=/etc/apt/keyrings/gvisor.gpg] https://storage.googleapis.com/gvisor/releases release main
deb [signed-by=/etc/apt/keyrings/caddy.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main
deb [signed-by=/etc/apt/keyrings/node.gpg] https://deb.nodesource.com/node_24.x nodistro main
L
apt-get update -qq
apt-get install -y -qq docker-ce docker-ce-cli containerd.io runsc caddy nodejs postgresql-16 unattended-upgrades nftables >/dev/null
cat > /etc/apt/apt.conf.d/60scout-apps <<'L'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "01:30";
L

# ---- Docker
cat > /etc/docker/daemon.json <<'L'
{ "runtimes": { "runsc": { "path": "/usr/bin/runsc" } }, "icc": false, "no-new-privileges": true, "live-restore": true,
  "log-driver": "local", "log-opts": { "max-size": "5m", "max-file": "2" } }
L
systemctl restart docker

# ---- Firewall. An app may open a connection to PostgreSQL and to nothing else: not the host, not the cloud's
# metadata address, not another app, not the internet.
cat > /etc/scout-apps/firewall.nft <<'L'
table inet scout
delete table inet scout
table inet scout {
  chain input {
    type filter hook input priority -10; policy accept;
    iifname "app*" ct state established,related accept
    iifname "app*" tcp dport 5432 accept
    iifname "app*" drop
    iifname { "lo", "docker0" } accept
    ct state established,related accept
    tcp dport { 22, 80, 443, 6432 } accept
    meta l4proto { tcp, udp } ct state new drop
  }
  chain forward {
    type filter hook forward priority -10; policy accept;
    iifname "app*" drop
    oifname "app*" drop
  }
}
L
cat > /etc/systemd/system/scout-firewall.service <<'L'
[Unit]
Before=docker.service network-pre.target
Wants=network-pre.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/scout-apps/firewall.nft
[Install]
WantedBy=multi-user.target docker.service
L
systemctl daemon-reload; systemctl enable -q scout-firewall; systemctl restart scout-firewall

# ---- PostgreSQL: one server, one database and two logins per app
id scoutd >/dev/null 2>&1 || useradd --system --home /var/lib/scout-apps --shell /usr/sbin/nologin -G docker scoutd
install -d -m 700 -o scoutd -g scoutd /var/lib/scout-apps
install -d -m 755 /etc/systemd/system/postgresql@16-main.service.d
cat > /etc/systemd/system/postgresql@16-main.service.d/limits.conf <<'L'
[Service]
# LimitAS makes one greedy query fail by itself, instead of the whole server running out of memory.
LimitAS=1100M
MemoryMax=3G
CPUQuota=150%
L
cat > /etc/postgresql/16/main/conf.d/scout-apps.conf <<'L'
listen_addresses = '*'          # the firewall lets in only apps; everyone else goes through door.mjs
authentication_timeout = 15s
shared_buffers = 384MB
max_connections = 100
max_worker_processes = 2        # no parallel queries: one app can't take both cores
max_wal_size = 1GB
temp_file_limit = 256MB
jit = off
password_encryption = scram-sha-256
idle_in_transaction_session_timeout = 60s
log_min_duration_statement = 5s
createrole_self_grant = 'set, inherit'
L
cat > /etc/postgresql/16/main/pg_hba.conf <<'L'
local all       postgres                    peer
local postgres  scoutd                      peer
local all       /^app_[0-9a-f]{12}(_ext|_sql)?$ scram-sha-256
host  all       /^app_[0-9a-f]{12}_run$     10.90.0.0/16  scram-sha-256
L
systemctl daemon-reload; systemctl restart postgresql@16-main
asdb() { (cd /; runuser -u postgres -- psql -qAtX -v ON_ERROR_STOP=1 "$@"); }
[ "$(asdb -c "select 1 from pg_roles where rolname='scoutd'")" = 1 ] || asdb -c "create role scoutd login createdb createrole"
asdb -c "grant pg_read_all_stats, pg_signal_backend to scoutd; revoke connect, temporary on database postgres, template1 from public; grant connect on database postgres, template1 to scoutd"
# New databases copy template1. Large objects skip table permissions, so apps may not use them at all.
asdb -d template1 -c "do \$\$ declare f regprocedure; begin for f in select oid::regprocedure from pg_proc where pronamespace='pg_catalog'::regnamespace and (proname like 'lo\_%' or proname in ('loread','lowrite')) loop execute format('revoke execute on function %s from public', f); end loop; end \$\$"

# ---- The manager and the image every app runs in
install -d -m 755 /opt/scout-apps
cp manager.mjs domains.mjs console.mjs rows.mjs sql.mjs door.mjs package.json /opt/scout-apps/
cp scoutctl /usr/local/bin/scoutctl; chmod 755 /usr/local/bin/scoutctl
rm -rf /opt/scout-apps/runtime; cp -r runtime /opt/scout-apps/runtime
(cd /opt/scout-apps && npm install --omit=dev --no-audit --no-fund --silent)
docker build -q -t scout-app-runtime /opt/scout-apps/runtime
cat > /etc/systemd/system/scout-apps.service <<'L'
[Unit]
After=docker.service postgresql@16-main.service scout-firewall.service
Requires=scout-firewall.service
[Service]
User=scoutd
EnvironmentFile=/etc/scout-apps/env
RuntimeDirectory=scout-apps
RuntimeDirectoryMode=0700
ExecStart=/usr/bin/node /opt/scout-apps/manager.mjs
Restart=always
RestartSec=2
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/scout-apps
ProtectHome=yes
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
L

# ---- HTTPS. Apps under GATED_DOMAIN also ask for one password; leave it empty to have them open to the public.
grep -q ^GATED_DOMAIN= /etc/scout-apps/env || echo GATED_DOMAIN=gate.invalid >> /etc/scout-apps/env
install -d /etc/systemd/system/caddy.service.d
printf '[Service]\nEnvironmentFile=/etc/scout-apps/env\n' > /etc/systemd/system/caddy.service.d/env.conf
cat > /etc/caddy/Caddyfile <<'L'
{
	on_demand_tls {
		ask http://127.0.0.1:8081/known
	}
}
https:// {
	tls {
		on_demand
	}
	@people {
		host *.{$GATED_DOMAIN}
		not host api.{$GATED_DOMAIN}
	}
	basic_auth @people {
		scout {$GATE_HASH}
	}
	request_body {
		max_size 5MB
	}
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:8080 {
		header_up -Authorization
		header_up X-Real-IP {client_ip}
	}
}
L
# ---- Remote access to one app's database at db.BASE_DOMAIN:6432 (door.mjs), for apps whose owner switched it on.
# Caddy keeps the certificate fresh; every day it is asked for and copied to where only the door can read it.
id scoutdoor >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin scoutdoor
cp door-cert.sh /opt/scout-apps/door-cert.sh; chmod 755 /opt/scout-apps/door-cert.sh
cat > /etc/systemd/system/scout-door.service <<'L'
[Unit]
After=postgresql@16-main.service scout-firewall.service
Requires=scout-firewall.service
[Service]
User=scoutdoor
Environment=DOOR_CERT=/etc/scout-apps/door/cert.pem DOOR_KEY=/etc/scout-apps/door/key.pem
ExecStart=/usr/bin/node /opt/scout-apps/door.mjs
Restart=always
RestartSec=5
MemoryMax=300M
CPUQuota=40%
TasksMax=32
LimitNOFILE=1024
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
InaccessiblePaths=/var/lib/scout-apps /etc/scout-apps/env -/etc/scout-apps/backup.env
[Install]
WantedBy=multi-user.target
L
cat > /etc/systemd/system/scout-door-cert.service <<'L'
[Unit]
After=caddy.service scout-apps.service
[Service]
Type=oneshot
EnvironmentFile=/etc/scout-apps/env
ExecStart=/opt/scout-apps/door-cert.sh
L
cat > /etc/systemd/system/scout-door-cert.timer <<'L'
[Timer]
OnCalendar=*-*-* 03:10
Persistent=true
[Install]
WantedBy=timers.target
L
# ---- Backups every night, to storage this server can add to but not read, change or delete
cp backup.sh /opt/scout-apps/backup.sh; chmod 755 /opt/scout-apps/backup.sh
cat > /etc/systemd/system/scout-backup.service <<'L'
[Unit]
After=postgresql@16-main.service
[Service]
Type=oneshot
EnvironmentFile=/etc/scout-apps/backup.env
ExecStart=/opt/scout-apps/backup.sh
L
cat > /etc/systemd/system/scout-backup.timer <<'L'
[Timer]
OnCalendar=*-*-* 00:30
Persistent=true
[Install]
WantedBy=timers.target
L
systemctl daemon-reload
systemctl enable -q scout-apps caddy; systemctl restart scout-apps caddy
[ -f /etc/scout-apps/backup.env ] && systemctl enable -q --now scout-backup.timer || echo "No backup storage yet: add /etc/scout-apps/backup.env"
systemctl enable -q --now scout-door-cert.timer
for i in 1 2 3 4 5 6; do systemctl start scout-door-cert && break; sleep 10; done
systemctl enable -q scout-door; systemctl restart scout-door
sleep 2; systemctl is-active docker postgresql@16-main scout-firewall scout-apps caddy scout-door
