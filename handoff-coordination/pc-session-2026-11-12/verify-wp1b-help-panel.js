export const meta = {
  name: 'verify-wp1b-help-panel',
  description: 'Independent review of the WP1b help-panel change: 4 lenses, each finding adversarially verified by 3 skeptics',
  phases: [
    { title: 'Review', detail: 'spec, correctness, test-adequacy (mutation in a worktree), honesty/UX/a11y' },
    { title: 'Verify', detail: '3 independent skeptics per finding; majority refutes = dropped' },
  ],
}

const REPO = 'C:\\Users\\pc1\\desktop\\files\\unified-business-hub-fixed-v5'
const SPEC = 'C:\\Users\\pc1\\AppData\\Local\\Temp\\claude\\ab1a2b211037e064\\6dd2223c-5d72-4904-8513-6e68e79e9fa9\\scratchpad\\DESIGN.md'

const CONTEXT = `
You are reviewing a change in the ProtectorCare repo at ${REPO} (Vite + React + TypeScript; Windows, use Git Bash syntax).
Branch: docs/platform-help-guides-phase2. The change under review is \`git diff d49e8f10..HEAD\` (two commits: 3b2c4927 and 444becf2).
It implements work package WP1b ("Assistant panel changes") of the platform documentation programme. The spec is in ${SPEC}:
read §3.2–3.4 (lines ~496–672) and the WP1b entry in §6 (search for "### WP1b"). WP1a (guide schema, guidesFor options, library.ts) was already merged before this change.

What the change does, by file:
- src/components/help/HelpAssistant.tsx — the floating help panel: shows each persona their guides (was staff-only), fetches get_my_entities member_role on /entity and get_my_space on /provider-portal, per-persona starters, top-40 AI picker catalogue, GuideCard renders when[]/explainer/errors and leads with a quoted error, library version from library.ts.
- src/lib/help/help-caps.ts (new) — firm caps like EntityPortal/AppSidebar.
- src/lib/help/search.ts — pickerCatalogue(), quotedGuideError(), HELP_PICKER_CATALOGUE_MAX.
- src/lib/help/capabilities.ts — HELP_STARTERS / helpStarters, HELP_EXAMPLES, helpIntro(personas).
- src/lib/help/ai-errors.ts — invalid_help_request mapped (kept OUT of the edge/browser contract list on purpose; supabase/functions/ai-assistant/help.ts HELP_ERROR_CODES excludes it).
- Tests: src/test/help-assistant-persona-guides.test.tsx (new, fixture library), help-caps.test.ts (new), help-assistant.test.tsx, help-library-honesty.test.tsx, help-capabilities.test.ts, help-ai-errors.test.ts, help-assistant-answers.test.tsx.

Owner rules that apply: errors are never shown as empty states (a failed lookup must be said); no fake data; copy must be honest about what the app does; the AI guide picker stays staff-only (owner decision D4); applicant (not-yet-active firm) guides wait for owner decision D3; childcare is out of scope.

Environment facts (already established — do not re-investigate): Node 25 locally; \`npx vitest run <files>\` works; two tests (worker-mobile-app draft persistence, worker-mobile-part2 biometric lock) fail on main too and are unrelated; Docker is not running (no database). Typecheck: \`npx tsc --noEmit -p tsconfig.app.json\`.

HARD RULES: Do not edit, create or delete files in ${REPO} (read and run tests only). Do not commit, push, or touch git state there. Do not contact production or any external service.
Report only real, specific problems with file:line evidence. Do not report style preferences, and do not report things the spec explicitly defers (D3, D4, WP3–WP15 content, WPZ).`

const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          file: { type: 'string' },
          line: { type: 'number' },
          description: { type: 'string', description: 'What is wrong and the concrete scenario where it bites' },
          evidence: { type: 'string', description: 'What you read or ran that shows it (quote code, test output)' },
          suggested_fix: { type: 'string' },
        },
        required: ['title', 'severity', 'file', 'description', 'evidence'],
      },
    },
  },
  required: ['findings'],
}

const VERDICT = {
  type: 'object',
  properties: {
    refuted: { type: 'boolean', description: 'true if the finding is wrong, not reproducible, intended by the spec, or not a real problem' },
    reasoning: { type: 'string' },
    checked: { type: 'string', description: 'Exactly what you read/ran to decide' },
  },
  required: ['refuted', 'reasoning', 'checked'],
}

