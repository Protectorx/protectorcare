export const meta = {
  name: 'docs-phase2-packages',
  description: 'Platform docs phase 2 (WP3–WP15): 97 pages + generated guides, one worktree per package; write → integrate → 2-lens verify → fix',
  whenToUse: 'Writing the ProtectorCare platform documentation packages from DESIGN.md',
  phases: [
    { title: 'Write', detail: 'one writer per page (97), traced against source' },
    { title: 'Integrate', detail: 'per package: READMEs, guide completeness, docs:guides, tests, commit' },
    { title: 'Verify', detail: 'per package: code-truth lens + reader/honesty lens (read-only)' },
    { title: 'Fix', detail: 'per package: check each finding against code, fix, regenerate, commit' },
  ],
}

const SP = 'C:\\Users\\pc1\\AppData\\Local\\Temp\\claude\\ab1a2b211037e064\\6dd2223c-5d72-4904-8513-6e68e79e9fa9\\scratchpad'
const DESIGN = `${SP}\\DESIGN.md`
const ARGS = `${SP}\\docs-p2-args.json`
const MAPS = `${SP}\\area-maps.json`
const HELPSYS = `${SP}\\help-system-analysis.md`
const MAIN = 'C:\\Users\\pc1\\desktop\\files\\unified-business-hub-fixed-v5'
const WT = (n) => `C:\\Users\\pc1\\desktop\\files\\pc-wt\\wp${n}`

