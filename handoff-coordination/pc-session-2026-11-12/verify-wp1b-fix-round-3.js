export const meta = {
  name: 'verify-wp1b-fix-round-3',
  description: 'One verify of the owner-approved WP1b fix round 3: 2 reviewers + 1 skeptic pass (3 agents in total, at most 3 at a time)',
  phases: [
    { title: 'Review', detail: 'resolution of the 7 approved findings; regressions + honesty of the round' },
    { title: 'Verify', detail: 'one skeptic tries to refute every finding' },
  ],
}

// Owner rule: at most 5 agents at a time across workflows. This one never runs more than 3; launch it only
// when no other workflow is running, or when the others leave room for 3.
const MAX_CONCURRENT = 3
let activeAgents = 0
const waitingAgents = []
const acquireSlot = () => (activeAgents < MAX_CONCURRENT ? (activeAgents++, Promise.resolve()) : new Promise((r) => waitingAgents.push(r)))
const releaseSlot = () => { const next = waitingAgents.shift(); if (next) next(); else activeAgents-- }
const limitedAgent = (prompt, opts) => acquireSlot().then(() => agent(prompt, opts).finally(releaseSlot))

const REPO = 'C:\\Users\\pc1\\desktop\\files\\unified-business-hub-fixed-v5'
const FINDINGS_MD = 'C:\\Users\\pc1\\desktop\\files\\pc-wt\\handoff\\handoff-coordination\\pc-session-2026-11-12\\wp1b-final-verify-findings.md'
const HEAD = args && args.head ? args.head : 'HEAD'
const BASE = '1edf9d4c'

const CONTEXT = `
You are verifying ONE extra fix round that the owner approved on a change in the ProtectorCare repo at ${REPO} (Vite + React + TypeScript; Windows, Git Bash syntax).
Branch docs/platform-help-guides-phase2. Fix round 3 is \`git diff ${BASE}..${HEAD}\`. The previous verify's upheld findings are in ${FINDINGS_MD} (9 distinct issues A–I). The owner approved fixing A, B, C, D (medium) and E, F, G (low) only; H and I were NOT in scope (do not report them).
Fix round 3 claims:
- A (search.ts matchQuote/quotesVerbatim/quotesStart): words in a {placeholder}'s slot are part of the message — up to FILL_MAX (16) per slot, including a leading slot when the message starts with a placeholder and a trailing slot when it ends with one — so the full real messages lead as "The message you saw" (the three worker_compliance_gap reasons; 3–5-word module names; "Cannot uninstall" with several modules). Text before a message that starts with fixed words, or after one that ends with fixed words, and fill beyond 16 words, still counts against the 60% rule. A paste of the message's START, cut off (first fragment whole, then into a placeholder and maybe part of the next fragment; ≥3 fixed words incl. a meaningful one; mostly the message) leads as "If you saw this message" (e.g. the overlap message's first sentence).
- B (HelpAssistant.tsx openAfterRetry): one-shot — set on /entity Try again; cleared when that check fails, when the Unavailable sheet is closed, when the person leaves /entity, and once the panel has opened (onInitiallyOpened).
- C: unanswered "can't answer here" turns keep the words they were given when asked (noAnswers holds {title, note}); a later successful retry never re-labels them "Nothing has been written". Restored conversations get today's words once, on load.
- D: lookupFailed only when the failed provider lookup actually hides a guide (hiddenByLookup > 0); otherwise the honest copy for the real situation and the miss is logged. When something else can answer, a question that matches only a guide hidden by the failed lookup says the guide is hidden until the check works (title "There's a guide for this, but it's hidden right now.") and logs no miss.
- E: the in-panel provider Try again stays mounted with aria-disabled while checking (keeps focus), a status line is always mounted, and a repeat failure adds "Tried again once — it still didn't work." (count of retries since the lookup last worked).
- F: the /entity "Tried again" count is retries since the lookup last worked (reset on success and on leaving /entity), not the session's.
- G: STOCK has "has" (not the never-matching stem "ha"); a piece needs two meaningful words, or one when it is ≥3 words or the whole fragment.
Owner rules: errors are never shown as empty states; no fake data; honest copy.
Environment: Node 25 locally; \`npx vitest run <files>\` works; two worker-mobile tests fail on main too (unrelated); typecheck \`npx tsc --noEmit -p tsconfig.app.json\`. The author's mutation check killed 17/18 mutants (the survivor: removing onInitiallyOpened's call, which the other clears make unobservable in reachable flows).
HARD RULES: do not edit, create or delete files in ${REPO}; do not touch git state there; no production or external services. Throwaway checks go OUTSIDE the repo (e.g. %TEMP%), importing repo files by absolute path. Report only real problems with file:line evidence and a concrete failing scenario.`

