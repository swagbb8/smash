#!/usr/bin/env bash
# Restores the newest backup (or the file given as $1) into a scratch database, checks it, and drops it.
# Never touches the live database: it only reads DATABASE_URL to find the server and to record the result.
#
#   scripts/restore-test.sh [backup-file]
#
# Needs CREATEDB on the server. Environment: DATABASE_URL, BACKUP_DIR, BACKUP_ENCRYPT_PASSPHRASE_FILE (for .enc files),
# HEALTHCHECK_RESTORE_URL (optional ping on success).
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=lib/pg-common.sh
. scripts/lib/pg-common.sh
load_database_url

BACKUP_DIR="$(mkdir -p "${BACKUP_DIR:-./backups}" && cd "${BACKUP_DIR:-./backups}" && pwd)"
file="${1:-$(find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'smash-*.dump' -o -name 'smash-*.dump.enc' \) | sort | tail -1)}"
started="$(date -u +'%Y-%m-%d %H:%M:%S')"
scratch="smash_restore_test_$(date -u +%Y%m%d%H%M%S)_$$"
work="$(mktemp -d)"
ADMIN="$(admin_url)"
SCRATCH_URL="${PG_URL%/*}/$scratch"

cleanup() { psql "$ADMIN" -q -c "DROP DATABASE IF EXISTS \"$scratch\" WITH (FORCE)" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
fail() { echo "restore test FAILED: $1" >&2; record_run restore-test false "$started" "$(basename "${file:-}")" 0 "" "{\"error\":\"$1\"}"; exit 1; }

[ -n "$file" ] && [ -f "$file" ] || fail "no backup file found in $BACKUP_DIR"
# 1. Integrity: checksum recorded at backup time.
if [ -f "$file.sha256" ]; then
  (cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" >/dev/null) || fail "checksum mismatch: the backup file is corrupt"
else echo "warning: no .sha256 next to the backup; integrity not checked" >&2; fi

# 2. Decrypt if needed.
dump="$file"
if [[ "$file" == *.enc ]]; then
  [ -n "${BACKUP_ENCRYPT_PASSPHRASE_FILE:-}" ] || fail "backup is encrypted; set BACKUP_ENCRYPT_PASSPHRASE_FILE"
  dump="$work/restore.dump"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$BACKUP_ENCRYPT_PASSPHRASE_FILE" -in "$file" -out "$dump" || fail "decryption failed (wrong passphrase?)"
fi

# 3. Restore into a brand-new scratch database. Any error aborts.
psql "$ADMIN" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$scratch\"" || fail "cannot create scratch database (needs CREATEDB)"
pg_restore --no-owner --no-privileges --exit-on-error --dbname "$SCRATCH_URL" "$dump" || fail "pg_restore reported errors"

# 4. Verify: every table readable, migrations present, row counts agree with those taken just before the dump.
tables="$(psql "$SCRATCH_URL" -Atq -c "SELECT json_object_agg(relname, n) FROM (SELECT c.relname, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r') t")" || fail "restored database is not readable"
ntables="$(echo "$tables" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Object.keys(JSON.parse(s)).length))')"
[ "$ntables" -gt 5 ] || fail "restored database has only $ntables tables"
migrations="$(psql "$SCRATCH_URL" -Atq -c 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL')"
[ "$migrations" -gt 0 ] || fail "no applied migrations in the restored database"

report="$(TABLES="$tables" COUNTS="$( [ -f "$file.counts.json" ] && cat "$file.counts.json" || echo '{}' )" node -e '
const r = JSON.parse(process.env.TABLES), c = JSON.parse(process.env.COUNTS || "{}");
let bad = [], compared = 0;
for (const [t, before] of Object.entries(c)) {
  const after = r[t]; compared++;
  const tol = Math.max(25, before * 0.05);
  if (after === undefined) bad.push(`${t}: table missing`);
  else if (after === 0 && before > 0) bad.push(`${t}: empty after restore (was ${before})`);
  else if (Math.abs(after - before) > tol) bad.push(`${t}: ${before} before dump, ${after} restored`);
}
console.log(JSON.stringify({ tables: Object.keys(r).length, compared, problems: bad, products: r.Product ?? null, orders: r.Order ?? null }));
')"
problems="$(echo "$report" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).problems.length))')"
[ "$problems" = 0 ] || fail "row count check: $report"

record_run restore-test true "$started" "$(basename "$file")" "$(stat -c %s "$file")" "" "$(echo "$report" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const o=JSON.parse(s);o.migrations='"$migrations"';o.scratch="'"$scratch"'";console.log(JSON.stringify(o))})')"
ping_url "${HEALTHCHECK_RESTORE_URL:-}"
echo "restore test PASSED: $(basename "$file") -> scratch db $scratch ($ntables tables, $migrations migrations); scratch db dropped. $report"