const PKG = [
  { wp: 'WP3', n: 3, pages: ['shared/getting-around.md', 'shared/sign-in-and-mfa.md', 'shared/profile-notifications-appearance.md', 'shared/messages-and-notifications.md', 'shared/knowledge-base.md', 'shared/help-assistant.md', 'shared/accept-a-team-invitation.md', 'staff-employee/what-you-can-open.md', 'staff-employee/coordination.md'] },
  { wp: 'WP4', n: 4, pages: ['staff-admin/setup/sign-up-and-create-workspace.md', 'staff-admin/setup/trial-plans-and-billing.md', 'staff-admin/setup/modules-and-care-segments.md', 'staff-admin/setup/organisation-settings.md', 'staff-admin/setup/users-and-roles.md', 'staff-admin/setup/security-policy-and-sso.md', 'staff-admin/setup/integrations.md', 'staff-admin/setup/branding-and-install.md', 'staff-admin/setup/data-export-import-and-deletion.md', 'staff-admin/setup/registration-and-subcontractors.md', 'staff-admin/setup/locations-and-group-reporting.md'] },
  { wp: 'WP5', n: 5, pages: ['staff-admin/people/employees.md', 'staff-admin/people/qualifications-and-screening.md', 'staff-admin/people/onboarding-and-profile-changes.md', 'staff-admin/people/timesheets-leave-and-attendance.md', 'staff-admin/people/payroll.md', 'staff-admin/people/portals-and-access-requests.md'] },
  { wp: 'WP6', n: 6, pages: ['staff-admin/operations/client-management-tour.md', 'staff-admin/operations/clients.md', 'staff-admin/operations/care-plans-and-intake.md', 'staff-admin/operations/schedule.md', 'staff-admin/operations/completing-shifts.md', 'staff-admin/operations/documents.md', 'staff-admin/operations/helpdesk-and-worker-support.md', 'staff-admin/operations/sil-homes.md', 'staff-admin/operations/maintenance.md'] },
  { wp: 'WP7', n: 7, pages: ['staff-admin/finance/invoicing-and-payments.md', 'staff-admin/finance/ndis-pricing-and-claims.md', 'staff-admin/finance/aged-care-claims-and-budgets.md', 'staff-admin/finance/ndis-funding-periods.md', 'staff-admin/finance/subcontractor-shifts-and-payments.md', 'staff-admin/finance/reporting.md'] },
  { wp: 'WP8', n: 8, pages: ['staff-admin/compliance/incidents.md', 'staff-admin/compliance/external-auditors-and-audit-reports.md', 'staff-admin/compliance/dashboards.md'] },
  { wp: 'WP9', n: 9, pages: ['worker/getting-started.md', 'worker/web-login.md', 'worker/before-your-first-shift.md', 'worker/your-details-bank-and-super.md', 'worker/qualifications-and-documents.md', 'worker/today-and-check-in.md', 'worker/completing-a-shift.md', 'worker/offers-roster-and-swaps.md', 'worker/timesheets.md', 'worker/availability-and-leave.md', 'worker/pay-and-expenses.md', 'worker/messages-chat-and-knowledge.md', 'worker/support-help-and-offline.md', 'worker/subcontractor-space-workers.md'] },
  { wp: 'WP10', n: 10, pages: ['applicant/register-your-business.md', 'applicant/onboarding-pack.md', 'firms/your-workspace.md', 'firms/organisation-and-team.md', 'firms/family-access-requests.md'] },
  { wp: 'WP11', n: 11, pages: ['plan-manager/onboard-clients.md', 'plan-manager/invoice-intake.md', 'plan-manager/claims-board-validation-and-risk.md', 'plan-manager/ndia-claiming.md', 'plan-manager/remittance-and-provider-payments.md', 'plan-manager/participant-statements.md'] },
  { wp: 'WP12', n: 12, pages: ['support-coordinator/home.md', 'support-coordinator/requests-and-onboarding.md', 'support-coordinator/participants-and-budgets.md', 'support-coordinator/providers-recommendations-and-referrals.md', 'support-coordinator/case-notes-goals-and-reports.md', 'support-coordinator/agreements-approvals-and-job-board.md'] },
  { wp: 'WP13', n: 13, pages: ['provider/your-portal.md', 'provider/clients-bookings-and-job-board.md', 'provider/workers-and-portal-access.md', 'provider/compliance-documents.md', 'provider/invoices-remittance-and-accounting.md', 'provider/messages.md', 'provider/coordination-and-leaving-prtcas.md'] },
  { wp: 'WP14', n: 14, pages: ['prtcas-operator/access-views-and-staff.md', 'prtcas-operator/support-inbox.md', 'prtcas-operator/sales-enquiries.md', 'prtcas-operator/tenant-billing-and-plans.md', 'prtcas-operator/audit-access-and-exports.md', 'prtcas-operator/registrations-subcontractors-and-approvals.md', 'prtcas-operator/platform-health-and-email-domains.md', 'prtcas-operator/regulatory-ai-and-roi.md', 'prtcas-operator/knowledge-hub.md'] },
  { wp: 'WP15', n: 15, pages: ['participant-family/getting-access.md', 'participant-family/sharing-with-family.md', 'participant-family/visits-and-requests.md', 'participant-family/money-plan-agreement-and-documents.md', 'participant-family/messages-feedback-and-help.md', 'participant-family/desktop-portals.md'] },
]

