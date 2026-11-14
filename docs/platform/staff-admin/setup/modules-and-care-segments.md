---
title: Modules and care segments
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: []
routes: [/app-store, /settings/care-services, /apps, /settings/subscription]
sources:
  - src/pages/CareServices.tsx
  - src/pages/AppStore.tsx
  - src/components/SegmentSwitcher.tsx
  - src/components/AppSidebar.tsx
  - src/components/ProtectedRoute.tsx
  - src/hooks/use-tenant-modules.ts
  - src/lib/module-tiers.ts
  - src/lib/modules.ts
  - src/lib/module-details.ts
  - src/hooks/use-tenant-capabilities.ts
  - src/contexts/ActiveSegmentContext.tsx
  - src/lib/plan-schemas.ts
  - src/pages/ClientManagement.tsx
  - src/pages/Admin.tsx
  - src/components/AppLayout.tsx
  - src/App.tsx
  - supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql
  - supabase/migrations/20260925130000_subscription_pending_plan.sql
  - supabase/migrations/20260427131616_3a7ee5b7-009b-4d53-8d16-1fa4c5d923d6.sql
covers: [enable-disable-module, care-segments]
gaps: [GAP-015, GAP-020, GAP-055, NEW-staff-admin-setup-31, NEW-staff-admin-setup-32]
status: current
last_verified: 444becf
---

# Modules and care segments

Modules are the parts of ProtectorCare, each with its own pages, that your organisation switches on or
off in App Store, within what your plan includes. Care segments say which kind of care your organisation
delivers: NDIS, Aged Care, or both, with Residential aged care as an extra inside Aged Care. Company admins
manage both. Switching a module or a segment off deletes nothing: its records stay and come back when you
switch it on again.

## Switch a module on or off

### What it's for
Install a module your plan includes so its pages open for your organisation, or uninstall one you don't
use.

### Who can do this
- Company admins. App Store opens for company admins and platform admins, and the database accepts a module change only from a login that holds the company admin role in your organisation.
- Platform admins need the company admin role as well (see Not available below).
- Managers and other roles can't. App Store sends them back to their home page (GAP-015). In the PRTCAS organisation everyone can open App Store, but only admins can use its Install and Uninstall buttons.

### Before you start
- The module must be in your plan. A card that shows **Upgrade plan** is not in your plan. A card that shows **Upgrade Plan** with a lock is in your plan, but every module slot your plan allows is in use.
- To uninstall a module, first uninstall any installed module that needs it.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **App Store** |
| Manager | No access: the footer **App Store** link sends you back to your dashboard. Ask a company admin (GAP-015). |

Page: `/app-store`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **App Store**. `→ /app-store`
2. Find the module: type part of its name in **Search modules...**, or open the **Available** tab.
3. Optionally, click **Learn More** on its card to see what it does and, under **Dependencies**, which modules it needs. The ones with a tick are already on.
4. To switch the module on, click **Install** on its card.
5. To switch a module off, open the **Installed** tab and click **Uninstall** on its card.

