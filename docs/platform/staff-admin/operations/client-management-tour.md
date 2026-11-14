---
title: Getting around Client Management
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
routes: [/client-management, /admin/billing-ops]
sources:
  - src/pages/ClientManagement.tsx
  - src/App.tsx
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/lib/provider-workspace.ts
  - src/components/CommandPalette.tsx
  - src/components/ProtectedRoute.tsx
  - src/contexts/ActiveSegmentContext.tsx
  - src/hooks/use-tenant-capabilities.ts
  - src/components/SegmentSwitcher.tsx
  - src/pages/CareServices.tsx
  - src/hooks/use-url-tab.ts
  - src/lib/schedule.ts
  - src/components/schedule/ScheduleView.tsx
  - src/components/client-management/ClientsTab.tsx
  - src/hooks/use-coordinator-session.ts
  - src/pages/BillingOps.tsx
  - src/lib/coordination-billing.ts
  - supabase/migrations/20260718250000_ndis_papl_catalogue.sql
  - supabase/migrations/20260722180000_provider_field_worker_portal.sql
covers: []
gaps: [GAP-015, GAP-016, NEW-staff-admin-operations-11, NEW-staff-admin-operations-12, NEW-staff-admin-operations-13, NEW-staff-admin-operations-14, NEW-staff-admin-operations-15]
status: current
last_verified: 444becf
---

# Getting around Client Management

Client Management is the page where you run your clients, care plans, the Schedule, worker compliance
and NDIS or aged-care billing. It has its own menu on the left, split into three groups, and a selector
at the top right that switches the whole page between NDIS and Aged Care. This page explains how to open
it, how the menu and the selector work, how to link straight to a tab, and the **Coordinating** bar that
records support-coordination time. The tasks inside each tab (creating a client, rostering a shift and so
on) have their own pages in this folder.

Company admins have a sidebar link to Client Management. Managers don't, so they open it from the search
palette (Ctrl+K, or Cmd+K on a Mac).

The menu at a glance. The tab id is what goes after `?tab=` in a link to that tab.

| Group | Item | Tab id | Shown when |
|---|---|---|---|
| Operations | **Compliance** | `compliance` | Always. The page opens here. |
| Operations | **Schedule** | `schedule` | Always |
| Operations | **Attendance** | `attendance` | Always |
| Operations | **RN Coverage** | `rn_coverage` | Aged Care view, with residential aged care switched on |
| Operations | **Worker Docs** | `doc_compliance` | Always |
| Clinical | **Clients** | `clients` | Always |
| Clinical | **Clinical Record** | `clinical` | Always |
| Clinical | **Clinic Bookings** | `clinical_bookings` | Always |
| Clinical | **Change Requests** | `change_requests` | Always |
| Clinical | **Care Plans** | `care_plans` | Always |
| Clinical | **Coordinators** | `coordinators` | Always |
| Clinical | **AI Review Queue** | `review_queue` | Always |
| Clinical | **Plan Reviews** | `plan_reviews` | Always |
| Clinical | **Incidents** | `incidents` | Always |
| Clinical | **Restrictive Practices** | `restrictive_practices` | Always |
| Clinical | **eMAR** | `emar` | Always |
| Clinical | **Care Minutes** | `care_minutes` | Aged Care view, with residential aged care switched on |
| Clinical | **Quality Indicators** | `star_ratings` | Aged Care view, with residential aged care switched on |
| Clinical | **Notes** | `notes` | Always |
| Clinical | **Note Review** | `note_review` | Always |
| Clinical | **Carer Skills** | `skills` | Always |
| Admin & Billing | **Price Guide** | `pricing` | Always (the NDIS price guide, or the Support at Home caps in the Aged Care view) |
| Admin & Billing | **Residential Funding** | `residential_funding` | Aged Care view, with residential aged care switched on |
| Admin & Billing | **SaH Claims** | `aged_care_claims` | Aged Care view |
| Admin & Billing | **QFR (GPMS)** | `qfr` | Aged Care view |
| Admin & Billing | **DEX Reporting** | `dex` | Aged Care view |
| Admin & Billing | **HCP Price Upload** | `hcp_upload` | Always, except for subcontractor logins |
| Admin & Billing | **Bookings** | `ndis_bookings` | NDIS view, except for subcontractor logins |
| Admin & Billing | **Claims** | `ndis_claims` | NDIS view, except for subcontractor logins |
| Admin & Billing | **Service Agreements** | `agreements` | Always |
| Admin & Billing | **Budget Reports** | `budget_reports` | Always, except for subcontractor logins |
| Admin & Billing | **Contacts** | `contacts` | Always |
| Admin & Billing | **Consent** | `consent` | Always |
| Admin & Billing | **Checklists** | `checklists` | Always |
| Admin & Billing | **PM/SC Providers** | `pm_sc_providers` | Always, except for subcontractor logins |
| Admin & Billing | **Participant PM/SC** | `participant_services` | Always, except for subcontractor logins |
| Admin & Billing | **Family Portal** | `family_portal` | Always, except for subcontractor logins |
| Admin & Billing | **Documents** | `documents` | Always |
| Admin & Billing | **Messages** | `messaging` | Always |