const COMMON = (pkg) => `
PROJECT: ProtectorCare (Vite + React + TypeScript on Supabase; NDIS and aged-care providers in Australia). Windows PC: use Git Bash syntax.
YOUR WORKING COPY: the git worktree ${WT(pkg.n)} (branch docs/p2-wp${pkg.n}, a copy of the repo with node_modules linked). Work ONLY there. Never edit ${MAIN} or any other worktree (pc-wt\\wp*). Never push. Never contact production, Supabase, Vercel or any external service.

You are writing part of the platform documentation programme, phase 2, package ${pkg.wp}. Sources of truth, read what you need (they are large — read selectively):
- The framework, in your worktree: docs/platform/README.md (format and WRITING RULES — read it fully first), docs/platform/_template.md, docs/platform/_example.md (a worked, passing page — copy its shape), _glossary.md, _gaps.md (gap register: cite GAP-nnn, never describe a gap as working), _forbidden.json (promises a page must never make outside a "Not available" callout), _coverage.json (workflow ids → planned page).
- The design: ${DESIGN}. §1.3–1.6 (lines ~96–287) page format and how a task becomes an in-app guide; §2 the table of contents (each page's row: Tasks, Routes, Main sources, Covers; "R" = status: reference); §3.6 the guide tables per persona (id, title, route, summary, keywords, "Steps from" = workflow id · source files); §5 (lines ~1113–1255) gaps the docs must not promise; §7 owner decisions.
- Package instructions: ${ARGS} — a JSON array; take the entry with "wp": "${pkg.wp}". It has: folders, toc (design line ranges of your §2 tables), guides (design line ranges of your §3.6 guide tables), extra (package-specific rules — FOLLOW THEM), pages[] with each page's design line and its full §2 row.
- Persona maps (code-grounded, from the design phase): ${MAPS} — JSON array of 5 area maps {area, personas, navigation, pages[], workflows[], questions_users_will_ask[], existing_guides_covering[], gaps_and_broken[]}. Find workflows by id (e.g. "W18") with node, not by reading the whole file. ${HELPSYS} describes the help system.
- THE CODE is the final authority. The maps and design can be wrong or stale: when they disagree with src/, document what the code does and say so in your return notes.

OWNER DECISIONS (open; use these defaults): D1 adding office staff → tell admins to contact ProtectorCare support. D2 unsettled facts (18% retention GAP-070, PM/SC trial lock GAP-072, payroll needing an approved timesheet GAP-053, deletion timing GAP-013) → leave the claim out. D3 applicant guides → NO help-guide blocks in applicant/. D5 family guides → NO help-guide blocks in participant-family/. D6 → the docs are internal. D8 → statutory content is quoted from code and flagged for a domain reviewer. Childcare, ECEC, CCS and NQF are out of scope: never document them. Product rules: subcontractors operate only under PRTCAS (BR-1); MFA is the tenant's choice; Turnstile is optional.

TRUTH RULES (the docs test enforces most of them): bold = an exact UI label present in one of the page's \`sources\`; every route must be a <Route path> in src/App.tsx admitting every role in \`roles\`; quoted messages must exist in a source file ({placeholders} for dynamic parts); every "Rules behind it" bullet cites a file and a snippet present in it; never describe something unbuilt, unwired or misleading as working — cite its gap and put it in a "Not available" callout; no client names, no invented example data; plain Australian English for the persona reading it. Set last_verified: 444becf.
CHECK COMMAND (from your worktree): npx vitest run src/test/platform-docs.test.ts --maxWorkers=1 — it lists problems prefixed with the page path. Do not run the whole test suite.`

// Soft pause 2026-11-12: these 13 writers had finished; their prompts stay byte-identical so a resume
// replays them from cache. Every other writer was interrupted (or never started) and gets a RESUME NOTE.
const DONE_BEFORE_PAUSE = new Set([
  'shared/accept-a-team-invitation.md', 'shared/knowledge-base.md', 'shared/help-assistant.md',
  'shared/profile-notifications-appearance.md', 'shared/sign-in-and-mfa.md', 'shared/messages-and-notifications.md',
  'staff-employee/coordination.md',
  'staff-admin/setup/sign-up-and-create-workspace.md', 'staff-admin/setup/users-and-roles.md',
  'staff-admin/setup/security-policy-and-sso.md', 'staff-admin/setup/organisation-settings.md',
  'staff-admin/setup/modules-and-care-segments.md', 'staff-admin/setup/trial-plans-and-billing.md',
])
const RESUME_NOTE = (pkg, page) => `

RESUME NOTE (soft pause, 2026-11-12): an earlier run of this package was stopped for a usage limit. Your worktree's branch docs/p2-wp${pkg.n} may carry a WIP commit, and docs/platform/${page} may already exist, partly written by the interrupted writer. If it exists, read it first: keep what is correct and traced to the code, re-check anything unverified, and finish it — do not start over blindly and do not leave duplicate tasks. Other pages in the folder may also be partial; still write only your own page.`

const WRITE = {
  type: 'object',
  properties: {
    page: { type: 'string' },
    written: { type: 'boolean' },
    tasks: { type: 'array', items: { type: 'string' } },
    guideIds: { type: 'array', items: { type: 'string' }, description: 'help-guide ids written on this page' },
    gapsCited: { type: 'array', items: { type: 'string' } },
    newGaps: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, evidence: { type: 'string' } }, required: ['text'] }, description: 'Broken/misleading behaviour found that _gaps.md does not list' },
    openProblems: { type: 'array', items: { type: 'string' }, description: 'docs-test problems naming this page that remain' },
    designDisagreements: { type: 'array', items: { type: 'string' }, description: 'Where the design/maps were wrong vs the code' },
    notes: { type: 'string' },
  },
  required: ['page', 'written', 'tasks', 'guideIds', 'openProblems'],
}

