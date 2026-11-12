#!/usr/bin/env bash
# Usage: ci_poll.sh <pr> <head_sha>. Waits until every check run on the head is completed (max ~60 min),
# then prints each check, an overall verdict, and the PR's head/mergeable state. Read-only.
set -u
PR=$1; SHA=$2; R=repos/Protectorx/protectorcare
for i in $(seq 1 120); do
  J=$(gh api "$R/commits/$SHA/check-runs?per_page=100" 2>/dev/null) || { sleep 30; continue; }
  TOTAL=$(echo "$J" | jq '.check_runs|length')
  PENDING=$(echo "$J" | jq '[.check_runs[]|select(.status!="completed")]|length')
  if [ "$TOTAL" -ge 6 ] && [ "$PENDING" -eq 0 ]; then break; fi
  sleep 30
done
echo "$J" | jq -r '.check_runs[]|[.name,.status,(.conclusion//"-")]|join(" | ")'
BAD=$(echo "$J" | jq '[.check_runs[]|select(.status!="completed" or (.conclusion|IN("success","skipped","neutral")|not))]|length')
[ "$BAD" -eq 0 ] && echo success || echo "NOT_GREEN ($BAD)"
gh api "$R/pulls/$PR" --jq '{head:.head.sha,mergeable,mergeable_state}'
