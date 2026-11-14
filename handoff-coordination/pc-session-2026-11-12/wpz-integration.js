export const meta = {
  name: 'docs-wpz-integration',
  description: 'Docs phase 2 WPZ: fix what the 13 merged packages broke, re-verify stale pages, gaps index, strict CI; one verify, one fix',
  phases: [
    { title: 'Build', detail: 'tests agent + docs agent, separate worktrees off the integration merge' },
    { title: 'Verify', detail: 'two lenses on the combined result' },
    { title: 'Fix', detail: 'one agent applies upheld findings' },
  ],
}

// Owner rule: at most 5 agents at a time across ALL workflows. Another workflow may hold up to 3, so this one
// never runs more than 2.
const MAX_CONCURRENT = 2
let activeAgents = 0
const waitingAgents = []
const acquireSlot = () => (activeAgents < MAX_CONCURRENT ? (activeAgents++, Promise.resolve()) : new Promise((r) => waitingAgents.push(r)))
const releaseSlot = () => { const next = waitingAgents.shift(); if (next) next(); else activeAgents-- }
const limitedAgent = (prompt, opts) => acquireSlot().then(() => agent(prompt, opts).finally(releaseSlot))

const WT = 'C:\\Users\\pc1\\desktop\\files\\pc-wt'
const MERGE = args.merge // integration merge commit (all 13 packages on top of the WP1b head)
const BASE = args.base // WP1b head before the docs merge
const FULLTEST = args.fullTest // full vitest output on the merge, DOCS_COVERAGE_STRICT=1

const COMMON = `
ProtectorCare repo (Vite + React + TypeScript, Supabase). Windows; use Git Bash syntax. Docs phase 2: 13 documentation packages (WP3–WP15: 97 pages under docs/platform/, ~205 generated in-app guides under src/lib/help/generated/) were merged with no conflicts onto the help-panel branch head ${BASE}, giving merge commit ${MERGE} on branch docs/p2-integration. The design is in docs-programme/DESIGN.md on branch handoff/coordination (\`git show origin/handoff/coordination:handoff-coordination/docs-programme/DESIGN.md\`; §6 WPZ is the integration package).
Owner rules that apply: no fake data; errors are never shown as empty states; honest copy (the docs and guides promise only what the code does, and cite gaps for what it doesn't); never weaken a test to make it pass; no production, no external services, nothing published anywhere (no artifacts, no gists, no web posts). Commit locally on your own branch; do NOT push. Commit messages: plain English, no model names, end with:
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Ea1EvVkyr4bTkGbe2MohtH
Tests: \`npx vitest run <files>\` (CI=1). Node 25 locally: src/test/worker-mobile-app (draft persistence) and worker-mobile-part2 (biometric lock) fail on main too — ignore those two. Typecheck: \`npx tsc --noEmit -p tsconfig.app.json\`. Run only the suites your change touches (no full local CI replica).`

const FILES = {
  type: 'object',
  properties: {
    committed: { type: 'boolean' }, commit: { type: 'string' }, branch: { type: 'string' },
    done: { type: 'array', items: { type: 'string' } },
    notDone: { type: 'array', items: { type: 'string' } },
    productProblems: { type: 'array', items: { type: 'string' }, description: 'real product/search bugs found, with file:line — reported, not hidden' },
    testsRun: { type: 'string' },
  },
  required: ['committed', 'done', 'notDone', 'testsRun'],
}

