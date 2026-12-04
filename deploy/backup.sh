#!/bin/bash
# A copy of the ADAPTECH database (run every night by /etc/cron.d/adaptech-backup; 14 days kept).
# The files (images, models, 360 photos) are in /opt/adaptech/supabase/volumes/storage and the whole
# machine is also backed up every day by the university.
# Restore (on an empty Supabase):  gunzip -c FILE | docker compose exec -T db psql -U postgres -d postgres
set -euo pipefail
DIR=/var/backups/adaptech
mkdir -p "$DIR"; chmod 700 "$DIR"
cd /opt/adaptech/supabase
f="$DIR/db-$(date +%Y-%m-%d).sql.gz"
docker compose exec -T db pg_dump -U postgres -d postgres --clean --if-exists \
  --schema=public --schema=auth --schema=storage | gzip > "$f.part"
mv "$f.part" "$f"
find "$DIR" -name 'db-*.sql.gz' -mtime +14 -delete
echo "$(date -Is) saved $f ($(du -h "$f" | cut -f1))"
