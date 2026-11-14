---
title: External auditors and audit reports
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: [manager-dashboard]
routes: [/admin?tab=auditors, /audit-reports]
sources:
  - src/components/admin/AuditorAssignmentManager.tsx
  - supabase/functions/create-auditor/index.ts
  - src/pages/AuditReports.tsx
  - src/components/audit/AuditNotesPanel.tsx
  - src/lib/audit-sections.ts
  - src/components/auditor/AuditorTierCard.tsx
  - src/pages/Admin.tsx
  - src/components/GlobalSearch.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/lib/module-tiers.ts
  - src/components/AppSidebar.tsx
  - src/pages/AppStore.tsx
  - src/components/NotificationCenter.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/QueryError.tsx
  - src/lib/edge-function-error.ts
  - src/pages/AuditorPortal.tsx
  - src/components/auditor/AuditorNotes.tsx
  - src/pages/Login.tsx
  - src/App.tsx
  - supabase/migrations/20260801090000_auditor_tenant_self_service.sql
  - supabase/migrations/20260928160000_auditor_portal_design.sql
  - supabase/migrations/20260731100000_auditor_model_redesign.sql
  - supabase/migrations/20260705190000_audit_report_notify.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [external-auditor, view-audit-reports]
gaps: [GAP-016, GAP-082, GAP-089, NEW-staff-admin-compliance-21, NEW-staff-admin-compliance-22, NEW-staff-admin-compliance-25]
status: current
last_verified: 444becf
---

# External auditors and audit reports

When an external auditor (for example, an NDIS quality auditor) reviews your organisation, a company admin
gives them their own read-only login on the Admin page's Auditors tab. The auditor signs in to the Auditor
Portal, reviews your records, audits shifts, leaves notes and finally submits an overall pass or fail. Your
managers and admins read the shift audits and notes on the Audit Reports page and reply to each note. Access
has no end date: it ends only when an admin confirms the auditor's result or revokes the login. Switching
the Auditor Portal module off pauses access, but when the module is switched back on, every auditor login
that wasn't confirmed or revoked can read your records again. An auditor login is a separate account that
only ever sees the one organisation it was created for. You can't turn an existing staff login into an
auditor login, and an auditor login can't be given any other role.

## Give an external auditor a read-only login

### What it's for
Create a dedicated read-only login for an external auditor, then hand them the sign-in details, which are shown only once.
The auditor can read your organisation's records but can't change them, and every file they export is
watermarked and logged.

### Who can do this
- Company admins, for their own organisation. The Admin page is open only to company admins and platform
  admins, and the server refuses anyone else.
- Platform admins (PRTCAS operators), for any organisation: their **Provider to audit** list shows every
  organisation, and their lists show every organisation's auditor logins.
- Managers can't. If a manager opens the Admin page, ProtectorCare sends them back to their home page.

### Before you start
- The organisation being audited needs the **Auditor Portal** module switched on, and **Compliance Docs** with it. Until both are on, a company admin sees **Create auditor login** greyed out.
- Use an email address that has never had a ProtectorCare login. Each auditor login is a new account.
- Be ready to pass the details to the auditor straight away: the password is shown once and can't be shown again.

### Where
| You are | How to get there |
|---|---|
| Company admin | Search box at the top of the page → type admin → **Admin** under **Modules**, or Ctrl/Cmd+K → **Navigation** → **Admin**. Then open the **Auditors** tab. |
| Platform admin | Search box at the top of the page → type admin → **Admin** under **Modules**, or Ctrl/Cmd+K → **Navigation** → **Admin**. Then open the **Auditors** tab. |

Page: `/admin?tab=auditors` · Tab: **Auditors** (`?tab=auditors`)