const writerPrompt = (pkg, page) => `${COMMON(pkg)}

YOUR JOB: write exactly one page: docs/platform/${page} (create the folder if needed). Write ONLY that file — not the folder README, not src/lib/help/generated, not _coverage.json/_gaps.md/_forbidden.json, not any other page (other writers are writing them in the same worktree right now).
1. Read the README writing rules, the template and the worked example. Read your page's §2 row (in the args JSON, or DESIGN.md at the line given there) and your package's §3.6 guide table(s).
2. For every task in the row, trace it in the source BEFORE writing: the route in src/App.tsx and its gates (ProtectedRoute roles, PrtcasOnly, module gates, portal gates), the component that renders it, each label a user clicks, what the click does (the handler, the RPC or edge function it calls, and the server check that can refuse it — supabase/migrations or supabase/functions), the toast/status shown after, and the error messages and when they appear. Add every file a label or message comes from to \`sources\`.
3. Help guides: write a help-guide block on each task that is the source of a §3.6 guide for your page — the guides whose "Steps from" workflow id is in your page's Covers column, or whose route and sources plainly belong to your page. Use the §3.6 id EXACTLY. The task heading is the guide title (6–120 characters); "What it's for"'s first sentence is the summary (<160 characters). Metadata (roles / personas / modules / entitySection / entityCap / prtcasOnly / surface / route) must match who can really do it in the code. Never reuse an id that exists in src/lib/help/guides.ts. If a §3.6 guide turns out not to be doable as described, write the page honestly and leave that guide out (say why in notes).
4. Run the check command and fix every problem naming docs/platform/${page}. Ignore problems naming other pages, and ignore "generated guides are up to date" failures (the integrator generates them).
Return the structured summary. If you could not finish, set written=false and say exactly what is left.${DONE_BEFORE_PAUSE.has(page) ? '' : RESUME_NOTE(pkg, page)}`

const INTEGRATE = {
  type: 'object',
  properties: {
    committed: { type: 'boolean' },
    commit: { type: 'string' },
    pages: { type: 'number' },
    guides: { type: 'number' },
    designGuidesNotWritten: { type: 'array', items: { type: 'string' }, description: '§3.6 ids for this package not present, each with the reason' },
    testsRun: { type: 'string', description: 'each command and its result' },
    problemsLeft: { type: 'array', items: { type: 'string' } },
    newGapsListed: { type: 'number' },
    notes: { type: 'string' },
  },
  required: ['committed', 'pages', 'guides', 'designGuidesNotWritten', 'testsRun', 'problemsLeft'],
}

const integratorPrompt = (pkg, writes) => `${COMMON(pkg)}

YOUR JOB: integrate package ${pkg.wp} in your worktree after its page writers finished. Their reports:
${JSON.stringify(writes, null, 1)}

1. Every planned page exists: ${pkg.pages.map((p) => 'docs/platform/' + p).join(', ')}. A writer that reported written=false or open problems left work for you: finish it to the same standard (trace in code first).
2. Write each folder's README.md (see docs/platform/README.md: it links every page in the folder and ends with a "New gaps found" section). List each new gap the writers found as NEW-<folder-key>-<n> with its evidence; pages may cite those ids. Follow the package "extra" instructions (e.g. WP8's D8 list, WP9's help-content.ts fix and new test).
3. Guide completeness: every guide id in your package's §3.6 table(s) must appear exactly once across your pages' help-guide blocks — except where the package rules say no guides (applicant, participant-family) or the id already exists in src/lib/help/guides.ts. Add any missing guide to the page it belongs to (tracing it in code first), or list it in designGuidesNotWritten with the reason (e.g. the feature does not work as described).
4. Generate: npm run docs:guides -- <folder> for each of your folders that produces guides (participant-family and applicant produce none).
5. Test from your worktree, fixing until green (fix only your package's files; pages may be edited): npx vitest run src/test/platform-docs.test.ts src/test/help-guides.test.ts src/test/help-guide-lock.test.ts src/test/help-capabilities.test.ts src/test/help-library-honesty.test.tsx src/test/help-assistant.test.tsx --maxWorkers=2 (plus src/test/worker-help-content.test.ts for WP9); then npx tsc --noEmit -p tsconfig.app.json; then npx eslint on any .ts/.tsx file you changed. Note: two unrelated worker-mobile tests fail on main locally (Node 25) — not yours.
6. Commit on your branch: git add only your package's files (docs/platform/<your folders>/**, src/lib/help/generated/<your keys>.ts and .lock.json, and WP9's two extra files), then git commit with a message "Docs ${pkg.wp}: <folders> pages and guides" whose last two lines are exactly:
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Ea1EvVkyr4bTkGbe2MohtH
Do not push. Return the structured summary with the commit sha.`

