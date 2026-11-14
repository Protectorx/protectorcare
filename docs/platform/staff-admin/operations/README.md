# Staff admin: operations

These pages are for company admins, platform admins and managers running day-to-day care work: getting
around Client Management, clients and their contacts, consent and checklists, care plans and the intake
chain, the Schedule, completing shifts, client and organisation documents, the Helpdesk and worker
support, SIL homes, and maintenance.

Help persona: staff_admin. The guides on these pages are generated into
`src/lib/help/generated/staff-admin-operations.ts` by `npm run docs:guides -- staff-admin/operations`.
The hand-written guides that already cover parts of this work (`create-client`, `remove-client`,
`create-shift`, `cancel-shift`, `log-helpdesk-request`, `add-employee`, `approve-timesheets`,
`add-prices` and `enable-module`) stay in `src/lib/help/guides.ts`. The pages link to them by id under
Related instead of generating duplicates.

## Pages

| Page | What it covers |
|---|---|
| [Getting around Client Management](client-management-tour.md) | Opening Client Management, the page menu (Operations, Clinical, Admin & Billing), switching between NDIS and Aged Care, opening a tab straight from a link, and logging support-coordination time and calls. |
| [Clients, contacts, consent and checklists](clients.md) | Creating, editing, marking inactive and deleting a client, inviting a client to the client portal, assigning preferred workers, printing a profile, contacts, consent records and the shift-completion checklist. |
| [Care plans and intake](care-plans-and-intake.md) | Creating and editing a care plan, goals and funded supports, the funding category tracker, fixing "Can't invoice", uploading and approving or discarding a plan, service agreements, plan review evidence packs and the intake pipeline. |
| [The Schedule](schedule.md) | Choosing what the Schedule shows, rostering, offering a vacant shift, moving, approving and cancelling shifts, publishing a week, roster templates, billing items, alerts and extra hours, shift swaps, worker capacity, and exporting or printing. |
| [Completing shifts](completing-shifts.md) | Completing a shift from the Schedule with the completion wizard, and finding out why a completed shift wasn't billed. |
| [Client and organisation documents](documents.md) | Uploading, requesting and sharing a client document, printing or downloading it, and storing files in Documents. |
| [Helpdesk and worker support](helpdesk-and-worker-support.md) | Logging a request on someone's behalf, replying to, assigning and resolving requests, the first-reply target, and answering worker support requests when the Helpdesk is off. |
| [SIL homes and the Roster of Care](sil-homes.md) | SIL houses, residents moving in and out, Roster of Care versions and blocks, absences, and reconciliation. |
| [Maintenance requests and equipment](maintenance.md) | Logging and completing maintenance requests, and the equipment register. |

## For a domain reviewer (D8)

These statements are quoted from the code, not from the legislation or the NDIS Pricing Arrangements, and
need a domain reviewer's check:

- Support-coordination time is always recorded against NDIS item 07_002_0106_8_3 (the code calls it
  "Coordination of Supports (Support Coordination Level 2)"), priced at the national cap
  ([Getting around Client Management](client-management-tour.md)).
- An NDIS participant number is 9 digits starting with 43 ([Clients](clients.md)).
- The award checks behind **Publish week** and the cancellation notice rules ([The Schedule](schedule.md)).
- The SIL rate windows (weekday daytime 06:00–20:00, evening 20:00–24:00, night 00:00–06:00, whole days
  for Saturday, Sunday and public holidays), the high-intensity 01_811–816 and standard 01_801–806 item
  series, the IRSS sharing rule, the fall-back to built-in rates, and whether ignoring a block's Workers
  count under-claims (NEW-staff-admin-operations-84) ([SIL homes](sil-homes.md)).
- The NDIS plan-management wording on care plans ([Care plans and intake](care-plans-and-intake.md)).

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
1x client-management-tour, 2x clients (then 201 onwards), 3x care-plans-and-intake, 4x schedule, 5x completing-shifts,
6x documents, 7x helpdesk-and-worker-support, 8x sil-homes, 9x maintenance. Entries marked *Security*
need a fix, not only a docs note. Entries marked *Plausible* depend on something the repository can't
settle (for example the database time zone or network timing) and are not cited on a page.

### Getting around Client Management

