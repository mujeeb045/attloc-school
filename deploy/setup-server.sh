#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 Lightsail server for Attloc (WBS 1.5.1).
# Run as root (sudo bash deploy/setup-server.sh). Safe to run again.
set -euo pipefail

DOMAIN="${DOMAIN:-app.attloc.com}"
NODE_MAJOR=22

echo "== System updates and security patches"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get -y upgrade
DEBIAN_FRONTEND=noninteractive apt-get -y install ca-certificates curl gnupg git nginx \
  certbot rsync ufw unattended-upgrades postgresql-client-16 awscli fail2ban
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== Node.js $NODE_MAJOR and pnpm"
if ! node --version 2>/dev/null | grep -q "^v$NODE_MAJOR\."; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
    gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_$NODE_MAJOR.x nodistro main" \
    >/etc/apt/sources.list.d/nodesource.list
  apt-get update && apt-get -y install nodejs
fi
corepack enable

echo "== Service user and folders"
id attloc >/dev/null 2>&1 || useradd --system --create-home --home-dir /srv/attloc --shell /usr/sbin/nologin attloc
install -d -o attloc -g attloc -m 0750 /srv/attloc /srv/attloc/web
install -d -o root -g attloc -m 0750 /etc/attloc
install -d -m 0755 /var/www/certbot

echo "== Certificate authority of the managed database (Lightsail uses Amazon RDS certificates)"
curl -fsSL https://truststore.pki.rds.amazonaws.com/ap-south-1/ap-south-1-bundle.pem -o /etc/attloc/rds-ca.pem
chmod 0644 /etc/attloc/rds-ca.pem

echo "== Firewall: SSH, HTTP, HTTPS only"
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

echo "== SSH: keys only"
cat >/etc/ssh/sshd_config.d/10-attloc.conf <<'SSH'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
SSH
systemctl reload ssh

echo "== nginx"
here="$(cd "$(dirname "$0")" && pwd)"
install -m 0644 "$here/nginx/attloc-proxy.conf" /etc/nginx/snippets/attloc-proxy.conf
install -m 0644 "$here/nginx/attloc-web-headers.conf" /etc/nginx/snippets/attloc-web-headers.conf
sed "s/app\.attloc\.com/$DOMAIN/g" "$here/nginx/attloc.conf" >/etc/nginx/sites-available/attloc
rm -f /etc/nginx/sites-enabled/default
if [ ! -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  echo "== First certificate (needs DNS for $DOMAIN pointing here)"
  # A plain site that answers the certificate check, until the certificate exists.
  cat >/etc/nginx/sites-available/attloc-bootstrap <<NGX
server { listen 80; server_name $DOMAIN; location /.well-known/acme-challenge/ { root /var/www/certbot; } }
NGX
  ln -sf /etc/nginx/sites-available/attloc-bootstrap /etc/nginx/sites-enabled/attloc
  nginx -t && systemctl reload nginx
  certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" --agree-tos --register-unsafely-without-email --non-interactive
  rm -f /etc/nginx/sites-available/attloc-bootstrap
fi
ln -sf /etc/nginx/sites-available/attloc /etc/nginx/sites-enabled/attloc
nginx -t && systemctl reload nginx
# Renewals reload nginx so it picks up the new certificate.
echo 'deploy-hook = systemctl reload nginx' >/etc/letsencrypt/cli.ini

echo "== Services"
install -m 0644 "$here/systemd/attloc-api.service" /etc/systemd/system/attloc-api.service
install -m 0644 "$here/systemd/attloc-worker.service" /etc/systemd/system/attloc-worker.service
install -m 0644 "$here/systemd/attloc-backup.service" /etc/systemd/system/attloc-backup.service
install -m 0644 "$here/systemd/attloc-backup.timer" /etc/systemd/system/attloc-backup.timer
systemctl daemon-reload
systemctl enable attloc-api attloc-worker attloc-backup.timer

echo "Done. Next: put the env files in /etc/attloc (see deploy/env/), then run deploy/deploy.sh."
