---
title: Getting around ProtectorCare
personas: [staff_admin, staff_employee]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
routes: [/dashboard, /settings]
sources:
  - src/components/GlobalSearch.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/components/ProtectedRoute.tsx
  - src/components/TrialGate.tsx
  - src/pages/Admin.tsx
  - src/components/AccountMenu.tsx
  - src/components/help/HelpAssistant.tsx
  - src/components/AppLayout.tsx
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/lib/provider-workspace.ts
  - src/lib/search/record-search.ts
  - src/components/admin/GlobalControlWizard.tsx
  - src/components/NotificationCenter.tsx
  - src/components/MessagingLauncher.tsx
  - src/components/OfflineIndicator.tsx
  - src/components/SegmentSwitcher.tsx
  - src/lib/trial.ts
  - src/components/admin/DeletionRecoveryBanner.tsx
  - src/components/DemoModeBanner.tsx
  - src/lib/demo-seed-status.ts
  - src/components/BetaIntegrationsBanner.tsx
  - src/components/entities/WorkerInvitationsBanner.tsx
  - src/lib/mobile-redirect.ts
  - src/pages/Login.tsx
  - src/App.tsx
  - src/lib/search/module-search.ts
  - src/hooks/use-tenant-modules.ts
  - src/lib/module-tiers.ts
  - src/pages/AuditReports.tsx
  - src/components/ui/sidebar.tsx
  - src/pages/SubcontractorClaims.tsx
  - src/components/worker/WorkerTeamLinks.tsx
  - src/pages/WorkerPortal.tsx
covers: [NAV-01]
gaps: [GAP-006, GAP-011, GAP-012, GAP-015, GAP-016, GAP-020, GAP-024, GAP-026, GAP-055, NEW-shared-11, NEW-shared-12, NEW-shared-13, NEW-shared-14, NEW-shared-15, NEW-shared-16, NEW-shared-31]
status: current
last_verified: 444becf
---

# Getting around ProtectorCare

This page covers the parts of the back office that are on every page: the bar across the top, the
sidebar and the menu at its foot, the two ways to search, the banners that can appear, and the screens
you see when a page won't open. It is for everyone with a back-office login. The sidebar does not list
every page you can open, so this page also says how to reach the pages it leaves out (GAP-016).

## Use the bar at the top of the page

### What it's for
Get to search, shortcuts, notifications and your account from the bar across the top of every
back-office page. The same bar has the button that shrinks or opens the sidebar.

### Who can do this
- Everyone with a back-office login. The bar is part of the page layout, so every role has it; only some
  of its menu items change with your role.

### Before you start
Nothing is needed first. The Worker Portal has its own screen without this bar.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The bar across the top of every page that shows the sidebar |

Page: `/dashboard` and every other back-office page

### Steps
1. Click **Toggle sidebar** at the left of the bar to shrink the sidebar to icons or open it again. Ctrl+B (⌘B on a Mac) does the same.
2. Click in **Search modules, records...** to look for a page or a record.
3. Click the **Control Wizard** icon on the right for shortcuts to set-up and data pages.
4. Click the bell (**Notifications**) to read your notifications.
5. Click your avatar (**Account menu**) and choose **Profile & settings**, another item your role has, or **Sign out**.
6. Use the round buttons at the bottom right of the page to open **Messages** or the help assistant.

### What you see after
- The sidebar stays the way you left it, open or shrunk, the next time you open a page.
- The **Account menu** shows your name, email address, organisation and role, for example **Admin**, **Manager**, **Employee** or **Viewer**. **Worker portal** appears only if you have the employee role, and **Subscription** and **Install app** only for company admins and platform admins.
- A status chip appears beside the bell only when something needs attention, for example "Offline" when you lose your connection, or a count of changes waiting to sync.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Cached data is over 24 hours old — connect to refresh" | You're offline, and the page is showing data saved on this device more than a day ago. | Reconnect to the internet. |

### Rules behind it
- Whether the sidebar is open or shrunk is kept in a browser cookie, so it survives a reload. — *Source:* `src/components/AppLayout.tsx` · `"const SIDEBAR_COOKIE_NAME = "sidebar:state";"`
- Ctrl+B (⌘B on a Mac) opens or shrinks the sidebar. — *Source:* `src/components/ui/sidebar.tsx` · `"const SIDEBAR_KEYBOARD_SHORTCUT = "b";"`
- The Control Wizard is shown to every role. Only its Delete Organisation shortcut is limited to admins, and its App Store shortcut to the PRTCAS organisation. — *Source:* `src/components/admin/GlobalControlWizard.tsx` · `".filter((item) => !("adminOnly" in item && item.adminOnly) || isAdmin)"` ; `src/components/admin/GlobalControlWizard.tsx` · `".filter((item) => !("platformOnly" in item && item.platformOnly) || isPlatformTenant)"`
- The Subscription and Install app items are for company admins and platform admins only. — *Source:* `src/components/AccountMenu.tsx` · `"const isAdmin = devBypass || hasRole("company_admin") || hasRole("platform_admin");"`
- The status chip is hidden while you are online with nothing queued and no stale data. — *Source:* `src/components/OfflineIndicator.tsx` · `"if (isOnline && !isReconnecting && totalIssues === 0 && !staleCacheWarning) return null;"`

