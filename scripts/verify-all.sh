#!/usr/bin/env bash
# Full verification of the current branch: migrations, typecheck, unit/integration tests, build,
# dev seed, and every browser test in e2e/ (files starting with "_" are skipped).
# Usage: scripts/verify-all.sh [port]
# Uses DATABASE_URL from .env and TEST_DATABASE_URL (default smash_market_test). Never touches other DBs.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${1:-3100}"
: "${DATABASE_URL:=$(grep -E '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '"')}"
: "${TEST_DATABASE_URL:=postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public}"
: "${ADMIN_PASSWORD:=test-admin-pass-123}"
# Production boot refuses to start without SECRETS_KEY (src/lib/ops/env.ts). Use the one in .env when present,
# otherwise a throwaway key for this run only (credentials saved during the run are unreadable afterwards).
: "${SECRETS_KEY:=$(grep -E '^SECRETS_KEY=' .env 2>/dev/null | cut -d= -f2- | tr -d '"')}"
[ -n "$SECRETS_KEY" ] || SECRETS_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
export DATABASE_URL TEST_DATABASE_URL ADMIN_PASSWORD SECRETS_KEY
step() { printf '\n=== %s\n' "$1"; }

if curl -sf -o /dev/null "http://localhost:$PORT/"; then
  echo "port $PORT is already serving; stop that server first" >&2; exit 2
fi

step "migrations (dev and test databases)"
npx prisma migrate deploy
DATABASE_URL="$TEST_DATABASE_URL" npx prisma migrate deploy
npx prisma generate >/dev/null

step "typecheck"
npx tsc --noEmit

step "unit and integration tests"
npx vitest run

step "production build"
npx next build

step "dev seed (sandbox products only; idempotent)"
npx tsx scripts/seed.ts 120 >/dev/null

step "browser tests on port $PORT"
setsid npx next start -p "$PORT" > /tmp/verify-server-$PORT.log 2>&1 &
SERVER=$!
trap 'kill -- -"$SERVER" 2>/dev/null || true' EXIT
for _ in $(seq 1 40); do curl -sf -o /dev/null "http://localhost:$PORT/" && break; sleep 1; done
fail=0
for f in e2e/*.mjs; do
  case "$(basename "$f")" in _*) continue;; esac
  echo "--- $f"
  BASE="http://localhost:$PORT" node "$f" || fail=1
done
[ "$fail" = 0 ] && echo "ALL CHECKS PASSED" || echo "SOME BROWSER CHECKS FAILED"
exit "$fail"
