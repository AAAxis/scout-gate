#!/usr/bin/env bash
# One-time setup of a phone host (Ubuntu 22.04 arm64). Run as the admin user:
#   AGENT_SECRET=... HOST_NAME=135-225-127-70.sslip.io bash setup.sh
set -euo pipefail
: "${AGENT_SECRET:?}" "${HOST_NAME:?}"
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "linux-modules-extra-$(uname -r)" docker.io adb imagemagick debian-keyring debian-archive-keyring apt-transport-https curl >/dev/null
echo binder_linux | sudo tee /etc/modules-load.d/redroid.conf >/dev/null
echo 'options binder_linux devices=binder,hwbinder,vndbinder' | sudo tee /etc/modprobe.d/redroid.conf >/dev/null
sudo modprobe binder_linux devices=binder,hwbinder,vndbinder
# Node 20 (Ubuntu 22.04's own is v12).
if ! node -v 2>/dev/null | grep -q '^v2'; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
# Caddy for TLS in front of the agent.
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -qq && sudo apt-get install -y -qq caddy >/dev/null
fi
printf '%s {\n  reverse_proxy 127.0.0.1:8090\n}\n' "$HOST_NAME" | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl reload caddy || sudo systemctl restart caddy
sudo mkdir -p /opt/phone-agent && sudo cp agent.mjs package.json /opt/phone-agent/
(cd /opt/phone-agent && sudo npm install --omit=dev --silent)
sudo install -m 600 /dev/null /etc/phone-agent.env
echo "AGENT_SECRET=$AGENT_SECRET" | sudo tee /etc/phone-agent.env >/dev/null
sudo tee /etc/systemd/system/phone-agent.service >/dev/null <<UNIT
[Unit]
Description=Scout Web phone agent
After=docker.service
Requires=docker.service
[Service]
EnvironmentFile=/etc/phone-agent.env
ExecStart=/usr/bin/node /opt/phone-agent/agent.mjs
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload && sudo systemctl enable --now phone-agent
