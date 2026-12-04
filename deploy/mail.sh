#!/bin/bash
# Email for the accounts (confirmation, password reset) through a Gmail account:
#   sudo bash /var/www/adaptech/deploy/mail.sh
# Asks for the Gmail address and its app password (Google account → Security → 2-Step Verification on →
# App passwords), writes them to Supabase's .env and restarts the accounts service.
#   sudo bash …/mail.sh off      back to no email (accounts work at once)
set -euo pipefail
SB="${SB:-/opt/adaptech/supabase}"
[ "$(id -u)" = 0 ] || { echo "run it with sudo: sudo bash $0" >&2; exit 1; }
cd "$SB"

setenv() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi; }

if [ "${1:-}" = off ]; then
  setenv SMTP_HOST supabase-mail; setenv SMTP_PORT 2500; setenv SMTP_USER fake_mail_user; setenv SMTP_PASS fake_mail_password
  setenv ENABLE_EMAIL_AUTOCONFIRM true
else
  read -rp "Gmail address (e.g. adaptecheu@gmail.com): " mail
  case "$mail" in *@*.*) ;; *) echo "not an email address" >&2; exit 1 ;; esac
  read -rsp "App password (16 letters; nothing shows while typing): " pass; echo
  pass=$(printf '%s' "$pass" | tr -d ' ')
  [ ${#pass} -eq 16 ] || { echo "the app password has 16 letters (got ${#pass})" >&2; exit 1; }
  setenv SMTP_HOST smtp.gmail.com
  setenv SMTP_PORT 587
  setenv SMTP_USER "$mail"
  setenv SMTP_PASS "$pass"
  setenv SMTP_ADMIN_EMAIL "$mail"
  setenv SMTP_SENDER_NAME ADAPTECH
  setenv ENABLE_EMAIL_AUTOCONFIRM false
fi
chmod 600 .env
docker compose up -d auth >/dev/null 2>&1
echo "Done: $(grep '^SMTP_HOST=' .env | cut -d= -f2) is used for the accounts' emails."
echo "Try it: on the sign-in page, \"Forgot the password?\" with your account's email."
