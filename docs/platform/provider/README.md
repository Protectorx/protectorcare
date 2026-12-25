# Provider

These pages are for care-provider subcontractors working under [PRTCAS](../_glossary.md#prtcas) in the
Provider Portal (`/provider-portal`). Under [BR-1](../_glossary.md#br-1) a subcontractor is not NDIS- or
aged-care-registered, so PRTCAS holds the registration, allocates its clients to the subcontractor, and
pays it for the visits its workers deliver. The pages cover the portal overview and how to get around it,
onboarding clients, booking and cancelling visits, visit notes and the job board, workers and portal
access, compliance documents, invoices to PRTCAS, remittance and accounting software, messages, in-house
coordination, and leaving PRTCAS once the business becomes registered.

Help persona: provider. The guides on these pages are generated into `src/lib/help/generated/provider.ts`
by `npm run docs:guides -- provider`. Every guide has `personas: [provider]` and `entityCap: owner`: it
shows to an owner or admin of the subcontractor business, not to its field workers.

Most subcontractors work in a [subcontractor space](../_glossary.md#subcontractor-space): an area inside
PRTCAS with no organisation of its own. They open the workspace from the Provider Portal and move between
sections with the menu across the top. A few businesses approved before spaces existed still run a legacy
workspace (an organisation of their own) and reach the same sections from the sidebar. In a legacy
workspace the sections open for company admins and managers, and several actions also need a login that
is a member of the business. The sidebar links to the sections show only for members of the business, so
another company admin or manager types the page's address (NEW-provider-12). Every task says where the two
differ.

## Pages

| Page | What it covers |
|---|---|
| [Your Provider Portal](your-portal.md) | Getting around the workspace, telling a PRTCAS space from a legacy workspace, the **Your PRTCAS space** card, a participant's care log, delivery claims and remittances on the overview, and what field workers see. |
| [Clients, bookings and the job board](clients-bookings-and-job-board.md) | Onboarding a new client to PRTCAS, booking a visit, cancelling a visit, reading your workers' visit notes, and accepting or declining a job board offer. |
| [Workers and portal access](workers-and-portal-access.md) | Adding a worker and getting their screening recorded, resending a worker's phone app invite, and suspending or reactivating a family member's portal access. |
| [Compliance documents](compliance-documents.md) | Uploading a renewal, the document statuses and expiry reminders (90, 30, 7 and 1 day), and getting a business reinstated after an automatic suspension. |
| [Invoices, remittance and accounting](invoices-remittance-and-accounting.md) | Submitting the monthly invoice to PRTCAS, visits held back for want of a verified check-in, the amounts on an invoice row, remittance, and connecting, checking and disconnecting Xero, QuickBooks Online or MYOB Business. |
| [Messages with PRTCAS, clients and workers](messages.md) | Starting a conversation with PRTCAS operations, a client or a worker, and reading and replying. |
| [Coordination and leaving PRTCAS](coordination-and-leaving-prtcas.md) | The 5-client coordination unlock, assigning and ending an in-house coordinator, a coordinator amending a care plan, leaving PRTCAS after becoming registered (and cancelling it), and the API / MCP connections page. |

## Guides not on these pages

- `provider-family-request` (Approve a family member's access request, on the Provider Portal) is in the
  design's provider guide list but is written with workflow EO-12 on `firms/family-access-requests.md`,
  which generates it into `firms.ts`. It is not repeated here, so the id stays unique. Pages here name it
  under Related.

## For a domain reviewer (D8)

These statements are quoted from the code, not from the legislation or the regulator's guidance, and need
a domain reviewer's check:

- Who must join as a PRTCAS subcontractor and who may leave: a business "not registered with the NDIS
  Quality and Safeguards Commission" and "not an approved aged care provider", and leaving after "30
  days' notice" once registered ([Coordination and leaving PRTCAS](coordination-and-leaving-prtcas.md)).
- The compliance documents a care-provider subcontractor must hold, as seeded in the code: public
  liability insurance and the NDIS Worker Screening Check (required, expiring), professional indemnity
  insurance (optional, expiring), a police check, a witnessed statutory declaration and the subcontractor
  agreement (required, not expiring), and a conflict-of-interest declaration (optional)
  ([Compliance documents](compliance-documents.md)).
- That only a worker with a current, cleared NDIS Worker Screening Check can be rostered, and that no role
  may override the screening gate ([Clients, bookings and the job board](clients-bookings-and-job-board.md),
  [Workers and portal access](workers-and-portal-access.md)).

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by
page: 1x your-portal (and problems that run across the whole portal), 2x clients-bookings-and-job-board,
3x workers-and-portal-access, 4x compliance-documents, 5x invoices-remittance-and-accounting, 6x messages,
7x coordination-and-leaving-prtcas. Where two writers found the same gap, it is listed once. Entries
marked *Security* need a fix, not only a docs note; entries marked *Decide* need an owner decision.

### Your Provider Portal, and across the portal

- NEW-provider-11: A PRTCAS space has no notification bell. Notifications are written for space owners
  and admins, but neither the space frame of the workspace pages nor the tenant-less Provider Portal shows
  them: "New job offer", "Compliance document expiring" (which links to `/entity`), "New message from
  {client}" (which links to `/provider-portal/messages`), every step of leaving PRTCAS including PRTCAS's
  rejection reason (which links to `/admin`), and "Participant added to your caseload" for a space
  coordinator. The space menu shows no unread counts either. Legacy workspaces see these under the bell
  in the full app. Evidence: `src/pages/subcontractor/SubcontractorShell.tsx` (the space header has only
  the business name and **Sign out**); `src/pages/ProviderPortal.tsx`
  `const Shell: any = tenant ? AppLayout : Fragment;`; `src/components/AppLayout.tsx` `<NotificationCenter />`;
  `supabase/migrations/20260926130000_job_board_flow.sql` `'New job offer'`;
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` `'compliance_expiry', '/entity'`;
  `supabase/migrations/20261002021200_subcontractor_space_messages.sql` `'info', '/provider-portal/messages'`;
  `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql`
  (`_notify_subcontractor_transition`, link `/admin`); `supabase/migrations/20261002021300_subcontractor_space_coordination.sql`
  `'Participant added to your caseload'`. Cited on Your Provider Portal, Clients, bookings and the job
  board, Compliance documents, Messages, and Coordination and leaving PRTCAS.
- NEW-provider-12: A legacy workspace's sidebar decides who is a subcontractor from business membership,
  not from the role the workspace pages check. A login that is a member of the business with any role
  other than `field_worker` gets only the workspace links, including legacy workers added as
  `provider_worker` members, whose links all bounce back to the overview. A company admin or manager who
  is not a member of the business can open every workspace page but gets no sidebar link to any of them.
  Evidence: `src/components/AppSidebar.tsx`
  `isSubcontractor: !!tenant && (myEntities ?? []).some((e) => e.entity_type === "provider" && e.member_role !== "field_worker"),`
  and `.filter((l) => !navCtx.isSubcontractor || l.id.startsWith("sub-"))`;
  `supabase/migrations/20261002020900_subcontractor_space_workers.sql` `'provider_worker'`;
  `src/pages/subcontractor/SubcontractorShell.tsx` `if (!tenant || !isManager) return <Navigate to="/provider-portal" replace />;`.
  Cited on Your Provider Portal, Clients, bookings and the job board, Workers and portal access,
  Invoices, remittance and accounting, Messages, and Coordination and leaving PRTCAS (the Where rows for
  a company admin or manager who isn't a member).
- NEW-provider-13: Refusals of a care-log report upload or open never reach the user. Any refusal from
  `participant-reports` (not engaged with the participant, file too large, storage failure) shows the
  generic "Edge Function returned a non-2xx status code" instead of the function's reason. The same class
  as GAP-082. Evidence: `src/components/entities/ParticipantReports.tsx`
  `if (error) throw new Error(error.message || "Request failed");`;
  `supabase/functions/participant-reports/index.ts` (403 and 400 responses with reasons);
  `src/lib/edge-function-error.ts` `supabase-js turns every non-2xx into a FunctionsHttpError`. Cited on
  Your Provider Portal.
- NEW-provider-14: *Decide.* Field workers see their business's money on the Provider Portal: every
  delivery claim with its remittance amount, and all of the provider's remittances (**Billed**,
  **Platform fee**, **Your share**). Whether workers should see the business's finances needs an owner
  decision. Evidence: `supabase/migrations/20260722210000_subcontractor_claim_reconciliation.sql`
  `e.provider_id = sc.provider_id`; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  `SELECT e.provider_id FROM public.employees e`. Not cited; the page states what field workers see.
- NEW-provider-15: The **Your PRTCAS space** card fails silently. If `get_my_space` fails, the card and the
  **Registration — leave PRTCAS** panel simply don't render, with no error, so a space owner can't tell a
  loading failure from not being a space owner. Evidence:
  `src/components/subcontractor/SubcontractorRulePanels.tsx`
  `const { data: space } = useQuery({ queryKey: ["my_space"], queryFn: () => rpc<MySpace | null>("get_my_space") });`
  and `if (!space) return null;`. Cited on Your Provider Portal.

### Clients, bookings and the job board

- NEW-provider-21: **Repeats** (**Weekly**, **Fortnightly**, **Monthly**) books one visit and only marks it
  as repeating. Nothing creates the later visits; the only effect is that the next booking's **Date**
  defaults to the next date in the pattern. Evidence:
  `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` (one insert in `sub_book_shift`);
  `src/pages/subcontractor/SubShifts.tsx` (the legacy branch inserts one row);
  `src/hooks/use-subcontractor-workspace.ts` `The date a new booking defaults to: the next date on the client's repeating pattern`.
  Cited on Clients, bookings and the job board.
- NEW-provider-22: The booking confirmation says the worker was "notified in the worker app", but nothing
  notifies the worker: no trigger on `client_shifts` and nothing in `sub_book_shift` sends a notification.
  The visit just appears on the worker's schedule. Evidence: `src/pages/subcontractor/SubShifts.tsx`
  `notified in the worker app`; `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` (no
  notification call); no notification trigger among the `client_shifts` triggers in `supabase/migrations`.
  Cited on Clients, bookings and the job board.
- NEW-provider-23: A PRTCAS space can't move a visit or change its worker from the screen, although
  `sub_change_shift` supports both. The page only calls it to cancel, so the workaround is to cancel and
  book again. Evidence: `src/pages/subcontractor/SubShifts.tsx` `_cancel: true`;
  `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` (`sub_change_shift`). Cited on
  Clients, bookings and the job board.
- NEW-provider-24: Bookings in a legacy workspace skip the server checks for approved scope, past dates
  and client and worker ownership: the browser inserts into `client_shifts` directly. Only the screening,
  overlap and onboarding triggers apply. Evidence: `src/pages/subcontractor/SubShifts.tsx`
  `BR-1 space: no tenant — the booking goes through sub_book_shift.`;
  `supabase/migrations/20261002021000_subcontractor_space_shifts.sql`
  `Legacy own-tenant workspaces keep booking directly in their tenant (unchanged).`. Not cited; the page
  states it as a rule.
- NEW-provider-25: The **Job board** empty state says "Approved listings in your area appear here", but
  offers go to every eligible subcontractor whatever its area. Evidence:
  `src/pages/subcontractor/SubJobs.tsx`; `decide_job_listing` in
  `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` (no area filter). Not cited.
- NEW-provider-26: A company admin or manager of a legacy workspace who is not a member of the business
  can open **My clients** and **Job board**, but **Send to PRTCAS** stays greyed out and **Job board** is
  always empty, with no explanation on screen. Evidence: `src/pages/subcontractor/SubClients.tsx`
  `disabled={submit.isPending || !entity.data}`; `useMyProviderEntity` in
  `src/hooks/use-subcontractor-workspace.ts` needs a membership; `get_my_job_offers` needs an owner or
  admin membership. Not cited; the page says who can act.
- NEW-provider-27: The **My clients** description says it shows only the clients the business brought
  onboard, but in a space the list shows every client actively allocated to the business, job-board
  clients included. Evidence: `src/pages/subcontractor/SubClients.tsx` (the page description);
  `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` (`_sub_client_pairs` joins every
  active allocation). Not cited.

### Workers and portal access

- NEW-provider-31: Adding a worker whose email already has a login shows "Invite sent" whenever the
  invitation email is merely queued, even when email delivery isn't set up, so the email may never leave.
  A worker in a PRTCAS space then has no other way to accept: the invitations banner is only in the full
  app, and the provider never sees the accept link. Evidence:
  `supabase/functions/invite-entity-worker/index.ts`
  `emailQueued = res.ok && (res.data?.queued === true || res.data?.already_sent === true);` (ignores
  `delivery_configured`); `supabase/functions/send-transactional-email/index.ts`
  `Email queued but SES is not configured`; `src/components/AppLayout.tsx` (the only place the banner
  renders). `worker-mobile-issue-invite` already handles `delivery_configured`. Cited on Workers and
  portal access.
- NEW-provider-32: Refusal reasons from `invite-entity-worker` ("Only the business owner can add workers",
  "Your business must be approved before adding workers", "valid email required") and from
  `worker-mobile-issue-invite` never reach the screen. **My workers** shows "Edge Function returned a
  non-2xx status code" and **My portals** the generic "We couldn't send the invite" message, so the
  specific branches in `WorkerMobileInviteButton` can't be reached. GAP-082 names only create-auditor and
  ndis-admin. Evidence: `src/pages/subcontractor/SubWorkers.tsx`
  `if (error || msg) throw new Error(msg || error?.message || "Invite failed");`;
  `src/lib/edge-function-error.ts` `supabase-js turns every non-2xx into a FunctionsHttpError`;
  `src/components/employees/WorkerMobileInviteButton.tsx`
  `const rawMsg = ((res as any)?.error || error?.message || "").toString();`. Cited on Workers and portal
  access.
- NEW-provider-33: **Send screening to PRTCAS** shows raw server codes (`not_authorised`, `read_only`,
  `check_number_and_expiry_required`), the same pattern as GAP-069 on booking. Evidence:
  `src/pages/subcontractor/SubWorkers.tsx` (`submitScreening` shows `e.message`);
  `supabase/migrations/20261002020900_subcontractor_space_workers.sql` (`sub_submit_worker_screening`).
  Not cited; the page lists the code a user can reach.
- NEW-provider-34: After **Send invite** succeeds, **My workers** doesn't refresh, so a new worker appears
  only after a reload. Evidence: `src/pages/subcontractor/SubWorkers.tsx` (the invite's success handler
  closes the dialog and resets the form only). Not cited; the steps tell users to reload.
- NEW-provider-35: Adding an existing-login email again reuses any invitation still marked pending, even
  after its 14-day expiry has passed. The worker's accept then fails with `invitation_expired`, and only
  the next add creates a working invitation. Evidence: `supabase/functions/invite-entity-worker/index.ts`
  (selects `.eq("status", "pending")` with no expiry check);
  `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` (`expires_at` defaults to 14
  days; `accept_entity_worker_invitation` raises `invitation_expired`). Not cited.
- NEW-provider-36: On **My portals** a family member's request that is still waiting for approval shows as
  **Suspended**, because waiting requests are stored switched off and the status checks that first.
  **Reactivate** on such a row switches it on without approving it, and only then does it show
  **Awaiting approval**. Evidence: `supabase/migrations/20261002021200_subcontractor_space_messages.sql`
  `case when not coalesce(f.is_active, false) then 'suspended'`; `supabase/functions/family-verify/index.ts`
  `No token is issued while pending (is_active stays false,`. Cited on Workers and portal access.

### Compliance documents

- NEW-provider-41: PRTCAS has no screen to verify a renewal from an approved subcontractor. Verifying or
  rejecting each document is only in the onboarding review dialog, which opens only for a business still
  in onboarding (submitted or changes requested), and PRTCAS gets no notification of a renewal. A renewed
  document stays "Awaiting PRTCAS verification". Evidence: `src/pages/PrtcasApprovalInbox.tsx`
  `.in("onboarding_status", ["submitted", "changes_requested"])`; `src/pages/NdisProviderAdmin.tsx` (the
  review button only when pending); `src/components/entities/SubcontractorReviewDialog.tsx`. Cited on
  Compliance documents.
- NEW-provider-42: No screen fully reinstates an automatically suspended care-provider subcontractor.
  **Reactivate** in the business directory sets only the business's status and leaves its onboarding
  status suspended, so claims and allocations stay refused and the expiry job stops reminding and
  re-suspending it. Approving through `record_onboarding_review`, which sets both, is only in the review
  dialog, which never opens for a suspended business. Evidence:
  `src/components/entities/BusinessEntitiesAdmin.tsx`
  `{e.status === "suspended" && <Button size="sm" variant="outline"`;
  `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` (`_subcontractor_may_deliver`
  checks the onboarding status); `supabase/migrations/20261029130000_two_person_identity.sql`
  (`record_onboarding_review`). Cited on Compliance documents.
- NEW-provider-43: *Security.* Any active member of a business, field workers included, can mark its own
  compliance documents verified (and set `verified_at`) through the API: the member policy allows every
  write with no column restriction, and no trigger guards the status. Evidence:
  `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` (`bed_member_rw`, `FOR ALL`);
  no other policy or trigger on `business_entity_documents.status` in `supabase/migrations`. Not cited.
- NEW-provider-44: A renewal doesn't reset the record of the last reminder sent. If the old document's
  last reminder was the 90-day one (the usual case for a renewal 31 to 90 days out), the renewed
  document's 90-day reminder is skipped. Evidence: `src/components/entities/OnboardingForm.tsx` (the saved
  row omits `last_reminder_window`); `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  `IF v_window IS NOT NULL AND r.last_reminder_window IS DISTINCT FROM v_window THEN`. Not cited; the page
  states it.
- NEW-provider-45: Replacing an e-signed subcontractor agreement by upload writes the file to the
  `subcontractor-docs` store but leaves the record pointing at the `files` store, so PRTCAS's **View**
  opens the wrong store. Evidence: `src/components/entities/OnboardingForm.tsx`
  `supabase.storage.from("subcontractor-docs").upload(path, file, { upsert: true })` (the saved row
  doesn't set `storage_bucket`); `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  `storage_bucket = 'files'` (`tg_link_esigned_agreement`); `src/components/entities/SubcontractorReviewDialog.tsx`
  `view(d.file_path, d.storage_bucket)`. Not cited.
- NEW-provider-46: The expiry reminder names the business by its legal name and the document by its raw
  code (for example `public_liability_insurance`), not its label. Evidence:
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` `r.legal_name || ': ' || r.doc_type || ' expires in '`.
  Not cited; the page states it.
- NEW-provider-47: `get_my_onboarding` takes any kind of business and prefers one still onboarding, so a
  provider owner who is also a member of a plan-management or support-coordination firm that is still
  onboarding sees that firm's documents on **Compliance**. Evidence:
  `supabase/migrations/20260722020000_encrypt_entity_bank.sql`
  `ORDER BY (b.onboarding_status NOT IN ('active','suspended','rejected')) DESC`. Not cited.

### Invoices, remittance and accounting

- NEW-provider-51: When the accounting sign-in is cancelled or fails before ProtectorCare can match it,
  `accounting-callback` sends the browser to `/finance?tab=invoices`, not back to
  `/provider-portal/accounting`. A PRTCAS space has no Finance page, so its owner sees no failure message
  and the card just stays **Not connected**; a legacy workspace lands on Finance instead of the page it
  started from. Evidence: `supabase/functions/accounting-callback/index.ts`
  `let page = "/finance?tab=invoices&";` and
  `if (u.searchParams.get("error") || !code || !state) return back("", "error");` (both before the page
  is switched to the Provider Portal). In a legacy workspace whose Finance page opens, that page's
  accounting dialog reads the same `accounting=:error` value when it loads and shows a "connection failed"
  toast (`src/components/finance/AccountingIntegrationDialog.tsx`, always mounted by `src/pages/Finance.tsx`).
  Cited on Invoices, remittance and accounting.
- NEW-provider-52: The account boxes' hint says "Nothing is posted until both are set." That is
  misleading: invoices to PRTCAS post with no accounts set, and a payment with nothing retained needs only
  the bank account. Evidence: `src/pages/subcontractor/SubAccounting.tsx` `Nothing is posted until both are set.`;
  `supabase/functions/accounting/sync.ts` (invoices are pushed before `accounting_owner_mapping` is read);
  `supabase/functions/_shared/accounting/remittances.ts` `if (!bank || (retentionAmt > 0 && !retention)) {`.
  Cited on Invoices, remittance and accounting.

### Messages

- NEW-provider-61: In a conversation longer than 200 messages, the conversation window never shows the
  newest messages: it loads the oldest 200, while the list row still shows the latest message. The client
  portal does the opposite and loads the newest 200. Evidence:
  `supabase/migrations/20260928140000_subcontractor_design.sql` (`get_my_subcontractor_thread_messages`:
  `order by m.created_at asc` and `limit 200;`); `supabase/migrations/20261002021200_subcontractor_space_messages.sql`
  (`_mportal_sub_threads`: `order by sm.created_at desc limit 200`). Cited on Messages.
- NEW-provider-62: Only the first message to a client notifies the client. Later replies from the
  conversation window don't, and a worker's message to the business from the worker app notifies nobody.
  Evidence: `supabase/migrations/20261002021200_subcontractor_space_messages.sql` (`_notify_user` only in
  `start_subcontractor_client_thread` and `mportal_send_sub_message`);
  `supabase/migrations/20260928140000_subcontractor_design.sql` (`send_subcontractor_message` has no
  notification call). Not cited; the page states it.
- NEW-provider-63: A client whose portal access is suspended still appears in **New message** → **To**,
  and the message fails only on **Send**. The list of portal users gives clients only the statuses none,
  invited and active, and never looks at suspensions. Evidence:
  `supabase/migrations/20261002021200_subcontractor_space_messages.sql` (`get_my_subcontractor_portal_users`
  client branch, and `raise exception 'client_portal_suspended';` in `start_subcontractor_client_thread`).
  Not cited; the error table explains the message.

### Coordination and leaving PRTCAS

- NEW-provider-71: After the 30-day exit, the owner's business membership stays active and
  `get_my_entities` has no exited filter, so the new organisation's sidebar probably keeps the
  subcontractor-only links and the PRTCAS heading after the business has left. Found by reading the code;
  not checked in a running app. Evidence:
  `supabase/migrations/20260722180000_provider_field_worker_portal.sql` (`get_my_entities`);
  `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` (`complete_due_subcontractor_transitions`
  never deactivates memberships); `src/components/AppSidebar.tsx` (`isSubcontractor`). Not cited.
- NEW-provider-72: The **Coordination** page's locked text says new coordinators can be added "once
  you're back at 5", even to a business that has never reached 5. Evidence:
  `src/pages/subcontractor/SubCoordination.tsx` (the branch for a business that isn't unlocked). Not
  cited.
- NEW-provider-73: **End** on a coordination has no confirmation and stays enabled below 5, although an
  ended assignment can't then be replaced until the count is back at 5. Evidence:
  `src/pages/subcontractor/SubCoordination.tsx` `onClick={() => end.mutate(a.id)}`;
  `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` (the unlock trigger
  blocks new or reopened assignments below 5). Not cited; the page states it.
- NEW-provider-74: Assignments whose end date has passed stay in the owner's **Coordination** table
  (filtered only on not ended), although they are no longer current and the coordinator's caseload no
  longer shows them. Evidence: `supabase/migrations/20261002021300_subcontractor_space_coordination.sql`
  (`get_my_space_coordination` `where ca.ended_at is null` against `get_my_space_caseload`
  `and ca.is_active`). Not cited; the page states it.
- NEW-provider-75: A space coordinator's **Add support** fails when **Amount** is left empty, and so does
  **Save** on a support's row after the amount is cleared. The page sends the empty box as an empty
  string, and `space_coord_save_support` casts it to a number (in its negative-amount check) before the
  insert's default to 0, so Postgres refuses it and the raw `invalid input syntax for type numeric: ""`
  message is shown in the toast. Evidence: `src/components/subcontractor/SpaceCoordinatorPlans.tsx`
  `const [sup, setSup] = useState({ support_category: "", allocated_amount: "", item_code: "" });` and
  `_fields: sup` (the `rpc` helper strips only a `code:` prefix);
  `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql`
  `if (_fields->>'allocated_amount')::numeric < 0` before `coalesce((_fields->>'allocated_amount')::numeric, 0)`.
  Cited on Coordination and leaving PRTCAS.
