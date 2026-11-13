export const meta = {
  name: 'verify-wp1b-fix-round-2',
  description: 'Final independent verify of WP1b fix round 2 (7491972..1edf9d4c): 3 lenses, 3 skeptics per finding, capped at 3 concurrent agents',
  phases: [
    { title: 'Review', detail: 'resolution of the round-1 verify findings, regressions/correctness, honesty+a11y' },
    { title: 'Verify', detail: '3 skeptics per finding; majority refutes = dropped' },
  ],
}

// Owner rule: at most 5 agents at a time across workflows; #23 runs beside this with at most 2.
const MAX_CONCURRENT = 3
let activeAgents = 0
const waitingAgents = []
const acquireSlot = () => (activeAgents < MAX_CONCURRENT ? (activeAgents++, Promise.resolve()) : new Promise((r) => waitingAgents.push(r)))
const releaseSlot = () => { const next = waitingAgents.shift(); if (next) next(); else activeAgents-- }
const limitedAgent = (prompt, opts) => acquireSlot().then(() => agent(prompt, opts).finally(releaseSlot))

const REPO = 'C:\\Users\\pc1\\desktop\\files\\unified-business-hub-fixed-v5'
const SPEC = 'C:\\Users\\pc1\\AppData\\Local\\Temp\\claude\\ab1a2b211037e064\\6dd2223c-5d72-4904-8513-6e68e79e9fa9\\scratchpad\\DESIGN.md'
const FINDINGS_MD = 'C:\\Users\\pc1\\desktop\\files\\pc-wt\\handoff\\handoff-coordination\\pc-session-2026-11-12\\wp1b-fix-round1-verify-findings.md'

const CONTEXT = `
You are reviewing the LAST allowed fix round of a change in the ProtectorCare repo at ${REPO} (Vite + React + TypeScript; Windows, Git Bash syntax).
Branch docs/platform-help-guides-phase2. Fix round 2 is \`git diff 7491972e..1edf9d4c\` (commits 8a63ae30, 3c53455d, 80ad3f0b, 1edf9d4c). The whole change (work package WP1b, the help panel for every persona) is \`git diff d49e8f10..1edf9d4c\`; spec ${SPEC} (§3.3 lines ~552–610, §3.4, WP1b in §6).
The previous independent verify (of fix round 1) confirmed findings listed with evidence in ${FINDINGS_MD} (19 findings; the two about one-character questions were refuted by its skeptics but fixed anyway). Fix round 2 claims:
- provider lookup keyed on user.id (not the auth object): a tab refocus / token refresh never re-runs it, unmounts the panel or wipes the conversation; a re-check never clears an answer already held; an answer for another login is never used;
- a failed provider lookup is said INSIDE the panel with Try again; guides not depending on it and "Talk to a person" stay; it states how many guides it hides only when some exist; with nothing else to answer from the panel uses its own "couldn't check which guides are yours" copy (cantAnswer 'lookup_failed'), never "nothing has been written", and logs no miss;
- /entity: Try again keeps the sheet open with "Checking again…" (aria-disabled button keeps focus), a second failure is announced ("Tried again once — it still didn't work."), success opens the panel itself;
- ERROR LEAD RULE (search.ts guideErrorLead), changed late in the round after the round-1 verify's examples: a card leads with an error ONLY when (1) the question is the whole message word for word — fragments in order, ≥3 fixed words, ≥60% of what was typed after a lead-in like "it says" — labelled "The message you saw", or (2) everything typed (after a lead-in) is one contiguous piece of one message fragment, ≥2 words incl. a non-stock/non-generic word — labelled "If you saw this message". The old shared-words rule, its typo correction and the quoteOnly option were removed. Paraphrased or mistyped messages don't lead (the error is still listed on the card). Ties go to the longer message;
- one-character questions are never a miss and never auto-open the hand-over;
- placeholders: one "…" per run, announced "(a detail)" via a non-selectable sr-only span; a full stop dropped only when it ends the message;
- ids unique per card (useId); role="list" on the errors list; the invalid_help_request sentence no longer says "try other words".
DELIBERATELY NOT CHANGED (do not report): functions stay in search.ts (WP1a's merged file; recorded for the PR body).
Owner rules: errors are never shown as empty states; no fake data; honest copy; AI guide picker staff-only (D4); applicant guides wait for D3.
Environment: Node 25 locally; \`npx vitest run <files>\` works; two worker-mobile tests fail on main too (unrelated); typecheck \`npx tsc --noEmit -p tsconfig.app.json\`. The author's mutation checks killed 30/30 + 11/11 mutants of these rules.
HARD RULES: do not edit, create or delete files in ${REPO}; do not touch git state there; no production or external services. Throwaway checks go OUTSIDE the repo (e.g. %TEMP%), importing repo files by absolute path, or as a temporary test file you delete immediately. Report only real problems with file:line evidence.`

