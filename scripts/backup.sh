#!/usr/bin/env bash
# Automated PostgreSQL backup with verification, optional encryption, optional off-site copy and retention.
#
#   DATABASE_URL=postgresql://... scripts/backup.sh
#
# Environment (all optional except DATABASE_URL, which may also come from ./.env):
#   BACKUP_DIR                       where dumps go (default ./backups)
#   BACKUP_KEEP_DAILY/WEEKLY/MONTHLY retention, default 14 / 8 / 12 (see docs/deploy/BACKUPS.md)
#   BACKUP_ENCRYPT_PASSPHRASE_FILE   file holding a passphrase: dumps are encrypted with AES-256 (openssl) -> .dump.enc
#   BACKUP_UPLOAD_CMD                command run with the final file path as $1 (rclone, aws s3 cp, b2 ...)
#   HEALTHCHECK_BACKUP_URL           https URL pinged on success (dead-man's switch, e.g. healthchecks.io)
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=lib/pg-common.sh
. scripts/lib/pg-common.sh
load_database_url

BACKUP_DIR="$(mkdir -p "${BACKUP_DIR:-./backups}" && cd "${BACKUP_DIR:-./backups}" && pwd)"
KEEP_DAILY="${BACKUP_KEEP_DAILY:-14}"; KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-8}"; KEEP_MONTHLY="${BACKUP_KEEP_MONTHLY:-12}"
mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
started="$(date -u +'%Y-%m-%d %H:%M:%S')"
stamp="$(now_utc)"
tmp="$BACKUP_DIR/.smash-$stamp.dump.partial"
final="$BACKUP_DIR/smash-$stamp.dump"
trap 'rm -f "$tmp" "$tmp.enc"' EXIT

fail() { echo "backup FAILED: $1" >&2; record_run backup false "$started" "" 0 "" "{\"error\":\"$1\"}"; exit 1; }

# 1. Row counts just before the dump: the restore test compares against these.
counts="$(psql "$PG_URL" -Atq -c "SELECT json_object_agg(relname, n) FROM (SELECT c.relname, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r') t" 2>/dev/null)" || fail "cannot connect to the database"

# 2. Dump (custom format is compressed and restorable table by table).
pg_dump --format=custom --no-owner --no-privileges --file "$tmp" "$PG_URL" || fail "pg_dump failed"
pg_restore --list "$tmp" >/dev/null || fail "dump is unreadable (pg_restore --list failed)"

# 3. Optional encryption (dumps contain customer data).
if [ -n "${BACKUP_ENCRYPT_PASSPHRASE_FILE:-}" ]; then
  [ -r "$BACKUP_ENCRYPT_PASSPHRASE_FILE" ] || fail "BACKUP_ENCRYPT_PASSPHRASE_FILE is not readable"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$BACKUP_ENCRYPT_PASSPHRASE_FILE" -in "$tmp" -out "$tmp.enc" || fail "encryption failed"
  mv "$tmp.enc" "$final.enc"; final="$final.enc"
else
  mv "$tmp" "$final"
fi
chmod 600 "$final"
sha="$(sha256_of "$final")"; bytes="$(stat -c %s "$final")"
echo "$sha  $(basename "$final")" > "$final.sha256"
echo "$counts" > "$final.counts.json"

# 4. Optional off-site copy.
if [ -n "${BACKUP_UPLOAD_CMD:-}" ]; then
  $BACKUP_UPLOAD_CMD "$final" || fail "BACKUP_UPLOAD_CMD failed"
  $BACKUP_UPLOAD_CMD "$final.sha256" || fail "BACKUP_UPLOAD_CMD failed (checksum)"
fi

# 5. Retention: keep the newest dump of each of the last N days, N weeks and N months. Everything else goes.
# Note the safeguard: the file just written is always kept.
keep="$(mktemp)"; trap 'rm -f "$tmp" "$tmp.enc" "$keep"' EXIT
list_dumps() { find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'smash-*.dump' -o -name 'smash-*.dump.enc' \) | sort; }
list_dumps | sort -r | while read -r f; do
  s="$(basename "$f" | sed -E 's/^smash-([0-9]{8})T([0-9]{6})Z.*/\1 \2/')"; d="${s% *}"
  echo "$f ${d} $(date -u -d "${d:0:4}-${d:4:2}-${d:6:2}" +%G-W%V) ${d:0:6}"
done | awk -v kd="$KEEP_DAILY" -v kw="$KEEP_WEEKLY" -v km="$KEEP_MONTHLY" '
  { f=$1; day=$2; wk=$3; mo=$4;
    if (!(day in sd) && nd < kd) { sd[day]=1; nd++; print f }
    if (!(wk in sw) && nw < kw) { sw[wk]=1; nw++; print f }
    if (!(mo in sm) && nm < km) { sm[mo]=1; nm++; print f } }' | sort -u > "$keep"
echo "$(cd "$(dirname "$final")" && pwd)/$(basename "$final")" >> "$keep"
pruned=0
while read -r f; do
  if ! grep -qxF "$f" "$keep"; then rm -f "$f" "$f.sha256" "$f.counts.json"; pruned=$((pruned+1)); fi
done < <(list_dumps)

record_run backup true "$started" "$(basename "$final")" "$bytes" "$sha" "{\"pruned\":$pruned,\"encrypted\":$([ -n "${BACKUP_ENCRYPT_PASSPHRASE_FILE:-}" ] && echo true || echo false),\"uploaded\":$([ -n "${BACKUP_UPLOAD_CMD:-}" ] && echo true || echo false)}"
ping_url "${HEALTHCHECK_BACKUP_URL:-}"
echo "backup ok: $final ($bytes bytes, sha256 $sha, pruned $pruned old)"
