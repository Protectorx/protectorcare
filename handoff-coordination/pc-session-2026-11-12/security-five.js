export const meta = {
  name: 'security-five',
  description: 'Fix the 5 security leads from docs phase 2 (messages RLS, leave approval, compliance-doc verify, login rate limit, entity invite roles): build, verify with mutation testing, at most 2 fix rounds',
  phases: [
    { title: 'Build', detail: '3 builders, one worktree each, off main' },
    { title: 'Verify', detail: 'independent verify per area, with mutation testing' },
    { title: 'Fix', detail: 'at most 2 fix rounds, then escalate' },
  ],
}

// Owner rule: at most 5 agents at a time across ALL workflows. The WPZ workflow may hold 2, so never more than 3 here.
const MAX_CONCURRENT = 3
let activeAgents = 0
const waitingAgents = []
const acquireSlot = () => (activeAgents < MAX_CONCURRENT ? (activeAgents++, Promise.resolve()) : new Promise((r) => waitingAgents.push(r)))
const releaseSlot = () => { const next = waitingAgents.shift(); if (next) next(); else activeAgents-- }
const limitedAgent = (prompt, opts) => acquireSlot().then(() => agent(prompt, opts).finally(releaseSlot))

const WT = 'C:\\Users\\pc1\\desktop\\files\\pc-wt'
const BOARD = `${WT}\\handoff\\handoff-coordination\\pc-session-2026-11-12\\docs-phase2-owner-items.md`
const DOCS = `${WT}\\wpz\\docs\\platform` // the merged docs pages (read only) — the READMEs there hold each gap's evidence

const COMMON = `
ProtectorCare repo (Vite + React + TypeScript SaaS on Supabase; NDIS/aged-care providers, their workers, participants and families). Windows; Git Bash syntax. main = 8d5fab69.
The owner asked to fix five security problems that the documentation writers found while reading the code (evidence: ${BOARD}, and the folder READMEs under ${DOCS}). You fix ONE area, described below, on your own branch in your own worktree.
RULES (owner):
- Production Supabase project vdvjthiuabourrnhmgjr: READ-ONLY via the Supabase MCP execute_sql, and only schema/catalog reads (pg_policies, pg_proc definitions, pg_trigger, information_schema, counts). NEVER read secrets: password hashes, *_enc columns, vault, keys. Never write to production; never apply migrations there. Production has schema drift beyond the repo: build your migration against production's ACTUAL current policies/functions (read them), not only against what the repo's migrations say.
- Local database: the local Supabase stack is running in Docker. There is no psql on the PC; run SQL with \`docker exec -i supabase_db_vdvjthiuabourrnhmgjr psql -U postgres -d postgres -v ON_ERROR_STOP=1 < file.sql\`. Other agents share this database at the same time: test ONLY inside BEGIN … ROLLBACK (apply your migration, seed, assert, roll back). Never COMMIT DDL there, never \`supabase db reset\`, never stop or restart the stack.
- Migrations: one new file in supabase/migrations with the version you are given. Idempotent where practical (drop policy if exists / create). Pin search_path on any SECURITY DEFINER function. Don't loosen anything else. Unique version numbers only.
- Regression test: a new supabase/tests/<name>_regression.sql in the style of the existing suites (e.g. supabase/tests/external_ids_audit_ties_regression.sql): it seeds its own scratch data, impersonates roles with set local role authenticated + request.jwt.claims, asserts with RAISE EXCEPTION on failure, and wraps everything in BEGIN … ROLLBACK. It must cover the attack AND every legitimate flow that must keep working. Add the file to the list in .github/workflows/db-regression.yml if that workflow lists suites explicitly.
- Mutation testing (owner rule for security changes): after your fix passes, revert each meaningful piece of it one at a time (each policy clause, each trigger check, each code branch) and show your test fails for each; report killed/survived. Survivors need a new assertion or a reason they're equivalent.
- Map EVERY reader and writer of what you change before you change it: src/** (pages, hooks, worker phone app under src/pages/m or similar, participant/family portal), supabase/functions/** (service-role code bypasses RLS — note it but it's unaffected), SECURITY DEFINER RPCs, triggers, other policies. A fix that breaks a legitimate screen is a failed fix. Where the right behaviour is a product decision, choose the safer default, keep it narrow, and list it under ownerDecisions.
- No fake data; errors are never shown as empty states; honest copy.
- Front-end/edge tests: \`CI=1 npx vitest run <files>\`; typecheck \`npx tsc --noEmit -p tsconfig.app.json\`; for edge functions there is no deno on the PC — keep edits small and mirror existing patterns; say so in your report.
- Commit locally on your branch (do NOT push). Commit messages: plain English, no model names, end with:
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Ea1EvVkyr4bTkGbe2MohtH`

