---
title: Employees
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [hr]
routes: [/hr, /hr/employees/:id]
sources:
  - src/pages/HR.tsx
  - src/pages/EmployeeProfile.tsx
  - src/components/employees/WorkerMobileInviteButton.tsx
  - supabase/functions/worker-mobile-issue-invite/index.ts
  - src/hooks/use-worker-mobile-status.ts
  - src/pages/Portals.tsx
  - src/lib/portal-users.ts
  - src/pages/Payroll.tsx
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/lib/module-tiers.ts
  - src/components/ProtectedRoute.tsx
  - src/lib/migrate-mutation.ts
  - src/lib/module-action.ts
  - src/lib/export-csv.ts
  - src/pages/DataRecycle.tsx
  - src/lib/payroll-engine.ts
  - src/App.tsx
  - supabase/migrations/20260308130714_ee9c20cc-7c48-4fda-a889-76f4c259a42e.sql
  - supabase/migrations/20260924130000_batchC_security.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql
  - supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql
  - supabase/migrations/20260927180000_worker_mobile_design_a2.sql
  - supabase/migrations/20260928120000_provider_workspace.sql
  - supabase/migrations/20261002020400_portal_access_suspend_remove.sql
  - supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql
covers: [add-employee, edit-remove-employee, employee-profile-schads, invite-worker-mobile]
gaps: [GAP-001, GAP-044, GAP-045, NEW-staff-admin-people-11, NEW-staff-admin-people-12, NEW-staff-admin-people-13, NEW-staff-admin-people-14, NEW-staff-admin-people-61]
status: current
last_verified: 444becf
---

# Employees

The Employees page (headed HR) keeps a record for each support worker and staff member in your
organisation: their name, contact details, department, position and salary, and, on their profile, their
SCHADS level and employment type. Rostering, timesheets and payroll work from these records. A record is
not a login: adding an employee gives them no access to ProtectorCare. To give a worker the phone app,
you send them an invite from their row. The page's Leave Requests tab is covered with timesheets and
leave, and the profile's Qualifications and Documents tabs with qualifications and screening.

## Add an employee

### What it's for
Create a staff record for a support worker or other employee.
Adding an employee doesn't give them a login.

### Who can do this
- Company admins, managers and platform admins. The Employees page admits these roles, and the Employees module must be switched on for your organisation.
- The server accepts a new employee record only from a manager, company admin or platform admin of your organisation.

### Before you start
- Have the person's full name. If they'll use the phone app, have their email address too: the invite goes to that address.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Human Resources** → **Employees** |
| Manager | Sidebar → **Human Resources** → **Employees** |

Page: `/hr` · Tab: **Employees**

### Steps
1. In the sidebar, under **Human Resources**, open **Employees**. `→ /hr`
2. Click **Add Employee** at the top of the page, or **Add First Employee** if the list is empty.
3. Type the person's name in **Full Name**.
4. Fill in **Email**, **Department**, **Position**, **Phone** and **Salary ($)** if you have them.
5. Click **Add**.

### What you see after
- A confirmation that the employee was added appears, the box closes, and the person is in the list as **Active**.
- They have no login yet. To give them the phone app, click **Invite to mobile** on their row.
- Before you roster them, record their qualifications on the **Qualifications** tab of their profile.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Full name is required" | The name box is empty or has only one character. | Type the person's full name. |
| "Enter a valid email address" | The email isn't a complete address. | Correct it, or leave the box empty. |
| "Enter a valid Australian phone number (e.g. 0412 345 678)" | The phone number isn't an Australian number. | Type an Australian mobile or landline number, or leave the box empty. |
| "Salary cannot be negative" | The salary is below zero. | Type zero or more, or leave the box empty. |
| "{module} is not switched on" | The Employees module is off for your organisation. | A company admin can switch it on in **Modules** if your plan includes it. Managers: ask a company admin. |

