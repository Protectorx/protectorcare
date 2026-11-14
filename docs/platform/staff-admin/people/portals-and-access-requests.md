---
title: Portals and access requests
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: []
routes:
  - /portals
  - /portals?tab=requests
  - /portals?tab=worker
  - /portals?tab=client
  - /portals?tab=family
  - /portals?tab=sc
  - /portals?tab=pm
  - /portals?tab=sub
  - /requests
sources:
  - src/pages/Portals.tsx
  - src/pages/Requests.tsx
  - src/lib/portal-access.ts
  - src/lib/portal-users.ts
  - src/lib/portal-requests.ts
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/lib/provider-workspace.ts
  - src/components/employees/WorkerMobileInviteButton.tsx
  - src/components/job-board/SendToJobBoardDialog.tsx
  - src/hooks/use-job-board.ts
  - src/pages/WorkerPortal.tsx
  - src/lib/user-roles.ts
  - supabase/functions/portal-invite/index.ts
  - supabase/functions/family-portal-data/index.ts
  - supabase/migrations/20261002020400_portal_access_suspend_remove.sql
  - supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql
  - supabase/migrations/20260629010100_portal_requests.sql
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20260929020100_approval_requests_sla.sql
  - supabase/migrations/20260926130000_job_board_flow.sql
  - supabase/migrations/20260927180000_worker_mobile_design_a2.sql
  - supabase/migrations/20260925150000_portal_access_hardening.sql
  - supabase/migrations/20261019120100_mportal_designated_coordinator.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [portal-access]
gaps: [GAP-001, GAP-016, NEW-staff-admin-people-61, NEW-staff-admin-people-62, NEW-staff-admin-people-63, NEW-staff-admin-people-64, NEW-staff-admin-people-65, NEW-staff-admin-people-66]
status: current
last_verified: 444becf
---

# Portals and access requests

The Portals page shows every portal your organisation runs and who can reach each one. It opens on
**Portal Requests**: the queue of requests sent from the client, family and worker portals, such as a
change to a client's details, an extra service, a copy of a document or access to the Worker Portal.
The other six tabs (**Worker portal**, **Client portal**, **Family portal**, **Support Coordinator
portal**, **Plan Manager portal** and **Subcontractor portal**) list the people or firms with access,
with counts of who is active, invited, and paused or pending. You can invite, suspend, reactivate or
remove access only on the Worker portal, Client portal and Family portal tabs. The other three tabs
are lists: plan-management and support-coordination firms reach them through their own onboarding,
which PRTCAS reviews, and subcontractors work only under the PRTCAS umbrella, so none of them is
invited from this page. The Plan Manager portal tab can also show clients that plan managers have sent
you to onboard, and the Subcontractor portal tab shows PRTCAS's client activations for subcontractors;
those steps are not covered here.

Each person's status on the Worker, Client and Family portal tabs is one of these:

| Status | What it means |
|---|---|
| Active | A login is linked to the employee, client or family record (a family member who has verified their access link also shows as Active). On the Client portal tab this happens as soon as the invite is sent, not when the client first signs in. |
| Invited | Worker portal: a phone-app invite is waiting and unused. Family portal: the access link was sent but not opened yet. |
| Pending | Family portal only: waiting for approval or for the client's consent. |
| Suspended | Access is paused on this page, or the employee or client record itself is inactive. A family member whose access was revoked also shows here. |
| No access | No login is linked and no invite is waiting. |

> Not available: Portals doesn't give anyone an office login. To add a new office login to your
> organisation, contact ProtectorCare support. (GAP-001)

## Act on a portal request

### What it's for
Deal with requests sent from the client, family and worker portals: approve or reject them, share a document, or grant worker portal access.
Approving a request records your decision; it doesn't make the change for you.

### Who can do this
- Company admins, managers and platform admins. The Portals page and the stand-alone `/requests` page admit these roles, with no module needed.
- **Approve**, **Reject** and **Mark actioned**: the database lets managers, company admins and platform admins of your organisation change a request.
- **Share a document**, **Decline** and **Mark sent** on document and statement requests: the server allows managers, company admins and the participant's assigned coordinator. A platform admin who isn't also a manager or company admin is refused.
- **Job board**: the server accepts it only from a manager, company admin or platform admin of your organisation.
- **Link & approve** on a worker portal access request: any of these roles can link the employee record, but adding the employee role to the login needs a company admin or platform admin.

