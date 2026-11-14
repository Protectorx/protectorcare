# PRTCAS operator

These pages are for PRTCAS staff who run the ProtectorCare platform. A PRTCAS operator is a platform admin,
or a company admin of the PRTCAS organisation (the platform tenant): `usePrtcasOperator()` in
`src/hooks/use-prtcas-operator.ts`. A manager or employee of the PRTCAS organisation is not an operator and
never sees the PRTCAS-only pages. Operators answer support questions, follow up sales enquiries, watch
tenant billing, control audit access and exports, verify registrations and approve subcontractors, keep an
eye on platform health and sending domains, record regulatory notices and the AI training register, and
publish the public Knowledge Hub.

Help persona: staff_admin. Every guide on these pages is `prtcasOnly: true`, so only a PRTCAS operator sees
it, and guides for pages gated to platform admins are for `platform_admin` only. They are generated into
`src/lib/help/generated/prtcas-operator.ts` by `npm run docs:guides -- prtcas-operator`. The table of what a
platform admin can do and a company admin of the PRTCAS organisation can't is on
[PRTCAS access, views and staff](access-views-and-staff.md).

## Pages

| Page | What it covers |
|---|---|
| [PRTCAS access, views and staff](access-views-and-staff.md) | Who counts as an operator and who can do what, becoming the PRTCAS support operator with the listed email and the PRTCAS ABN, the "Signed in as" switch between the PRTCAS and tenant-admin views, and changing a PRTCAS staff member's roles. |
| [Support inbox](support-inbox.md) | Answering a question sent from the help assistant, internal notes, resolving, reopening or closing a question, telling who sent it and what they asked, and turning unanswered questions and guide feedback into guide fixes. |
| [Sales enquiries](sales-enquiries.md) | Following up a Book a Demo or Contact sales enquiry from New to Converted or Lost, and adding a note without changing its status. |
| [Tenant billing and plans](tenant-billing-and-plans.md) | Reading each tenant's trial, grace, locked or paying state, the Stripe dry run and resync (platform admins), setting a plan directly for your own tenant, and the Admin Tenants tab. |
| [Audit access and exports](audit-access-and-exports.md) | Tier 1 and Tier 2 and the dual-factor override, verifying a tenant's audit chain and exporting its log, approving or declining export requests, compliance evidence packs, and issuing, confirming or revoking external auditor logins. |
| [Registrations, subcontractors and approvals](registrations-subcontractors-and-approvals.md) | Verifying or declining a declared registration, setting up the provider registers, reviewing a subcontractor's onboarding application, PRTCAS Approvals, creating providers and allocating participants, and the PRTCAS sign-off on a subcontractor shift. |
| [Platform health and email domains](platform-health-and-email-domains.md) | Monitoring, correcting the Integrations Status wording for every tenant, and pausing, resuming, releasing or removing a tenant's sending domain. |
| [Regulatory notices, AI register and ROI](regulatory-ai-and-roi.md) | Recording and acknowledging a regulatory notice, logging supervised AI hours or recording a mistake, staged changes waiting for review across the network, and the ROI and telemetry figures. |
| [Public Knowledge Hub](knowledge-hub.md) | Enriching and publishing a public article, location versions, unpublishing, and article views and referrals. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
the first digit is the page (1 access-views-and-staff, 2 support-inbox, 3 sales-enquiries,
4 tenant-billing-and-plans, 5 audit-access-and-exports, 6 registrations-subcontractors-and-approvals,
7 platform-health-and-email-domains, 8 regulatory-ai-and-roi, 9 knowledge-hub) and the second counts within
that page. Everything here was traced in the repository's code at commit 444becf, not run against a live
database or production. Entries marked *Not cited* are recorded here only; the page states the behaviour
plainly in its rules or error table.

### PRTCAS access, views and staff

- NEW-prtcas-operator-11: *Not cited.* The "New PRTCAS support operator" and "PRTCAS access granted" bell
  notifications open Access & roles (`/admin/access`). That page shows only a count of accounts per role,
  not who joined or who was given the role; to see that, operators have to go to Admin → Users & Roles.
  Evidence: `supabase/migrations/20261029100000_platform_operator_claim.sql` (`'New PRTCAS support
  operator'` … `'/admin/access'`); `supabase/migrations/20261029130000_two_person_identity.sql` (`'PRTCAS
  access granted'`); `src/pages/admin/AccessRoles.tsx` (`Accounts on the platform by role:`).
