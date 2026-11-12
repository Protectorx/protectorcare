#!/usr/bin/env bash
# Usage: mutate.sh — applies each mutation, runs tests, restores. Prints KILLED/SURVIVED per mutant.
cd /c/Users/pc1/desktop/files/unified-business-hub-fixed-v5 || exit 1
T_PANEL="src/test/help-assistant-persona-guides.test.tsx src/test/help-assistant.test.tsx src/test/help-library-honesty.test.tsx"
T_ALL="$T_PANEL src/test/help-capabilities.test.ts src/test/help-caps.test.ts src/test/help-ai-errors.test.ts"
mut() { # name file old new tests
  local name="$1" file="$2" old="$3" new="$4" tests="$5"
  OLD="$old" NEW="$new" perl -0pi -e 'my $o=$ENV{OLD}; my $n=$ENV{NEW}; $c = s/\Q$o\E/$n/; END { exit($c ? 0 : 3) }' "$file"
  if [ $? -ne 0 ] || git diff --quiet -- "$file"; then echo "NOAPPLY  $name"; git checkout -q -- "$file"; return; fi
  if timeout 600 npx vitest run $tests >/dev/null 2>&1; then echo "SURVIVED $name"; else echo "KILLED   $name"; fi
  git checkout -q -- "$file"
}
H=src/components/help/HelpAssistant.tsx
mut M1-caps-ignored $H 'entityCaps: caps, isPrtcasOperator,' 'entityCaps: { pmAdmin: true, owner: true }, isPrtcasOperator,' "$T_PANEL"
mut M2-operator-always $H 'entityCaps: caps, isPrtcasOperator,' 'entityCaps: caps, isPrtcasOperator: true,' "$T_PANEL"
mut M3-whole-catalogue $H 'catalogue: pickerCatalogue(question, visible).map' 'catalogue: visible.map' "$T_PANEL"
mut M4-error-threshold src/lib/help/search.ts 'coverage >= 0.6' 'coverage >= 0.1' "$T_PANEL"
mut M5-space-error-hidden $H '{spaceError && (' '{false && spaceError && (' "$T_PANEL"
mut M6-explainer-as-steps $H 'guide.kind === "explainer" ?' 'false ?' "$T_PANEL"
mut M7-space-owner-always $H 'spaceOwner={onProviderPortal && !!space && "owner" in space && space.owner}' 'spaceOwner={true}' "$T_PANEL"
mut M8-panel-personas $H 'personas: answerPersonas, roles, enabledModules, surface: "desktop",' 'personas, roles, enabledModules, surface: "desktop",' "$T_PANEL"
mut M9-old-library-version $H 'import { HELP_LIBRARY_VERSION } from "@/lib/help/library";' 'import { HELP_LIBRARY_VERSION } from "@/lib/help/guides";' "$T_PANEL"
mut M10-sections-ignored $H 'entitySections: helpEntitySectionIds(entities, caps),' 'entitySections: ["claims","invoices","notes","team"],' "$T_PANEL"
mut M11-staff-note $H ': visible.length > 0
                              ? "Try other words' ': staff
                              ? "Try other words' "$T_PANEL"
mut M12-starters-any-persona src/lib/help/capabilities.ts 'for (const p of personas) {' 'for (const p of Object.keys(HELP_STARTERS) as HelpPersona[]) {' "$T_ALL"
mut M13-caps-inactive-admin src/lib/help/help-caps.ts '  m.status === "active" && typeof m.member_role' '  typeof m.member_role' "$T_ALL"
mut M14-quoted-not-led $H '{quoted && <GuideError error={quoted} label="The message you saw" />}' '' "$T_PANEL"
mut M15-when-dropped $H '{guide.when && guide.when.length > 0 && (' '{false && guide.when && (' "$T_PANEL"
mut M16-invalid-unmapped src/lib/help/ai-errors.ts '    if (body?.error === "invalid_help_request") return { code: "invalid_help_request" };' '' "$T_ALL"
mut M17-catalogue-unranked src/lib/help/search.ts '.sort((a, b) => b.score - a.score || a.guide.title.localeCompare(b.guide.title))
    .slice(0, Math.max(0, limit))' '.slice(0, Math.max(0, limit))' "$T_PANEL"
echo DONE