### Before you start
- For a **Worker portal access** request, the worker's employee record must already exist, be active and have no login linked. Workers see **Request Access** only when no employee record matches their sign-in email, so you usually choose the record yourself.
- For a **Document access** request, the document must already be on the participant's record with a file attached.
- If the person asking for worker portal access doesn't have the employee role yet, a company admin needs to approve the request.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Portals**. It opens on the **Portal Requests** tab. |
| Manager | Sidebar → **Portals** (the link just below the **Care Operations** group). It opens on the **Portal Requests** tab. |
| Manager, company admin or platform admin with a request notification | The notification's link opens Portal Requests on its own page, `/requests`, or the Portals page, `/portals`. |

Page: `/portals?tab=requests` · Tab: **Portal Requests** (`?tab=requests`). The same list is on `/requests`.

### Steps
1. Open **Portals** from the sidebar. It opens on the **Portal Requests** tab. `→ /portals?tab=requests`
2. Stay on **Pending** to see the requests waiting for you, or choose **Approved**, **Rejected**, **Actioned** or **All**.
3. Read the request's **Type**, **Detail** and **Message**.
4. For a **Detail update**, **Service request** or **Additional hours** request, click **Approve** or **Reject**.
5. Once you have made an approved change yourself, click **Mark actioned** on the request under **Approved**.
6. To offer a service or extra-hours request to subcontractors instead, click **Job board**.
7. Check **Service**, **Frequency**, **Hours per visit**, **Start** and **Details for the coordinator**, then click **Send for approval**.
8. For a **Document access** request, click **Share a document**, choose the **Document**, add a **Note to the requester (optional)** if you want, and click **Share**.
9. For a **Statement re-send** that wasn't emailed, send the statement another way, then click **Mark sent**, fill in **How it was sent** and click **Mark sent**.
10. To turn down a document or statement request, click **Decline**, fill in **Reason** and click **Decline**.
11. For a **Worker portal access** request, click **Link & approve**, choose the worker's record under **Employee record**, and click **Link & approve**.
12. To turn down a worker portal access request, click **Decline**.

### What you see after
- "Request updated" — after **Approve**, **Reject** or **Mark actioned**. The request moves to that status. Nothing is sent to the requester and nothing on the client's record changes.
- "Shared — the requester has been told it’s in their app" — the document is shared with the participant, the request moves to **Actioned**, and the requester is notified ("Your document is ready").
- "Access granted — the worker is now linked to that employee record" — the login is linked to the employee record, given the employee role if it had none, and the request moves to **Approved**.
- "Declined — the requester has been told why" — the request moves to **Rejected** and your reason is sent to the requester ("Your request was not approved").
- "Marked sent — the requester has been told" — the request moves to **Actioned** and your note is sent to the requester ("Your request is done").
- "Access request declined" — the worker portal access request moves to **Rejected**. Nothing is sent to the worker.
- "Sent to the job board — the support coordinator approves it before any subcontractor sees it" — the request moves to **Actioned**.
- A **Statement re-send** that ProtectorCare emailed by itself shows as "Auto-completed" and needs nothing from you. One that couldn't be emailed says why in **Detail**, for example "Not emailed: email delivery isn’t set up. Send it another way, then mark it sent."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This request has already been dealt with." | Someone else closed the request while you had it open. | Refresh the page; the request is under its new status. |
| "That request no longer exists." | The request was removed. | Refresh the page. |
| "Only managers, admins and the participant’s coordinator can share documents." | Your login isn't a manager or company admin, or the participant's assigned coordinator. | Ask a manager or company admin to do it. |
| "That document has no file to share yet." | The document on the record is a placeholder with no uploaded file, or its file isn't stored in this participant's own document folder. | Upload the file to the participant's record, then share it. |
| "That document isn’t on this participant’s record." | The chosen document belongs to another record or has been removed. | Close the box and choose again. |
| "No documents are filed for this participant. Upload it under Client Management → Documents first, then share it here." | Nothing with a file is on the participant's record. | Upload the document to the participant's record, then come back and share it. |
| "Couldn’t load this participant’s documents." | The list of documents didn't load. | Click **Try again**. |
| "This request is already on the job board." | The request was already sent to the job board and the listing is still open. | Nothing to do; the support coordinator decides the listing. |
| "Hours per visit must be between 0 and 24." | The **Hours per visit** box holds a number outside that range, so **Send for approval** stays greyed out. | Type a number of hours greater than 0 and no more than 24, or leave the box empty. |
| "No unlinked employee records available. Create the employee in HR first, then approve this request." | Every active employee record already has a login linked. | Add the worker as an employee first, then approve the request. |
| "This request records no requesting user, so it can't be linked automatically." | The request doesn't say which login asked for access. | Decline it and ask the worker to request access again from the Worker Portal. |
| "Linked to the employee record, but the employee role could not be granted: {reason} A company admin needs to add it before this request is approved." | Only company admins and platform admins can add a role. The employee record is now linked to the login, but the login has no employee role and the request stays under **Pending**. | Ask a company admin to give that login the employee role. Because the record is now linked, it no longer appears in the **Employee record** list. |
| "{message} Nothing was changed — decline this request." | The person signed in with an auditor login, which can't hold any other role. | Decline the request. The person needs a separate login for staff work. |
| "{reason} The link to the employee record was undone — decline this request." | The server refused to give the employee role to an auditor login, so the link was taken off again. | Decline the request. The person needs a separate login for staff work. |
| "Couldn't check the requester's current roles: {error}" | The check of the requester's roles failed, so nothing was changed. | Try again. |

