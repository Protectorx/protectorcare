---
title: Tenant billing and plans
personas: [prtcas_operator]
roles: [platform_admin, company_admin]
modules: []
routes: [/admin/tenant-billing, /admin, /admin?tab=billing, /admin?tab=tenants]
sources:
  - src/components/AppSidebar.tsx
  - src/pages/admin/TenantBilling.tsx
  - src/lib/tenant-billing.ts
  - src/components/QueryError.tsx
  - src/lib/admin-design.ts
  - src/lib/query-errors.ts
  - src/hooks/use-prtcas-operator.ts
  - src/App.tsx
  - supabase/functions/billing/resync.ts
  - supabase/functions/_shared/billing-sync.ts
  - src/pages/Admin.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20260929090400_billing_grace_all_failures.sql
  - supabase/migrations/20260925160000_past_due_grace.sql
  - supabase/migrations/20260814140100_pricing_v3_four_tiers.sql
  - supabase/migrations/20260925130000_subscription_pending_plan.sql
  - supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql
  - supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql
covers: [op-tenant-billing, op-set-plan]
gaps: [GAP-076, GAP-077, NEW-prtcas-operator-42]
status: current
last_verified: 444becf
---

# Tenant billing and plans

PRTCAS operators use the **Tenant billing** page to see every tenant's billing state in one table:
who is in a free trial, who is in the 10-day payment grace, whose workspace is locked, and whose trial
ended without a paid plan. The states come from the same database function that drives each tenant's
own billing banners. Platform admins can also re-read every live Stripe subscription from this page,
which can change a tenant's plan to match Stripe. Apart from that resync, the page has no actions: you
can't change one tenant from it. The **Plan** tab of Platform Admin sets a plan directly, but only for
the tenant you are signed in to (GAP-077), and the **Tenants** tab there lists only your own tenant
(GAP-076).

## Check tenants in trial, grace or locked

### What it's for
See which tenants are in a free trial, in the 10-day payment grace, locked for non-payment, or finished their trial without paying.
Use it for daily oversight, or when a tenant tells you its billing banner looks wrong.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS tenant. The page is wrapped in the PRTCAS-only route gate, and the server refuses everyone else.
- A company admin of any other tenant who types the address is sent to the dashboard.

### Before you start
- The **Tenant billing** link shows only in the PRTCAS view. If the sidebar shows **Tenant admin** as your view, choose **PRTCAS platform admin** under **Signed in as** first.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform admin, or company admin of the PRTCAS tenant) | Sidebar → **Signed in as** → **PRTCAS platform admin**, then **Platform** → **Tenant billing** |

Page: `/admin/tenant-billing`

### Steps
1. At the top of the sidebar, under **Signed in as**, choose **PRTCAS platform admin**.
2. In the **Platform** group, click **Tenant billing**. `→ /admin/tenant-billing`
3. Read the four counts at the top: **In trial**, **Paying**, **Locked** and **Trial ended**.
4. Look through the **Needs attention** tab, which opens first. It lists tenants in payment grace, locked tenants, ended trials and trials that end within 7 days.
5. To see other tenants, click **Trials**, **Paying** or **All**.
6. In each row, read **Billing state** for the state and its dates, and **Stripe** for the subscription status.