const AREAS = [
  {
    key: 'messages', wt: `${WT}\\sec-a`, branch: 'fix/sec-messages', versions: '20261114100000',
    task: `AREA: secure messages (gap NEW-shared-44 / the "SECURITY" note in docs/platform/shared/README.md). In production, public.secure_messages and public.message_threads each have one PERMISSIVE policy FOR ALL TO authenticated using (tenant_id = get_user_tenant_id(auth.uid())) — "Tenant isolation for secure_messages" / "Tenant isolation for message_threads" — so any login in the organisation (viewers included) can read, edit and delete every conversation through the API; only the UI filters by thread_participants. thread_participants has "Users see own thread participations" (user_id = auth.uid()) and "Thread creator can add participants". Restrictive same_tenant_refs_* and auditor_no_* policies exist and must stay.
GOAL: a login can read a thread and its messages only if it is a participant (thread_participants) — or the thread's creator while it adds the first participants; a login can post only into a thread it participates in, as itself (sender_id = auth.uid() is already enforced on insert); nobody edits or deletes other people's messages. Find every flow that reads/writes these tables (back-office Messages panel, worker phone app messaging, participant/family portal messages, notifications, any RPC) and make sure each still works; check whether thread_participants SELECT needs widening so participants can see who else is in their thread (without exposing other threads). Decide whether managers/company admins get any oversight read — default NO (the UI already shows them only their own threads); list it under ownerDecisions. Watch for RLS recursion between message_threads and thread_participants (use a SECURITY DEFINER helper with pinned search_path if needed).`,
  },
  {
    key: 'leave-docs', wt: `${WT}\\sec-b`, branch: 'fix/sec-leave-docs', versions: '20261114110000 (leave/attendance) and 20261114120000 (business_entity_documents)',
    task: `AREA (two parts, two migrations):
PART 1 — leave approval and attendance (gap NEW-staff-employee-11 in docs/platform/staff-employee/README.md; migration 20260723070000_worker_scoped_rls_sweep.sql). In production public.leave_requests has PERMISSIVE "Tenant isolation" FOR ALL (any tenant member) and the restrictive worker_self_scope / leave_no_self_approve / worker_no_delete all pass when my_employee_id() IS NULL. So a viewer, or any login with no linked employee record, can approve/reject any leave request (and delete it). The same applies to attendance check-out/delete — find the attendance table(s) the gap names and their policies in production.
GOAL: only the roles that approve leave (find who the product means: the approval engine's leave flow, the Leave approvals screen's role gate, is_tenant_staff's definition — and check whether 'viewer' counts as staff there) can change a leave request's status/reviewer fields or delete it; a worker can still create, view and cancel their own request; read access stays as it is unless it's also a leak (say so). Same idea for attendance: only the worker themself (their own open record) or approving staff may check out / edit / delete. Check the approval engine RPCs (SECURITY DEFINER?) still work.
PART 2 — compliance documents (gap NEW-provider-43 in docs/platform/provider/README.md). public.business_entity_documents has PERMISSIVE bed_member_rw FOR ALL for any active member of the business (business_entity_members), with no column guard, so a member (field workers included) can mark its own business's compliance documents verified (verified, verified_by, verified_at, status, expiry overrides — find the real columns) through the API. bed_staff_rw covers manager/company_admin/platform_admin of the row's tenant.
GOAL: members can still upload/replace/delete their own business's documents as the onboarding/renewal screens need, but only PRTCAS/staff verification paths can set the verification fields (a BEFORE INSERT/UPDATE trigger that rejects member changes to those columns is fine; check how PRTCAS verifies today — RPC, edge function or direct update — and keep it working). Also check whether field workers (non-admin members) should be able to write documents at all (gap NEW-provider-14 is about them seeing claims — out of scope; just note what you see).`,
  },
  {
    key: 'app', wt: `${WT}\\sec-c`, branch: 'fix/sec-app', versions: '(none expected — code only; if you need a migration use 20261114130000)',
    task: `AREA (two parts, code only):
PART 1 — login rate limit fails open (gap NEW-shared-23 in docs/platform/shared/README.md). src/lib/rate-limit.ts checkRateLimit returns true when supabase.functions.invoke reports an error — and the rate-limit edge function's refusal is an HTTP 429, which invoke turns into \`error\`. So the limit never blocks. Fix it so a 429 (FunctionsHttpError with status 429, or the function's own allowed:false body) blocks with the existing message on Login.tsx ("Too many login attempts. Please wait a minute and try again." — check the real copy), while a genuine infrastructure failure (network error, 5xx, function missing) still fails open as designed — say in the report why fail-open on infrastructure errors is kept (the owner can decide otherwise; list it under ownerDecisions). Read supabase/functions/rate-limit/index.ts to get the real contract. Update src/test/workflows.test.ts or add a focused test that proves 429 blocks and network errors don't. Also check the other callers of checkRateLimit.
PART 2 — entity worker invites can mint admins/owners (gap NEW-firms-25 in docs/platform/firms/README.md). supabase/functions/invite-entity-worker/index.ts accepts a free-text role from the caller, so an owner or admin calling it directly can create another admin or owner member. Read how roles work for business_entity_members (owner/admin/member/worker… — find the real set and who may grant what in the UI) and enforce it server-side: an allow-list of roles, owner can grant admin, nobody grants owner through invites, admins can't grant admin (unless the product clearly allows it — check the UI and any SQL helper; list the choice under ownerDecisions). Return a clear 4xx with an honest message for refused roles. No deno locally: keep the change small, mirror the function's existing patterns, and add a vitest unit test if the role check can be put in a pure helper (e.g. supabase/functions/_shared/) that vitest can import — check how other _shared helpers are tested in src/test.`,
  },
]

