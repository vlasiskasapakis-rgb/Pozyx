#!/bin/bash
# Installs the whole ADAPTECH system on one Ubuntu server (24.04): the web pages (nginx, HTTPS) and
# Supabase (database, logins, files) in Docker, empty and ready for new Digital Twins.
#
#   sudo bash install.sh                 # first time, and again after changing something below
#
# It can be run again: it keeps the database, the files and the secrets it made the first time.
# What it makes:
#   /opt/adaptech/supabase      Supabase (docker compose); secrets in its .env (only root can read it)
#   /var/www/adaptech           the pages, from the GitHub repository (deploy/update.sh brings new ones)
#   /etc/adaptech               pozyx_db.js for this server, the HTTPS certificate while it is our own
#   /var/backups/adaptech       a copy of the database every night (14 days kept)
set -euo pipefail

DOMAIN="${DOMAIN:-adaptech.aegean.gr}"
SITE_REPO="${SITE_REPO:-https://github.com/vlasiskasapakis-rgb/Pozyx.git}"
SITE_BRANCH="${SITE_BRANCH:-main}"
SUPABASE_REF="${SUPABASE_REF:-self-hosted/v0.8.6}"     # a tested Supabase release
MAX_UPLOAD_MB="${MAX_UPLOAD_MB:-500}"                   # largest file (3D model, video, 360 photo)
SIGNUP="${SIGNUP:-on}"                                  # off: only accounts made by the admin (Studio)

BASE=/opt/adaptech
SB="$BASE/supabase"
WWW=/var/www/adaptech
ETC=/etc/adaptech
HERE="$(cd "$(dirname "$0")" && pwd)"

log() { printf '\n===> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run it with sudo: sudo bash $0"

log "Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -qq -y git curl openssl jq ca-certificates nginx certbot >/dev/null

# nginx: this server has no IPv6 (switched off in grub), so the default site must not listen on [::]
sed -i 's/^\(\s*listen \[::\]\)/#\1/' /etc/nginx/sites-available/default 2>/dev/null || true

log "Supabase ($SUPABASE_REF)"
mkdir -p "$BASE"
if [ ! -f "$SB/.env" ]; then
  tmp=$(mktemp -d)
  curl -fsSL "https://raw.githubusercontent.com/supabase/supabase/${SUPABASE_REF}/docker/setup.sh" -o "$tmp/setup.sh"
  # installs Docker if missing, copies the release, makes new secrets and keys, pulls the images
  (cd "$BASE" && sh "$tmp/setup.sh" -y --project-dir supabase --ref "$SUPABASE_REF")
  rm -rf "$tmp"
fi
cd "$SB"
chmod 600 .env

setenv() {   # KEY VALUE: set a line of .env
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}
getenv() { grep "^$1=" .env | head -n1 | cut -d= -f2-; }

setenv SUPABASE_PUBLIC_URL "https://$DOMAIN"
setenv API_EXTERNAL_URL "https://$DOMAIN/auth/v1"
setenv SITE_URL "https://$DOMAIN/app/index.html"
setenv ADDITIONAL_REDIRECT_URLS "https://$DOMAIN/**"
setenv PROXY_DOMAIN "$DOMAIN"
# Email: without a mail server (SMTP_HOST still the placeholder) new accounts work at once, without a
# confirmation email; once SMTP_* in .env are set, accounts are confirmed by email again
if [ "$(getenv SMTP_HOST)" = supabase-mail ]; then setenv ENABLE_EMAIL_AUTOCONFIRM true; else setenv ENABLE_EMAIL_AUTOCONFIRM false; fi
setenv ENABLE_PHONE_SIGNUP false
setenv ENABLE_ANONYMOUS_USERS false
setenv DISABLE_SIGNUP "$([ "$SIGNUP" = off ] && echo true || echo false)"
setenv STUDIO_DEFAULT_PROJECT ADAPTECH

# Docker opens published ports past ufw, so everything listens on this machine only; nginx is the way in
cat > docker-compose.adaptech.yml <<EOF
# ADAPTECH (deploy/install.sh): only this machine reaches Supabase (nginx is the way in); larger files
services:
  api-gw:
    ports: !override
      - 127.0.0.1:8000:8000/tcp
  supavisor:
    ports: !override
      - 127.0.0.1:\${POSTGRES_PORT}:5432
      - 127.0.0.1:\${POOLER_PROXY_PORT_TRANSACTION}:6543
  storage:
    environment:
      FILE_SIZE_LIMIT: $((MAX_UPLOAD_MB * 1024 * 1024))
  imgproxy:
    environment:
      IMGPROXY_MAX_SRC_FILE_SIZE: $((MAX_UPLOAD_MB * 1024 * 1024))
EOF
cf=$(getenv COMPOSE_FILE); cf=${cf:-docker-compose.yml}
case ":$cf:" in *:docker-compose.adaptech.yml:*) ;; *) setenv COMPOSE_FILE "$cf:docker-compose.adaptech.yml" ;; esac

