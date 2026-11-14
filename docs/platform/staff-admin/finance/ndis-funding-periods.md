---
title: NDIS funding periods
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [funding-periods]
routes: [/funding-periods]
sources:
  - src/pages/FundingPeriods.tsx
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/pages/OpsInbox.tsx
  - supabase/migrations/20260911090000_phaseL_ops_actions_act.sql
  - supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql
  - supabase/migrations/20260910150000_phaseK_verification_hardening.sql
  - supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260815120000_ndis_funding_periods.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - src/lib/form-feedback.ts
  - src/lib/module-tiers.ts
  - src/lib/budget-consumption.ts
  - src/components/client-management/NDISClaimsManager.tsx
  - src/components/BudgetReports.tsx
  - src/pages/ClientManagement.tsx
covers: [FUND-02]
gaps: [NEW-staff-admin-finance-41, NEW-staff-admin-finance-42, NEW-staff-admin-finance-43, NEW-staff-admin-finance-44]
status: current
last_verified: 444becf
---

# NDIS funding periods

An NDIS plan's money is released in tranches, and overspending the current tranche matters even when
the plan total still looks healthy. This page splits a participant's care plan into quarterly or monthly
funding periods, shows how much each period released and how much was carried in from the period before,
and moves the money left in a finished period into the next one. The periods are ProtectorCare's own
record, used to check your NDIS claims: nothing on this page is sent to the NDIA. The statements about
the law on this page (rollover ending on 1 February 2027, and monthly release for SIL, SDA and
plan-management funding) are quoted from the app and still need a domain reviewer's check (owner
decision D8).

> Not available: the **Needs attention** card at the top of the page never lists a period today, so it can't warn you that a period is overspent. See [Check which funding periods need attention](#check-which-funding-periods-need-attention). (NEW-staff-admin-finance-41)

## Generate NDIS funding periods

### What it's for
Split an NDIS care plan into quarterly or monthly funding periods, so spending is tracked against each tranche and not just the plan total.
Each period gets a share of the plan's funding in proportion to the number of days it covers.

### Who can do this
- Company admins, managers and platform admins, when the NDIS Funding Periods module is on for your organisation (it comes with the Growth plan and above). The page is closed to other roles.
- The database checks again when you click: you must be staff, and, unless you are a platform admin, the plan must belong to your organisation.

### Before you start
- The participant's care plan has a start date and an end date, and no funding periods yet. Only plans like that are listed, and the **Generate periods** card is hidden when there are none.
- The plan's funding is right. Each period's amount is fixed when you generate, as a share of the plan's funding buckets (the categories on Budget Reports, not the Funds Management tracker) or, when it has none, the plan's total budget.
- Decide the cadence. **Detect cadence** often picks quarterly for plans with SIL, SDA or plan-management funding, so choose **Monthly** yourself for those plans.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **NDIS Funding Periods** |
| Manager | Sidebar → **Finance insights** → **NDIS Funding Periods** |
| Working from the Ops Inbox | On a **Funding period gap** card, click **Check the plan dates / regenerate periods** |

Page: `/funding-periods`

### Steps
1. Open **NDIS Funding Periods** from the sidebar. `→ /funding-periods`
2. In the **Generate periods** card, open **Choose a plan…** and pick the plan. Each plan is shown with the client's name and the plan's start and end dates.
3. Leave the second list on **Detect cadence**, or choose **Quarterly** or **Monthly**.
4. Click **Generate**.

