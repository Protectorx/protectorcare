---
title: Audit access and exports
personas: [prtcas_operator]
roles: [platform_admin, company_admin]
modules: []
routes: [/admin/access, /admin/audit-log, /admin/audit-reports, /admin?tab=auditors]
sources:
  - src/pages/admin/AccessRoles.tsx
  - src/pages/admin/AuditLog.tsx
  - src/pages/admin/AuditEvidence.tsx
  - src/components/admin/AuditExportGate.tsx
  - src/components/admin/Tier2StepUp.tsx
  - src/components/admin/TenantPicker.tsx
  - src/components/admin/AuditorAssignmentManager.tsx
  - src/lib/admin-design.ts
  - src/lib/audit-evidence.ts
  - src/components/AppSidebar.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/pages/Admin.tsx
  - src/components/QueryError.tsx
  - src/lib/edge-function-error.ts
  - src/App.tsx
  - supabase/functions/create-auditor/index.ts
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20260930040000_auditor_evidence_dashboard.sql
  - supabase/migrations/20260930040100_audit_export_approvals.sql
  - supabase/migrations/20261002050000_tier2_dual_approval.sql
  - supabase/migrations/20261002050200_tier2_mfa_bank_super.sql
  - supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql
  - supabase/migrations/20260801090000_auditor_tenant_self_service.sql
  - supabase/migrations/20260928160000_auditor_portal_design.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [op-dual-factor, op-audit-log, op-approve-export, op-evidence-pack, op-create-auditor, op-end-auditor]
gaps: [GAP-080, GAP-082, GAP-087, GAP-088, GAP-089]
status: current
last_verified: 444becf
---

# Audit access and exports