const BUILD = {
  type: 'object',
  properties: {
    committed: { type: 'boolean' }, commit: { type: 'string' }, branch: { type: 'string' },
    migrations: { type: 'array', items: { type: 'string' } }, tests: { type: 'array', items: { type: 'string' } },
    whatChanged: { type: 'string' }, flowsChecked: { type: 'array', items: { type: 'string' } },
    mutation: { type: 'string', description: 'each mutant: killed/survived' },
    ownerDecisions: { type: 'array', items: { type: 'string' } }, notDone: { type: 'array', items: { type: 'string' } },
    testsRun: { type: 'string' },
  },
  required: ['committed', 'whatChanged', 'flowsChecked', 'mutation', 'testsRun'],
}
const FINDINGS = {
  type: 'object',
  properties: { findings: { type: 'array', items: { type: 'object', properties: {
    title: { type: 'string' }, severity: { type: 'string', enum: ['high', 'medium', 'low'] }, file: { type: 'string' }, line: { type: 'number' },
    description: { type: 'string' }, evidence: { type: 'string' }, suggested_fix: { type: 'string' } },
    required: ['title', 'severity', 'file', 'description', 'evidence'] } }, mutationSummary: { type: 'string' } },
  required: ['findings'],
}
const FIX = {
  type: 'object',
  properties: { applied: { type: 'array', items: { type: 'string' } }, rejected: { type: 'array', items: { type: 'object', properties: { finding: { type: 'string' }, reason: { type: 'string' } }, required: ['finding', 'reason'] } },
    committed: { type: 'boolean' }, commit: { type: 'string' }, mutation: { type: 'string' }, testsRun: { type: 'string' } },
  required: ['applied', 'rejected', 'committed', 'testsRun'],
}

const verifyPrompt = (a, history) => `${COMMON}

You are the INDEPENDENT VERIFIER for one area. Do not trust the builder's report; check it.
${a.task}
Builder's worktree ${a.wt}, branch ${a.branch} (diff against 8d5fab69). History so far:
${JSON.stringify(history, null, 1)}
HARD RULES: read only in that worktree — no edits, no commits, no git state changes. Throwaway files go in %TEMP%. Local DB: BEGIN … ROLLBACK only.
CHECK: (1) the attack is really closed — try it yourself as the attacker role(s) against the local DB with the migration applied in a transaction, including variants the builder didn't test (other commands: SELECT/INSERT/UPDATE/DELETE/upsert, other roles: viewer, auditor, worker, member, other tenant, anon; RPCs or views that read the same table; storage paths); (2) every legitimate flow still works (read the screens and RPCs yourself); (3) the migration matches PRODUCTION's real current policies/functions (read them via MCP; catalog only) and applies cleanly on top of them; (4) mutation testing — independently mutate the fix (drop each clause/check) and confirm the tests fail; report survivors; (5) the regression suite is honest (no vacuous assertions, it would fail on main for the attack). Report only real problems with evidence.`

phase('Build')
const results = await pipeline(
  AREAS,
  (a) => limitedAgent(`${COMMON}\n\nYOUR WORKTREE: ${a.wt} on branch ${a.branch} (at 8d5fab69, node_modules linked). Work only there. Migration version(s): ${a.versions}.\n${a.task}`, { label: `build:${a.key}`, phase: 'Build', schema: BUILD }),
  async (build, a) => {
    const history = [{ build }]
    if (!build || !build.committed) return { area: a.key, branch: a.branch, history, status: 'build-failed' }
    for (let round = 0; round <= 2; round++) {
      const v = await limitedAgent(verifyPrompt(a, history), { label: `verify${round ? round + 1 : ''}:${a.key}`, phase: 'Verify', schema: FINDINGS })
      history.push({ verify: v })
      const f = (v && v.findings) || []
      if (!v) return { area: a.key, branch: a.branch, history, status: 'verify-failed' }
      if (f.length === 0) return { area: a.key, branch: a.branch, history, status: 'clean' }
      if (round === 2) return { area: a.key, branch: a.branch, history, status: 'escalate', open: f }
      const fix = await limitedAgent(`${COMMON}\n\nYOUR WORKTREE: ${a.wt} on branch ${a.branch}. Fix round ${round + 1} of at most 2.\n${a.task}\nFor EACH finding below: check it yourself; fix it if real (re-run your regression suite and redo mutation testing for what you change), otherwise reject it with the reason.\nFINDINGS:\n${JSON.stringify(f, null, 1)}`, { label: `fix${round + 1}:${a.key}`, phase: 'Fix', schema: FIX })
      history.push({ fix })
      if (!fix || !fix.committed) return { area: a.key, branch: a.branch, history, status: 'fix-failed', open: f }
    }
  },
)
return results
