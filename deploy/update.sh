#!/bin/bash
# Brings the newest pages from GitHub to this server and points them to this server's database.
#   sudo bash /var/www/adaptech/deploy/update.sh
# (--config-only: only write /etc/adaptech/pozyx_db.js; install.sh uses it)
set -euo pipefail
WWW="${WWW:-/var/www/adaptech}"
ETC="${ETC:-/etc/adaptech}"
SB="${SB:-/opt/adaptech/supabase}"
SITE_BRANCH="${SITE_BRANCH:-main}"
[ "$(id -u)" = 0 ] || { echo "run it with sudo: sudo bash $0" >&2; exit 1; }

if [ "${1:-}" != "--config-only" ] && [ -z "${ADAPTECH_UPDATED:-}" ]; then
  git -C "$WWW" fetch -q origin "$SITE_BRANCH"
  git -C "$WWW" reset -q --hard "origin/$SITE_BRANCH"
  echo "Pages now at: $(git -C "$WWW" log -1 --format='%h %s')"
  # The pull may have brought a newer copy of this script: run that one for the rest
  ADAPTECH_UPDATED=1 exec bash "$WWW/deploy/update.sh" "$@"
fi

# Small, safe database changes the newer pages need (each can run again without harm)
if [ "${1:-}" != "--config-only" ] && [ -f "$SB/docker-compose.yml" ]; then
  for f in supabase/walk_ar.sql supabase/marks.sql supabase/walk_stats.sql supabase/artwork.sql supabase/description.sql supabase/objects.sql; do
    if (cd "$SB" && docker compose exec -T -e PGOPTIONS='-c client_min_messages=warning' db psql -q -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null) < "$WWW/$f"; then
      echo "Database: $f applied"
    else
      echo "WARNING: could not apply $f (the rest is updated)" >&2
    fi
  done
fi

# The pages read the database address and its public key from pozyx_db.js. nginx gives this copy
# instead of the repository's (which points to the Supabase cloud): the same server, its anon key.
anon=$(grep '^ANON_KEY=' "$SB/.env" | cut -d= -f2-)
[ -n "$anon" ] || { echo "no ANON_KEY in $SB/.env" >&2; exit 1; }
mkdir -p "$ETC"
sed -e "s|^  url: .*|  url: location.origin,   // this server (deploy/update.sh)|" \
    -e "s|^  key: .*|  key: '$anon',|" \
    "$WWW/pozyx_db.js" > "$ETC/pozyx_db.js.new"
grep -q "url: location.origin" "$ETC/pozyx_db.js.new" || { echo "pozyx_db.js: url line not found" >&2; exit 1; }
chmod 644 "$ETC/pozyx_db.js.new"
mv "$ETC/pozyx_db.js.new" "$ETC/pozyx_db.js"
echo "pozyx_db.js: this server's database"