These pages control who can see and take records out of ProtectorCare for an audit. The platform has two
access levels ([Tier 1 and Tier 2](../_glossary.md#tier-1-tier-2)). Tier 1 is an external auditor: a
dedicated, read-only login that sees one organisation. Tier 2 is a manager or admin with day-to-day
control, and the platform-wide *dual-factor override* decides whether a second Tier 2 person must approve
the most sensitive actions. On **Access & roles** you switch that override on or off. On **Audit log** you
check that an organisation's audit trail hasn't been tampered with and export it. On **Audit Reports** you
export evidence for an audit and approve other operators' export requests. Every export needs a session
verified with MFA ([AAL2](../_glossary.md#aal2)) and is written to the organisation's own audit log.
External auditor logins are issued from **Admin** → **Auditors**. Only
[PRTCAS operators](../_glossary.md#prtcas) can open Access & roles, Audit log and Audit Reports.

## Turn the dual-factor override on or off

### What it's for
Choose whether sensitive actions across the platform need a second Tier 2 approver. While the override is
on, audit exports, releasing a restricted payee, paying a subcontractor remittance and approving a bank or
super change each need two different people.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation. The page has a
  PRTCAS-only gate, so anyone else who opens its address lands on the dashboard. The server checks again
  when you change the setting.
- Turning the override off also needs a session verified with MFA. Turning it on doesn't.

### Before you start
- To turn the override off, sign in with your MFA code first. If your session isn't verified, the link **Disabling needs MFA — turn it on in Settings → Security** shows under the button.
- The setting applies to every organisation on the platform at once, not just one.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Platform** → **Access & roles**. The link is hidden while **Signed in as** is set to the tenant-admin view; choose **PRTCAS platform admin** to see it. |

Page: `/admin/access`

### Steps
1. Open **Access & roles** in the sidebar. `→ /admin/access`
2. On the **Tier 2 — Manager** card, check the tag: **Dual-factor ON** or **Dual-factor OFF**.
3. Click **Disable dual-factor (not advised)** to turn it off, or **Enable dual-factor** to turn it on.

### What you see after
- "Dual-factor enabled" or "Dual-factor disabled — logged to audit" — the tag on the card changes. The change is written to your own organisation's audit log.
- While the override is on, a request to export audit records waits until a different PRTCAS operator approves it. Releasing a restricted payee, paying a subcontractor remittance and approving a bank or super change also need a second Tier 2 person in that organisation.
- While it is off, an audit export request is approved the moment you make it, and one person can do each of the other actions alone. All of them still need a session verified with MFA.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again." | You tried to turn the override off without a session verified with MFA. | Turn MFA on in Settings → Security if you haven't, or sign out and sign in again with your code, then try again. |
| "Only PRTCAS operators can do that." | Your login is no longer a PRTCAS operator, so the server refused the change. | Ask a platform_admin to check your role. |
| "This is a loading error, not an empty list." | The page couldn't read the current setting. The box above it says why. | Click **Try again**. |

### Rules behind it
- The override is on unless someone turns it off. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"insert into public.platform_policies (key, value) values ('dual_factor_override', 'true'::jsonb)"`
- There is one setting for the whole platform, and only a PRTCAS operator can change it. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"create or replace function public.prtcas_set_dual_factor(_on boolean)"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"declare v_uid uuid := public._require_prtcas();"`
- Turning it off needs a session verified with MFA; turning it on doesn't. The button isn't greyed out without MFA, so the server's refusal is what you see. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if not _on and not public._is_aal2() then raise exception 'mfa_required'"` ; `src/pages/admin/AccessRoles.tsx` · `"disabled={toggle.isPending}"`
- Each change is written to the audit log of the operator's own organisation. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"case when _on then 'dual_factor_enabled' else 'dual_factor_disabled' end"`
- Releasing a restricted payee always needs MFA. With the override on, the first person only requests the release and a different person clears it; with it off, one person clears it at once. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"With dual-factor off, one Tier 2 approver at MFA level clears it outright."`
- Remittance payments and audit exports always need MFA; the override decides only whether a second, different person is needed. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"dual-factor override (public._dual_factor_on()) now only decides whether a second, distinct"`
- Bank and super changes always need MFA to approve, and a second approver only while the override is on. — *Source:* `supabase/migrations/20261002050200_tier2_mfa_bank_super.sql` · `"the second, distinct Tier 2 approver is still required only while the override is on"`
- Tier 1 auditor logins are read-only: the database refuses their writes on every table. — *Source:* `supabase/migrations/20260928160000_auditor_portal_design.sql` · `"Read-only enforcement that definer RPCs cannot bypass"`
- The seat count on the **Tier 1 — Auditor** card counts every login that holds the auditor role, in every organisation, including logins whose access has ended. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'auditor_seats', (select count(distinct ur.user_id) from public.user_roles ur where ur.role = 'auditor'::app_role)"`

### Not available
> The role table on **Access & roles** is fixed text written into the page, not read from the access rules, so treat it as a summary only. For example, it says a Tier 1 auditor sees all clients, but an auditor login sees only the one organisation it was issued for. (GAP-087)

### Related
- [Approve or decline an audit export request](#approve-or-decline-an-audit-export-request)
- [Verify a tenant's audit chain and export its log](#verify-a-tenants-audit-chain-and-export-its-log)

### Help guide
```help-guide
id: op-dual-factor
version: 1
keywords: [dual factor, dual-factor, tier 2, second approver, two person, override, access and roles]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/access
```

## Verify a tenant's audit chain and export its log

### What it's for
Check that an organisation's audit trail is unbroken, then export it as a CSV file. Each audit log entry
carries a hash of the one before it, so a changed or missing entry shows up as a break.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation (PRTCAS-only page). Any
  operator can check any organisation's chain.
- Exporting needs a session verified with MFA, and, while the dual-factor override is on, approval from a
  different PRTCAS operator.

### Before you start
- Your session is verified with MFA. If it isn't, the page shows **Verify with MFA** near the top, and **Request export** is greyed out.
- While dual-factor is on, another PRTCAS operator has to approve your request before you can export.
- An approval covers one organisation and one period, for 24 hours. Decide the period before you request it.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Platform** → **Audit log**, in the **PRTCAS platform admin** view of **Signed in as**. |

Page: `/admin/audit-log`

### Steps
1. Open **Audit log** in the sidebar. `→ /admin/audit-log`
2. In the organisation picker at the top right, choose the organisation. It starts on your own; the PRTCAS organisation is marked **(PRTCAS)**.
3. Click **Verify chain**.
4. Under **Export the log**, set the first and last day of the period in the two date boxes.
5. Click **Request export**.
6. Type a **Reason** of at least 3 characters.
7. Click **Request approval**. With dual-factor off, the button reads **Approve & continue**.
8. Wait while the tag reads **Awaiting second approver**. Another PRTCAS operator approves it on Audit Reports.
9. When the button changes to **Export (CSV)**, click it within 24 hours.

### What you see after
- "Export requested — a second PRTCAS operator has been notified to approve it." — the other PRTCAS operators get an "Audit export awaiting second approval" notification. With dual-factor off you see "Export approved (dual-factor is off) — you can export now." instead.
- Once approved, the line under the button reads "Approved by {name} · until {time}".
- "Exported — recorded in the tenant's audit log." — the file `audit-log_<organisation>_<from>_<to>.csv` downloads. It starts with "CONFIDENTIAL — PRTCAS AUDIT EXPORT", who exported it, the approval reference, the approver and the reason, then every entry with its hash and the previous hash so the chain can be checked again offline.
- **Verify chain** shows "Chain intact — last {n} entries verified." when the hashes match, or "no hashed entries yet" when the organisation has no hashed entries.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Chain break detected at entry {n} — investigate before any export." | An entry's hash doesn't match the entry, or doesn't link to the one before it. An entry may have been changed or removed. | Don't export. Raise it with the other PRTCAS operators and investigate that entry first. |
| "Choose a valid period." | A date box is empty, or the last day is before the first. | Fix the dates. **Request export** appears once the period is valid. |
| "No audit entries in that period." | Nothing was logged for that organisation in the period. | Choose another period. A new period needs a new request. |
| "More than 50,000 entries in that period — choose a shorter period." | One export holds at most 50,000 entries. | Request a shorter period, and export the rest in further requests. |
| "This export needs an approved request — ask a second PRTCAS operator to approve it." | There is no approval for this organisation and period, or it is more than 24 hours old. | Click **Request export** again. |
| "Give a reason (at least 3 characters)." | The reason is too short. | Type a longer reason. |
| "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again." | Your session isn't verified with MFA. | Click **Verify with MFA**, or turn MFA on in **Settings → Security** first. |
| "Export approvals couldn't load — export unavailable." | The list of export requests couldn't be loaded, so the page can't tell whether you have an approval. | Reload the page. |

### Rules behind it
- A PRTCAS operator can check any organisation's chain; everyone else only their own. The check re-hashes the last 1,000 hashed entries. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"and not public.is_prtcas_operator(v_uid)"` ; `src/pages/admin/AuditLog.tsx` · `"_last_n: 1000"`
- The table on the page shows the latest 200 entries. Looking at them is not an export. — *Source:* `src/pages/admin/AuditLog.tsx` · `"_limit: 200"`
- Requesting an export always needs MFA. With dual-factor on, the request waits for a different operator; with it off, it is approved when made. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"Always needs MFA (aal2). With the dual-factor override on a different operator must approve it"`
- A reason must be 3 to 500 characters. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"check (length(btrim(reason)) between 3 and 500)"`
- Only the person who asked can use an approval, and only for the same organisation, export and period, within 24 hours of approval. Changing the dates after approval brings back **Request export**. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"where x.requested_by = v_uid and x.tenant_id = _tenant and x.kind = _kind and x.status = 'approved'"` ; `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"expires_at = case when _approve then now() + interval '24 hours' end"`
- Within those 24 hours you can run the approved export more than once. Every run is counted and written to the organisation's audit log. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"update public.audit_export_requests set export_count = export_count + 1"`
- One export holds at most 50,000 entries. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"if v_rows > 50000 then raise exception 'period_too_large'; end if;"`
- The last day can't be later than today. — *Source:* `src/pages/admin/AuditLog.tsx` · `"max={today}"`

### Not available
> Audit exports are CSV files only; there is no PDF. (GAP-088)

### Related
- [Approve or decline an audit export request](#approve-or-decline-an-audit-export-request)
- [Export a compliance evidence pack](#export-a-compliance-evidence-pack)
- [Turn the dual-factor override on or off](#turn-the-dual-factor-override-on-or-off)

### Help guide
```help-guide
id: op-export-audit-log
version: 1
keywords: [audit log, export, hash chain, verify, verify chain, chain break, audit trail]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/audit-log
```

## Approve or decline an audit export request

### What it's for
Decide on another operator's request to export audit records while the dual-factor override is on. Once you
approve it, they have 24 hours to run that one export.

### Who can do this
- A PRTCAS operator (platform_admin or PRTCAS company_admin) who did not make the request. You can't
  decide your own.
- Your session must be verified with MFA.

### Before you start
- Your session is verified with MFA. If it isn't, **Approve** and **Decline** are greyed out and **Verify MFA to decide** shows under them.
- The request was made in the last 7 days. An older request lapses and can't be decided.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Platform** → **Audit Reports**, then scroll to **Audit export approvals** at the bottom. |
| Following a notification | In the notification bell, click "Audit export awaiting second approval". It opens Audit Reports. |

Page: `/admin/audit-reports`

### Steps
1. Open **Audit Reports** in the sidebar. `→ /admin/audit-reports`
2. Scroll down to **Audit export approvals**.
3. Find the row marked **Awaiting approval** and read its **Export**, **Tenant**, **Requested** and **Reason** columns.
4. Click **Approve**, or click **Decline**.
5. If you are declining, type why in the box. The requester sees it.
6. Click **Decline** in the box to confirm.

### What you see after
- "Approved — the requester has 24 hours to export." — the requester gets an "Audit export approved" notification, and the row reads "Approved by {name}".
- "Declined — the requester has been told why." — the requester gets an "Audit export declined" notification with your reason, and the row reads "Declined by {name}".
- Your decision is written to the audit log of the organisation the export is for.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "A second Tier 2 approver must approve this — not the person who requested or first approved it." | You made this request yourself. | Ask another PRTCAS operator to decide it. |
| "This request has already been decided." | Another operator approved or declined it first. | Nothing to do. The list refreshes within 30 seconds. |
| "This request lapsed after 7 days without a decision — raise a new one." | Nobody decided it within 7 days, so it is now **Expired**. | The requester raises a new request. |
| "Give a reason (at least 3 characters)." | The reason for declining is too short. | Type a longer reason. |
| "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again." | Your session isn't verified with MFA. | Click **Verify with MFA** at the top of the page, then decide again. |
| "This is a loading error, not an empty list." | The list of requests couldn't be loaded. | Click **Try again**. |

### Rules behind it
- The person who made a request can't decide it. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"if r.requested_by = v_uid then raise exception 'second_approver_required'"`
- Deciding needs a session verified with MFA. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"if not public._is_aal2() then raise exception 'mfa_required'"`
- A request not decided within 7 days lapses instead of being approved late. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"if r.requested_at < now() - interval '7 days' then"`
- Declining needs a reason of at least 3 characters; approving doesn't. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"if not _approve and coalesce(length(btrim(_note)), 0) < 3 then raise exception 'reason_required'"`
- The approval lasts 24 hours from the moment you approve. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"expires_at = case when _approve then now() + interval '24 hours' end"`
- Every decision is recorded in the organisation's audit log. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"values (r.tenant_id, v_uid, 'audit_export_' || v_status"`
- Notifications go only to operators whose login belongs to an organisation. A platform_admin login with no organisation gets none, and can't open this page either: the app shows it the setup wizard instead. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"where public.get_user_tenant_id(v_op) is not null"` ; `src/components/ProtectedRoute.tsx` · `"if (user && !tenant) {"`
- The list shows the 100 most recent requests and refreshes every 30 seconds. — *Source:* `src/components/admin/AuditExportGate.tsx` · `"prtcas_audit_exports", { _limit: 100 }"` ; `src/components/admin/AuditExportGate.tsx` · `"refetchInterval: 30_000"`
- The requester's notification opens Audit Reports. For an audit log export they run it on the Audit log page. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"'approval', '/admin/audit-reports'"`

### Related
- [Verify a tenant's audit chain and export its log](#verify-a-tenants-audit-chain-and-export-its-log)
- [Export a compliance evidence pack](#export-a-compliance-evidence-pack)

### Help guide
```help-guide
id: op-approve-audit-export
version: 1
keywords: [audit export, approve export, decline export, second approver, export approval, export request]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/audit-reports
```

## Export a compliance evidence pack

### What it's for
Export an organisation's compliance evidence pack, screening and qualification audit, or a sample of 50
shift records as CSV files. Use them to prepare for an internal or external audit.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation (PRTCAS-only page).
- Each export needs a session verified with MFA, and, while the dual-factor override is on, approval from
  a different PRTCAS operator.

### Before you start
- Your session is verified with MFA. If it isn't, the page shows **Verify with MFA** near the top.
- While dual-factor is on, another PRTCAS operator has to approve each export before you can run it.
- The dates start on the last full calendar quarter. An approval covers the period you set when you request it.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Platform** → **Audit Reports**, in the **PRTCAS platform admin** view of **Signed in as**. |

Page: `/admin/audit-reports`

### Steps
1. Open **Audit Reports** in the sidebar. `→ /admin/audit-reports`
2. In the organisation picker at the top, choose the organisation.
3. Set the first and last day of the period in the two date boxes next to it.
4. Read the cards: **Compliance evidence pack**, **Screening & qualification audit** and **Shift-record sample (n=50)**.
5. On the card you need, click **Request export**.
6. Type a **Reason** of at least 3 characters and click **Request approval** (or **Approve & continue** with dual-factor off).
7. Once it is approved, click the card's button within 24 hours: **Export (CSV)** for the evidence pack, **Export** for the screening audit, or **Compile & export** for the shift sample.

### What you see after
- "Exported — recorded in the tenant's audit log." — the CSV downloads: `compliance-evidence_<organisation>_<from>_<to>.csv`, `screening-audit_<organisation>_<date>.csv` or `shift-sample_<organisation>_<from>_<to>.csv`.
- Each file starts with "CONFIDENTIAL — PRTCAS AUDIT EXPORT", then who exported it, the organisation, when, the approval reference, the approver and the reason.
- The screening audit lists the qualifications of every active worker as they stand today, whatever dates you set. The shift sample picks up to 50 completed shifts in the period at random, so each run gives a different sample.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No completed shifts in that period." | The organisation has no completed shifts between those dates. | Choose another period. A new period needs a new request. |
| "No active workers in this tenant." | The organisation has no active workers, so there is nothing to audit. | Check you chose the right organisation. |
| "Check the period dates." | The last day is before the first, so the request was refused. | Fix the dates, then click **Request export** again. |
| "This export needs an approved request — ask a second PRTCAS operator to approve it." | There is no approval for this organisation, export and period, or it is more than 24 hours old. | Set the dates you requested, or click **Request export** again. |
| "Export approvals couldn't load — export unavailable." | The list of export requests couldn't be loaded. | Reload the page. |
| "This is a loading error, not an empty list." | The figures for the cards couldn't be worked out. The box above it says why. | Check the dates, then click **Try again**. |
| "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again." | Your session isn't verified with MFA. | Click **Verify with MFA**, or turn MFA on in **Settings → Security** first. |

### Rules behind it
- The evidence pack counts completed shifts in the period and those with a note. Its other figures are as they stand today: incidents raised by the last day that are still open now, active workers with no expired qualification, and qualifications expiring within 60 days of today. — *Source:* `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` · `"where s.tenant_id = _tenant and s.status = 'completed' and s.shift_date between _from and _to"` ; `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` · `"x.created_at::date <= _to and coalesce(x.status, 'open') not in ('closed', 'resolved')"` ; `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` · `"q.expiry_date between current_date and current_date + 60"`
- The hash-chain status on the evidence pack card is the latest stored check, not a fresh one. Use **Verify chain** on Audit log for a live check. — *Source:* `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` · `"from public.audit_chain_anchors a where a.tenant_id = _tenant order by a.anchored_at desc limit 1"`
- The screening audit has no period: a request for it ignores the dates. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"_from := null; _to := null;"`
- The shift sample is picked at random from completed shifts in the period, and **Compile & export** is greyed out when there are none. — *Source:* `supabase/migrations/20260930040000_auditor_evidence_dashboard.sql` · `"order by random()"` ; `src/pages/admin/AuditEvidence.tsx` · `"disabled={pack.shifts === 0}"`
- Each export checks for your approved request and is written to the organisation's audit log. — *Source:* `supabase/migrations/20260930040100_audit_export_approvals.sql` · `"perform public._consume_audit_export('evidence_pack', _tenant, _from, _to, 1);"`
- The dates start on the last full calendar quarter. — *Source:* `src/lib/audit-evidence.ts` · `"The last complete calendar quarter before"`

### Not available
> "CSV only — no PDF export is built." Every audit export is a CSV file. (GAP-088)

### Related
- [Approve or decline an audit export request](#approve-or-decline-an-audit-export-request)
- [Verify a tenant's audit chain and export its log](#verify-a-tenants-audit-chain-and-export-its-log)

### Help guide
```help-guide
id: op-evidence-pack
version: 1
keywords: [evidence pack, screening audit, shift sample, audit reports, compliance evidence, qualification audit]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/audit-reports
```

## Create an external auditor login for an organisation

### What it's for
Give an external auditor, such as an NDIS auditor, a dedicated read-only login to one organisation. The
login lasts until you confirm the auditor's result or revoke it; there is no time limit.

### Who can do this
- A platform_admin, for any organisation.
- A company_admin, for their own organisation only. A company_admin of PRTCAS can therefore create auditor
  logins only for the PRTCAS organisation (see Not available).
- The server function that creates the login checks the role and the organisation again.

### Before you start
- The organisation being audited has both **Auditor Portal** and **Compliance Docs** switched on. The server refuses otherwise, even for a platform_admin.
- Use an email address that has no ProtectorCare login yet.
- Be ready to hand the password to the auditor straight away. It is shown once.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Press Ctrl+K (Cmd+K on a Mac), choose **Admin** under **Navigation** without typing, then open the **Auditors** tab. **Admin** has no sidebar link. |

Page: `/admin?tab=auditors` · Tab: **Auditors** (`?tab=auditors`)

### Steps
1. Press Ctrl+K (Cmd+K on a Mac). Without typing anything, scroll the **Navigation** list and choose **Admin**.
2. Open the **Auditors** tab. `→ /admin?tab=auditors`
3. On the **External auditor logins** card, click **Create auditor login**.
4. In **Provider to audit**, choose the organisation. A company_admin sees only their own, already chosen.
5. Type the **Auditor email**, and the name in **Auditor name (optional)** if you have it.
6. Click **Create login**.
7. Click **Copy handover text** and pass the details to the auditor.
8. Click **Done**.

### What you see after
- "Hand these credentials to the auditor now — the password is shown once and can't be retrieved later." — the box shows the sign-in address, the email and a generated password.
- The login appears under **Active** with the organisation it audits. The auditor signs in with that email and password and sees only that organisation, read-only.
- If the organisation is PRTCAS, the other PRTCAS operators get an "Auditor access issued for PRTCAS" notification that links to this tab.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The server refused to create the login, and the screen doesn't say why. The usual reasons: the email already has a ProtectorCare login, the email isn't a valid address, the organisation doesn't have Auditor Portal and Compliance Docs switched on, or your login isn't an admin. | Check the email, and ask the organisation to switch both modules on in Apps & modules. If it still fails, try a different auditor email. |
| "Couldn't load auditor logins. Refresh to retry." | The list of auditor logins couldn't be loaded. | Refresh the page. |

### Rules behind it
- A platform_admin can create a login for any organisation; a company_admin only for their own, whatever organisation is sent. — *Source:* `supabase/functions/create-auditor/index.ts` · `"tenantId = callerTenant; // force own tenant"` ; `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` · `"AND (v_platform OR t.id = v_tenant)"`
- New auditor access needs the Auditor Portal and Compliance Docs modules in the organisation being audited, whoever issues it. — *Source:* `supabase/migrations/20260928160000_auditor_portal_design.sql` · `"switch on the Auditor Portal module (requires Compliance Docs) for this tenant before issuing auditor access"`
- **Create auditor login** is greyed out only for a company_admin whose organisation hasn't switched the module on. A platform_admin's button is never greyed out, so the server's refusal is what they see. — *Source:* `src/components/admin/AuditorAssignmentManager.tsx` · `"const moduleBlocked = !isPlatform && seats?.module_enabled === false;"`
- The email must not belong to an existing login. — *Source:* `supabase/functions/create-auditor/index.ts` · `"an account with that email already exists — use a fresh auditor email"`
- The password is generated, and the email is marked confirmed, so the auditor can sign in at once. — *Source:* `supabase/functions/create-auditor/index.ts` · `"email_confirm: true"`
- An auditor login stays a read-only auditor account: it can never be given another role. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"cannot be given to an auditor login: an auditor login stays a read-only auditor account."`
- Auditor access to PRTCAS is reported to every other PRTCAS operator. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'Auditor access issued for PRTCAS'"`

### Not available
> Only a platform_admin can create auditor logins for other organisations. A company_admin of PRTCAS can create them only for the PRTCAS organisation. (GAP-080)
>
> When the server refuses, the reason isn't shown: you see only "Edge Function returned a non-2xx status code". (GAP-082)

### Related
- [Confirm an auditor's result or revoke their access](#confirm-an-auditors-result-or-revoke-their-access)

## Confirm an auditor's result or revoke their access

### What it's for
End an external auditor's access, either by confirming the PASS or FAIL result they submitted, or by
revoking their login at any time.

### Who can do this
- A platform_admin, for the auditors of any organisation.
- A company_admin, for their own organisation's auditors only. A company_admin of PRTCAS sees and ends only
  the PRTCAS organisation's auditors.

### Before you start
- To confirm a result, the auditor has submitted it from their portal, so their row is under **Awaiting confirmation**.
- You can revoke access at any time, whether or not a result has been submitted.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Press Ctrl+K (Cmd+K on a Mac), choose **Admin** under **Navigation** without typing, then open the **Auditors** tab. **Admin** has no sidebar link. |

Page: `/admin?tab=auditors` · Tab: **Auditors** (`?tab=auditors`)

### Steps
1. Press Ctrl+K (Cmd+K on a Mac). Without typing anything, scroll the **Navigation** list and choose **Admin**.
2. Open the **Auditors** tab. `→ /admin?tab=auditors`
3. On the **External auditor logins** card, open **Awaiting confirmation**. It opens by itself when any result is waiting.
4. Check the **Result** column for the auditor's PASS or FAIL.
5. Click **Confirm {result} & end access** on that row.
6. To end access without a result, click **Revoke** on the auditor's row under **Active** or **Awaiting confirmation**.

### What you see after
- "Result confirmed — auditor access ended" — the row moves to **Completed / revoked** with the result.
- "Auditor access revoked" — the row moves to **Completed / revoked**.
- Either way the login is no longer linked to the organisation, so the auditor can't see its records any more. The login itself stays a read-only auditor account.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "no submitted result to confirm" | The auditor hasn't submitted a result, or it was already confirmed. | Refresh the page. Use **Revoke** if access must end now. |
| "not authorised" | The auditor belongs to an organisation you can't manage, or your login is no longer an admin. | Ask a platform_admin to do it. |
| "assignment not found" | The auditor's access record no longer exists. | Refresh the page. |

### Rules behind it
- A result can be confirmed only after the auditor has submitted one. — *Source:* `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` · `"IF a.status <> 'result_submitted' THEN RAISE EXCEPTION 'no submitted result to confirm'; END IF;"`
- Confirming and revoking both unlink the auditor's login from the organisation. — *Source:* `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` · `"UPDATE public.profiles SET tenant_id = NULL, updated_at = now() WHERE id = a.auditor_user_id;"`
- A platform_admin can manage any organisation's auditors; a company_admin only their own. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"AND public.get_user_tenant_id(auth.uid()) IS NOT DISTINCT FROM _tenant_id);"`
- A platform_admin's list shows the auditors of every organisation; a company_admin's shows only their own. — *Source:* `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` · `"WHERE v_platform OR aa.tenant_id = v_tenant"`

### Not available
> The three errors above appear as the server's raw English text. (GAP-089)

### Related
- [Create an external auditor login for an organisation](#create-an-external-auditor-login-for-an-organisation)