phase('Build')
const [tests, docs] = await parallel([
  () => limitedAgent(`${COMMON}

YOUR WORKTREE: ${WT}\\wpz-tests on branch docs/p2-int-tests (already created at ${MERGE}; node_modules is linked). Work only there.
YOUR JOB: make the test suite green again on the merged docs WITHOUT weakening any test, and without touching docs/platform/**, src/lib/help/generated/**, src/lib/help/guides.ts or src/test/platform-docs.test.ts (another agent owns those).
The full run on the merge is saved at ${FULLTEST}: 27 failures = 18 in help-assistant-answers.test.tsx + 4 in help-assistant.test.tsx (yours) + 3 in platform-docs.test.ts (the other agent's) + the 2 known worker-mobile ones (ignore). On ${BASE} (before the merge) help-assistant.test.tsx and help-assistant-answers.test.tsx pass 123/123.
IMPORTANT — how to judge each failure: in the help panel, real users type the questions. When a test asked a question expecting "no guide" and a new generated guide now answers it, first decide whether a real person asking that question SHOULD get that guide:
 - If yes (the new guide is a correct answer), the test's premise is out of date: keep what the test checks (outage counting, not asking again, hand-over, etc.) and change the question to one that no guide in the real library answers for that persona — verify that by running the search, and prefer questions about things the platform genuinely doesn't do. Where a test is about panel mechanics rather than the library, a small fixture library (vi.mock of @/lib/help/library, as help-assistant-provider-lookup.test.tsx does) is acceptable — say which you chose and why.
 - If no (a false match: the guide only shares words with the question, wrong persona/surface, or a guide shown to someone who can't use it), that is a real problem a user would hit. Fix it in the search or the guide only if the fix is small and clearly right, otherwise leave the test failing and report it under productProblems with file:line and the question that misfires. Do not paper over it.
Confirm the actual cause of each failure before changing anything (it may not be the library at all — e.g. a changed intro, a duplicate text, a persona count).
WP9 also reported that help-assistant.test.tsx hard-codes the worker intro questions (around line 343) and that two worker tests could not be fixed inside WP9; WP9 then edited that file and src/test/worker-help-content.test.ts itself — check those edits keep the tests' intent.
When done: the failing files you touched pass, plus src/test/help-*.test.ts(x), src/test/platform-docs.test.ts and src/test/worker-help-content.test.ts with DOCS_COVERAGE_STRICT=1; typecheck clean. Commit.`, { label: 'build:tests', phase: 'Build', schema: FILES }),

  () => limitedAgent(`${COMMON}

YOUR WORKTREE: ${WT}\\wpz on branch docs/p2-integration (at ${MERGE}; node_modules is linked). Work only there. Do NOT edit src/test/** (another agent owns the tests) except where a task below says so.
YOUR JOB — WPZ integration outputs:
1. Stale pages. \`npm run docs:stale\` lists 7 pages whose sources changed after they were verified at 444becf (the help panel's fix rounds 1–3 changed HelpAssistant.tsx, capabilities.ts, search.ts, ai-errors.ts; WP9 changed src/components/worker/help-content.ts): applicant/onboarding-pack.md, firms/your-workspace.md, prtcas-operator/support-inbox.md, shared/getting-around.md, shared/help-assistant.md, shared/sign-in-and-mfa.md, worker/support-help-and-offline.md. Re-check each page's claims against the CURRENT code (read the diff \`git diff 444becf ${MERGE} -- <sources>\`), correct what changed (exact on-screen words), then set last_verified so \`npm run docs:stale\` lists nothing.
2. Hand-written guides in src/lib/help/guides.ts that the package verifiers found wrong (fix each only after confirming it in the code; these guides have shipped, so follow the version lock rules — raise the guide's version and update whatever lock/test pins it, as src/test/help-guide-lock.test.ts requires; never delete a shipped lock):
   - notification-preferences promises the switches stop emails/notifications, but nothing reads them (gap NEW-shared-31 in docs/platform/shared/README.md) — cite the gap, don't promise.
   - update-company-details lists platform_admin among the roles, who can't save (NEW-staff-admin-setup-42 or similar in docs/platform/staff-admin-setup/README.md).
   - invite-team-member says to open Employees in the left sidebar, which may be missing when the hr module is off — check and fix the wording or the module condition.
   - add-prices calls Sync from NDIA "the official price list" (NEW-staff-admin-finance-23 or similar) — say what it really does.
   - mobile-change-bank says bank and super changes take effect "from the next pay run"; the code applies an approved change 24 hours after approval via a cron every 30 minutes — say that.
3. Duplicate guide ids: WP10 generates provider-family-request into firms.ts and WP13's provider pages only link to it. Check that no guide id is defined twice across src/lib/help/guides.ts and src/lib/help/generated/*.ts and that every Related/Guide link resolves.
4. docs/platform/_gaps-found.md: one index of every NEW-* gap from the folder READMEs' "New gaps found" sections — per folder, each id with its one-line summary and a link to the README entry; mark the ones the READMEs flag as security or Verify/Plausible. The READMEs stay as written. Don't touch _gaps.md (owner decision D9).
5. .github/workflows/ci.yml: set DOCS_COVERAGE_STRICT=1 for the npm test step, and make sure \`DOCS_COVERAGE_STRICT=1 npx vitest run src/test/platform-docs.test.ts src/test/help-guides.test.ts src/test/help-guide-lock.test.ts\` passes. Today 3 tests in src/test/platform-docs.test.ts fail under the strict flag (see ${FULLTEST}, lines ~17371–18400): "passes on an empty docs tree", "a correct page in a folder passes and counts towards coverage", and "reports routes, gates, labels, …" — the synthetic temporary-tree tests pick up the strict flag from the environment and then demand full coverage of the real plan. Fix that in src/test/platform-docs.test.ts (you own this one test file) so strict mode applies to the real tree and the synthetic-tree tests keep testing what they test — and make sure strict mode still fails the real tree when a planned page is missing.
6. Report library counts per persona (guides each persona can see; hand-written vs generated) in notDone/done as plain numbers, computed from the code, for the PR description.
Run: platform-docs, help-guides, help-guide-lock, help-guides-fixes tests with DOCS_COVERAGE_STRICT=1, plus \`npm run docs:stale\` and typecheck. Commit.`, { label: 'build:docs', phase: 'Build', schema: FILES }),
])

