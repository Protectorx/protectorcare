---
title: What employees and viewers can open
personas: [staff_employee]
roles: [employee, viewer]
modules: [time-off, attendances]
routes: [/dashboard, /time-off, /attendances, /settings]
sources:
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/lib/provider-workspace.ts
  - src/components/CommandPalette.tsx
  - src/components/AppLayout.tsx
  - src/components/AccountMenu.tsx
  - src/components/ProtectedRoute.tsx
  - src/App.tsx
  - src/pages/Login.tsx
  - src/lib/coordination.ts
  - src/pages/WorkerPortal.tsx
  - src/components/worker/WorkerTeamLinks.tsx
  - src/pages/TimeOff.tsx
  - src/lib/form-feedback.ts
  - src/pages/Attendances.tsx
  - src/lib/payroll-engine.ts
  - src/components/ui/select.tsx
  - src/pages/Settings.tsx
  - src/components/NotificationPreferences.tsx
  - src/components/security/MfaSettingsCard.tsx
  - src/contexts/AuthContext.tsx
  - supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql
  - supabase/migrations/20260723140000_module3b_leave_rpcs.sql
  - supabase/migrations/20260924130000_batchC_security.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261029152000_external_ids_and_audit_ties.sql
  - supabase/migrations/20260505144728_1db741bf-a7ac-49ab-8fc7-a53b4426f4d2.sql
covers: []
gaps: [GAP-024, GAP-026, GAP-047, GAP-055, GAP-056, NEW-staff-employee-11, NEW-staff-employee-12, NEW-staff-employee-13]
status: current
last_verified: 444becf
---

# What employees and viewers can open

Employees and viewers sign in to the back office too, but they can open far fewer pages than managers and
company admins. This page lists the pages that open for you and how to reach them, then covers what you
can do there yourself: ask for leave on the Time Off page, check in and out on the Attendances page, open
your settings, and go back to the Worker Portal. Every page below also needs its module switched on for
your organisation.

| Page | Employee | Viewer |
|---|---|---|
| Worker Portal | Your home page. Account menu → **Worker portal** | Doesn't open |
| Dashboard | Sends you on to the Worker Portal | Your home page |
| Knowledge Base | Sidebar | Sidebar |
| Team Chat | Sidebar | Doesn't open |
| Communications, Worker Training, Live Chat | Ctrl/Cmd+K → **Navigation** | Sidebar |
| Leave Management (the Time Off page), Attendances | Ctrl/Cmd+K → **Navigation** | Ctrl/Cmd+K → **Navigation** |
| Settings | Account menu → **Profile & settings** | Account menu → **Profile & settings** |

Employees who coordinate participants also get Coordination: see [In-house coordination](coordination.md).
Almost every other back-office page is for managers and admins, and returns you to your home page with no
message.

> Not available: Time Off and Attendances keep you to your own records only when your login is linked to a
> staff record. A login with no linked staff record, which is usual for a viewer, sees every leave request
> and every attendance in the organisation, and the tick, the cross and **Check Out** go through on other
> people's records. Leave those to a manager. (NEW-staff-employee-11)

## Find the back-office pages you can open

### What it's for
Get from your home page to the back-office pages your role can use, and know which links won't open for
you. Employees start on the Worker Portal, which has no sidebar; viewers start on the Dashboard.

### Who can do this
- Employees and viewers. A login whose only staff role is employee starts on the Worker Portal, or on
  Coordination for a coordinator who doesn't work shifts. A viewer starts on the Dashboard.

### Before you start
- A module's page opens only when your organisation has switched that module on. If it hasn't, ask a company admin.

### Where
| You are | How to get there |
|---|---|
| Employee | Worker Portal → **Help** tab → **Knowledge Base** or **Team Chat**. Both open in the back office, with the sidebar. If your organisation has neither switched on, the Help tab shows neither card: type a page's address instead, for example `/time-off`. |
| Viewer | Your home page, the Dashboard, already has the sidebar. |

Page: `/dashboard` (viewers), `/time-off`, `/attendances` and `/settings`, among others

