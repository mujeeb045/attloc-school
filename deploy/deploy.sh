#!/usr/bin/env bash
# Deploy a release to the server (WBS 1.5.1). Run as root: sudo bash deploy/deploy.sh [git-ref]
# Builds as the attloc user, runs database migrations, then restarts the API and worker.
set -euo pipefail

REF="${1:-main}"
APP=/srv/attloc/app
REPO="${REPO:-https://github.com/mujeeb045/attloc-school.git}"
as_attloc() { sudo -u attloc -H env HOME=/srv/attloc "$@"; }

if [ ! -d "$APP/.git" ]; then as_attloc git clone "$REPO" "$APP"; fi
as_attloc git -C "$APP" fetch --tags origin "$REF"
as_attloc git -C "$APP" checkout --force FETCH_HEAD
echo "== Deploying $(as_attloc git -C "$APP" log --oneline -1)"

cd "$APP"
as_attloc corepack pnpm install --frozen-lockfile
# Public Firebase settings for the web app's SMS backup, if set (sudo drops the environment,
# so they are passed on the command line).
web_env=()
if [ -f /etc/attloc/web.env ]; then
  mapfile -t web_env < <(grep -E '^VITE_[A-Z_]+=' /etc/attloc/web.env)
fi
as_attloc env "${web_env[@]}" corepack pnpm -r build

echo "== Database migrations (schema owner)"
set -a; # shellcheck disable=SC1091
. /etc/attloc/migrate.env; set +a
as_attloc env DATABASE_OWNER_URL="$DATABASE_OWNER_URL" corepack pnpm --filter @attloc/db migrate

if [ "${MIGRATE_ONLY:-}" = 1 ]; then echo "Migrations done (MIGRATE_ONLY)."; exit 0; fi

echo "== Web app"
rsync -a --delete "$APP/apps/web/dist/" /srv/attloc/web/

echo "== Restart"
systemctl restart attloc-api attloc-worker
for _ in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:3000/ready >/dev/null; then echo "API ready"; exit 0; fi
  sleep 1
done
echo "API did not become ready: journalctl -u attloc-api -n 100" >&2
exit 1
