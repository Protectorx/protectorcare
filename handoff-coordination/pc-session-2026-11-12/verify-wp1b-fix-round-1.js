export const meta = {
  name: 'verify-wp1b-fix-round-1',
  description: 'Independent verify of the WP1b fix round (444becf..7491972): 3 lenses, each finding adversarially checked by 3 skeptics',
  phases: [
    { title: 'Review', detail: 'resolution of the 13 review findings, regressions/correctness, honesty+a11y' },
    { title: 'Verify', detail: '3 skeptics per finding; majority refutes = dropped' },
  ],
}

const REPO = 'C:\\Users\\pc1\\desktop\\files\\unified-business-hub-fixed-v5'
const SPEC = 'C:\\Users\\pc1\\AppData\\Local\\Temp\\claude\\ab1a2b211037e064\\6dd2223c-5d72-4904-8513-6e68e79e9fa9\\scratchpad\\DESIGN.md'
const FINDINGS_MD = 'C:\\Users\\pc1\\desktop\\files\\pc-wt\\handoff\\handoff-coordination\\pc-session-2026-11-12\\wp1b-review-findings.md'

const CONTEXT = `
You are reviewing a fix round in the ProtectorCare repo at ${REPO} (Vite + React + TypeScript; Windows, use Git Bash syntax).
Branch docs/platform-help-guides-phase2. The fix round is commit 7491972e: review \`git diff 444becf2..7491972e\`. The change it fixes (work package WP1b, the help panel for every persona) is \`git diff d49e8f10..444becf2\`; its spec is ${SPEC} (§3.3 lines ~552–610, §3.4, WP1b in §6).
An earlier independent review found 13 problems; they are listed with evidence in ${FINDINGS_MD}. The fix round claims:
- questions under 2 characters never reach the AI and aren't logged as misses; invalid_help_request no longer switches AI off for the session (PASSING_FAILURES) and its sentence no longer blames the page;
- provider owner guides follow get_my_subcontractor_context (space owners/admins AND legacy own-tenant owners/admins/managers/company admins), the check the /provider-portal/* workspace uses (useSubContext), instead of get_my_space;
- while that lookup is pending there is no panel (as on /entity); on failure the panel shows HelpAssistantUnavailable with Try again; never "nothing has been written"; no miss logged;
- error lead (search.ts guideErrorLead): leads when the guide matches only because of an error, or when the question contains the message word for word; label "The message you saw" only when word for word, else "If you saw this message"; ties go to the error sharing more words;
- placeholders: a run like "{start}–{end}" reads as one "…" announced "details"; a full stop straight after one is dropped (errorMessageParts);
- "Before you start" / "If something goes wrong" are labelled groups, errors are a list, the lead is a labelled note.
DELIBERATELY NOT CHANGED: functions stay in search.ts (WP1a's file, already merged; recorded as an exception for the PR description) — do not report that again.
Owner rules: errors are never shown as empty states; no fake data; honest copy; AI guide picker staff-only (D4); applicant guides wait for D3.
Environment: Node 25 locally; \`npx vitest run <files>\` works; two worker-mobile tests fail on main too (unrelated); no database. Typecheck: \`npx tsc --noEmit -p tsconfig.app.json\`. The author's mutation check killed 27/27 mutants of these rules.
HARD RULES: do not edit, create or delete files in ${REPO}; do not touch git state there; no production or external services. Throwaway checks go OUTSIDE the repo (e.g. %TEMP%), importing repo files by absolute path. Report only real problems with file:line evidence.`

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
          description: { type: 'string' },
          evidence: { type: 'string' },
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
  properties: { refuted: { type: 'boolean' }, reasoning: { type: 'string' }, checked: { type: 'string' } },
  required: ['refuted', 'reasoning', 'checked'],
}

