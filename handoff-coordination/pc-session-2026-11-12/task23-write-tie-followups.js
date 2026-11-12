export const meta = {
  name: 'task23-write-tie-followups',
  description: '#23 (#12 follow-ups): pin the 53 unpinned server-only audit names; drop the dead #4/#5/#7 gate exemptions — build, independent mutation verify, at most 2 fix rounds',
  phases: [
    { title: 'Build', detail: 'suite pins + new migration + regression proof, in worktree pc-wt/t23' },
    { title: 'Verify', detail: 'independent: mutation tester + adversarial reviewer (read-only)' },
    { title: 'Fix', detail: 'at most 2 rounds, each re-verified' },
  ],
}

const WT = 'C:\\Users\\pc1\\desktop\\files\\pc-wt\\t23'
const NAMES = 'C:\\Users\\pc1\\desktop\\files\\pc-wt\\t23-unpinned-names.txt'
const RUN = 'bash C:/Users/pc1/desktop/files/pc-wt/run_suite.sh'

const CONTEXT = `
PROJECT: ProtectorCare (Vite/React/TS on Supabase; Australian NDIS/aged-care SaaS). Windows PC, Git Bash syntax.
WORKTREE: ${WT} — branch fix/write-tie-followups, created from origin/main d49e8f1. Work ONLY there (never in the main checkout C:\\Users\\pc1\\desktop\\files\\unified-business-hub-fixed-v5 or other pc-wt\\* worktrees). Never push. Never touch production, Supabase cloud, Vercel or any external service.
LOCAL DATABASE: one shared local Supabase stack (container supabase_db_vdvjthiuabourrnhmgjr, built from main's 628 migrations; max 20261029155000). No psql on the PC: run SQL with \`docker exec -i supabase_db_vdvjthiuabourrnhmgjr psql -U postgres -v ON_ERROR_STOP=1 -f - < file.sql\`. Run a CI suite exactly as CI does with \`${RUN} <suite.sql> ...\` — NOTE that runner reads suites from the MAIN checkout's supabase/tests; to run YOUR worktree's version, pipe it yourself through the same wrapper (copy run_suite.sh's awk wrapper) or temporarily point REPO in a copy of the runner at ${WT}. To apply a new migration locally: pipe it into psql as above (it persists in the local DB; that's fine). To return the DB to main's state: (cd ${WT} && supabase db reset) — slow (~2–4 min), only if needed.

TASK #23 (follow-ups to task #12, "cross-tenant write ties", merged as PR #94 and LIVE in production):
(a) public.audit_server_only_actions() returns 246 audit action names that only server code may write (client inserts of these names are refused). 53 of them are pinned by no test: neither the A8 scan (literal actions inserted by SECURITY DEFINER functions with the column order tenant_id, user_id, action) nor A10's explicit list in supabase/tests/external_ids_audit_ties_regression.sql covers them, so removing one from the constant would pass CI and let clients forge it. The 53 names, one per line: ${NAMES}. PIN THEM ALL: for each name, find where it is written server-side (SECURITY DEFINER SQL in supabase/migrations — often with a different column order or via a helper — or an edge function in supabase/functions using the service role) and add it to A10's list (keep A10's comment accurate). If a name has no server writer at all anywhere, do not silently pin it: report it (it may be dead) and still pin it only if keeping it blocked is right (a client must never write it).
(b) public.client_write_tie_gaps() (latest definition: supabase/migrations/20261029153000_storage_path_ties.sql) still carries owner exemptions for tasks #4, #5 and #7 (the allowed_reason CASE) that now match no row — on the local DB it returns only task #10's 12 ndis_claims rows. The #5 clause also matches audit_section_reviews by LIKE, which could hide a real regression there. REMOVE the #4/#5/#7 clauses, keep #10's exactly, in a NEW migration supabase/migrations/20261112100000_write_tie_gate_dead_exemptions.sql that CREATE OR REPLACEs the function with the full body copied from 20261029153000 (change nothing else; keep the same grants/revokes), ends with a self-check (the gate lists nothing with allowed_reason null; and every allowed_reason is task #10's), and has a short comment header explaining why.
(c) PROOF IN A SUITE: extend supabase/tests/cross_tenant_write_ties_regression.sql (or the suite that already tests the gate) so that, inside its rolled-back transaction, a deliberately untied client write policy on a table the old exemptions covered (audit_section_reviews, and one of user_roles / subcontractor_shift_claims / help_guide_misses) makes client_write_tie_gaps() report a row with allowed_reason NULL — i.e. the dead exemptions can never come back unnoticed — and that the only non-null allowed_reason is #10's.
Follow the suites' existing null-safety conventions (task #6: failures are collected, never swallowed via NULL; src/test/sql-suite-null-safety.test.ts and handoff tools/rewrite.py enforce the shape) — run \`npx vitest run src/test/sql-suite-null-safety.test.ts\` from the worktree after editing suites.
Owner rules: report deviations truthfully; never report success when something failed. Security change → it gets one independent verify with mutation testing and at most 2 fix rounds.`

const BUILD = {
  type: 'object',
  properties: {
    done: { type: 'boolean' },
    commit: { type: 'string' },
    namesPinned: { type: 'number' },
    namesWithoutServerWriter: { type: 'array', items: { type: 'string' } },
    whereWritten: { type: 'string', description: 'short map: name → file (grouped)' },
    migration: { type: 'string' },
    testsRun: { type: 'string', description: 'each command and result' },
    notes: { type: 'string' },
  },
  required: ['done', 'namesPinned', 'testsRun'],
}
const FINDINGS = {
  type: 'object',
  properties: {
    pass: { type: 'boolean' },
    findings: { type: 'array', items: { type: 'object', properties: {
      severity: { type: 'string', enum: ['high', 'medium', 'low'] }, title: { type: 'string' }, file: { type: 'string' },
      description: { type: 'string' }, evidence: { type: 'string' }, fix: { type: 'string' } }, required: ['severity', 'title', 'description', 'evidence'] } },
    mutants: { type: 'string', description: 'each mutant tried and KILLED/SURVIVED' },
  },
  required: ['pass', 'findings'],
}

