---
title: Qualifications and screening
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [hr, compliance-docs, client-management]
routes: [/hr, /hr/employees/:id, /client-management?tab=doc_compliance, /ops/compliance, /settings?tab=customize]
sources:
  - src/pages/EmployeeProfile.tsx
  - src/components/employees/QualificationDialog.tsx
  - src/hooks/use-employee-qualifications.ts
  - src/components/employees/QualificationCheck.tsx
  - src/lib/qualification-status.ts
  - src/components/employees/EmployeeDocumentsTab.tsx
  - src/pages/HR.tsx
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/components/AccountMenu.tsx
  - src/pages/ClientManagement.tsx
  - src/components/ScreeningRecordsPanel.tsx
  - src/components/WorkerComplianceHub.tsx
  - src/components/DocumentComplianceManager.tsx
  - src/components/QueryError.tsx
  - src/lib/compliance-docs.ts
  - src/pages/provider/ComplianceRegister.tsx
  - src/hooks/use-provider-workspace.ts
  - src/components/provider/DesignTable.tsx
  - src/components/schedule/ShiftFormDialog.tsx
  - src/pages/ComplianceDocs.tsx
  - src/pages/Settings.tsx
  - src/hooks/use-tenant-settings.ts
  - supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql
  - supabase/migrations/20260502023241_5ccce70f-f053-4b46-bd3c-74cfc4967c17.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260906180000_phaseC1_screening_hard_gate.sql
  - supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql
  - supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql
  - supabase/migrations/20261002040000_worker_phone_documents.sql
  - supabase/migrations/20260928120000_provider_workspace.sql
  - supabase/migrations/20260929020200_qualification_expiry_reminders.sql
  - supabase/migrations/20260308160316_c25f19a9-5894-4270-91e5-99b006f0592b.sql
  - supabase/functions/compliance-expiry-reminders/index.ts
covers: [add-qualification, record-screening, chase-compliance]
gaps: [GAP-016, GAP-017, GAP-019, GAP-049, GAP-050, NEW-staff-admin-people-21, NEW-staff-admin-people-22, NEW-staff-admin-people-23, NEW-staff-admin-people-24, NEW-staff-admin-people-25, NEW-staff-admin-people-26]
status: current
last_verified: 444becf
---

# Qualifications and screening

Where you keep each worker's checks current, and what stops a worker being rostered when they aren't.
A worker's qualifications (First Aid, Police Check, NDIS Worker Screening and others, each with an expiry
date and an optional certificate) live on the **Qualifications** tab of their employee profile. Their
screening state, recorded from the official register, lives on **Worker Docs** in Client Management,
next to a roll-up of the compliance documents each worker's role needs. The **Compliance register** lists
everything with an expiry, soonest first, so you can remind a worker or escalate to your company admins.
A worker whose web login is linked to their employee record gets a notification before a qualification
expires, and a company admin can have workers emailed as well.

> Not available: the **Compliance Docs** tile opens a library of policy and procedure templates that
> admins of registered providers can buy. It doesn't track your workers' documents. Use Worker Docs and
> the Compliance register for that. (GAP-017)

## Add or renew a worker's qualification

### What it's for
Record a qualification such as First Aid, Police Check or NDIS Worker Screening on a worker's profile, with its expiry date and certificate.
To renew one, save the new details: they replace the record of that type already on file.

### Who can do this
- Company admins, managers and platform admins. The employee profile admits these roles, and the **Employees** module must be switched on for your organisation.
- The server accepts the change only from a manager, company admin or platform admin of the worker's own organisation.

### Before you start
- Have the expiry date to hand: every qualification needs one.
- To attach the certificate, have it as a PDF, JPG, PNG or HEIC file of 10 MB or less.
- For a Police Check, know which state issued it.

### Where
| You are | How to get there |
|---|---|
| Company admin or manager | Sidebar → **Human Resources** → **Employees** → the worker's name → **Qualifications** tab |

Page: `/hr/employees/:id` · Tab: **Qualifications** (`?tab=qualifications`)