### Rules behind it
- Only managers, company admins and platform admins can see and change every employee record in the organisation. Any other login sees only the record linked to it. — *Source:* `supabase/migrations/20260924130000_batchC_security.sql` · `"tenant staff (manager / company_admin / platform_admin) see and write every row in the tenant;"`
- Adding an employee creates no login. If a login in your organisation signs in with the same email address, it is linked to this record then. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"-- Link the (single) unlinked row whose email matches the login."`
- A new record is active from the start, and its start date is the day you add it. Neither the add box nor the profile has a start-date field. — *Source:* `supabase/migrations/20260308130714_ee9c20cc-7c48-4fda-a889-76f4c259a42e.sql` · `"hire_date DATE NOT NULL DEFAULT CURRENT_DATE,"` ; `supabase/migrations/20260308130714_ee9c20cc-7c48-4fda-a889-76f4c259a42e.sql` · `"is_active BOOLEAN NOT NULL DEFAULT true,"`
- In a care organisation, a worker can't be rostered until First Aid and Police Check are on file, plus NDIS Worker Screening if you deliver NDIS services. — *Source:* `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"_required := ARRAY['first_aid','police_check']::qualification_type_enum[];"` ; `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"_required := _required || ARRAY['ndis_worker_screening']::qualification_type_enum[];"`
- The Employees module comes with the Growth plan and above. — *Source:* `src/lib/module-tiers.ts` · `"Growth (23) = Starter + workforce & operations + U-Sign."` ; `src/lib/module-tiers.ts` · `""hr", "recruitment", "onboarding-approvals""`

### Not available
> Adding an employee doesn't create a back-office login, and there's no in-app way to add a new office login to your organisation (GAP-001). For a new office staff member who needs to sign in to the back office, contact ProtectorCare support.

> The list shows only the first 50 employees in name order. Once you have more than 50, someone whose name sorts after the 50th isn't shown after you add them (NEW-staff-admin-people-12).

### Related
- Guide `add-employee`
- [Invite a worker to the phone app](#invite-a-worker-to-the-phone-app)
- [Set a worker's SCHADS level and employment type](#set-a-workers-schads-level-and-employment-type)

## Edit, export or remove an employee

### What it's for
Change an employee's details, download your employee list as a CSV file, or remove someone who no longer works for you.
Removing doesn't erase the record: a company admin can restore it from the **Data Recycle Bin**.

### Who can do this
- Company admins, managers and platform admins, with the Employees module switched on.
- Only company admins and platform admins can restore a removed employee. The Data Recycle Bin admits only them.

### Before you start
- If the worker uses the phone app and their row on **Portals** → **Worker portal** offers **Remove**, remove their app access there first. Once the record is removed, Portals can't change their app access.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Human Resources** → **Employees** |
| Manager | Sidebar → **Human Resources** → **Employees** |

Page: `/hr` · Tab: **Employees**

### Steps
1. In the sidebar, under **Human Resources**, open **Employees**. `→ /hr`
2. Find the employee by typing in **Search employees...** or choosing a department in the **Department** filter.
3. To change their details, click the pencil icon on their row.
4. In **Edit Employee**, change **Full Name**, **Email**, **Department**, **Position**, **Phone** or **Salary ($)**, then click **Save**.
5. To remove them, click the bin icon on their row.
6. In **Remove employee?**, click **Remove**.
7. To download the list, click **Export** at the top of the page.

### What you see after
- A confirmation that the employee was updated or removed appears. A removed employee disappears from the list and from **Total Employees**.
- **Export** downloads a CSV file with the date in its name, holding each employee's name, department, position, email and status. It holds everyone on the list, whatever you have typed in the search box.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Full name is required" | The name box is empty or has only one character. | Type the employee's full name. |
| "Enter a valid email address" | The email isn't a complete address. | Correct it, or clear the box. |
| "Enter a valid Australian phone number (e.g. 0412 345 678)" | The phone number isn't an Australian number. | Type an Australian mobile or landline number, or clear the box. |
| "Salary cannot be negative" | The salary is below zero. | Type zero or more, or clear the box. |

### Rules behind it
- Removing only marks the record as deleted, and removed employees are left out of the list. — *Source:* `src/lib/migrate-mutation.ts` · `"{ deleted_at: new Date().toISOString() }"` ; `src/pages/HR.tsx` · `".is("deleted_at", null).order("full_name").limit(50)"`
- A company admin or platform admin can restore a removed employee from the Data Recycle Bin. — *Source:* `src/pages/DataRecycle.tsx` · `"{ table: "employees", label: "Employee", nameCol: "full_name" },"` ; `src/App.tsx` · `"path="/data-recycle" element={<ModuleRoute roles={["platform_admin", "company_admin"]}>"`
- Removing an employee doesn't end their phone-app sign-in. Removing their app access on Portals does, but Portals acts only on employees who haven't been removed. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"update public.worker_mobile_sessions set revoked_at = now() where employee_id = v_emp.id and revoked_at is null;"` ; `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"where e.id = _subject_id and e.tenant_id = v_tenant and e.deleted_at is null;"`
- The export file is named employees with today's date, and has the columns Name, Department, Position, Email and Status. — *Source:* `src/pages/HR.tsx` · `"exportToCsv("employees", ["Name", "Department", "Position", "Email", "Status"],"` ; `src/lib/export-csv.ts` · `"new Date().toISOString().slice(0, 10)}.csv"`
- Each add, change and removal is also written to your organisation's audit log. — *Source:* `src/lib/module-action.ts` · `"logAuditAction(tenantId, userId, action, entityType, entityId, null, ctx?.entityData);"`

