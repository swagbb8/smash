#!/usr/bin/env bash
# Shared helpers for backup.sh and restore-test.sh. Source this file; do not run it.

load_database_url() {
  if [ -z "${DATABASE_URL:-}" ] && [ -f "${ENV_FILE:-.env}" ]; then
    DATABASE_URL="$(grep -E '^DATABASE_URL=' "${ENV_FILE:-.env}" | head -1 | cut -d= -f2- | tr -d '"')"
  fi
  [ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL is not set" >&2; exit 2; }
  # libpq does not understand Prisma's ?schema=... query parameter.
  PG_URL="${DATABASE_URL%%\?*}"
  export PG_URL
}

# URL for the maintenance database on the same server (used to create/drop scratch databases).
admin_url() { echo "${PG_URL%/*}/postgres"; }

now_utc() { date -u +%Y%m%dT%H%M%SZ; }

sha256_of() { sha256sum "$1" | cut -d' ' -f1; }

# Records a row in BackupRun. Failure to record never fails the job; it is reported on stderr.
record_run() { # kind ok startedAt file bytes sha detailjson
  psql "$PG_URL" -v ON_ERROR_STOP=1 -q \
    -v kind="$1" -v ok="$2" -v started="$3" -v file="$4" -v bytes="${5:-0}" -v sha="${6:-}" -v detail="${7:-{\}}" <<'SQL' >/dev/null 2>&1 \
    || echo "warning: could not record BackupRun row (is the schema migrated?)" >&2
INSERT INTO "BackupRun" ("id","kind","ok","startedAt","finishedAt","file","bytes","sha256","detail")
VALUES (gen_random_uuid()::text, :'kind', :'ok'::boolean, :'started'::timestamp, now() at time zone 'utc', NULLIF(:'file',''), NULLIF(:'bytes','0')::bigint, NULLIF(:'sha',''), :'detail'::jsonb);
SQL
}

ping_url() { [ -n "${1:-}" ] && curl -fsS -m 10 -o /dev/null "$1" || true; }