### Steps
1. Open the Admin page and choose the **Auditors** tab. `→ /admin?tab=auditors`
2. Click **Create auditor login**.
3. In **Provider to audit**, check that your organisation is chosen. A platform admin picks the organisation from the list.
4. Type the auditor's address in **Auditor email**.
5. If you like, type their name in **Auditor name (optional)**.
6. Click **Create login**.
7. Click **Copy handover text**, then paste it into the message you send the auditor.
8. Click **Done**.

### What you see after
- "Login created for the audit of {organisation}." The sign-in address, email and password are shown, with "Hand these credentials to the auditor now — the password is shown once and can't be retrieved later."
- After you click **Copy handover text**, the button reads **Copied** for two seconds. The copied text names your organisation and gives the sign-in address, the email and the password. The new login is listed under **Active**.
- The auditor signs in on the normal sign-in page and goes straight to the Auditor Portal (`/auditor`). A platform admin sees every organisation's auditor logins here, with the organisation under **Auditing**.
- If the password is lost before the auditor uses it, there is no way to show or reset it here. Revoke that login and create a new one with a different email address.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Switch on the Auditor Portal module (requires Compliance Docs) in Apps & modules first" | You are hovering over **Create auditor login**, which is greyed out because the Auditor Portal module, or Compliance Docs, is off. | A company admin installs **Auditor Portal** in the **App Store** (it installs Compliance Docs with it). The module is part of the Enterprise plan. |
| "Auditor Portal module is off (requires Compliance Docs) — auditor logins cannot be issued or used." | Shown on the **Tier 1 — Auditor** card at the top of the tab: the Auditor Portal module, or Compliance Docs, is off. Auditors you already gave a login can't open your records while it is off. | A company admin installs **Auditor Portal** in the **App Store**. |
| "Edge Function returned a non-2xx status code" | The server refused to create the login, but the message doesn't say why (GAP-082). The usual causes: the email address already has a ProtectorCare login; the organisation's Auditor Portal or Compliance Docs module is off; the address isn't a valid email; or your login isn't a company admin. | Try again with an email address that has never been used for a ProtectorCare login. If it still fails, check both modules are on, then contact ProtectorCare support. |
| "Failed to send a request to the Edge Function" | ProtectorCare couldn't reach the server. | Check your internet connection and try again. |
| "Couldn't load auditor logins. Refresh to retry." | The list of auditor logins couldn't be read. | Refresh the page. |
| "Couldn't load {list}" | Shown under **Provider to audit** when the organisations you can audit couldn't be read. | Close the window, refresh the page and try again. |