### Rules behind it
- **Approve**, **Reject** and **Mark actioned** change only the request's status. Nothing on the client record changes and no visit is booked. — *Source:* `src/pages/Requests.tsx` · `".update({ status, reviewed_by: user?.id ?? null, reviewed_at: new Date().toISOString() })"`
- Only managers, company admins and platform admins of your organisation can change a request's status. — *Source:* `supabase/migrations/20260629010100_portal_requests.sql` · `"CREATE POLICY "Managers action portal requests" ON public.portal_requests"`
- Sharing a document marks it as shared with the participant, closes the request as actioned and notifies the requester. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"perform public._notify_user(r.tenant_id, r.requested_by, 'Your document is ready',"`
- Only a document with an uploaded file can be shared: placeholders asking for an upload are left out of the list, and the server also checks the file is in the participant's own folder. — *Source:* `src/pages/Requests.tsx` · `"filter((d) => d.status !== "requested" && !!d.file_path)"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"and _d.file_path like 'client-docs/' || _d.tenant_id::text || '/' || _d.client_id::text || '/%';"`
- Declining or marking a document or statement request as sent needs a note, and the requester is told. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if v_note is null then raise exception 'note_required'; end if;"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"'Your request was not approved'"`
- Document and statement requests can be closed by managers, company admins and the participant's assigned coordinator. The platform admin role alone isn't enough. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"and (public.has_role(_uid, 'manager'::app_role) or public.has_role(_uid, 'company_admin'::app_role)"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"or exists (select 1 from public.coordinator_assignments ca"`
- A statement re-send that was emailed automatically shows as Auto-completed. — *Source:* `src/lib/portal-requests.ts` · `"r.payload?.auto_completed === true) return "Auto-completed";"`
- **Link & approve** links the login to the employee record, adds the employee role when the login has none, then approves the request. Adding a role is for company admins and platform admins only. — *Source:* `src/pages/Requests.tsx` · `"if (!roles.some((r) => r === "employee" || r === "company_admin" || r === "platform_admin")) {"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"Only a company admin or a platform admin can change roles."`
- Only active, unremoved employee records with no login linked can be chosen. — *Source:* `src/pages/Requests.tsx` · `".is("user_id", null)"`
- A worker only sees **Request Access** when no employee record matches their sign-in email. — *Source:* `src/pages/WorkerPortal.tsx` · `"No employee record matches your email address."`
- An auditor login is never linked to an employee record. — *Source:* `src/pages/Requests.tsx` · `"if (roles.includes("auditor")) {"`
- Only service and extra-hours requests linked to a client can go to the job board, and sending one closes it as actioned until the support coordinator approves the listing. — *Source:* `src/pages/Requests.tsx` · `"(r.request_type === "service" || r.request_type === "additional_hours")"` ; `supabase/migrations/20260926130000_job_board_flow.sql` · `"review_notes = 'Sent to the job board — waiting for the support coordinator’s approval'"`
- When a support-coordination firm engaged with the participant approves a service or extra-hours request, managers, company admins and platform admins are notified, and the request waits under **Approved** for you to match a worker or send it to the job board. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"'Service request approved by the coordinator'"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"Match a worker or send it to the job board."`
- Notifications about new client and family requests go to the participant's assigned coordinators. Managers and company admins are notified only when no coordinator is assigned, so check the **Portal Requests** tab rather than waiting for a notification. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"-- Notify the client's coordinators (or, with none assigned, the tenant's managers)."`
- A worker portal access request still waiting after your approval response time sends reminders to company admins (or to managers when there are no company admins), linking to Portal Requests. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"v_link := case when r.request_type = 'worker_access' then '/requests' else '/approvals' end;"` ; `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"from public._tenant_users_with_roles(r.tenant_id, array['company_admin'], r.requested_by);"`
- The list shows the 200 most recent requests of each kind. — *Source:* `src/pages/Requests.tsx` · `".limit(200)"`

### Not available
> Portal Requests on its own page (`/requests`) has no sidebar link. Open **Portals** instead: its **Portal Requests** tab shows the same list. (GAP-016)

> A manager can't finish a worker portal access request for someone who doesn't have the employee role yet: the employee record is linked but the role isn't added, the request stays under **Pending**, and the linked record no longer appears under **Employee record**, so the request can't then be approved from this page. Leave these requests to a company admin. (NEW-staff-admin-people-63)

> Coordinators are notified about new requests for their participants with a link to Portal Requests or Portals, but only managers, company admins and platform admins can open those pages. When a coordinator is assigned, managers and company admins aren't notified at all. Check the **Portal Requests** tab regularly. (NEW-staff-admin-people-64)

> The count on the **Portal Requests** tab, and on a manager's **Portals** sidebar link, includes client and family requests only, not worker portal access requests. A company admin's **Portals** link counts both, so the two numbers can differ. Check **Pending** for worker portal access requests. (NEW-staff-admin-people-65)

### Related
- [Invite, suspend or remove portal and worker-app access](#invite-suspend-or-remove-portal-and-worker-app-access)
- [Add an employee](employees.md#add-an-employee)

### Help guide
```help-guide
id: portal-request-review
version: 1
keywords: [portal request, family request, client request, access request, grant, worker portal access, document request, share document, statement re-send, approve request, decline request, mark actioned, job board]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /portals?tab=requests
```

## Invite, suspend or remove portal and worker-app access

### What it's for
Invite people to the worker app or client portal, and suspend, reactivate or remove their access without changing their employee or client record.
You can also suspend and reactivate a family member's access to the family portal.

### Who can do this
- Company admins, managers and platform admins. The Portals page admits these roles, with no module needed.
- The server changes worker-app or client-portal access only for a manager, company admin or platform admin of the same organisation, and sends a client portal invite only for one of these roles.
- The database lets only managers, company admins and platform admins change a family member's access.

### Before you start
- On the **Worker portal** tab, **Suspend** and **Remove** appear only on a row that shows **Active** and whose phone app is set up.
- To invite a client, their record needs an email address.
- Family members are invited from the client record: "Portal access for a client and their consented family is set up from the client record (Client Management → the client → Family Portal)."
- To invite a worker to the phone app, their employee record needs an email address. Without one the row shows **Add an email**.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Portals**, then the portal's tab |
| Manager | Sidebar → **Portals** (the link just below the **Care Operations** group), then the portal's tab |

Page: `/portals` · Tab: **Worker portal** (`?tab=worker`), **Client portal** (`?tab=client`) or **Family portal** (`?tab=family`)

### Steps
1. Open **Portals** from the sidebar. `→ /portals`
2. Open the tab for the portal: **Worker portal**, **Client portal** or **Family portal**.
3. Find the person in the list and check their **Status** and **Access**.
4. To invite a client whose row shows **No access**, click **Invite**.
5. To invite a worker to the phone app, click **Invite to mobile** on their row. It can read **Mobile: Resend invite** when an invite is already waiting.
6. To see everyone on the Worker portal or Client portal tab who can still be invited, click the **+ Invite to** button at the top of the tab (it ends with the portal's name), then use the button on each person's row.
7. To pause someone's access, click **Suspend**.
8. To give suspended access back, click **Reactivate**.
9. To take a worker's app access or a client's portal access away, click **Remove**.
10. In the box that asks whether to remove their access, click **Remove access**.

### What you see after
- "{name}’s {portal} access is suspended — {how} until reactivated" — {portal} is worker app or client portal. For a worker, {how} reads "signed out on every phone"; for a client, "they can’t sign in". The row shows **Suspended**. A client whose login is also a staff or family login can still sign in, but no longer sees their own client record.
- "{name} can use the {portal} again" — after **Reactivate**. A worker keeps their PIN while suspended, so they sign in on the phone again with it.
- "{name}’s {portal} access removed — send a new invite to restore it" — a worker's row then offers **Invite to mobile**; a client's row shows **No access** and **Invite**.
- "Portal invite sent to {name}" — the client's row shows **Active** straight away, because the login is linked when the invite is sent, not when the client first signs in.
- "{name}'s access suspended" — after **Suspend** on the **Family portal** tab. **Reactivate** shows "{name} can use the family portal again".
- "Everyone here already has access." — shown in the **+ Invite to** box when nobody on that tab is left to invite.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only managers and admins can change portal access." | Your login isn't a manager, company admin or platform admin of this organisation. | Ask a manager or company admin to do it. |
| "Read-only access — changes aren’t allowed." | You are signed in with read-only access. | Ask a manager or company admin to do it. |
| "This client has no portal login to suspend." | The client's login was removed or never linked. | Refresh the page. To give them access, click **Invite**. |
| "That record isn’t in your organisation (it may have been deleted)." | The employee or client record was removed. | Refresh the page. |
| "Portal access couldn’t be changed — please try again." | The change failed for another reason. | Try again. If it keeps failing, contact ProtectorCare support. |
| "{name}’s {portal} access was already suspended" | Someone else suspended it first. Nothing changed. | Refresh the page. |
| "{name}’s {portal} access wasn’t suspended — nothing changed" | The access had already been reactivated. | Refresh the page. |
| "Unexpected answer from the server ({result}) — refresh to check {name}’s access" | The server's reply wasn't one the page knows. | Refresh the page and check the row's **Status**. |
| "Supabase Auth could not invite {email}: {reason}" | The sign-in service refused the invitation and no existing login has that email. | Check the email address on the client record, then try again. |
| "{email} belongs to an auditor login. Auditor logins stay read-only and can't be given portal access — use a different email address." | The client's email is used by an auditor login. The client record is left as it was. | Put a different email address on the client record, then invite again. |
| "The portal invite could not be sent" | The invite failed and no reason came back, or the server couldn't be reached. | Check your connection and try again. |
| "Couldn't load portal users: {message}" | The list for this tab didn't load. | Refresh the page. |

### Rules behind it
- Suspending a worker's app access signs them out on every phone, and no new phone session can start until you reactivate them. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"update public.worker_mobile_sessions set revoked_at = now() where employee_id = v_emp.id and revoked_at is null;"` ; `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"if public._worker_app_suspended(new.employee_id) then raise exception 'worker_app_suspended'; end if;"`
- Removing a worker's app access also deletes their PIN and expires any invite they haven't used, so they need a new invite. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"delete from public.worker_mobile_credentials where employee_id = v_emp.id;"` ; `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"update public.worker_mobile_invites set expires_at = least(expires_at, now()) where employee_id = v_emp.id and used_at is null;"`
- A worker-app suspension is checked only when a phone session is used or started. The worker's web sign-in isn't touched, and the web Worker Portal opens for any login with the employee role. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"and not public._worker_app_suspended(wms.employee_id)"` ; `src/App.tsx` · `"<Route path="/worker" element={<ProtectedRoute requiredRoles={["employee", "company_admin", "platform_admin"]}"`
- Suspending or removing access never changes the employee record or the client record. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"The employee's is_active and the client's status are never touched."`
- Suspending a client hides their own client record from them. When their login is only a portal login, it is also blocked from signing in; a login that is also a staff or family login can still sign in. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"create policy client_portal_suspended_block on public.clients as restrictive for select to authenticated"` ; `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"v_ban := public._portal_only_login(v_cli.user_id);"`
- Removing a client's portal access unlinks their login, and it isn't linked again by email until you send a new portal invite. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"update public.clients set user_id = null, portal_access_removed_at = now(), updated_at = now() where id = v_cli.id;"` ; `supabase/functions/portal-invite/index.ts` · `"if (kind === "client") update.portal_access_removed_at = null;"`
- The server refuses read-only logins, and anyone who isn't a manager, company admin or platform admin of the organisation. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"if public.current_user_is_auditor() then raise exception 'read_only'; end if;"`
- On the Worker portal tab, a row shows **Active** only when a sign-in is linked to the employee record. Setting up the phone app saves a PIN but links no sign-in, and **Suspend** and **Remove** appear only on **Active** rows with the app set up. — *Source:* `src/lib/portal-users.ts` · `"e.user_id ? "Active" : inv ? "Invited" : "No access""` ; `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"insert into public.worker_mobile_credentials as c (tenant_id, employee_id, pin_hash)"` ; `src/pages/Portals.tsx` · `"if (row.status === "Active" && isManager && !isReadOnly && row.appSetUp) return <AccessActions kind="worker_app" row={row} actions={["suspend", "remove"]} />;"`
- **Invite** on the Client portal tab shows only for a client with an email on file. It asks the sign-in service to email the client an invitation and links the login to the client record at once. — *Source:* `src/pages/Portals.tsx` · `"if (row.status === "No access" && isManager && !row.access.startsWith("No email")) {"` ; `supabase/functions/portal-invite/index.ts` · `"await admin.auth.admin.inviteUserByEmail(rec.email, { redirectTo });"` ; `supabase/functions/portal-invite/index.ts` · `"const update: Record<string, unknown> = { user_id: invitedId };"`
- If the client's email already has a login, the invite links that login instead of sending a new invitation. — *Source:* `supabase/functions/portal-invite/index.ts` · `"Invite failed (usually: email already registered)."`
- The **+ Invite to** box lists the people on the Worker portal or Client portal tab whose status is **No access** or **Invited**, and isn't shown to read-only logins. — *Source:* `src/pages/Portals.tsx` · `"const invitable = rows.filter((r) => r.status === "No access" || r.status === "Invited");"`
- Suspending a family member stops them opening the family portal on the web and on the phone until you reactivate them. — *Source:* `src/pages/Portals.tsx` · `"update({ is_active: active, updated_at: new Date().toISOString() })"` ; `supabase/functions/family-portal-data/index.ts` · `".eq("user_id", uid).eq("is_active", true)"` ; `supabase/migrations/20261019120100_mportal_designated_coordinator.sql` · `"where fu.user_id = v_uid and coalesce(fu.is_active, true) and fu.revoked_at is null"`
- Only managers, company admins and platform admins can change a family member's access. — *Source:* `supabase/migrations/20260925150000_portal_access_hardening.sql` · `"create policy family_portal_users_manager_update on public.family_portal_users"`
- Only the Worker portal, Client portal and Family portal tabs have row actions. A family member whose access was revoked has none. — *Source:* `src/pages/Portals.tsx` · `"const accessKind: PortalAccessKind | null = portal === "worker" ? "worker_app" : portal === "client" ? "client_portal" : null;"` ; `src/pages/Portals.tsx` · `"if (portal === "family" && isManager && !row.access.startsWith("Revoked")) {"`

### Not available
> Portals can't suspend or remove phone-app access for a worker who has no sign-in linked to their employee record, which includes workers who only use the phone app with a PIN. Their row shows **No access** and offers only the phone-app invite button. Contact ProtectorCare support to cut off their access. (NEW-staff-admin-people-61)

> "Portal invite sent to {name}" also appears when the client's email already had a login. In that case the existing login is linked and no invitation email is sent, so let the client know to sign in with the login they already have. (NEW-staff-admin-people-62)

> **Suspend** and **Remove** on the **Worker portal** tab stop the phone app only. A worker whose login is linked to their employee record can still sign in on the web and open the Worker Portal while their login holds the employee role, even though their row shows **Suspended**. To stop that too, ask a company admin to remove the employee role from their login. (NEW-staff-admin-people-66)

### Related
- [Invite a worker to the phone app](employees.md#invite-a-worker-to-the-phone-app) — what **Invite to mobile** does and the messages it shows.
- [Edit, export or remove an employee](employees.md#edit-export-or-remove-an-employee)
- [Act on a portal request](#act-on-a-portal-request)

### Help guide
```help-guide
id: portal-access-manage
version: 1
keywords: [portal access, suspend, reactivate, remove access, family portal, client portal, worker app access, invite client, revoke access, sign out phone, invite to portal]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /portals
```
