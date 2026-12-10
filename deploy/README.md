# Running ADAPTECH on its own server

Everything on one Ubuntu 24.04 machine (adaptech.aegean.gr): the pages served by nginx over HTTPS, and
Supabase (database, accounts, files) in Docker behind it, under the same address. It starts empty: make
an account and new Digital Twins. The GitHub Pages / Supabase cloud version keeps working on its own.

## Install (once)

On the server, as the admin user (with sudo):

```bash
sudo apt-get install -y git
sudo git clone https://github.com/vlasiskasapakis-rgb/Pozyx.git /var/www/adaptech
sudo bash /var/www/adaptech/deploy/install.sh
```

It takes 5–15 minutes the first time (Docker and the Supabase images). At the end it prints the address
and how to reach Studio. It can be run again at any time; data, files and secrets are kept.

Settings (before `sudo`, e.g. `sudo SIGNUP=off bash …/install.sh`):

| Variable | Default | |
|---|---|---|
| `DOMAIN` | `adaptech.aegean.gr` | the server's name |
| `SIGNUP` | `on` | `off`: only accounts made in Studio (Authentication → Add user) |
| `MAX_UPLOAD_MB` | `500` | largest file (3D model, video, 360 photo) |
| `SUPABASE_REF` | `self-hosted/v0.8.6` | the Supabase release |

## What goes where

| | |
|---|---|
| `/var/www/adaptech` | the pages (this repository) |
| `/etc/adaptech/pozyx_db.js` | given by nginx in place of the repository's `pozyx_db.js`: this server's address and anon key |
| `/opt/adaptech/supabase` | Supabase (`docker compose`); its `.env` holds every secret (root only) |
| `/opt/adaptech/supabase/volumes/storage` | the uploaded files |
| `/var/backups/adaptech` | the database every night at 03:17, 14 days kept (`deploy/backup.sh`) |

Only nginx (ports 80/443) faces the network. Supabase listens on 127.0.0.1 only (Docker would otherwise
open its ports past the firewall); the database ports too.

## HTTPS

Until the name is public, nginx uses its own certificate: browsers warn once ("Advanced → Proceed"); the
camera and AR then work. When `adaptech.aegean.gr` resolves on the internet and port 80 is open to it:

```bash
sudo bash /var/www/adaptech/deploy/letsencrypt.sh your-email@aegean.gr
```

It renews by itself.

## Later

- New pages from GitHub: `sudo bash /var/www/adaptech/deploy/update.sh`
- Faster AR downloads (once, on a server installed before it was added): `sudo bash /var/www/adaptech/deploy/speed.sh`.
  nginx then sends the AR recognition file (`.mind`), 3D models, data and scripts gzip-compressed (a `.mind`
  file about 2.3 times smaller); browsers unpack them by themselves. It checks the setting with `nginx -t`
  and undoes it if nginx refuses it; the old file stays as `/etc/nginx/sites-available/adaptech.before-speed`.
- Studio (tables, accounts, files): from your computer `ssh -L 8000:127.0.0.1:8000 you@adaptech.aegean.gr`,
  then http://localhost:8000 (user and password: `sudo grep DASHBOARD_ /opt/adaptech/supabase/.env`).
- Supabase status / logs: `cd /opt/adaptech/supabase && sudo docker compose ps` / `sudo docker compose logs -f auth`
- Email (confirmations, password reset): without a mail server accounts work at once and "Forgot
  password" sends nothing. Through a Gmail account: `sudo bash /var/www/adaptech/deploy/mail.sh` (asks
  for the address and an app password; `mail.sh off` undoes it). Another mail server: set in `/opt/adaptech/supabase/.env` `SMTP_HOST`, `SMTP_PORT`
  (587), `SMTP_USER`, `SMTP_PASS`, `SMTP_ADMIN_EMAIL` (the sender address) and `SMTP_SENDER_NAME`,
  then run `install.sh` again: new accounts are then confirmed by email.