### Steps
1. If you're an employee, open the **Help** tab on the Worker Portal.
2. Click **Knowledge Base** or **Team Chat**. The page opens with the back-office sidebar on the left and the top bar above it.
3. To open a page in your sidebar, click it.
4. To open a page that isn't in your sidebar, such as **Leave Management** or **Attendances**, press Ctrl+K (⌘K on a Mac).
5. Without typing anything, choose the page from the **Navigation** list.

### What you see after
- An employee's sidebar lists **Worker Portal**, **Team Chat** and **Knowledge Base**, plus **Coordination** if you coordinate participants.
- A viewer's sidebar can list pages under **Care Operations**, **Sales & CRM**, **Operations**, **Communications** and **AI & Automation**. Under **Communications**, everything except **Team Chat** opens for you; nothing in the other groups does (see Not available).
- The **Navigation** list shows every module, whatever your role. A page your role can't open returns you to your home page with no message: the Worker Portal for employees, the Dashboard for viewers.
- A page whose module is switched off shows "{module} is not switched on" instead.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{module} is not switched on" | Your organisation hasn't switched this module on, or its plan doesn't include it. | Ask a company admin. |
| "Couldn't check which modules are switched on" | Your organisation's list of modules couldn't be read, so the page can't tell whether it may open. | Click **Try again**. |
| "We couldn't load your account" | Your profile, organisation or roles couldn't be read. | Click **Try again**. If it keeps happening, click **Sign out** and sign in again. |

### Rules behind it
- A login whose only staff role is employee gets the Worker Portal, Team Chat and Knowledge Base links and nothing else from the module list. — *Source:* `src/components/AppSidebar.tsx` · `"const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings", "discuss", "knowledge"]);"`
- Viewers don't get the Finance, Human Resources or Platform groups, so Leave Management and Attendances, which sit under Human Resources, aren't in their sidebar. — *Source:* `src/components/AppSidebar.tsx` · `"const MANAGER_ONLY_GROUPS = new Set<GroupKey>(["finance", "hr", "platform"]);"` ; `src/lib/modules.ts` · `"route: "/time-off", category: "hr""`
- A page that doesn't admit your role sends you to your home page without a message: the Worker Portal (or Coordination) for employees, the Dashboard for viewers. — *Source:* `src/components/ProtectedRoute.tsx` · `"return <Navigate to={landingRouteForRoles(roles)} replace />;"` ; `src/pages/Login.tsx` · `"if (roles.includes("employee")) return employeeHomeRoute(coordination);"` ; `src/lib/coordination.ts` · `"if (access && access.active_assignments > 0 && !access.is_support_worker) return "/coordination";"`
- The Dashboard sends a login whose only staff role is employee on to the Worker Portal or Coordination. — *Source:* `src/App.tsx` · `"if (isEmployeeOnly) return <Navigate to={employeeHomeRoute(coordination)} replace />;"`
- Most pages in a viewer's sidebar are for managers and admins only; Team Chat admits employees but not viewers. — *Source:* `src/App.tsx` · `"<Route path="/client-management" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}>"` ; `src/App.tsx` · `"roles={["platform_admin", "company_admin", "manager", "employee"]}><TeamChat />"`
- The Ctrl+K Navigation list is every installed module, whatever your role. — *Source:* `src/components/CommandPalette.tsx` · `"const modules = useMemo(() => getInstalledModules(), []);"`
- The Worker Portal's Help tab links to Team Chat and Knowledge Base when those modules are switched on, because the Worker Portal has no sidebar. — *Source:* `src/components/worker/WorkerTeamLinks.tsx` · `"/worker has no app sidebar"` ; `src/components/worker/WorkerTeamLinks.tsx` · `"isModuleEnabled("knowledge") && { to: "/knowledge-base""`
- When neither Team Chat nor Knowledge Base is switched on, the Help tab shows neither card. — *Source:* `src/components/worker/WorkerTeamLinks.tsx` · `"if (links.length === 0) return null;"`
- Ctrl/Cmd+K works only on pages with the back-office sidebar and top bar, not on the Worker Portal. — *Source:* `src/components/AppLayout.tsx` · `"<CommandPalette />"`

