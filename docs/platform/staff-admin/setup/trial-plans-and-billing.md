---
title: Trial, plans and billing
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: []
routes: [/settings/subscription, /apps, /settings?tab=billing]
sources:
  - src/components/TrialGate.tsx
  - src/lib/trial.ts
  - src/pages/SubscriptionSettings.tsx
  - src/hooks/use-plan-switch.ts
  - src/pages/AppsModules.tsx
  - src/components/billing/BillingInvoicesCard.tsx
  - src/components/billing/ActivateSubscriptionButton.tsx
  - src/lib/stripe.ts
  - src/lib/edge-function-error.ts
  - src/lib/plan-schemas.ts
  - src/lib/plan-change.ts
  - src/components/QueryError.tsx
  - src/components/AccountMenu.tsx
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/pages/Settings.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/admin/GlobalControlWizard.tsx
  - supabase/functions/billing/change-plan.ts
  - supabase/functions/billing/portal.ts
  - supabase/functions/billing/sync-seats.ts
  - supabase/functions/billing/invoices.ts
  - supabase/functions/trial-set-plan/index.ts
  - supabase/functions/stripe-checkout/index.ts
  - supabase/functions/payments-webhook/index.ts
  - supabase/functions/_shared/billing-seats.ts
  - supabase/functions/_shared/trial-billing.ts
  - supabase/functions/_shared/billing-sync.ts
  - supabase/migrations/20260923100000_pricing_v4_per_worker.sql
  - supabase/migrations/20260923110000_trial_enforcement.sql
  - supabase/migrations/20260925160000_past_due_grace.sql
  - supabase/migrations/20260929090400_billing_grace_all_failures.sql
  - supabase/migrations/20261017090000_billing_grace_sms_route.sql
covers: [trial-and-activation, change-plan-subscription-page, change-plan-apps-modules, manage-billing-cancel, sync-billable-workers]
gaps: [GAP-004, GAP-005, GAP-010, GAP-011, GAP-015, NEW-staff-admin-setup-21, NEW-staff-admin-setup-22, NEW-staff-admin-setup-23]
status: current
last_verified: 444becf
---

# Trial, plans and billing

A new ProtectorCare workspace gets a 30-day free trial from the day it is created. After that it runs
on a paid plan, billed through Stripe per active worker, with a minimum number of workers on each plan.
Company admins look after the plan, payment details, invoices and cancellation on the Subscription
page. Managers can compare plans on Apps & modules but can't change them. If the trial ends without
payment details, or a failed payment isn't fixed within 10 days, back-office pages are replaced by an
"Activate your subscription" screen until an admin pays. Nothing is deleted while it is locked. Two
things people often expect don't work this way: the Recent Invoices list on Settings → Subscription &
Billing does not show ProtectorCare's invoices (GAP-010), and Unsubscribe in the Control Wizard does
not cancel the subscription (GAP-011).

## Add payment details during your free trial

### What it's for
Put a card on file before the 30-day trial ends, so the workspace keeps running without a lock. You
aren't charged until the trial ends.

### Who can do this
- Company admins and platform admins. The Subscription page admits only these roles, and the checkout service refuses anyone else.
- Other staff see the trial bar but no button. It tells them their admin can add payment details.

