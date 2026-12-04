#!/bin/bash
# A real HTTPS certificate (Let's Encrypt) in place of our own, once the name is public:
# the name must resolve on the internet and port 80 must be open to it.
#   sudo bash /var/www/adaptech/deploy/letsencrypt.sh you@example.org
# It renews by itself (certbot's timer) and nginx reloads after each renewal.
set -euo pipefail
DOMAIN="${DOMAIN:-adaptech.aegean.gr}"
EMAIL="${1:-}"
[ "$(id -u)" = 0 ] || { echo "run it with sudo" >&2; exit 1; }
[ -n "$EMAIL" ] || { echo "usage: sudo bash $0 your-email (for expiry notices)" >&2; exit 1; }

mkdir -p /var/www/letsencrypt
certbot certonly --webroot -w /var/www/letsencrypt -d "$DOMAIN" -m "$EMAIL" --agree-tos -n --no-eff-email
sed -i -e "s|ssl_certificate .*|ssl_certificate     /etc/letsencrypt/live/$DOMAIN/fullchain.pem;|" \
       -e "s|ssl_certificate_key .*|ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;|" \
       /etc/nginx/sites-available/adaptech
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nsystemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
nginx -t -q && systemctl reload nginx
echo "HTTPS: Let's Encrypt certificate for $DOMAIN in use."
