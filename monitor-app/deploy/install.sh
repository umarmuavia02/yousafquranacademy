#!/usr/bin/env bash
# Run as root on the server (Debian/Ubuntu), from inside the extracted monitor-app folder.
# Before the first run: point DNS A records for yousufquranacademy.com and www at this server.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }

apt-get update
apt-get install -y nginx certbot python3-certbot-nginx git curl
node -v 2>/dev/null | grep -qE '^v(1[89]|2[0-9])' || { curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs; }

id eventmon >/dev/null 2>&1 || useradd --system --home /opt/event-monitor --shell /usr/sbin/nologin eventmon
mkdir -p /opt/event-monitor/data
cp server.js app.js package.json /opt/event-monitor/
if [ ! -f /opt/event-monitor/.env ]; then
  cp .env.example /opt/event-monitor/.env
  echo ">> Edit /opt/event-monitor/.env (CLIENT_ID, CLIENT_SECRET, DASHBOARD_PASSWORD), then re-run this script."
  chown -R eventmon: /opt/event-monitor; chmod 600 /opt/event-monitor/.env
  exit 0
fi
chown -R eventmon: /opt/event-monitor; chmod 600 /opt/event-monitor/.env

# Static site, from the GitHub repo
if [ -d /var/www/yousufquranacademy/.git ]; then git -C /var/www/yousufquranacademy pull --ff-only
else git clone https://github.com/umarmuavia02/yousafquranacademy.git /var/www/yousufquranacademy; fi

cp deploy/event-monitor.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now event-monitor

# Cert first (temporary http-only site), then the full config
if [ ! -d /etc/letsencrypt/live/yousufquranacademy.com ]; then
  cat > /etc/nginx/sites-available/yousufquranacademy.com <<'NG'
server { listen 80; server_name yousufquranacademy.com www.yousufquranacademy.com; root /var/www/yousufquranacademy; }
NG
  ln -sf /etc/nginx/sites-available/yousufquranacademy.com /etc/nginx/sites-enabled/
  rm -f /etc/nginx/sites-enabled/default; nginx -t && systemctl reload nginx
  certbot certonly --nginx -d yousufquranacademy.com -d www.yousufquranacademy.com --agree-tos -m "${CERT_EMAIL:?set CERT_EMAIL}" -n
fi
cp deploy/nginx.conf /etc/nginx/sites-available/yousufquranacademy.com
nginx -t && systemctl reload nginx
sleep 1; curl -fsS https://yousufquranacademy.com/monitor/health && echo " <- health OK"