### What you see after
- **Trial ends ≤ 7 days** or **In trial** — the free trial is running. The line under it reads "{days} left · ends {date}".
- **Payment grace** — a payment failed, but the tenant keeps its paid plan for now. The line under it reads "{days} of grace left · locks {date}".
- **Locked — payment failed** — the grace ran out, or Stripe cancelled the subscription after a failed payment. The line under it reads "Stripe {status} · workspace locked until paid".
- **Trial ended — not activated** — the trial end date has passed and no subscription counts as paid: "Ended {date} · no paid plan". This also covers a tenant whose subscription was cancelled without a failed payment.
- **Paying** — the subscription is active: "Stripe {status}". While Stripe's own card trial runs, it reads "Card on file · first charge {date}", so a tenant in a card trial counts as paying, not as in trial.
- **Exempt** — "Platform or enterprise agreement": the PRTCAS tenant when it has no paid subscription, even after a failed payment, or a tenant on Enterprise or with no trial end date that has neither a paid subscription nor a failed payment. An Enterprise tenant, or one with no trial end date, whose payment failed shows as **Locked — payment failed** instead. Exempt tenants appear only under **All**. The PRTCAS tenant is listed first and marked **(PRTCAS)**.
- In the **Stripe** column, "no card on file" means the tenant has no Stripe subscription at all. **Billable workers** is today's count of billable workers, and "synced {date}" is when the worker count was last synced with Stripe. **Scheduled change** shows a plan change booked for a later date, or a dash.
- "No tenants in this view." — no tenant is in the tab you picked.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The tenant list couldn't be read. The line under it gives the reason, followed by a line saying this is a loading error, not an empty list. It does not mean there are no tenants. | Click **Try again**. |
| "Only PRTCAS operators can do that." | The server doesn't count your login as a PRTCAS operator, so it refused the list. | Sign in with your PRTCAS login, or ask a platform admin to check your role. |
| "The server could not be reached. Check your connection and try again." | Your browser couldn't reach ProtectorCare. | Check your connection, then click **Try again**. |

### Rules behind it
- Only PRTCAS operators get the list: a platform admin, or a company admin whose tenant is the PRTCAS tenant. Anyone else gets `prtcas_only` from the server, and the page itself sends them to the dashboard. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"perform public._require_prtcas();"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"raise exception 'prtcas_only'"` ; `src/hooks/use-prtcas-operator.ts` · `"hasRole("platform_admin") || (hasRole("company_admin") && !!tenant?.is_platform)"`
- Each row's state comes from the function that drives the tenant's own banners, so what you see here is what the tenant sees. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"the same function that drives each tenant's own banners"`
- Tenants waiting to be deleted are left out of the list. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"<> 'pending_deletion'"`
- A trial counts as ending when 7 days or fewer are left. — *Source:* `src/lib/tenant-billing.ts` · `"(b.days_left ?? 99) <= 7"`
- The payment grace lasts 10 days from the first failed payment. During it the tenant keeps its paid plan. — *Source:* `supabase/migrations/20260925160000_past_due_grace.sql` · `"select interval '10 days'"` ; `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"and coalesce(s.past_due_since, now()) > now() - public.billing_grace_period()));"`
- A subscription that is active or in Stripe's card trial counts as paid. — *Source:* `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"and (s.status in ('active', 'trialing')"`
- A tenant is locked when no subscription counts as paid any more and Stripe still shows the failed payment: past due or unpaid after the grace, or cancelled after a failed charge. — *Source:* `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"and x.b_failed_at is not null))) as payment_locked"`
- A paid subscription decides first, then the PRTCAS tenant is exempt, then a failed payment locks the tenant. Only after that are Enterprise tenants and tenants with no trial end date exempt from the trial. — *Source:* `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"when y.is_paid then 'paid'"` ; `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"when coalesce(y.is_platform, false) then 'exempt'"` ; `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"when y.payment_locked then 'expired'"` ; `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"when y.plan = 'enterprise' or y.trial_ends_at is null then 'exempt'"`
- Any other tenant whose trial end date has passed without a paid subscription, and without a failed payment, counts as trial ended. — *Source:* `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"when y.trial_ends_at < now() then 'expired'"` ; `src/lib/tenant-billing.ts` · `"b.payment_locked ? "locked" : "trial_ended""`
- The **Needs attention** tab holds payment grace, locked, trial ended and trial ending. — *Source:* `src/pages/admin/TenantBilling.tsx` · `"const ATTENTION: Lifecycle[] = ["grace", "locked", "trial_ended", "trial_ending"];"`
- **Billable workers** is counted live, while the synced date is the last time the count reached Stripe. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"coalesce(public.tenant_billable_seats(t.id), 0)::int, s.seats_synced_at"`