- NEW-prtcas-operator-12: *Not cited.* The reverse of GAP-079. A platform admin whose own login is not in
  the PRTCAS (is_platform) organisation gets no **Tenant email domains** link, although the page admits
  every platform admin, and can't open Knowledge Hub (SEO) at all: the route sends them to the dashboard,
  while the `prtcasOnly` Knowledge Hub guide still shows to them. Evidence: `src/components/AppSidebar.tsx`
  (`show: (c) => c.isPlatformAdmin` on tenant-email-domains; `const isPlatformAdmin = isAdmin &&
  (devBypass || !!tenant?.is_platform);`); `src/App.tsx` KnowledgeAdminRoute (`if (!tenant?.is_platform)
  return <Navigate to="/dashboard" replace />;`) and `/admin/email-domains` (`roles={["platform_admin"]}`).
- NEW-prtcas-operator-13: An extension of GAP-001. The server's `invite_required` refusal tells
  PRTCAS staff to "Ask support@prtcas.com.au to add you from Team", but Team can't add anyone (Invite only
  shows a toast), so the refusal points at a dead end. Evidence: `supabase/functions/atomic-onboard/index.ts`
  (`CLAIM_REFUSALS.invite_required`); `src/pages/Settings.tsx` (`Email invites aren't enabled yet`).
- NEW-prtcas-operator-14: *Not cited.* The setup wizard treats any atomic-onboard refusal whose text
  contains "already" or "exists" as "Looks like your workspace is already set up. Reloading…" and reloads the
  page. The `portal_account_cannot_onboard` refusal ("This account already belongs to a business or portal…")
  matches, so it is shown as if setup had worked, and a tenant-less login that holds a staff role would loop
  on it. Evidence: `src/components/OnboardingWizard.tsx` (`if (body.tenant_id ||
  /already|exists/i.test(reason))`); `supabase/functions/atomic-onboard/index.ts`
  (`portal_account_cannot_onboard`).