const commitRule = (msg) => `Commit on the branch (git add only the files you changed) with a message starting "${msg}" whose last two lines are exactly:
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Ea1EvVkyr4bTkGbe2MohtH`

phase('Build')
const build = await agent(`${CONTEXT}

RESUME NOTE (soft pause 3, 2026-11-12): an earlier build agent was stopped mid-way. Its work is the WIP commit 27a70ce on this branch (new migration 20261112100000_write_tie_gate_dead_exemptions.sql and edits to cross_tenant_write_ties_regression.sql, external_ids_audit_ties_regression.sql and a third suite), and it had already applied its new client_write_tie_gaps() body to the local DB (not recorded in schema_migrations). Read that commit first (git show 27a70ce), keep what is correct, finish what is missing, and re-check everything it claimed — do not start over blindly. When you commit, squash nothing: add a normal commit on top.

YOUR JOB: implement (a), (b) and (c). Then: apply the new migration to the local DB; run external_ids_audit_ties_regression.sql, cross_tenant_write_ties_regression.sql, storage_path_ties_regression.sql and restrictive_auditor_policies_regression.sql from YOUR worktree through CI's wrapper, plus the null-safety vitest; all must pass. ${commitRule('Write-tie gate: pin every server-only audit name; drop dead owner exemptions (#23)')}`, { label: 'build:t23', phase: 'Build', schema: BUILD })

const verifyRound = (round, history) => parallel([
  () => agent(`${CONTEXT}

YOUR JOB (round ${round}): INDEPENDENT VERIFY BY MUTATION of the committed work on branch fix/write-tie-followups (git log -3 in the worktree). You may edit files in the worktree ONLY to apply a mutation, and must restore each (git checkout -- <file>, and re-apply the real migration to the DB if you mutated it) before the next. Never commit. Mutants to try (at least 12): remove each of 5 randomly chosen names from the 53 out of public.audit_server_only_actions() in the local DB (CREATE OR REPLACE a copy without it, inside a transaction you roll back, then run the suite's A10 block against it — or apply, run the suite, restore); re-add a #5-style clause excusing audit_section_reviews to the new function; re-add each of the #4 and #7 clauses; make the self-check pass vacuously; widen #10's clause to another table; drop the (c) proof's policy creation; make the (c) assertion check allowed_reason IS NOT NULL instead. Record KILLED/SURVIVED for each. Also re-run every touched suite unmutated (must pass) and check the migration applies twice cleanly (idempotent CREATE OR REPLACE). pass=true only if every mutant is killed and nothing else is wrong.${history}`, { label: `verify:mutation:r${round}`, phase: 'Verify', schema: FINDINGS }),
  () => agent(`${CONTEXT}

YOUR JOB (round ${round}): INDEPENDENT ADVERSARIAL REVIEW of the committed work on branch fix/write-tie-followups (git diff origin/main..HEAD in the worktree). READ-ONLY: do not edit or commit anything. Check: the new migration's function body is byte-for-byte the 20261029153000 body except the removed clauses (diff them); grants/revokes identical; the self-check is meaningful; the version 20261112100000 sorts after every existing migration and is unique; A10's additions are real server-only names (spot-check 10: find the writer; confirm no src/ client writer writes it — compare A9's client list); nothing pinned that a client legitimately writes (that would break the app: grep src/ for each name being inserted into audit_logs from the browser); the (c) proof would really fail if an exemption came back; null-safety conventions; no other behaviour change; production impact (what the owner's SQL-editor paste will change: only this function's body). pass=true only if nothing is wrong.${history}`, { label: `verify:review:r${round}`, phase: 'Verify', schema: FINDINGS }),
]).then((vs) => vs.filter(Boolean))

let verdicts = await verifyRound(1, '')
const rounds = [{ round: 1, verdicts }]
let fixRound = 0
while (verdicts.some((v) => !v.pass || (v.findings ?? []).some((f) => f.severity !== 'low')) && fixRound < 2) {
  fixRound++
  const findings = verdicts.flatMap((v) => v.findings ?? [])
  log(`fix round ${fixRound}: ${findings.length} finding(s)`)
  const fix = await agent(`${CONTEXT}

YOUR JOB: fix round ${fixRound} of 2. Independent verifiers reported:
${JSON.stringify(findings, null, 1)}
Mutation results: ${verdicts.map((v) => v.mutants ?? '').join(' | ')}
Check each finding against the code first (reject ones the code contradicts, with the reason). Fix the rest in the worktree, re-apply the migration locally if it changed, re-run the four suites (from the worktree, CI wrapper) and the null-safety vitest until green. ${commitRule(`Write-tie follow-ups: verification fixes round ${fixRound} (#23)`)}`, { label: `fix:t23:r${fixRound}`, phase: 'Fix', schema: BUILD })
  verdicts = await verifyRound(fixRound + 1, `\n\nThis is the re-verify after fix round ${fixRound}. The fixer reported: ${JSON.stringify({ commit: fix?.commit, notes: fix?.notes })}`)
  rounds.push({ round: fixRound + 1, fix, verdicts })
}
const clean = verdicts.every((v) => v.pass && !(v.findings ?? []).some((f) => f.severity !== 'low'))
if (!clean) log('Still not clean after the allowed fix rounds — escalate to the coordinator')
return { build, rounds, clean, fixRounds: fixRound }