const FINDINGS = {
  type: 'object',
  properties: { findings: { type: 'array', items: { type: 'object', properties: {
    title: { type: 'string' }, severity: { type: 'string', enum: ['high', 'medium', 'low'] }, file: { type: 'string' }, line: { type: 'number' },
    description: { type: 'string' }, evidence: { type: 'string' }, suggested_fix: { type: 'string' } },
    required: ['title', 'severity', 'file', 'description', 'evidence'] } } },
  required: ['findings'],
}
const VERDICTS = { type: 'object', properties: { verdicts: { type: 'array', items: { type: 'object', properties: {
  index: { type: 'number' }, refuted: { type: 'boolean' }, reasoning: { type: 'string' } }, required: ['index', 'refuted', 'reasoning'] } } }, required: ['verdicts'] }

phase('Review')
const reviews = await parallel([
  () => limitedAgent(`${CONTEXT}\n\nYOUR LENS: resolution. For EACH of A, B, C, D, E, F, G in ${FINDINGS_MD}, reproduce its scenarios against the current code and report only those NOT resolved, or only partly, with the scenario that still fails. Use the real guide library (src/lib/help/guides.ts HELP_GUIDES: create-shift, enable-module) and the real messages the app builds (ShiftFormDialog.tsx, schedule-actions.ts, ProtectedRoute).`, { label: 'review:resolution', phase: 'Review', schema: FINDINGS }),
  () => limitedAgent(`${CONTEXT}\n\nYOUR LENS: regressions and honesty of fix round 3. Hunt for: matchQuote false positives (how-to questions that now get "The message you saw" or "If you saw this message" — try 30+ realistic questions against the real library's errors), false negatives on real pastes, greedy first-fragment matching picking the wrong occurrence, curly quotes/apostrophes/numbers; the openAfterRetry, entityRetries and spaceRetries state across navigation, login switch and in-flight requests; the frozen noAnswers copy in saved/restored conversations; the hidden-guide answer (wrong when the hidden guide wouldn't actually be shown after the check works? miss logging); the always-mounted status regions (announced? empty paragraphs visible?); anything that changed behaviour for organisation staff versus ${BASE} other than intended.`, { label: 'review:regressions', phase: 'Review', schema: FINDINGS }),
])
const all = reviews.filter(Boolean).flatMap((r, k) => (r.findings || []).map((f) => ({ ...f, lens: k === 0 ? 'resolution' : 'regressions' })))
log(`${all.length} finding(s) to verify`)
if (all.length === 0) return { survivors: [], refuted: [] }

phase('Verify')
const v = await limitedAgent(`${CONTEXT}\n\nYou are the skeptic. For EACH finding below, try hard to REFUTE it: read the code yourself, re-run what they ran, check whether the round's stated intent makes it correct behaviour, and whether the scenario can really happen. If it is real, say so plainly. Return one verdict per finding, by index.\n\nFINDINGS:\n${JSON.stringify(all.map((f, i) => ({ index: i, ...f })), null, 2)}`, { label: 'verify:all', phase: 'Verify', schema: VERDICTS })
const verdicts = new Map(((v && v.verdicts) || []).map((x) => [x.index, x]))
const rows = all.map((f, i) => ({ f, v: verdicts.get(i) }))
const survivors = rows.filter((r) => !r.v || !r.v.refuted)
log(`${survivors.length} finding(s) survived; ${rows.length - survivors.length} refuted`)
return {
  survivors: survivors.map(({ f, v }) => ({ lens: f.lens, severity: f.severity, title: f.title, file: f.file, line: f.line, description: f.description, evidence: f.evidence, suggested_fix: f.suggested_fix, skeptic: v ? v.reasoning : 'no verdict' })),
  refuted: rows.filter((r) => r.v && r.v.refuted).map(({ f, v }) => ({ lens: f.lens, title: f.title, why: v.reasoning })),
}