## Open Client Management

### What it's for
Open the page where you manage clients, care plans, the Schedule, compliance and billing. Company admins
use the sidebar; managers use the search palette, because their sidebar has no link to it.

### Who can do this
- Company admins, managers and platform admins. The page's route admits only these three roles. An
  employee or viewer who follows a link to it is sent back to their own home page.
- Your organisation must have the Client Management module switched on.

### Before you start
- Your organisation has the **Client Management** module switched on. If it hasn't, the page shows a
  "not switched on" screen instead (see the table below).

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), then under **Navigation** choose **Client Management** |

Page: `/client-management`

### Steps
1. Company admins: in the sidebar, under **Care Operations**, click **Client Management**. `→ /client-management`
2. Managers: press Ctrl+K (Cmd+K on a Mac) to open the search palette.
3. Leave the search box empty and choose **Client Management** under **Navigation**. `→ /client-management`

### What you see after
- The heading reads "{segment} Compliance & Client Management", where the segment is NDIS or Aged Care, whichever the selector at the top right shows.
- The page opens on **Compliance**, with the **Operations** group of the menu open. A link that names a tab opens that tab instead.
- The page menu sits on the left. On a narrow screen it sits above the tab's content.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{module} is not switched on" | The Client Management module is switched off for your organisation. | A company admin switches it on in App Store. Managers: the **Open Modules** and **Upgrade plan** buttons on this screen send you back to your dashboard, so ask a company admin. |
| "Couldn't check which modules are switched on" | ProtectorCare couldn't read which modules your organisation has, so it can't tell whether you may open the page. | Click **Try again**. If it keeps happening, reload the page. |

