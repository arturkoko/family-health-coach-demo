#!/usr/bin/env bash
set -euo pipefail

: "${COACH_DB_CONTAINER:?Set the PostgreSQL container name}"
: "${COACH_DB_ADMIN:?Set the PostgreSQL administrator role}"

umask 077
base=/etc/family-health-coach
install -d -m 700 "$base"
if [[ ! -s "$base/database-password" ]]; then
  openssl rand -hex 32 > "$base/database-password"
fi
{
  printf "\\set coach_password '%s'\n" "$(cat "$base/database-password")"
  cat <<'SQL'
SELECT 'CREATE ROLE family_health_coach LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='family_health_coach') \gexec
ALTER ROLE family_health_coach PASSWORD :'coach_password';
SQL
} | docker exec -i "$COACH_DB_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U "$COACH_DB_ADMIN" -d postgres