### Steps
1. In the sidebar, under **Human Resources**, open **Employees**. `→ /hr`
2. On the **Employees** tab, click the worker's name.
3. Open the **Qualifications** tab.
4. Click **Add qualification**, or the pencil icon on the row of the qualification you are renewing.
5. Choose the **Qualification type**. If the one you need isn't in the list, switch on **Show all types**.
6. Enter the **Expiry date**.
7. If **Issuing state** is marked with an asterisk, choose the state that issued it.
8. Fill in **Qualification number**, **Issue date** and **Notes** if you have them.
9. To attach the certificate, choose the file under **Document (PDF, JPG, PNG, HEIC — max 10MB)**. When you renew, choose the file again even if **Existing document attached** is shown.
10. Click **Save**.

### What you see after
- "Qualification saved" — the dialog closes and the qualification is listed with its expiry date and a status: **Valid**, **Expires soon** (30 days or less), **Expires this week** or **Expired**.
- If you chose a file, **View** on its row opens it. If you didn't, the row shows **No document**, even when the record you renewed had a certificate.
- The qualification now counts for the roster check, and it appears in the **Compliance register** with its expiry date.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "File too large — max 10MB" | The file is bigger than 10 MB, so it isn't attached. | Choose a smaller file, for example a compressed scan. |
| "Use PDF, JPG, PNG or HEIC" | The file is another type, so it isn't attached. | Save or scan the certificate as a PDF, JPG, PNG or HEIC file. |
| "Qualification saved, but the document upload failed. Try editing to retry." | The qualification is saved, but without its certificate. | Click the pencil icon on its row, choose the file again and click **Save**. |
| "Only managers or admins may modify employee qualifications" | Your login isn't a manager, company admin or platform admin. | Ask a manager or company admin to add it. |
| "Could not save qualification" | The qualification wasn't saved and no reason came back. | Try again. If it keeps happening, contact ProtectorCare support. |
| "Could not open document" | The certificate couldn't be opened from **View**. | Reload the page and click **View** again. |

### Rules behind it
- **Save** stays greyed out until you have chosen a type and an expiry date, and the issuing state when the type needs one (Police Check and the state working-with-children and vulnerable-people checks). — *Source:* `src/components/employees/QualificationDialog.tsx` · `"disabled={!type || !expiryDate || (stateRequired && !state)"`
- The server refuses a qualification with no expiry date. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF _expiry_date IS NULL THEN RAISE EXCEPTION 'Expiry date is required'; END IF;"`
- A worker has one current qualification of each type. Saving one marks the earlier record of that type as deleted, so a renewal replaces the old expiry date. — *Source:* `src/components/employees/QualificationDialog.tsx` · `"Saving replaces any existing qualification of the same type for this employee."` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"UPDATE public.employee_qualifications SET deleted_at = now()"`
- A renewal is saved as a new record, and the certificate on the old record isn't copied to it. Only a file you choose in the dialog is attached. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"issuing_state, issue_date, expiry_date, notes, created_by"` ; `src/components/employees/QualificationDialog.tsx` · `"if (file && qualId) {"`
- Only managers, company admins and platform admins of the worker's organisation can add, renew or remove a qualification. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"RAISE EXCEPTION 'Only managers or admins may modify employee qualifications';"`
- The type list shows the types for your organisation's care services. **Show all types** lists every type. — *Source:* `src/components/employees/QualificationDialog.tsx` · `"if (showAll || typeSegmentMap.length === 0) return ALL_QUALIFICATION_TYPES;"`
- Certificates are stored privately. **View** opens a link that works for 15 minutes. — *Source:* `src/pages/EmployeeProfile.tsx` · `"createSignedUrl(q.document_url!, 900)"`
- Each qualification you add is written to the audit log with its type and expiry date. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'qualification_added'"`
- When a worker uploads a certificate from the phone app, its row shows what was read from it (AI read). Click **Tick off** on that row to record that you checked the details. — *Source:* `src/components/employees/QualificationCheck.tsx` · `"verify_employee_qualification"`

### Not available
> Workers can't add a qualification from the web Worker Portal. They upload it from the phone app, or you add it here. (GAP-050)

> Renewing doesn't keep the old certificate. The dialog shows **Existing document attached**, but the renewed record has no document unless you choose the file again (NEW-staff-admin-people-21).

