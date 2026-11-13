#!/usr/bin/env bash
# WP1b mutation check after fix round 2 — runs in the fix-2 worktree (the main checkout is untouched).
cd /c/Users/pc1/desktop/files/pc-wt/wp1b-fix2 || exit 1
T="src/test/help-assistant-persona-guides.test.tsx src/test/help-assistant-provider-lookup.test.tsx src/test/help-assistant.test.tsx src/test/help-library-honesty.test.tsx src/test/help-assistant-answers.test.tsx src/test/help-capabilities.test.ts src/test/help-caps.test.ts src/test/help-ai-errors.test.ts src/test/help-error-lead.test.ts"
mut() { local name="$1" file="$2" old="$3" new="$4"
  OLD="$old" NEW="$new" perl -0pi -e 'my $o=$ENV{OLD}; my $n=$ENV{NEW}; $c = s/\Q$o\E/$n/; END { exit($c ? 0 : 3) }' "$file"
  if [ $? -ne 0 ] || git diff --quiet -- "$file"; then echo "NOAPPLY  $name"; git checkout -q -- "$file"; return; fi
  if timeout 900 npx vitest run $T --maxWorkers=3 >/dev/null 2>&1; then echo "SURVIVED $name"; else echo "KILLED   $name"; fi
  git checkout -q -- "$file"; }
H=src/components/help/HelpAssistant.tsx; S=src/lib/help/search.ts; C=src/lib/help/capabilities.ts
mut L1-verbatim-any-order $S '    from = at + f.length + 1;' ''
mut L2-verbatim-no-majority $S 'return fixed / wordCount(typed) >= 0.6;' 'return true;'
mut L3-no-lead-in-strip $S 'for (let m = LEAD_IN.exec(q); m && m[0].length < q.length; m = LEAD_IN.exec(q)) q = q.slice(m[0].length);' ''
mut L4-pieces-off $S 'if (pieces.length) return' 'if (false) return'
mut L5-stock-words-count $S 'if (!tokenize(typed).some((w) => !GENERIC.has(w) && !STOCK.has(w))) return false;' ''
mut L6-one-word-piece $S 'if (wordCount(typed) < 2) return false;' ''
mut L7-shortest-wins $S 'fixedFragments(b).join(" ").length - fixedFragments(a).join(" ").length' 'fixedFragments(a).join(" ").length - fixedFragments(b).join(" ").length'
mut L8-verbatim-two-words $S 'if (fixed < 3) return false;' 'if (fixed < 2) return false;'
mut L9-piece-any-overlap $S 'return fixedFragments(e).some((f) => ` ${f} `.includes(` ${typed} `));' 'return fixedFragments(e).some((f) => tokenize(typed).some((w) => tokenize(f).includes(w)));'
mut L10-label-always-saw $H '(lead.verbatim ? "The message you saw" : "If you saw this message")' '"The message you saw"'
mut L11-lead-not-rendered $H '{lead && (' '{false && lead && ('
echo DONE