- NEW-staff-admin-operations-11: Choosing a second participant in the Coordinating bar while the first is
  still chosen usually loses the second participant's time on the record. It is never ended or billed, and
  its `coordinator_sessions` row stays open with `billing_processed = false`. The effect's cleanup ends the
  old session, then the effect body ends it again and starts the new one. The old session's `endSession`
  clears `stateRef.current` only after two or more awaits, while `startSession` replaces
  `stateRef.current` after one, so the old `endSession` clears the new session. The duplicate end is
  stopped from billing twice only by the unique `idempotency_key`, whose error is ignored. No server job
  processes open sessions. Evidence: `src/hooks/use-coordinator-session.ts`
  `if (stateRef.current.sessionId) endSession();` and `stateRef.current.sessionId = null;`; the unique
  `idempotency_key` on `coordinator_billing_entries`. Cited on the page.
- NEW-staff-admin-operations-12: Coordination time is lost when the browser tab is closed or reloaded, and
  a running call is never billed if the user leaves Client Management without clicking End call. Sessions
  end only in the effect's cleanup, there is no `beforeunload` handler, `stopCall` has no unmount cleanup,
  and nothing on the server sweeps open sessions. Evidence: `src/hooks/use-coordinator-session.ts`
  `return () => { endSession(); };`. Cited on the page.
- NEW-staff-admin-operations-13: Approve & bill on Billing Ops says the time is billed even when the
  participant's Coordination budget debit or the NDIS claim draft fails. The debit failure is only logged,
  and the `ndis_claims` insert's `{ error }` is never checked, so its try/catch never fires. The header
  text promises "Approve to invoice + debit the participant's Coordination budget". Evidence:
  `src/lib/coordination-billing.ts` `Coordination budget debit failed (non-fatal):`;
  `src/pages/BillingOps.tsx` (the "Coordination time billed" toast). Cited on the page.
- NEW-staff-admin-operations-14: Start call shows a running End call timer even when the
  `coordinator_sessions` insert failed. That call is never billed and no message appears. Evidence:
  `src/hooks/use-coordinator-session.ts` `callRef.current = { sessionId: data?.id || null, startedAt: Date.now() };`
  and `if (!c.sessionId || !tenantId || !userId || !clientId)` in `stopCall`. Cited on the page.
- NEW-staff-admin-operations-15: Clicking a tab in the Client Management page menu doesn't update `?tab=`
  in the address, so copying the address or refreshing returns to the tab the link named, not the one on
  screen. Minor. Evidence: `src/pages/ClientManagement.tsx` (the menu's `onClick` calls only
  `setScheduleLink` and `setActiveTab(item.id)`; there is no `setSearchParams`). Cited on the page.

### Clients, contacts, consent and checklists

- NEW-staff-admin-operations-21: Assigning a worker who was removed from a client fails with a raw
  database error. Unassign only sets `client_assignments.is_active = false`, the table has
  `UNIQUE(client_id, employee_id)`, the dialog offers the worker again, and the error toast shows
  "duplicate key value violates unique constraint "client_assignments_client_id_employee_id_key"". There
  is no in-app recovery. Evidence: `src/components/client-management/AssignWorkerDialog.tsx`
  `updateMutation("client_assignments", assignmentId, { is_active: false }` and
  `onError: (e: Error) => toast.error(e.message)`;
  `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` `UNIQUE(client_id, employee_id)`.
  Cited on the page.
- NEW-staff-admin-operations-22: The Clients tab loads only the 50 most recently created clients, and
  search filters those 50 in the browser. In an organisation with more than 50 clients, older clients
  can't be found, edited, invited or given workers from this tab. Evidence:
  `src/components/client-management/ClientsTab.tsx` `.order("created_at", { ascending: false })` and
  `.limit(50);`. Cited on the page.