### Related
- Guide `mobile-upload-qualification` (how a worker uploads a certificate from the phone)
- [Remove a worker's qualification](#remove-a-workers-qualification)
- [Fix "Cannot roster …": add the missing checks](#fix-cannot-roster--add-the-missing-checks)
- [Chase an expiring qualification or escalate a blocked worker](#chase-an-expiring-qualification-or-escalate-a-blocked-worker)

### Help guide
```help-guide
id: add-qualification
version: 1
keywords: [qualification, first aid, police check, wwcc, screening, renew, certificate, expiry]
roles: [platform_admin, company_admin, manager]
modules: [hr]
surface: desktop
route: /hr
```

## Remove a worker's qualification

### What it's for
Take a qualification off a worker's profile when it was added by mistake or no longer applies.
The record is marked as deleted rather than erased, and you can add the qualification again later.

### Who can do this
- Company admins, managers and platform admins, on the employee profile (the **Employees** module must be switched on).
- The server accepts the removal only from a manager, company admin or platform admin of the worker's own organisation.

### Before you start
- In an NDIS or aged-care organisation, removing a First Aid or Police Check (or, in an NDIS organisation, NDIS Worker Screening) means the worker can't be given new shifts until a current one is back on file.

### Where
| You are | How to get there |
|---|---|
| Company admin or manager | Sidebar → **Human Resources** → **Employees** → the worker's name → **Qualifications** tab |

Page: `/hr/employees/:id` · Tab: **Qualifications** (`?tab=qualifications`)

### Steps
1. In the sidebar, under **Human Resources**, open **Employees**. `→ /hr`
2. On the **Employees** tab, click the worker's name.
3. Open the **Qualifications** tab.
4. Click the bin icon on the qualification's row.
5. In **Remove qualification?**, click **Remove**.

### What you see after
- "Qualification removed" — the row disappears from the **Qualifications** tab.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only managers or admins may modify employee qualifications" | Your login isn't a manager, company admin or platform admin. | Ask a manager or company admin. |
| "Qualification not found" | The qualification record no longer exists. Removing one that was already removed doesn't show this: it just succeeds again. | Reload the page. |
| "Could not remove qualification" | The removal failed and no reason came back. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Removing marks the qualification as deleted. It no longer counts for rostering, reminders or the Compliance register. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"UPDATE public.employee_qualifications SET deleted_at = now() WHERE id = _qualification_id;"`
- The roster check reads only qualifications that aren't deleted. — *Source:* `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"WHERE employee_id = NEW.employee_id AND deleted_at IS NULL"`

### Related
- [Add or renew a worker's qualification](#add-or-renew-a-workers-qualification)

## Fix "Cannot roster …": add the missing checks

### What it's for
Find out which check stopped a worker being rostered, then add or renew it so you can save the shift.
In NDIS and aged-care organisations, a worker needs a current First Aid and Police Check on their Qualifications tab, and NDIS organisations also need NDIS Worker Screening. A screening record or compliance document that blocks shifts stops rostering too.

### Who can do this
- Company admins, managers and platform admins: the same people who can add qualifications and record screening results.

### Before you start
- Note the message: it names the worker and each check that is missing or expired, or says it comes from the screening gate.
- Have the worker's current certificate, or their screening check details, to hand.

### Where
| You are | How to get there |
|---|---|
| Company admin or manager (qualifications) | Sidebar → **Human Resources** → **Employees** → the worker's name → **Qualifications** tab |
| Company admin (screening) | Sidebar → **Care Operations** → **Client Management** → **Worker Docs** |
| Manager (screening) | No sidebar link (GAP-016): Ctrl/Cmd+K → **Navigation** → **Client Management** → **Worker Docs**, or the guide's Take me there link |

Page: `/hr/employees/:id` · Tab: **Qualifications** (`?tab=qualifications`), and `/client-management?tab=doc_compliance` · Tab: **Worker Docs**

### Steps
1. Read the message to see which checks are missing or expired.
2. For a qualification, open **Employees** under **Human Resources**. `→ /hr`
3. Click the worker's name, then open the **Qualifications** tab.
4. Click **Add qualification** and choose the **Qualification type** the message names.
5. Enter the new **Expiry date** and click **Save**.
6. For a screening gate message, open **Worker Docs** and record the worker's current screening result. `→ /client-management?tab=doc_compliance`
7. Go back to the shift and save it again.

### What you see after
- "Shift created" or "Shift updated" — once nothing is missing or expired, the shift saves with the worker on it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Cannot roster {name}: missing qualifications: {list}" | The worker has no current record of the listed checks. The list uses system names: `first_aid` is First Aid, `police_check` is Police Check and `ndis_worker_screening` is NDIS Worker Screening. | Add each listed qualification on the worker's **Qualifications** tab, then save the shift again. |
| "Cannot roster {name}: expired qualifications: {list}" | The expiry date of each listed check has passed. Each item shows the date it expired. | Add the renewed qualification with its new expiry date, then save the shift again. |
| "Cannot roster this worker: {reason} (screening gate — no role may override; renew the document or choose another worker)" | The worker's screening record shows barred, suspended, excluded or expired, or a compliance document that blocks shifts is unchecked, invalid or expired. Nobody can override this. | If the register now shows the worker as cleared, record a new verification on **Worker Docs**. If a document is the cause, tick it off or have it renewed on the worker's **Documents** tab. Otherwise choose another worker. |
| "Cannot roster this worker on that date: {reason}." | You moved an assigned shift to a date the worker's screening doesn't cover. | Fix the screening as above, keep the original date, or choose another worker. |

### Rules behind it
- In an organisation with NDIS or aged-care services, every worker needs a current First Aid and Police Check. NDIS organisations also need NDIS Worker Screening. — *Source:* `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"_required := ARRAY['first_aid','police_check']::qualification_type_enum[];"` ; `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"_required := _required || ARRAY['ndis_worker_screening']::qualification_type_enum[];"`
- A qualification counts as expired once its expiry date is before today. — *Source:* `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"FILTER (WHERE eq.qualification_type IS NOT NULL AND eq.expiry_date < CURRENT_DATE)"`
- The qualification check runs when a shift is saved with a worker, or when its worker, date or start time changes. — *Source:* `supabase/migrations/20260502023241_5ccce70f-f053-4b46-bd3c-74cfc4967c17.sql` · `"BEFORE INSERT OR UPDATE OF employee_id, shift_date, start_time, regulatory_override"`
- Only the message is shown on screen. Adding or renewing the qualification is the way to clear it from the Schedule. — *Source:* `src/components/schedule/ShiftFormDialog.tsx` · `"toast.error(msg);"`
- The screening gate blocks a worker whose screening record is barred, suspended, excluded or expired, or cleared with an expiry date that has passed. It applies on every way a shift can be assigned, and no role can override it. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"s.state in ('interim_bar', 'suspended', 'excluded', 'expired')"` ; `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"(screening gate — no role may override; renew the document or choose another worker)"`
- It also blocks a worker with a compliance document that blocks shifts and isn't valid, verified or approved, or has expired. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"d.status not in ('valid', 'verified', 'approved')"`
- Ticking off a worker's uploaded document on their **Documents** tab marks it valid. — *Source:* `supabase/migrations/20261002040000_worker_phone_documents.sql` · `"status = case when status = 'pending_review' then 'valid' else status end,"`
- An employee with a grace date in the future can be rostered without these qualifications until that date. — *Source:* `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"IF _employee.compliance_grace_until IS NOT NULL"`

### Not available
> Only employees already on file when qualification tracking began had a 14-day grace period, shown as **Add qualifications before** a date on their profile. New employees have no grace period, so add their First Aid, Police Check and, in an NDIS organisation, NDIS Worker Screening before you roster them. (GAP-019)

> The screening gate's reason always says the worker's "NDIS screening clearance is barred, suspended, excluded or expired", even in an aged-care organisation where the record is a police certificate (NEW-staff-admin-people-24).

### Related
- [Add or renew a worker's qualification](#add-or-renew-a-workers-qualification)
- [Record an NDIS Worker Screening result](#record-an-ndis-worker-screening-result)
- [Approve a worker's onboarding or ask for changes](onboarding-and-profile-changes.md#approve-a-workers-onboarding-or-ask-for-changes)

### Help guide
```help-guide
id: fix-cannot-roster
version: 1
keywords: [cannot roster, blocked, roster gate, required qualifications, override, screening gate, expired qualifications]
roles: [platform_admin, company_admin, manager]
modules: [hr]
surface: desktop
route: /hr
lead: There is no override for these checks in the Schedule. Add or renew what is missing, fix the screening, or choose another worker.
```

## Record an NDIS Worker Screening result

### What it's for
Record what the screening register shows for a worker, so the roster check uses their current screening state.
In the aged-care view, the same panel records a police certificate or an NDIS Worker Screening clearance.

### Who can do this
- Company admins, managers and platform admins. Client Management admits these roles, and the server accepts a verification only from a manager, company admin or platform admin of the worker's organisation.

### Before you start
- Check the worker on the official register first: the NDIS Worker Screening Database, or for aged care their police certificate or NDIS Worker Screening clearance.
- For a cleared worker, have the check number (or certificate or clearance number) and its expiry date.
- Only active employees are listed. In an NDIS organisation, the worker also needs an NDIS Worker Screening qualification on their **Qualifications** tab: this record doesn't add one.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management** → **Worker Docs** |
| Manager | No sidebar link (GAP-016): Ctrl/Cmd+K → **Navigation** → **Client Management** → **Worker Docs**, or the guide's Take me there link |

Page: `/client-management?tab=doc_compliance` · Tab: **Worker Docs** (`?tab=doc_compliance`)

### Steps
1. Open **Client Management** and choose **Worker Docs** under **Operations**. `→ /client-management?tab=doc_compliance`
2. In the list at the top right, choose **National Disability** for an NDIS worker or **Aged Care** for an aged-care worker.
3. Scroll down to **Worker screening** and click **Record NDISWSD verification** (NDIS) or **Record a screening verification** (aged care).
4. Choose the **Worker**.
5. In **State shown by the register**, choose the state the register shows.
6. For **Cleared**, enter the **Check number** (or **Certificate / clearance number**) and the **Expiry**.
7. Add the **Application number** and **Notes** if you have them.
8. Click **Record**.

### What you see after
- "Verification recorded — the roster gate applies it immediately" — the worker's badge under **Worker screening** shows the new state.
- A barred, suspended, excluded or expired state, or a clearance past its expiry date, stops the worker being rostered straight away.
- Each verification is kept in the worker's screening history and in the audit log.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Choose the worker" | You clicked **Record** without choosing a worker. | Choose the worker in **Worker**. |
| "A CLEARED verification needs the NDISWSD check number and expiry date" | You chose **Cleared** in the NDIS view without a check number or expiry date. | Enter both from the register. |
| "A CLEARED verification needs the certificate/clearance number and its expiry date" | You chose **Cleared** in the aged-care view without a number or expiry date. | Enter both from the certificate or clearance. |
| "only tenant staff may record a screening verification" | Your login isn't a manager, company admin or platform admin. | Ask a manager or company admin. |
| "worker not found in your organisation" | The worker isn't in your organisation. | Reload the page and choose the worker again. |

### Rules behind it
- A worker has one current screening record. A new verification replaces its state. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"unique (tenant_id, employee_id)"`
- **Cleared** needs the check number and expiry date. The server checks this too, so nobody can mark a worker cleared without them. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"a CLEARED verification requires the NDISWSD check number and its expiry date"`
- If you leave the check number or application number blank, the number already on file is kept. The expiry date and notes are replaced with what you enter, even when blank. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"check_number = coalesce(excluded.check_number, public.screening_records.check_number),"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"expiry_date = excluded.expiry_date,"`
- Interim bar, suspended, excluded and expired block rostering at once, and so does a clearance whose expiry date has passed. In process (s14 exception) doesn't block. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"s.state in ('interim_bar', 'suspended', 'excluded', 'expired')"`
- By default, a worker with no screening record isn't blocked by the screening gate. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"Absence still passes by default"`
- The roster check for qualifications reads the Qualifications tab, not this record, so in an NDIS organisation both are needed. — *Source:* `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"SELECT qualification_type, expiry_date FROM public.employee_qualifications"`
- Screening records can't be deleted from the app, and their history can't be changed. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"screening records are retained for 7 years — they are never deleted from a client session"` ; `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"screening history is append-only"`
- Each verification is written to the audit log with the state, check number and expiry date. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'screening_verification_recorded'"`
- Managers, company admins and platform admins count as staff for this. — *Source:* `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`

### Not available
> A document the worker uploads on the Documents tab of the web Worker Portal doesn't record their screening. Record the result here, and keep their qualifications current. (GAP-049)

### Related
- [Fix "Cannot roster …": add the missing checks](#fix-cannot-roster--add-the-missing-checks)
- [Check your workers' compliance on Worker Docs](#check-your-workers-compliance-on-worker-docs)

### Help guide
```help-guide
id: record-screening
version: 1
keywords: [screening, ndiswsd, worker screening, cleared, police check, register, suspended, clearance]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=doc_compliance
```

## Check your workers' compliance on Worker Docs

### What it's for
See, worker by worker, which compliance documents their role needs and which are missing, awaiting a check, expiring or expired.
The same tab shows each worker's screening state and lists every compliance document on file.

### Who can do this
- Company admins, managers and platform admins. Client Management admits these roles.

### Before you start
- The requirements follow the view you choose at the top right of Client Management: **National Disability** or **Aged Care**.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Care Operations** → **Client Management** → **Worker Docs** |
| Manager | No sidebar link (GAP-016): Ctrl/Cmd+K → **Navigation** → **Client Management** → **Worker Docs** |

Page: `/client-management?tab=doc_compliance` · Tab: **Worker Docs** (`?tab=doc_compliance`)

### Steps
1. Open **Client Management** and choose **Worker Docs** under **Operations**. `→ /client-management?tab=doc_compliance`
2. In the list at the top right, choose **National Disability** or **Aged Care**.
3. Click **Blocked**, **At risk** or **Compliant** to show only those workers, or **Workers** to show everyone.
4. Click a worker's row to see each document their role needs.
5. Scroll down to **Worker screening** for each active worker's screening state, and to **Document Compliance** for every compliance document on file.

### What you see after
- Each worker shows **Shift-blocked**, **At risk** or **Compliant**, with counts of missing, expired and expiring items.
- An open row lists each required document as **Missing**, **Uploaded — awaiting check**, **Expired**, **Expires in** a number of days, or **Valid**.
- Workers with something blocking are listed first.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {what}" | The workers, their compliance documents or the role requirements didn't load. The tab shows this instead of the list, so it never shows a false picture. | Click **Try again**. |
| "No workers in this view." | No worker matches the card you clicked. | Click **Workers** to show everyone. |
| "No documents found" | No compliance document matches the card you clicked under **Document Compliance**. | Click **Total Documents** to show them all. |

### Rules behind it
- This tab reads compliance documents only. Qualifications on a worker's Qualifications tab don't count here: see them on the profile or in the Compliance register. — *Source:* `src/components/WorkerComplianceHub.tsx` · `".from("document_compliance")"`
- A worker is shown as shift-blocked when a required document is missing, awaiting a check or expired. The roster's screening gate is narrower: it blocks only for a document on file that blocks shifts and isn't valid, or has expired. A missing document doesn't stop rostering on its own. — *Source:* `src/components/WorkerComplianceHub.tsx` · `"const blocked = result.docs.some((d) => (d.state === "missing" || d.state === "awaiting_check" || d.state === "expired") && d.blocksShifts);"` ; `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"Absence still passes by default"`
- A document counts as expiring within 90 days of its expiry date. — *Source:* `src/lib/compliance-docs.ts` · `"const window = opts.expiringWithinDays ?? 90;"`
- In the aged-care view, an NDIS Worker Screening clearance is accepted in place of a police check. — *Source:* `src/lib/compliance-docs.ts` · `"aged_care: { police_check: ["worker_screening"] },"`
- A worker's phone upload counts only once a manager ticks it off on the worker's **Documents** tab. — *Source:* `src/components/DocumentComplianceManager.tsx` · `"A worker's phone upload counts only once a manager ticks it off on the employee file."`
- With no workers on file, the compliance rate shows a dash rather than 100%. — *Source:* `src/components/WorkerComplianceHub.tsx` · `"Zero workers is NOT 100% compliant"`

### Not available
> **Shift-blocked** here can say more than the roster enforces: a missing required document marks the worker **Shift-blocked**, but a missing document doesn't stop rostering on its own (NEW-staff-admin-people-23).

### Related
- [Record an NDIS Worker Screening result](#record-an-ndis-worker-screening-result)
- [Chase an expiring qualification or escalate a blocked worker](#chase-an-expiring-qualification-or-escalate-a-blocked-worker)

## Chase an expiring qualification or escalate a blocked worker

### What it's for
Send a worker a reminder to renew an expiring item, or tell your company admins about a worker who is blocked from the roster.
The Compliance register lists screening records, compliance documents and qualifications with their expiry, soonest first.

### Who can do this
- Company admins, managers and platform admins. The page admits these roles, and the **Compliance Docs** module must be switched on for your organisation.
- External auditors can open the register but see no buttons.

### Before you start
- The **Compliance Docs** module must be switched on: the register runs on it.
- A reminder reaches a worker only through a web login linked to their employee record. A worker who uses only the phone app gets nothing, so contact them directly.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Compliance register** |
| Company admin | No sidebar link (GAP-016): use the guide's Take me there link, or the link in a compliance escalation notification |

Page: `/ops/compliance`

### Steps
1. Open the **Compliance register**. `→ /ops/compliance`
2. Find the worker's row. Rows that block rostering come first, then the soonest expiry.
3. Click **Chase renewal** or **Remind** to send the worker a reminder.
4. On a **Blocked from roster** row, click **Escalate** to notify your organisation's company admins.

### What you see after
- "Reminder sent to {worker} in the app" — the worker gets a notification on their web login asking them to upload the renewal.
- "{worker} has no app login yet — reminder recorded; contact them directly." — the worker has no web login linked to their employee record, so nothing reached them, even if they use the phone app. Contact them yourself.
- "Escalated — {n} admin{s} notified" — each company admin other than you gets a "Compliance escalation: {worker}" notification that links to the register. If there is no other company admin, you see "Escalation recorded — no other admin to notify".
- For a compliance document, **Reminded** and the date show under the button.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only managers can do this." | Your login isn't a manager, company admin or platform admin. | Ask a manager or company admin. |
| "That record is no longer available." | The item was removed or replaced after the page loaded. | Reload the page. |
| "Couldn't load this section: {message}" | The register didn't load. | Reload the page. |
| "No screening records, qualifications or compliance documents with an expiry yet." | Nothing with an expiry is on file for your active workers. | Add qualifications on the employee profile, or record screening results on **Worker Docs**. |

### Rules behind it
- A row that blocks rostering shows **Blocked from roster** with **Escalate**. — *Source:* `src/lib/provider-workspace.ts` · `"if (r.blocks_roster) return { label: "Blocked from roster""`
- An item that has expired or expires within 30 days shows **Chase renewal**. One that expires in 31 to 60 days shows **Remind**. Later than that, it shows **Valid** with no button. — *Source:* `src/lib/provider-workspace.ts` · `"if (d <= 30) return { label:"` ; `src/lib/provider-workspace.ts` · `"action: "chase", actionLabel: "Remind""`
- Qualifications never show as blocked from the roster here. An expired First Aid, Police Check or NDIS Worker Screening still stops rostering, but its row shows **Expired** with **Chase renewal**. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"case when q.verified_at is not null then 'verified' else 'unverified' end, false, null::timestamptz"`
- The register lists only active workers who haven't been removed. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"e.deleted_at is null and coalesce(e.is_active, true)"`
- **Escalate** notifies the organisation's company admins other than you. Managers aren't notified. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"ur.role = 'company_admin' and ur.user_id <> v_uid"`
- The reminder date is recorded only for compliance documents. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"update public.document_compliance set reminder_sent_at = now(), updated_at = now() where id = _item_id;"`
- Every reminder and escalation is written to the audit log. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"'compliance_' || _action"`
- The number beside **Compliance register** in a manager's sidebar counts rows that block rostering or expire within 30 days. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"r.blocks_roster or r.days_left <= 30"`
- Read-only logins see the register without buttons. — *Source:* `src/pages/provider/ComplianceRegister.tsx` · `"{st.action && !isReadOnly && ("`

### Not available
> The register never marks a qualification **Blocked from roster**, even an expired First Aid, Police Check or NDIS Worker Screening that stops rostering. Its row shows **Expired** with **Chase renewal**, so **Escalate** isn't offered for it (NEW-staff-admin-people-22).

> A reminder reaches a worker only through a web login linked to their employee record. The phone app has no notifications, so a worker who uses only the phone app with a PIN gets nothing, and the message says they have "no app login" even though they use the app. Contact them directly. For a qualification, a company admin can also switch on expiry emails (NEW-staff-admin-people-26).

### Related
- [Add or renew a worker's qualification](#add-or-renew-a-workers-qualification)
- [Turn on qualification expiry emails](#turn-on-qualification-expiry-emails)

### Help guide
```help-guide
id: chase-compliance
version: 1
keywords: [expiring, compliance register, chase, remind, escalate, blocked, renewal]
roles: [platform_admin, company_admin, manager]
modules: [compliance-docs]
surface: desktop
route: /ops/compliance
```

## Turn on qualification expiry emails

### What it's for
Choose whether workers are also emailed when a qualification is about to expire, on top of the notifications.
Every day, a worker whose web login is linked to their employee record gets a notification 90, 30 and 7 days before a qualification expires and on the day, and managers are notified from 30 days. A worker who uses only the phone app gets no notification, so switch on emails to reach them.

### Who can do this
- Company admins and platform admins. The **Customize** tab is shown only to them, and only they can change the organisation's settings.

### Before you start
- Check on **Integrations status** that outbound email is live: the emails go through the platform email queue.
- Your workspace settings must load first. If they don't, the switch is greyed out.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Customize** tab |
| Manager | Not shown: ask a company admin |

Page: `/settings?tab=customize` · Tab: **Customize** (`?tab=customize`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Customize** tab. `→ /settings?tab=customize`
3. In **Qualification Expiry Reminders**, switch on **Email workers too**.

### What you see after
- "Expiry emails on" — from the next daily run, a worker with a valid email address on file is also emailed at each reminder.
- "Expiry emails off" — shown when you switch it off. Notifications to managers, and to workers with a web login, carry on either way.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your settings haven't loaded yet — nothing was saved. Refresh and try again." | Your workspace settings hadn't loaded, so the change wasn't saved. | Refresh the page and switch it again. |
| "Couldn't load {what}" | Your workspace settings didn't load, so changes on this tab are blocked. | Refresh the page. |

### Rules behind it
- The reminder run covers every current qualification that expires within 90 days, or expired up to 7 days ago. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"and eq.expiry_date between p_today - 7 and p_today + 90"`
- Each reminder (90 days, 30 days, 7 days, and on or after the day) goes out once for each expiry date. A missed day catches up on the next run, and a renewal with a new expiry date starts again. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"v_tier := case when v_days <= 0 then 0 when v_days <= 7 then 7 when v_days <= 30 then 30 else 90 end;"`
- A worker gets the notification only if a web login is linked to their employee record. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"v_worker := q.user_id is not null;"`
- Managers, company admins and platform admins are notified in the app from the 30-day reminder on. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"if v_tier <= 30 then"`
- A worker is emailed only when this switch is on and they have a valid email address. Otherwise the run records why no email was sent. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"coalesce((ts.settings->>'expiry_reminders_enabled')::boolean, false)"`
- Only company admins and platform admins can change the organisation's settings. — *Source:* `supabase/migrations/20260308160316_c25f19a9-5894-4270-91e5-99b006f0592b.sql` · `"Company admins can manage tenant settings"`
- Compliance documents have their own daily reminder: the worker is emailed 90, 60 and 30 days before expiry and on the day. This switch doesn't change it. — *Source:* `supabase/functions/compliance-expiry-reminders/index.ts` · `"Fires at 90 / 60 / 30 days before expiry, and on the expiry day itself."`

### Not available
> Compliance-document reminders go out only on the exact day 90, 60 or 30 days before expiry, or on the day itself. If the daily run is missed, that reminder isn't sent later (NEW-staff-admin-people-25).

> A worker who uses only the phone app with a PIN gets no expiry notification, because the phone app has no notifications. Switch on **Email workers too** to reach them by email (NEW-staff-admin-people-26).

### Related
- [Chase an expiring qualification or escalate a blocked worker](#chase-an-expiring-qualification-or-escalate-a-blocked-worker)
- [Add or renew a worker's qualification](#add-or-renew-a-workers-qualification)
