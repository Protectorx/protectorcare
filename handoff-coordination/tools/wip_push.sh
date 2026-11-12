#!/bin/bash
# Commit + push each in-progress task branch as a WIP snapshot (pre-commit hook runs; never bypassed).
msg() { printf '%s\n\n%s\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_01NyeZFuAc7qvfFRTe1T8bDV\n' "$1" "$2"; }
for spec in "/home/claude/protectorcare|Subcontractor claims: fix round 2 in progress (snapshot)" \
            "/home/claude/protectorcare-t5|Two-person identity: work in progress (snapshot)" \
            "/home/claude/protectorcare-help|Helpdesk chatbot fixes: work in progress (snapshot)" \
            "/home/claude/protectorcare-t12|Cross-tenant write ties: merge step fixes (snapshot)" \
            "/home/claude/protectorcare-docs|Platform docs: work in progress (snapshot)"; do
  d=${spec%%|*}; title=${spec#*|}; b=$(git -C "$d" branch --show-current)
  echo "=== $d [$b]"
  if [ -z "$(git -C "$d" status --porcelain)" ]; then echo "clean"; continue; fi
  git -C "$d" add -A supabase src docs .github
  if (cd "$d" && msg "$title" "Saved while the fix agents work; the PR follows once review passes." | git commit -q -F -) > "$d.wip_commit.log" 2>&1; then
    for i in 1 2 3 4; do git -C "$d" push -q -u origin "$b" 2>/dev/null && break || sleep $((2**i)); done
    echo "committed+pushed $(git -C "$d" rev-parse --short HEAD); left uncommitted: $(git -C "$d" status --porcelain | wc -l)"
  else
    echo "COMMIT REFUSED (pre-commit hook) — see $d.wip_commit.log; work stays on disk"; tail -5 "$d.wip_commit.log"
    git -C "$d" reset -q
  fi
done
