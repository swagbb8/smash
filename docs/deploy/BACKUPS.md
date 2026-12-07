# Backups

Scripts: `scripts/backup.sh`, `scripts/restore-test.sh`, `scripts/backup-selftest.sh`. Needs `pg_dump`/`pg_restore`/`psql` 16 or newer and, for the restore test, `CREATEDB` on the server.

## What a backup run does
1. Records row counts of every table (used later to check the restore).
2. `pg_dump --format=custom` (compressed), then `pg_restore --list` to prove the file is readable.
3. Optional AES-256 encryption with a passphrase file (`BACKUP_ENCRYPT_PASSPHRASE_FILE`, `openssl enc -aes-256-cbc -pbkdf2`). **Encrypt anything that leaves the machine: dumps contain customer names, addresses and emails.**
4. Writes `<file>.sha256` and `<file>.counts.json`; optional off-site copy through `BACKUP_UPLOAD_CMD` (for example `rclone copyto`, `aws s3 cp --endpoint-url <B2 endpoint>`; the file path is appended as the last argument).
5. Applies the retention policy, records a `BackupRun` row (shown on `/admin/alerts` and the setup checklist), and pings `HEALTHCHECK_BACKUP_URL` on success.

## Retention policy
Default `BACKUP_KEEP_DAILY=14`, `BACKUP_KEEP_WEEKLY=8`, `BACKUP_KEEP_MONTHLY=12`. A file is kept if it is the newest of its day among the last 14 days, the newest of its ISO week among the last 8 weeks, or the newest of its month among the last 12 months. The backup just written is never pruned. Result: about 25 files, covering 14 days of daily restore points and one year of monthly ones. The local copy is a convenience; **the off-site copy is the real backup**, apply a lifecycle rule there too.
Size: about 0.5 MB for the 2,000-product dev database; extrapolating from COST_PLAN.md, a 1M-listing database is a few GB per dump, so 25 files is tens of GB: use B2 (about $7/TB-month) rather than the VPS disk.

## Schedule
- systemd: `smash-backup.timer` nightly 03:15 (+ random 10 min), `smash-restore-test.timer` Sundays 04:30.
- cron: `deploy/cron/smash.crontab`.
- Docker: `docker compose --profile backup up -d` (daily loop inside a container, files in `./backups`).
- Netlify/managed DB: run the script from any always-on machine or a scheduled CI job with the direct database URL. The alert page warns when no backup succeeded in 26 hours.

## Restore test (really run)
`scripts/restore-test.sh [file]` verifies the checksum, decrypts if needed, creates a **new scratch database** (`smash_restore_test_<time>_<pid>`), restores into it with `--exit-on-error`, checks every table is readable, migrations are present and row counts match the pre-dump counts (tolerance max(25 rows, 5%) because writes continue during a dump), drops the scratch database, and records a `restore-test` row. It never writes to the live database except the `BackupRun` result row.

Result of the self-test run on 2026-12-07 against the dev database (`scripts/backup-selftest.sh`, all passed):
plain backup and restore (37 tables, 12 migrations, 0 count differences); encrypted backup and restore; the encrypted dump contains no readable SQL; a wrong passphrase is refused; a corrupted file is rejected by its checksum; retention thinned 54 synthetic files to 4 and kept the newest.

## Restoring for real
```bash
# 1. Stop writers: systemctl stop smash-web smash-worker  (or docker compose stop web worker)
# 2. Decrypt if needed: openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:/path/passphrase -in smash-XXXX.dump.enc -out restore.dump
# 3. Create an empty database and restore:  createdb smash_new && pg_restore --no-owner --dbname smash_new restore.dump
# 4. Point DATABASE_URL at smash_new, start the services, check /api/ready and /admin/alerts.
```
`SECRETS_KEY` is **not** in the backup. Without it every stored supplier/Stripe/email credential is unreadable, so keep it in a password manager and with your off-site backups' secrets, but not in the same place as the dumps.