### What you see after
- "Auto-installing dependencies: {modules}" — shown as soon as you click **Install**. The list names the module you clicked as well as any modules it needs that are off. They are all switched on in the same step.
- "{count} modules installed successfully" — the module, and every module it needed, is now on, and its pages open for everyone in your organisation whose role allows them. The count includes the module you clicked twice, so it is one more than the number of modules switched on.
- "Module uninstalled — removed from sidebar" — the module's pages now show "{module} is not switched on". Its records are kept.
- The counts under the page title change. On a plan with a module limit, a badge shows "{used}/{max} module slots used ({plan})"; on a plan without one it shows "Unlimited ({plan})". The plan appears by its internal name, so Growth shows as `professional`.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Cannot uninstall: {modules} depend on this module" | Another installed module needs this one. | Uninstall the modules named first, then uninstall this one. |
| "Failed to install module" | The install didn't go through. Often the database's own reason appears instead of this message, for example when your login isn't a company admin. | Check that you are a company admin, reload the page and try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- The button on each card comes from the list of modules your plan includes, the same list the database checks. **Upgrade plan** means your plan doesn't include the module, and opens the plan comparison page. **Upgrade Plan** with a lock means your plan includes it but every module slot is in use, and opens Subscription. — *Source:* `src/pages/AppStore.tsx` · `"getDefaultModulesForPlan(tenantPlan as PlanTier).includes(mod.id)"` ; `src/pages/AppStore.tsx` · `"!canInstallMore && !isPlatform"`
- The database switches a module on only if your plan includes it, and only for a company admin of your organisation. Switching a module off is always allowed. — *Source:* `supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql` · `"is_enabled is not true or public.module_entitled_for_tenant(tenant_id, module_id)"` ; `supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql` · `"and public.has_role(auth.uid(), 'company_admin')"`
- Installing a module also installs the modules it needs that are off. The list of modules to switch on includes the module itself, then adds it again, which is why the success message counts it twice. — *Source:* `src/pages/AppStore.tsx` · `"const allToInstall = [...missingDeps, moduleId];"` ; `src/pages/AppStore.tsx` · `"${moduleIds.length} modules installed successfully"`
- If the install fails, the message shows the reason the database gave, and "Failed to install module" only when there is none. — *Source:* `src/pages/AppStore.tsx` · `"onError: (e: Error) => toast.error(e.message || "Failed to install module"),"`
- Modules marked **Coming Soon** can't be installed yet: their cards have no Install button. — *Source:* `src/pages/AppStore.tsx` · `"if (isComingSoon) return"`
- A module works only while it and every module it needs are on. An Enterprise add-on works only on the Enterprise plan, even if it is switched on. — *Source:* `src/hooks/use-tenant-modules.ts` · `"return required.every((id) => PLATFORM_MODULES.includes(id) || enabledModuleIds.includes(id));"` ; `src/hooks/use-tenant-modules.ts` · `"if (isPremiumModule(moduleId) && !canAccessPremium(tenantPlan)) return false;"`
- Modules marked **Core** have no Install or Uninstall button, so they can't be switched off here. — *Source:* `src/pages/AppStore.tsx` · `"if (isCore) return"`
- Uninstalling only switches the module off. Its records stay. — *Source:* `src/pages/AppStore.tsx` · `".update({ is_enabled: false })"`
- When your organisation is created, every module its plan includes is switched on. Whenever the plan changes, every module the new plan includes is switched on, including any you had uninstalled, and modules it doesn't include are switched off. Their records are kept. — *Source:* `supabase/migrations/20260925130000_subscription_pending_plan.sql` · `"IF TG_OP = 'INSERT' OR NEW.plan IS DISTINCT FROM OLD.plan THEN"` ; `supabase/migrations/20260925130000_subscription_pending_plan.sql` · `"ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;"` ; `supabase/migrations/20260925130000_subscription_pending_plan.sql` · `"AND NOT (tm.module_id = ANY (public.plan_default_modules(NEW.plan::text)));"`
- App Store opens for company admins and platform admins. In the PRTCAS organisation it opens for every role, but its Install and Uninstall buttons work only for admins. — *Source:* `src/App.tsx` · `"if (!tenant.is_platform && !hasRole("company_admin") && !hasRole("platform_admin")) {"` ; `src/pages/AppStore.tsx` · `"disabled={!isAdmin || installMutation.isPending}"`

### Not available
> The **Modules** tab on the Admin page only lists modules with an Active or Off badge. You can't switch a module on or off there: use App Store. (GAP-020)

> The **Pricing** line in a module's **Learn More** box ("Free — included in all plans" or "Included in Professional & Enterprise plans") doesn't match what each plan includes. Go by the button on the card instead: **Install** means your plan includes the module, and **Upgrade plan** means it doesn't. (NEW-staff-admin-setup-31)

> If you're a platform admin without the company admin role, App Store lets you click **Install** and **Uninstall**, but the database accepts a module change only from a company admin. An install fails with the database's reason. An uninstall changes nothing, yet "Module uninstalled — removed from sidebar" still appears. Ask a company admin to make the change. (NEW-staff-admin-setup-32)