### Not available
> Removing an employee doesn't sign them out of the phone app: their phone sessions keep working until they expire, and an unused set-up link still works (NEW-staff-admin-people-11). **Portals** can remove app access only for a worker whose web login is linked to their record (NEW-staff-admin-people-61). For any other worker who uses the phone app, contact ProtectorCare support before you remove them.

> The list loads at most 50 employees, in name order. With more than 50, the search, the **Department** filter, the counts and **Export** cover only those first 50 (NEW-staff-admin-people-12).

### Related
- [Add an employee](#add-an-employee)
- [Set a worker's SCHADS level and employment type](#set-a-workers-schads-level-and-employment-type): the SCHADS level and employment type are on the profile, not in the Edit Employee box. The profile's Overview tab also holds the name, email, phone, department, position and salary, but change the name, email and phone in the Edit Employee box, which checks them.

### Help guide
```help-guide
id: edit-remove-employee
version: 1
keywords: [edit employee, remove employee, export staff, delete worker, change details, csv, restore employee]
roles: [platform_admin, company_admin, manager]
modules: [hr]
surface: desktop
route: /hr
```

## Invite a worker to the phone app

### What it's for
Send a worker a link to set up the ProtectorCare phone app, or send a new link if theirs has expired or they have forgotten their PIN.
The link works once, for 7 days.

### Who can do this
- Company admins, managers and platform admins. The button is on the Employees page, which admits these roles with the Employees module switched on.
- The server sends the invite only for a manager, company admin or platform admin of the worker's own organisation.

### Before you start
- The employee has an email address on their record. The link goes to that address.
- Ask the worker to open the link on the phone they'll use for work.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Human Resources** → **Employees** → **Invite to mobile** on the worker's row |
| Manager | Sidebar → **Human Resources** → **Employees** → **Invite to mobile** on the worker's row |

Page: `/hr` · Tab: **Employees**

### Steps
1. In the sidebar, under **Human Resources**, open **Employees**. `→ /hr`
2. Find the worker in the list, using **Search employees...** if you need to.
3. Click **Invite to mobile** on their row. For company admins the button reads **Mobile: Resend invite** while an earlier link is waiting, or **Mobile: Active** once the worker is set up; clicking it sends a new link.
4. If the message says email delivery isn't set up, click **Copy link** on the message and send the link to the worker yourself.

### What you see after
- "Invite emailed to {email}" — the set-up link is on its way to that address. The message also has **Copy link** if you would rather send the link yourself.
- "Invite created for {email}, but email delivery isn't set up yet. Copy the setup link and send it to them yourself." — the invite exists, but no email goes out. Click **Copy link** while the message is showing (it stays for 15 seconds).
- Company admins then see **Mobile: Resend invite** until the worker uses the link or it expires, and **Mobile: Active** while they are signed in to the phone app. Managers always see **Invite to mobile**, so ask a company admin whether a worker has set up the app.
- "Setup link copied" — paste the link into a message to the worker.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Add an email to this employee first" | The employee has no email address on their record. | Click the pencil icon on their row, fill in **Email**, click **Save**, then send the invite. |
| "We couldn't send the invite. Please try again, or email hello@prtcas.com.au if this keeps happening." | The server refused the invite or couldn't be reached. This one message covers every refusal, for example a record that was removed or has no email on the server, or a login that isn't a manager or admin of this organisation. | Refresh the page, check the employee still has an email address, and try again. If it keeps happening, email the address in the message. |
| "Couldn't copy — select the link from the console instead" | Your browser didn't allow copying. The link isn't shown anywhere else on the page. | Allow clipboard access for ProtectorCare in your browser, send a new invite, and click **Copy link** again. |

### Rules behind it
- The server checks that you are a manager, company admin or platform admin of the worker's organisation, and that the worker has an email address, before it creates the invite. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"if (!isStaff) return json({ error: 'Manager or admin role required' }, 403)"` ; `supabase/functions/worker-mobile-issue-invite/index.ts` · `"if (!employee.email) return json({ error: 'Employee has no email on file' }, 400)"`
- A set-up link works once and expires 7 days after it is created. — *Source:* `supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql` · `"expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),"` ; `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"set used_at = now(), used_ip = nullif(_device_info->>'ip', '')"`
- Every click creates a new link. Earlier links that haven't been used keep working until they expire. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"// Generate token + insert invite"` ; `supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql` · `"AND wmi.expires_at > now()"`
- For a worker who belongs to a subcontractor working under PRTCAS, only that subcontractor's owner or admin can send the invite. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"Only the subcontractor's owner can invite its workers"`
- The invite is saved even when no email can be sent, so the link can always be copied. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"The invite row exists regardless"`
- Setting up from a new link replaces the worker's PIN and clears a lock-out. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"set pin_hash = excluded.pin_hash, pin_set_at = now(), failed_attempts = 0, locked_until = null, updated_at = now();"`
- Only company admins and platform admins can read the invite and phone sign-in records, which is why only they see the button's status. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"Managers send worker invites (worker-mobile-issue-invite) but can't read worker_mobile_invites,"` ; `src/hooks/use-worker-mobile-status.ts` · `"if (activeSessions > 0) status = "active";"`
- A worker whose app access is suspended on Portals can't finish setting up from a link. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"if public._worker_app_suspended(new.employee_id) then raise exception 'worker_app_suspended'; end if;"`

### Not available
> The phone app opens only on a phone: on an iPad or a computer it sends the worker to the staff sign-in page (GAP-045). The phone app has no way to reset a forgotten PIN, so a worker who has forgotten theirs needs a new link from you (GAP-044).

> If copying fails, the message tells you to select the link from the console, but the link isn't written there. If **Copy link** does nothing at all, your browser isn't letting ProtectorCare copy: allow clipboard access and send a new invite (NEW-staff-admin-people-13).

> **Portals** → **Worker portal** shows **Invited** while a link is waiting, but it can't tell you whether a worker has set up the app. Once a worker with no web login linked to their record uses the link and sets a PIN, their row shows **No access** again. Don't send another invite because of that: ask a company admin, who sees **Mobile: Active** on the worker's button while they are signed in to the phone app (NEW-staff-admin-people-61).

### Related
- [Add an employee](#add-an-employee)
- [Approve a worker's onboarding or ask for changes](onboarding-and-profile-changes.md#approve-a-workers-onboarding-or-ask-for-changes)

### Help guide
```help-guide
id: invite-worker-mobile
version: 1
keywords: [invite, mobile, phone app, worker app, setup link, set up link, resend, copy link, forgot pin]
roles: [platform_admin, company_admin, manager]
modules: [hr]
surface: desktop
route: /hr
```

## Set a worker's SCHADS level and employment type

### What it's for
Record a worker's SCHADS level and whether they are full-time, part-time or casual on their employee profile.
Payroll uses them when a worker has no confirmed award classification, and they fill the gaps in a classification that isn't confirmed yet.

### Who can do this
- Company admins, managers and platform admins, with the Employees module switched on.

### Before you start
- Know the worker's SCHADS Award level and whether they are employed full-time, part-time or casual.
- The award stream and pay point aren't on the profile. They are set, and the classification confirmed, on **Payroll** → **Award Cutover**.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Human Resources** → **Employees** → the employee's name |
| Manager | Sidebar → **Human Resources** → **Employees** → the employee's name |

Page: `/hr/employees/:id` · Tab: **Overview** (`?tab=overview`)

### Steps
1. In the sidebar, under **Human Resources**, open **Employees**. `→ /hr`
2. Click the employee's name in the list.
3. On the **Overview** tab, choose the level in **SCHADS level**, from **Level 1 — Entry-level support worker** to **Level 8 — Senior manager**.
4. Choose **Full-time**, **Part-time** or **Casual** in **Employment type**.
5. Click **Save changes**.

### What you see after
- "Employee saved" — the level and employment type are stored on the employee record.
- If the worker's classification on **Award Cutover** isn't confirmed and has no level or employment type yet, saving fills them in. A level or employment type it already holds isn't changed, so correct those on **Award Cutover**.
- Payroll prices the worker from their confirmed classification. Until they have one, it uses the level and employment type saved here.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Employee not found." | The page was opened for an employee who doesn't exist or isn't in your organisation. | Click **Employees** and open the employee from the list. |

### Rules behind it
- Employment type is stored as full-time, part-time or casual, and nothing else. — *Source:* `supabase/migrations/20260505132341_e5fd942e-cb8e-473d-b9b0-9dc79861b366.sql` · `"CHECK (schads_employment_type IS NULL OR schads_employment_type IN ('full_time','part_time','casual'));"`
- Profile changes fill only the empty level or employment type of an unconfirmed classification. A confirmed classification is never changed from the profile. — *Source:* `supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql` · `"fills the row's EMPTY fields (a confirmed row is never touched by employee edits);"`
- Full-time and part-time both become the award's single full-time/part-time employment type in the classification. — *Source:* `supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql` · `"when 'part_time' then 'full_time_part_time'"`
- An active worker gets an unconfirmed classification automatically, copied from the employee record where it has a level and employment type. The award stream is never copied, because the record doesn't hold one. — *Source:* `supabase/migrations/20261019101000_schads_mapping_for_new_workers_and_award_rates.sql` · `"The award stream is never on the employee record, so it is left empty"`
- Payroll reads the confirmed classification first and falls back to the employee record. — *Source:* `src/lib/payroll-engine.ts` · `"to the employee record when no confirmed mapping exists (pre-cutover / legacy resolution)."` ; `src/lib/payroll-engine.ts` · `"schadsLevel: map?.classification_level ?? emp?.schads_level ?? 0,"`
- If a worker has no level in either place, payroll doesn't price their hours and marks them as needing review. — *Source:* `src/lib/payroll-engine.ts` · `"reason: emp.schadsLevel > 0 ? "no_award_rate" : "no_schads_level","` ; `src/pages/Payroll.tsx` · `"no SCHADS classification"`
- If a worker has no confirmed classification and no employment type on their profile, payroll treats them as full-time or part-time, not casual. — *Source:* `src/lib/payroll-engine.ts` · `"casual" ? "casual" : "full_time_part_time"`

### Not available
> **Save changes** on the profile doesn't check the name, email or phone number the way the **Edit Employee** box does, and if the save fails it shows the database's own error message. Change those details with the pencil icon on the Employees list instead (NEW-staff-admin-people-14).

### Related
- [Add an employee](#add-an-employee)
- [Edit, export or remove an employee](#edit-export-or-remove-an-employee)

### Help guide
```help-guide
id: set-schads-level
version: 1
keywords: [schads, level, award, casual, part time, full time, employment type, classification]
roles: [platform_admin, company_admin, manager]
modules: [hr]
surface: desktop
route: /hr
```