### Rules behind it
- Only a company admin or a platform admin can create an auditor login. — *Source:* `supabase/functions/create-auditor/index.ts` · `"forbidden — company_admin or platform_admin only"`
- A company admin can create auditor logins only for their own organisation; a request for any other organisation is refused. A platform admin can choose any organisation. — *Source:* `supabase/functions/create-auditor/index.ts` · `"you can only create an auditor for your own organisation"` ; `supabase/functions/create-auditor/index.ts` · `"A platform_admin may target"`
- A company admin's **Provider to audit** list holds only their own organisation, so it is chosen for them. — *Source:* `src/components/admin/AuditorAssignmentManager.tsx` · `"if (open && !tenantId && tenants.length === 1) setTenantId(tenants[0].id);"`
- **Create login** stays greyed out until an email address is typed and an organisation is chosen. — *Source:* `src/components/admin/AuditorAssignmentManager.tsx` · `"disabled={!email || !tenantId || mintMutation.isPending}"`
- Each auditor login is a new account. An email address that already has a login is refused. — *Source:* `supabase/functions/create-auditor/index.ts` · `"an account with that email already exists — use a fresh auditor email"`
- The server generates a 16-character password and returns it once. It isn't stored anywhere it can be read back. — *Source:* `supabase/functions/create-auditor/index.ts` · `"Guarantee one of each class, then fill to 16."` ; `supabase/functions/create-auditor/index.ts` · `"Not stored anywhere retrievable."`
- The email address is marked as confirmed when the login is created, so the auditor can sign in straight away. — *Source:* `supabase/functions/create-auditor/index.ts` · `"email_confirm: true,"`
- The database refuses new auditor access unless the audited organisation has both Auditor Portal and Compliance Docs switched on. — *Source:* `supabase/migrations/20260928160000_auditor_portal_design.sql` · `"auditor_portal_not_enabled: switch on the Auditor Portal module (requires Compliance Docs)"`
- Installing Auditor Portal in the App Store also installs Compliance Docs, and anything it needs, when they are missing. — *Source:* `src/pages/AppStore.tsx` · `"Auto-installing dependencies: ${depNames}"` ; `src/lib/modules.ts` · `"isPaid: true, dependencies: ["compliance-docs"]"`
- Auditor Portal is an add-on in the Enterprise plan only. — *Source:* `src/lib/module-tiers.ts` · `""payroll", "auditor-portal", "field-service","` ; `src/lib/module-tiers.ts` · `"Premium add-ons are Enterprise-only under pricing v3."`
- Access has no time limit. It ends when the result is confirmed or the login is revoked. — *Source:* `src/components/admin/AuditorAssignmentManager.tsx` · `"there is no time limit"`
- An auditor login can't change any of your organisation's records. The only things it can save are its own audit work: its shift audits and section findings, its notes and its overall result. — *Source:* `supabase/migrations/20260928160000_auditor_portal_design.sql` · `"auditor_read_only: Tier 1 auditor access is read-only"` ; `supabase/migrations/20260928160000_auditor_portal_design.sql` · `"select array['audit_logs', 'audit_results', 'audit_section_reviews', 'audit_notes', 'auditor_assignments',"`
- Every export an auditor makes is watermarked and written to your audit log. — *Source:* `supabase/migrations/20260928160000_auditor_portal_design.sql` · `"Exports watermarked — auditor_record_export() writes the export to the audit log"`
- An auditor login can never be given another role. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"A marked login can never be given"`
- An auditor login opens the Auditor Portal when it signs in. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("auditor")) return "/auditor";"`
- Managers who open the Admin page are sent to their home page. — *Source:* `src/App.tsx` · `"<ModuleRoute moduleId="admin" roles={["platform_admin", "company_admin"]}><Admin />"` ; `src/components/ProtectedRoute.tsx` · `"return <Navigate to={landingRouteForRoles(roles)} replace />;"`

### Not available
> When the server refuses to create a login, the message is always "Edge Function returned a non-2xx status code", so you can't see which check failed. The usual causes are listed with that message under If something goes wrong. (GAP-082)

> The tooltip on the greyed-out **Create auditor login** button says to switch the module on "in Apps & modules", but modules are switched on in the **App Store**. (NEW-staff-admin-compliance-25)

