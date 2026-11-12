#!/bin/bash
# usage: run_probe.sh <probe.sql> <proto.sql|-> ; one transaction, the probe's own ROLLBACK ends it
probe="$1"; proto="$2"; tmp="$(mktemp --suffix=.sql)"
{ echo "\\set ON_ERROR_STOP on"; echo "begin;"; [ "$proto" != "-" ] && echo "\\i $proto";
  awk 'tolower($0) ~ /^begin;[[:space:]]*$/ && !done { done=1; next } { print }' "$probe"; } > "$tmp"
psql postgresql://postgres:postgres@127.0.0.1:56322/postgres -X -v fx=/tmp/claude-0/-home-claude/d01abe86-1c2b-5511-b2ef-c91e0be02a49/scratchpad/claims/t10/fixture.sql -f "$tmp" 2>&1 | grep -E "NOTICE|ERROR|WARNING" | sed 's/^psql:[^:]*:[0-9]*: //'
rm -f "$tmp"
