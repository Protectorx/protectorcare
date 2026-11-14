---
title: Clients, contacts, consent and checklists
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
routes:
  - /client-management?tab=clients
  - /client-management?tab=contacts
  - /client-management?tab=consent
  - /client-management?tab=checklists
sources:
  - src/components/client-management/ClientsTab.tsx
  - src/components/client-management/AssignWorkerDialog.tsx
  - src/pages/ClientManagement.tsx
  - src/App.tsx
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/lib/segment-config.ts
  - src/lib/validation/client-schema.ts
  - src/lib/ndis-number.ts
  - src/lib/form-feedback.ts
  - src/lib/automations/client-onboard.ts
  - src/lib/migrate-mutation.ts
  - src/components/ConfirmActionDialog.tsx
  - src/components/schedule/ShiftFormDialog.tsx
  - src/pages/Portals.tsx
  - src/lib/portal-users.ts
  - src/pages/DataRecycle.tsx
  - src/lib/edge-function-error.ts
  - supabase/functions/portal-invite/index.ts
  - src/hooks/use-print-document.ts
  - supabase/functions/print-document/index.ts
  - src/components/client-management/CarePlanUpload.tsx
  - src/components/client-management/ClientContactsTab.tsx
  - src/components/client-management/ConsentTab.tsx
  - src/lib/consent.ts
  - src/components/compliance/ComplianceChecklistManager.tsx
  - src/components/compliance/ShiftCompletionWizard.tsx
  - src/components/schedule/ScheduleView.tsx
  - src/pages/WorkerPortal.tsx
  - src/pages/mobile/CompleteShift.tsx
  - supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260808140000_no_unknown_plan_management.sql
  - supabase/migrations/20260630000100_client_portal_login.sql
  - supabase/migrations/20261002020400_portal_access_suspend_remove.sql
  - supabase/migrations/20260723080000_worker_clinical_client_scope.sql
  - supabase/migrations/20260816100000_phase3_consent_to_share.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [CLIENT-01, CLIENT-02, CLIENT-03, CLIENT-04]
gaps: [GAP-016, GAP-034, NEW-staff-admin-operations-21, NEW-staff-admin-operations-22, NEW-staff-admin-operations-23, NEW-staff-admin-operations-24, NEW-staff-admin-operations-25, NEW-staff-admin-operations-27, NEW-staff-admin-operations-28, NEW-staff-admin-operations-29, NEW-staff-admin-operations-201]
status: current
last_verified: 444becf
---

# Clients, contacts, consent and checklists

The **Clients** tab of Client Management is your list of participants (NDIS) and care recipients (aged
care). From it you create a client, edit their details, mark them inactive, delete them, invite them to
the client portal, link their regular workers and print their profile. Three tabs in the **Admin &
Billing** group of the same page hold related records: **Contacts** (family and guardian contacts),
**Consent** (what each person has agreed may be shared) and **Checklists** (the checklist completed at
the end of a shift).