### Related
- Guide `end-auditor-access` · [Confirm an auditor's result or revoke access](#confirm-an-auditors-result-or-revoke-access)
- Guide `read-audit-findings` · [Read an auditor's findings](#read-an-auditors-findings)
- Guide `enable-module` (switch on a module in the App Store)

### Help guide
```help-guide
id: external-auditor-login
version: 1
keywords: [auditor, audit, external auditor, read only, ndis audit, auditor login, auditor access, auditor password, credentials, handover]
roles: [platform_admin, company_admin]
prtcasOnly: false
modules: [admin]
surface: desktop
route: /admin?tab=auditors
```

## Confirm an auditor's result or revoke access

### What it's for
End an external auditor's access, either by confirming the pass or fail result they submitted or by revoking it at any time.
Confirming records that you accept their result. Revoking ends access straight away without confirming anything.

### Who can do this
- Company admins, for their own organisation's auditor logins. The database checks this on every confirm
  and revoke.
- Platform admins (PRTCAS operators), for any organisation's auditor logins.
- Managers can't: the Admin page isn't open to them.

### Before you start
- To confirm a result, the auditor must have submitted their overall pass or fail. Their login is then under **Awaiting confirmation**, and the list opens on that tab.
- You can revoke a login under **Active** or **Awaiting confirmation** at any time. Nothing asks you to confirm first, and it can't be undone.
- Switching the Auditor Portal module off doesn't end an audit. It only pauses access, which comes back when the module is switched on again, so confirm or revoke each login instead.

### Where
| You are | How to get there |
|---|---|
| Company admin | Search box at the top of the page → type admin → **Admin** under **Modules**, or Ctrl/Cmd+K → **Navigation** → **Admin**. Then open the **Auditors** tab. |
| Platform admin | Search box at the top of the page → type admin → **Admin** under **Modules**, or Ctrl/Cmd+K → **Navigation** → **Admin**. Then open the **Auditors** tab. |

Page: `/admin?tab=auditors` · Tab: **Auditors** (`?tab=auditors`)

### Steps
1. Open the Admin page and choose the **Auditors** tab. `→ /admin?tab=auditors`
2. Open **Awaiting confirmation** and find the auditor. Their result is in the **Result** column: **✓ PASS** or **✗ FAIL**.
3. To accept the result and end their access, click **Confirm {PASS or FAIL} & end access** on their row.
4. To end access without confirming a result, click **Revoke** on their row instead. It is on the **Active** tab too.

### What you see after
- "Result confirmed — auditor access ended" — the login moves to **Completed / revoked** with the status **Completed**.
- "Auditor access revoked" — the login moves to **Completed / revoked** with the status **Revoked**.
- The auditor can't open your records any more. When they next sign in, they see **Audit access ended**.
- A completed or revoked login can't be reopened. If the auditor needs access again, create a new login with a different email address.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "no submitted result to confirm" | The result is no longer waiting: it was already confirmed, or the login was revoked, perhaps by another admin after your list loaded. | Refresh the page and look under **Completed / revoked**. |
| "not authorised" | Your login isn't a company admin of the organisation being audited. | Ask a company admin of that organisation to do it. |
| "assignment not found" | The auditor login's record no longer exists. | Refresh the page. |
| "Couldn't load auditor logins. Refresh to retry." | The list of auditor logins couldn't be read. | Refresh the page. |

### Rules behind it
- Only a platform admin, or a company admin of the audited organisation, can confirm or revoke. — *Source:* `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` · `"platform_admin anywhere, company_admin in own tenant"`
- A result can be confirmed only while it is waiting for confirmation. — *Source:* `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` · `"IF a.status <> 'result_submitted' THEN RAISE EXCEPTION 'no submitted result to confirm'; END IF;"`
- Confirming or revoking removes the auditor login's link to your organisation at once, so it can no longer read your records. — *Source:* `supabase/migrations/20260801090000_auditor_tenant_self_service.sql` · `"UPDATE public.profiles SET tenant_id = NULL, updated_at = now() WHERE id = a.auditor_user_id;"`
- The login keeps its auditor role, so it stays read-only and only ever opens the Auditor Portal. — *Source:* `supabase/migrations/20260731100000_auditor_model_redesign.sql` · `"kept as the account's identity"`
- **Revoke** is offered only for logins that are active or awaiting confirmation; completed and revoked logins have no actions. — *Source:* `src/components/admin/AuditorAssignmentManager.tsx` · `"{["active", "result_submitted"].includes(a.status) && ("`
- The list opens on **Awaiting confirmation** whenever a result is waiting. — *Source:* `src/components/admin/AuditorAssignmentManager.tsx` · `"defaultValue={submitted.length > 0 ? "submitted" : "active"}"`
- Switching off the Auditor Portal module, or Compliance Docs, pauses every auditor login's access to your organisation at once, but their status in the list doesn't change. When the module is switched back on, every login still under **Active** or **Awaiting confirmation** can read your records again the next time it uses the Auditor Portal. To end an audit for good, confirm the result or revoke the login. — *Source:* `supabase/migrations/20260928160000_auditor_portal_design.sql` · `"Module off must end access at once"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"where aa.auditor_user_id = v_uid and aa.status in ('active', 'result_submitted')"` ; `src/pages/AuditorPortal.tsx` · `"Your assignment is still open, but no records can be viewed until their admin switches it on."`

### Not available
> Errors from **Confirm {PASS or FAIL} & end access** and **Revoke** show the database's own wording, such as "no submitted result to confirm" or "not authorised". What each one means is listed under If something goes wrong. (GAP-089)

> You aren't notified when an auditor submits their overall pass or fail. Open the **Auditors** tab to check: it opens on **Awaiting confirmation** when a result is waiting. (NEW-staff-admin-compliance-22)

> The auditor's own screens say their result is "awaiting Protector & Care confirmation", and an auditor with no access is told to "Contact a platform administrator to be assigned". Your organisation's company admins confirm the result and issue any new login, so tell the auditor to contact you. (NEW-staff-admin-compliance-21)

### Related
- Guide `external-auditor-login` · [Give an external auditor a read-only login](#give-an-external-auditor-a-read-only-login)
- Guide `read-audit-findings` · [Read an auditor's findings](#read-an-auditors-findings)

### Help guide
```help-guide
id: end-auditor-access
version: 1
keywords: [end audit, revoke auditor, confirm result, auditor access, remove auditor, audit result, pass, fail, auditor]
roles: [platform_admin, company_admin]
prtcasOnly: false
modules: [admin]
surface: desktop
route: /admin?tab=auditors
```

## Read an auditor's findings

### What it's for
See what an external auditor found in each shift they audited: pass or fail, the findings for each section and their summary.
Each item on the page is one audited shift. The auditor's overall pass or fail for the whole audit isn't
shown here: company admins see it on the Admin page's Auditors tab.

### Who can do this
- Managers, company admins and platform admins of the organisation that was audited. The page needs the
  Manager Dashboard module.
- Each person sees only their own organisation's audits. This includes platform admins.

### Before you start
- The **Manager Dashboard** module must be switched on for your organisation.
- An auditor must have submitted at least one shift audit. When they do, every manager and admin in your organisation gets a **Shift audit completed** notification.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or platform admin | The bell at the top of the page (**Notifications**) → **Shift audit completed**, or this guide's Take me there link |

Page: `/audit-reports`

### Steps
1. Click the bell (**Notifications**) and choose **Shift audit completed**. `→ /audit-reports`
2. Under **Submitted audits**, click an audit. Each one shows the client and shift date, **Pass** or **Fail**, and "follow-up" when follow-up is needed.
3. Read the badge at the top of the report: **PASSED** or **FAILED**.
4. Read **Section findings**. Each section is marked **Compliant**, **Non-compliant** or **N/A**, with the auditor's notes.
5. Read **Auditor summary**, and check for **Follow-up required** and the date it is due by.

### What you see after
- Nothing changes when you read a report: the page is read-only. Until you pick an audit, it says "Select an audit to view the full report."
- "No section detail." — the auditor recorded no section findings for that shift.
- The auditor's section notes and record notes for your organisation are in **Auditor notes** at the top of the page, where you reply to them.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No audits yet" | No auditor has submitted a shift audit for your organisation. | Nothing to do. Audits appear here as soon as the auditor submits them. |
| "{module} is not switched on" | The page needs the Manager Dashboard module, and it is off. | A company admin switches it on in the **App Store**. |
| "Couldn't load {list}" | The audit results, or the section findings of the audit you picked, couldn't be read. | Click **Try again**, or refresh the page. |

### Rules behind it
- The page is open to managers, company admins and platform admins, and needs the Manager Dashboard module. — *Source:* `src/App.tsx` · `"moduleId="manager-dashboard" roles={["platform_admin", "company_admin", "manager"]}><AuditReports />"`
- Managers and admins read only the audit results of their own organisation. — *Source:* `supabase/migrations/20260705190000_audit_report_notify.sql` · `"tenant_id = public.get_user_tenant_id(auth.uid())"`
- When an auditor submits a shift audit, every manager, company admin and platform admin in the organisation is notified, with a link to this page. — *Source:* `supabase/migrations/20260705190000_audit_report_notify.sql` · `"WHERE ur.role IN ('manager','company_admin','platform_admin')"` ; `supabase/migrations/20260705190000_audit_report_notify.sql` · `"'Shift audit completed',"`
- The list shows the 200 most recent audits, newest first. — *Source:* `src/pages/AuditReports.tsx` · `".limit(200);"`

### Not available
> Audit Reports has no link in the sidebar, and it isn't in the Ctrl/Cmd+K list either. Open it from the **Shift audit completed** notification or this guide's Take me there link. (GAP-016)

### Related
- [Respond to an auditor's note](#respond-to-an-auditors-note)
- Guide `end-auditor-access` · [Confirm an auditor's result or revoke access](#confirm-an-auditors-result-or-revoke-access)

### Help guide
```help-guide
id: read-audit-findings
version: 1
keywords: [audit report, audit reports, findings, auditor result, shift audit, auditor findings, non-compliant, follow-up, auditor summary]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: [manager-dashboard]
surface: desktop
route: /audit-reports
```

## Respond to an auditor's note

### What it's for
Reply to a note the external auditor left on your service, saying what you've done about it, your reflection
on it, or that you dispute it. The auditor then reviews your response.

### Who can do this
- Managers, company admins and platform admins of the organisation that was audited. The database checks
  this when you send a response.

### Before you start
- The auditor must have left a note. Notes appear as soon as the auditor saves them.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or platform admin | The bell at the top of the page (**Notifications**) → **Shift audit completed**, or type the Audit Reports address |

Page: `/audit-reports`

### Steps
1. Open Audit Reports. `→ /audit-reports`
2. In **Auditor notes** at the top, find a note with no response yet. Each note shows its finding (**Compliant**, **Issue found** or **Observation**) and its section, or **Record-level note**.
3. Type your response in the box under the note.
4. Choose **Actioned**, **Reflected** or **Disputed**.
5. Click **Send response**.

### What you see after
- "Response sent to the auditor" — your reply appears under **Your response**, marked "Awaiting auditor review" until the auditor reviews it, then **Reviewed by auditor**.
- The "{count} awaiting your response" badge on **Auditor notes** counts the notes you haven't replied to yet.
- Once sent, your response replaces the box and can't be changed on this page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load audit notes. Refresh to retry." | The auditor's notes couldn't be read. | Refresh the page. |
| "not authorised" | Your login isn't a manager or admin of the organisation the note belongs to. | Ask a manager or company admin of that organisation to respond. |
| "note not found" | The note no longer exists. | Refresh the page. |

### Rules behind it
- **Send response** stays greyed out until you type something. — *Source:* `src/components/audit/AuditNotesPanel.tsx` · `"disabled={!draft.text.trim() || respond.isPending}"`
- A response is one of Actioned, Reflected or Disputed. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF _response_status NOT IN ('actioned','reflected','disputed') THEN RAISE EXCEPTION 'invalid response status'; END IF;"`
- Only a manager, company admin or platform admin of the audited organisation can respond. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_tenant"`
- A new response sends the note back to the auditor for review. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"a fresh response reopens it for the auditor to review"`
- Managers and admins read only their own organisation's notes. — *Source:* `supabase/migrations/20260731100000_auditor_model_redesign.sql` · `"CREATE POLICY audit_notes_provider_read ON public.audit_notes FOR SELECT TO authenticated"`

### Related
- Guide `read-audit-findings` · [Read an auditor's findings](#read-an-auditors-findings)
