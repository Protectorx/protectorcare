#!/usr/bin/env bash
# Run the SQL regression suites against the plain-Postgres database built by build.sh, with the same wrapper
# CI uses (reset role + immediate overlap check before a suite's final rollback).
# Usage: bash backend/db/test.sh [suite.sql ...]   (no arguments = every suite named in db-regression.yml)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
C=protectorcare_db
if [ $# -gt 0 ]; then SUITES="$*"; else
  SUITES=$(grep -oE '[a-z0-9_]+\.sql' "$REPO/.github/workflows/db-regression.yml" | sort -u)
fi
pass=0; fail=0; failed=""
for t in $SUITES; do
  src="$REPO/supabase/tests/$t"
  [ -f "$src" ] || continue
  last=$(grep -n -v '^[[:space:]]*$' "$src" | tail -n1)
  if [ "$(printf '%s' "${last#*:}" | tr -d '\r')" = "rollback;" ]; then
    body=$(awk -v last="${last%%:*}" 'NR == last { print "reset role;"; print "set constraints public.client_shift_worker_no_overlap immediate;" } { print }' "$src")
  else
    body=$(cat "$src")
  fi
  if out=$(printf '%s\n' "$body" | docker exec -i "$C" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -f - 2>&1); then
    pass=$((pass + 1))
  else
    fail=$((fail + 1)); failed="$failed $t"
    echo "FAIL $t"; printf '%s\n' "$out" | grep -E 'ERROR' | head -2 | cut -c1-400
  fi
done
echo "suites: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