const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          page: { type: 'string' },
          task: { type: 'string' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          kind: { type: 'string', enum: ['wrong-step', 'wrong-label', 'wrong-access', 'false-promise', 'missing-task', 'guide-metadata', 'rule-evidence', 'unclear', 'other'] },
          description: { type: 'string' },
          evidence: { type: 'string', description: 'file:line and what the code actually does' },
          fix: { type: 'string' },
        },
        required: ['page', 'severity', 'kind', 'description', 'evidence', 'fix'],
      },
    },
  },
  required: ['findings'],
}

const LENS = {
  'code-truth': `LENS: code truth. For every task on every page of the package, re-trace it in the code yourself and report each statement that is wrong: a step whose label or behaviour differs from the component; "Who can do this" or guide roles/personas/entityCap/prtcasOnly/modules that admit someone the code refuses or refuse someone it admits (check route gates in src/App.tsx, ProtectedRoute, PrtcasOnly, module gates, and the server checks in supabase/migrations / supabase/functions); "What you see after" text that is not what appears; error rows whose message, cause or fix is wrong; Rules bullets whose snippet does not support the claim.`,
  reader: `LENS: reader, honesty and completeness. Report: tasks in the page's §2 row (design) that are missing without a reason; §3.6 guides for the package that are missing; anything promised that is unbuilt or misleading (compare with _gaps.md, _forbidden.json, design §5) or that ignores an owner-decision default (D1–D8) or mentions childcare; gaps described as if they work; guide summaries that don't say what the guide is for or exceed 160 characters; keywords that miss how users actually ask (compare with the area map's questions_users_will_ask); wording the persona reading the page would not understand (unexplained internal terms — see _glossary.md); broken relative links or anchors.`,
}

const verifyPrompt = (pkg, lens) => `${COMMON(pkg)}

YOUR JOB: independently verify package ${pkg.wp} as committed in your worktree (git log -1; the pages are under docs/platform/ in the package folders, guides in src/lib/help/generated/). You are READ-ONLY: do not edit, create or delete any file, and do not commit.
${LENS[lens]}
Report only real problems, each with file:line evidence from the code. Do not report style preferences. An empty list is a valid answer.`

const FIX = {
  type: 'object',
  properties: {
    applied: { type: 'array', items: { type: 'object', properties: { finding: { type: 'string' }, change: { type: 'string' } }, required: ['finding', 'change'] } },
    rejected: { type: 'array', items: { type: 'object', properties: { finding: { type: 'string' }, reason: { type: 'string' } }, required: ['finding', 'reason'] } },
    committed: { type: 'boolean' },
    commit: { type: 'string' },
    testsRun: { type: 'string' },
  },
  required: ['applied', 'rejected', 'committed', 'testsRun'],
}

