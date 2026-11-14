---
title: Workers and portal access
personas: [provider]
roles: []
modules: []
routes: [/provider-portal/workers, /provider-portal/portals]
sources:
  - src/pages/subcontractor/SubWorkers.tsx
  - src/pages/subcontractor/SubPortals.tsx
  - src/pages/subcontractor/SubcontractorShell.tsx
  - src/pages/ProviderPortal.tsx
  - src/components/AppSidebar.tsx
  - src/components/employees/WorkerMobileInviteButton.tsx
  - src/components/entities/FamilyRequestsPanel.tsx
  - src/hooks/use-subcontractor-workspace.ts
  - src/lib/edge-function-error.ts
  - supabase/functions/invite-entity-worker/index.ts
  - supabase/functions/worker-mobile-issue-invite/index.ts
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20261002021200_subcontractor_space_messages.sql
covers: [PR-04, PR-09]
gaps: [GAP-059, NEW-provider-12, NEW-provider-31, NEW-provider-32, NEW-provider-36]
status: current
last_verified: 444becf
---

# Workers and portal access

These two workspace pages cover your own support workers and the portal logins around your clients. On
**My workers** you invite your staff, see whose NDIS Worker Screening is current and, in a PRTCAS space,
hand a worker's screening check to PRTCAS to record. On **My portals** you see who has a client, family or
worker login for your business, resend a worker's phone app invite, and suspend or reactivate a family
member's access.

