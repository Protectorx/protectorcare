#!/usr/bin/env bash
# Run SQL regression suites against the local Supabase stack exactly as .github/workflows/db-regression.yml
# does (same "reset role + immediate overlap check before the final rollback" wrapper, ON_ERROR_STOP=1), but
# through the db container's own psql — this PC has no psql. Usage: run_suite.sh <suite.sql> [more.sql ...]
# (names relative to supabase/tests/). Exit code 1 if any suite fails.
REPO=/c/Users/pc1/desktop/files/unified-business-hub-fixed-v5
DB=$(docker ps --format '{{.Names}}' | grep -m1 '^supabase_db_')
[ -z "$DB" ] && { echo "no supabase_db_* container running — run 'supabase start' in $REPO"; exit 2; }
failed=0
for t in "$@"; do
  src="$REPO/supabase/tests/$t"
  [ -f "$src" ] || { echo "MISSING $t"; failed=1; continue; }
  tmp="$(mktemp --suffix=.sql)"
  if [ "$(grep -v '^[[:space:]]*$' "$src" | tail -n1 | tr -d '\r')" = "rollback;" ]; then
    awk -v last="$(grep -n -v '^[[:space:]]*$' "$src" | tail -n1 | cut -d: -f1)" \
      'NR == last { print "reset role;"; print "set constraints public.client_shift_worker_no_overlap immediate;" } { print }' "$src" > "$tmp"
  else
    cp "$src" "$tmp"
  fi
  if out="$(docker exec -i "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f - < "$tmp" 2>&1)"; then
    echo "PASS $t  $(printf '%s\n' "$out" | grep -E 'NOTICE|PASS' | tail -1 | cut -c1-140)"
  else
    echo "FAIL $t"; printf '%s\n' "$out" | grep -E 'ERROR|FAIL' | head -5
    failed=1
  fi
  rm -f "$tmp"
done
exit $failed