const LENSES = [
  {
    key: 'spec',
    prompt: `${CONTEXT}

YOUR LENS: spec conformance. Go through every WP1b item in the spec (§3.3 "Panel in HelpAssistant.tsx (WP1b)", "capabilities.ts (WP1b)", the WP1b outputs/checks list in §6, and the WP1b panel and capability tests in §3.4). For each item, check the code. Report ONLY items that are missing, done differently from the spec in a way that matters, or claimed by a test that does not actually check it. Include the spec line you are holding the code to.`,
  },
  {
    key: 'correctness',
    prompt: `${CONTEXT}

YOUR LENS: correctness bugs. Read the full diff and the surrounding code it calls (entity-sections.ts, personas.ts, use-prtcas-operator.ts, EntityPortal.tsx caps, the get_my_space / _my_space_entity SQL in supabase/migrations). Hunt for: wrong filtering for some persona/role/tenant combination (staff with firm memberships, partners with their own tenant, platform admins, read-only auditors, tenant-less providers, a person in both a PM and an SC firm), effect races or stale state when navigating between /entity, /provider-portal and staff pages, a failed lookup that silently looks like "no access", ranking or quoting functions misbehaving on edge input (empty query, placeholders only, duplicate errors), catalogue entries the server's sanitiseCatalogue (supabase/functions/_shared/help-guide-ai.ts) would reject, and anything that changed behaviour for organisation staff compared with main. Write and run small throwaway checks with npx vitest or node if needed — but put any throwaway file OUTSIDE the repo (e.g. in %TEMP%) and import from the repo by absolute path, or use \`npx tsx -e\`.`,
  },
  {
    key: 'tests',
    isolation: 'worktree',
    prompt: `${CONTEXT}

YOUR LENS: test adequacy, proven by mutation. You are running in your OWN git worktree (a copy at HEAD) — you MAY edit source files there, never in ${REPO}. First make dependencies available: from your worktree root run \`cmd //c mklink //J node_modules "${REPO}\\node_modules"\` (a directory junction; if it fails, try \`cmd /c mklink /J node_modules "${REPO}\\node_modules"\`). The author already killed these 17 mutants, so do NOT repeat them: caps ignored, PRTCAS operator always true, whole visible list as catalogue, quote threshold loosened, space-error alert hidden, explainer rendered as steps, spaceOwner always true, panel using personas instead of answerPersonas, library version from guides.ts, entitySections hard-coded, the "Try other words" note keyed on staff, starters from any persona, caps counting inactive-firm admins, quoted error not rendered, when[] dropped, invalid_help_request unmapped, catalogue unranked.
Find OTHER behaviour in the diff that no test pins. For each candidate: apply a small mutation in your worktree, run the relevant help tests (\`npx vitest run src/test/help-\`), and record whether any test fails; restore the file (git checkout -- <file>) before the next. Report each SURVIVING mutant as a finding: the mutation, the behaviour it breaks, and why it matters to a user. Aim for at least 10 distinct new mutants across HelpAssistant.tsx, help-caps.ts, search.ts (pickerCatalogue, quotedGuideError), capabilities.ts (helpStarters, helpIntro) and ai-errors.ts. Do not report killed mutants as findings — list them in the evidence of one summary finding with severity "low" titled "Mutants killed (info)".`,
  },
  {
    key: 'honesty',
    prompt: `${CONTEXT}

YOUR LENS: honesty, UX and accessibility of what the panel now says and renders. Check: every sentence the change adds or changes is true for every persona that can see it (e.g. "Try other words, or browse all guides below." only when there is a guide list; the space-lookup alert; the invalid_help_request sentence; "Before you start", "The message you saw", "If something goes wrong", "It means", "What to do"); the error-placeholder rendering ("{week}" shown as "…"); that nothing is shown as an empty state when a lookup failed or is still loading (e.g. what a provider sees while get_my_space is pending); intro examples and starter chips never naming another persona's task; accessibility of the new markup (headings/regions/lists, the curly quotes, colour-only cues). Compare the wording with the product's existing copy in HelpAssistant.tsx and capabilities.ts for consistency.`,
  },
]

const results = await pipeline(
  LENSES,
  (l) => agent(l.prompt, { label: `review:${l.key}`, phase: 'Review', schema: FINDINGS, ...(l.isolation ? { isolation: l.isolation } : {}) }),
  (review, l) => {
    const findings = (review?.findings ?? []).filter((f) => !/Mutants killed \(info\)/i.test(f.title))
    const info = (review?.findings ?? []).filter((f) => /Mutants killed \(info\)/i.test(f.title))
    log(`${l.key}: ${findings.length} finding(s) to verify`)
    return parallel(findings.map((f, i) => () =>
      parallel([0, 1, 2].map((v) => () => agent(`${CONTEXT}

You are skeptic #${v + 1} of 3, verifying ONE finding from a reviewer (lens: ${l.key}). Try hard to REFUTE it: read the code yourself, re-run what they ran, check whether the spec intends this behaviour or defers it, and whether the scenario can actually happen. If it is real, say so plainly. Default to refuted=true only if, after checking, you cannot reproduce or confirm it.

FINDING:
${JSON.stringify(f, null, 2)}`, { label: `verify:${l.key}#${i + 1}.${v + 1}`, phase: 'Verify', schema: VERDICT })))
        .then((votes) => {
          const vs = votes.filter(Boolean)
          const upheld = vs.filter((x) => !x.refuted).length
          return { lens: l.key, finding: f, upheld, votes: vs.length, survives: upheld >= 2, verdicts: vs }
        }),
    )).then((rows) => ({ lens: l.key, rows, info }))
  },
)

const all = results.filter(Boolean)
const survivors = all.flatMap((r) => r.rows).filter((r) => r.survives)
const dropped = all.flatMap((r) => r.rows).filter((r) => !r.survives)
log(`${survivors.length} finding(s) survived verification; ${dropped.length} refuted`)
return {
  survivors: survivors.map((s) => ({ lens: s.lens, upheld: `${s.upheld}/${s.votes}`, ...s.finding, verdicts: s.verdicts.map((v) => v.reasoning) })),
  refuted: dropped.map((d) => ({ lens: d.lens, title: d.finding.title, upheld: `${d.upheld}/${d.votes}`, why: d.verdicts.map((v) => v.reasoning).slice(0, 2) })),
  killedMutantsInfo: all.flatMap((r) => r.info.map((i) => i.evidence)),
}