### What you see after
- "{n} {cadence} period(s) generated" — the periods appear under **Defined periods**, numbered from 1, with their **From** and **To** dates and the amount **Released** in each. The plan leaves the **Choose a plan…** list.
- From now on, each new NDIS claim for this participant is matched to the period its delivery starts in. A claim whose delivery runs past the end of that period is refused, so claim each period's days separately.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `the plan needs valid start and end dates before periods can be generated` | The plan's end date is before its start date. The message starts with a capital letter on screen. | Correct the dates on the care plan, then generate again. |
| "This plan already has periods." | The plan has periods already, for example because someone generated them after you opened the page. Nothing was created: a plan's periods are generated once. | Reload the page and find the plan under **Defined periods**. If its periods aren't listed, the page has reached its limit of 200 periods. |
| `care plan not found` | The plan was removed after you opened the page. The message starts with a capital letter on screen. | Reload the page and choose again. |
| "Couldn't load funding periods." | The page couldn't read the funding periods, so nothing is shown. | Reload the page. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- A plan's periods are generated once. When the plan has any periods, generating again creates nothing. — *Source:* `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"return jsonb_build_object('created', 0, 'reason', 'periods_already_exist');"`
- **Detect cadence** picks monthly when one of the plan's active funding buckets has a code or name containing "sil", "sda", "supported independent", "specialist disability accommodation" or "plan manage", and quarterly otherwise. Choosing **Quarterly** or **Monthly** overrides it. — *Source:* `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"or fb.category_name ilike '%plan manage%')"` ; `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"v_cadence := lower(coalesce(_cadence, ''));"`
- The funding buckets ProtectorCare creates from an uploaded NDIS plan are named Core Supports, Capacity Building, Capital Supports and Coordination of Supports, so **Detect cadence** picks quarterly for those plans. — *Source:* `src/lib/budget-consumption.ts` · `"core: "Core Supports","` ; `src/lib/budget-consumption.ts` · `"coordination: "Coordination of Supports","`
- Every period starts a whole number of steps (1 month, or 3 months) after the plan start date. The last period ends on the plan end date, so it can be shorter than the others. — *Source:* `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"v_end := least((cp.plan_start_date + (v_n + 1) * v_step - interval '1 day')::date, cp.plan_end_date);"`
- The total released across the periods is the sum of the plan's active funding bucket allocations, or the plan's total budget when the buckets add up to nothing. Each period gets a share by days covered, to the cent. A plan with neither releases $0 in every period. — *Source:* `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"v_total_cents := coalesce(nullif(v_alloc_cents, 0), (coalesce(cp.total_budget, 0) * 100)::bigint);"` ; `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"v_cents := (v_total_cents * v_days[i]) / v_total_days; -- integer floor"`
- Only staff (managers, company admins and platform admins) can generate periods, and only for their own organisation's plans unless they are platform admins. — *Source:* `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"raise exception 'only staff can generate funding periods' using errcode = '42501';"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`
- Periods in one plan can't overlap. — *Source:* `supabase/migrations/20260815120000_ndis_funding_periods.sql` · `"constraint funding_periods_no_overlap"`
- Each generation is written to the audit log with its cadence, the number of periods and the total released. — *Source:* `supabase/migrations/20261018080000_funding_periods_anchored_boundaries.sql` · `"values (cp.tenant_id, v_uid, 'funding_periods_generated', 'care_plans', cp.id,"`
- The plan list shows every care plan in your organisation that has both dates and no periods. It doesn't check the plan's programme or status, so pick the participant's current NDIS plan. — *Source:* `src/pages/FundingPeriods.tsx` · `".not("plan_start_date", "is", null).not("plan_end_date", "is", null),"`
- Once a participant has periods, a new NDIS claim is matched to the period that contains its delivery start date. A claim whose delivery runs past that period's end is refused, and a claim no period covers is accepted with a note that the plan may have lapsed. — *Source:* `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"Split the claim at the boundary so each tranche is charged for its own days."` ; `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"the plan may have lapsed]"`
- On the NDIS claims tab, a claim that crosses a period boundary is split into one line per period for you only when its item's unit is exactly H. Items with any other unit, including Hour (the unit new price guide items start with) and per-occurrence items, aren't split, so the claim is refused. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"Claim split into ${partCount} lines at the funding-period boundary"` ; `src/components/client-management/NDISClaimsManager.tsx` · `"const isHourly = (priceRow?.unit ?? "H") === "H";"`
- The NDIS Funding Periods module is part of the Growth plan and above. — *Source:* `src/lib/module-tiers.ts` · `"// NDIS funding tranches — Growth+ per the pricing proposal."`

### Not available
> There is no way in the app to change a period's dates or released amount, remove a plan's periods, or generate them again, even when the plan's funding or dates change later. The Ops Inbox button **Check the plan dates / regenerate periods** only opens this page. Check the plan's dates and funding before you click **Generate**. (NEW-staff-admin-finance-42)

> **Detect cadence** only looks at the names and codes of the plan's funding buckets, and the buckets ProtectorCare creates never mention SIL, SDA or plan management, so it picks quarterly for those plans. Choose **Monthly** yourself when the plan needs it. (NEW-staff-admin-finance-44)

> **Defined periods** lists at most 200 periods, and the page uses the same 200 to decide which plans have none. In a larger organisation, a plan whose periods aren't among them is offered under **Generate periods**, and generating it only says "This plan already has periods." (NEW-staff-admin-finance-43)

### Related
- [Roll over what's left at the end of a funding period](#roll-over-whats-left-at-the-end-of-a-funding-period)
- [Check which funding periods need attention](#check-which-funding-periods-need-attention)
- Guide `ndis-bulk-claim` (claiming against NDIS plans)

### Help guide
```help-guide
id: ndis-funding-periods
version: 1
keywords: [funding period, funding periods, tranche, tranches, quarterly, monthly, generate periods, ndis funding, cadence]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: [funding-periods]
surface: desktop
route: /funding-periods
```

## Roll over what's left at the end of a funding period

### What it's for
Move the money left in a finished funding period into the next period of the same plan.
The amount is added to the next period's carried-in amount, so it can still be spent there.

### Who can do this
- Company admins, managers and platform admins, when the NDIS Funding Periods module is on for your organisation. The page is closed to other roles.
- The database checks again when you click: you must be staff, and, unless you are a platform admin, the period must belong to your organisation.

### Before you start
- The period has ended. **Roll over** appears from the day after its **To** date. The page counts days in UTC, so in Australia the button appears part-way through that morning rather than at midnight.
- The plan has a later period. Money never moves into a different plan, so a plan's last period can't be rolled over.
- It is before 1 February 2027. From that date every rollover is refused.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **NDIS Funding Periods** |
| Manager | Sidebar → **Finance insights** → **NDIS Funding Periods** |

Page: `/funding-periods`

### Steps
1. Open **NDIS Funding Periods** from the sidebar. `→ /funding-periods`
2. In **Defined periods**, find the period by its **Client**, period number and **From** and **To** dates.
3. In the **Rollover** column, click **Roll over**. There is no confirmation step: the rollover happens straight away.

### What you see after
- "${amount} rolled into period #{n}" — the amount is added to **Carried in** on the next period, and this period now shows **rolled**.
- "Nothing remained to roll over." — the period had nothing left, or was overspent. It still shows **rolled**, and can't be rolled over again.
- Periods that haven't ended show **current** instead of a button.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `no next period in this plan to roll into — rollover never crosses plans` | This is the plan's last period. Leftover money doesn't move into the participant's next plan. The message starts with a capital letter on screen. | Nothing to do: the money stays with this period. |
| `this period was already rolled over on {date}` | Someone rolled this period over already. The message starts with a capital letter on screen. | Reload the page to see the period marked **rolled**. |
| `the next period has already been rolled over itself — rolling into it would strand the money; resolve manually` | The next period was rolled over before this one, so money added to it now would never move on. The message starts with a capital letter on screen. | Contact ProtectorCare support. |
| `this period has not ended yet (ends {date}) — rollover applies to finished tranches` | By the database's date, the period hasn't finished. The message starts with a capital letter on screen. | Try again after the date shown. |
| `this period was rolled over concurrently — nothing was double-credited` | Someone else rolled the period over at the same moment. Nothing was added twice. The message starts with a capital letter on screen. | Reload the page. |
| "Fund rollover ended on 1 Feb 2027 under Act No. 66 of 2026 — unspent tranche funds no longer carry forward." | From 1 February 2027 every rollover is refused, although the **Roll over** button still shows. | Nothing to do: leftover money stays with its period. |
| "Couldn't load funding periods." | The page couldn't read the funding periods, so nothing is shown. | Reload the page. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- The amount rolled over is what the period released plus what was carried into it, minus what the budget ledger shows as spent and still committed in the period. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"v_remaining := (p.released_amount + p.carryover_in) - v_spent - greatest(0, v_commit - v_spent);"`
- Spending counts against the period that contains the shift's date when the ledger entry is linked to a shift, and otherwise the date the entry was recorded. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"and coalesce(cs.shift_date, bl.created_at::date) between p.period_start and p.period_end;"`
- Only a period that has ended can be rolled over, and only into the next period of the same plan. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"if p.period_end >= current_date then"` ; `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"where care_plan_id = p.care_plan_id and sequence = p.sequence + 1"`
- A period rolls over at most once. A period with nothing left is marked as rolled over anyway. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"return jsonb_build_object('rolled', 0, 'reason', 'nothing_remaining', 'remaining', v_remaining);"`
- Rollover is refused from 1 February 2027. This is quoted from the code and still needs a domain reviewer's check (owner decision D8). — *Source:* `supabase/migrations/20260908100000_phaseE1_funding_periods_write_path.sql` · `"select _on < date '2027-02-01';"`
- The period and the next one are locked while the rollover runs, so two people can't credit the same money twice. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"select * into p from public.funding_periods where id = _period for update;"`
- Only staff of the period's organisation (or a platform admin) can roll it over. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"raise exception 'only staff can roll over a funding period' using errcode = '42501';"`
- Each rollover is written to the audit log with the amount and the period it went into. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"values (p.tenant_id, v_uid, 'funding_period_rolled_over', 'funding_periods', p.id,"`
- The page shows **Roll over** once the period's end date is before today's date in UTC. — *Source:* `src/pages/FundingPeriods.tsx` · `"const ended = p.period_end < new Date().toISOString().slice(0, 10);"`

### Not available
> **Defined periods** lists at most 200 periods, newest start date first. In a larger organisation, older periods that have ended may not be listed, so you can't roll them over from this page. (NEW-staff-admin-finance-43)

### Related
- [Generate NDIS funding periods](#generate-ndis-funding-periods)
- [Check which funding periods need attention](#check-which-funding-periods-need-attention)

### Help guide
```help-guide
id: ndis-period-rollover
version: 1
keywords: [roll over, rollover, unspent, carried in, carry forward, leftover, tranche, funding period rollover]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: [funding-periods]
surface: desktop
route: /funding-periods
```

## Check which funding periods need attention

### What it's for
See which current funding periods are overspent, fully committed, or spending faster than time is passing.
The **Needs attention** card at the top of the page is meant to list them, but today it never lists any (see Not available).

### Who can do this
- Company admins, managers and platform admins, when the NDIS Funding Periods module is on for your organisation. The page is closed to other roles.

### Before you start
- The participant's plan has funding periods (see [Generate NDIS funding periods](#generate-ndis-funding-periods)).

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **NDIS Funding Periods** |
| Manager | Sidebar → **Finance insights** → **NDIS Funding Periods** |

Page: `/funding-periods`

### Steps
1. Open **NDIS Funding Periods** from the sidebar. `→ /funding-periods`
2. Look at the **Needs attention** card at the top of the page.

### What you see after
- "No current period is overspent or burning faster than time." — the card lists no periods and its count is 0. Today you always see this, whatever the spending (see Not available).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load funding periods." | The page couldn't read the funding periods, so nothing is shown. | Reload the page. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- The database marks a current period **Nothing released** when it has no money available, **Overspent** when what's left is below zero, **Fully committed** when spent plus committed reaches 100% of what's available, and **Burning faster than time** when the share of funds used is more than 15 points ahead of the share of the period gone. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"when v_pct_spent is not null and v_pct_time is not null and v_pct_spent > v_pct_time + 15 then 'burning_fast'"` ; `src/pages/FundingPeriods.tsx` · `"Burning faster than time"`
- What's available in a period is its released amount plus anything carried into it. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_available := p.released_amount + p.carryover_in;"`
- Spending is read from the budget ledger each time, not stored on the period. — *Source:* `src/pages/FundingPeriods.tsx` · `"Spend is read from the budget ledger, not stored on the period"`
- The card asks the database for the periods at risk on a date, but the page sends an empty date. An empty date replaces the default of today, no period counts as current on it, and the list comes back empty. — *Source:* `src/pages/FundingPeriods.tsx` · `"dbRpc<Status[]>("funding_periods_at_risk", { _on: null }),"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"where fp.care_plan_id = cp.id and _on between fp.period_start and fp.period_end)"`

### Not available
> The **Needs attention** card never lists a period today, so it always shows 0 and "No current period is overspent or burning faster than time." even when a period is overspent. The funding card on the Costing & invoicing page has the same fault and always says "NDIS funding periods on track". Until it is fixed, use **Top variances** on **Budget Reports** (Client Management → **Admin & Billing**): **Expected to date** and **Variance** compare each funding bucket's spending with the share of the whole plan that has passed. They cover the whole plan, not each period. (NEW-staff-admin-finance-41)

### Related
- [Generate NDIS funding periods](#generate-ndis-funding-periods)
- [Roll over what's left at the end of a funding period](#roll-over-whats-left-at-the-end-of-a-funding-period)
