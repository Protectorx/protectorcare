#!/bin/bash
# usage: run_suite.sh <suite.sql> [proto.sql]
# Runs a HEAD suite in ONE transaction that ends in the suite's own ROLLBACK. If proto is given it is
# applied first inside the same transaction (so the proto DDL is rolled back too).
set -u
suite="$1"; proto="${2:-}"
tmp="$(mktemp --suffix=.sql)"
last="$(grep -n -v '^[[:space:]]*$' "$suite" | tail -n1 | cut -d: -f1)"
{
  echo "begin;"
  [ -n "$proto" ] && echo "\\i $proto"
  awk -v last="$last" 'tolower($0) ~ /^begin;[[:space:]]*$/ && !done { done=1; next }
     NR == last { print "reset role;"; print "set constraints public.client_shift_worker_no_overlap immediate;"; print "\\i /tmp/claude-0/-home-claude/d01abe86-1c2b-5511-b2ef-c91e0be02a49/scratchpad/claims/fix-options/swallow_check.sql" } { print }' "$suite"
} > "$tmp"
out="$(psql postgresql://postgres:postgres@127.0.0.1:56322/postgres -X -v ON_ERROR_STOP=1 -f "$tmp" 2>&1)"; rc=$?
if [ $rc -ne 0 ]; then echo "FAIL $(basename $suite)"; printf '%s\n' "$out" | grep -E 'ERROR|FAIL|CONTEXT' | head -6; else echo "PASS $(basename $suite) :: $(printf '%s\n' "$out" | grep -o "SWALLOW-CHECK.*")"; fi
rm -f "$tmp"