### Not available
> Some Control Wizard shortcuts don't do what their names suggest. **Create Organisation** and **Users & Permissions** just open Settings (GAP-012). **Delete Organisation** opens Settings too, not its danger tab (NEW-shared-13). **Unsubscribe** opens the email-unsubscribe page and does not cancel your subscription; company admins cancel from **Subscription** in the **Account menu** instead (GAP-011). A shortcut to a page your role can't open returns you to your home page with no message.

### Related
- [Search for a page or a record](#search-for-a-page-or-a-record)
- [Open the menu at the bottom of the sidebar](#open-the-menu-at-the-bottom-of-the-sidebar)
- [Read and clear notifications](messages-and-notifications.md#read-and-clear-notifications)
- [Send a secure message](messages-and-notifications.md#send-a-secure-message)
- [Ask the help assistant how to do something](help-assistant.md#ask-the-help-assistant-how-to-do-something)
- [Set your notification preferences](profile-notifications-appearance.md#set-your-notification-preferences). The switches don't stop any notification yet, although the hand-written guide `notification-preferences` says they do (NEW-shared-31).

## Find your way around the sidebar

### What it's for
Open the pages your role uses from the sidebar on the left. What it lists depends on your role and on
the modules your organisation has switched on.

### Who can do this
- Everyone with a back-office login. Company admins, managers, employees and viewers each get a
  different sidebar, chosen from their role.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The panel on the left of every back-office page. On a phone, tap **Toggle sidebar** to open it. |

Page: `/dashboard` and every other back-office page

### Steps
1. Read the heading at the top of the sidebar: your organisation's name, and under it **Tenant Admin**, **Provider Operations**, **Employee** or **Viewer**.
2. Click a link in one of the groups to open that page.
3. Check the number beside a link, if there is one: it counts the items waiting for you on that page. Beside **Apps & modules** it counts the modules your organisation has switched on.
4. When the sidebar is shrunk to icons, point at an icon to see its name.

### What you see after
- Company admins (**Tenant Admin**) get the groups **Care Operations**, **Finance**, **Human Resources**, **Sales & CRM**, **Operations**, **Communications**, **AI & Automation** and **Platform**. A group shows only when it has something in it, and a module's link shows only when the module is switched on.
- Managers (**Provider Operations**) see "{plan} plan — features follow billing" above a shorter sidebar. Its **Care Operations** group holds **Intake pipeline**, **Care plan intake**, **Service agreements**, **Roster builder**, **Compliance register**, **Costing & invoicing**, **Capacity** and **Plan reviews**, each shown only when its module is on. Then come **Portals**, the module groups, and **Apps & modules** under **Platform**.
- Employees see **Worker Portal**, **Team Chat** and **Knowledge Base**, each only when its module is on, plus **Coordination** if they coordinate participants. The Worker Portal opens on its own screen, without the sidebar.
- Viewers don't get the **Finance**, **Human Resources** or **Platform** groups.
- PRTCAS operators also see **Signed in as**, which switches the sidebar between the PRTCAS view and their organisation's view.

### If something goes wrong
If a link in your sidebar takes you straight back to your home page, that page is not open to your role.
See [Work out why a page won't open](#work-out-why-a-page-wont-open).

### Rules behind it
- A module's link appears only when your organisation has switched that module on. — *Source:* `src/components/AppSidebar.tsx` · `".filter((m) => m.status === "installed" && (isReadOnly || isModuleEnabled(m.id)))"`
- The Finance, Human Resources and Platform groups are hidden from anyone below manager. — *Source:* `src/components/AppSidebar.tsx` · `"const MANAGER_ONLY_GROUPS = new Set<GroupKey>(["finance", "hr", "platform"]);"`
- A login with the employee role and no manager or admin role gets the Worker Portal, Team Chat and Knowledge Base links and nothing else from the module list. — *Source:* `src/components/AppSidebar.tsx` · `"const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings", "discuss", "knowledge"]);"`
- A manager who is not also a company admin gets the shorter Provider Operations sidebar. — *Source:* `src/components/AppSidebar.tsx` · `"const isProviderOps = !devBypass && !isReadOnly && !isWorkerOnly && roles.includes("manager") && !isAdmin"` ; `src/components/AppSidebar.tsx` · `"if (roles.includes("manager")) return "Provider Operations";"`
- A manager's sidebar never shows modules whose pages only company admins can open. — *Source:* `src/lib/provider-workspace.ts` · `"Modules whose routes are gated to tenant admins — a manager's sidebar must not advertise them."`

### Not available
> The sidebar doesn't list every page you can open: see [Find a page that isn't in your sidebar](#find-a-page-that-isnt-in-your-sidebar) (GAP-016). Viewers see links such as **Client Management** and **Rostering** that return them to the Dashboard, because those pages are for managers and admins (GAP-024). **Accounting** opens a page titled Finance, and **Leave Management** opens a page titled Time Off (GAP-026).

### Related
- [Find a page that isn't in your sidebar](#find-a-page-that-isnt-in-your-sidebar)
- [Use the back office on a phone](#use-the-back-office-on-a-phone)

## Open the menu at the bottom of the sidebar

### What it's for
Reach Settings and your organisation's set-up pages from the menu under your name at the bottom of the
sidebar. The sign-out button and the care segment switcher are there too.

### Who can do this
- Everyone with a back-office login. Company admins see more links than other roles.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The bottom of the sidebar: your name, with the arrow (**Settings menu**) beside it |

Page: every back-office page

### Steps
1. Click your name at the bottom of the sidebar, or the arrow beside it (**Settings menu**).
2. Choose **Settings & Admin** to open Settings. `→ /settings`
3. Or, as a company admin, choose **Care Services**, **Integrations**, **Email domain** or **App Store**.
4. Click **Sign out** under your name when you have finished.
5. If your organisation runs more than one care segment, click the segment button beside **Sign out** and choose one under **Active care segment**.

### What you see after
- Company admins see **Settings & Admin**, **Care Services**, **Integrations**, **Email domain** and **App Store**. Managers, employees and viewers see **Settings & Admin** and **App Store**.
- **Settings & Admin** opens Settings, not the Admin page. See [Open the Admin page](#open-the-admin-page).
- The line under your name reads "{organisation} · tenant admin" for a company admin and "{organisation} · manager" for a manager.
- When the sidebar is shrunk to icons, clicking the building icon at the bottom opens the sidebar and this menu. **Sign out** and the segment button show only while the sidebar is open.

### If something goes wrong
If **App Store** takes you back to your home page, it isn't open to your role. See Not available below.

### Rules behind it
- Care Services, Integrations and Email domain are hidden from anyone who isn't a company admin or platform admin. — *Source:* `src/components/AppSidebar.tsx` · `"const ADMIN_ONLY_QUICK_LINKS = new Set(["care-services", "integrations", "email-domain"]);"`
- The App Store opens only for company admins and platform admins, and for staff of the PRTCAS organisation. Everyone else is sent to the Dashboard, which then sends employees on to their own home page. — *Source:* `src/App.tsx` · `"if (!tenant.is_platform && !hasRole("company_admin") && !hasRole("platform_admin")) {"`
- The segment switcher appears only when your organisation has more than one care segment. — *Source:* `src/components/SegmentSwitcher.tsx` · `"if (!hasMultiple || !activeSegment) return null;"`
- Signing out ends your session and opens the sign-in page. — *Source:* `src/components/AppSidebar.tsx` · `"navigate("/login");"`
- Opening the menu from the icon rail opens the sidebar too. — *Source:* `src/components/AppSidebar.tsx` · `"if (tenantMenuOpen && collapsed) {"`

### Not available
> Managers, employees and viewers outside the PRTCAS organisation see **App Store** in this menu, but it returns them to their home page with no message. Ask a company admin to switch a module on (GAP-015).

### Related
- Guide `enable-module`
- [Open the Admin page](#open-the-admin-page)

## Search for a page or a record

### What it's for
Find a page by its name, or a client, staff member, care plan or invoice, without going through the
sidebar. There are two ways: the search box in the top bar, and the search window that Ctrl+K (⌘K on a
Mac) opens.

### Who can do this
- Everyone with a back-office login. Record results include only the records your own access lets you
  read.

### Before you start
- To search records, type at least 2 characters.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The search box at the left of the top bar, or Ctrl+K (⌘K on a Mac) on any back-office page |

Page: `/dashboard` and every other back-office page

### Steps
1. Click the search box (**Search modules, records...**) in the top bar.
2. Type part of a page's name, or at least 2 characters of a name or number.
3. Choose a page under **Modules**, or a record under **Clients**, **Staff**, **Care plans** or **Invoices**.
4. Or press Ctrl+K (⌘K on a Mac) to open the search window (**Search anything… modules, customers, invoices (⌘K)**).
5. With nothing typed there, choose a page from the **Navigation** list; type 2 or more characters to search records instead.
6. Press Esc to close either search.

### What you see after
- The search box lists up to 6 matching pages, then the matching records. It lists only modules your organisation has switched on, and leaves out pages kept from your role, such as **Admin** for anyone who isn't a company admin.
- With the employee role and no manager or admin role, the search box offers only **Worker Portal** and **Settings** from the pages. Use the Ctrl+K window for the rest.
- For company admins, managers and platform admins, choosing a staff member opens their employee page. Choosing a client or a care plan opens Client Management, and an invoice opens Finance; find the record on that page. For employees and viewers, see Not available.
- The **Navigation** list in the Ctrl+K window is the same for everyone: it shows every module in ProtectorCare, including modules your organisation hasn't switched on and pages your role can't open.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No matches for '{search}'" | None of the pages the search box offers you, and no record you can read, matches what you typed. | Check the spelling, or type fewer characters. |
| "Record search unavailable" | The record search failed. Page results still show. | Try again in a moment. |
| "Record search unavailable — modules still work." | The record search failed in the Ctrl+K window. | Choose a page from **Navigation**, or try again later. |
| "No results found." | Nothing in the Ctrl+K window matches what you typed. | Type fewer characters, or use the search box instead. |

### Rules behind it
- The search box offers only modules your organisation has switched on, and hides admin-only pages from everyone else. — *Source:* `src/lib/search/module-search.ts` · `"if (!readOnly && !ctx.isModuleEnabled(m.id)) return false;"` ; `src/lib/search/module-search.ts` · `"if (ADMIN_ONLY_IDS.has(m.id) && !isAdmin) return false;"`
- A login with the employee role and no manager or admin role gets only the Worker Portal and Settings in the search box. — *Source:* `src/lib/search/module-search.ts` · `"const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings"]);"`
- The Ctrl+K window lists every installed module, without checking your organisation's modules or your role. — *Source:* `src/components/CommandPalette.tsx` · `"const modules = useMemo(() => getInstalledModules(), []);"` ; `src/lib/modules.ts` · `"return MODULE_REGISTRY.filter((m) => m.status === "installed");"`
- The Navigation list shows only while fewer than 2 characters are typed. — *Source:* `src/components/CommandPalette.tsx` · `"{debouncedQuery.length < 2 && ("`
- Record search runs with your own access and needs at least 2 characters. — *Source:* `supabase/migrations/20260923120000_global_search.sql` · `"security invoker"` ; `src/lib/search/record-search.ts` · `"export const MIN_RECORD_QUERY = 2;"`
- A client or care plan result links to Client Management, a staff result to that person's employee page, and an invoice to Finance. All three pages admit only managers, company admins and platform admins, but the record search runs for every role. — *Source:* `supabase/migrations/20260923120000_global_search.sql` · `"'/client-management'::text as route"` ; `supabase/migrations/20260923120000_global_search.sql` · `"'/hr/employees/' || e.id::text"` ; `src/App.tsx` · `"<Route path="/finance" element={<ModuleRoute moduleId="finance" roles={MANAGER_ROLES}>"` ; `src/App.tsx` · `"<Route path="/hr/employees/:id" element={<ModuleRoute moduleId="hr" roles={MANAGER_ROLES}>"`

### Not available
> Viewers can see pages in the search box, such as **Client Management**, that send them back to the Dashboard, because those pages are for managers and admins (GAP-024). With the employee role only, the search box leaves out Team Chat and the Knowledge Base, although your sidebar shows both: use the sidebar or the Ctrl+K window (NEW-shared-12). Company admins outside PRTCAS don't get **App Store** in the search box, although the menu at the bottom of the sidebar opens it (NEW-shared-11).
>
> Employees and viewers get record results too, under **Clients**, **Staff**, **Care plans** and **Invoices**, but every one of them opens a page for managers and admins. Choosing a record result returns you to your home page with no message (NEW-shared-16).

### Related
- [Find a page that isn't in your sidebar](#find-a-page-that-isnt-in-your-sidebar)
- [Open the Admin page](#open-the-admin-page)

## Find a page that isn't in your sidebar

### What it's for
Open a page that your sidebar doesn't list, using the search box, Ctrl/Cmd+K, a notification or the
page's address. Managers need this most: their sidebar leaves out Client Management, Rostering, Helpdesk
and several finance and compliance pages that they can still open. Company admins' sidebar leaves out the
Provider Operations pages, such as Roster builder and Plan reviews.

### Who can do this
- Everyone with a back-office login. Whether the page then opens depends on the roles it admits and,
  for a module's page, on whether your organisation has switched the module on.
- The in-app guide for this task is shown to company admins, managers and platform admins.

### Before you start
- The page must be open to your role. If it isn't, choosing it returns you to your home page with no message.
- A module's page opens only when your organisation has switched that module on.

### Where
| You are | How to get there |
|---|---|
| Manager | The search box, or Ctrl/Cmd+K → **Navigation**, for **Client Management**, **Rostering**, **Helpdesk** and **Timesheets**. Neither search lists the other pages your sidebar leaves out. Open **Ops Inbox**, **Form Submissions**, **Audit Reports**, **Subcontractor Claims** and **Worker support** from a notification about them. **Billing Ops** opens from **Pay in Billing Ops (2 approvers)** on **Subcontractor Claims**, shown when a payment needs two approvers. If you coordinate participants, **Coordination** and **Job board approvals** open from your coordination notifications. **Restricted payments** and **Reportable incidents** have no link anywhere: type the address (see Not available). |
| Company admin | **Intake pipeline**, **Care plan intake**, **Service agreements**, **Roster builder**, **Compliance register**, **Costing & invoicing**, **Capacity**, **Plan reviews** and **Audit Reports** aren't in your sidebar, and neither search lists them. Open one from a notification about it, or type its address (see Not available). The Admin page opens from Ctrl/Cmd+K: see [Open the Admin page](#open-the-admin-page). |
| Employee or viewer | Ctrl/Cmd+K → **Navigation** → **Leave Management** (the Time Off page) or **Attendances**. The search box doesn't list these for you. Ctrl/Cmd+K doesn't work on the Worker Portal, so an employee first opens **Knowledge Base** or **Team Chat** from the Worker Portal's **Help** tab. |

Page: `/dashboard` and every other back-office page

### Steps
1. Click the search box at the top of the page (**Search modules, records...**) and type part of the page's name.
2. Choose the page under **Modules**.
3. If it isn't listed, press Ctrl+K (⌘K on a Mac) and, without typing anything, choose the page from the **Navigation** list.
4. For a page that isn't a module, such as **Subcontractor Claims** or **Ops Inbox**, click the link in a notification about it.
5. If nothing links to the page, type its address in your browser's address bar, for example `/admin/restricted-payments`, and press Enter.

### What you see after
- The page opens if your role and your organisation's modules allow it.
- If its module is switched off, you see "{module} is not switched on" in place of the page.
- If the page isn't open to your role, you are returned to your home page with no message: the Dashboard for company admins, managers and viewers, or the Worker Portal (or Coordination) for employees.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{module} is not switched on" | Your organisation hasn't switched this module on, or your plan doesn't include it. | Company admins: click **Open Modules**, or **Upgrade plan** if your plan doesn't include it. Everyone else: ask a company admin. |
| "Couldn't check which modules are switched on" | Your organisation's list of modules couldn't be read, so the page can't tell whether it is allowed. | Click **Try again**. |

### Rules behind it
- The search box leaves out modules that are switched off and admin-only pages. — *Source:* `src/lib/search/module-search.ts` · `"if (!readOnly && !ctx.isModuleEnabled(m.id)) return false;"` ; `src/lib/search/module-search.ts` · `"if (ADMIN_ONLY_IDS.has(m.id) && !isAdmin) return false;"`
- The Ctrl+K Navigation list is every installed module, whatever your role. — *Source:* `src/components/CommandPalette.tsx` · `"const modules = useMemo(() => getInstalledModules(), []);"`
- A manager's sidebar is built from a fixed list whose module groups leave out Client Management, Rostering, Helpdesk and Timesheets. — *Source:* `src/lib/provider-workspace.ts` · `"label: "Care modules", moduleIds: ["manager-dashboard", "sil-homes", "auditor-portal", "field-service", "appointments"]"`
- Pages such as Billing Ops are fixed sidebar links, not modules, so neither search lists them; managers don't get those links because they have the Provider Operations sidebar. — *Source:* `src/components/AppSidebar.tsx` · `"{ id: "billing-ops", label: "Billing Ops", icon: Banknote, route: "/admin/billing-ops", group: "finance", lead: true, show: umbrella },"`
- The Provider Operations pages (Intake pipeline to Plan reviews) are linked only from the Provider Operations sidebar, which company admins never get, although their routes admit company admins. — *Source:* `src/components/AppSidebar.tsx` · `"const isProviderOps = !devBypass && !isReadOnly && !isWorkerOnly && roles.includes("manager") && !isAdmin"` ; `src/lib/provider-workspace.ts` · `"{ id: "roster", label: "Roster builder", route: "/ops/roster", moduleId: "planning", badge: "roster" },"` ; `src/App.tsx` · `"<Route path="/ops/roster" element={<ModuleRoute moduleId="planning" roles={MANAGER_ROLES}>"`
- Outside the sidebar, the only link to Billing Ops is the button on Subcontractor Claims for a payment that needs two approvers. — *Source:* `src/pages/SubcontractorClaims.tsx` · `"<Link to="/admin/billing-ops">Pay in Billing Ops (2 approvers)</Link>"`
- A role a page doesn't admit is sent to its home page, without a message. — *Source:* `src/components/ProtectedRoute.tsx` · `"return <Navigate to={landingRouteForRoles(roles)} replace />;"` ; `src/pages/Login.tsx` · `"if (roles.includes("employee")) return employeeHomeRoute(coordination);"`
- Your organisation's Audit Reports page is not a module, and the sidebar link named Audit Reports is a PRTCAS-only page, so neither search nor the sidebar lists it. — *Source:* `src/App.tsx` · `"<Route path="/audit-reports" element={<ModuleRoute moduleId="manager-dashboard""` ; `src/components/AppSidebar.tsx` · `"route: "/admin/audit-reports", group: "platform", lead: true, prtcasOnly: true"`

### Not available
> The sidebar leaves out pages your role can open. Managers have no link to **Client Management**, **Rostering**, **Helpdesk**, **Timesheets**, **Audit Reports**, **Billing Ops**, **Subcontractor Claims**, **Restricted payments**, **Reportable incidents**, **Ops Inbox**, **Worker support**, **Job board approvals**, **Form Submissions** or **Coordination** (GAP-016). Company admins have none to **Intake pipeline**, **Care plan intake**, **Service agreements**, **Roster builder**, **Compliance register**, **Costing & invoicing**, **Capacity**, **Plan reviews** or **Audit Reports** (GAP-016, NEW-shared-14). Employees and viewers can open **Leave Management** and **Attendances**, but neither is in their sidebar (GAP-024).
>
> Nothing in the app links to **Restricted payments** or **Reportable incidents**. Type the address instead: `/admin/restricted-payments`, `/admin/reportable-incidents`, or `/admin/billing-ops` when Subcontractor Claims shows no Billing Ops button (NEW-shared-15). The Provider Operations pages are at `/ops/pipeline`, `/ops/care-plan`, `/ops/agreements`, `/ops/roster`, `/ops/compliance`, `/ops/costing`, `/ops/capacity` and `/ops/reviews`.

### Related
- [Search for a page or a record](#search-for-a-page-or-a-record)
- [Work out why a page won't open](#work-out-why-a-page-wont-open)

### Help guide
```help-guide
id: find-page-not-in-sidebar
version: 1
keywords: ["can't find", missing, sidebar, where is, menu, admin page, not in sidebar]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /dashboard
lead: The sidebar doesn't list every page you can open, so use search, a notification link or the page's address to reach the rest.
```

## Open the Admin page

### What it's for
Open the Admin page with Ctrl/Cmd+K or the search box, because it has no link in the sidebar or in the
menu under your name. Company admins use it for users and roles, the audit log, auditors, registration,
the plan and PRODA.

### Who can do this
- Company admins and platform admins. The page admits only those two roles.
- A manager, employee or viewer who chooses **Admin** is returned to their home page with no message.

### Before you start
- You need the company admin role. If you're not sure, open the **Account menu**: your roles are shown under your name, and company admin shows as **Admin**.

### Where
| You are | How to get there |
|---|---|
| Company admin | Ctrl/Cmd+K → **Navigation** → **Admin**, or type "admin" in **Search modules, records...** and choose **Admin** under **Modules** |
| Manager, employee or viewer | You can't open it. Ask a company admin. |

Page: the Admin page · Tab: **Users & Roles** (`?tab=users`)

### Steps
1. Press Ctrl+K (⌘K on a Mac) on any back-office page.
2. Without typing anything, choose **Admin** near the top of the **Navigation** list.
3. Or type "admin" in the search box at the top (**Search modules, records...**) and choose **Admin** under **Modules**.
4. Open the tab you need, for example **Users & Roles**, **Audit Log**, **Auditors** or **Registration**.

### What you see after
- The Admin page opens on the **Users & Roles** tab.
- Its other tabs are **Permissions**, **Modules**, **Audit Log**, **Auditors**, **Fairness**, **Registration**, **Plan** and **PRODA**.
- A platform admin also sees the **Tenants** and **Launch Checklist** tabs.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Activate your subscription" | Your organisation's free trial has ended, or a failed payment's grace period has run out, so back-office pages are locked. | Click **Activate your subscription** (or **Activate — pay now**), or **Choose a different plan**. |

If you choose **Admin** and land back on your home page with no message, your login isn't a company admin.

### Rules behind it
- Only company admins and platform admins can open the Admin page. — *Source:* `src/App.tsx` · `"<ModuleRoute moduleId="admin" roles={["platform_admin", "company_admin"]}><Admin />"`
- The Admin page is kept out of the sidebar, and Settings & Admin in the footer menu opens Settings. — *Source:* `src/components/AppSidebar.tsx` · `"const TENANT_MENU_IDS = ["admin", "settings", "app-store", "webhooks"];"` ; `src/components/AppSidebar.tsx` · `"{ id: "settings", label: "Settings & Admin", icon: Settings, route: "/settings" },"`
- The search box lists Admin only for company admins and platform admins. — *Source:* `src/lib/search/module-search.ts` · `"const ADMIN_ONLY_IDS = new Set(["install", "monitoring", "enterprise", "data-migration", "admin", "webhooks"]);"`
- The page opens on Users & Roles unless the link names another tab. — *Source:* `src/pages/Admin.tsx` · `"const initialTab = searchParams.get("tab") || "users";"`
- The Admin module is always on, so this page never says it isn't switched on. — *Source:* `src/lib/module-tiers.ts` · `"export const PLATFORM_MODULES = ["dashboard", "settings", "app-store", "admin", "install"];"`

### Not available
> The page is headed **Platform Admin**, but for a company admin it covers only your own organisation. Its **Modules** tab only shows which modules are on; switch modules on in **App Store** (GAP-020). Changes on the **Permissions** tab are saved but have no effect yet (GAP-006).

### Related
- Guide `invite-team-member`
- [Open the menu at the bottom of the sidebar](#open-the-menu-at-the-bottom-of-the-sidebar)

### Help guide
```help-guide
id: find-admin-page
version: 1
keywords: [admin page, admin, platform admin, users and roles, where is admin, audit log]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /admin
lead: The Admin page has no link in the sidebar. Open it with Ctrl+K (⌘K on a Mac).
checks:
  - file: src/pages/Admin.tsx
    text: '<TabsTrigger value="auditors">Auditors</TabsTrigger>'
  - file: src/pages/Admin.tsx
    text: '<TabsTrigger value="billing">Plan</TabsTrigger>'
```

## Act on a banner at the top of the page

### What it's for
Understand the strips that can appear under the top bar, and do what each one asks. They cover your free
trial, a failed payment, a pending deletion, demo data, beta integrations and team invitations.

### Who can do this
- Everyone sees the trial, payment and demo banners. Only company admins and platform admins see the
  deletion and beta banners, and only they get the buttons that fix things.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Under the top bar, above the page |

Page: `/dashboard` and every other back-office page

### Steps
1. Read the banner under the top bar.
2. If you're a company admin, click its button: **Add payment details**, **Update payment details**, **Restore Account**, **Clear demo data** or **See current status**.
3. For **Clear demo data**, click **Clear demo data** again in the **Clear demo data?** box to confirm.
4. If you're not a company admin, tell one what the banner says.
5. To hide the demo banner or the beta banner while this browser tab stays open, click its cross (**Dismiss** or **Dismiss banner**).
6. If a business has invited you to join its team, click **Accept** or **Decline** on its banner.

### What you see after
- "Free trial: {days} left" — your organisation is in its free trial. Company admins also see **Add payment details**.
- "Your last payment didn't go through." — a payment failed. Everything keeps working while the payment is retried during a grace period, and company admins see **Update payment details**.
- "Activate your subscription" — replaces the page once the trial has ended or the grace period has run out. Other roles see "Ask your organisation's admin to activate the subscription. Nothing has been deleted."
- "Your account is scheduled for deletion." — company admins only. **Restore Account** cancels the deletion, shows "Organisation restored successfully. Reload to see changes." and reloads the page; **View Details** opens Settings.
- "Demo mode active" — your workspace holds sample records tagged DEMO. Roles that can't clear them see "A company admin can clear it." After a clear you see "Demo data cleared" and the workspace reloads.
- "running in manual mode during beta" — company admins only: some integrations aren't automatic yet. **See current status** opens the list of integrations.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Demo data wasn't cleared" | The clear was refused and nothing was removed. The message under it says why, for example a real record linked to demo data. | Deal with what the message names, then click **Clear demo data** again. |
| "Demo data only partly loaded" | Some sample records couldn't be created when the workspace was set up. | Click **Clear demo data** to remove the sample data, or leave it. |
| "Couldn't count the sample records: {error}" | The banner couldn't check how much demo data there is. | Reload the page. |
| "Failed to restore organisation" | The restore didn't save, so the deletion is still scheduled. A message from the server can show here instead. | Click **Restore Account** again. If it still fails, contact ProtectorCare support. |

### Rules behind it
- Once the trial has ended, or a failed payment's grace period has run out, every back-office page is replaced by the activation screen except Subscription and the MFA page. — *Source:* `src/lib/trial.ts` · `"export const TRIAL_EXPIRED_ALLOWED_PATHS = ["/settings/subscription", "/mfa"];"`
- A failed payment gives 10 days of grace before the account locks. — *Source:* `src/lib/trial.ts` · `"and the 10-day grace period has ended"`
- Organisations that have paid, the PRTCAS organisation and Enterprise organisations see no trial banner. — *Source:* `src/components/TrialGate.tsx` · `"paid / exempt (platform tenant, Enterprise) → nothing."`
- Only company admins and platform admins see the deletion banner. — *Source:* `src/components/admin/DeletionRecoveryBanner.tsx` · `"if (!isAdmin || !isPendingDeletion || !tenant) return null;"`
- Only company admins and platform admins can clear demo data. — *Source:* `src/components/DemoModeBanner.tsx` · `"const canClear = hasRole("company_admin") || hasRole("platform_admin");"`
- Dismissing the demo banner lasts until the browser tab is closed. — *Source:* `src/components/DemoModeBanner.tsx` · `"sessionStorage.setItem("demo_banner_dismissed", "1")"`
- Only company admins and platform admins see the beta banner. — *Source:* `src/components/BetaIntegrationsBanner.tsx` · `"if (!isAdmin || dismissed || count === 0) return null;"`
- Clearing demo data asks you to confirm first. — *Source:* `src/components/DemoModeBanner.tsx` · `"<AlertDialogTitle>Clear demo data?</AlertDialogTitle>"`

### Related
- [Work out why a page won't open](#work-out-why-a-page-wont-open)
- [Accept or decline a team invitation from the banner](accept-a-team-invitation.md#accept-or-decline-a-team-invitation-from-the-banner)

## Work out why a page won't open

### What it's for
Know what each screen means when ProtectorCare shows a message instead of the page you opened, or
quietly takes you back to your home page. Each one has a different cause and a different fix.

### Who can do this
- Everyone with a back-office login. The fixes offered on these screens are for company admins.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The screen appears in place of the page you tried to open |

Page: any back-office page

### Steps
1. Read the heading that appears where the page should be.
2. If it says the module isn't switched on and you're a company admin, click **Open Modules** to switch it on, or **Upgrade plan** if your plan doesn't include it.
3. If it says the modules or your account couldn't be checked, click **Try again**.
4. If you're back on your home page with no message, ask a company admin whether your role should open that page.

### What you see after
- These screens replace the whole page, without the sidebar or the top bar. The "Activate your subscription" screen is the exception: it keeps both.
- A role that a page doesn't admit is sent to its home page: the Dashboard for company admins, managers and viewers, or the Worker Portal (or Coordination) for employees.
- If you turned on two-factor authentication, or your organisation requires it, and you haven't entered a code yet, you're taken to the two-factor page before any page opens.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{module} is not switched on" | Your organisation hasn't switched this module on, or your plan doesn't include it. | Company admins: click **Open Modules**, or **Upgrade plan** if your plan doesn't include it. Everyone else: ask a company admin. |
| "Couldn't check which modules are switched on" | Your organisation's list of modules couldn't be read, so the page can't tell whether it is allowed. The reason is shown under the heading. | Click **Try again**. |
| "We couldn't load your account" | Your profile, organisation or roles couldn't be loaded. The reason is shown under the heading. | Click **Try again**, or **Sign out** and sign in again. |
| "Activate your subscription" | The free trial has ended, or a failed payment's grace period has run out. | Company admins: click **Activate your subscription** (or **Activate — pay now**). Everyone else: ask a company admin. |
| "{module} — Coming Soon" | The module is planned but not built yet. | Click **Back to Dashboard**. |

### Rules behind it
- The role check comes before the module check, and a role a page doesn't admit is redirected without a message. — *Source:* `src/components/ProtectedRoute.tsx` · `"return <Navigate to={landingRouteForRoles(roles)} replace />;"`
- A failed read of your organisation's modules is shown as an error, never as "switched off". — *Source:* `src/components/ProtectedRoute.tsx` · `"if (moduleId && modulesError) {"`
- A module counts as on only when it and every module it depends on are switched on, and a premium module also needs a plan that includes it. — *Source:* `src/hooks/use-tenant-modules.ts` · `"if (isPremiumModule(moduleId) && !canAccessPremium(tenantPlan)) return false;"` ; `src/hooks/use-tenant-modules.ts` · `"return required.every((id) => PLATFORM_MODULES.includes(id) || enabledModuleIds.includes(id));"`
- Dashboard, Settings, App Store, Admin and Install App are always on. — *Source:* `src/lib/module-tiers.ts` · `"export const PLATFORM_MODULES = ["dashboard", "settings", "app-store", "admin", "install"];"`
- If your account can't be loaded, you get the error and a retry instead of a guess at your home page. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (loadError) {"`
- PRTCAS-only pages send everyone else to the Dashboard. — *Source:* `src/App.tsx` · `"if (!ok) return <Navigate to="/dashboard" replace />;"`
- A login that owes a two-factor code is sent to the two-factor page first. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (mfaRequired && location.pathname !== "/mfa") {"`

### Not available
> On the "{module} is not switched on" screen, **Open Modules** and **Upgrade plan** lead to pages only company admins can use. Anyone else who clicks them is returned to their home page with no message, so ask a company admin instead (GAP-015, GAP-055).

### Related
- Guide `enable-module`
- [Find a page that isn't in your sidebar](#find-a-page-that-isnt-in-your-sidebar)
- [Enter or set up your code at sign-in](sign-in-and-mfa.md#enter-or-set-up-your-code-at-sign-in)

## Use the back office on a phone

### What it's for
Use the back office in a phone's web browser: open the sidebar as a pull-out menu, search from an icon,
and stay on back-office pages if you only have the employee role. Company admins, managers and viewers
stay on the page they open; a login whose only role is employee is moved to the worker screens unless it
asks not to be.

### Who can do this
- Everyone with a back-office login. Only logins whose sole role is employee are moved to the worker app
  or the Worker Portal on a phone.

### Before you start
- iPads and computers are not treated as phones, so nothing on them is moved.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Open the back office in your phone's web browser and sign in |

Page: `/dashboard` and every other back-office page

### Steps
1. Tap **Toggle sidebar** at the top left to open the menu.
2. Tap the page you want; the menu closes by itself.
3. Tap the magnifying glass (**Search modules and records**) to open the search bar, and tap **Close** to put it away.
4. If you have only the employee role and want a back-office page, add `?desktop=1` to the end of the address and open it.

### What you see after
- With only the employee role, opening a back-office page on a phone takes you to the worker app if this phone has a worker-app PIN session, or to the Worker Portal if it doesn't.
- After you open any address ending in `?desktop=1`, you stay on back-office pages for as long as that browser tab is open.
- The Messages and help buttons stay at the bottom right of the screen.

### If something goes wrong
There are no error messages for this. If you're moved to the Worker Portal or the worker app when you
wanted a back-office page, use step 4.

### Rules behind it
- Only a login whose only role is employee is moved; anyone with another role, or still setting up, stays on the back office. — *Source:* `src/lib/mobile-redirect.ts` · `"if (i.roles.length === 0 || i.roles.some((r) => r !== "employee")) return null;"`
- With a worker-app PIN session on the phone, the move goes to the worker app; without one, to the Worker Portal. — *Source:* `src/lib/mobile-redirect.ts` · `"if (i.hasPinSession) return "/m/today";"` ; `src/lib/mobile-redirect.ts` · `"return isWorkerPath(i.path) ? null : "/worker";"`
- `?desktop=1` is remembered for the browser tab. — *Source:* `src/App.tsx` · `"sessionStorage.setItem("force_desktop", "1")"`
- An iPad is not treated as a phone. — *Source:* `src/App.tsx` · `"if (isIPad) return false;"`
- Coordination is never moved on a phone, because it is the only home of a coordinator who isn't a support worker. — *Source:* `src/lib/mobile-redirect.ts` · `"if (path === "/coordination" || path.startsWith("/coordination/")) return true;"`
- On a phone the sidebar closes once you pick a page. — *Source:* `src/components/AppSidebar.tsx` · `"Phones: the drawer closes once a destination is picked"`

### Related
- [Find your way around the sidebar](#find-your-way-around-the-sidebar)
- [Use the bar at the top of the page](#use-the-bar-at-the-top-of-the-page)
