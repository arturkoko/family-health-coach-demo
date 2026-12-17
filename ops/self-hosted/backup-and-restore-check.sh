#!/usr/bin/env bash
set -euo pipefail

: "${COACH_DB_CONTAINER:?Set the PostgreSQL container name}"
: "${COACH_DB_ADMIN:?Set the PostgreSQL administrator role}"

mode="${1:-rehearsal}"
case "$mode" in rehearsal|cutover) ;; *) exit 64 ;; esac
umask 077
work="$(mktemp -d)"
pending=
trap 'rm -rf -- "$work"; if [[ -n "$pending" ]]; then rm -f -- "$pending"; fi' EXIT
base=/etc/family-health-coach
key="$base/backup.key"
install -d -m 700 "$base"
if [[ ! -s "$key" ]]; then
  openssl rand -base64 48 > "$key"
  chmod 600 "$key"
fi
backup_at="$(date -u +%Y%m%dT%H%M%SZ)"
file="health_data_${mode}_${backup_at}.dump.enc"
: "${COACH_BACKUP_DIR:?Set the directory for encrypted backups}"
[[ "$COACH_BACKUP_DIR" = /* && -d "$COACH_BACKUP_DIR" ]] || {
  printf '%s\n' 'Use an existing absolute backup directory.' >&2
  exit 64
}
archive="$COACH_BACKUP_DIR/$file"
docker exec "$COACH_DB_CONTAINER" pg_dump -U "$COACH_DB_ADMIN" -d health_data -Fc > "$work/health.dump"
pending="$(mktemp "$COACH_BACKUP_DIR/.fhc-backup.XXXXXXXX")"
openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 -in "$work/health.dump" -out "$pending" -pass "file:$key"
ln -- "$pending" "$archive"
cp -- "$archive" "$work/downloaded"
cmp "$pending" "$work/downloaded"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$work/downloaded" -out "$work/restored.dump" -pass "file:$key"
cmp "$work/health.dump" "$work/restored.dump"

test_db="fhc_restorecheck_$(date -u +%Y%m%dt%H%M%S)_$$"
docker exec "$COACH_DB_CONTAINER" createdb -U "$COACH_DB_ADMIN" -O health_app "$test_db"
docker exec -i "$COACH_DB_CONTAINER" pg_restore -U "$COACH_DB_ADMIN" --exit-on-error --single-transaction -d "$test_db" < "$work/restored.dump"
docker exec -i "$COACH_DB_CONTAINER" psql -X -U "$COACH_DB_ADMIN" -d "$test_db" -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT 'verified legacy tables=' || count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN
  ('ingest_batches','health_daily_metrics','health_daily_rollups','workouts','health_sync_status');
SELECT 'legacy rows=' || (SELECT count(*) FROM ingest_batches) + (SELECT count(*) FROM health_daily_metrics) +
  (SELECT count(*) FROM health_daily_rollups) + (SELECT count(*) FROM workouts);
SQL
printf 'archive=%s\nrestored_database=%s\nsha256=%s\n' "$archive" "$test_db" "$(sha256sum "$archive" | cut -d ' ' -f1)"