Each client row has a row of icons under **Actions**, in this order: a person-plus icon (assign
workers), **Coordinators**, **Claims & plan reviews**, a key (client portal), a printer, a pencil (edit)
and a bin (delete). The list shows NDIS and aged-care clients together. It holds the 50 clients added
most recently, and its search box looks only through those 50. While you work on the Clients tab, the
**Coordinating** bar above it records support-coordination time (see
[Log coordination time and calls for a participant](client-management-tour.md#log-coordination-time-and-calls-for-a-participant)).

> Not available: Managers have no sidebar link to Client Management. They open it with Ctrl+K (Cmd+K on
> a Mac) under **Navigation**, or from a help guide's Take me there link. (GAP-016)

> Not available: The Clients tab lists only the 50 clients added most recently, and its search looks only
> through those 50. An older client can't be found, edited, invited or given workers from this tab.
> (NEW-staff-admin-operations-22)

> Not available: The Clients tab, the **Contacts** and **Documents** tabs and the Schedule's shift form
> (**Add Shift**) share one saved list of clients for 30 seconds, although each needs different details.
> Within 30 seconds of opening **Contacts**, **Documents** or the shift form, the Clients tab can show
> your clients with their names only: no status, email, phone or masked number. Within 30 seconds of
> opening the Clients tab, the shift form offers only clients from the 50 added most recently. If a list
> looks wrong, reload the page. Before you edit a client, see the note under
> [Edit a client's details](#edit-a-clients-details). (NEW-staff-admin-operations-201)

## Create a client

### What it's for
Add a new participant or aged-care client to your organisation. A client record comes before care plans,
shifts, invoices and portal access.

### Who can do this
- Platform admins, company admins and managers: the page's route admits only these three roles.

### Before you start
- Choose the segment first, with the selector at the top right of Client Management: **National Disability** or **Aged Care**. The new client is filed under that segment, and it can't be changed later.
- Have the client's NDIS number (9 digits, starting with 43) or My Aged Care ID ready, if they have one.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Clients** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Clinical** → **Clients** |

Page: `/client-management?tab=clients` · Tab: **Clients** (`?tab=clients`)

### Steps
1. Open Client Management (see [Open Client Management](client-management-tour.md#open-client-management)). `→ /client-management`
2. At the top right, choose **National Disability** or **Aged Care**.
3. In the page menu, click **Clinical**, then **Clients**. `→ /client-management?tab=clients`
4. Click **New Client**.
5. Check the heading of the second section: **NDIS & Disability Details** for an NDIS client, **Aged Care Details** for an aged-care client. If it is the wrong one, close the form and click **New Client** again.
6. Type the client's name in **Name**.
7. Add what you have under **Basic Information**: **Company / Organisation**, **Email**, **Phone (e.g. 0412 345 678)**, **Address**, **City**, **State** and **Postcode**.
8. Type the **NDIS Number (9 digits, starts with 43)** without spaces or dashes (or the **My Aged Care ID** for an aged-care client) and the **Date of Birth**.
9. Add the **Primary Disability** (**Primary Condition / Diagnosis** for aged care) and choose a **Support Level (acuity)**: **Low**, **Medium**, **High** or **Complex**.
10. Tick **Complex / restrictive-practice** if the client needs behaviour-support oversight and enhanced reporting.
11. Add the contact details of the client's **Plan Manager** and **Support Coordinator** (**Care Manager** and **Care Partner** for aged care), if they have them.
12. Leave **Status** as **Active**, or choose **Prospect** for someone not yet receiving services, and add any **Notes**.
13. Click **Create**.

### What you see after
- A short *Client created* message appears, the form closes, and the client is at the top of the list.
- ProtectorCare adds a note to the client's record: "Initial assessment pending for {name}. Please complete intake assessment within 7 days." You see it on the **Notes** tab when you choose the client.
- The list shows only a masked form of the NDIS number or My Aged Care ID. Next, add the client's care plan on the **Care Plans** tab.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Name must be at least 2 characters" | The name is a single character. **Create** stays greyed out while **Name** is empty. | Type the client's full name. |
| "Name cannot contain < or > characters" | The name has a `<` or `>` in it. | Remove those characters. |
| "Please enter a valid email address" | The text in **Email** isn't an email address. | Correct it, or leave **Email** empty. |
| "Enter a valid Australian phone (e.g. 0412 345 678)" | The phone number isn't a 10-digit Australian mobile or landline number. | Type it as shown, for example with a leading 0, or leave it empty. |
| "Postcode must be 4 digits" | The postcode isn't 4 digits. | Type a 4-digit postcode, or leave it empty. |
| "NDIS number must be 9 digits starting with 43" | The NDIS number has the wrong number of digits, or doesn't start with 43. The box takes only 9 characters, so each space or dash leaves room for one digit fewer. | Type the 9 digits without spaces or dashes, checking them against the participant's NDIS plan. |
| "Date of birth must be a real past date" | The date of birth is in the future or before 1901. | Correct the date. |
| "Cannot contain < or > characters" | **Company / Organisation**, **Address**, **City**, the condition box or **Notes** has a `<` or `>` in it. | Remove those characters. |
| "Invalid email" | A plan manager or support coordinator email (care manager or care partner for aged care) isn't an email address. This message shows only in the pop-up, not under the box. | Correct the email in that contact section. |
| "Enter a valid Australian phone" | A plan manager or support coordinator phone number isn't an Australian number. This message shows only in the pop-up. | Correct the phone number in that contact section. |
| "We couldn't reach the server — check your connection and try again." | Your connection dropped before the client was saved. | Check your connection and click **Create** again. |

### Rules behind it
- Only platform admins, company admins and managers can open the page. — *Source:* `src/App.tsx` · `"<Route path="/client-management" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}>"`
- The client is filed under the segment the form was opened in. Editing never changes it. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"payload.segment = formSegment;"` ; `src/components/client-management/ClientsTab.tsx` · `"Set only on create; editing must"`
- The form takes its segment when the Clients tab first appears, and again each time the form is closed. So if you switch segment while the tab is open, the first form you open can still be set for the old segment. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"const [formSegment, setFormSegment] = useState<Segment>(viewSegment);"` ; `src/components/client-management/ClientsTab.tsx` · `"if (!o) { setEditId(null); setForm(emptyForm); setFormSegment(viewSegment); }"`
- Your browser checks the form before saving: a name of 2 to 120 characters, an Australian phone number, a 4-digit postcode and a real past date of birth. The **NDIS Number (9 digits, starts with 43)** box takes at most 9 characters. The check ignores spaces and dashes, but in that box they use up characters, so a number typed with them is cut short. — *Source:* `src/lib/validation/client-schema.ts` · `".min(2, "Name must be at least 2 characters")"` ; `src/components/client-management/ClientsTab.tsx` · `"inputMode="numeric" maxLength={9}"` ; `src/lib/validation/client-schema.ts` · `"Spaces/dashes are stripped before the check"`
- The database also refuses an NDIS number that isn't 9 digits starting with 43. It stores the NDIS number and the My Aged Care ID encrypted, and keeps no plain copy. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Invalid NDIS participant number: must be 9 digits starting with 43"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"-- no cleartext at rest"`
- A My Aged Care ID has no format check. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"aged_care_number: form.aged_care_number.trim() || null,"`
- The form doesn't ask how an NDIS plan is managed, so a new client is recorded as plan-managed. — *Source:* `supabase/migrations/20260808140000_no_unknown_plan_management.sql` · `"new.plan_management_type := 'plan_managed';"`
- Creating a client adds the assessment reminder note. Your organisation's first client also adds five starter checklists (see [Set up the checklist for completing a shift](#set-up-the-checklist-for-completing-a-shift)). — *Source:* `src/lib/automations/client-onboard.ts` · `"Initial assessment pending for"` ; `src/lib/automations/client-onboard.ts` · `"Seed default compliance checklist templates — ONCE PER TENANT."`

### Not available
> If you switch between **National Disability** and **Aged Care** while the Clients tab is open, the next **New Client** form can still be set for the segment you were in before, and it saves the client under that segment. Check the section heading before you click **Create** (step 5). (NEW-staff-admin-operations-23)

### Related
- Guide `create-client` (the in-app guide for this task; it doesn't yet tell you to choose the segment first)
- [Switch between NDIS and Aged Care](client-management-tour.md#switch-between-ndis-and-aged-care)
- [Edit a client's details](#edit-a-clients-details)
- Guide `create-shift`

## Edit a client's details

### What it's for
Change a client's contact details, identifiers, support level, contacts or notes. Use it whenever a
client's details change.

### Who can do this
- Platform admins, company admins and managers: the page's route admits only these three roles.

### Before you start
- Find the client in the list. The list shows the 50 clients added most recently, and search looks only through those 50 (by name, organisation or the masked number).

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Clients** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Clinical** → **Clients** |

Page: `/client-management?tab=clients` · Tab: **Clients** (`?tab=clients`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Clinical**, then **Clients**. `→ /client-management?tab=clients`
3. Click the pencil icon on the client's row. The **Edit Client** form opens with their details filled in.
4. Change the details you need.
5. Click **Update**.

### What you see after
- A short *Client updated* message appears and the form closes.
- The client keeps their segment, whichever segment the page is showing.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This is a Protector & Care participant you're engaged to deliver for." | You hovered over a greyed-out pencil. The client is a Protector & Care participant your organisation delivers for, and their record is read-only here. | You can still roster shifts and log notes for them. Ask Protector & Care to change their details. |
| "NDIS number must be 9 digits starting with 43" | The NDIS number in the form isn't valid. Older records can hold a number that no longer passes the check. | Correct the number from the participant's NDIS plan, then click **Update**. |

The other checks are the same as when you create a client (see [Create a client](#create-a-client)).

### Rules behind it
- Opening the form reads the client's full NDIS number or My Aged Care ID. Only platform admins, company admins and managers get it, and every read is written to the audit log. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"public.has_role(_uid, 'manager'::app_role)"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"-- Log the PII access before returning plaintext."`
- A record being edited keeps its own segment. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"setFormSegment(segmentOf(c));"`
- Emptying the NDIS number or My Aged Care ID box doesn't remove a number already on file: an empty box saves nothing over it. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"An empty string must stay null so the trigger no-ops instead of wiping"`
- A client linked to a Protector & Care participant can't be edited here. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"const isMirror = !!c.source_participant_id;"`
- The Clients tab asks for the 50 most recently added clients. — *Source:* `src/components/client-management/ClientsTab.tsx` · `".order("created_at", { ascending: false })"` ; `src/components/client-management/ClientsTab.tsx` · `".limit(50);"`
- The form takes the client's details from the row in the list; only the NDIS number and My Aged Care ID are read fresh. **Update** saves the boxes as they are, so an empty box empties that detail (the two numbers excepted). The **Contacts** and **Documents** tabs and the Schedule's shift form keep their client lists under the same name as this tab, with names only, for 30 seconds. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"email: c.email || "","` ; `src/components/client-management/ClientsTab.tsx` · `"email: v.email || null,"` ; `src/components/client-management/ClientContactsTab.tsx` · `"queryKey: ["clients", tenantId],"` ; `src/App.tsx` · `"staleTime: 30_000,"`

### Not available
> Within 30 seconds of opening the **Contacts** or **Documents** tab or the Schedule's shift form (**Add Shift**), the Clients tab can show your clients with their names only. The pencil then opens **Edit Client** with only the name and the NDIS number or My Aged Care ID filled in, and **Status** blank. **Update** would save the empty boxes over the client's record: their organisation, contact details, date of birth, condition, support level, notes, and plan manager and support coordinator details. If the form opens like that, close it without saving, reload the page and open it again. (NEW-staff-admin-operations-201)

### Related
- Guide `create-client` (its last note covers editing)
- [Mark a client inactive](#mark-a-client-inactive)

## Mark a client inactive

### What it's for
Show that a client no longer receives services, while keeping them in your client list. Set them back
to Active the same way if they return.

### Who can do this
- Platform admins, company admins and managers: the page's route admits only these three roles.

### Before you start
- Cancel the client's future shifts on the Schedule if they have stopped services. Inactive doesn't cancel or block shifts.
- If the client has a portal login they should stop using, suspend or remove it first on the Portals page (**Client portal** tab → **Suspend** or **Remove**). Inactive doesn't end the login, and once the client is inactive the Portals page no longer offers those buttons for them.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Clients** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Clinical** → **Clients** |

Page: `/client-management?tab=clients` · Tab: **Clients** (`?tab=clients`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Clinical**, then **Clients**. `→ /client-management?tab=clients`
3. Click the pencil icon on the client's row.
4. Under **Status**, choose **Inactive**.
5. Click **Update**.

### What you see after
- A short *Client updated* message appears, and the client's status in the list reads *inactive*.
- The client stays in the list and can still be chosen for a shift on the Schedule.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This is a Protector & Care participant you're engaged to deliver for." | You hovered over a greyed-out pencil. The client is a Protector & Care participant, and Protector & Care manages their record. | Ask Protector & Care. Their record is removed automatically when the engagement ends. |

### Rules behind it
- A client's status is Active, Inactive or Prospect. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"<SelectItem value="inactive">Inactive</SelectItem>"`
- The Schedule's shift form asks for every client that isn't deleted, whatever their status. For 30 seconds after you open the Clients tab, it reuses that tab's list of the 50 most recent clients instead (see the notes at the top of this page). — *Source:* `src/components/schedule/ShiftFormDialog.tsx` · `"supabase.from("clients").select("id, name, segment").order("name")"`
- A client portal login reads its own client record without any check on status, while the Portals page shows any client who isn't Active as Suspended and offers **Suspend** and **Remove** only for an Active one. — *Source:* `supabase/migrations/20260630000100_client_portal_login.sql` · `"FOR SELECT TO authenticated USING (user_id = auth.uid());"` ; `src/lib/portal-users.ts` · `"(c.status && c.status !== "active") || suspendedHere ? "Suspended""` ; `src/pages/Portals.tsx` · `"if (row.status === "Active" && isManager && !isReadOnly) return <AccessActions kind="client_portal" row={row} actions={["suspend", "remove"]} />;"`

### Not available
> Marking a client inactive doesn't end their client portal login. On the **Client portal** tab of the Portals page they are then listed as **Suspended**, with no **Suspend** or **Remove** button, although their login still works. To change their portal access, set them back to **Active** first. (NEW-staff-admin-operations-25)

### Related
- Guide `remove-client` (the in-app guide for marking inactive or deleting; its note about deleting is wrong, see [Delete a client](#delete-a-client))
- [Delete a client](#delete-a-client)
- Guide `cancel-shift`

## Delete a client

### What it's for
Remove a client record that should not be in your list at all, for example a duplicate. Most of the
time, mark the client Inactive instead.

### Who can do this
- Company admins and platform admins. Managers see the bin icon greyed out.

### Before you start
- Cancel or move the client's future shifts on the Schedule. Deleting a client doesn't cancel them.
- If the client has a portal login, remove it first on the Portals page: **Client portal** tab → **Remove** → **Remove access**. Once the client is deleted, the Portals page can no longer change their access. The **Remove** button shows only for an Active client, so set an inactive client back to **Active** first.
- A deleted client can't be restored from any screen in ProtectorCare.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Clients** |

Page: `/client-management?tab=clients` · Tab: **Clients** (`?tab=clients`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Clinical**, then **Clients**. `→ /client-management?tab=clients`
3. Click the bin icon (**Delete client**) on the client's row.
4. Read the warning, then click **Delete client**. Click **Cancel** to keep the client.

### What you see after
- "Client deleted" — the client disappears from the list and from every other list of clients for your staff.
- The record and its history are kept in the database (a soft delete). The Data Recycle Bin doesn't list clients, so to get a deleted client back, contact ProtectorCare support.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Client deletion is reserved for the workspace owner or company admin. Archive the client instead, or contact your account owner." | You hovered over the greyed-out bin. You're a manager, so you can't delete clients. | Mark the client Inactive instead, or ask a company admin. |
| "This Protector & Care participant can't be deleted here — they're removed automatically if the engagement ends." | The client is a Protector & Care participant your organisation delivers for. | Nothing to do: the record goes when the engagement ends. |

### Rules behind it
- Only company admins and platform admins get a working bin icon. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"const canDelete = hasRole("platform_admin") || hasRole("company_admin");"`
- Deleting only stamps the record with the time it was deleted. Nothing else changes, so shifts already rostered for the client stay on the Schedule. — *Source:* `src/lib/migrate-mutation.ts` · `"{ deleted_at: new Date().toISOString() }"`
- Staff can't see a deleted client anywhere, because the database hides deleted records from them. — *Source:* `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` · `"USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND deleted_at IS NULL);"`
- The Data Recycle Bin restores contacts, deals, partners, products, sales orders, invoices, projects, employees, events, campaigns, blog posts, articles and courses, but not clients. — *Source:* `src/pages/DataRecycle.tsx` · `"{ table: "crm_contacts", label: "Contact", nameCol: "name" },"`
- The Portals page can suspend or remove portal access only for a client who isn't deleted, and a client's portal login reads their own record whether or not it is deleted. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"where c.id = _subject_id and c.tenant_id = v_tenant and c.deleted_at is null;"` ; `supabase/migrations/20260630000100_client_portal_login.sql` · `"FOR SELECT TO authenticated USING (user_id = auth.uid());"`

### Not available
> The confirmation says the client "is removed from every roster, claim picker and portal" and that "restoring them needs an administrator". Neither is true: shifts already rostered stay on the Schedule, the client's portal login can still read their record, and no screen can restore a deleted client. Do the steps under Before you start first. The in-app guide for deleting a client repeats the same two claims. (NEW-staff-admin-operations-24)

### Related
- Guide `remove-client` (the in-app guide for marking inactive or deleting; its note about deleting repeats the claims above)
- [Mark a client inactive](#mark-a-client-inactive)
- Guide `cancel-shift`

## Invite a client to the client portal

### What it's for
Send a client an invitation to set a password and sign in to the client portal. The key icon on their
row in the client list sends it.

### Who can do this
- Platform admins, company admins and managers. The invite service checks the role again, and checks
  that the client belongs to your organisation.

### Before you start
- The client has an email address on their record. Without one, the key icon is greyed out and shows **Add an email to this client first**.
- Use the client's own email address. If it already belongs to a ProtectorCare login, that login is linked to the client and given client portal access.
- Protector & Care participants (marked **Protector & Care participant** in the list) can't be invited from here.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Clients** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Clinical** → **Clients** |

Page: `/client-management?tab=clients` · Tab: **Clients** (`?tab=clients`)

### Steps
1. Open Client Management: company admins click **Client Management** under **Care Operations** in the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**. `→ /client-management`
2. In the page menu, click **Clinical**, then **Clients**. `→ /client-management?tab=clients`
3. Find the client's row. If its key icon is greyed out, hover over it to see why.
4. Click the key icon (**Invite client to the portal**) on the client's row.

### What you see after
- "Portal invite sent — the client will get an email to set a password" — the key icon turns green, and hovering over it shows **Client portal login enabled**.
- To suspend or remove the client's portal access later, use the **Client portal** tab on the Portals page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Add an email to this client first" | You hovered over a greyed-out key icon. The client has no email address on their record. | Click the pencil, fill in **Email**, click **Update**, then click the key icon. |
| "Protector & Care manages this participant's portal access" | You hovered over a greyed-out key icon. The client is a Protector & Care participant your organisation delivers for. | Ask Protector & Care if the participant needs portal access. |
| "Supabase Auth could not invite {email}: {reason}" | The sign-in service couldn't create the invitation. The reason follows the colon. | Check the email address on the client's record and try again. If it keeps failing, contact ProtectorCare support. |
| "Could not invite or locate an account for {email}" | No invitation could be created, and no existing login has that email address. | Check the email address and try again. If it keeps failing, contact ProtectorCare support. |
| "{email} belongs to an auditor login. Auditor logins stay read-only and can't be given portal access — use a different email address." | The email address belongs to an external auditor's login. Nothing was changed. | Use a different email address for the client. |

### Rules behind it
- Only platform admins, company admins and managers can send an invite, and only for a client in their own organisation who has an email address. — *Source:* `supabase/functions/portal-invite/index.ts` · `"const STAFF_ROLES = ["manager", "company_admin", "platform_admin"];"` ; `supabase/functions/portal-invite/index.ts` · `"if (!rec || rec.tenant_id !== callerTenant) return json(404, { error: "Record not found" });"` ; `supabase/functions/portal-invite/index.ts` · `"if (!rec.email) return json(400, { error: "Record has no email" });"`
- The link in the invitation leads to ProtectorCare's set-password page. — *Source:* `supabase/functions/portal-invite/index.ts` · `"+ "/reset-password";"`
- When the email address already has a login, the invite links that login instead of sending a new invitation. — *Source:* `supabase/functions/portal-invite/index.ts` · `"Invite failed (usually: email already registered)."`
- The client's login isn't added to your organisation's workspace, so it can't open your back office. It can read the client's own record, shifts and care plans. — *Source:* `supabase/functions/portal-invite/index.ts` · `"Do NOT set profiles.tenant_id for portal users."` ; `supabase/migrations/20260630000100_client_portal_login.sql` · `"-- Client self-read: only their own record / shifts / care plans."`
- Removing access on the Portals page unlinks the login, so the key icon can invite the client again. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"update public.clients set user_id = null, portal_access_removed_at = now(), updated_at = now() where id = v_cli.id;"` ; `supabase/functions/portal-invite/index.ts` · `"A client whose portal access was removed (Portals → Remove) is linked again only by a new invite."`
- While one invite is being sent, every key icon in the list is greyed out. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"disabled={isMirror || !c.email || invite.isPending}"`

### Not available
> If the email address already belonged to a ProtectorCare login, no new email is sent, although the message says one is. That login is linked to the client, so the client signs in with their existing password. (NEW-staff-admin-operations-27)

### Related
- Guide `create-client`
- [Edit a client's details](#edit-a-clients-details)
- [Delete a client](#delete-a-client)

### Help guide
```help-guide
id: invite-client-portal
version: 1
keywords: [client portal, invite client, login for client, portal invite, client login, participant portal, portal access, set password]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=clients
```

## Assign preferred workers to a client

### What it's for
Link the workers who regularly support a client to the client's record. Assigned workers can open the
client's clinical records, and shifts generated from an uploaded care plan go to them in turn.

### Who can do this
- Platform admins, company admins and managers: the page's route admits only these three roles.

### Before you start
- The worker has an active employee record. **Select worker** lists only active employees who aren't already assigned to this client.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Clients** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Clinical** → **Clients** |

Page: `/client-management?tab=clients` · Tab: **Clients** (`?tab=clients`)

### Steps
1. Open Client Management: company admins click **Client Management** under **Care Operations** in the sidebar; managers press Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**. `→ /client-management`
2. In the page menu, click **Clinical**, then **Clients**. `→ /client-management?tab=clients`
3. On the client's row, click the person-plus icon, the first icon under **Actions**.
4. In **Assign Workers**, open **Select worker** and choose the worker.
5. Click **Assign**.
6. To take a worker off the client, click the cross next to their name under **Current Workers**.

### What you see after
- "Worker assigned" — the worker is listed under **Current Workers**, and in the client list's **Workers** column on a wide screen.
- "Worker removed" — the worker leaves **Current Workers** and is offered in **Select worker** again, but assigning them a second time fails (see below).
- Assigning a worker doesn't roster them. Roster their shifts on the Schedule.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No active workers on file — add one under Employees first." | Your organisation has no active employee records. | Add the worker as an employee on the HR page first. |
| "Every active worker is already assigned to this client." | Everyone you could choose is already listed under **Current Workers**. | Nothing to do, or add another employee first. |
| "Choose a worker from the list first." | **Assign** stays greyed out until you choose someone. | Choose a worker in **Select worker**. |
| "duplicate key value violates unique constraint {name}" | The worker was assigned to this client before and later removed. The old link is still stored, so ProtectorCare can't add a new one. | Contact ProtectorCare support to restore the link. |

### Rules behind it
- **Select worker** offers active employees who aren't currently assigned to the client. — *Source:* `src/components/client-management/AssignWorkerDialog.tsx` · `"const availableEmployees = employees.filter((e: any) => !assignedIds.includes(e.id));"` ; `src/components/client-management/AssignWorkerDialog.tsx` · `".eq("is_active", true)"`
- Removing a worker doesn't delete the link. It marks it inactive, and a worker can be linked to a client only once, so a removed worker can't be assigned again. — *Source:* `src/components/client-management/AssignWorkerDialog.tsx` · `"updateMutation("client_assignments", assignmentId, { is_active: false }"` ; `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` · `"UNIQUE(client_id, employee_id)"`
- A worker can read and record medication, service and incident records only for clients they are assigned to or rostered with. — *Source:* `supabase/migrations/20260723080000_worker_clinical_client_scope.sql` · `"Clinical continuity: a worker sees/writes clinical records only for clients they have a"` ; `supabase/migrations/20260723080000_worker_clinical_client_scope.sql` · `"ARRAY['emar_records','service_records','incidents']"`
- When an uploaded care plan goes live, the shifts it generates are shared among the client's assigned workers in turn. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"workerRotation[index % workerRotation.length]"`
- Anyone in your organisation who can open the page can assign workers. — *Source:* `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` · `"CREATE POLICY "client_assignments_insert" ON public.client_assignments FOR INSERT TO authenticated"`

### Not available
> The person-plus icon has no label or tooltip, so hovering over it shows nothing. It is the first icon under **Actions** on each client row. (GAP-034)

> A worker you removed from a client can't be assigned to that client again: **Assign** fails with "duplicate key value violates unique constraint {name}". Contact ProtectorCare support to restore the link. (NEW-staff-admin-operations-21)

### Related
- Guide `create-shift`
- Guide `add-employee`
- [Create a client](#create-a-client)

### Help guide
```help-guide
id: assign-workers-to-client
version: 1
keywords: [assign worker, preferred worker, care team, assign workers, client workers, regular worker, remove worker, carer]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=clients
```

## Print a client's profile

### What it's for
Print a summary of a client's record: personal details, contact details, contacts and care plans. Use
it for a paper file or a handover.

### Who can do this
- Anyone who can open Client Management. The print service checks only that you're signed in and that
  the client belongs to your organisation.

### Before you start
- Allow pop-ups from ProtectorCare in your browser. The profile opens in a new browser tab.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Clients** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Clinical** → **Clients** |

Page: `/client-management?tab=clients` · Tab: **Clients** (`?tab=clients`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Clinical**, then **Clients**. `→ /client-management?tab=clients`
3. Click the printer icon (**Print client profile (signed copy, logs to print_jobs)**) on the client's row.
4. In the browser's print window, choose a printer, or save the page as a PDF.

### What you see after
- A new browser tab opens with the heading "Client Profile — {name}" and the sections **Personal Details**, **Contact & Location**, **Emergency Contacts** and **Care Plans**, then the print window opens.
- The printout shows the full NDIS number and My Aged Care ID, not the masked ones. **Emergency Contacts** lists every contact from the **Contacts** tab, with a tick against emergency contacts.
- The print is recorded against your login.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pop-up blocked — allow pop-ups for this site to print." | Your browser stopped the new tab from opening. | Allow pop-ups for ProtectorCare, then click the printer icon again. |
| "Print failed" | The profile couldn't be produced. The reason is shown underneath, sometimes as a code such as `internal_error`. | Try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- Printing has no role check beyond being signed in, and every lookup is limited to your organisation. — *Source:* `supabase/functions/print-document/index.ts` · `"No admin-role gate — print"` ; `supabase/functions/print-document/index.ts` · `"Tenant scope: every fetch carries .eq("tenant_id", profile.tenant_id)."`
- The identifiers are decrypted for the printout. — *Source:* `supabase/functions/print-document/index.ts` · `"ndis_number / aged_care_number decrypted at render"`
- The profile includes every contact recorded for the client. — *Source:* `supabase/functions/print-document/index.ts` · `"client_contacts(*)"`
- Every print is logged with who printed which document. — *Source:* `supabase/functions/print-document/index.ts` · `"await db.from("print_jobs").insert({"`

### Related
- [Add, edit or remove a client's contacts](#add-edit-or-remove-a-clients-contacts)

## Add, edit or remove a client's contacts

### What it's for
Keep the names and numbers of a client's family members, guardians and other contacts, and flag the
primary and emergency contacts.

### Who can do this
- Platform admins, company admins and managers: the page's route admits only these three roles.

### Before you start
- The client is already in your client list. **Select client** lists only clients that aren't deleted.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Admin & Billing** → **Contacts** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Admin & Billing** → **Contacts** |

Page: `/client-management?tab=contacts` · Tab: **Contacts** (`?tab=contacts`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Admin & Billing**, then **Contacts**. `→ /client-management?tab=contacts`
3. Click **Add Contact**.
4. Choose the client in **Select client**.
5. Type the **Contact Name**, and add the **Relationship (e.g. Mother, Guardian)**, **Phone (e.g. 0412 345 678)** and **Email** if you have them.
6. Tick **Primary Contact** or **Emergency Contact** if either applies, and add any **Notes**.
7. Click **Add Contact**.
8. To change a contact, click the pencil on its row, make the change and click **Update**.
9. To remove a contact, click the bin on its row.

### What you see after
- A short *Contact added* (or *Contact updated*) message appears, and the contact is in the list with **Primary** or **Emergency** under **Flags** if you ticked them.
- The bin removes the contact straight away, with no question first, and a short *Contact removed* message appears. It can't be undone.
- A contact of a client who has since been deleted stays in the list, with the client shown as *Unknown*.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{field} is required" | No client is chosen, or **Contact Name** is empty. | Choose the client and type the contact's name. |
| "{field} must be at least {n} characters" | The contact's name is a single character. | Type the full name. |
| "Enter a valid Australian phone number (e.g. 0412 345 678)" | The phone number isn't an Australian number. | Correct it, or leave it empty. |
| "Enter a valid email address" | The email isn't an email address. | Correct it, or leave it empty. |
| "Please fix the {n} highlighted fields" | More than one box has a problem. Each shows its own message underneath. | Fix each highlighted box, then click **Add Contact** again. |

### Rules behind it
- A contact is a record only. Adding one doesn't give the person a family portal login. — *Source:* `src/components/client-management/ClientContactsTab.tsx` · `"await insertMutation("client_contacts", payload);"`
- The contact's name needs at least 2 characters; the phone and email are optional but must be valid. — *Source:* `src/components/client-management/ClientContactsTab.tsx` · `"name: { required: true, label: "Contact name", minLength: 2 },"`
- Removing a contact deletes it permanently. — *Source:* `src/components/client-management/ClientContactsTab.tsx` · `"await migrateMutation("client_contacts", "delete", {}, { id: id });"`
- Search looks at the client, name, relationship, phone and email. — *Source:* `src/components/client-management/ClientContactsTab.tsx` · `"[getClientName(c.client_id), c.name, c.relationship, c.phone, c.email]"`
- Contacts appear on the printed client profile. — *Source:* `supabase/functions/print-document/index.ts` · `"client_contacts(*)"`

### Related
- [Print a client's profile](#print-a-clients-profile)
- [Record a client's consent to share information](#record-a-clients-consent-to-share-information)

## Record a client's consent to share information

### What it's for
Record what a person has agreed may be shared, with whom and why. The record is evidence: it can't be
edited or deleted afterwards, only withdrawn.

### Who can do this
- Platform admins, company admins and managers, the roles that can open Client Management. When you
  click **Record**, the server checks only that the client belongs to your organisation, not your role.

### Before you start
- Have the evidence ready (a signed form, a portal record or a note of what was said), so you can fill in **How captured** and **Evidence ref**.
- Know which categories of information the person agreed to. Only the categories you tick are covered.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Admin & Billing** → **Consent** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Admin & Billing** → **Consent** |

Page: `/client-management?tab=consent` · Tab: **Consent** (`?tab=consent`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Admin & Billing**, then **Consent**. `→ /client-management?tab=consent`
3. Click **Record consent**.
4. In **Person**, choose the client.
5. In **What they are consenting to**, choose the kind of consent, for example **Share my information**.
6. Under **Which information**, tick each category the person agreed to.
7. In **Shared with**, choose who may receive the information, and type **Their name (optional)**.
8. Fill in **Purpose**, and if they apply, **Expires (optional)**, **How captured** and **Evidence ref**.
9. Read the summary sentence that appears above the buttons, then click **Record**.

### What you see after
- "Consent recorded" — the consent is listed under **Recorded consents** with the status **active**.
- It stays **active** until it is withdrawn or its expiry date passes; then it reads **withdrawn** or **expired**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Choose the person this consent belongs to." | **Person** is empty. | Choose the client. |
| "Tick at least one category of information — a consent with none permits nothing." | No category is ticked under **Which information**. | Tick the categories the person agreed to. |
| "Say who the information may be shared with." | **Shared with** is empty. | Choose who may receive the information. |

### Rules behind it
- A consent record can't be edited or deleted by anyone, administrators included. — *Source:* `supabase/migrations/20260816100000_phase3_consent_to_share.sql` · `"-- No UPDATE and no DELETE policy at all."`
- **Record** saves the consent through a server function that checks only that the client belongs to your organisation. It doesn't check your role. — *Source:* `src/components/client-management/ConsentTab.tsx` · `"dbRpc("grant_client_consent", {"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"raise exception 'forbidden: client belongs to another organisation' using errcode = '42501';"`
- A category that isn't ticked is treated as not consented to. — *Source:* `supabase/migrations/20260816100000_phase3_consent_to_share.sql` · `"Silence is not consent."`
- A consent is active until it is withdrawn or its expiry date has passed. — *Source:* `src/components/client-management/ConsentTab.tsx` · `"!c.revoked_at && (!c.expires_at || new Date(c.expires_at) > new Date())"`
- The form doesn't link a new consent to an earlier one it corrects. To correct a mistake, withdraw the wrong record and record a new one. — *Source:* `src/components/client-management/ConsentTab.tsx` · `"_supersedes: null,"`
- Every change to a consent is written to the audit trail. — *Source:* `supabase/migrations/20260816100000_phase3_consent_to_share.sql` · `"create trigger trg_client_consents_audit"`

### Not available
> The form can't mark a new consent as replacing an earlier one, although the tab's note says to record one that supersedes it. To correct a mistake, withdraw the wrong record, then record a new one. (NEW-staff-admin-operations-29)

### Related
- [Withdraw a consent](#withdraw-a-consent)
- [Add, edit or remove a client's contacts](#add-edit-or-remove-a-clients-contacts)

## Withdraw a consent

### What it's for
Record that a person has withdrawn a consent, with your name, the time and the reason. Use it when the
person takes back their agreement, or to retire a record that was entered wrongly.

### Who can do this
- Platform admins, company admins and managers, the roles that can open Client Management.

### Before you start
- Know why the consent is being withdrawn. A reason is required, and withdrawing can't be undone.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Admin & Billing** → **Consent** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Admin & Billing** → **Consent** |

Page: `/client-management?tab=consent` · Tab: **Consent** (`?tab=consent`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Admin & Billing**, then **Consent**. `→ /client-management?tab=consent`
3. On the consent's row, click **Withdraw**. Only active consents have this button.
4. In **Withdraw consent**, type the **Reason**.
5. Click **Withdraw**.

### What you see after
- "Consent withdrawn" — the status reads **withdrawn**, with the reason underneath.
- If the person gives consent again later, record it as a new consent.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "this consent was already withdrawn on {date}" | Someone else withdrew this consent while you had it open. The first withdrawal stands. | Reload the page to see who withdrew it and why. |

### Rules behind it
- Withdrawing stamps the record with who withdrew it, when and why, and changes nothing else. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"set revoked_at = now(), revoked_by = auth.uid(), revocation_reason = _reason"`
- The server checks only that the consent belongs to your organisation, not your role. — *Source:* `src/components/client-management/ConsentTab.tsx` · `"dbRpc("revoke_client_consent", {"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"raise exception 'forbidden' using errcode = '42501';"`
- A consent can be withdrawn only once. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"raise exception 'this consent was already withdrawn on %', v_revoked using errcode = '22023';"`
- **Withdraw** stays greyed out until you type a reason. — *Source:* `src/components/client-management/ConsentTab.tsx` · `"disabled={withdraw.isPending || !reason.trim()}"`

### Related
- [Record a client's consent to share information](#record-a-clients-consent-to-share-information)

## Set up the checklist for completing a shift

### What it's for
Choose the items a worker or manager must tick, type or photograph on the Compliance Checklist step of
the shift completion wizard.

### Who can do this
- Platform admins, company admins and managers: the page's route admits only these three roles.

### Before you start
- The checklist appears only in the shift completion wizard, which runs from the Schedule and from the web Worker Portal. Shifts completed with **Submit & check out** in the phone app don't show it.
- Only a checklist created with **Set as default checklist for all shifts** ticked is used. This tab can't make an existing checklist the default.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Admin & Billing** → **Checklists** |
| Manager | Ctrl/Cmd+K → **Navigation** → **Client Management**, then in the page menu **Admin & Billing** → **Checklists** |

Page: `/client-management?tab=checklists` · Tab: **Checklists** (`?tab=checklists`)

### Steps
1. Open Client Management. `→ /client-management`
2. In the page menu, click **Admin & Billing**, then **Checklists**. `→ /client-management?tab=checklists`
3. Click **New Checklist**.
4. Type a name in **Checklist name (e.g. Standard NDIS Shift)** and, if you like, a **Description (optional)**.
5. Tick **Set as default checklist for all shifts**.
6. Click **Create Checklist**.
7. Click the new checklist's card to open its **Checklist Items**.
8. Click **Add Item**.
9. Type the **Item label (e.g. Client welfare check completed)** and choose its type: **Checkbox (Yes/No)**, **Text Input**, **Photo Upload** or **Dropdown Select**.
10. Leave **Mandatory** ticked if the item must be done, and set the **Sort order**.
11. Click **Add Item**.
12. To remove an item, click the bin on its row.

### What you see after
- "Checklist created" — the checklist's card appears, marked **Default** if you ticked the box.
- "Item added" — the item is listed with **Required** or **Optional**, and **Always** under **Condition** unless you typed a condition.
- "Item removed" — the bin removes the item straight away, with no question first.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This tenant has no active compliance checklist, so there is nothing to complete on this step." | The shift completion wizard shows this on its **Checklist** step when no default checklist with items exists, or when every item is set to show only for an incident and none has been reported. The step still appears, doesn't block completion, and the person clicks **Next: Incidents →**. | Create a checklist with **Set as default checklist for all shifts** ticked, then add items that always show. |
| "Mandatory checklist items incomplete" | The shift completion wizard shows this when someone hasn't done every mandatory item. | They complete the items on the Compliance Checklist step, or you untick **Mandatory** on new items. |

### Rules behind it
- The completion wizard uses the shift's own checklist if it has one, otherwise your organisation's default checklist. No screen gives a shift its own checklist, so in practice the default is used. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"let checklistId = shift?.checklist_id;"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `".eq("is_default", true)"`
- If more than one checklist is marked default, the wizard uses only one of them. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `".limit(1)"`
- A shift can't be completed until every mandatory item is done. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"const checklistValid = completionPct === null || completionPct === 100;"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"Mandatory checklist items incomplete"`
- The only condition that has an effect is `incident`: such an item shows only when an incident is reported. Any other condition is ignored and the item always shows. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"if (item.condition_trigger === "incident" && !hasIncident) return false;"`
- The wizard runs from the Schedule and from the web Worker Portal. — *Source:* `src/components/schedule/ScheduleView.tsx` · `"import ShiftCompletionWizard from "@/components/compliance/ShiftCompletionWizard";"` ; `src/pages/WorkerPortal.tsx` · `"import ShiftCompletionWizard from "@/components/compliance/ShiftCompletionWizard";"`
- This tab creates checklists and adds or removes items. It can't rename or delete a checklist, change which one is the default, or edit an item. — *Source:* `src/components/compliance/ComplianceChecklistManager.tsx` · `"const createChecklist = useMutation({"` ; `src/components/compliance/ComplianceChecklistManager.tsx` · `"const addItem = useMutation({"` ; `src/components/compliance/ComplianceChecklistManager.tsx` · `"const deleteItem = useMutation({"`
- Your organisation's first client adds five checklists named after intake tasks, starting with "Verify identity documents". They have no items and aren't the default, so they change nothing in the wizard. — *Source:* `src/lib/automations/client-onboard.ts` · `"{ title: "Verify identity documents", category: "intake", is_mandatory: true },"` ; `src/lib/automations/client-onboard.ts` · `"is_default: false,"`

### Not available
> The phone app's **Submit & check out** never shows the checklist. A checklist can't be renamed, deleted or made the default after you create it, and an item can't be edited, only removed and added again. The five empty checklists your first client adds do nothing. (NEW-staff-admin-operations-28)

### Related
- [Create a client](#create-a-client)
- Guide `create-shift`
