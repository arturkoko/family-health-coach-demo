#!/usr/bin/env bash
set -euo pipefail

: "${COACH_DB_CONTAINER:?Set the PostgreSQL container name}"
: "${COACH_DB_ADMIN:?Set the PostgreSQL administrator role}"

database="${1:?Pass health_data or a disposable fhc_restorecheck database}"
case "$database" in health_data|fhc_restorecheck_*) ;; *) exit 64 ;; esac
if [[ "$database" == health_data && "${2:-}" != --apply-verified-cutover ]]; then
  printf '%s\n' 'Refusing live migration without the explicit cutover flag.' >&2
  exit 64
fi
cd "$(dirname "$0")/../.."
{
  cat db/production/prepare-installed-health.sql
  for migration in db/migrations/000[1-7]_*.sql; do
    cat "$migration"
  done
  cat db/production/runtime-role.sql
} | docker exec -i "$COACH_DB_CONTAINER" psql -X -v ON_ERROR_STOP=1 --single-transaction -f - -U "$COACH_DB_ADMIN" -d "$database"
