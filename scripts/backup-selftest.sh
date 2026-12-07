#!/usr/bin/env bash
# End-to-end self-test of the backup tooling against the database in DATABASE_URL (read-only on it, plus BackupRun rows):
# plain backup + restore, encrypted backup + restore, wrong passphrase refused, corruption detected, retention policy.
set -uo pipefail
cd "$(dirname "$0")/.."
export BACKUP_DIR="$(mktemp -d)"; pass="$(mktemp)"; head -c 32 /dev/urandom | base64 > "$pass"
fails=0
expect() { local name="$1" want="$2"; shift 2; "$@" >/tmp/selftest.out 2>&1; local rc=$?; if { [ "$want" = ok ] && [ $rc = 0 ]; } || { [ "$want" = fail ] && [ $rc != 0 ]; }; then echo "PASS $name"; else echo "FAIL $name (rc=$rc)"; tail -3 /tmp/selftest.out; fails=$((fails+1)); fi; }

expect "plain backup" ok scripts/backup.sh
expect "restore test of plain backup into scratch db" ok scripts/restore-test.sh
export BACKUP_ENCRYPT_PASSPHRASE_FILE="$pass"
sleep 1
expect "encrypted backup" ok scripts/backup.sh
enc="$(ls "$BACKUP_DIR"/*.enc | head -1)"
expect "encrypted dump contains no readable SQL" ok bash -c "! strings '$enc' | grep -q 'CREATE TABLE'"
expect "restore test of encrypted backup" ok scripts/restore-test.sh "$enc"
head -c 32 /dev/urandom | base64 > "$pass.wrong"
expect "wrong passphrase is refused" fail env BACKUP_ENCRYPT_PASSPHRASE_FILE="$pass.wrong" scripts/restore-test.sh "$enc"
cp "$enc" "$BACKUP_DIR/smash-20200101T000000Z.dump.enc"; cp "$enc.sha256" "$BACKUP_DIR/smash-20200101T000000Z.dump.enc.sha256"
printf 'x' >> "$BACKUP_DIR/smash-20200101T000000Z.dump.enc"
expect "corrupt backup is detected by checksum" fail scripts/restore-test.sh "$BACKUP_DIR/smash-20200101T000000Z.dump.enc"
rm -f "$BACKUP_DIR"/smash-20200101T000000Z.*

# Retention: 40 synthetic daily files over ~40 days plus 14 months of monthly ones; keep 3 daily / 2 weekly / 2 monthly.
for i in $(seq 1 40); do d="$(date -u -d "-$i days" +%Y%m%d)"; : > "$BACKUP_DIR/smash-${d}T030000Z.dump"; done
for i in $(seq 2 14); do d="$(date -u -d "-$i months" +%Y%m15)"; : > "$BACKUP_DIR/smash-${d}T030000Z.dump"; done
unset BACKUP_ENCRYPT_PASSPHRASE_FILE
sleep 1
BACKUP_KEEP_DAILY=3 BACKUP_KEEP_WEEKLY=2 BACKUP_KEEP_MONTHLY=2 scripts/backup.sh >/dev/null 2>&1
left="$(find "$BACKUP_DIR" -maxdepth 1 -name 'smash-*.dump' -o -maxdepth 1 -name 'smash-*.dump.enc' | wc -l)"
if [ "$left" -le 8 ] && [ "$left" -ge 4 ]; then echo "PASS retention thins 54 old files to $left (3 daily + 2 weekly + 2 monthly, overlaps merged)"; else echo "FAIL retention left $left files"; fails=$((fails+1)); fi
newest="$(find "$BACKUP_DIR" -maxdepth 1 -name 'smash-*.dump' | sort | tail -1)"
[ "$(date -u +%Y%m%d)" = "$(basename "$newest" | sed -E 's/smash-([0-9]{8}).*/\1/')" ] && echo "PASS newest backup always kept" || { echo "FAIL newest not kept"; fails=$((fails+1)); }
rm -rf "$BACKUP_DIR" "$pass" "$pass.wrong"
[ "$fails" = 0 ] && echo "backup self-test passed" || echo "$fails backup self-test check(s) failed"
exit "$fails"
