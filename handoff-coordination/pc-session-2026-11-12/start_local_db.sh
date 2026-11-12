#!/usr/bin/env bash
# Make the local Supabase test database ready (owner's PC). Safe to run any time; it only does what is missing.
#   1. Docker Desktop running (starts it and waits, if not).
#   2. The local stack up with the flags that work on this PC (CLI 3.x on Windows: edge-runtime and the other
#      extras can't/needn't run — see memory local-supabase-stack).
#   3. Only db + auth left running (the rest are stopped to save memory; `supabase start` brings them back).
#   4. Says whether the repo has migrations the local database hasn't applied, and runs one smoke suite.
# Usage: bash C:/Users/pc1/desktop/files/pc-wt/start_local_db.sh
set -u
REPO=/c/Users/pc1/desktop/files/unified-business-hub-fixed-v5
SUPABASE="supabase"
EXCLUDE="edge-runtime,studio,imgproxy,logflare,vector,mailpit"

say() { printf '%s\n' "$*"; }

# 1. Docker
if ! docker info >/dev/null 2>&1; then
  say "Docker isn't running — starting Docker Desktop…"
  "/c/Program Files/Docker/Docker/Docker Desktop.exe" >/dev/null 2>&1 &
  for i in $(seq 1 90); do docker info >/dev/null 2>&1 && break; sleep 2; done
  docker info >/dev/null 2>&1 || { say "FAIL: Docker Desktop did not come up within 3 minutes. Open it by hand and run this again."; exit 1; }
  say "Docker is up."
fi

# 2. The stack (db container running = already up; unless-stopped brings db + auth back with Docker)
DB=$(docker ps --format '{{.Names}}' | grep -m1 '^supabase_db_' || true)
if [ -z "$DB" ]; then
  say "Starting the local Supabase stack (first start after a reset can take a few minutes)…"
  if ! (cd "$REPO" && $SUPABASE start -x "$EXCLUDE" 2>&1 | grep -vE 'key|KEY|secret|SECRET|assword|JWT|jwt|sb_publishable|sb_secret|Applying migration|NOTICE|Pull|Digest|Download|Waiting|Extracting|Verifying' | tail -6); then
    say "FAIL: supabase start failed (see above)."; exit 1
  fi
  DB=$(docker ps --format '{{.Names}}' | grep -m1 '^supabase_db_' || true)
  [ -z "$DB" ] && { say "FAIL: no supabase_db_* container after start."; exit 1; }
fi

# 3. Keep only db + auth running
EXTRA=$(docker ps --format '{{.Names}}' | grep -E '^supabase_(kong|pg_meta|realtime|rest|storage)_' || true)
[ -n "$EXTRA" ] && docker stop $EXTRA >/dev/null && say "Stopped the containers the suites don't need."

for i in $(seq 1 30); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$DB" 2>/dev/null)" = "healthy" ] && break; sleep 2
done

# 4. Migrations and a smoke suite
APPLIED=$(docker exec "$DB" psql -U postgres -tA -c "select count(*) || ' ' || max(version) from supabase_migrations.schema_migrations" 2>/dev/null)
FILES=$(ls "$REPO"/supabase/migrations/*.sql | wc -l)
LAST=$(ls "$REPO"/supabase/migrations/*.sql | tail -1 | xargs basename | cut -d_ -f1)
say "Local database: $DB — migrations applied: ${APPLIED:-?} | in this checkout: $FILES (latest $LAST)"
if [ "${APPLIED%% *}" != "$FILES" ] || [ "${APPLIED##* }" != "$LAST" ]; then
  say "NOTE: the checkout's migrations differ from the database's. To rebuild from scratch: (cd $REPO && supabase db reset)"
fi
bash /c/Users/pc1/desktop/files/pc-wt/run_suite.sh money_functions_regression.sql && say "READY." || { say "Smoke suite failed — see above."; exit 1; }