const FINDINGS = {
  type: 'object',
  properties: { findings: { type: 'array', items: { type: 'object', properties: {
    title: { type: 'string' }, severity: { type: 'string', enum: ['high', 'medium', 'low'] }, file: { type: 'string' }, line: { type: 'number' },
    description: { type: 'string' }, evidence: { type: 'string' }, suggested_fix: { type: 'string' } },
    required: ['title', 'severity', 'file', 'description', 'evidence'] } } },
  required: ['findings'],
}
const VERDICT = { type: 'object', properties: { refuted: { type: 'boolean' }, reasoning: { type: 'string' }, checked: { type: 'string' } }, required: ['refuted', 'reasoning', 'checked'] }

const LENSES = [
  { key: 'resolution', prompt: `${CONTEXT}\n\nYOUR LENS: resolution. For EACH finding in ${FINDINGS_MD}, reproduce its scenario against the current code (1edf9d4c) and report only those NOT resolved, or only partly, with the scenario that still fails. Use the real guide library (src/lib/help/library.ts ALL_GUIDES) for the lead-rule examples.` },
  { key: 'regressions', prompt: `${CONTEXT}\n\nYOUR LENS: correctness and regressions of fix round 2. Hunt for: quotesVerbatim/quotesPiece/typedText false positives or negatives (LEAD_IN regex over-stripping real message words — e.g. a message that itself starts with "Error" or "This …"; apostrophes; curly quotes; numbers; repeated fragments; placeholders at the start or end; a piece that spans two fragments across a placeholder); errorMessageParts edge cases; the provider lookup state machine (navigation between /provider-portal, /entity and staff pages; login switch; retry while a previous request is in flight; the live flag); the /entity retry path (openAfterRetry staying true later — does the panel reopen unexpectedly on a later navigation or remount?); hiddenByLookup counting; the lookup_failed offer state in helpIntro/helpDescription/helpNoAnswer and in restored conversations (turnsFromStored with canAnswer false); anything that changed behaviour for organisation staff vs main (d49e8f10) other than intended.` },
  { key: 'honesty', prompt: `${CONTEXT}\n\nYOUR LENS: honesty, UX and accessibility of the new copy and markup: the in-panel lookup alert and its hidden-guides sentence (singular/plural), "Checking again…", "Tried again once — it still didn't work.", the lookup_failed sentences, "If you saw this message" vs "The message you saw" on real examples, the "(a detail)" screen-reader text (how it reads aloud, whether select-none actually keeps it out of a copy in common browsers), role="list", the useId-based ids (valid as HTML ids / aria-labelledby targets?), focus behaviour when the panel opens itself after a successful retry.` },
]

const results = await pipeline(
  LENSES,
  (l) => limitedAgent(l.prompt, { label: `review:${l.key}`, phase: 'Review', schema: FINDINGS }),
  (review, l) => {
    const findings = review?.findings ?? []
    log(`${l.key}: ${findings.length} finding(s) to verify`)
    return parallel(findings.map((f, i) => () =>
      parallel([0, 1, 2].map((v) => () => limitedAgent(`${CONTEXT}\n\nYou are skeptic #${v + 1} of 3 verifying ONE finding (lens: ${l.key}). Try hard to REFUTE it: read the code yourself, re-run what they ran, check whether the fix round's stated intent or the spec makes it correct behaviour, and whether the scenario can really happen. If it is real, say so plainly.\n\nFINDING:\n${JSON.stringify(f, null, 2)}`, { label: `verify:${l.key}#${i + 1}.${v + 1}`, phase: 'Verify', schema: VERDICT })))
        .then((votes) => { const vs = votes.filter(Boolean); const upheld = vs.filter((x) => !x.refuted).length; return { lens: l.key, finding: f, upheld, votes: vs.length, survives: upheld >= 2, verdicts: vs } }),
    )).then((rows) => ({ lens: l.key, rows }))
  },
)
const rows = results.filter(Boolean).flatMap((r) => r.rows)
const survivors = rows.filter((r) => r.survives)
log(`${survivors.length} finding(s) survived; ${rows.length - survivors.length} refuted`)
return {
  survivors: survivors.map((s) => ({ lens: s.lens, upheld: `${s.upheld}/${s.votes}`, severity: s.finding.severity, title: s.finding.title, file: s.finding.file, line: s.finding.line, description: s.finding.description, suggested_fix: s.finding.suggested_fix })),
  refuted: rows.filter((r) => !r.survives).map((d) => ({ lens: d.lens, title: d.finding.title, upheld: `${d.upheld}/${d.votes}` })),
}
