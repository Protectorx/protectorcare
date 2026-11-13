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
# round 2
mut R1-effect-on-user-object $H '}, [uid, onProviderPortal, spaceAttempt]);' '}, [user, onProviderPortal, spaceAttempt]);'
mut R2-recheck-clears-answer $H '    setSpaceChecking(true);
    void Promise.resolve(dbRpc<unknown>("get_my_subcontractor_context"))' '    setSpaceChecking(true); setSpace(null);
    void Promise.resolve(dbRpc<unknown>("get_my_subcontractor_context"))'
mut R3-stale-answer-used $H 'const spaceForMe = space && space.uid === uid ? space : null;' 'const spaceForMe = space;'
mut R4-lookup-not-in-offer $H 'withheldScreens, lookupFailed: !!lookup,' 'withheldScreens, lookupFailed: false,'
mut R5-lookup-miss-logged $H 'if (offer.cantAnswer !== "lookup_failed") {' 'if (true) {'
mut R6-hidden-claim-always $H '{hiddenByLookup > 0 ?' '{hiddenByLookup >= 0 ?'
mut R7-no-checking-status $H '{checking && <p role="status" className="text-xs text-muted-foreground">Checking again…</p>}' ''
mut R8-second-failure-silent $H '{attempts > 0 && !checking ?' '{false ?'
mut R9-retry-while-checking $H 'onClick={() => { if (!checking) onRetry(); }}' 'onClick={onRetry}'
mut R10-no-open-after-retry $H 'initiallyOpen={openAfterRetry} />' 'initiallyOpen={false} />'
mut R11-verbatim-any-order $S '    from = at + f.length + 1;' ''
mut R12-verbatim-no-majority $S 'return fixed / wordCount(typed) >= 0.6;' 'return true;'
mut R13-no-lead-in-strip $S 'for (let m = LEAD_IN.exec(q); m && m[0].length < q.length; m = LEAD_IN.exec(q)) q = q.slice(m[0].length);' ''
mut R14-no-truncated-paste $S 'if (starts.length) return' 'if (false) return'
mut R15-no-half-coverage $S 'best.shared.length / q.length < 0.5' 'best.shared.length / q.length < 0'
mut R16-quoteOnly-ignored $S 'if (opts.quoteOnly || q.length === 0) return null;' 'if (q.length === 0) return null;'
mut R17-no-typo-correction $S 'const q = Array.from(new Set(correctTypos(tokenize(query), vocab)));' 'const q = Array.from(new Set(tokenize(query)));'
mut R18-any-full-stop-dropped $S '(?:\.(?=\s*$))?/g;' '\.?/g;'
mut R19-short-guard-off $H 'if (redactQuestion(question).length < HELP_MIN_QUESTION) {' 'if (false) {'
mut R20-ids-not-unique $H 'const headingId = `help-guide-${guide.id}-${useId().replace(/:/g, "")}`;' 'const headingId = `help-guide-${guide.id}`;'
mut R21-no-list-role $H '<ul role="list" className="space-y-1.5">' '<ul className="space-y-1.5">'
mut R22-sr-text-changed $H '<span className="sr-only select-none"> (a detail) </span>' '<span className="sr-only">details</span>'
mut R23-label-always-saw $H '(lead.verbatim ? "The message you saw" : "If you saw this message")' '"The message you saw"'
mut R24-lookup-copy-generic $C '    : o.lookupFailed ? "lookup_failed"
' ''
mut R25-short-opens-composer $H '        : { kind: "none", question, noAnswers: true });
      return;' '        : { kind: "none", question, noAnswers: true });
      setComposing(true); return;'
# carried from round 1 (texts unchanged)
mut M1-caps-ignored $H 'const visible = guidesFor({ ...filter, entityCaps: caps });' 'const visible = guidesFor({ ...filter, entityCaps: { pmAdmin: true, owner: true } });'
mut M3-whole-catalogue $H 'catalogue: pickerCatalogue(question, visible).map' 'catalogue: visible.map'
mut M8-panel-personas $H '    personas: answerPersonas, roles, enabledModules, surface: "desktop" as const,' '    personas, roles, enabledModules, surface: "desktop" as const,'
mut M19-invalid-ends-session $H 'new Set(["unknown", "invalid_help_request"])' 'new Set(["unknown"])'
mut M27-old-rpc $H 'dbRpc<unknown>("get_my_subcontractor_context")' 'dbRpc<unknown>("get_my_space")'
echo DONE