### Related
- Guide `enable-module` (the hand-written in-app guide for this task)
- [Install a bundle of modules](#install-a-bundle-of-modules)
- [Switch on a module when a page says it is not switched on](#switch-on-a-module-when-a-page-says-it-is-not-switched-on)
- [Compare plans and what each includes](trial-plans-and-billing.md#compare-plans-and-what-each-includes)
- [Change your plan or billing cycle](trial-plans-and-billing.md#change-your-plan-or-billing-cycle)

## Install a bundle of modules

### What it's for
Switch on a set of related modules in one go from the Bundles tab of App Store.

### Who can do this
- Company admins, as for single modules. The **Install Bundle** button is greyed out for anyone who isn't a company admin or platform admin.
- A platform admin without the company admin role can click **Install Bundle**, but the database refuses the install (NEW-staff-admin-setup-32).

### Before you start
- Every module in the bundle, and every module those need, must be in your plan. On the **All** tab, a module whose card shows **Upgrade plan** is not in your plan.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **App Store** → **Bundles** tab |
| Manager | No access. Ask a company admin (GAP-015). |

Page: `/app-store` · Tab: **Bundles**

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **App Store**. `→ /app-store`
2. Open the **Bundles** tab.
3. On the bundle's card, check the modules it lists. The ones already on have a tick.
4. Click **Install Bundle**.

### What you see after
- "{count} modules installed successfully" — every module in the bundle that was off, plus the modules they need, is now on. If only one module was off, you see "Module installed — it's now available in the sidebar" instead.
- Once every module in the bundle is on, its card shows **Complete** instead of **Install Bundle**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "All modules in this bundle are already installed" | Every module in the bundle, and every module they need, is already on. | Nothing to do. |
| "Failed to install module" | Nothing in the bundle was switched on. Often the database's own reason appears instead of this message, for example when one of the modules isn't in your plan. | On the **All** tab, check each module in the bundle for **Upgrade plan**. Install the ones your plan includes one at a time. |

### Rules behind it
- A bundle is installed in one step, together with the modules its modules need. If any one of them isn't in your plan, the database refuses the whole step: an error message appears and nothing in the bundle is switched on. — *Source:* `src/pages/AppStore.tsx` · `"installMutation.mutate(finalList);"` ; `supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql` · `"is_enabled is not true or public.module_entitled_for_tenant(tenant_id, module_id)"`
- Modules already on are left as they are. — *Source:* `src/pages/AppStore.tsx` · `"const finalList = Array.from(allIds).filter((id) => !isInstalled(id));"`
- Enterprise add-ons, such as payroll, the auditor portal and AI agents, are included only in the Enterprise plan, so a bundle that contains one installs only on Enterprise. — *Source:* `src/lib/module-tiers.ts` · `""payroll", "auditor-portal", "field-service""` ; `src/lib/module-tiers.ts` · `"return plan === "enterprise";"`

### Not available
> The plan named at the bottom of a bundle card, such as "Professional plan required", "Free with Professional" or "Included in Professional", isn't reliable. Some bundles include Enterprise add-ons such as payroll, which only the Enterprise plan includes. Before you click **Install Bundle**, check each of its modules on the **All** tab. (NEW-staff-admin-setup-31)

### Related
- [Switch a module on or off](#switch-a-module-on-or-off)

## Switch on a module when a page says it is not switched on

### What it's for
When a page shows that its module is not switched on, a company admin can switch the module on in App
Store, as long as your plan includes it.

### Who can do this
- Company admins switch the module on. Anyone can see the screen.
- Managers, employees and viewers see the same buttons, but they lead back to their home page (GAP-015, GAP-055).

### Before you start
- Note the module name in the screen's heading.

### Where
| You are | How to get there |
|---|---|
| Company admin | On the screen, click **Open Modules** |
| Manager, employee or viewer | Ask a company admin to switch the module on (GAP-015, GAP-055). |

Page: `/app-store`

### Steps
1. On the screen, click **Open Modules**. `→ /app-store`
2. Type the module name from the heading in **Search modules...**.
3. If the module's card shows **Install**, click it.
4. If the card shows **Upgrade plan** instead, your plan doesn't include the module: click **Upgrade plan** to compare plans. `→ /apps`
5. If the card shows **Upgrade Plan** with a lock, every module slot your plan allows is in use: uninstall a module you don't use, or click **Upgrade Plan** to open Subscription. `→ /settings/subscription`
6. Once the module is installed, go back to the page you were opening.

### What you see after
- The page opens once the module, and every module it needs, is on.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{module} is not switched on" | You still see it after installing: a module it needs is off, or it is an Enterprise add-on and your plan isn't Enterprise. | In App Store, click **Learn More** on the module's card and install each module under **Dependencies** that has no tick. For an Enterprise add-on, change your plan. |
| "Couldn't check which modules are switched on" | ProtectorCare couldn't read your organisation's modules, so it can't tell whether this one is on. | Click **Try again**. If it keeps happening, reload the page. |
| "{module} — Coming Soon" | The module isn't built yet, so there is nothing to switch on. | Click **Back to Dashboard**. |

### Rules behind it
- The screen replaces the page when its module is off, when any module it needs is off, or when it is an Enterprise add-on and the plan isn't Enterprise. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (moduleId && !modulesLoading && !isModuleEnabled(moduleId)) {"` ; `src/hooks/use-tenant-modules.ts` · `"const required = resolveDependencies(moduleId);"`
- If the modules can't be read, the page shows an error with **Try again**, never the not-switched-on screen. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (moduleId && modulesError) {"`
- A module marked Coming Soon shows its own screen instead, whatever your plan. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (mod?.status === "coming_soon") {"`
- **Open Modules** opens App Store. The screen's own **Upgrade plan** button opens Subscription, which only company admins and platform admins can open. — *Source:* `src/components/ProtectedRoute.tsx` · `"<Link to="/app-store">Open Modules</Link>"` ; `src/components/ProtectedRoute.tsx` · `"<Link to="/settings/subscription">Upgrade plan</Link>"` ; `src/App.tsx` · `"<Route path="/settings/subscription" element={<ModuleRoute roles={["company_admin", "platform_admin"]}>"`

### Not available
> The screen shows **Open Modules** and **Upgrade plan** to every role, but only company admins can use them. Anyone else who clicks them is sent back to their home page. (GAP-015, GAP-055)

### Related
- Guide `enable-module`
- [Switch a module on or off](#switch-a-module-on-or-off)

## Turn a care segment (NDIS or Aged Care) on or off

### What it's for
Switch NDIS or Aged Care on or off for your whole organisation. Nothing is deleted when you turn a
segment off, and its records come back when you turn it on again.

### Who can do this
- Company admins and platform admins. The **Care Services** link and page are for those two roles only, and the database refuses a change from anyone else.

### Before you start
- At least one care segment must stay on, so you can turn one off only while the other is on.
- Starter, Growth and Business include two care segments and Enterprise has no limit, so any plan can run NDIS and Aged Care together.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **Care Services** |
| Manager | No access: the link isn't in your menu. Ask a company admin. |

Page: `/settings/care-services`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **Care Services**. `→ /settings/care-services`
2. Find the segment's card: **NDIS** or **Aged Care**.
3. Click the switch at the top right of the card.
4. Read the confirmation box, then click **Confirm**.

### What you see after
- The card's badge changes to "Active since {date}" when the segment is on, or to "Off".
- When you turn a segment off, the message ends "Existing data is preserved but hidden." Nothing is deleted.
- With both segments on, a button showing your current segment appears next to **Sign out** at the bottom of the sidebar, so each person can choose the segment they work in.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "At least one care segment must be active." | Only one segment is on, so its switch is greyed out (the **One segment required** notice). | Turn the other segment on first, then turn this one off. |
| "Your plan includes {count} care segment{s}. Upgrade to run more." | The page counted every care segment your plan includes as already on. Every plan includes at least two, so you shouldn't see this when you turn on NDIS or Aged Care. | Contact ProtectorCare support. |
| "Failed to update capability: {error}" | The change wasn't saved. | Reload the page and try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- Only company admins and platform admins of your organisation can change care segments. The database refuses anyone else. — *Source:* `supabase/migrations/20260427131616_3a7ee5b7-009b-4d53-8d16-1fa4c5d923d6.sql` · `"OR public.has_role(auth.uid(), 'platform_admin'))"` ; `src/App.tsx` · `"<Route path="/settings/care-services" element={<ModuleRoute roles={["company_admin", "platform_admin"]}>"`
- The page keeps at least one segment on by greying out the switch of the last segment that is on. The page checks this and the plan's segment limit; the database checks only who is making the change. — *Source:* `src/pages/CareServices.tsx` · `"const lastOne = enabled && enabledCount <= 1;"` ; `src/pages/CareServices.tsx` · `"if (nextEnabled && maxCaps != null && enabledCount >= maxCaps) {"`
- Starter, Growth and Business each include two care segments. Enterprise has no limit. — *Source:* `src/lib/plan-schemas.ts` · `"starter: 2,"` ; `src/lib/plan-schemas.ts` · `"professional: 2,"` ; `src/lib/plan-schemas.ts` · `"business: 2,"` ; `src/lib/plan-schemas.ts` · `"enterprise: null,"`
- Turning a segment off only marks it off, with the time and who did it. Its records are not touched. — *Source:* `src/pages/CareServices.tsx` · `"payload.disabled_at = new Date().toISOString();"`
- If the segment someone was working in is turned off, they are moved to the first segment still on (NDIS before Aged Care). — *Source:* `src/contexts/ActiveSegmentContext.tsx` · `"const fallback = availableSegments[0];"` ; `src/hooks/use-tenant-capabilities.ts` · `"if (ndis) availableSegments.push("ndis");"`

### Related
- [Turn residential aged care on or off](#turn-residential-aged-care-on-or-off)
- [Change the care segment you are working in](#change-the-care-segment-you-are-working-in)

### Help guide
```help-guide
id: care-segment-add
version: 1
keywords: [aged care, ndis, segment, care segment, residential, care services, second segment, turn off segment, add segment]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/care-services
```

## Turn residential aged care on or off

### What it's for
Turn on Residential aged care if you run a residential aged care service. The page describes it as adding
24/7 RN coverage, AN-ACC funding, care minutes and the Quality Indicators (Star Ratings), none of which
apply to Support at Home. That description is quoted from the screen and still needs a domain reviewer's
check (owner decision D8).

### Who can do this
- Company admins and platform admins, as for care segments.

### Before you start
- **Aged Care** must be on. The **Residential aged care** switch appears inside the Aged Care card only then.
- Turn it on only if you run a residential aged care service.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **Care Services** → the **Aged Care** card |
| Manager | No access. Ask a company admin. |

Page: `/settings/care-services`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **Care Services**. `→ /settings/care-services`
2. In the **Aged Care** card, find **Residential aged care**.
3. Click the switch next to it.
4. Read the confirmation box, then click **Confirm**.

### What you see after
- Its badge changes to "Active since {date}", or to "Off".
- While you work in Aged Care, Client Management shows the **RN Coverage**, **Care Minutes**, **Quality Indicators** and **Residential Funding** tabs. They are hidden while Residential aged care is off.
- Turning it off deletes nothing: the message ends "Existing data is preserved but hidden."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Failed to update capability: {error}" | The change wasn't saved. | Reload the page and try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- Residential aged care is a mode of Aged Care, not a segment. It doesn't count towards your plan's segment limit, and the rule that one segment must stay on doesn't apply to it. — *Source:* `src/pages/CareServices.tsx` · `"if (row.subCapability) {"` ; `src/pages/CareServices.tsx` · `"r.enabled && r.capability !== RESIDENTIAL_CAP"`
- It has no effect while Aged Care is off. If Aged Care is switched back on, Residential aged care is as you left it. — *Source:* `src/hooks/use-tenant-capabilities.ts` · `"const residentialAgedCare = agedCare && (map.get("care.aged_care_residential") ?? false);"`
- The residential tabs in Client Management show only while Residential aged care is on. — *Source:* `src/pages/ClientManagement.tsx` · `"(!item.residentialOnly || residentialAgedCare)"`

### Related
- [Turn a care segment (NDIS or Aged Care) on or off](#turn-a-care-segment-ndis-or-aged-care-on-or-off)

## Change the care segment you are working in

### What it's for
Choose whether you are working in NDIS or Aged Care when your organisation runs both. Client Management
follows your choice.

### Who can do this
- Anyone who uses the back-office sidebar, once your organisation has both NDIS and Aged Care on. Each person makes their own choice.

### Before you start
- Both **NDIS** and **Aged Care** must be on in **Care Services**. With only one on, the button isn't shown.
- The sidebar must be expanded: the button is hidden while the sidebar is collapsed. Click **Toggle sidebar** at the top left to expand it.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | At the bottom of the sidebar, next to **Sign out**: the button showing the segment you are in (**Switch active care segment**) |

Page: any back-office page with the sidebar.

### Steps
1. At the bottom of the sidebar, click the button next to **Sign out** that shows your current segment.
2. Under **Active care segment**, choose **NDIS** or **Aged Care**.

### What you see after
- The button shows the segment you chose, and the menu marks it "Active".
- Client Management (for managers and admins) follows your choice: its heading reads "{segment} Compliance & Client Management" and it shows only that segment's tabs. For example, **SaH Claims** and **DEX Reporting** show only in Aged Care.
- Your choice is kept in this browser only. Other people, and you on another device, choose separately.

### If something goes wrong
If the button isn't there, check that both segments are on in **Care Services** and that the sidebar is
expanded. Only company admins can turn a segment on.

### Rules behind it
- The button appears only when at least two segments are on. — *Source:* `src/components/SegmentSwitcher.tsx` · `"if (!hasMultiple || !activeSegment) return null;"`
- Your choice is saved in this browser's storage, not on your account. — *Source:* `src/contexts/ActiveSegmentContext.tsx` · `"window.localStorage.setItem(STORAGE_KEY, segment);"`
- The segment picker at the top of Client Management changes the same choice. — *Source:* `src/pages/ClientManagement.tsx` · `"setActiveSegment(v);"`

### Related
- [Turn a care segment (NDIS or Aged Care) on or off](#turn-a-care-segment-ndis-or-aged-care-on-or-off)
