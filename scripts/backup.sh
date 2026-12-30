#!/bin/sh
# Nightly database backup. Needs pg_dump and gpg.
# DB_URL: Supabase "Connect" > session pooler string. BACKUP_PASSPHRASE: keep a copy elsewhere.
# cron: 0 2 * * * DB_URL=... BACKUP_PASSPHRASE=... sh /path/scripts/backup.sh
set -eu
: "${DB_URL:?}" "${BACKUP_PASSPHRASE:?}"
dir="${BACKUP_DIR:-$HOME/news-backups}"
mkdir -p "$dir"
umask 077
tmp="$dir/.dump.tmp"
trap 'rm -f "$tmp"' EXIT
pg_dump "$DB_URL" --schema=public --no-owner -f "$tmp"
printf '%s' "$BACKUP_PASSPHRASE" | gpg --batch --yes --passphrase-fd 0 -c -o "$dir/news-$(date +%F).sql.gpg" "$tmp"
find "$dir" -name 'news-*.sql.gpg' -mtime +30 -delete