Most care-provider subcontractors work in a [PRTCAS space](../_glossary.md#subcontractor-space): no
organisation of their own, with the workspace opened from the Provider Portal. Subcontractors approved
before that model may run a legacy workspace (an organisation of their own) and reach the same pages from
the sidebar. Each task says where the two differ.

What these pages don't do: everyone you add joins as a support worker, so to give someone owner or admin
access to your business, contact PRTCAS. A PRTCAS space has no payroll: you pay your workers outside
ProtectorCare. Client portal logins are set up by PRTCAS when it activates a client, not by you.

## Add a worker and get their screening recorded

### What it's for
Invite one of your own support workers to ProtectorCare, then hand their NDIS Worker Screening check to PRTCAS so they can be rostered.
Use the screening steps again whenever a worker's screening expires.

### Who can do this
- Owners and admins of your business, once PRTCAS has approved it. The invite service checks both when you click **Send invite** and refuses anyone else.
- In a PRTCAS space, only owners and admins can open **My workers**; anyone else is sent back to the Provider Portal. In a legacy workspace, company admins and managers can open it, but only an owner or admin of the business can add a worker: for anyone else **+ Add worker** is greyed out, or the invite is refused when they click **Send invite**.
- **Send screening to PRTCAS** is shown only in a PRTCAS space. In a legacy workspace the worker is an employee of your own organisation, and your organisation's own managers record their screening, so the page has no screening button.

### Before you start
- PRTCAS has approved your business, and it isn't suspended.
- You have the worker's email address. If it already belongs to a ProtectorCare login, the worker must accept your invitation before they join.
- In a PRTCAS space, you also need the worker's NDIS Worker Screening check number and its expiry date.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | **Provider Portal** → **Open my workspace** → **My workers** in the bar across the top |
| Owner or admin of a legacy workspace | Sidebar → **Human Resources** → **My workers** |

Page: `/provider-portal/workers`

### Steps
1. Open **My workers**. `→ /provider-portal/workers`
2. Click **+ Add worker**.
3. Type the worker's name in **Full name**.
4. Type their email address in **Email**.
5. Click **Send invite**.
6. Reload the page if the worker isn't in the list yet.
7. In a PRTCAS space, click **Send screening to PRTCAS** on the worker's row.
8. Type the check number in **NDISWSD check number**.
9. Choose the date in **Expiry date**.
10. Click **Send to PRTCAS**.

### What you see after
- "Invite sent — they complete onboarding and screening before their first shift" — a new email address gets a login straight away, with an email inviting the worker to set a password. An address that already has a login is left unchanged: an invitation with an accept link is queued to be emailed, and the worker joins your list once they accept.
- "Sent to PRTCAS to verify and record" — PRTCAS's managers get a "Worker screening to verify" notification with the check number and expiry date. Your list doesn't change until PRTCAS records the check.
- Once PRTCAS records a cleared check that hasn't expired, the **Screening** column shows the check number and the month it expires, the worker's **Status** shows **Current**, and the button goes. Until then the status is **Not recorded — cannot roster**, **Pending — cannot roster** or **Expired — cannot roster**, and you can't assign the worker to a visit.
- In a legacy workspace, the **Paying your workers:** line under the list links to **Timesheets** and **Pay runs** when those modules are switched on.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The invite was refused, and the screen doesn't say why. The usual causes: you aren't an owner or admin of the business, the business isn't approved or has been suspended, the email address isn't valid, or no login could be created or found for it. | Check the email address and try again. If it keeps happening, contact PRTCAS. |
| "Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in." | The address already has a login, so an invitation was recorded, but its email couldn't be queued. The banner appears only inside the back-office app, so someone whose login doesn't open it won't see it. | Add the worker again with the same email later. The same invitation is reused and the email is tried again. |
| "No workers yet. Invite your staff to onboard." | No active worker is linked to your business yet. Someone who already had a login appears only after accepting your invitation. | Click **+ Add worker**, or ask the worker to accept the invitation you sent. |
| `not_authorised` | PRTCAS didn't receive the screening check: the worker isn't one of yours, or you aren't an owner or admin of the space. | Reload **My workers** and try again from the worker's row. If it keeps happening, contact PRTCAS. |
| "Couldn't load this section. Please try again shortly." | The list of workers didn't load. | Reload the page after a few minutes. |

### Rules behind it
- Only an active owner or admin of the business can add workers, and only while the business is approved. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"Only the business owner can add workers"` ; `supabase/functions/invite-entity-worker/index.ts` · `"if (entity.onboarding_status !== "active")"`
- A business is suspended automatically when a required compliance document passes its expiry date, and a suspended business can't add workers. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Auto-suspend any active entity with a required, expiring doc now past expiry."`
- A new email address gets a login at once. An existing login is never changed until its owner accepts the invitation. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"A brand-new account (invited=true) was created"` ; `supabase/functions/invite-entity-worker/index.ts` · `"An EXISTING account is"`
- Adding the same email again reuses the pending invitation and retries its email. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"Re-inviting reuses the invitation id"`
- For an existing login, "Invite sent" means the invitation email was queued. The queue accepts it even when email delivery isn't set up, and the invite service doesn't check. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"emailQueued = res.ok && (res.data?.queued === true || res.data?.already_sent === true);"` ; `supabase/functions/send-transactional-email/index.ts` · `"Email queued but SES is not configured"`
- In a PRTCAS space, the worker is held by PRTCAS for your business only. Their login belongs to no organisation and has portal-only access, and they join as a support worker, never as an owner or admin. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"the login stays tenant-less with the portal-only 'provider'"` ; `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"VALUES (_entity_id, _user_id, 'provider_worker', true)"`
- In a legacy workspace, the worker becomes an employee of your own organisation. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee')"`
- The screening button is shown only in a PRTCAS space, and only for a worker whose screening isn't current. — *Source:* `src/pages/subcontractor/SubWorkers.tsx` · `"{w.screening !== "current" && <Button"`
- In a PRTCAS space, PRTCAS records the screening, not you: sending it only writes an audit entry and notifies PRTCAS's managers. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"record_screening_verification stays PRTCAS-staff only"` ; `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"perform public._notify_tenant_managers(w.tenant_id, 'Worker screening to verify',"`
- **Send to PRTCAS** stays greyed out until both boxes are filled in. — *Source:* `src/pages/subcontractor/SubWorkers.tsx` · `"disabled={!screen.check.trim() || !screen.expiry || submitScreening.isPending}"`
- The statuses: **Not recorded** means there is no screening record; **Pending** means a record exists but isn't cleared; **Expired** means it was cleared but is past its expiry date; **Current** means cleared and not expired. — *Source:* `src/hooks/use-subcontractor-workspace.ts` · `"if (!r.screening_state) return "none";"` ; `src/hooks/use-subcontractor-workspace.ts` · `"if (r.screening_state !== "cleared") return "pending";"` ; `src/hooks/use-subcontractor-workspace.ts` · `"return r.screening_expiry && r.screening_expiry < today ? "expired" : "current";"`
- Only workers whose screening is current can be picked when you book a visit. — *Source:* `src/pages/subcontractor/SubShifts.tsx` · `"disabled={w.screening !== "current"}"`
- You pay your workers yourself. A PRTCAS space has no payroll, timesheets or pay slips, and its workers are never paid through PRTCAS payroll. — *Source:* `docs/business-rules.md` · `"the subcontractor pays its workers outside the platform"` ; `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"a space's workers are never paid through PRTCAS payroll"`
- A worker with a login signs in to the worker app on their phone with their email and password, then chooses a PIN. — *Source:* `src/pages/mobile/Login.tsx` · `"worker_mobile_session_from_login"` ; `src/pages/mobile/Login.tsx` · `"navigate("/m/pin", { replace: true });"`
- The server's reason for refusing an invite doesn't reach the screen: the page shows the connection library's generic message instead. — *Source:* `src/lib/edge-function-error.ts` · `"supabase-js turns every non-2xx into a FunctionsHttpError"` ; `src/pages/subcontractor/SubWorkers.tsx` · `"if (error || msg) throw new Error(msg || error?.message || "Invite failed");"`

### Not available
> In a PRTCAS space, the parts of the worker app that don't apply to workers you pay yourself (leave, expenses, manual timesheets, pay slips, team chat and the knowledge base) are refused, and your workers see the raw code `not_available_in_subcontractor_space` instead of an explanation. Tell your workers to come to you about pay and leave. (GAP-059)

> For a worker who already has a login, "Invite sent" means only that the invitation email was queued, even when email delivery isn't set up, so the email may never arrive. In a PRTCAS space the worker has no other way to accept the invitation. If the worker gets nothing, contact PRTCAS. (NEW-provider-31)

> When an invite is refused, the screen shows a general message instead of the reason. (NEW-provider-32)

### Related
- [Resend a worker's phone app invite](#resend-a-workers-phone-app-invite)
- [Suspend or reactivate family portal access](#suspend-or-reactivate-family-portal-access)

### Help guide
```help-guide
id: provider-add-worker
version: 1
keywords: [add worker, invite worker, new worker, my workers, screening, worker screening, ndiswsd, send screening]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/workers
```

## Resend a worker's phone app invite

### What it's for
Send a worker a fresh link to set up the ProtectorCare worker app on their phone, when their earlier phone app invite hasn't been used yet.

### Who can do this
- In a PRTCAS space: owners and admins of the space. The invite service refuses anyone else, and refuses a worker who isn't yours.
- In a legacy workspace: company admins and managers of your organisation.

### Before you start
- The worker is listed on **My portals** as a **Worker** with the status **Invited**: they have no ProtectorCare login, and a phone app invite that is unused and less than 7 days old. Only those rows have the button.
- The worker's record has an email address.
- A worker listed as **Active** already has a login and doesn't need an invite: they sign in to the worker app with their email and password. Everyone you add on **My workers** has a login once they have joined.
- A worker with no login and no open phone app invite isn't listed on **My portals**, so this page can't send them a first invite.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | **Provider Portal** → **Open my workspace** → **My portals** in the bar across the top |
| Owner or admin of a legacy workspace | Sidebar → **Portals** → **My portals** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/portals` in your browser. |

Page: `/provider-portal/portals`

### Steps
1. Open **My portals**. `→ /provider-portal/portals`
2. Find the worker's row: **Worker** in the **Portal** column and **Invited** in the **Status** column.
3. Click **Invite to mobile** on that row. In a legacy workspace it may read **Mobile: Resend invite**.
4. If the message says email delivery isn't set up, click **Copy link** on it and send the link to the worker yourself.

### What you see after
- "Invite emailed to {email}" — a new setup link was made and queued to be emailed to the worker. It opens the worker app's setup on their phone and works for 7 days. The message also has **Copy link** if you want to pass the link on yourself.
- "Invite created for {email}, but email delivery isn't set up yet. Copy the setup link and send it to them yourself." — the link exists, but no email will go out. Click **Copy link** while the message is showing (15 seconds), then send the link to the worker.
- "Setup link copied" — the link is on your clipboard.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Add an email to this employee first" | The worker's record has no email address, so nothing was sent. | In a PRTCAS space, ask PRTCAS to add the worker's email address. In a legacy workspace, add it to the worker's employee record. |
| "We couldn't send the invite. Please try again, or email hello@prtcas.com.au if this keeps happening." | The invite was refused or failed, and the screen doesn't say why. For example, you aren't an owner or admin of the space, or the worker isn't one of yours. | Try again. If it keeps happening, email the address in the message. |
| "Couldn't copy — select the link from the console instead" | Your browser didn't let ProtectorCare copy the link. | Click the button on the worker's row again to make a new link, then try **Copy link** again. |

### Rules behind it
- The button is shown only for a worker who has no login and an unused, unexpired invite. — *Source:* `src/pages/subcontractor/SubPortals.tsx` · `"worker: w.user_id ? undefined : { id: w.employee_id, email: w.email },"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"i.used_at is null and i.expires_at > now()"`
- Worker rows list only workers who have a login or an open invite. A worker who set up the app with a PIN and has no login drops off the list once their invite is used. — *Source:* `src/pages/subcontractor/SubPortals.tsx` · `"filter((w) => w.user_id || w.invite_pending)"`
- For a worker, **Active** means a login is linked to their record, not that they have used the app yet. A worker you add with a new email address gets a login straight away. — *Source:* `src/pages/subcontractor/SubPortals.tsx` · `"status: w.user_id ? { label: "Active", tone: "accent" } : { label: "Invited", tone: "outline" },"`
- In a PRTCAS space, only an active owner or admin of that business can invite its workers. In a legacy workspace, the person sending needs a manager or admin role in the worker's organisation. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"BR-1 space worker: only an active owner/admin of THAT subcontractor"` ; `supabase/functions/worker-mobile-issue-invite/index.ts` · `"if (!isStaff) return json({ error: 'Manager or admin role required' }, 403)"`
- Each click makes a new invite, and an invite lasts 7 days. — *Source:* `supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql` · `"expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),"`
- The email goes out only when email delivery is set up for ProtectorCare. Otherwise you are handed the link to pass on. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"Outbound email only leaves the queue once SES credentials exist"` ; `src/components/employees/WorkerMobileInviteButton.tsx` · `"if (r?.delivery_configured === false || r?.email_queued === false) {"`
- The server's reason for a refusal doesn't reach the screen, so every refusal shows the same "We couldn't send the invite" message. — *Source:* `src/lib/edge-function-error.ts` · `"supabase-js turns every non-2xx into a FunctionsHttpError"` ; `src/components/employees/WorkerMobileInviteButton.tsx` · `"const rawMsg = ((res as any)?.error || error?.message || "").toString();"`

### Not available
> When a phone app invite is refused, the screen shows the same general message whatever the reason. (NEW-provider-32)

### Related
- [Add a worker and get their screening recorded](#add-a-worker-and-get-their-screening-recorded)
- [Suspend or reactivate family portal access](#suspend-or-reactivate-family-portal-access)

### Help guide
```help-guide
id: provider-worker-mobile-invite
version: 1
keywords: [invite to mobile, phone app, mobile invite, resend invite, phone app invite, worker app invite, mobile app, setup link, copy link]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/portals
```

## Suspend or reactivate family portal access

### What it's for
Stop a family member's access to the family portal for one of your clients, or switch it back on.
The same page shows which of your clients have a portal login of their own.

### Who can do this
- In a PRTCAS space: owners and admins of the space.
- In a legacy workspace: owners and admins of the business, and company admins and managers of your organisation.
- Only for family members of clients who are active with your business: in a PRTCAS space, clients PRTCAS has allocated to you; in a legacy workspace, active clients in your workspace. The server checks this again when you click.

### Before you start
- Only **Active** family rows have **Suspend**, and only **Suspended** rows have **Reactivate**. **Invited** rows (approved, but they haven't signed in yet) have neither.
- A family member whose request is still waiting for approval is listed as **Suspended** too. **Reactivate** doesn't approve a request. In a PRTCAS space, approve it under **Family access requests** on the **Provider Portal** instead; in a legacy workspace, ask PRTCAS to approve it.
- You can't invite or suspend a client here. Client portal logins belong to PRTCAS, which sends the invite when it activates a client.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | **Provider Portal** → **Open my workspace** → **My portals** in the bar across the top |
| Owner or admin of a legacy workspace | Sidebar → **Portals** → **My portals** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/portals` in your browser. |

Page: `/provider-portal/portals`

### Steps
1. Open **My portals**. `→ /provider-portal/portals`
2. Find the family member's row: **Family** in the **Portal** column. The **Access** column names the client who consented.
3. Click **Suspend** to stop their access, or **Reactivate** to switch it back on.

### What you see after
- "Suspended — family portal access stopped" — the family member can no longer open the family portal, on the web or on the phone. Their row shows **Suspended**.
- "Reactivated" — access is switched back on. An approved contact shows **Active**, or **Invited** if they have never signed in. A request still waiting for approval shows **Awaiting approval**, and has no access until it is approved.
- Nothing is sent to the family member or the client either way, and there is no confirmation step.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only your organisation’s owners and managers can do this." | The change was refused: you aren't an owner or admin, or the client is no longer active with your business (for example, their allocation ended or they were paused). | Reload the page. If the row has gone, that client is no longer yours to manage. |
| "Something went wrong — please try again." | The change failed for another reason. | Try again. If it keeps happening, contact PRTCAS. |
| "Couldn't load this section. Please try again shortly." | The list didn't load. | Reload the page after a few minutes. |
| "No portal users yet. Client and family invites go out when a client is activated." | You have no active clients yet, and none of your workers has a login or an open phone app invite. | Nothing to do until PRTCAS activates a client for you. |

### Rules behind it
- A family row's status is worked out in this order: access switched off shows **Suspended**; switched on but waiting for approval shows **Awaiting approval**; approved but never signed in shows **Invited**; anything else shows **Active**. A request waiting for approval is stored switched off, so it shows as **Suspended**. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"case when not coalesce(f.is_active, false) then 'suspended'"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"when f.approval_status = 'pending' then 'pending'"` ; `supabase/functions/family-verify/index.ts` · `"No token is issued while pending (is_active stays false,"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"v_em, v_nm, v_rel, false, 'pending'"`
- Owners and managers of a legacy workspace are taken from the Provider Portal straight to the workspace, so they never see the **Family access requests** card. PRTCAS's managers can approve any request for a participant PRTCAS holds. — *Source:* `src/pages/ProviderPortal.tsx` · `"if (tenant && roles.some((r) => r === "company_admin" || r === "manager")) return <Navigate to="/provider-portal/clients" replace />;"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id"`
- The buttons follow the status: **Invited** and **Awaiting approval** rows get none, **Suspended** rows get **Reactivate**, and other rows get **Suspend**. — *Source:* `src/pages/subcontractor/SubPortals.tsx` · `"familyId: f.status === "pending" || f.status === "invited" ? undefined : f.ref_id,"` ; `src/pages/subcontractor/SubPortals.tsx` · `"active: f.status !== "suspended","`
- **Suspend** and **Reactivate** only switch access off and on. They never approve or decline a request. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"update public.family_portal_users f set is_active = _active, updated_at = now()"`
- The family portal opens, on the web and on the phone, only for a contact that is switched on and approved. — *Source:* `supabase/functions/family-portal-data/index.ts` · `".eq("user_id", uid).eq("is_active", true)"` ; `supabase/functions/family-portal-data/index.ts` · `".is("revoked_at", null).eq("approval_status", "approved")"` ; `supabase/migrations/20261019120100_mportal_designated_coordinator.sql` · `"where fu.user_id = v_uid and coalesce(fu.is_active, true) and fu.revoked_at is null"` ; `supabase/migrations/20261019120100_mportal_designated_coordinator.sql` · `"and fu.client_id is not null and coalesce(fu.approval_status, 'approved') = 'approved'"`
- Only family members of clients who are active with your business are listed or can be changed. In a PRTCAS space those are the clients with an active allocation to you. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"join public.clients m on m.id = cp.client_id and m.deleted_at is null and m.status = 'active'"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"join ndis.provider_allocations pa on pa.provider_id = b.provider_id and pa.status = 'active'"`
- In a PRTCAS space only its owners and admins can make the change. In a legacy workspace, owners and admins of the business and the organisation's company admins and managers can. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"b.own_tenant_id is null and b.space_activated_at is not null"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"or (b.own_tenant_id = public.get_user_tenant_id(auth.uid())"`
- The change is made as soon as you click. — *Source:* `src/pages/subcontractor/SubPortals.tsx` · `"onClick={() => setFamily.mutate({ id: r.familyId!, active: !r.active })}"`
- A client row shows **No access** until the client has a login, **Invited** until they first sign in, and **Active** after that. Client logins belong to the participant PRTCAS holds. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"case when mine.puser is null then 'none'"` ; `src/pages/subcontractor/SubPortals.tsx` · `"Client and family portal accounts belong to the participant PRTCAS holds"`

### Not available
> A family member's request that is still waiting for approval is shown as **Suspended**, although nobody suspended it. (NEW-provider-36)

### Related
- Guide `provider-family-request` (approve or decline a family member's waiting request)
- [Resend a worker's phone app invite](#resend-a-workers-phone-app-invite)

### Help guide
```help-guide
id: provider-family-portal-access
version: 1
keywords: [family access, family portal, suspend, reactivate, suspend family, portal access, my portals]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/portals
```