### Not available
> A viewer's sidebar lists pages that don't open for viewers: everything under **Care Operations**, **Sales & CRM**, **Operations** and **AI & Automation**, and **Team Chat** under **Communications**. Choosing one returns you to the Dashboard with no message. **Leave Management** and **Attendances** are open to employees and viewers, but they sit in the **Human Resources** group, which neither role's sidebar shows (GAP-024).
>
> The **Open Modules** and **Upgrade plan** buttons on a "{module} is not switched on" screen are for company admins. They return employees and viewers to their home page (GAP-055).

### Related
- [Find a page that isn't in your sidebar](../shared/getting-around.md#find-a-page-that-isnt-in-your-sidebar)
- [Request leave from the back office](#request-leave-from-the-back-office)
- [Go back to the Worker Portal](#go-back-to-the-worker-portal)

## Request leave from the back office

### What it's for
Ask for annual, sick, personal or unpaid leave on the Time Off page in the back office. Employees can also
ask for leave on the Worker Portal's Leave tab, which is the usual way.

### Who can do this
- Every back-office role, when your organisation has the Leave Management module switched on. The page has no role limit.
- Employees and viewers can ask only for themselves, and only when their login is linked to a staff record. Managers, company admins and platform admins can make a request for anyone in the organisation.

### Before you start
- Your organisation has the **Leave Management** module switched on.
- Your login is linked to your staff record. This happens when you sign in, if your organisation has a staff record for you in HR with the email address you sign in with.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Leave Management** |
| Manager | Sidebar → **Human Resources** → **Leave Management** |
| Employee | Worker Portal → **Help** tab → **Knowledge Base** or **Team Chat** (whichever is shown), then Ctrl/Cmd+K → **Navigation** → **Leave Management**. Ctrl/Cmd+K doesn't work on the Worker Portal itself. If neither card shows, type the address `/time-off` instead. |
| Viewer | Ctrl/Cmd+K → **Navigation** → **Leave Management** |

Page: `/time-off` (the page is titled Time Off)

### Steps
1. Open the Time Off page. `→ /time-off`
2. Click **New Request**.
3. In **Employee**, choose the person the leave is for. Unless you're a manager or admin, the only name in the list is your own.
4. In **Type**, choose **Annual**, **Sick**, **Personal** or **Unpaid**. It starts on **Annual**.
5. Choose the **Start Date** and the **End Date**.
6. If you like, type a **Reason**.
7. Click **Submit**.

### What you see after
- A message confirms that the leave request was created, and the form closes.
- The request is at the top of the list with the status **pending**. A manager, company admin or platform admin approves or rejects it.
- The tick and cross beside a pending request are for those reviewers. With a linked staff record, clicking the tick on your own request is refused. If you click the cross, your request is marked **rejected** straight away and can't be reopened, so you would need to make a new request.
- If you have a staff record, the list and the counts above it show only your own requests.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Select an employee" | No name was chosen in **Employee**. | Choose the person the leave is for in **Employee**. |
| "No employees yet — add one in HR first" | The **Employee** list is empty: your login isn't linked to a staff record. | Ask a manager or company admin to add a staff record for you in HR with the email address you sign in with, then sign in again. |
| "Start date is required" | **Start Date** is empty. | Choose a start date. |
| "End date is required" | **End Date** is empty. | Choose an end date. |
| "End date must be on or after start date" | The end date is before the start date. | Choose an end date on or after the start date. |
| "You don't have permission to {action} this {item}. Ask an administrator for access." | You clicked the tick on your own request. A login linked to a staff record can't approve leave unless it is a manager, company admin or platform admin. | Leave the request for a reviewer. |

### Rules behind it
- The form checks in your browser that a person and both dates are chosen, and that the end date isn't before the start date. — *Source:* `src/pages/TimeOff.tsx` · `"path: ["end_date"], message: "End date must be on or after start date""`
- Unless you're a manager, company admin or platform admin, the Employee list holds only the staff record your login is linked to. — *Source:* `supabase/migrations/20260924130000_batchC_security.sql` · `"OR id = public.my_employee_id()"`
- Your login is linked, when you sign in, to the one unlinked staff record in your organisation with the same email address. — *Source:* `src/contexts/AuthContext.tsx` · `"dbUntyped.rpc("link_my_employee_record")"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"and lower(e2.email) = v_email"`
- With a staff record, you see and write only your own leave requests. — *Source:* `supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql` · `"'leave_requests','payslips','shift_pay'"` ; `supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql` · `"employee_id = public.my_employee_id()"`
- A new request is saved as pending, newest first in the list. — *Source:* `supabase/migrations/20260308130714_ee9c20cc-7c48-4fda-a889-76f4c259a42e.sql` · `"status leave_status NOT NULL DEFAULT 'pending',"` ; `src/pages/TimeOff.tsx` · `".order("created_at", { ascending: false })"`
- A login linked to a staff record can't set a request to approved unless it is a manager, company admin or platform admin. The block doesn't apply to a login with no linked staff record (see the callout at the top of this page). — *Source:* `supabase/migrations/20260723140000_module3b_leave_rpcs.sql` · `"OR public.my_employee_id() IS NULL OR status <> 'approved'"`
- The tick and cross show only on pending requests, so a rejected request can't be reopened from this page. — *Source:* `src/pages/TimeOff.tsx` · `"{l.status === "pending" && ("`
- If your organisation has an active approval flow for leave, the new request also starts it, with its length in business days; with no flow, nothing else happens. — *Source:* `src/pages/TimeOff.tsx` · `"business days is passed as the amount so duration-gated steps"` ; `supabase/migrations/20261029152000_external_ids_and_audit_ties.sql` · `"IF v_wf.id IS NULL THEN RETURN NULL; END IF;"`

### Not available
> The Time Off page has no family and domestic violence leave type. Employees can choose it on the Worker Portal's **Leave** tab, whose list of leave types differs from this page's (GAP-047). The sidebar link is named **Leave Management** but opens a page titled Time Off (GAP-026), and employees and viewers have no sidebar link to it (GAP-024). There is no way to withdraw a request (NEW-staff-employee-12).
>
> When your login isn't linked to a staff record, the empty **Employee** list says "No employees yet — add one in HR first", which reads as if your organisation has no staff. The real cause is the missing link to your staff record (NEW-staff-employee-13).

### Related
- [Check in and out on Attendances](#check-in-and-out-on-attendances)
- [Find the back-office pages you can open](#find-the-back-office-pages-you-can-open)

### Help guide
```help-guide
id: request-time-off
version: 1
keywords: [leave, time off, annual leave, sick, sick leave, personal leave, unpaid leave, leave request, request leave]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: [time-off]
surface: desktop
route: /time-off
```

## Check in and out on Attendances

### What it's for
Record when you start and finish work on the Attendances page, a simple check-in and check-out log. It
isn't how you check in to a client's shift: do that on the Worker Portal or the worker phone app, and
don't record the same time here as well. Payroll pays the hours recorded on this page.

### Who can do this
- Every back-office role, when your organisation has the Attendances module switched on. The page has no role limit.
- Employees and viewers need their login linked to a staff record to check in, and then they can check in and out only themselves. Managers, company admins and platform admins can check in anyone.

### Before you start
- Your organisation has the **Attendances** module switched on.
- Your login is linked to your staff record. This happens when you sign in, if your organisation has a staff record for you in HR with the email address you sign in with.
- The time isn't a client shift that you also check in to on the Worker Portal or the worker phone app. Payroll counts both, so the same work recorded in both places is paid twice.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Attendances** |
| Manager | Sidebar → **Human Resources** → **Attendances** |
| Employee | Worker Portal → **Help** tab → **Knowledge Base** or **Team Chat** (whichever is shown), then Ctrl/Cmd+K → **Navigation** → **Attendances**. Ctrl/Cmd+K doesn't work on the Worker Portal itself. If neither card shows, type the address `/attendances` instead. |
| Viewer | Ctrl/Cmd+K → **Navigation** → **Attendances** |

Page: `/attendances`

### Steps
1. Open the Attendances page. `→ /attendances`
2. At the top right, open **Select employee** and choose the person checking in. Unless you're a manager or admin, the only name in the list is your own.
3. Click **Check In**.
4. When you finish, find your row in the list, which shows **Active** under **Check Out**.
5. Click **Check Out** in that row.

### What you see after
- "Checked in" — a row appears at the top of the list with your check-in time and **Active** in the **Check Out** column.
- "Checked out" — the row shows your check-out time and the hours between check-in and check-out, to two decimal places.
- If you have a staff record, the list and the counts above it (**Today**, **Open Check-ins**, **Total Records** and **Total Hours**) show only your own records. The list shows the latest 200.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Duplicate attendance: a check-in already exists for this employee within 60 seconds" | A check-in for this person was made less than a minute ago, for example by clicking **Check In** twice. | Use the row that is already there. |
| "No options yet" | The **Select employee** list is empty: your login isn't linked to a staff record. | Ask a manager or company admin to add a staff record for you in HR with the email address you sign in with, then sign in again. |
| "{module} is not switched on" | Your organisation hasn't switched the Attendances module on. | Ask a company admin. |

### Rules behind it
- **Check In** stays greyed out until a name is chosen, and the check-in time is the moment you click it. — *Source:* `src/pages/Attendances.tsx` · `"disabled={!selectedEmployee}"` ; `src/pages/Attendances.tsx` · `"check_in: new Date().toISOString()"`
- The hours are worked out in your browser, from the check-in time to the moment you click Check Out, rounded to two decimal places. — *Source:* `src/pages/Attendances.tsx` · `"Math.round(((now.getTime() - checkIn.getTime()) / 3600000) * 100) / 100"`
- A second check-in for the same person within 60 seconds of another is refused. — *Source:* `supabase/migrations/20260505144728_1db741bf-a7ac-49ab-8fc7-a53b4426f4d2.sql` · `"AND check_in > NEW.check_in - interval '60 seconds'"`
- With a staff record, you see and write only your own attendance records. — *Source:* `supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql` · `"'geofence_violations','attendances',"` ; `supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql` · `"employee_id = public.my_employee_id()"`
- A row that already has a check-out time has no Check Out button, and the list shows the latest 200 records. — *Source:* `src/pages/Attendances.tsx` · `"{!(a as any).check_out && ("` ; `src/pages/Attendances.tsx` · `".limit(200)"`
- Payroll counts every checked-out Attendances record in the pay period alongside client shift check-ins. It leaves out an Attendances record only when it has the same check-in moment as a shift check-in for the same person, so the same work recorded at different times in both places is paid twice. — *Source:* `src/lib/payroll-engine.ts` · `".from("attendances")"` ; `src/lib/payroll-engine.ts` · `"const hrDeduped = hrRows.filter((r) => !careKeys.has(key(r)));"` ; `src/lib/payroll-engine.ts` · `"same check-in instant."`

### Not available
> When your login isn't linked to a staff record, the empty **Select employee** list says "No options yet", which doesn't tell you why. The real cause is the missing link to your staff record (NEW-staff-employee-13).

### Related
- [Request leave from the back office](#request-leave-from-the-back-office)
- [Go back to the Worker Portal](#go-back-to-the-worker-portal)

### Help guide
```help-guide
id: attendance-check-in
version: 1
keywords: [attendance, attendances, check in, check out, clock on, clock off, sign in to work]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: [attendances]
surface: desktop
route: /attendances
```

## Open your settings

### What it's for
Open Settings to change your own name and picture, password, two-factor authentication, notifications and
appearance. Each tab is covered on its own page, linked under Related.

### Who can do this
- Everyone with a back-office login. Employees and viewers see the **Profile**, **Security**, **Notifications** and **Appearance** tabs, plus the tab described under Not available.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Employee or viewer | Top-right avatar (**Account menu**) → **Profile & settings** |
| Employee or viewer (another way) | The menu at the bottom of the sidebar (**Settings menu**) → **Settings & Admin** |

Page: `/settings` · Tab: **Profile** (`?tab=profile`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**).
2. Choose **Profile & settings**. `→ /settings`
3. Choose a tab: **Profile**, **Security**, **Notifications** or **Appearance**.

### What you see after
- Settings opens on the **Profile** tab, with **Profile Information** (your name and picture).
- **Security** holds **Change Password** and **Two-factor authentication (MFA)**. **Notifications** holds **Notification Preferences**. **Appearance** holds **Dark Mode** and **Language & Region**.
- The tab you choose is added to the page address, so a bookmark opens the same tab.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "We couldn't load your account" | Your profile, organisation or roles couldn't be read, so Settings can't open. | Click **Try again**. If it keeps happening, click **Sign out** and sign in again. |

### Rules behind it
- Settings opens on the Profile tab unless the address names another tab, and choosing a tab writes it into the address. — *Source:* `src/pages/Settings.tsx` · `"const activeTab = searchParams.get("tab") || "profile";"` ; `src/pages/Settings.tsx` · `"p.set("tab", v)"`
- The Company, Customize, Team, SSO and Danger Zone tabs are shown only to company admins and platform admins. — *Source:* `src/pages/Settings.tsx` · `"const isAdmin = hasRole("company_admin") || hasRole("platform_admin");"` ; `src/pages/Settings.tsx` · `"{isAdmin && <TabsTrigger value="company">Company</TabsTrigger>}"`
- Profile & settings in the Account menu opens Settings for every role. — *Source:* `src/components/AccountMenu.tsx` · `"navigate(withBypass("/settings"))"`

### Not available
> Settings also shows you a **Subscription & Billing** tab. It is about your organisation's plan and is meant for company admins: its **Upgrade Plan** (or **Manage plan**) button returns you to your home page with no message (GAP-056).

### Related
- [Change your name or profile picture](../shared/profile-notifications-appearance.md#change-your-name-or-profile-picture)
- [Change your password](../shared/sign-in-and-mfa.md#change-your-password)
- [Turn on two-factor authentication](../shared/sign-in-and-mfa.md#turn-on-two-factor-authentication)
- [Set your notification preferences](../shared/profile-notifications-appearance.md#set-your-notification-preferences)

## Go back to the Worker Portal

### What it's for
Return from a back-office page to the Worker Portal, where your shifts, timesheets, leave and payslips
are.

### Who can do this
- Logins with the employee role. The **Worker portal** link in the Account menu appears only for them.

### Before you start
- Your organisation has the **Client Management** module switched on. The Worker Portal depends on it.

### Where
| You are | How to get there |
|---|---|
| Employee | Top-right avatar (**Account menu**) → **Worker portal**, or Sidebar → **Care Operations** → **Worker Portal** |

Page: the Worker Portal (its own screen, without the back-office sidebar)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**).
2. Choose **Worker portal**.

### What you see after
- The Worker Portal opens with "Welcome, {name}" at the top.
- It has no back-office sidebar or top bar. To come back to the back office, open its **Help** tab and click **Knowledge Base** or **Team Chat**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Account Inactive" | Your staff record is marked inactive. | Ask your administrator to restore it. |
| "No employee record matches your email address." | Your login isn't linked to a staff record, and none in HR has the email address you sign in with. | Ask a manager or company admin to add a staff record for you with that email address. |
| "{module} is not switched on" | Your organisation hasn't switched Client Management on, which the Worker Portal needs. | Ask a company admin. |

### Rules behind it
- The Worker portal link appears in the Account menu only for logins with the employee role. — *Source:* `src/components/AccountMenu.tsx` · `"const isEmployee = hasRole("employee");"` ; `src/components/AccountMenu.tsx` · `"{isEmployee && ("`
- The Worker Portal admits employees, company admins and platform admins, and needs the Client Management module. — *Source:* `src/App.tsx` · `"<Route path="/worker" element={<ProtectedRoute requiredRoles={["employee", "company_admin", "platform_admin"]} moduleId="client-management">"`
- An inactive staff record can't use the Worker Portal. — *Source:* `src/pages/WorkerPortal.tsx` · `"Your employee record is currently inactive. Please contact your administrator to restore access."`
- The Worker Portal's Help tab links back to Team Chat and Knowledge Base. — *Source:* `src/pages/WorkerPortal.tsx` · `"<WorkerTeamLinks />"`

### Related
- [Find the back-office pages you can open](#find-the-back-office-pages-you-can-open)
- [In-house coordination](coordination.md)
