#!/usr/bin/env bash
# WP1b mutation check, after fix round 1. Applies each mutant, runs the help tests, restores.
cd /c/Users/pc1/desktop/files/unified-business-hub-fixed-v5 || exit 1
T="src/test/help-assistant-persona-guides.test.tsx src/test/help-assistant.test.tsx src/test/help-library-honesty.test.tsx src/test/help-assistant-answers.test.tsx src/test/help-capabilities.test.ts src/test/help-caps.test.ts src/test/help-ai-errors.test.ts src/test/help-error-lead.test.ts"
mut() { # name file old new
  local name="$1" file="$2" old="$3" new="$4"
  OLD="$old" NEW="$new" perl -0pi -e 'my $o=$ENV{OLD}; my $n=$ENV{NEW}; $c = s/\Q$o\E/$n/; END { exit($c ? 0 : 3) }' "$file"
  if [ $? -ne 0 ] || git diff --quiet -- "$file"; then echo "NOAPPLY  $name"; git checkout -q -- "$file"; return; fi
  if timeout 900 npx vitest run $T --maxWorkers=4 >/dev/null 2>&1; then echo "SURVIVED $name"; else echo "KILLED   $name"; fi
  git checkout -q -- "$file"
}
H=src/components/help/HelpAssistant.tsx
S=src/lib/help/search.ts
mut M1-caps-ignored $H 'entityCaps: caps, isPrtcasOperator,' 'entityCaps: { pmAdmin: true, owner: true }, isPrtcasOperator,'
mut M2-operator-always $H 'entityCaps: caps, isPrtcasOperator,' 'entityCaps: caps, isPrtcasOperator: true,'
mut M3-whole-catalogue $H 'catalogue: pickerCatalogue(question, visible).map' 'catalogue: visible.map'
mut M6-explainer-as-steps $H 'guide.kind === "explainer" ?' 'false ?'
mut M7-space-owner-always $H 'spaceOwner={onProviderPortal && !!space && "owner" in space && space.owner}' 'spaceOwner={true}'
mut M8-panel-personas $H 'personas: answerPersonas, roles, enabledModules, surface: "desktop",' 'personas, roles, enabledModules, surface: "desktop",'
mut M9-old-library-version $H 'import { HELP_LIBRARY_VERSION } from "@/lib/help/library";' 'import { HELP_LIBRARY_VERSION } from "@/lib/help/guides";'
mut M10-sections-ignored $H 'entitySections: helpEntitySectionIds(entities, caps),' 'entitySections: ["claims","invoices","notes","team"],'
mut M11-staff-note $H ': visible.length > 0
                              ? "Try other words' ': staff
                              ? "Try other words'
mut M12-starters-any-persona src/lib/help/capabilities.ts 'for (const p of personas) {' 'for (const p of Object.keys(HELP_STARTERS) as HelpPersona[]) {'
mut M13-caps-inactive-admin src/lib/help/help-caps.ts '  m.status === "active" && typeof m.member_role' '  typeof m.member_role'
mut M14-lead-not-rendered $H '{lead && (' '{false && lead && ('
mut M15-when-dropped $H '{guide.when && guide.when.length > 0 && (' '{false && guide.when && ('
mut M16-invalid-unmapped src/lib/help/ai-errors.ts '    if (body?.error === "invalid_help_request") return { code: "invalid_help_request" };' ''
mut M17-catalogue-unranked $S '.sort((a, b) => b.score - a.score || a.guide.title.localeCompare(b.guide.title))
    .slice(0, Math.max(0, limit))' '.slice(0, Math.max(0, limit))'
mut M18-short-question-sent $H 'if (redactQuestion(question).length < HELP_MIN_QUESTION) {' 'if (false) {'
mut M19-invalid-ends-session $H 'new Set(["unknown", "invalid_help_request"])' 'new Set(["unknown"])'
mut M20-verbatim-always $S 'return fragments.every((f) => q.includes(` ${f} `));' 'return true;'
mut M21-own-match-ignored $S 'return !ownMatch && best.topical ?' 'return best.topical ?'
mut M22-ties-first-wins $S '(cand.verbatim === best.verbatim && cand.shared > best.shared)' 'false'
mut M23-label-always-saw $H '(lead.verbatim ? "The message you saw" : "If you saw this message")' '"The message you saw"'
mut M24-placeholders-unmerged $S '/\{[^}]*\}(?:[\s–—-]*\{[^}]*\})*\.?/g' '/\{[^}]*\}/g'
mut M25-pending-shows-panel $H '  if (onProviderPortal && space === null) return null;' ''
mut M26-failure-shows-panel $H '  if (onProviderPortal && space && "error" in space) {' '  if (false) {'
mut M27-old-rpc $H 'dbRpc<unknown>("get_my_subcontractor_context")' 'dbRpc<unknown>("get_my_space")'
mut M28-verbatim-one-word $S 'if (fragments.join(" ").split(" ").length < 2) return false;' ''
mut M29-generic-leads $S 'return !ownMatch && best.topical ?' 'return !ownMatch ?'
echo DONE