- NEW-staff-admin-operations-23: The New Client form can keep a stale segment. `formSegment` is set once
  when the tab first renders and reset only when the form closes. After switching between NDIS and Aged
  Care with the Clients tab open, the next New Client form still shows and saves the previous segment, so
  an aged-care client can be filed as NDIS. Evidence: `src/components/client-management/ClientsTab.tsx`
  `const [formSegment, setFormSegment] = useState<Segment>(viewSegment);` and
  `payload.segment = formSegment;`. Cited on the page. The hand-written guide `create-client` in
  `src/lib/help/guides.ts` has no step to choose the segment and no warning about this, so someone following
  the in-app guide gets no prompt to check it. That guide needs a segment step and a warning (a WP2 or owner
  fix: this package doesn't edit `guides.ts`); until then the page's Related line says it lacks the step.
- NEW-staff-admin-operations-24: The delete confirmation says the client "is removed from every roster,
  claim picker and portal" and that "restoring them needs an administrator". Deleting only stamps
  `deleted_at`: shifts already rostered stay on the Schedule, the client's portal login can still read
  their record (its select policy has no `deleted_at` check), and once the client is deleted the Portals
  page can't remove that access. Nothing can restore a deleted client: the Data Recycle Bin doesn't list
  clients and `clients_select` hides deleted rows. Evidence:
  `src/components/client-management/ClientsTab.tsx` (the delete dialog text); `src/lib/migrate-mutation.ts`
  `{ deleted_at: new Date().toISOString() }`; `supabase/migrations/20260630000100_client_portal_login.sql`
  `FOR SELECT TO authenticated USING (user_id = auth.uid());`;
  `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` `and c.deleted_at is null`;
  `src/pages/DataRecycle.tsx` (its table list has no clients). Cited on the page. The hand-written guide
  `remove-client` in `src/lib/help/guides.ts` repeats the false text in its first note ("Deleting removes
  the client from every roster, claim picker and portal. Their records are kept (a soft delete), but
  restoring them needs an administrator."), so the help panel answers "delete a client" with it. That note
  needs a WP2 or owner fix (this package doesn't edit `guides.ts`); until then the pages that link the guide
  say its delete note is wrong.
- NEW-staff-admin-operations-25: Marking a client Inactive doesn't affect their client portal login, yet
  the Portals page lists them as Suspended and offers no Suspend or Remove button,
  because those are offered only for status Active. Staff can't cut an inactive client's access without
  setting them Active again. Evidence: `src/lib/portal-users.ts`
  `(c.status && c.status !== "active") || suspendedHere ? "Suspended"`; `src/pages/Portals.tsx`
  `if (row.status === "Active" && isManager && !isReadOnly)`. Cited on the page.
- NEW-staff-admin-operations-26: *Security.* Only the browser stops managers deleting clients. The
  `clients_update` policy lets any member of the organisation update a client row, `deleted_at` included,
  so a manager or employee can soft-delete a client through the API. For the owner and a security review,
  not for the user docs. Evidence: `src/components/client-management/ClientsTab.tsx`
  `const canDelete = hasRole("platform_admin") || hasRole("company_admin");`;
  `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` (`clients_update`, tenant
  check only).
- NEW-staff-admin-operations-27: The portal invite toast always says "the client will get an email to set
  a password". When the email already has a login, `portal-invite` links that login and sends no
  invitation (`invited: false`), but the toast is the same. Evidence:
  `supabase/functions/portal-invite/index.ts` `Invite failed (usually: email already registered).`;
  `src/components/client-management/ClientsTab.tsx` (the success toast). Cited on the page.
- NEW-staff-admin-operations-28: The Checklists tab has gaps. The phone app's Submit & check out never
  shows a checklist. A checklist can't be renamed, deleted or made default (or not default) after it is
  created, and items can't be edited. With several defaults the wizard takes one arbitrarily. A condition
  works only for the word `incident`. The first client also seeds five empty, non-default "checklists"
  named after intake tasks, which clutter the tab and do nothing. Evidence:
  `src/components/compliance/ComplianceChecklistManager.tsx` (only `createChecklist`, `addItem` and
  `deleteItem`); `src/components/compliance/ShiftCompletionWizard.tsx` `.limit(1)`;
  `src/lib/automations/client-onboard.ts` `is_default: false,`; `src/pages/mobile/CompleteShift.tsx` (no
  checklist). Cited on the page.
- NEW-staff-admin-operations-29: The Consent tab says "To correct a mistake, record a new consent that
  supersedes it", but the form always sends `_supersedes: null`, so no record can be linked as superseding
  another. Evidence: `src/components/client-management/ConsentTab.tsx` `_supersedes: null,`. Cited on the
  page.
- NEW-staff-admin-operations-20: *Security.* Recording and withdrawing a consent ignore the role list the
  table's insert policy sets. The Consent tab calls `grant_client_consent` and `revoke_client_consent`, which
  are SECURITY DEFINER and check only that the client (or consent) belongs to the caller's organisation, so
  the `cc_insert` policy (which leaves out viewers and auditors) never applies. Any signed-in login of the
  organisation, a viewer included, can record or withdraw a consent through the API. The page says the
  server checks only the organisation and doesn't cite this. For the owner and a security review. Evidence:
  `src/components/client-management/ConsentTab.tsx` `dbRpc("grant_client_consent", {`;
  `supabase/migrations/20261029130000_two_person_identity.sql` (`grant_client_consent`:
  `raise exception 'forbidden: client belongs to another organisation'`, no role check;
  `revoke_client_consent`: `raise exception 'forbidden' using errcode = '42501';`, no role check);
  `supabase/migrations/20260816100000_phase3_consent_to_share.sql` (`create policy cc_insert`).
- NEW-staff-admin-operations-201: Four screens keep different client lists under the same React Query key,
  `["clients", tenantId]`, and the app treats a cached list as fresh for 30 seconds. The Clients tab loads
  the 50 newest clients with every column; the Contacts and Documents tabs load every client's id and name;
  the Schedule's shift form loads every client's id, name and segment. Within 30 seconds of the Contacts or
  Documents tab or the shift form, the Clients tab shows rows with names only. Its pencil then opens Edit
  Client with most boxes empty (only the two identifiers are read fresh), and Update writes null over the
  client's organisation, contact details, date of birth, condition, support level, notes and plan manager
  and support coordinator details. Within 30 seconds of the Clients tab, the shift form offers only clients
  from those 50. A code fix is to give each query its own key. Evidence:
  `src/components/client-management/ClientsTab.tsx` `queryKey: ["clients", tenantId],` with `.limit(50);`
  and `email: c.email || "",` / `email: v.email || null,`; the same key in
  `src/components/client-management/ClientContactsTab.tsx`, `src/components/client-management/DocumentsTab.tsx`
  and `src/components/schedule/ShiftFormDialog.tsx`; `src/App.tsx` `staleTime: 30_000,`. Cited on the
  pages.

### Care plans and intake

- NEW-staff-admin-operations-31: Company admins and platform admins have no in-app link to the Provider
  Operations pages: `/ops/pipeline`, `/ops/care-plan`, `/ops/agreements`, `/ops/reviews`, `/ops/roster`,
  `/ops/compliance`, `/ops/costing` and `/ops/capacity`. Only managers who aren't admins get that sidebar,
  and the Ctrl/Cmd+K palette lists modules only. This matters most for Roster builder (`/ops/roster`), the
  only page where shift swaps are decided: admins reach it only from the Shift swap to approve
  notification. GAP-016 covers managers' missing links, not these. Evidence: `src/components/AppSidebar.tsx`
  (`isProviderOps` requires `manager` and not admin); `src/lib/provider-workspace.ts` `PROVIDER_CARE_OPS`;
  `src/components/CommandPalette.tsx` `getInstalledModules()`; `src/pages/provider/RosterBuilder.tsx`
  (the only page that renders `ShiftSwapRequests`). Cited on the pages.
- NEW-staff-admin-operations-32: The upload dialog says "One weekly recurring shift is generated per line",
  but it inserts a single shift per support line, dated the plan's start date at 09:00. The
  `is_recurring` / `recurrence_pattern` it saves are never expanded into later weeks. Evidence:
  `src/components/client-management/CarePlanUpload.tsx` `One weekly recurring shift is generated per line`
  and `shift_date: form.plan_start_date,`; nothing in `supabase/` or `src/lib/` expands `client_shifts`
  recurrence. Cited on the page.
- NEW-staff-admin-operations-33: Reading a document creates a new client record straight away when no
  client matches, before the plan is saved. Closing the dialog or discarding the plan leaves that client
  behind, yet the Discard message says "Discarded — nothing was created". Evidence:
  `src/components/client-management/CarePlanUpload.tsx` `await autoMatchOrCreateClient(parsed, currentClients);`;
  `src/pages/provider/CarePlanIntake.tsx` `Discarded — nothing was created; its draft visits were cancelled.`;
  `reject_pending_care_plan` in `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  never touches `clients`. Cited on the page.
- NEW-staff-admin-operations-34: A discarded plan stays on the Care Plans tab with its status (usually
  active), no badge saying it was discarded and no billing badge. Evidence:
  `src/components/client-management/CarePlansTab.tsx` (loads `care_plans` with no `review_status` filter;
  badges only for `pending_review` and `active`). Cited on the page.
- NEW-staff-admin-operations-35: Plans created with New Care Plan never get a service agreement.
  `draft_service_agreement_for_plan` is called only from the upload dialog, and no screen drafts an
  agreement for a plan that is already live. Evidence: `src/components/client-management/CarePlanUpload.tsx`
  (the only caller of `draft_service_agreement_for_plan` in `src/`);
  `src/components/client-management/CarePlansTab.tsx` (saves the plan and its funding buckets only).
  Cited on the page.
- NEW-staff-admin-operations-36: The Funding view on a care plan (Funds Management) is a stand-alone
  manual tracker. Spent is typed by hand, `ndis_funding_categories` is read by nothing else, and the view
  is labelled "NDIS funding categories" even for aged-care plans, which misleads next to the funding
  buckets that billing, plan reviews and agreement thresholds use. Evidence:
  `src/components/client-management/FundsManagement.tsx` `NDIS funding categories & budget tracking` and
  `spent_amount: parseFloat(form.spent_amount) || 0,`;
  `supabase/migrations/20260927140000_plan_reviews.sql` `from public.funding_buckets b`. Cited on the page.
- NEW-staff-admin-operations-37: A Private care plan created with a budget gets the aged-care funding
  bucket split (Care Services 60%, Package Management 15%, Care Coordination 15%, Consumables 10%).
  Evidence: `src/components/client-management/CarePlansTab.tsx`
  `form.plan_type === "ndis" ? "ndis" : "aged_care"`; `src/lib/funding-engine.ts` (the aged-care
  categories).
- NEW-staff-admin-operations-38: The Managed by fact on Care plan intake shows the client record's
  `plan_management_type`, while billing readiness uses the plan's `management_type`. The two can disagree,
  so a plan can look managed on intake and still be "Can't invoice: set plan management". Evidence:
  `src/lib/provider-workspace.ts` `if (c.client.plan_management_type) out.push({ k: "Managed by",`;
  `supabase/migrations/20260928120000_provider_workspace.sql` `cl.plan_management_type::text as pmt`;
  `_derive_engagement_classification` in
  `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` reads
  `cp.management_type`.
- NEW-staff-admin-operations-39: Discard on Care plan intake reports success on a plan someone else has
  already approved or discarded. `reject_pending_care_plan` never raises `not_pending_review`: every update
  is filtered on `review_status = 'pending_review'`, so it changes nothing, still cancels any draft shifts
  left on the plan, and returns without error, and the page shows "Discarded — nothing was created; its
  draft visits were cancelled." Only `approve_pending_care_plan` raises `not_pending_review`. Evidence:
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` (`reject_pending_care_plan`:
  `set review_status = 'dismissed' where id = _care_plan_id and review_status = 'pending_review';`);
  `src/pages/provider/CarePlanIntake.tsx` (the success toast). Cited on the page.

### The Schedule

- NEW-staff-admin-operations-41: A roster template's Recurrence (Weekly or Fortnightly) is saved and shown
  but never used. Generate always fills only the week on screen. Evidence:
  `src/components/client-management/RosteringTab.tsx` (`generateShifts` never reads
  `recurrence_pattern`). Cited on the page.
- NEW-staff-admin-operations-42: Add Template Shift labels the client "Optional", but
  `client_shifts.client_id` is NOT NULL and Generate saves the week in one insert, so one template shift
  without a client makes the whole week fail. Evidence: `src/components/client-management/RosteringTab.tsx`
  `placeholder="Optional"` and `if (kept.length) await insertMutation("client_shifts", kept);`;
  `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql`
  `client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,`. Cited on the page.
- NEW-staff-admin-operations-43: The Approve extra hours toast says billing stays at the rostered hours,
  but billing reads the attendance `worked_hours`, which the approval sets to the recorded hours. A shift
  billed after approval bills the extra time. Evidence: `src/components/ShiftAlertsManager.tsx` (the
  toast); `supabase/migrations/20260927100000_fix_first_hardening.sql`
  `set worked_hours = v_hours, overrun_approved_by = v_uid, overrun_approved_at = now()`;
  `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql`
  `hours (attendance worked_hours, else the rostered span)`. Cited on the page.
- NEW-staff-admin-operations-44: The template-generation toast tells users "Bulk edit → tick them → Set
  billing item", but the button reads "Set support item" (NDIS) or "Set service type" (aged care).
  Evidence: `src/components/client-management/RosteringTab.tsx` `In the Schedule: Bulk edit → tick them → Set billing item.`;
  `src/components/schedule/BulkEditBar.tsx` `Set {cfg.t.billingItem}`.
- NEW-staff-admin-operations-45: Shift-offer refusals reach the toast as raw lowercase server text, for
  example "this shift is not open for offers" and "only tenant staff may broadcast shift offers".
  Evidence: `src/components/schedule/BroadcastDialog.tsx` (`onError` shows `e.message`);
  `supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql`
  `raise exception 'this shift is not open for offers';`.

### Completing shifts

- NEW-staff-admin-operations-51: A completed shift with no price can't be priced anywhere in the app, so it
  is never billed: `bill_completed_shift` keeps refusing it with `no_unit_price` on every hourly retry.
  The Schedule hides Edit on a completed shift, Bulk edit refuses it ("Already completed — it can't be
  moved."), and the Finance page's "Set the support item / price on each shift" has no control for it.
  Evidence: `src/components/schedule/ShiftDetailSheet.tsx`; `src/lib/schedule.ts`
  `Already completed — it can't be moved.`; `src/components/finance/ShiftInvoiceGenerator.tsx`. Cited on
  the page.
- NEW-staff-admin-operations-52: *Plausible.* When a check-in has no shift link (Attendance tab check-ins,
  or manual entries outside the 2-hour window), the wizard looks it up by date with day bounds written
  without a time zone. If the database session runs in UTC (the Supabase default), an Australian check-in
  before about 10–11 am local time falls on the previous UTC day, so it isn't found and the wizard reports
  no check-in record. Evidence: `src/components/compliance/ShiftCompletionWizard.tsx`
  `.gte("check_in", shiftDay + "T00:00:00")` and `.lte("check_in", shiftDay + "T23:59:59")`.
- NEW-staff-admin-operations-53: The notification managers get when a worker adds a manual timesheet entry
  links to `/timesheet-approvals`, which isn't a route; the page is `/admin/timesheet-approvals`.
  Evidence: `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` and
  `supabase/migrations/20260927190000_worker_mobile_design_b.sql` (the `/timesheet-approvals` link);
  `src/App.tsx` (`/admin/timesheet-approvals`). Cited on the page: the workaround for a shift with no
  check-in depends on approving that entry, so the page says to open Timesheet Approvals from the sidebar.
- NEW-staff-admin-operations-54: *Plausible.* Online completion queues the compliance record, checklist
  answers, notes and service entries before the shift's status update. If the server refuses that update
  (for example a shift that starts more than 15 minutes from now), the completion fails but the queued
  rows stay and sync later, leaving a compliance record for a shift that isn't completed. Evidence:
  `src/components/compliance/ShiftCompletionWizard.tsx` (`enqueueWrite` for steps 1–4, then
  `updateMutation("client_shifts", shiftId, {`, then `processSyncQueue`);
  `supabase/migrations/20260927100000_fix_first_hardening.sql` (`client_shifts_completion_date_check`).
- NEW-staff-admin-operations-55: After completion the wizard sets `is_locked`, so Bulk edit then gives the
  misleading reason "Locked by a finalised pay run — it can't be moved." Evidence:
  `src/components/compliance/ShiftCompletionWizard.tsx` `{ is_locked: true, locked_at: now }`;
  `src/lib/schedule.ts` `Locked by a finalised pay run — it can't be moved.`.
- NEW-staff-admin-operations-56: When the client has family portal users, the wizard's "Shift Completed"
  notification goes to the person who completed the shift (`user.id`), not to the family. Evidence:
  `src/components/compliance/ShiftCompletionWizard.tsx` `tenant_id: tenantId, user_id: user.id, title: "Shift Completed",`.
- NEW-staff-admin-operations-57: The SLA check measures the delay from the shift's `completed_at` as it was
  read before completion (empty, so "now"), so the delay is about zero and the wizard never records an SLA
  breach. Evidence: `src/components/compliance/ShiftCompletionWizard.tsx`
  `const completedAt = shift.completed_at || now;` and `const slaBreach = delayMinutes > 120;`.
- NEW-staff-admin-operations-58: *Plausible.* If the billing call errors, `escalateFailure` sets
  `compliance_status = 'error'`. The Schedule's shift panel then shows Compliance as Pending and offers
  neither Complete nor Print, so the shift looks neither completed nor completable. Evidence:
  `src/lib/escalation-engine.ts` `.update({ compliance_status: "error", sync_status: "failed" })`;
  `src/components/schedule/ShiftDetailSheet.tsx` `const completed = s.compliance_status === "completed";`.

### Client and organisation documents

- NEW-staff-admin-operations-61: On Client Management → Documents, choosing All Clients in the client
  filter doesn't show every client's documents. The list fails with "Couldn’t load documents.", and Try
  again fails the same way; reloading the page is the only way back. The value `all` is passed as a
  `client_id` filter, and `client_documents.client_id` is a UUID, so the query is rejected. Evidence:
  `src/components/client-management/DocumentsTab.tsx` `<SelectItem value="all">All Clients</SelectItem>`
  and `if (clientId) q = q.eq("client_id", clientId);`;
  `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` (`client_id UUID NOT NULL`).
  Cited on the page.
- NEW-staff-admin-operations-62: Request Document on the client Documents tab only inserts a placeholder
  row (file name "Pending Upload", status `requested`, no file). Nobody is notified, the participant and
  family app never shows it, a later upload adds a separate row, and nothing can attach a file to the
  placeholder or remove it, so it stays requested for good. Evidence:
  `src/components/client-management/DocumentsTab.tsx` (`requestDoc`: `file_name: "Pending Upload"`,
  `status: "requested"`, no notification);
  `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql`
  (`_client_document_shareable` excludes `requested`; `mportal_documents` reads requests from
  `portal_requests`). Cited on the page.
- NEW-staff-admin-operations-63: The organisation Documents page (`/documents`) lists a folder's files by
  name, type and date only. A file can't be opened, downloaded, renamed or deleted, and a folder can't be
  renamed or deleted, so an uploaded file can't be got back from the page. The upload also puts the raw
  file name into the storage key (the client Documents tab makes it safe, because the storage API refuses
  some names), and Back always returns to the top level, not the parent folder. Evidence:
  `src/pages/Documents.tsx` (file rows render `file_name`, `mime_type` and `created_at` with no action;
  the upload path ends `${Date.now()}-${file.name}`; Back is `onClick={() => setCurrentFolder(null)}`).
  Cited on the page.
- NEW-staff-admin-operations-64: The client Documents tab can't delete a document or change its client or
  type. A file uploaded to the wrong participant stays on that participant's list; staff can only leave it
  unshared. Evidence: `src/components/client-management/DocumentsTab.tsx` (the only mutations are upload,
  `requestDoc` and the share switch `staff_set_document_shared`). Cited on the page.

### Helpdesk and worker support

- NEW-staff-admin-operations-71: With the Helpdesk switched on, the Worker support page's note implies
  only older requests are listed ("Requests from before are still listed here."). It lists every worker
  request, new ones included, and staff can answer them there, outside the Helpdesk, so the same request
  can be handled from two places. Evidence:
  `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` `support_requests`
  (filters `h.requester_kind = 'worker'`, no `routed_to` filter); `src/pages/SupportRequests.tsx`. Cited
  on the page.
- NEW-staff-admin-operations-72: Staff see error wording written for the person asking. If the module is
  switched off mid-session, `helpdesk_not_enabled` tells a manager requests can't be raised and to message
  their manager or care team; `ticket_closed` tells staff to raise a new request; and on
  `/support-requests`, `not_authorised` says "You don't have access to the helpdesk." although that page
  isn't the Helpdesk. Evidence: `src/lib/helpdesk.ts` (one `ERRORS` map shared by requester and staff
  hooks); `src/hooks/use-helpdesk.ts` (`helpdeskError` in the staff hooks).
- NEW-staff-admin-operations-73: The Worker support warning "This worker can no longer sign in to see
  replies — contact them directly." gives the wrong cause. It shows only when the request has no requester
  login at all, never when a worker has left or been unlinked; those workers get no warning until a reply
  is sent. Evidence: `src/pages/SupportRequests.tsx` `{!request.has_login && `;
  `supabase/migrations/20260930050000_helpdesk.sql` `'has_login', t.requester_user_id is not null`. Cited
  on the page.
- NEW-staff-admin-operations-74: An internal note on an Open Helpdesk request moves it to In progress and
  assigns it to the note's author. The person who asked then sees "Being looked at" although nobody has
  replied. The overdue flag still tracks the missing first reply. Evidence:
  `supabase/migrations/20260930050300_sc_provider_review.sql`
  `status = case when status = 'open' then 'in_progress' else status end` (not limited to replies);
  `src/lib/helpdesk.ts` (`REQUESTER_STATUS_LABEL`). Cited on the page.

### SIL homes and the Roster of Care

- NEW-staff-admin-operations-81: Several SIL Homes buttons show a success message without checking that
  the database saved the change: Create (house) shows "House created", Add (resident) "Resident added",
  Move out "Move-out recorded" and Add block "Block added". Copying blocks into a new draft isn't checked
  either. Real refusals that still show success: adding a resident to a full house, adding a participant
  who still lives in another SIL house, a move-out dated before the move-in, and adding a block after
  someone else activated the version. Evidence: `src/pages/SilHouses.tsx` (`createHouse`, `addResidency`,
  `moveOut` and `addBlock` await the insert or update and never read `error`);
  `src/integrations/supabase/db.ts` `export const dbUntyped = supabase as any;`;
  `supabase/migrations/20260907150000_phaseD1_sil_domain.sql`
  `raise exception 'the house is at capacity (% of % rooms occupied)'` and
  `create unique index if not exists sil_residency_one_current`. Cited on the page.
- NEW-staff-admin-operations-82: SIL Reconcile & claim can't produce claims. Coverage
  (`sil_coverage_shifts`) has no writer anywhere in ProtectorCare: no screen, edge function or trigger. So
  every Roster of Care hour shows as a gap, sleepovers show as not covered, Claimable stays at $0,
  absences have no effect (they apply only to delivered coverage), and Generate claims always ends with
  "No claimable lines in this run." Evidence: `src/lib/sil-claims.ts`
  `dbUntyped.from("sil_coverage_shifts")`; `src/lib/sil-reconcile.ts` (only `completed` coverage counts);
  `supabase/migrations/20261029150000_cross_tenant_write_ties.sql`
  `actor: no client insert writer`. Cited on the page.
- NEW-staff-admin-operations-83: The move-out confirmation misleads twice. It says the resident is moved
  out from today, but the date saved is today's date in UTC, which is the previous day on an Australian
  morning (before 10 am AEST, 11 am AEDT). It says they stop counting toward the house's SIL sharing and
  claims from that date, but reconciliation shares hours by the active Roster of Care version's block
  shares and never checks residency, so the resident keeps their share until a new version without them
  is activated. The default Move-in and Effective from dates have the same UTC problem. Evidence:
  `src/pages/SilHouses.tsx` `update({ move_out_date: new Date().toISOString().slice(0, 10) })`;
  `src/lib/sil-claims.ts` (`blocksForDate` returns the version's blocks as saved). Cited on the page.
- NEW-staff-admin-operations-84: A Roster of Care block's Workers count and Ratio label are saved and
  shown, but reconciliation never reads them. A block's hours are shared once between its residents, so a
  block entered as 2 workers is priced as one worker's hours. A domain reviewer should say whether this
  under-claims or whether multi-worker cover is meant to be entered as separate blocks. Evidence:
  `src/lib/sil-claims.ts` `sil_roc_blocks(day_of_week, start_time, end_time, coverage_type, shares)`;
  `src/pages/SilHouses.tsx` (saves `worker_count` and `ratio_label`). Cited on the page.
- NEW-staff-admin-operations-85: Reconciliation reads only the active Roster of Care version and ignores
  superseded ones. Once a newer version is activated, days the older version governed come up as having no
  active version, and nothing can be claimed for them. This contradicts the page header ("The version
  effective on the service date governs claiming") and the code's own comment that it mirrors
  `roc_version_for`, which includes superseded versions. Evidence: `src/lib/sil-claims.ts`
  `Mirrors roc_version_for(house, date)`; `supabase/migrations/20260907150000_phaseD1_sil_domain.sql`
  `status in ('active', 'superseded')`. Cited on the page.

### Maintenance requests and equipment

- NEW-staff-admin-operations-91: Saves on `/maintenance` fail silently. Creating a request, adding
  equipment and completing a request have no error handler, and the app's query client reports query
  errors only, not save errors. A refused or failed save (permissions, rate limit, a read-only auditor)
  leaves the form open, or for Complete does nothing, with no message. Create and Add aren't disabled
  while a save runs, so a double click can create duplicates. Evidence: `src/pages/Maintenance.tsx` (each
  `useMutation` has `onSuccess` only); `src/App.tsx` (a `QueryCache` `onError`, no `MutationCache`);
  `src/lib/migrate-mutation.ts` (throws on error). Cited on the page.
- NEW-staff-admin-operations-92: The Maintenance forms aren't reset after a successful save, so New Request
  and Add Equipment reopen with the previous entry's text and choices. Evidence: `src/pages/Maintenance.tsx`
  `setEqOpen(false); toast.success("Equipment added");` and
  `setReqOpen(false); toast.success("Request created");` (no form reset).
- NEW-staff-admin-operations-93: The `maintenance_to_inventory` automation, described as "Update parts
  inventory when maintenance is completed", does nothing beyond a toast: completing a request calls
  `triggerWorkflow`, which is intentionally a no-op. The IoT path that would raise requests is unreachable,
  and it writes status `pending` and priority `normal`, values the page never uses. Users never see this,
  so the page doesn't document it as a feature. Evidence: `src/lib/automations/maintenance-inventory.ts`;
  `src/lib/workflow-trigger.ts` `intentionally a no-op`; `src/lib/automation-registrations.ts`;
  `src/lib/automations/iot-maintenance.ts`.
