#!/usr/bin/env bash
# Build the database from scratch on plain Postgres: the compat layer, then every migration in order.
# Stops at the first statement that fails. Usage: bash backend/db/build.sh   (Docker must be running)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
C=protectorcare_db
docker compose -f "$HERE/compose.yaml" up -d --wait db >/dev/null 2>&1 || { echo "FAIL: could not start $C"; exit 1; }
psql() { docker exec -i "$C" psql -U postgres -v ON_ERROR_STOP=1 -q "$@"; }

# Text sorts by the ICU en-US rules, as the schema and its suites were written for (not the C or libc order).
psql -d template1 -c "drop database if exists postgres with (force)"   -c "create database postgres template template0 encoding 'UTF8' locale 'en_US.utf8' locale_provider icu icu_locale 'en-US'" >/dev/null || exit 1
docker cp "$HERE/compat" "$C://tmp/" >/dev/null
for f in "$HERE"/compat/*.sql; do
  out=$(docker exec "$C" psql -U postgres -v ON_ERROR_STOP=1 -q -f "//tmp/compat/$(basename "$f")" 2>&1) \
    || { echo "FAIL compat/$(basename "$f")"; printf '%s\n' "$out" | grep -E 'ERROR|LINE|DETAIL|HINT' | head -6; exit 1; }
done
# Development logins for the API and its sign-in service. A deployment sets its own passwords; these only ever exist on 127.0.0.1.
psql -c "alter role authenticator password 'authenticator'" -c "alter role supabase_auth_admin password 'auth_admin'" -c "alter role rest_authenticator password 'rest_authenticator'" >/dev/null || exit 1
echo "compat layer applied"

# The four platform extensions are replaced by the compat layer; their CREATE EXTENSION lines are skipped.
SKIP='^[[:space:]]*create[[:space:]]+extension[[:space:]]+(if[[:space:]]+not[[:space:]]+exists[[:space:]]+)?(pg_cron|pg_net|pgmq|supabase_vault)\b'
n=0
for f in "$REPO"/supabase/migrations/*.sql; do
  out=$(sed -E "s/$SKIP.*\$/-- (extension provided by backend\/db\/compat)/I" "$f" | psql -f - 2>&1) \
    || { echo "FAIL $(basename "$f")  (after $n migrations)"; printf '%s\n' "$out" | grep -E 'ERROR|LINE|DETAIL|HINT|CONTEXT' | head -8; exit 1; }
  n=$((n + 1))
done
docker compose -f "$HERE/compose.yaml" up -d rest >/dev/null 2>&1
# The data API reads the schema when it starts, so it is restarted onto the rebuilt database.
docker compose -f "$HERE/compose.yaml" restart rest >/dev/null 2>&1 || { echo "FAIL: could not restart the data API"; exit 1; }
echo "OK: $n migrations applied"