### Before you start
- Your workspace is in its free trial. A bar at the top of each page shows how many days are left.
- Pick your plan and billing cycle first if you want to: checkout uses the plan you are trialling (Starter if you haven't chosen one) and its cycle.

### Where
| You are | How to get there |
|---|---|
| Company admin | **Add payment details** on the trial bar at the top of any page, or top-right avatar (**Account menu**) → **Subscription** |
| Manager | The Subscription page doesn't open for managers. Ask a company admin. |

Page: `/settings/subscription`

### Steps
1. Click **Add payment details** on the trial bar at the top of the page. `→ /settings/subscription`
2. On the Subscription page, click **Add payment details** in the free-trial box.
3. In Stripe's checkout, enter your card details and confirm.

### What you see after
- Stripe brings you back to the Subscription page. Once Stripe has confirmed the card, the trial box says "Your payment details are on file." and shows the date your subscription starts.
- The bar at the top of each page changes to "Free trial: {days} left. Your subscription starts {when} — the card on file is charged then."
- With less than 48 hours of the trial left, there is no trial box: your plan shows as active straight away, and nothing is charged until the trial's end date.
- If you leave Stripe's checkout without finishing, you come back to the Subscription page and nothing changes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you." | Stripe has no price for this plan and billing cycle yet. | Email the address in the message, or try the other billing cycle. |
| "You already have a subscription — change plan from Apps & modules instead of starting a new one." | Your workspace already has a Stripe subscription, so a second checkout is refused. | Use **Manage billing & cancel** to update the card on that subscription. |
| "Only company admins can change the plan." | Your login doesn't have the company admin role. | Ask a company admin to add the payment details. |

### Rules behind it
- The trial runs for 30 days from the day the workspace is created. — *Source:* `supabase/migrations/20260923110000_trial_enforcement.sql` · `"alter table public.tenants alter column trial_ends_at set default (now() + interval '30 days');"`
- Checkout keeps the days left on your trial: with more than 48 hours to go, Stripe holds the subscription in trial and first charges the card on the trial's end date. — *Source:* `supabase/functions/_shared/trial-billing.ts` · `"if (left > STRIPE_MIN_TRIAL_MS + TRIAL_MARGIN_MS) return { kind: "trial", trial_end: unix(end) };"` ; `src/pages/SubscriptionSettings.tsx` · `"Checkout honours the remaining trial days, so adding a card early never charges early."`
- With less than 48 hours to go, the subscription starts at once, but its first charge is still on the trial's end date. — *Source:* `supabase/functions/_shared/trial-billing.ts` · `"if (left > ANCHOR_MIN_LEAD_MS) return { kind: "anchor_free", billing_cycle_anchor: unix(end), proration_behavior: "none" };"`
- Checkout uses the plan the workspace is trialling, or Starter if none was chosen. — *Source:* `src/pages/SubscriptionSettings.tsx` · `"const code = (sub?.plan_code as PlanCode | null) || "starter";"`
- On a per-worker plan, checkout bills the larger of your active workers and the plan minimum. — *Source:* `supabase/functions/stripe-checkout/index.ts` · `"quantity = billableQuantity(seats, Number(plan.min_seats ?? 5));"`
- Checkout always collects a card, and it refuses to start while the workspace already has a Stripe subscription. — *Source:* `supabase/functions/stripe-checkout/index.ts` · `"payment_method_collection: "always","` ; `supabase/functions/stripe-checkout/index.ts` · `"if (liveSub) return json({ error: "already_subscribed" }, 409);"`

### Related
- [Activate your subscription after the trial or a failed payment](#activate-your-subscription-after-the-trial-or-a-failed-payment)
- [Change your plan or billing cycle](#change-your-plan-or-billing-cycle)
- Guide `subscription-update-card-cancel` · [Update your card, see invoices or cancel](#update-your-card-see-invoices-or-cancel) (once payment details are on file)

### Help guide
```help-guide
id: trial-add-payment-details
version: 1
keywords: [add card, credit card, card, payment details, add payment, trial, free trial, days left, trial ends, before trial ends]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/subscription
```

## Fix a failed payment before the account locks

### What it's for
Pay a failed subscription charge during the 10 days when everything still works, so the workspace
never locks. This applies to the first charge after the trial and to any renewal.

### Who can do this
- Company admins and platform admins. The red bar shows them **Update payment details**; other staff are asked to let their admin know.

### Before you start
- A red bar at the top of each page says the payment didn't go through and gives the date the account locks.

### Where
| You are | How to get there |
|---|---|
| Company admin | **Update payment details** on the red bar, or top-right avatar (**Account menu**) → **Subscription** |
| Manager | The Subscription page doesn't open for managers. Ask a company admin. |

Page: `/settings/subscription`

### Steps
1. Click **Update payment details** on the red bar. `→ /settings/subscription`
2. In **Payment didn't go through**, click **Pay now**.
3. On Stripe's invoice page, pay with a new or updated card.

### What you see after
- The red bar goes once Stripe records the payment. Reload the page if it is still there.
- While the payment is outstanding, company admins also get bell notifications: one when the payment fails, then "Payment still outstanding: 3 days left", then "Last day: your account locks tomorrow".
- If the grace period ends unpaid, the notification is "Your account is locked until payment is made".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your last payment didn't go through. Everything keeps working until {date} while we retry; after that the account locks until it is paid." | A renewal charge failed and Stripe is retrying it. | Follow the steps above before the date shown. |
| "The first payment after your free trial didn't go through. Everything keeps working until {date} while we retry; after that the account locks until it is paid." | The first charge after the trial failed. | Follow the steps above before the date shown. |
| "Couldn't open the payment page. Please try again." | Stripe's payment page couldn't be opened. | Click **Pay now** again. If it keeps failing, contact ProtectorCare support. |
| "No billing account was found for this workspace. Choose a plan on the Subscription page." | There is no Stripe customer on file for this workspace. | Choose a plan with **Change plan** to add payment details. |

### Rules behind it
- Access continues for 10 days from the first failed charge. — *Source:* `supabase/migrations/20260925160000_past_due_grace.sql` · `"language sql immutable as $$ select interval '10 days' $$;"` ; `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"and coalesce(s.past_due_since, now()) > now() - public.billing_grace_period()));"`
- **Pay now** opens the open invoice's Stripe payment page; if there is no open invoice, it opens Stripe's billing portal instead. — *Source:* `supabase/functions/billing/portal.ts` · `"if (inv && typeof inv === "object" && inv.status === "open" && inv.hosted_invoice_url) {"`
- The notifications go to every company admin in the organisation, checked hourly. — *Source:* `supabase/migrations/20261017090000_billing_grace_sms_route.sql` · `"where p.tenant_id = r.tenant_id and ur.role = 'company_admin'::app_role"` ; `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"perform cron.schedule('billing-grace-notices', '35 * * * *', 'select public.run_billing_grace_notices();');"`

### Related
- [Activate your subscription after the trial or a failed payment](#activate-your-subscription-after-the-trial-or-a-failed-payment)
- [Update your card, see invoices or cancel](#update-your-card-see-invoices-or-cancel)

## Activate your subscription after the trial or a failed payment

### What it's for
Unlock your workspace when it shows "Activate your subscription" after the trial or a failed payment.
Nothing has been deleted.

### Who can do this
- Company admins and platform admins. The lock screen shows them the activate buttons.
- Everyone else sees a message asking them to contact their admin.

### Before you start
- The lock appears when the 30-day trial ends without payment details, or 10 days after a failed payment that is still unpaid.
- While it is locked, back-office pages show **Activate your subscription** instead of their content. The Subscription page and the MFA page still open, so you can always pay.
- To activate on a different plan, click **Choose a different plan** on the lock screen and pick the plan first.

### Where
| You are | How to get there |
|---|---|
| Company admin | The lock screen on any page, or top-right avatar (**Account menu**) → **Subscription** |
| Manager | You can't activate. Ask a company admin. |

Page: `/settings/subscription`

### Steps
1. On the lock screen, click **Activate your subscription**. After a failed payment the button reads **Activate — pay now**.
2. In Stripe, enter or update your card and pay.
3. Go back to ProtectorCare and reload the page if it still shows the lock.

### What you see after
- The lock lifts once Stripe confirms the payment.
- As the Subscription page says: "Nothing has been deleted — your workspace picks up exactly where it left off."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Ask your organisation's admin to activate the subscription. Nothing has been deleted." | Your login isn't a company admin, so you can't activate. | Ask a company admin in your organisation. |
| "Your 30-day free trial ended {on date}." | The trial ended without payment details. | Click **Activate your subscription**. |
| "The first payment after your free trial didn't go through, and the 10-day grace period has ended." | The first charge failed and wasn't paid within 10 days. | Click **Activate — pay now** and pay with a working card. |
| "Your subscription payment didn't go through, and the 10-day grace period has ended." | A renewal charge failed and wasn't paid within 10 days. | Click **Activate — pay now** and pay with a working card. |
| "No billing account was found for this workspace. Choose a plan on the Subscription page." | There is no Stripe customer on file for this workspace. | Click **Choose a different plan** and pick a plan. |
| "Couldn't open the payment page. Please try again." | Stripe's payment page couldn't be opened. | Try again. If it keeps failing, contact ProtectorCare support. |
| "Couldn't load your subscription. Reload the page and try again." | Your plan details didn't load, so checkout can't start. | Reload the page, then click the button again. |
| "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you." | Stripe has no price for this plan and billing cycle yet. | Email the address in the message. |

### Rules behind it
- The lock screen is never shown on the Subscription page or the MFA page. — *Source:* `src/lib/trial.ts` · `"export const TRIAL_EXPIRED_ALLOWED_PATHS = ["/settings/subscription", "/mfa"];"`
- The platform organisation and the Enterprise plan are never locked by the trial. — *Source:* `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"when y.plan = 'enterprise' or y.trial_ends_at is null then 'exempt'"`
- After a failed payment, activating pays the open invoice; otherwise it starts Stripe Checkout. — *Source:* `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"'activation', case when y.b_status in ('past_due', 'unpaid', 'incomplete') then 'pay_invoice' else 'checkout' end)"`
- Checkout after the trial has ended charges today for the days up to the next monthly (or yearly) anniversary of the trial's end, so your billing date stays the same. — *Source:* `supabase/functions/_shared/trial-billing.ts` · `"return { kind: "anchor_prorated", billing_cycle_anchor: unix(candidate), proration_behavior: "create_prorations" };"`
- An hourly job moves an unpaid workspace to the free plan when its trial or grace ends; paying sets the plan again from the Stripe subscription. — *Source:* `supabase/migrations/20260925160000_past_due_grace.sql` · `"set plan = 'free', trial_expired_at = now(), updated_at = now()"` ; `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"set plan = 'free', updated_at = now()"` ; `supabase/functions/_shared/billing-sync.ts` · `"const nextPlan = paid ? tenantPlanForCode(fields.plan_code) : "free";"`

### Related
- [Fix a failed payment before the account locks](#fix-a-failed-payment-before-the-account-locks)
- [Change your plan or billing cycle](#change-your-plan-or-billing-cycle)

### Help guide
```help-guide
id: trial-activate
version: 1
keywords: [trial, locked, activate, expired, payment failed, grace, pay now]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/subscription
```

## Change your plan or billing cycle

### What it's for
Upgrade, downgrade or switch to annual billing, and see when you're charged. The button on each plan
says what will happen before you click it.

### Who can do this
- Company admins and platform admins. The Subscription page admits only these roles, and the billing services check the role again.

### Before you start
- During the free trial, before you add payment details, switching plans is free and instant, and no card is needed.
- With a paid subscription, upgrades are charged pro-rata today, and downgrades wait until your next renewal.
- Enterprise is a tailored agreement: its button opens an email to the sales team.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Subscription**, or **Profile & settings** → **Subscription & Billing** tab → **Upgrade Plan** (**Manage plan** on Enterprise) |
| Manager | The Subscription page doesn't open for managers. Ask a company admin. |

Page: `/settings/subscription` · Also from `/settings?tab=billing`

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Subscription**. `→ /settings/subscription`
2. In **Current plan**, click **Change plan**. It says **Choose a plan** if no plan is on file yet.
3. In **Choose a plan**, pick **Monthly** or **Annual — 2 months free**.
4. Click the button on the plan you want, for example **Switch now — free during trial**, **Upgrade — pro-rata today** or **Downgrade — next cycle**.
5. To change only how often you're billed, click **Switch to annual billing — 2 months free** or **Switch to monthly billing** next to **Change plan** instead.

### What you see after
- "Plan switched — free during your trial. Reloading your workspace…" — the page reloads with the new plan's modules.
- "Upgraded — the pro-rata difference has been invoiced. Reloading your workspace…" — Stripe has charged the difference for the rest of this billing period.
- "Downgrade scheduled for {date} — you keep your current plan until then" — until then, the Subscription page shows which plan you're moving to and when.
- "Monthly billing starts {date} — you keep annual billing until then" — annual billing continues until the end of the paid year.
- **Choose & add payment details** and **Switch to this plan** open Stripe Checkout instead. **Contact sales** opens an email to the sales team.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Annual billing isn't available for this plan yet." | That plan has no annual price, so its button is greyed out. | Choose **Monthly**, or another plan. |
| "The pro-rata charge was declined, so the upgrade wasn't applied. Update your card in the billing portal and try again." | Stripe couldn't take the upgrade charge, so nothing changed. | Update the card through **Manage billing & cancel**, then try again. |
| "Your subscription isn't active — update your payment details in the billing portal first." | Stripe doesn't have the subscription as active. | Update the card through **Manage billing & cancel**, then try again. |
| "Your trial has ended — add payment details to change plans." | The trial ended while you were switching. | Follow [Activate your subscription after the trial or a failed payment](#activate-your-subscription-after-the-trial-or-a-failed-payment). |
| "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you." | Stripe has no price for this plan and billing cycle yet. | Email the address in the message. |
| "Only company admins can change the plan." | Your login doesn't have the company admin role. | Ask a company admin. |
| `stripe_error` | Stripe refused the change for another reason. | Try again later. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- During a trial with no card on file, a switch is free and instant; it is refused once the trial has ended. — *Source:* `supabase/functions/trial-set-plan/index.ts` · `"if (state !== "trial") {"`
- With a paid Stripe subscription, the plan changes on that subscription. ProtectorCare never starts a second one. — *Source:* `src/hooks/use-plan-switch.ts` · `"// A live subscription always changes in place — even with trial days left — never a second checkout."`
- An upgrade, or a move from monthly to annual, applies now and Stripe invoices the pro-rata difference. If the card is declined, nothing changes. — *Source:* `supabase/functions/billing/change-plan.ts` · `"proration_behavior: "always_invoice","` ; `supabase/functions/billing/change-plan.ts` · `"payment_behavior: "error_if_incomplete","`
- A downgrade, or a move from annual to monthly, starts at the end of the current billing period, with no refund for the current period. — *Source:* `supabase/functions/billing/change-plan.ts` · `"const effective = new Date(sub.current_period_end * 1000).toISOString();"` ; `supabase/functions/billing/change-plan.ts` · `"proration_behavior: "none","`
- Your modules follow the plan once the server sets it. — *Source:* `supabase/functions/payments-webhook/index.ts` · `"Setting tenants.plan fires trg_tenant_plan_sync_modules"`
- The billing-cycle button appears only when the other cycle is on sale for your plan. — *Source:* `src/pages/SubscriptionSettings.tsx` · `"cycleAvailable(currentPlan, otherCycle)"`
- Enterprise is never sold in the app: its button opens an email to sales. — *Source:* `src/hooks/use-plan-switch.ts` · `"mailto:hello@prtcas.com.au?subject=Enterprise%20plan%20enquiry"`
- Only company admins and platform admins can change the plan. — *Source:* `supabase/functions/billing/change-plan.ts` · `"if (!isAdmin) return json({ error: "admin_only" }, 403);"`

### Not available
> Managers can see buttons that lead to the Subscription page, such as **Upgrade Plan** on Settings → **Subscription & Billing** and **Upgrade plan** on a module that isn't switched on. They take a manager back to their home page instead. Ask a company admin to change the plan. (GAP-015)

### Related
- Guide `compare-plans` · [Compare plans and what each includes](#compare-plans-and-what-each-includes)
- [Cancel a scheduled downgrade](#cancel-a-scheduled-downgrade)
- [Check how your bill is worked out](#check-how-your-bill-is-worked-out)

### Help guide
```help-guide
id: subscription-change-plan
version: 1
keywords: [plan, upgrade, downgrade, annual, monthly, billing, subscription, pricing]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/subscription
```

## Cancel a scheduled downgrade

### What it's for
Stay on your current plan when a downgrade, or a move to monthly billing, is waiting for the end of the
billing period.

### Who can do this
- Company admins and platform admins. The Subscription page admits only these roles.

### Before you start
- A change is scheduled: under **Current plan** you see **Moving to {plan}** or **Moving to monthly billing**, with the date it happens.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Subscription**. The same notice is at the top of Sidebar → **Platform** → **Apps & modules**. |
| Manager | Ask a company admin. |

Page: `/settings/subscription`

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Subscription**. `→ /settings/subscription`
2. In the **Moving to {plan}** notice, click **Keep {plan}**.

### What you see after
- "Scheduled plan change cancelled" — the notice goes, and you stay on your current plan and billing cycle.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your subscription isn't active — update your payment details in the billing portal first." | Stripe doesn't have the subscription as active. | Update the card through **Manage billing & cancel**, then try again. |
| "Only company admins can change the plan." | Your login doesn't have the company admin role. | Ask a company admin. |

### Rules behind it
- Choosing the plan and cycle you already have cancels the scheduled change. — *Source:* `supabase/functions/billing/change-plan.ts` · `"// Same plan and cycle: the only thing to do is cancel a scheduled downgrade."`
- An upgrade also cancels any scheduled downgrade. — *Source:* `supabase/functions/billing/change-plan.ts` · `"await releaseSchedule(); // an upgrade supersedes any scheduled downgrade"`

### Related
- [Change your plan or billing cycle](#change-your-plan-or-billing-cycle)

## Compare plans and what each includes

### What it's for
See each plan's modules and limits; admins confirm changes. Managers can browse the plans but can't
change them.

### Who can do this
- Company admins, platform admins and managers can open Apps & modules (its route admits all three).
- Only company admins and platform admins can confirm a change. A manager's confirm button is greyed out.

### Before you start
- Every plan includes the dashboard, settings, branding and Apps & modules. Reporting comes with the Growth plan and above.
- Plans are billed per active worker, never below the plan's minimum.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Platform** → **Apps & modules — {organisation}** (your organisation's name) |
| Manager | Sidebar → **Platform** → **Apps & modules — {organisation}** (your organisation's name) |

Page: `/apps`

### Steps
1. Open **Apps & modules** from the **Platform** group in the sidebar. `→ /apps`
2. Click a plan card to see every module it includes and its limits. **Back to Apps & modules** takes you back to the plan cards.
3. To move to a plan, click **Upgrade to {plan}** or **Switch to {plan}** on its detail, or **Upgrade**, **Downgrade** or **Choose** on its card. For Enterprise, **Contact sales** opens an email to the sales team.
4. Read the confirmation: the **Billing change**, the modules added or removed, and the plan's limits. Nothing changes until you confirm.
5. If you are a company admin, click the confirm button, for example **Confirm upgrade — pay pro-rata today**, **Confirm downgrade — change next cycle** or **Continue to checkout**. To back out, click **Cancel — keep {plan}**.

### What you see after
- The change happens exactly as on the Subscription page, with the same messages, for example "Plan switched — free during your trial. Reloading your workspace…".
- On a downgrade the confirmation says "Records in removed modules are kept, not deleted — they come back if you upgrade again."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your tenant admin confirms plan changes." | You're a manager. You can compare plans but not change them. | Ask a company admin to make the change. |
| "Couldn't load {what}" | The plans or your subscription didn't load. | Click **Try again**. |
| "The pro-rata charge was declined, so the upgrade wasn't applied. Update your card in the billing portal and try again." | Stripe couldn't take the upgrade charge, so nothing changed. | Update the card through **Manage billing & cancel**, then try again. |
| "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you." | Stripe has no price for this plan yet. | Email the address in the message. |

### Rules behind it
- Managers can open the page, but the confirm button works only for company admins and platform admins, and the billing services check the role again. — *Source:* `src/App.tsx` · `"<Route path="/apps" element={<ModuleRoute roles={MANAGER_ROLES}>"` ; `src/pages/AppsModules.tsx` · `"disabled={ps.switching || !canConfirm}"`
- Confirming here makes the same change as the Subscription page. — *Source:* `src/pages/AppsModules.tsx` · `"the switch itself goes through usePlanSwitch (never a second Stripe subscription)."`
- A plan's module list leaves out the platform modules, because every plan has them. — *Source:* `src/lib/plan-change.ts` · `"Billable modules a tier entitles (platform modules excluded — every plan has them)."`
- Reporting isn't a platform module. It is part of the Growth plan and above, and the Free and Starter plans don't include it. — *Source:* `src/lib/module-tiers.ts` · `"export const PLATFORM_MODULES = ["dashboard", "settings", "app-store", "admin", "install"];"` ; `src/lib/module-tiers.ts` · `""hr", "recruitment", "onboarding-approvals", "fleet", "expenses", "reporting", "communications","`

### Not available
> The Enterprise plan card says it includes "SSO, IP allowlists". IP allow-lists are not built (GAP-004). Single sign-on can be set up, but its Enforce SSO switch doesn't block password sign-in (GAP-005). Check with ProtectorCare support before relying on either.

> Apps & modules says "Every plan also includes the platform: dashboard, settings, reporting, branding and Apps & modules." Reporting isn't in every plan: it comes with the Growth plan and above. On the Free and Starter plans, the Reporting page says its module is not switched on. (NEW-staff-admin-setup-23)

### Related
- Guide `subscription-change-plan` · [Change your plan or billing cycle](#change-your-plan-or-billing-cycle)
- Guide `enable-module` (switching single modules on or off)

### Help guide
```help-guide
id: compare-plans
version: 1
keywords: [plan, compare, modules, include, enterprise, growth, business, starter, price, cost, how much, per worker]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /apps
```

## Update your card, see invoices or cancel

### What it's for
Open the Stripe billing portal to change your card or cancel, and see ProtectorCare invoices.

### Who can do this
- Company admins and platform admins. The Subscription page admits only these roles, and the billing portal and invoice services refuse anyone else.

### Before you start
- Payment details have been added through Stripe. **Invoices** and **Manage billing & cancel** appear only after that.
- During the free trial with no card on file yet, click **Add payment details** in the free-trial box instead.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Subscription** |
| Manager | The Subscription page doesn't open for managers. Ask a company admin. |

Page: `/settings/subscription`

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Subscription**. `→ /settings/subscription`
2. Scroll to **Invoices** and click **View**, **Pay** or **PDF** on an invoice.
3. To change your card or cancel, click **Manage billing & cancel** under your plan.
4. In **Manage your subscription**, click **Open billing portal**.
5. In Stripe's billing portal, update your payment method or cancel the subscription.

### What you see after
- "Cancelling keeps access until the end of your current period." — the **Manage your subscription** box says this before you open the portal.
- Changes you make in Stripe's portal reach ProtectorCare automatically, and the portal links you back to the Subscription page.
- "Showing the latest 36 — older invoices are in the Stripe billing portal." appears when you have more invoices than the list shows.
- When a cancelled subscription ends, the plan drops to free and back-office pages show **Activate your subscription**, as after an expired trial. On a workspace that started with a free trial, the screen says the 30-day free trial ended, even though you cancelled (NEW-staff-admin-setup-22).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | ProtectorCare couldn't open Stripe's billing portal. The message is the same whatever the reason (NEW-staff-admin-setup-21). | Try again. If it keeps happening, contact ProtectorCare support. |
| "Couldn't load {what}" | The invoice list couldn't be read from Stripe. | Click **Try again**. |
| "Stripe has no invoices for this workspace yet." | Stripe hasn't raised an invoice yet, for example during the trial. | Nothing to do. Invoices appear after the first charge. |
| "Nothing has been invoiced yet — invoices appear here once payment details are added." | No Stripe customer is on file for this workspace. | Add payment details first. |

### Rules behind it
- Only company admins and platform admins can open the billing portal, and only once the workspace has a Stripe customer. — *Source:* `supabase/functions/billing/portal.ts` · `"if (!isAdmin) return json({ error: "Admin only" }, 403);"` ; `supabase/functions/billing/portal.ts` · `"if (!sub?.stripe_customer_id) return json({ error: "no_stripe_customer" }, 400);"`
- The invoice list shows your own organisation's latest 36 Stripe invoices. — *Source:* `supabase/functions/billing/invoices.ts` · `"limit: 36"`
- Changes made in Stripe are copied back by Stripe's notifications. — *Source:* `supabase/functions/payments-webhook/index.ts` · `"customer.subscription.created|updated|deleted"`
- When Stripe ends a cancelled subscription, the workspace's plan drops to free. — *Source:* `supabase/functions/_shared/billing-sync.ts` · `"const nextPlan = paid ? tenantPlanForCode(fields.plan_code) : "free";"`
- With no paid subscription left, the workspace is locked once its original trial end date has passed, and the lock gives the trial as the reason. — *Source:* `supabase/migrations/20260929090400_billing_grace_all_failures.sql` · `"when y.trial_ends_at < now() then 'trial_ended'"`

### Not available
> **Recent Invoices** on Settings → **Subscription & Billing** lists your organisation's own invoices, not ProtectorCare's. ProtectorCare invoices are under **Invoices** on the Subscription page. (GAP-010)

> **Unsubscribe** in the **Control Wizard**'s **Exit** section opens the email-unsubscribe page. It doesn't cancel your subscription. Cancel with **Manage billing & cancel** instead. (GAP-011)

### Related
- [Fix a failed payment before the account locks](#fix-a-failed-payment-before-the-account-locks)

### Help guide
```help-guide
id: subscription-update-card-cancel
version: 1
keywords: [card, credit card, cancel, invoices, billing portal, stripe, receipt]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/subscription
```

## Check how your bill is worked out

### What it's for
See what your plan costs for your number of workers. A per-worker plan bills each active worker, and
never fewer than the plan's minimum.

### Who can do this
- Company admins and platform admins. The Subscription page admits only these roles.

### Before you start
- Your plan is billed per worker. **Billable workers** appears only on per-worker plans.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Subscription** |
| Manager | Ask a company admin. |

Page: `/settings/subscription`

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Subscription**. `→ /settings/subscription`
2. In **Current plan**, read **Price per worker** and **Billable workers**. The brackets show your active workers and the plan minimum.
3. Read the estimated bill next to them, and **Next invoice** for the date it is charged (**Trial ends** during a trial with no card on file).
4. To compare plans for your number of workers, click **Change plan** and read the estimate on each plan.

### What you see after
- "Per worker, minimum 5 workers, unlimited participants." — the line at the top of **Choose a plan**, followed by your number of active workers.
- "Billed per active worker before each invoice, never fewer than {minimum}." — shown under the figures once payment details are on file.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {what}" | Your subscription or the plan list didn't load. | Click **Try again**. |

### Rules behind it
- A per-worker plan costs the price per worker times the larger of your active workers and the plan minimum. — *Source:* `src/lib/plan-schemas.ts` · `"Per-worker: unit × max(min_seats, workers)."`
- A billable worker is any active employee record that isn't deleted or demo data. — *Source:* `supabase/migrations/20260923100000_pricing_v4_per_worker.sql` · `"Billable workers for per-worker plans: active, non-deleted, non-demo employees in the tenant."`
- The worker count is sent to Stripe automatically a few days before each renewal. A change in the count is never charged part-way through a period. — *Source:* `supabase/functions/payments-webhook/index.ts` · `"Stripe fires invoice.upcoming a few days before each renewal."` ; `supabase/functions/_shared/billing-seats.ts` · `"nothing is charged mid-cycle"`
- Annual plans catch up on the worker count at renewal. — *Source:* `supabase/functions/_shared/billing-seats.ts` · `"Annual plans true-up at renewal."`

### Related
- [Update the worker count you're billed for](#update-the-worker-count-youre-billed-for)
- [Change your plan or billing cycle](#change-your-plan-or-billing-cycle)

## Update the worker count you're billed for

### What it's for
Send your active worker count to Stripe now, so your next invoice uses it (never fewer than the plan
minimum). Stripe also gets the count automatically before each renewal.

### Who can do this
- Company admins and platform admins. The Subscription page admits only these roles, and the sync service refuses anyone else.

### Before you start
- Your plan is billed per worker and payment details have been added. **Sync workers now** appears only then.
- Add or deactivate employee records first. The count is of active employee records.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Subscription** |
| Manager | Ask a company admin. |

Page: `/settings/subscription`

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Subscription**. `→ /settings/subscription`
2. In **Current plan**, check the **Billable workers** figure.
3. Click **Sync workers now**.

### What you see after
- "Stripe updated: {count} billable workers from your next invoice" — Stripe's count changed. Nothing is charged now.
- "Up to date: {count} billable workers" — Stripe already had this count.
- The line under the figures shows "Last synced to Stripe {time}."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The count couldn't be sent to Stripe. The message is the same whatever the reason (NEW-staff-admin-setup-21). | Try again later. Stripe also gets the count before each renewal. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Stripe bills the larger of the plan minimum and your billable workers. — *Source:* `supabase/functions/_shared/billing-seats.ts` · `"quantity = max(plan.min_seats, tenant_billable_seats(tenant))"`
- The change applies from the next invoice, with no charge part-way through a period. — *Source:* `supabase/functions/_shared/billing-seats.ts` · `"proration_behavior: "none","`
- Stripe's count changes only for a per-worker plan with a Stripe subscription. — *Source:* `supabase/functions/_shared/billing-seats.ts` · `"if (billingUnit === "worker" && subRow?.stripe_subscription_id) {"`
- Only company admins and platform admins can sync. — *Source:* `supabase/functions/billing/sync-seats.ts` · `"if (!isAdmin) return json({ error: "Admin only" }, 403);"`

### Related
- [Check how your bill is worked out](#check-how-your-bill-is-worked-out)

### Help guide
```help-guide
id: sync-billable-workers
version: 1
keywords: [workers, seats, bill, count, minimum, per worker]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/subscription
```