### Related
- [Resync billing from Stripe](#resync-billing-from-stripe)
- [Set a plan directly for your own tenant](#set-a-plan-directly-for-your-own-tenant)

### Help guide
```help-guide
id: op-tenant-billing
version: 1
keywords: [tenant billing, trial, trials, grace, payment grace, locked, locked tenants, trial ended, billing state, past due, unpaid]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/tenant-billing
```

## Resync billing from Stripe

### What it's for
Re-read every live Stripe subscription and bring each tenant's billing state and plan back in line with Stripe.
Use it after Stripe webhooks were missed or failed, or when a tenant's billing state here doesn't match what Stripe shows.

### Who can do this
- Platform admins only. The **Check Stripe (dry run)** and **Resync from Stripe** buttons show only to them, and the billing function refuses anyone else.
- A company admin of the PRTCAS tenant sees "Resyncing from Stripe is limited to platform admins." at the foot of the page instead.

### Before you start
- Your login has the platform admin role.
- Run **Check Stripe (dry run)** first. It lists the subscription status differences and changes nothing.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar → **Signed in as** → **PRTCAS platform admin**, then **Platform** → **Tenant billing** |

Page: `/admin/tenant-billing`

### Steps
1. In the **Platform** group of the sidebar, click **Tenant billing**. `→ /admin/tenant-billing`
2. Click **Check Stripe (dry run)**.
3. Read the **Dry run — nothing changed** panel. It lists each tenant whose subscription status differs from Stripe's, and any subscription that couldn't be read.
4. Click **Resync from Stripe**.
5. Click OK when your browser asks "Re-read every live Stripe subscription and resync plans and billing state now?".
6. Read the **Resync result** panel, then click **Dismiss** to close it.

### What you see after
- "Resynced {count} subscription{s} from Stripe — audit-logged." — every subscription was re-read and written back. The table refreshes with the new states.
- "Resynced {done} of {total} subscriptions — {failed} failed (see the list)." — some subscriptions couldn't be read or saved. The result panel names each one.
- The panel's summary reads "{checked} live Stripe subscription{s} checked · {changed} differ from our records · {failed} could not be read." Each tenant that differs is listed as "ours {status} → Stripe {status}".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "error — {message}" | Shown next to a tenant in the result panel: Stripe couldn't return that tenant's subscription, or saving it failed. That tenant may not have been updated. | Check the subscription in Stripe, then run the resync again. |
| "Stripe resync failed" | The billing function failed without giving a reason, for example because Stripe isn't set up on the server. | Try again later. If it keeps failing, ask the engineering team to check the billing function. |
| `platform_admin_only` | The server doesn't count your login as a platform admin. | Ask a platform admin to run the resync. |
| "Authentication required" | Your session is missing. | Sign out, sign in again, then retry. |
| "Unauthorized" | Your session has expired or couldn't be checked. | Sign out, sign in again, then retry. |

### Rules behind it
- Only platform admins can run it, dry or real. The server checks the role itself, not the buttons. — *Source:* `supabase/functions/billing/resync.ts` · `"platform_admin_only"` ; `src/pages/admin/TenantBilling.tsx` · `"actions={isPlatformAdmin ?"`
- It re-reads only subscriptions that ProtectorCare bills through Stripe. Tenants with no Stripe subscription are skipped. — *Source:* `supabase/functions/billing/resync.ts` · `".eq("is_platform_billing", true)"` ; `supabase/functions/billing/resync.ts` · `".not("stripe_subscription_id", "is", null);"`
- A dry run writes nothing. — *Source:* `supabase/functions/billing/resync.ts` · `"if (!body.dry_run) {"`
- A subscription "differs" only when its Stripe status is not the status we hold. — *Source:* `supabase/functions/billing/resync.ts` · `"const changed = sub.status !== r.status;"`
- A real resync writes each subscription back through the same code as the Stripe webhook, so it can change a tenant's plan and, with it, the modules switched on. — *Source:* `supabase/functions/billing/resync.ts` · `"through the same code path as payments-webhook"` ; `supabase/functions/_shared/billing-sync.ts` · `"Setting tenants.plan fires trg_tenant_plan_sync_modules"`
- A past-due or unpaid subscription keeps the paid plan for 10 days from the first failure. After that, or once Stripe cancels, the tenant drops to Free. — *Source:* `supabase/functions/_shared/billing-sync.ts` · `"past_due / unpaid keep the paid plan for GRACE_MS (10 days)"` ; `supabase/functions/_shared/billing-sync.ts` · `"const nextPlan = paid ? tenantPlanForCode(fields.plan_code) : "free";"`
- It also recovers a missed first payment from Stripe's paid invoices. — *Source:* `supabase/functions/billing/resync.ts` · `"Recovers a missed invoice.paid webhook."`
- Each run is written to the audit log, as a dry run or a resync. — *Source:* `supabase/functions/billing/resync.ts` · `"action: body.dry_run ? "billing_resync_dry_run" : "billing_resync""`

### Not available
> The dry run compares only the subscription status. A plan, price or worker-count difference isn't listed and doesn't count towards "differ from our records", but a real resync still rewrites it, the tenant's plan included. A dry run that lists no differences doesn't mean a resync will change nothing. (NEW-prtcas-operator-42)

### Related
- [Check tenants in trial, grace or locked](#check-tenants-in-trial-grace-or-locked)

### Help guide
```help-guide
id: op-stripe-resync
version: 1
keywords: [stripe, resync, stripe resync, dry run, billing mismatch, missed webhook, webhook, subscription status, sync billing]
roles: [platform_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/tenant-billing
```

## Set a plan directly for your own tenant

### What it's for
Change the plan of the tenant you are signed in to, outside Stripe. It does not change any other tenant's plan.

### Who can do this
- Platform admins only. The **Set to {plan}** buttons show only to them, and the server refuses anyone else.
- A company admin of the PRTCAS tenant sees the same **Plan** tab with **Subscribe to {plan}** links and "Plans are changed through billing — subscribe or switch tiers in Settings → Subscription." instead.

### Before you start
- The change applies to the tenant you are signed in to. There is no tenant picker.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Press Ctrl+K (⌘K on a Mac), choose **Admin** under **Navigation** without typing, then open the **Plan** tab. There is no sidebar link to Platform Admin. |

Page: `/admin?tab=billing` · Tab: **Plan** (`?tab=billing`)

### Steps
1. Press Ctrl+K (⌘K on a Mac). Without typing anything, scroll the **Navigation** list and choose **Admin**. `→ /admin`
2. Open the **Plan** tab. `→ /admin?tab=billing`
3. Find the card marked **Current** to see the plan your tenant is on now.
4. On the card of the plan you want (Free, Starter, Growth, Business or Enterprise), click **Set to {plan}**.

### What you see after
- "Plan set to {plan}" — the page reloads straight away, so this message may only flash. After the reload, the card you chose is marked **Current**.
- The modules switched on follow the new plan: every module in the plan is switched on.
- The **Current plan:** line at the top shows the stored plan code, so Growth shows as professional.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "forbidden: platform_admin required to change a subscription plan" | The server doesn't count your login as a platform admin. | Ask a platform admin to make the change. |
| "Failed to set plan" | The change failed without a message. | Reload the page and try again. |

### Rules behind it
- Only a platform admin can set a plan. Everyone else, company admins included, changes plans through billing. — *Source:* `supabase/migrations/20260814140100_pricing_v3_four_tiers.sql` · `"forbidden: platform_admin required to change a subscription plan"` ; `src/pages/Admin.tsx` · `"{!isCurrent && isPlatformAdmin && ("`
- The button always sends the tenant you are signed in to. — *Source:* `src/pages/Admin.tsx` · `"_tenant_id: tenant.id,"`
- The palette's **Navigation** list is hidden once you type two or more characters, so choose **Admin** from the list without typing. — *Source:* `src/components/CommandPalette.tsx` · `"{debouncedQuery.length < 2 && ("`
- A plan change switches on every module the new plan includes. On a tenant other than the PRTCAS tenant, it also switches off modules the plan doesn't include. — *Source:* `supabase/migrations/20260925130000_subscription_pending_plan.sql` · `"ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;"` ; `supabase/migrations/20260925130000_subscription_pending_plan.sql` · `"IF TG_OP = 'UPDATE' AND NOT coalesce(NEW.is_platform, false) THEN"`
- A tenant's own admins can't change the plan column: only the Stripe webhook and platform admins can. — *Source:* `supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql` · `"plan_change_forbidden: subscription plan and module cap are set by the billing system, not by the client"`
- If the tenant has a live Stripe subscription, the next Stripe event or resync sets the plan back to what the subscription pays for. — *Source:* `supabase/functions/_shared/billing-sync.ts` · `"const nextPlan = paid ? tenantPlanForCode(fields.plan_code)"`

### Not available
> **Set to {plan}** changes only the tenant you are signed in to. The hint "Platform staff: you can set this tenant's plan directly." means your own tenant. There is no way in the app to change another tenant's plan; it follows that tenant's Stripe subscription. (GAP-077)

### Related
- [Resync billing from Stripe](#resync-billing-from-stripe)
- [Look at the Admin Tenants tab](#look-at-the-admin-tenants-tab)

## Look at the Admin Tenants tab

### What it's for
See the tenant rows your login can read on Platform Admin, with each one's plan and whether it is active. It shows only your own tenant, so use **Tenant billing** to see every tenant.

### Who can do this
- Platform admins only. The **Tenants** tab is hidden from everyone else.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Press Ctrl+K (⌘K on a Mac), choose **Admin** under **Navigation** without typing, then open the **Tenants** tab. There is no sidebar link to Platform Admin. |

Page: `/admin?tab=tenants` · Tab: **Tenants** (`?tab=tenants`)

### Steps
1. Press Ctrl+K (⌘K on a Mac). Without typing anything, scroll the **Navigation** list and choose **Admin**. `→ /admin`
2. Open the **Tenants** tab. `→ /admin?tab=tenants`

### What you see after
- The **Company Tenants** table lists **Company**, **Slug**, **Plan**, **Status** (**Active** or **Inactive**) and **Created** for each row.
- The tab has no buttons. You can't edit, deactivate or open a tenant from it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The tenant rows couldn't be read. The line under it gives the reason. | Reload the page. If it keeps failing, use **Tenant billing** instead. |

### Rules behind it
- Only platform admins load the list. — *Source:* `src/pages/Admin.tsx` · `"enabled: isPlatformAdmin,"`
- The tab reads the tenants table directly, and the only read rule on that table is "your own tenant". — *Source:* `supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql` · `"CREATE POLICY "Users can view their own tenant" ON public.tenants"` ; `supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql` · `"USING (id = public.get_user_tenant_id(auth.uid()));"`
- The **Total Tenants** count above the tabs counts the rows this list loaded. — *Source:* `src/pages/Admin.tsx` · `"String(tenants?.length || 0)"`

### Not available
> The **Tenants** tab lists only your own tenant, so **Total Tenants** shows 1, and it has no actions. To see every tenant's plan and billing state, use **Tenant billing**. (GAP-076)

### Related
- [Check tenants in trial, grace or locked](#check-tenants-in-trial-grace-or-locked)
- [Set a plan directly for your own tenant](#set-a-plan-directly-for-your-own-tenant)