const fixPrompt = (pkg, findings) => `${COMMON(pkg)}

YOUR JOB: two independent verifiers reviewed package ${pkg.wp} (committed in your worktree). Their findings:
${JSON.stringify(findings, null, 1)}

For EACH finding: check it against the code yourself first. Verifiers can be wrong — reject a finding that the code contradicts, with the reason. Apply the ones that hold, in the package's own files only. Then regenerate the package's guides (npm run docs:guides -- <folder>). These guides have never shipped: if the generator refuses a changed guide because of its lock, delete that folder's src/lib/help/generated/<key>.ts and <key>.lock.json and run the generator again instead of bumping versions. Re-run the integrator's tests (npx vitest run src/test/platform-docs.test.ts src/test/help-guides.test.ts src/test/help-guide-lock.test.ts src/test/help-capabilities.test.ts src/test/help-library-honesty.test.tsx src/test/help-assistant.test.tsx --maxWorkers=2, plus worker-help-content for WP9; npx tsc --noEmit -p tsconfig.app.json if any .ts changed) until green, then commit on your branch with message "Docs ${pkg.wp}: verification fixes" whose last two lines are exactly:
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Ea1EvVkyr4bTkGbe2MohtH
Do not push.`

// Owner, 2026-11-12: "have only 5 running at a time". Every agent() call goes through this 5-slot queue.
// Prompts and options are unchanged, so agents that already finished still replay from the run cache.
const MAX_CONCURRENT = 5
let activeAgents = 0
const waitingAgents = []
const acquireSlot = () => (activeAgents < MAX_CONCURRENT ? (activeAgents++, Promise.resolve()) : new Promise((r) => waitingAgents.push(r)))
const releaseSlot = () => { const next = waitingAgents.shift(); if (next) next(); else activeAgents-- }
const limitedAgent = (prompt, opts) => acquireSlot().then(() => agent(prompt, opts).finally(releaseSlot))

const results = await pipeline(
  PKG,
  (pkg) => parallel(pkg.pages.map((page) => () =>
    limitedAgent(writerPrompt(pkg, page), { label: `write:${page}`, phase: 'Write', schema: WRITE }))),
  (writes, pkg) => {
    const ok = (writes ?? []).filter(Boolean)
    if (ok.length < pkg.pages.length) log(`${pkg.wp}: ${pkg.pages.length - ok.length} writer(s) returned nothing — the integrator finishes those pages`)
    return limitedAgent(integratorPrompt(pkg, ok), { label: `integrate:${pkg.wp}`, phase: 'Integrate', schema: INTEGRATE }).then((integ) => ({ writes: ok, integ }))
  },
  (prev, pkg) => parallel(Object.keys(LENS).map((lens) => () =>
    limitedAgent(verifyPrompt(pkg, lens), { label: `verify:${pkg.wp}:${lens}`, phase: 'Verify', schema: FINDINGS })))
    .then((vs) => ({ ...prev, findings: vs.filter(Boolean).flatMap((v) => v.findings ?? []) })),
  (prev, pkg) => {
    log(`${pkg.wp}: ${prev.findings.length} verification finding(s)`)
    if (!prev.findings.length) return { ...prev, fix: null }
    return limitedAgent(fixPrompt(pkg, prev.findings), { label: `fix:${pkg.wp}`, phase: 'Fix', schema: FIX }).then((fix) => ({ ...prev, fix }))
  },
)

return results.map((r, i) => r ? {
  wp: PKG[i].wp,
  branch: `docs/p2-wp${PKG[i].n}`,
  pagesWritten: r.writes.filter((w) => w.written).length,
  pagesPlanned: PKG[i].pages.length,
  writerOpenProblems: r.writes.flatMap((w) => (w.openProblems ?? []).map((p) => `${w.page}: ${p}`)),
  newGaps: r.writes.flatMap((w) => (w.newGaps ?? []).map((g) => `${w.page}: ${g.text}`)),
  designDisagreements: r.writes.flatMap((w) => (w.designDisagreements ?? []).map((d) => `${w.page}: ${d}`)),
  integrate: r.integ,
  findings: r.findings.length,
  findingsHigh: r.findings.filter((f) => f.severity === 'high').length,
  fix: r.fix ? { applied: r.fix.applied.length, rejected: r.fix.rejected, committed: r.fix.committed, commit: r.fix.commit, testsRun: r.fix.testsRun } : null,
} : { wp: PKG[i].wp, failed: true })