- NEW-prtcas-operator-15: *Not cited.* A mistyped PRTCAS ABN that still passes the checksum, or a blank ABN,
  silently creates a new, separate organisation without asking first, and the wizard records the
  registration answer on it. That login can then never join PRTCAS through the support sign-up. There is no
  warning or confirmation step. Evidence: `supabase/functions/atomic-onboard/index.ts` (`.insert({ name:
  company_name, slug, plan: validPlan, max_modules: planConfig.maxModules, abn: abnDigits || null })`);
  `src/components/OnboardingWizard.tsx` (`set_tenant_registration` after a create that isn't a claim).

### Support inbox

- NEW-prtcas-operator-21: *Not cited (explained under GAP-081 on the page).* An open Resolved question shows
  two buttons labelled **Close**. The one on the row only folds the row away. The one under the reply box
  closes the question for good, with no confirmation, and a closed question can't be changed again. An
  operator who means to fold the row can close the question by mistake. Evidence:
  `src/pages/admin/SupportInbox.tsx` (`{open ? "Close" : "Open"}`; nextStatuses for resolved returns
  `{ status: "closed", label: "Close", variant: "ghost" }`);
  `supabase/migrations/20261028190000_help_handover.sql` (`ticket_closed`).
- NEW-prtcas-operator-22: *Not cited.* A failed status change or reply only shows a toast. The list isn't
  refreshed, so after "Nothing to change." or "This question is closed." the row keeps its old status and
  buttons until the page is reloaded. Evidence: `src/pages/admin/SupportInbox.tsx` (`onError: (e: Error) =>
  toast.error(e.message)`; `refresh()` runs only in onSuccess).
- NEW-prtcas-operator-23: *Not cited.* The server codes `auditor_read_only` and `invalid_status` have no
  friendly text, so they would show raw. Neither can be reached through normal use of the page. Evidence:
  `src/pages/admin/SupportInbox.tsx` ERRORS and `src/lib/admin-design.ts` RPC_ERRORS have no entry for
  either; `supabase/migrations/20261028190000_help_handover.sql` raises both.

### Sales enquiries

- NEW-prtcas-operator-31: *Not cited.* When no tenant is flagged is_platform, the list fails with the raw
  code `no_platform_tenant` under "Couldn't load sales enquiries". GAP-089 names only `note_too_long` and
  `enquiry_not_found`, and rpcMessage has no sentence for `no_platform_tenant` (or `invalid_status`).
  Evidence: `supabase/migrations/20261002010000_sales_enquiries.sql` (`if v_plat is null then raise
  exception 'no_platform_tenant'`); `src/pages/admin/SalesEnquiries.tsx` (`throw new
  Error(rpcMessage(error.message))`); `src/lib/admin-design.ts` RPC_ERRORS.
- NEW-prtcas-operator-32: *Not cited.* **Add note only** shows the toast "Marked {status} — recorded in the
  audit log." with the status the enquiry already has, so it reads as though the status changed when only a
  note was added. Evidence: `src/pages/admin/SalesEnquiries.tsx` (`setStatus.mutate({ id: r.id, status:
  r.status, withNote: true })`; the onSuccess toast always says `Marked ${…}`).

### Tenant billing and plans

- NEW-prtcas-operator-41: *Not cited.* The Ctrl/Cmd+K palette hides its **Navigation** (module) list once
  two or more characters are typed, although its placeholder says "Search anything… modules, customers,
  invoices". Typing a module name such as Admin finds no module. This matters because `/admin` has no
  sidebar link and the palette is the way in (GAP-016). Evidence: `src/components/CommandPalette.tsx`
  (`{debouncedQuery.length < 2 && (`).
- NEW-prtcas-operator-42: **Check Stripe (dry run)** under-reports. "Differ from our records"
  counts only subscription-status differences, so plan, price or seat drift from missed webhooks shows as
  no difference, although a real resync rewrites them (the tenant's plan included). Evidence:
  `supabase/functions/billing/resync.ts` (`const changed = sub.status !== r.status;`).
- NEW-prtcas-operator-43: *Not cited.* The resync success toast says "audit-logged" even when writing the
  audit log entry failed: the function only writes a console warning and still reports success. Evidence:
  `supabase/functions/billing/resync.ts` (`if (auditErr) console.warn("audit log failed",
  auditErr.message);`); `src/pages/admin/TenantBilling.tsx` (`from Stripe — audit-logged.`).
- NEW-prtcas-operator-44: *Not cited.* Admin → Plan: the "Plan set to {name}" toast is followed at once by a
  page reload, so the operator barely sees any confirmation. Evidence: `src/pages/Admin.tsx`
  (``toast.success(`Plan set to ${cfg.name}`)`` then `window.location.reload();`).
- NEW-prtcas-operator-45: *Not cited.* Admin → Plan: the "Current plan:" badge shows the raw plan code (for
  example `professional`) while the plan cards show the plan's name. Evidence: `src/pages/Admin.tsx`
  (`{tenant?.plan || "free"}</Badge>`).

### Audit access and exports

- NEW-prtcas-operator-51: *Not cited.* The Tier 1 card on Access & roles ("{n} seats active.") counts every
  login that holds the auditor role on the whole platform, including auditors whose access was confirmed or
  revoked, so it overstates active seats. Evidence:
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` prtcas_access_overview (`'auditor_seats',
  (select count(distinct ur.user_id) from public.user_roles ur where ur.role = 'auditor'::app_role)`);
  prtcas_confirm_audit_result and prtcas_revoke_auditor in
  `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` leave the role row in place.
- NEW-prtcas-operator-52: *Not cited.* The evidence pack row "Open incidents at period end" counts incidents
  created by the period's last day that are still open now. It uses today's status, not the status at the
  end of the period, so a past quarter's pack changes as incidents close. Evidence:
  `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` _audit_pack_data (`x.created_at::date
  <= _to and coalesce(x.status, 'open') not in ('closed', 'resolved')`); `src/lib/audit-evidence.ts`.
- NEW-prtcas-operator-53: *Not cited.* Audit export notifications (awaiting second approval, approved,
  declined) go only to operators whose login has a tenant, so a tenant-less platform admin is never told.
  Evidence: `supabase/migrations/20260930040100_audit_export_approvals.sql` and
  `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` (`where
  public.get_user_tenant_id(v_op) is not null`; `get_user_tenant_id(r.requested_by) is not null`). Such a
  login can't open the PRTCAS pages either, so it can't check Audit export approvals by hand: the app shows
  any login without an organisation the setup wizard instead (`src/components/ProtectedRoute.tsx`, `if (user
  && !tenant) {`).
- NEW-prtcas-operator-54: *Not cited.* The "Audit export approved" notification always links to Audit
  Reports, even when the approved export is an audit log, which can be run only on Audit log. Evidence:
  prtcas_decide_audit_export in `supabase/migrations/20260930040100_audit_export_approvals.sql`
  (`'approval', '/admin/audit-reports'` for every kind).
- NEW-prtcas-operator-55: *Not cited.* An audit log export of a period with no entries is still counted
  against the approval and written to the tenant's audit log as an export, although the page then says "No
  audit entries in that period." and downloads nothing. Evidence: prtcas_export_audit_log in
  `supabase/migrations/20260930040100_audit_export_approvals.sql` (`perform
  public._consume_audit_export('audit_log', _tenant, _from, _to, v_rows);` before returning);
  `src/pages/admin/AuditLog.tsx` (`if (rows.length === 0) throw new Error("No audit entries in that
  period.");`).

### Registrations, subcontractors and approvals

- NEW-prtcas-operator-61: *Not cited.* PRTCAS Approvals shows "Resubmitted" for an application at
  changes_requested from the moment PRTCAS asks for changes, before the applicant has changed anything, and
  the sidebar badge counts it as waiting on PRTCAS. It becomes "Awaiting you" only when the applicant saves.
  Evidence: `src/pages/PrtcasApprovalInbox.tsx` (`e.onboarding_status === "changes_requested" ?
  "Resubmitted" : "Awaiting you"`); admin_nav_badges in
  `supabase/migrations/20261028190000_help_handover.sql` (`onboarding_status in ('submitted',
  'changes_requested')`).
- NEW-prtcas-operator-62: *Not cited.* PRTCAS Approvals labels every business-entity application, including
  plan-management and support-coordination firms, as "Subcontractor onboarding — {name}". Evidence:
  `src/pages/PrtcasApprovalInbox.tsx` (the business_entities query has no entity_type filter; ``request:
  `Subcontractor onboarding — ${e.trading_name || e.legal_name}` ``);
  `supabase/functions/register-business-entity/index.ts`.
- NEW-prtcas-operator-63: *Not cited.* NDIS Providers → Unregistered providers never shows the "PRTCAS
  subcontractor" tag: it checks for the status `approved`, but approval writes `active`, so the tag reads
  "active". The list also isn't refreshed after a review opened from this page, because the review dialog
  refreshes a different list. Evidence: `src/pages/NdisProviderAdmin.tsx` (`const approved =
  e.onboarding_status === "approved";`, query key `prtcas_unregistered_entities`);
  `src/components/entities/SubcontractorReviewDialog.tsx` (`queryKey: ["prtcas_entities"]`);
  record_onboarding_review in `supabase/migrations/20261029130000_two_person_identity.sql` (`when 'approve'
  then 'active'`).
- NEW-prtcas-operator-64: *Not cited.* **Link login** on NDIS Providers shows the raw code
  `no_user_with_that_email` instead of the intended "No user with that email". Evidence:
  `src/pages/NdisProviderAdmin.tsx` (`if (data?.error) throw new Error(data.error);` runs before
  `toast.error(d?.error || "No user with that email")`);
  `supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql` (`'no_user_with_that_email'`).
- NEW-prtcas-operator-65: A possible BR-1 hole, for the owner to judge. **New Provider** with
  kind subcontractor creates a provider with no onboarding record, and the allocation check lets any
  provider without such a record through, so a platform admin can allocate participants to a
  "subcontractor" that never completed onboarding or PRTCAS approval. Evidence:
  `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` _subcontractor_may_deliver
  (`select not exists (select 1 from public.business_entities b where b.provider_id = _provider_id and
  b.entity_type = 'provider')`); ndis_admin_create_provider in
  `supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql` (inserts the chosen kind
  directly).
- NEW-prtcas-operator-66: *Not cited.* In the subcontractor review dialog, **Approve** doesn't require the
  documents to be marked verified (no check in the page or on the server), and the tick and cross marks on
  each document ignore a refused write, so it fails silently. Evidence:
  `src/components/entities/SubcontractorReviewDialog.tsx` (decision buttons are disabled only by
  `decide.isPending || !!docsError || !!reqsError`; setDoc awaits the update without checking its error);
  record_onboarding_review has no document check.
- NEW-prtcas-operator-67: *Not cited.* **Approve** on a worker onboarding row in PRTCAS Approvals approves
  and activates the worker at once, skipping the readiness check and "Approve anyway" confirmation that the
  Onboarding Approvals drawer shows. Evidence: `src/pages/PrtcasApprovalInbox.tsx` (`onboarding_status:
  "approved", … is_active: true`); `src/components/hr/OnboardingReviewDrawer.tsx` (`Approve anyway`).
- NEW-prtcas-operator-68: *Not cited.* Raw server text shows verbatim on these screens and isn't covered by
  GAP-089: "not authorised" and "no registered declaration to verify" (verify registration), "a note is
  required when requesting changes or rejecting" (subcontractor review), "forbidden" and "not pending"
  (multi-level approvals in PRTCAS Approvals), and "the same person cannot provide both authorization legs"
  (shift sign-off). Evidence: `src/pages/NdisProviderAdmin.tsx`, `src/components/admin/TenantRegistrationPanel.tsx`,
  `src/components/entities/SubcontractorReviewDialog.tsx` and `src/pages/PrtcasApprovalInbox.tsx` show
  `e.message` in their error toasts; `src/lib/subcontractor-claims.ts` reviewErrorText falls through to
  rpcMessage, which returns unknown codes unchanged.
- NEW-prtcas-operator-69: *Not cited.* The "Provider registration awaiting verification" notification links
  to `/admin`, which opens the Users & Roles tab, not the Registration tab or NDIS Providers. Evidence:
  tg_notify_registration_declared in `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`;
  `src/pages/Admin.tsx` (`const initialTab = searchParams.get("tab") || "users";`).
- NEW-prtcas-operator-610: NDIS Providers → **Registered providers** almost never offers verify or
  **Decline** for a declaration waiting for verification. The list includes only the PRTCAS organisation and
  organisations with a registration outside the umbrella, and the buttons are drawn only inside its rows, but
  a declaration the register can't confirm is put under the PRTCAS umbrella until it is verified. The working
  path is the **Registrations awaiting verification** card on Admin → **Registration**, whose buttons read
  **Verify** and **Reject** (no confirmation). That card also hides itself when its list fails to load, so a
  loading error looks the same as nothing waiting. Evidence: prtcas_registered_providers in
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` (`r.umbrella_tenant_id is null`);
  set_tenant_registration in `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  (`v_umbrella := v_platform_tenant`) and `supabase/migrations/20260803170000_auto_validate_provider_registrations.sql`
  (`v_new_umbrella := v_platform`); `src/pages/NdisProviderAdmin.tsx` (`pendingRegs.filter((p) => p.tenant_id
  === r.tenant_id)` inside `registered.map`); `src/components/admin/TenantRegistrationPanel.tsx` (`if
  (isLoading || pending.length === 0) return null;`, with no error branch).

### Platform health and email domains

- NEW-prtcas-operator-71: *Not cited.* The Integrations Status banner tells every organisation "We'll notify
  you as each goes fully live", but saving a row sends no notification: prtcas_set_integration_status only
  updates the row and writes an audit log entry, and nothing on the table sends one. Evidence:
  `src/pages/IntegrationStatus.tsx`; prtcas_set_integration_status in
  `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql`.
- NEW-prtcas-operator-72: *Not cited.* The Monitoring module's description promises "System health, agent
  metrics, event bus status, and performance monitoring", but the page shows no agent metrics or
  performance figures. The description shows in Apps & modules and the Ctrl/Cmd+K Navigation list.
  Evidence: `src/lib/modules.ts` (the `monitoring` entry); `src/pages/Monitoring.tsx`.
- NEW-prtcas-operator-73: *Not cited.* emailDomainError gives the wrong sentence in two cases on the
  platform-admin page: every `note_required` becomes "Record what was reviewed before resuming.", including
  the release refusal ("record how the new owner was confirmed"), and `not_authorised` becomes "Only a
  company admin can manage the email domain." Neither can be reached today, because **Release** stays
  disabled while the note is empty and the route admits platform admins only. Evidence:
  `src/hooks/use-email-domain.ts` emailDomainError;
  `supabase/migrations/20261001030000_tenant_email_domains.sql` (`note_required: record how the new owner
  was confirmed`).
- NEW-prtcas-operator-74: *Not cited.* **Remove** on another organisation's domain is refused with "No
  organisation" (403) when the platform admin's own login has no tenant, and with a 503 "Amazon SES is not
  configured…" while the SES keys are unset, so Remove may not work in production yet (not checked against
  production). Evidence: `supabase/functions/tenant-email-domain/index.ts` (`if (!tenantId) return json({
  error: "No organisation" }, 403);`; `if (!sesConfigured()) return json({ error: NOT_CONFIGURED, code:
  "ses_not_configured" }, 503);`).
- See also NEW-prtcas-operator-12 (the **Tenant email domains** link is hidden from a platform admin outside
  the PRTCAS organisation).

### Regulatory notices, AI register and ROI

- NEW-prtcas-operator-81: The AI training register on AI & automations is a record kept by hand, and
  nothing reads it. Logging supervised hours doesn't let any automation act on its own, and recording a
  mistake ("Mistake recorded — back to act-with-approval for a further 10,000 supervised hours") changes
  only the register's numbers and stops nothing. Care-plan auto-approval uses its own per-organisation
  check (500 clean confirmations and a high-confidence reading), whatever the register says. Evidence: only
  `supabase/migrations/20260928130000_admin_prtcas_design.sql`, `src/pages/admin/AiAutomations.tsx`,
  `src/lib/admin-design.ts` and tests mention `ai_automation_register`, `ai_supervision_log` or
  `prtcas_ai_register`; `src/components/client-management/CarePlanUpload.tsx` (`shouldAutoApprove(await
  getAiStats("care_plan_extraction")`); ai_extraction_stats in
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` (`v_required constant int := 500`).
- NEW-prtcas-operator-82: Two ROI & telemetry figures count more than their labels say. "{n} active workers
  billed" counts every active employee record in every organisation, the PRTCAS workspace and inactive
  organisations included. "Claims accepted first time (90 days)" counts claims still waiting for the NDIA's
  answer as accepted. Evidence: prtcas_roi_telemetry in
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` (`active_workers` counts employees where
  `coalesce(is_active,true)` with no tenant filter; `claims_first_pass` counts `nc.reject_code is null and
  coalesce(nc.status,'') <> 'rejected'`).
- NEW-prtcas-operator-83: The Regulatory Notices list orders by status alphabetically (acknowledged, then in
  progress, then open) and takes at most 100 rows, so once there are more than 100 notices the Open and In
  progress ones are the ones cut off, while the sidebar badge still counts them. Evidence:
  `src/pages/admin/RegulatoryNotices.tsx` (`.order("status", { ascending: true }).order("created_at", {
  ascending: false }).limit(100)`).
- NEW-prtcas-operator-84: *Not cited (stated in a rule and an error row).* On AI & automations, **Cancel**
  only closes the dialog. The chosen automation, the hours and the note stay set, so a Tier 2 choice
  carried into **Record auto-act mistake** gives "Only Tier 1 automations can auto-act.", and a note typed in
  one dialog fills the other. Evidence: `src/pages/admin/AiAutomations.tsx` (`<Button variant="outline"
  onClick={() => setDialog(null)}>Cancel</Button>`; the key, hours and note are reset only on success).
- NEW-prtcas-operator-85: *Not cited (stated as a rule).* The register's confidence figure counts
  auto-approved output as approved, so output nobody reviewed raises an automation's measured confidence.
  Only 4 of the 17 Tier 1 automations have a feedback flow, so the other 13 always show "Confidence not
  measured yet" and can never become eligible. Evidence: prtcas_ai_register in
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` (`fb.action in ('approved',
  'auto_approved')`; `where r.feedback_flow is not null`; the seed rows set a feedback flow only on
  note_drafting, care_plan_intake, document_watch and onboarding_extraction).

### Public Knowledge Hub

- NEW-prtcas-operator-91: The enrich dialog shows every server refusal or failure as the generic "Edge
  Function returned a non-2xx status code": not the PRTCAS workspace, no admin role, the AI service busy,
  out of credits or failed, an unusable AI answer, and a failed save (including a web address another
  tenant already uses). KnowledgeHubAdmin doesn't pass errors through edgeFunctionMessage. The same class
  as GAP-082, which names only create-auditor and ndis-admin. Evidence: `src/pages/KnowledgeHubAdmin.tsx`
  (`supabase.functions.invoke("enrich-knowledge-article", { body })` with a `data?.error` fallback that a
  non-2xx answer never fills); `src/lib/edge-function-error.ts` is unused there.
- NEW-prtcas-operator-92: A draft's text can't be read before it is published. The page description says
  "Drafts stay unpublished until you review them" and the toast says "review, then publish", but the admin
  page shows no article text, and **Open** goes to the public page, which says "Article not found" for a
  draft. The only way to read the text is to publish it, which defeats the point of leaving
  **Publish immediately (skip review)** unticked. Evidence: `src/pages/KnowledgeHubAdmin.tsx`;
  get_public_knowledge_article in `supabase/migrations/20260720080000_knowledge_public_read_rpc.sql`
  (`a.is_published`); `src/pages/public/KnowledgeArticle.tsx` (`Article not found`).
- NEW-prtcas-operator-93: *Not cited.* **Publish** on the table doesn't ping IndexNow, although the page's
  code comment and the design say publishing does. Only enrichment with **Publish immediately (skip
  review)** pings, and only when an IndexNow key is set, so articles published after review depend on the
  sitemap alone. Evidence: `src/pages/KnowledgeHubAdmin.tsx` (comment `Publishing pings IndexNow
  (server-side)` against togglePublish, a direct update);
  `supabase/functions/enrich-knowledge-article/index.ts` (`if (autoPublish) await
  pingIndexNow([canonical]);`).
- NEW-prtcas-operator-94: *Not cited (named in the error table).* The enrichment service's admin check reads
  the caller's company_admin or platform_admin role with `.maybeSingle()` and ignores its error, so a login
  holding both roles gets `admin_role_required` (shown as the generic non-2xx message). Evidence:
  `supabase/functions/enrich-knowledge-article/index.ts` (`.in("role", ["company_admin",
  "platform_admin"]).maybeSingle()`; `if (!role) return json(403, { error: "admin_role_required" });`).
- NEW-prtcas-operator-95: *Not cited.* Publishing, unpublishing or editing a public hub article is a direct
  update of `knowledge_articles` from the browser. In the repository's migrations the only row rule on that
  update is that the article belongs to your workspace, so any signed-in member of the PRTCAS workspace
  (manager, employee or viewer) could change public website content through the API without an admin
  check, and publish and unpublish leave no audit log entry. Not checked against production. Evidence:
  `supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql` (`CREATE POLICY "Tenant
  isolation" ON public.knowledge_articles FOR ALL TO authenticated`); `src/pages/KnowledgeHubAdmin.tsx`
  togglePublish (`dbUntyped.from("knowledge_articles").update(`).
- NEW-prtcas-operator-96: *Not cited (stated in a rule).* There is no editor for a hub article, and updating
  one is unpredictable. Enriching again replaces an article of yours only when the AI happens to choose the
  same web address, in either mode, so a location version can silently overwrite its base article, and it
  sets the article back to draft unless **Publish immediately (skip review)** is ticked. When the AI picks a
  different address, you get a second article instead. Evidence:
  `supabase/functions/enrich-knowledge-article/index.ts` (`.eq("slug", slug).eq("tenant_id", tenantId)`;
  `is_published: autoPublish,`).