const built = { tests, docs }
log(`build: tests ${tests ? tests.commit : 'none'}, docs ${docs ? docs.commit : 'none'}`)
if (!tests || !docs || !tests.committed || !docs.committed) return { stage: 'build', built }

phase('Verify')
const FINDINGS = {
  type: 'object',
  properties: { findings: { type: 'array', items: { type: 'object', properties: {
    title: { type: 'string' }, severity: { type: 'string', enum: ['high', 'medium', 'low'] }, file: { type: 'string' }, line: { type: 'number' },
    description: { type: 'string' }, evidence: { type: 'string' }, suggested_fix: { type: 'string' } },
    required: ['title', 'severity', 'file', 'description', 'evidence'] } } },
  required: ['findings'],
}
const VCTX = `${COMMON}

You are verifying the WPZ build. Two commits on two branches off ${MERGE}: tests ${tests.commit} on docs/p2-int-tests (worktree ${WT}\\wpz-tests) and docs ${docs.commit} on docs/p2-integration (worktree ${WT}\\wpz). The builders reported:
TESTS: ${JSON.stringify(tests)}
DOCS: ${JSON.stringify(docs)}
HARD RULES: read only; do not edit, commit or change git state in either worktree. Throwaway checks go in %TEMP% (you may \`git worktree add\` a detached throwaway worktree under %TEMP% that merges both commits to run the tests together, and remove it after). Report only real problems with file:line evidence and a concrete failing scenario.`
const reviews = await parallel([
  () => limitedAgent(`${VCTX}\n\nYOUR LENS: test integrity. For every test the tests builder changed, compare with ${BASE}..${MERGE}: does it still check what it checked before (same behaviour, same strength)? Was any assertion dropped, loosened, or made vacuous (e.g. a question that matches nothing for a reason unrelated to what's tested)? Are the replacement questions really unanswered in the real library for that persona? Were real false matches hidden instead of reported? Then merge both commits in a throwaway worktree and run the help/docs suites with DOCS_COVERAGE_STRICT=1 — report anything failing.`, { label: 'verify:tests', phase: 'Verify', schema: FINDINGS }),
  () => limitedAgent(`${VCTX}\n\nYOUR LENS: docs truth. Check the docs builder's work against the code: the 7 re-verified pages' claims (exact on-screen words from HelpAssistant.tsx, search.ts, capabilities.ts, ai-errors.ts, worker/help-content.ts), the 5 hand-written guide corrections (true to the code, version raised, lock honoured, no shipped lock deleted), _gaps-found.md (complete against every folder README's New gaps found, links resolve, security/Verify marks right), ci.yml strict flag on the right step, duplicate ids, and the per-persona counts.`, { label: 'verify:docs', phase: 'Verify', schema: FINDINGS }),
])
const findings = reviews.filter(Boolean).flatMap((r, k) => (r.findings || []).map((f) => ({ ...f, lens: k === 0 ? 'tests' : 'docs' })))
log(`${findings.length} finding(s)`)
if (findings.length === 0) return { stage: 'done', built, findings: [], fix: null }

phase('Fix')
const fix = await limitedAgent(`${COMMON}

You apply the verify's findings to the WPZ build. Branches: tests ${tests.commit} on docs/p2-int-tests (${WT}\\wpz-tests), docs ${docs.commit} on docs/p2-integration (${WT}\\wpz). First merge docs/p2-int-tests into docs/p2-integration in ${WT}\\wpz (no-ff, message "Merge WPZ test fixes"), then work there only.
For EACH finding: check it against the code yourself; apply it if real, otherwise reject it with the reason. Never weaken a test.
FINDINGS:
${JSON.stringify(findings, null, 2)}
Then run the help/docs suites with DOCS_COVERAGE_STRICT=1, \`npm run docs:stale\` and typecheck. Commit.`, {
  label: 'fix:wpz', phase: 'Fix',
  schema: { type: 'object', properties: { applied: { type: 'array', items: { type: 'string' } }, rejected: { type: 'array', items: { type: 'object', properties: { finding: { type: 'string' }, reason: { type: 'string' } }, required: ['finding', 'reason'] } }, committed: { type: 'boolean' }, commit: { type: 'string' }, testsRun: { type: 'string' } }, required: ['applied', 'rejected', 'committed', 'testsRun'] },
})
return { stage: 'done', built, findings, fix }