log "Starting Supabase (the first time takes a few minutes)"
if ! docker compose up -d --wait --wait-timeout 600 --remove-orphans; then
  echo "WARNING: not every Supabase service is healthy yet (the pages need db, rest, auth, storage, api-gw):"
  docker compose ps --format '  {{.Service}}: {{.Status}}'
fi

log "Database tables (supabase/schema.sql, supabase/accounts.sql, deploy/lockdown.sql)"
[ -d "$WWW/.git" ] || { rm -rf "$WWW"; git clone -q --branch "$SITE_BRANCH" "$SITE_REPO" "$WWW"; }   # newer pages: update.sh
psqlf() { docker compose exec -T -e PGOPTIONS='-c client_min_messages=warning' db psql -q -U postgres -d postgres -v ON_ERROR_STOP=1 "$@" >/dev/null; }
psqlf < "$WWW/supabase/schema.sql"
psqlf < "$WWW/supabase/accounts.sql"
psqlf < "$WWW/supabase/walk_stats.sql"   # walk statistics
psqlf < "$WWW/supabase/artwork.sql"      # title, creator, year, what it shows
psqlf < "$WWW/supabase/description.sql"  # the curator's description, checked or not
psqlf < "$WWW/supabase/objects.sql"      # 3D exhibits: photos of their sides
psqlf < "$HERE/lockdown.sql"     # only Digital Twins here: no writing without an account
psqlf -c "update storage.buckets set file_size_limit = null where id = 'ar';" -c "notify pgrst, 'reload schema';"

log "The pages"
mkdir -p "$ETC"
bash "$HERE/update.sh" --config-only

log "HTTPS"
if [ ! -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ] && [ ! -f "$ETC/tls/cert.pem" ]; then
  # our own certificate until the name is public (deploy/letsencrypt.sh then gets a real one)
  mkdir -p "$ETC/tls"
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=$DOMAIN" \
    -addext "subjectAltName=DNS:$DOMAIN" -keyout "$ETC/tls/key.pem" -out "$ETC/tls/cert.pem" 2>/dev/null
  chmod 600 "$ETC/tls/key.pem"
fi
if [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  CERT="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"; KEY="/etc/letsencrypt/live/$DOMAIN/privkey.pem"
else
  CERT="$ETC/tls/cert.pem"; KEY="$ETC/tls/key.pem"
fi
mkdir -p /var/www/letsencrypt
sed -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__CERT__|$CERT|g" -e "s|__KEY__|$KEY|g" -e "s|__MAX__|${MAX_UPLOAD_MB}m|g" \
  "$HERE/nginx.conf" > /etc/nginx/sites-available/adaptech
ln -sf /etc/nginx/sites-available/adaptech /etc/nginx/sites-enabled/adaptech
rm -f /etc/nginx/sites-enabled/default
nginx -t -q
systemctl reload nginx 2>/dev/null || nginx -s reload 2>/dev/null || nginx

log "Nightly database copy"
install -m 700 "$HERE/backup.sh" /usr/local/sbin/adaptech-backup
cat > /etc/cron.d/adaptech-backup <<'EOF'
# ADAPTECH: a copy of the database every night at 03:17 (deploy/backup.sh)
17 3 * * * root /usr/local/sbin/adaptech-backup >/var/log/adaptech-backup.log 2>&1
EOF

log "Checking"
ok=1
curl -fsS -k "https://127.0.0.1/" -H "Host: $DOMAIN" -o /dev/null || { echo "  the pages do not answer"; ok=0; }
anon=$(getenv ANON_KEY)
curl -fsS -k "https://127.0.0.1/rest/v1/twins?select=id&limit=1" -H "Host: $DOMAIN" -H "apikey: $anon" -H "Authorization: Bearer $anon" -o /dev/null \
  || { echo "  the database does not answer"; ok=0; }
[ $ok = 1 ] && echo "  pages, database: OK"

cat <<EOF

Done.
  Pages:   https://$DOMAIN/app/index.html   (make an account there, then new Digital Twins)
  Studio:  from your computer:  ssh -L 8000:127.0.0.1:8000 $(logname 2>/dev/null || echo you)@$DOMAIN
           then open http://localhost:8000   (user and password: sudo grep DASHBOARD_ $SB/.env)
  Update the pages later:  sudo bash $WWW/deploy/update.sh
  Real HTTPS certificate (once the name is public):  sudo bash $WWW/deploy/letsencrypt.sh
EOF