### Rules behind it
- Only platform admins, company admins and managers can open the page. — *Source:* `src/App.tsx` · `"<Route path="/client-management" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}>"`
- Anyone else who opens the link is sent to their own home page, not shown an error. — *Source:* `src/components/ProtectedRoute.tsx` · `"return <Navigate to={landingRouteForRoles(roles)} replace />;"`
- Client Management is listed in the company admin's sidebar under Care Operations. — *Source:* `src/components/AppSidebar.tsx` · `"{ key: "care", label: "Care Operations", categories: ["care"] }"` ; `src/lib/modules.ts` · `"{ id: "client-management", name: "Client Management","`
- A manager (who isn't also an admin) gets the Provider Operations sidebar, and its Care Operations list has no Client Management entry. — *Source:* `src/components/AppSidebar.tsx` · `"const isProviderOps = !devBypass && !isReadOnly && !isWorkerOnly && roles.includes("manager") && !isAdmin"` ; `src/lib/provider-workspace.ts` · `"export const PROVIDER_CARE_OPS: ProviderNavEntry[] = ["`
- The owner or admin of a subcontractor provider business sees only their subcontractor workspace in the sidebar, with no module links, so they have no sidebar link to Client Management either. — *Source:* `src/components/AppSidebar.tsx` · `"const modules = managerOnly || navCtx.isSubcontractor ? [] : group.categories"`
- Ctrl+K or Cmd+K opens the palette on any page. Its Navigation list shows only while fewer than two characters are typed; from two characters on, the palette searches records instead. — *Source:* `src/components/CommandPalette.tsx` · `"if (e.key === "k" && (e.metaKey || e.ctrlKey)) {"` ; `src/components/CommandPalette.tsx` · `"{debouncedQuery.length < 2 && ("`
- The Navigation list shows every module ProtectorCare has, not just the ones your organisation has switched on, so a module that is off opens the "not switched on" screen. — *Source:* `src/components/CommandPalette.tsx` · `"const modules = useMemo(() => getInstalledModules(), []);"` ; `src/components/ProtectedRoute.tsx` · `"if (moduleId && !modulesLoading && !isModuleEnabled(moduleId)) {"`
- App Store opens only for company admins and platform admins; anyone else is sent to the dashboard. — *Source:* `src/App.tsx` · `"if (!tenant.is_platform && !hasRole("company_admin") && !hasRole("platform_admin")) {"`

### Not available
> Managers have no sidebar link to Client Management. Use Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**, or a help guide's Take me there link. (GAP-016) On the "not switched on" screen, the **Open Modules** and **Upgrade plan** buttons don't work for managers and return you to the dashboard; ask a company admin instead. (GAP-015)

### Related
- Guide `create-client` · Guide `create-shift` · Guide `cancel-shift` · Guide `remove-client` · Guide `add-prices` (the in-app guides that start by opening this page)
- [Find your way around the page menu](#find-your-way-around-the-page-menu)
- [Open a tab straight from a link](#open-a-tab-straight-from-a-link)

## Find your way around the page menu

### What it's for
Move between Client Management's tabs using the page's own menu, grouped under Operations, Clinical and
Admin & Billing. Some items appear only in one care segment, and some never appear for subcontractor
logins.

### Who can do this
- Anyone who can open Client Management. Which items you see depends on the segment selected at the top
  right, on whether your organisation has residential aged care switched on, and on whether your login
  belongs to a subcontractor business.

### Before you start
- Open Client Management (see [Open Client Management](#open-client-management)).

### Where
| You are | How to get there |
|---|---|
| Any role that can open the page | The menu on the left of Client Management (above the content on a narrow screen) |

Page: `/client-management`

### Steps
1. Click a group heading, **Operations**, **Clinical** or **Admin & Billing**, to open or close it.
2. Click an item in the group, for example **Clients** under **Clinical**, to open that tab.

### What you see after
- The item you chose is highlighted and its tab fills the right of the page.
- The address bar doesn't change when you click a menu item, so copying it doesn't give you a link to the tab. To share a tab, build the link yourself (see [Open a tab straight from a link](#open-a-tab-straight-from-a-link)).
- **Operations** is open when the page loads and the other groups start closed, unless a link opened a tab inside one of them. Groups you open stay open while you stay on the page.
- If your login belongs to a subcontractor business, **Bookings**, **Claims**, **Budget Reports**, **PM/SC Providers**, **Participant PM/SC**, **Family Portal** and **HCP Price Upload** are not in the menu.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This isn't available to subcontractors — ProtectorCare (the registered provider) manages claiming, plan budgets and participant assignment." | You reached a tab that subcontractor logins can't use. It also shows, for a moment or for good, if ProtectorCare hasn't yet confirmed (or couldn't confirm) whether your login belongs to a subcontractor business. | If you work for a subcontractor, this work is done by ProtectorCare. Your delivered shifts are invoiced to ProtectorCare and show under your remittances. If you don't, reload the page. If the message stays, contact ProtectorCare support. |

### Rules behind it
- **Bookings** and **Claims** are listed only in the NDIS view; **SaH Claims**, **QFR (GPMS)** and **DEX Reporting** only in the Aged Care view. — *Source:* `src/pages/ClientManagement.tsx` · `"(!item.ndisOnly || segment === "ndis")"` ; `src/pages/ClientManagement.tsx` · `"&& (!item.agedCareOnly || segment === "aged_care")"`
- **RN Coverage**, **Care Minutes**, **Quality Indicators** and **Residential Funding** need the Aged Care view and residential aged care switched on. A company admin switches that on with **Residential aged care** under Aged Care on the Care Services page. — *Source:* `src/pages/ClientManagement.tsx` · `"&& (!item.residentialOnly || residentialAgedCare)"` ; `src/hooks/use-tenant-capabilities.ts` · `"const residentialAgedCare = agedCare && (map.get("care.aged_care_residential") ?? false);"` ; `src/App.tsx` · `"<Route path="/settings/care-services" element={<ModuleRoute roles={["company_admin", "platform_admin"]}>"`
- Seven items are hidden from subcontractor logins: claiming, bookings, budget reports, the PM/SC register, participant PM/SC assignment, the family portal admin and HCP price upload. Opening one of them by link shows the subcontractor message instead of the tab. — *Source:* `src/pages/ClientManagement.tsx` · `"const UMBRELLA_ONLY_TABS = new Set(["` ; `src/pages/ClientManagement.tsx` · `"if (isSubcontractor && UMBRELLA_ONLY_TABS.has(activeTab)) {"`
- On this page a login counts as a subcontractor if it is an active member of any partner business working with PRTCAS (a care provider, plan-management or support-coordination firm), or a worker linked to a subcontractor provider. — *Source:* `supabase/migrations/20260722180000_provider_field_worker_portal.sql` · `"WHERE m.user_id = auth.uid() AND m.active"` ; `supabase/migrations/20260722180000_provider_field_worker_portal.sql` · `"WHERE e.user_id = auth.uid() AND e.is_active AND e.deleted_at IS NULL AND e.provider_id IS NOT NULL;"`
- Until that check succeeds, everyone is treated as a subcontractor, so the seven items are hidden while it loads and stay hidden if it fails. — *Source:* `src/pages/ClientManagement.tsx` · `"const isSubcontractor = entitiesLoading || entitiesError || (myEntities?.length ?? 0) > 0;"`
- Only **Operations** starts open; a link to a tab opens the group that holds it. — *Source:* `src/pages/ClientManagement.tsx` · `"Operations: true,"` ; `src/pages/ClientManagement.tsx` · `"if (group) setOpenGroups((prev) => (prev[group.title] ? prev : { ...prev, [group.title]: true }));"`
- A menu click only changes the tab on screen, and it drops whatever a link asked the Schedule to open (a drawer, a filter or a shift). — *Source:* `src/pages/ClientManagement.tsx` · `"setScheduleLink((prev) => ({ initial: {}, key: prev.key }));"` ; `src/pages/ClientManagement.tsx` · `"setActiveTab(item.id);"`
- On a narrow screen the menu stacks above the content. — *Source:* `src/pages/ClientManagement.tsx` · `"flex flex-col lg:flex-row gap-6"`

### Related
- [Switch between NDIS and Aged Care](#switch-between-ndis-and-aged-care)
- [Open a tab straight from a link](#open-a-tab-straight-from-a-link)
- Guide `create-client` · Guide `add-prices`

## Switch between NDIS and Aged Care

### What it's for
Choose whether Client Management shows your NDIS work or your aged-care (Support at Home) work. The
heading, the menu, the Price Guide and the client tabs follow your choice.

### Who can do this
- Anyone who can open Client Management. Both choices are always listed, but only a segment your
  organisation has switched on stays selected.

### Before you start
- Your organisation has the segment switched on. Company admins switch NDIS and Aged Care on or off on the **Care Services** page, from the menu that opens when they click their name at the bottom of the sidebar.

### Where
| You are | How to get there |
|---|---|
| Any role that can open the page | The selector at the top right of Client Management, next to the New NDIS Plan button (New Aged Care Plan in the Aged Care view) |

Page: `/client-management`

### Steps
1. Click the selector at the top right of the page. It shows the segment you're in now.
2. Choose **National Disability** (marked **NDIS**) or **Aged Care** (marked **SaH**).

### What you see after
- The heading changes to "{segment} Compliance & Client Management". The line under it reads "Zero-tolerance documentation enforcement for every NDIS shift" in the NDIS view, or "{program} management and aged care service delivery" in the Aged Care view.
- The menu changes. The NDIS view lists **Bookings** and **Claims**; the Aged Care view lists **SaH Claims**, **QFR (GPMS)** and **DEX Reporting**, plus the residential items if residential aged care is on. **Price Guide** shows the NDIS price guide or the Support at Home caps.
- Your choice becomes the active segment everywhere in ProtectorCare, and this browser remembers it for next time. If both segments are on, the segment button at the bottom of the sidebar (its menu is headed **Active care segment**) changes to match.

### If something goes wrong
If you choose a segment your organisation hasn't switched on, the selector goes straight back to the
segment that is on. No message appears. Ask a company admin to switch the segment on in **Care Services**.

### Rules behind it
- The selector sets the app-wide active segment, and the browser stores it. — *Source:* `src/pages/ClientManagement.tsx` · `"setActiveSegment(v);"` ; `src/contexts/ActiveSegmentContext.tsx` · `"window.localStorage.setItem(STORAGE_KEY, segment);"`
- A segment your organisation hasn't switched on is replaced by the first one that is. — *Source:* `src/contexts/ActiveSegmentContext.tsx` · `"if (!activeSegment || !availableSegments.includes(activeSegment)) {"` ; `src/hooks/use-tenant-capabilities.ts` · `"if (agedCare) availableSegments.push("aged_care");"`
- The sidebar's segment button shows only when both segments are switched on. — *Source:* `src/components/SegmentSwitcher.tsx` · `"if (!hasMultiple || !activeSegment) return null;"`
- The Schedule, Clients, Care Plans, Worker Docs, Clinic Bookings and Restrictive Practices tabs are given the segment, so their forms and lists follow it. — *Source:* `src/pages/ClientManagement.tsx` · `"case "clients": return <ClientsTab segment={legacySegment} />;"` ; `src/pages/ClientManagement.tsx` · `"case "care_plans": return <CarePlansTab segment={legacySegment} />;"`
- **Price Guide** shows the NDIS price guide in the NDIS view and the Support at Home caps in the Aged Care view. — *Source:* `src/pages/ClientManagement.tsx` · `"case "pricing": return legacySegment === "ndis" ? <NDISPriceGuide /> : <SahPriceGuideTab />;"`
- Switching segment doesn't change the tab you're on. If that tab isn't in the new segment's menu, it stays on screen with nothing highlighted until you choose another item. — *Source:* `src/pages/ClientManagement.tsx` · `"const handleSegmentChange = (v: Segment) => {"`

### Related
- [Find your way around the page menu](#find-your-way-around-the-page-menu)
- Guide `add-prices`

## Open a tab straight from a link

### What it's for
Open a particular Client Management tab directly by adding `?tab=` and the tab id to the page address.
Use it for bookmarks, or to send a colleague straight to the right tab.

### Who can do this
- Anyone who can open Client Management. Help guides and other ProtectorCare pages link to tabs the same
  way.

### Before you start
- Find the tab id in the table at the top of this page, for example `care_plans` for **Care Plans**.

### Where
| You are | How to get there |
|---|---|
| Any role that can open the page | The browser's address bar, a bookmark, or a link someone sends you |

Page: `/client-management?tab=care_plans` (put any tab id in place of `care_plans`)

### Steps
1. In the address bar, after the ProtectorCare address, type `/client-management?tab=` followed by the tab id.
2. Press Enter. `→ /client-management?tab=care_plans`

### What you see after
- The tab opens and its menu group opens with it. This also works when Client Management is already open on another tab, for example from a help guide's Take me there link.
- Old Schedule tab ids still work: `shifts` opens the Schedule as a list, `shift_alerts` opens its alerts drawer, `rostering` opens the roster templates and `shift_offers` shows only vacant shifts.
- `?tab=clients&create=1` opens the **New Client** form once. ProtectorCare then removes `create=1` from the address, so a refresh doesn't open the form again. If the Clients tab is already on screen when you follow the link, the form doesn't open; click **New Client** instead.
- A tab id that doesn't exist shows the **Compliance** tab, with nothing highlighted in the menu.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This isn't available to subcontractors — ProtectorCare (the registered provider) manages claiming, plan budgets and participant assignment." | The link names a tab that subcontractor logins can't use, or ProtectorCare hasn't confirmed yet that your login isn't a subcontractor's. | If you work for a subcontractor, ProtectorCare does this work. If you don't, reload the page. |

### Rules behind it
- The page reads `?tab=` each time you arrive, including from a link to the page that is already open. — *Source:* `src/hooks/use-url-tab.ts` · `"if (t) cb.current(t);"` ; `src/pages/ClientManagement.tsx` · `"const t = searchParams.get("tab") || "compliance";"`
- The old Schedule ids map to Schedule views: list, alerts drawer, templates and vacant shifts. The templates panel opens only for people who can manage the roster. — *Source:* `src/lib/schedule.ts` · `"case "shifts": return { period: "list" };"` ; `src/lib/schedule.ts` · `"case "shift_offers": return { vacant: true };"` ; `src/components/schedule/ScheduleView.tsx` · `"useState(initial?.panel === "templates" && canManage)"`
- A link to the Schedule can also carry `&period=` (`day`, `week`, `fortnight` or `list`), `&date=` (a real calendar date written YYYY-MM-DD; anything else is ignored) and `&shift=` (opens that shift). — *Source:* `src/pages/ClientManagement.tsx` · `"["day", "week", "fortnight", "list"].includes(period)"` ; `src/pages/ClientManagement.tsx` · `"YYYY-MM-DD that is a real calendar day"` ; `src/pages/ClientManagement.tsx` · `"shiftId: params.get("shift")!"`
- `create=1` on the Clients tab opens the New Client form, then is taken out of the address. The Clients tab checks for it only when it first appears, so a link followed while the tab is already showing doesn't open the form. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"if (searchParams.get("create") !== "1") return;"` ; `src/components/client-management/ClientsTab.tsx` · `"next.delete("create");"`
- An unknown tab id falls back to the Compliance tab. — *Source:* `src/pages/ClientManagement.tsx` · `"default: return <ComplianceDashboard />;"`
- A tab hidden from subcontractor logins shows the subcontractor message when a link names it. — *Source:* `src/pages/ClientManagement.tsx` · `"if (isSubcontractor && UMBRELLA_ONLY_TABS.has(activeTab)) {"`

### Not available
> Clicking a tab in the page menu doesn't change `?tab=` in the address. To share or bookmark the tab you're on, type its id yourself. A refresh returns to the tab the address names, not the one on screen. (NEW-staff-admin-operations-15)

### Related
- [Find your way around the page menu](#find-your-way-around-the-page-menu)
- Guide `create-client` (uses `?tab=clients&create=1`) · Guide `create-shift` · Guide `cancel-shift`

## Log coordination time and calls for a participant

### What it's for
Record billable NDIS support-coordination time for one participant while you work on their record, and
time your phone calls with them. The time becomes draft billing entries that a manager or company admin
approves on the Billing Ops page.

### Who can do this
- Anyone who can open Client Management. The **Coordinating** bar appears only on the **Clients**,
  **Care Plans**, **Incidents**, **eMAR** and **Notes** tabs.

### Before you start
- Leave the box in the **Coordinating** bar empty unless you bill NDIS support coordination for that participant. Time is always recorded against NDIS item 07_002_0106_8_3, even in the Aged Care view.
- Recording of time on the record starts as soon as you choose a participant. There is no separate start button for it.
- Choosing a participant here doesn't filter the tab below. It only says who the time is for.
- Choose one participant each time you open Client Management. Before you choose the next participant, leave Client Management and come back, or the next participant's time on the record is usually lost (see Not available).

### Where
| You are | How to get there |
|---|---|
| Any role that can open the page | Client Management → **Clinical** → **Clients**, **Care Plans**, **Incidents**, **eMAR** or **Notes** → the **Coordinating** bar above the tab |

Page: `/client-management?tab=clients`

### Steps
1. In the **Coordinating** bar, open the list and choose the participant you're working for.
2. Work on their record. Time counts while you click or type in the tab's content area.
3. When you phone the participant, click **Start call**.
4. When the call is over, click **End call**.

### What you see after
- Before you choose anyone, the bar says "Select a {person} to log billable coordination time + calls."
- While a call runs, the button reads **End call** with the call's length in minutes and seconds. After you click it, **Start call** comes back. No message confirms the call was recorded.
- Time on the record stops when you choose another participant, open a tab without the bar, or leave Client Management. It becomes a draft entry under **Coordination billing** on the Billing Ops page (`/admin/billing-ops`) once at least one 30-second block has counted. A call becomes one once it has lasted 10 seconds. A manager or company admin bills the entry there with **Approve & bill**. An entry with no price shows **No rate** and can't be billed.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No rate" (on the entry in Billing Ops) | No national NDIS price was found for item 07_002_0106_8_3 on the day the time was recorded, so the entry was priced at $0. | Contact ProtectorCare support: the NDIS price catalogue needs a current price for that item. |

### Rules behind it
- The bar shows only on the five client tabs. If you open another tab during a call, the **End call** button disappears with the bar; the call keeps running, and the button comes back when you return to one of the five tabs. — *Source:* `src/pages/ClientManagement.tsx` · `"const clientContextTabs = ["clients", "care_plans", "incidents", "emar", "notes"];"` ; `src/pages/ClientManagement.tsx` · `"{isClientContext && ("`
- The participant list holds your organisation's clients that haven't been deleted, in name order, up to 500. — *Source:* `src/pages/ClientManagement.tsx` · `".is("deleted_at", null).order("name").limit(500)"`
- Time on the record is counted in 30-second blocks, and a block counts only if you clicked or typed in the content area in the last 2 minutes. — *Source:* `src/hooks/use-coordinator-session.ts` · `"const IDLE_TIMEOUT_MS = 120000;"` ; `src/hooks/use-coordinator-session.ts` · `"const HEARTBEAT_INTERVAL_MS = 30000;"` ; `src/pages/ClientManagement.tsx` · `"onClick={reportActivity} onKeyDown={reportActivity}"`
- Sessions and calls with less than 10 seconds of counted time are not billed. Time on the record grows only in whole 30-second blocks, so it needs one full block before it can be billed. — *Source:* `src/hooks/use-coordinator-session.ts` · `"const MIN_SESSION_SECONDS = 10;"` ; `src/hooks/use-coordinator-session.ts` · `"s.activeSeconds += HEARTBEAT_INTERVAL_MS / 1000;"`
- Every entry is a draft for NDIS item 07_002_0106_8_3, recorded as NDIS whatever view you're in. It is priced at the national price for that item on the day; if the price catalogue has none, it is priced at $0. — *Source:* `src/hooks/use-coordinator-session.ts` · `"const COORD_ITEM = "07_002_0106_8_3";"` ; `src/hooks/use-coordinator-session.ts` · `"segment: "ndis","` ; `src/hooks/use-coordinator-session.ts` · `"_geography: "national","` ; `supabase/migrations/20260718250000_ndis_papl_catalogue.sql` · `"Point-in-time cap lookup"`
- A call is billed to whichever participant is selected when you click **End call**, so end the call before you choose someone else. — *Source:* `src/hooks/use-coordinator-session.ts` · `"await createDraftCoordinationEntry(tenantId, userId, clientId, c.sessionId, "phone_call", seconds);"`
- Time on the record is closed and billed only when the page closes it: when you choose another participant, open a tab without the bar, or leave Client Management. Closing the browser tab or reloading the page doesn't close it, so that time isn't billed. Leaving Client Management doesn't end a running call either, so a call you haven't ended when you leave is never billed. — *Source:* `src/hooks/use-coordinator-session.ts` · `"return () => { endSession(); };"`
- Choosing a different participant ends the old session in the background. When that finishes, it clears the session it finds open, which by then is usually the one just started for the new participant, so the new participant's time on the record is never closed or billed. — *Source:* `src/hooks/use-coordinator-session.ts` · `"if (stateRef.current.sessionId) endSession();"` ; `src/hooks/use-coordinator-session.ts` · `"stateRef.current.sessionId = null;"`
- Billing Ops lists draft entries under Coordination billing ("Coordination of Supports" time), and an unpriced entry is refused. Approving one creates an invoice. It also tries to debit the participant's Coordination budget (when they have one) and to draft an NDIS claim, but if either of those fails the invoice still stands and no message says so. — *Source:* `src/pages/BillingOps.tsx` · `".eq("status", "draft")"` ; `src/lib/coordination-billing.ts` · `"if (!(total > 0)) return { ok: false, error: "unpriced" };"` ; `src/lib/coordination-billing.ts` · `"Coordination budget debit failed (non-fatal):"` ; `src/lib/coordination-billing.ts` · `"notes: "Auto-generated from approved coordination time.","`

### Not available
> If you choose a second participant while the first is still chosen, the first participant's time is billed, but the second participant's time on the record is usually lost. Calls aren't affected. To log time for the next participant, leave Client Management, come back, then choose them. (NEW-staff-admin-operations-11)

> Closing the browser tab or reloading the page while a participant is chosen loses the time on their record so far. Leaving Client Management, closing the tab or reloading during a call loses the call too, so click **End call** first. (NEW-staff-admin-operations-12)

> If **Start call** couldn't record the call, the **End call** timer still runs, but the call is never billed and no message says so. (NEW-staff-admin-operations-14)

> On Billing Ops, **Approve & bill** shows "Coordination time billed" even when the participant's Coordination budget couldn't be debited or the NDIS claim couldn't be drafted. Check the participant's budget and claims after you approve. (NEW-staff-admin-operations-13)

> Managers have no sidebar link to Billing Ops, and the Ctrl/Cmd+K list doesn't include it. To open it, type `/admin/billing-ops` after your ProtectorCare address. Company admins open it from the sidebar under **Finance**. (GAP-016)

### Related
- [Find your way around the page menu](#find-your-way-around-the-page-menu)
- [Switch between NDIS and Aged Care](#switch-between-ndis-and-aged-care)
