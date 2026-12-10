#!/bin/bash
# Makes downloads from this server smaller: nginx sends the AR recognition file (.mind), 3D models, data
# and scripts compressed (gzip), about half the size; the phone's browser unpacks them by itself. Nothing
# in the pages changes. Safe to run again: it does nothing when the setting is there already.
#   sudo bash /var/www/adaptech/deploy/speed.sh
set -euo pipefail
SITE="${SITE:-/etc/nginx/sites-available/adaptech}"
[ "$(id -u)" = 0 ] || { echo "run it with sudo: sudo bash $0" >&2; exit 1; }
[ -f "$SITE" ] || { echo "no $SITE: is this the ADAPTECH server?" >&2; exit 1; }
if grep -q 'gzip_proxied' "$SITE"; then echo "Compression is on already."; exit 0; fi

cp "$SITE" "$SITE.before-speed"
# after the client_max_body_size line of the HTTPS server
awk '
  { print }
  /client_max_body_size/ && !done {
    print ""
    print "    # gzip (deploy/speed.sh): the AR recognition file, 3D models, data and scripts go out compressed"
    print "    gzip on;"
    print "    gzip_proxied any;"
    print "    gzip_comp_level 5;"
    print "    gzip_min_length 1024;"
    print "    gzip_vary on;"
    print "    gzip_types application/octet-stream model/gltf-binary model/gltf+json application/json text/plain text/css text/javascript application/javascript image/svg+xml;"
    done = 1
  }' "$SITE.before-speed" > "$SITE"

if ! grep -q 'gzip_proxied' "$SITE"; then
  cp "$SITE.before-speed" "$SITE"; echo "could not find where to add it; nothing changed" >&2; exit 1
fi
if nginx -t -q 2>/tmp/speed-nginx.err; then
  systemctl reload nginx
  echo "Compression is on: the AR files now download about twice as fast."
else
  cp "$SITE.before-speed" "$SITE"
  echo "nginx did not accept the change, so it was undone (the site works as before):" >&2
  cat /tmp/speed-nginx.err >&2
  exit 1
fi