const LENSES = [
  { key: 'resolution', prompt: `${CONTEXT}

YOUR LENS: resolution. For EACH of the 13 findings in ${FINDINGS_MD} (except the search.ts file-ownership one, which is deliberately recorded rather than fixed), check whether the fix round really resolves it — reproduce the original scenario against the new code (a throwaway vitest outside the repo, or reading the code path end to end). Report a finding only for an original problem that is NOT resolved, or only partly, with the scenario that still fails.` },
  { key: 'regressions', prompt: `${CONTEXT}

YOUR LENS: correctness and regressions of the NEW code. Hunt for: guideErrorLead misbehaving (tokenize/typo differences between searchGuides and the own-match test making a guide that searchGuides found via its own words lead anyway, or vice versa; verbatim check false positives/negatives with punctuation, apostrophes, curly quotes, placeholders at the start/end, repeated fragments); errorMessageParts edge cases (adjacent placeholders without separators, a placeholder followed by "..." or "?", dropping a full stop that ends the sentence before more text); the provider lookup (stale state when navigating /provider-portal ↔ /entity ↔ /dashboard, setSpace(null) flashing the button away on every navigation within /provider-portal/*, retry loop, a staff member with tenant visiting /provider-portal/clients, behaviour when dbRpc throws); the short-question guard (where it sits relative to WANTS_PERSON, !offer.canAnswer, keyword search, written answers; questions that redact to under 2 characters such as an email address); PASSING_FAILURES on the answer leg; anything that changed behaviour for organisation staff vs main (d49e8f10) other than intended.` },
  { key: 'honesty', prompt: `${CONTEXT}

YOUR LENS: honesty, UX and accessibility of the new copy and markup. Check each new or changed sentence is true in every situation it can show ("Type a few words about what you're trying to do — for example the name of the page or the button."; the invalid_help_request sentence; "Couldn't check whether you run this provider's workspace (…), so the help assistant can't tell which guides are yours."; "If you saw this message" vs "The message you saw"), and the new markup: role="note" with aria-label, role="group" with aria-labelledby (ids unique when the same guide card is shown twice in one conversation?), the list of errors, the sr-only "details" text inside curly quotes (how it reads aloud and how it copies), and what a provider sees and can do while the lookup is pending.` },
]

const results = await pipeline(
  LENSES,
  (l) => agent(l.prompt, { label: `review:${l.key}`, phase: 'Review', schema: FINDINGS }),
  (review, l) => {
    const findings = review?.findings ?? []
    log(`${l.key}: ${findings.length} finding(s) to verify`)
    return parallel(findings.map((f, i) => () =>
      parallel([0, 1, 2].map((v) => () => agent(`${CONTEXT}

You are skeptic #${v + 1} of 3 verifying ONE finding (lens: ${l.key}). Try hard to REFUTE it: read the code yourself, re-run what they ran, check whether the spec or the fix round's stated intent makes it correct behaviour, and whether the scenario can really happen. If it is real, say so plainly.

FINDING:
${JSON.stringify(f, null, 2)}`, { label: `verify:${l.key}#${i + 1}.${v + 1}`, phase: 'Verify', schema: VERDICT })))
        .then((votes) => {
          const vs = votes.filter(Boolean)
          const upheld = vs.filter((x) => !x.refuted).length
          return { lens: l.key, finding: f, upheld, votes: vs.length, survives: upheld >= 2, verdicts: vs }
        }),
    )).then((rows) => ({ lens: l.key, rows }))
  },
)
const rows = results.filter(Boolean).flatMap((r) => r.rows)
const survivors = rows.filter((r) => r.survives)
log(`${survivors.length} finding(s) survived; ${rows.length - survivors.length} refuted`)
return {
  survivors: survivors.map((s) => ({ lens: s.lens, upheld: `${s.upheld}/${s.votes}`, ...s.finding, verdicts: s.verdicts.map((v) => v.reasoning) })),
  refuted: rows.filter((r) => !r.survives).map((d) => ({ lens: d.lens, title: d.finding.title, upheld: `${d.upheld}/${d.votes}`, why: d.verdicts.map((v) => v.reasoning).slice(0, 2) })),
}
