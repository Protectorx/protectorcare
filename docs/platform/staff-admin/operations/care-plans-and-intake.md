---
title: Care plans and intake
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management, crm]
routes:
  - /client-management?tab=care_plans
  - /client-management?tab=plan_reviews
  - /ops/care-plan
  - /ops/agreements
  - /ops/reviews
  - /ops/pipeline
sources:
  - src/components/client-management/CarePlansTab.tsx
  - src/components/client-management/GoalsTracker.tsx
  - src/components/client-management/CarePlanSupportsEditor.tsx
  - src/components/client-management/FundsManagement.tsx
  - src/components/client-management/CarePlanUpload.tsx
  - src/pages/provider/CarePlanIntake.tsx
  - src/pages/provider/Agreements.tsx
  - src/pages/provider/PlanReviews.tsx
  - src/pages/provider/IntakePipeline.tsx
  - src/lib/intake-chain.ts
  - src/lib/care-plan-form.ts
  - src/lib/segment-config.ts
  - src/lib/form-feedback.ts
  - src/pages/ClientManagement.tsx
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/lib/provider-workspace.ts
  - src/components/provider/ProviderSidebarBody.tsx
  - src/hooks/use-provider-workspace.ts
  - src/components/client-management/ServiceAgreementsRegister.tsx
  - src/lib/service-agreements.ts
  - src/components/client-management/PlanReviewsTab.tsx
  - src/lib/plan-reviews.ts
  - src/lib/funding-engine.ts
  - src/lib/plan-extraction.ts
  - supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql
  - supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql
  - supabase/migrations/20260927120000_care_plan_intake_chain.sql
  - supabase/migrations/20260927140000_plan_reviews.sql
  - supabase/migrations/20260928120000_provider_workspace.sql
covers: [CAREPLAN-01, CAREPLAN-02]
gaps: [GAP-028, NEW-staff-admin-operations-31, NEW-staff-admin-operations-32, NEW-staff-admin-operations-33, NEW-staff-admin-operations-34, NEW-staff-admin-operations-35, NEW-staff-admin-operations-36, NEW-staff-admin-operations-39]
status: current
last_verified: 444becf
---

# Care plans and intake

A care plan is the record of what a participant's NDIS plan or aged-care package funds: its programme,
dates, budget, how it is managed, its goals and its funded supports. Billing reads the plan to decide who
is invoiced or claimed for each shift, so a plan with a missing detail shows a red "Can't invoice" badge
until you fill it in.

There are two ways to add a plan, and they do different amounts of work:

- **New Care Plan** on the Care Plans tab saves the plan record only. It creates no shifts, no service
  agreement and no portal invites.
- The upload dialog (the plan button at the top right of Client Management, or **Upload care plan** on
  Care plan intake) reads a PDF or DOCX plan, or lets you type one in, and saves the plan with its goals
  and support lines. A plan read from a document waits for a manager to approve it on Care plan intake;
  approving it schedules its draft visits, drafts the service agreement and sends portal invites. A
  plan you type in with **Manual Entry** goes live straight away and does the same at once.

This page also covers three screens that follow a plan once it is live: Service agreements, Plan reviews
and the Intake pipeline. Company admins have no sidebar or search link to Care plan intake, Service
agreements, Plan reviews or the Intake pipeline; each task below says how they get there.

> Not available: Company admins and platform admins have no sidebar or Ctrl/Cmd+K link to Care plan
> intake, Service agreements, Plan reviews or the Intake pipeline. Use a help guide's Take me there link
> or type the address, or use the Client Management tabs each task names. (NEW-staff-admin-operations-31)

## Create or edit a care plan

### What it's for
Add a participant's NDIS, aged-care or private care plan, or change one: programme, plan management, dates, budget and status.
Use it when you have the plan in front of you and want to type it in yourself.

### Who can do this
- Company admins, managers and platform admins. The Client Management page admits only these roles,
  and the database lets only them (and a client's assigned support coordinator) save a care plan.
- A client's assigned support coordinator can also amend that client's plans from their coordination
  workspace, but can't change the budget there.

### Before you start
- The client already has a record. If the client list is empty, add the client in **Clients** first.
- Have the participant's plan in front of you: its dates, budget and, for an NDIS plan, how it is managed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Clinical** → **Care Plans** |
| Manager | There is no sidebar link to Client Management. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page menu choose **Clinical** → **Care Plans** |

Page: `/client-management?tab=care_plans` · Tab: **Care Plans** (`?tab=care_plans`)

### Steps
1. Open Client Management, expand **Clinical** in the page menu and click **Care Plans**. `→ /client-management?tab=care_plans`
2. Click **New Care Plan**. To change a plan instead, click **Edit plan** (the pencil) on its row.
3. In **Select client**, choose the client.
4. In the programme box under it, choose **NDIS**, **Aged Care** or **Private**.
5. For an NDIS plan, choose how the plan is managed in **Plan management**: **NDIA-managed (agency)**, **Plan-managed** or **Self-managed**, as stated on the participant's NDIS plan.
6. For an NDIS plan, type the participant's number in **NDIS Number**.
7. Enter the **Start Date** and the **End Date**.
8. Type the names in **Plan Manager** and **Support Coordinator** if the plan has them. For an aged-care plan these boxes read **Care Manager** and **Care Partner**.
9. Type the **Total Budget ($)**, or leave it blank if the plan doesn't state a budget.
10. Choose the plan's status: **Active** for a plan in force, or **Expired**, **Under Review** or **Cancelled**.
11. Add anything else in **Notes**.
12. Click **Create** (or **Update** when you are editing).
13. To add the plan's goals and funded supports, click **Goals & supports** on its row.

### What you see after
- A confirmation appears, the dialog closes and the plan is listed with its client, **Type**, masked NDIS number, **Period**, **Budget** and **Status**.
- A plan you create here is live at once: it doesn't wait for approval. If it is Active and its shifts can't be invoiced yet, a red badge appears under its status (see [Fix "Can't invoice" on a care plan](#fix-cant-invoice-on-a-care-plan)).
- A new plan with a budget above $0 also gets the plan's funding buckets, split from that budget. Changing the budget later doesn't change the buckets.
- "{reason} — a manager or company admin needs to set up this plan's funding." means the plan saved but its funding buckets couldn't be created.
- No shifts, service agreement or portal invites are created from this dialog. To have them created from the plan's support lines, use the upload dialog (see [Upload a care plan and approve it](#upload-a-care-plan-and-approve-it)).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{field} is required" | **Select client**, **Start Date** or **End Date** is empty. | Fill in the box shown in red, then click **Create** or **Update** again. |
| "{End date} must be on or after {start date}" | The end date is before the start date. | Correct one of the dates. |
| "NDIS number must be 9 digits starting with 43" | The NDIS number has the wrong number of digits, or doesn't start with 43. | Check the number on the participant's NDIS plan, or leave the box empty. |
| "Enter a valid number" | The budget box holds something that isn't a number. | Type the amount in dollars and cents, without letters. |
| "Please fix the {n} highlighted fields" | More than one box needs fixing. | Fix each box shown in red. |
| "The care plan was not updated — you don't have permission to change this client's plan." | The database refused the change for your login. | Ask a company admin to check your role. |

### Rules behind it
- Only managers, company admins, platform admins and the client's assigned support coordinator can save a care plan. The database refuses anyone else. — *Source:* `supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql` · `"create policy clinical_plan_write_update on public.care_plans as restrictive for update to authenticated"` ; `supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql` · `"-- the client's assigned support coordinator (active assignment, same tenant)"`
- A support coordinator working from their coordination workspace can't set the budget. — *Source:* `src/components/client-management/CarePlansTab.tsx` · `"A manager sets up the plan's budget and funding."`
- For NDIS and Aged Care plans, saving writes the programme to both of the plan's programme fields, so they always agree. The plan management type is saved only for NDIS plans. — *Source:* `src/lib/care-plan-form.ts` · `"if (planType === "ndis" || planType === "aged_care") out.segment = planType;"` ; `src/lib/care-plan-form.ts` · `"if (planType === "ndis" && managementType && MANAGEMENT_VALUES.has(managementType)) {"`
- A new plan with a budget over $0 gets four funding buckets. For an NDIS plan they are 50% Core Supports, 30% Capacity Building, 15% Capital Supports and 5% Coordination of Supports. Aged Care and Private plans get the aged-care split (Care Services, Package Management, Care Coordination and Consumables). — *Source:* `src/components/client-management/CarePlansTab.tsx` · `"if (created?.id && budget > 0) {"` ; `src/components/client-management/CarePlansTab.tsx` · `"form.plan_type === "ndis" ? "ndis" : "aged_care", budget,"` ; `src/lib/funding-engine.ts` · `"{ name: "Core Supports", code: "core", pct: 0.5 },"`
- A plan saved from this dialog doesn't wait for approval: new plans are live unless they were read from a document. — *Source:* `supabase/migrations/20260628001500_pending_review_state_for_ai_extractions.sql` · `"ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'active'"`
- Saving a live plan records its billing classification from its programme and plan management type. That classification decides who is invoiced or claimed for its shifts. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"create constraint trigger trg_care_plan_engagement_classification"`
- The NDIS number is stored encrypted. **Edit plan** decrypts it to fill the box, so saving doesn't blank it. — *Source:* `src/components/client-management/CarePlansTab.tsx` · `"decrypt_care_plan_ndis"`

### Not available
> A plan saved with **New Care Plan** never gets a service agreement: no screen drafts one for a plan that is already live. If the client needs an agreement, add their plan with **Manual Entry** in the upload dialog instead. (NEW-staff-admin-operations-35)

### Related
- Guide `create-client` (add the client first)
- [Add goals and funded supports to a care plan](#add-goals-and-funded-supports-to-a-care-plan)
- [Fix "Can't invoice" on a care plan](#fix-cant-invoice-on-a-care-plan)
- [Getting around Client Management](client-management-tour.md#open-client-management)

### Help guide
```help-guide
id: create-care-plan
version: 1
keywords: [care plan, ndis plan, new care plan, edit care plan, goals, supports, plan management, budget, plan dates]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=care_plans
```

## Add goals and funded supports to a care plan

### What it's for
Record a plan's goals and the supports it funds, and mark goals achieved as the participant reaches them.
Support lines on a plan that is waiting for approval are itemised on the service agreement that approval drafts.

### Who can do this
- Company admins, managers and platform admins, from Care Plans. The client's assigned support
  coordinator can also write them. The database refuses anyone else.

### Before you start
- The plan is listed on the Care Plans tab (see [Create or edit a care plan](#create-or-edit-a-care-plan)).

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then **Clinical** → **Care Plans** → **Goals & supports** on the plan's row |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Client Management** under **Navigation**, then **Clinical** → **Care Plans** → **Goals & supports** on the plan's row |

Page: `/client-management?tab=care_plans` · Tab: **Care Plans** (`?tab=care_plans`)

### Steps
1. On the Care Plans tab, click **Goals & supports** (the target icon) on the plan's row. `→ /client-management?tab=care_plans`
2. To add a goal, click **Add Goal**.
3. Type the goal in **Goal description**, choose its category (for example **Daily Living**), and add a **Target Date** and **Progress notes** if you have them.
4. Click **Add Goal** at the bottom of the dialog.
5. To change a goal, click it, edit it and click **Update**. To record that it is reached, click **Achieved** on the goal.
6. To add a funded support, click **Add support** under **Funded supports**.
7. Type the **Support category**, and the **Item code**, **Hours**, **Unit price ($)** and **Description** if you have them.
8. Type **Allocated ($)**, or leave it blank to use hours × unit price.
9. Click **Add support line**. To change a line later, click the pencil on it, edit it and click **Save support line**.
10. Click **Back to Care Plans** when you are done.

### What you see after
- "Goal added", "Goal updated" or "Goal status updated" confirms the change. The bar under **Overall Progress** shows the share of goals achieved.
- A support line with no amount shows hours × unit price in **Allocated**, with "hours × rate" under it.
- On a plan that is still waiting for approval, new goals and support lines show "Awaiting manager approval" and go live when the plan is approved.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter the support category." | **Support category** is empty. | Type the category, for example the one the NDIS plan uses. |
| "Enter a number of 0 or more." | **Allocated ($)**, **Hours** or **Unit price ($)** holds a negative number or text. | Type a number of 0 or more, or leave the box blank. |
| "Goal not updated — you don't have permission to change this care plan." | The database refused the change for your login. | Ask a company admin to check your role. |
| "Support line not updated — you don't have permission to change this care plan." | The database refused the change for your login. | Ask a company admin to check your role. |

### Rules behind it
- Goals and support lines follow the same rule as the plan: only staff and the client's assigned support coordinator can write them. — *Source:* `supabase/migrations/20260929060000_clinical_plan_writes_tenant_holidays.sql` · `"create policy clinical_plan_write_insert on public.care_plan_supports as restrictive for insert to authenticated"`
- A goal or line added to a plan that is waiting for approval waits with it. — *Source:* `src/components/client-management/GoalsTracker.tsx` · `"review_status: planReview === "pending_review" ? "pending_review" : "active","`
- Support lines can't be deleted. Set a line that no longer applies to zero and say why in its description. — *Source:* `src/components/client-management/CarePlanSupportsEditor.tsx` · `"there is deliberately no delete"`
- A line with no amount is priced as hours × unit price on the service agreement. — *Source:* `supabase/migrations/20261019120300_service_agreement_line_amounts.sql` · `"'amount', public._support_line_amount(s.allocated_amount, s.allocated_hours, s.unit_price))"`
- Support lines describe what the plan funds. They don't create funding buckets, and they don't create shifts once the plan is saved. — *Source:* `src/components/client-management/CarePlanSupportsEditor.tsx` · `"Support lines describe what the plan funds. Funding buckets (what can be billed) are set up by a manager."`

### Related
- [Create or edit a care plan](#create-or-edit-a-care-plan)
- [Send a service agreement and record it signed](#send-a-service-agreement-and-record-it-signed)

## Keep a funding category tracker for a care plan

### What it's for
Keep your own running total of what has been allocated and spent in each funding category of a plan,
with a warning badge when spending passes a threshold you set.

### Who can do this
- Company admins, managers and platform admins, from Care Plans. The **Funding** icon isn't shown in a
  support coordinator's workspace.

### Before you start
- The plan is listed on the Care Plans tab.
- Know that these figures are what you type. They aren't taken from invoices, and they aren't the funding buckets that billing and plan reviews use.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then **Clinical** → **Care Plans** → **Funding** on the plan's row |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Client Management** under **Navigation**, then **Clinical** → **Care Plans** → **Funding** on the plan's row |

Page: `/client-management?tab=care_plans` · Tab: **Care Plans** (`?tab=care_plans`)

### Steps
1. On the Care Plans tab, click **Funding** (the dollar icon) on the plan's row. `→ /client-management?tab=care_plans`
2. In **Funds Management**, click **Add Category**.
3. Type or pick a category in **Category Name**. The list offers the NDIS support categories.
4. Type **Allocated ($)** and, if anything is spent, **Spent ($)**.
5. Change **Alert Threshold (%)** if you want the warning at a level other than 80%.
6. Click **Add**.
7. To change a category later, click it, edit the figures and click **Update**.
8. Click **Back to Care Plans** when you are done.

### What you see after
- The category is listed with spent and allocated amounts and a progress bar. **Total Allocated**, **Total Spent** and **Remaining** add up every category.
- A category whose spending reaches its threshold shows "{pct}% used", and "Over budget" once spending passes 100%.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{field} is required" | **Category Name** or **Allocated ($)** is empty. | Fill in the box shown in red. |
| "{field} must be at least {n} characters" | The category name is a single character. | Type the full category name. |
| "Enter a valid number" | An amount box holds something that isn't a number. | Type the amount in dollars and cents. |
| "{field} must be no more than {n}" | The alert threshold is above 100. | Type a whole number from 1 to 100. |
| "{field} must be a whole number" | The alert threshold has a decimal part. | Type a whole number from 1 to 100. |

### Rules behind it
- **Spent ($)** is whatever you type. Nothing updates it from shifts, invoices or claims. — *Source:* `src/components/client-management/FundsManagement.tsx` · `"spent_amount: parseFloat(form.spent_amount) || 0,"`
- Plan reviews and service agreement thresholds read the plan's funding buckets, not these categories. — *Source:* `supabase/migrations/20260927140000_plan_reviews.sql` · `"from public.funding_buckets b"` ; `supabase/migrations/20260927130000_service_agreement_register.sql` · `"create trigger funding_bucket_agreement_threshold after update of spent_amount, committed_amount on public.funding_buckets"`
- The warning badge shows once spending reaches the category's threshold, which starts at 80%. — *Source:* `src/components/client-management/FundsManagement.tsx` · `"const isAlert = pct >= c.alert_threshold_pct;"` ; `src/components/client-management/FundsManagement.tsx` · `"alert_threshold_pct: "80","`
- The **Funding** icon is hidden in a support coordinator's workspace. — *Source:* `src/components/client-management/CarePlansTab.tsx` · `"{!coordinatorMode && ("`

### Not available
> These categories are a stand-alone tracker. Nothing else in ProtectorCare reads them, **Spent ($)** never updates by itself, and the view is headed "NDIS funding categories" even for an aged-care plan. The funding that billing, plan reviews and service agreements use is the plan's funding buckets, which this view doesn't show. (NEW-staff-admin-operations-36)

### Related
- [Create or edit a care plan](#create-or-edit-a-care-plan)
- [Prepare a plan review evidence pack](#prepare-a-plan-review-evidence-pack)

## Fix "Can't invoice" on a care plan

### What it's for
Clear a red "Can't invoice" badge on a care plan by filling in what the plan is missing, so its shifts can be invoiced.
The sentence under the badge says exactly what to fill in.

### Who can do this
- Company admins, managers and platform admins: the people who can edit the plan.

### Before you start
- The plan has been approved. A plan that shows **Awaiting manager approval** is approved first on Care plan intake.
- For an NDIS plan, know how it is managed. The participant's NDIS plan says whether it is NDIA-managed, plan-managed or self-managed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then **Clinical** → **Care Plans** |
| Manager | Ctrl+K (Cmd+K on a Mac) → **Client Management** under **Navigation**, then **Clinical** → **Care Plans** |

Page: `/client-management?tab=care_plans` · Tab: **Care Plans** (`?tab=care_plans`)

### Steps
1. Open Client Management, expand **Clinical** in the page menu and click **Care Plans**. `→ /client-management?tab=care_plans`
2. Find the plan with a red badge in the **Status** column and read the sentence under the badge.
3. Click **Edit plan** (the pencil) on that plan's row.
4. If the badge reads **Can't invoice: set plan management**, choose **NDIA-managed (agency)**, **Plan-managed** or **Self-managed** in **Plan management**, as the participant's NDIS plan states.
5. If the badge reads **Can't invoice: choose programme**, choose **NDIS** or **Aged Care** in the programme box under the client.
6. If the badge reads **Can't invoice shifts** and the sentence says the plan has no billing classification yet, change nothing.
7. Click **Update**.
8. Check that the badge has gone from the plan's row.

### What you see after
- The red badge and its sentence disappear once the plan can be invoiced.
- Setting the plan management type on a plan that was waiting for it makes its shifts invoiceable from the plan's start date.
- If you change the programme or management type of a plan that already had a confirmed classification, the change applies from today (or from the plan start, if that is later). Shifts delivered before keep the old route.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Can't invoice: set plan management" | An NDIS plan has no plan management type, so ProtectorCare doesn't know who to invoice or claim from. | Choose the type in **Plan management** and click **Update**. |
| "Can't invoice: choose programme" | The plan's programme is missing, or its two programme fields disagree. | Choose **NDIS** or **Aged Care** and click **Update**. |
| "Can't invoice shifts" | Something else blocks it. A **Private** plan is never invoiced from shifts. Otherwise the plan has no billing classification recorded yet. | Read the sentence under the badge. For a missing classification, open the plan with **Edit plan** and click **Update** without changes. For a plan that is really NDIS or aged care, change the programme. |
| "Billing status unavailable" | The billing check couldn't run, so no badge can be shown. | Reload the page. Point at the badge to see the reason. |
| "Awaiting manager approval" | The plan was read from a document and isn't approved yet, so it isn't checked. | Approve it on Care plan intake (see [Upload a care plan and approve it](#upload-a-care-plan-and-approve-it)). |

### Rules behind it
- Only approved plans are checked; a plan waiting for approval shows its own badge instead. — *Source:* `src/components/client-management/CarePlansTab.tsx` · `"const livePlanIds = plans.filter((p: any) => p.review_status === "active")"` ; `src/lib/intake-chain.ts` · `"if (m.includes("approval")) return null;"`
- A plan whose status isn't Active gets no billing badge, because its status badge already says it isn't in force. Set it to **Active** to invoice its shifts. — *Source:* `src/lib/intake-chain.ts` · `"if (m.includes("plan_status")) return null;"`
- An NDIS plan with no management type is recorded as pending, and pending is never claimable. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"v_missing := array_append(v_missing, 'management_type');"` ; `src/lib/intake-chain.ts` · `"if (m.includes("management_type")) return "Can't invoice: set plan management";"`
- A plan whose programme fields disagree, or that has no programme, can't be classified until you choose one. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"v_issue := 'programme_conflict';"` ; `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"v_issue := 'programme_missing';"`
- Only NDIS and aged-care plans are invoiced from shifts. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"Only NDIS and aged-care plans are invoiced from shifts."`
- A pending classification that gets its missing data is replaced from the same start date; a confirmed one that changes is replaced from today, or the plan start if later. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"a PENDING row that gets its missing data is superseded from the same effective date"` ; `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"the new version applies from today (or the plan start, if later)."`

### Related
- [Create or edit a care plan](#create-or-edit-a-care-plan)
- [Upload a care plan and approve it](#upload-a-care-plan-and-approve-it)

### Help guide
```help-guide
id: care-plan-cant-invoice
version: 1
keywords: ["can't invoice", cant invoice, plan management, billing status, not invoiced, choose programme, billing classification]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=care_plans
```

## Upload a care plan and approve it

### What it's for
Upload a participant's care plan or referral pack, check what was read from it, then approve it so its visits, agreement and portal invites are set up.
Nothing downstream happens until a manager approves the plan.

### Who can do this
- Company admins, managers and platform admins. Both pages that offer the upload admit only these roles,
  and the database checks the role again when you approve.

### Before you start
- Have the plan as a PDF or DOCX file with selectable text. A scanned image has no text to read, so type that plan in with **Manual Entry** instead.
- If the document names a client ProtectorCare can't match, a new client record is created as soon as the document is read, before you save.
- If your organisation runs both NDIS and aged care, choose the right segment first with the selector at the top right of Client Management. The upload uses the segment chosen there.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Care plan intake** |
| Company admin or platform admin | There is no sidebar or search link to Care plan intake: use the help guide's Take me there link, or go to `/ops/care-plan`. You can also upload with the plan button at the top right of Client Management, and approve in Client Management → **Clinical** → **AI Review Queue**. |

Page: `/ops/care-plan`

### Steps
1. Open **Care plan intake**. `→ /ops/care-plan`
2. Click **Upload care plan**, or **+ Upload another** when plans are already waiting.
3. Leave **Upload & Extract** selected and click **Choose document**.
4. Pick the PDF or DOCX file, then wait while it is read.
5. Check the client in **Client** and choose the right one if it is wrong.
6. Check each field against the document, especially **Plan management**, **Start Date**, **End Date** and the lines under **Support categories**.
7. Add a missing support with **Add support category**, or remove a wrong line with the cross at its end.
8. Click **Create Plan & Generate Roster**, or **Create Plan (no shifts)** if the plan has no support lines.
9. On Care plan intake, click the client's name in the row of waiting plans.
10. Check **Extracted from the care plan** and the staged steps beside it.
11. Click **Approve chain & run**.

### What you see after
- After saving: "Care plan drafted from AI extraction — awaiting admin approval." The plan waits on Care plan intake and in Client Management → **AI Review Queue**, and its visits are drafts until it is approved.
- After approving: a message that starts "Approved — record live" and goes on to say whether the agreement was drafted, how many visits were scheduled and how many portal invites were sent. The heading changes to "Approved — the chain is running".
- The visits are scheduled without a worker. Allocate workers from the Schedule.
- "Approved — shifts can't be invoiced yet" means the plan is missing a billing detail. The box "Shifts can't be invoiced yet" says what to fill in (see [Fix "Can't invoice" on a care plan](#fix-cant-invoice-on-a-care-plan)).
- "Some portal invites didn't send — resend them from Portals." means one or more portal accounts weren't created.
- When the document was read, "Matched to existing client: {name}" or "New client created: {name}" says which client the plan is for.
- "AI extraction confidence: {n}%" shows how sure the reading is. Below 75% you also see "Lower confidence — review each field against the source document before saving."
- If the document reads as the other programme, "Programme corrected: filing under {programme}" says where the plan will be saved.
- With **Manual Entry** (or once ProtectorCare's reading is trusted for your organisation and the confidence is 90% or more), the plan goes live as soon as you save: "Care plan auto-approved — the AI is trained on your plans and activated this directly." or "Care plan created with {n} generated shift{s}." appears and nothing waits on Care plan intake. ProtectorCare also tries to give each of its shifts a worker straight away; a shift it can't fill is left without one.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{file} can't be read here — AI extraction supports PDF and DOCX only. Use Manual Entry for anything else." | The file isn't a PDF or DOCX. | Save it as PDF or DOCX, or type the plan in with **Manual Entry**. |
| "Could not read any text from the care plan. Try a text-based PDF/DOCX or use manual entry." | The file has no selectable text, for example a scan. | Use a text-based copy, or **Manual Entry**. |
| "AI extraction returned no data. Use manual entry, or try again shortly." | The reading service gave nothing back. | Try again shortly, or use **Manual Entry**. |
| "AI extraction returned an invalid format. Please review manually." | The reading came back in a form ProtectorCare couldn't use. | Type over the fields yourself, or use **Manual Entry**. |
| "The document could not be filed in storage" | The plan will still be read, but the saved plan won't link to a copy of the document. | Carry on, and file the document in the client's documents yourself. |
| "Could not auto-create client: {error}" | No client matched and a new one couldn't be created. | Choose the client in **Client**, or add the client first. |
| "The care plan was not saved: {error}" | The plan record was refused. Nothing was created. | Check the dates and client, then try again. |
| "The plan's shifts were not created ({error}) — roster them from the Schedule." | The plan saved, but its shifts were refused, for example because the client or worker is already booked then. | Roster the shifts from the Schedule. |
| "Only a manager or company admin can approve care plans." | Your login doesn't have a role that can approve. | Ask a manager or company admin to approve it. |
| "Already approved or rejected." | Someone approved or discarded this plan already. | Reload the page to see where it is now. |
| "This care plan is no longer staged." | The plan you picked has been approved or discarded since the page loaded. | Pick another waiting plan, or open the plan in Care Plans. |

### Rules behind it
- A plan read from a document waits for approval unless ProtectorCare's reading is trusted for your organisation and this reading is at least 90% confident. A plan typed in with **Manual Entry** by a manager goes live at once. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"const goesLive = (!isAiExtracted || autoApprove) && (isPlanApprover || !extractedData);"` ; `src/lib/ai-learning.ts` · `"minConfidence = 0.9,"`
- Care plan intake uploads under the active care segment: Aged Care when that is active, otherwise NDIS. If the document clearly reads as the other programme, the plan is filed under that programme instead. — *Source:* `src/pages/provider/CarePlanIntake.tsx` · `"const segment = activeSegment === "aged_care" ? "aged_care" : "ndis";"` ; `src/lib/plan-extraction.ts` · `"return det && det !== chosen && conf >= 0.6 ? det : chosen;"`
- ProtectorCare matches the client by NDIS number first, then by name; if neither matches, it creates the client straight away. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"resolve_client_by_ndis"` ; `src/components/client-management/CarePlanUpload.tsx` · `"// No match → create new client"`
- Each support line becomes one shift on the plan's start date at 9:00. Its length is the line's hours divided by 52, rounded up, from 1 to 8 hours. The shift is marked weekly, but later weeks aren't created for you. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"Math.max(1, Math.min(Math.ceil((cat.allocated_hours || 1) / 52), 8))"` ; `src/components/client-management/CarePlanUpload.tsx` · `"shift_date: form.plan_start_date,"`
- Shifts from a plan waiting for approval are drafts with no worker. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"status: goesLive && assignedWorker ? "scheduled" : "draft","`
- When a plan goes live as you save it, its shifts take the client's preferred workers in turn, and those workers are notified. A shift with no preferred worker goes to the best-ranked available worker, but only if the plan's funding covers it. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"const assignedWorker = workerRotation.length ? workerRotation[index % workerRotation.length] : null;"` ; `src/components/client-management/CarePlanUpload.tsx` · `"title: "New Shift Assigned","` ; `src/lib/worker-allocation-engine.ts` · `"if (!gate.allowed) {"`
- Only managers, company admins and platform admins of the plan's organisation can approve, and only a plan that is still waiting. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"raise exception 'approver_role_required' using errcode = '42501';"` ; `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"raise exception 'not_pending_review';"`
- Approving makes the plan, its goals, support lines and funding buckets live, turns its draft visits into scheduled visits, creates NDIS service bookings for support lines with an item code, and drafts the service agreement. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"set status = 'scheduled', updated_at = now()"` ; `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"insert into public.ndis_service_bookings"` ; `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"_agreement := public._draft_service_agreement(_care_plan_id, auth.uid());"`
- Approving also records the plan's billing classification, and reports if its shifts can't be invoiced yet. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"_billing := public._sync_engagement_classification(_care_plan_id, auth.uid(), 'plan approval', false);"`
- Portal invites go to the client and to approved family members who have an email address and no login yet. — *Source:* `supabase/migrations/20260927120000_care_plan_intake_chain.sql` · `"where c.id = _client_id and c.user_id is null and nullif(btrim(c.email), '') is not null"`
- The Managed by line on Care plan intake comes from the client record. Billing uses the plan's own **Plan management**. — *Source:* `src/lib/provider-workspace.ts` · `"if (c.client.plan_management_type) out.push({ k: "Managed by","` ; `supabase/migrations/20260928120000_provider_workspace.sql` · `"cl.plan_management_type::text as pmt"`

### Not available
> In the Aged Care view the upload dialog's title still names a "Home Care Package" and the dialog asks for an **HCP Level**, although Support at Home replaced Home Care Packages. Choose the level the dialog offers; the plan is filed as an aged-care plan. (GAP-028)

> The dialog says "One weekly recurring shift is generated per line", but each support line gets one shift only, on the plan's start date. Roster the later weeks from the Schedule. (NEW-staff-admin-operations-32)

> If ProtectorCare can't match the client, it creates a new client record as soon as the document is read. Closing the dialog or discarding the plan doesn't remove it. (NEW-staff-admin-operations-33)

### Related
- [Discard a staged care plan](#discard-a-staged-care-plan)
- [Fix "Can't invoice" on a care plan](#fix-cant-invoice-on-a-care-plan)
- Guide `create-shift` (roster the later weeks)

### Help guide
```help-guide
id: upload-care-plan
version: 1
keywords: [upload plan, upload care plan, extract, intake, care plan intake, approve chain, approve care plan, referral pack]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /ops/care-plan
```

## Discard a staged care plan

### What it's for
Throw away a plan read from a document when it is wrong or a duplicate, before anything downstream is
set up from it.

### Who can do this
- Company admins, managers and platform admins. The database checks the role.

### Before you start
- The plan is waiting for approval on Care plan intake.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Care plan intake** |
| Company admin or platform admin | No sidebar or search link: go to `/ops/care-plan`, or reject the plan in Client Management → **Clinical** → **AI Review Queue** |

Page: `/ops/care-plan`

### Steps
1. Open **Care plan intake**. `→ /ops/care-plan`
2. Click the client's name in the row of waiting plans.
3. Click **Discard**.
4. Click OK when your browser asks "Discard this care plan? Nothing is created and its draft visits are cancelled."

### What you see after
- "Discarded — nothing was created; its draft visits were cancelled." The plan leaves the list of waiting plans.
- The discarded plan's shifts can't be invoiced.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only a manager or company admin can approve care plans." | Your login doesn't have a role that can discard plans. | Ask a manager or company admin. |

### Rules behind it
- Discarding marks the plan, its goals, support lines and funding buckets as dismissed and cancels its draft visits. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"set review_status = 'dismissed' where id = _care_plan_id and review_status = 'pending_review';"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"set status = 'cancelled', updated_at = now()"`
- The client is created when the document is read, not when the plan is saved, so discarding the plan leaves it in place. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"await autoMatchOrCreateClient(parsed, currentClients);"`
- A discarded plan can't be invoiced. — *Source:* `supabase/migrations/20261019100000_engagement_classification_on_plan_activation.sql` · `"was rejected, so shifts can"`

### Not available
> Despite the message, a client record the upload created when it read the document is not removed. Remove it from Clients if you don't need it. (NEW-staff-admin-operations-33)

> The discarded plan is still listed on the Care Plans tab, with its status and no badge to say it was discarded. (NEW-staff-admin-operations-34)

> If someone else approved or discarded the plan while you had it open, **Discard** still shows the Discarded message, but nothing changes. Reload the page to see the plan's real state. (NEW-staff-admin-operations-39)

### Related
- Guide `remove-client` (remove a client created by mistake; its note about deleting is wrong, see [Delete a client](clients.md#delete-a-client))
- [Upload a care plan and approve it](#upload-a-care-plan-and-approve-it)

## Send a service agreement and record it signed

### What it's for
Send the service agreement drafted from an approved care plan, record the signed copy, and start a
variation when the agreement needs to change or is running out.

### Who can do this
- Company admins, managers and platform admins. The database checks that you are staff of the
  organisation.

### Before you start
- The care plan has been approved, which drafts the agreement from its support lines.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Service agreements** |
| Company admin or platform admin | No sidebar or search link to this page: go to `/ops/agreements`. Or use Client Management → **Admin & Billing** → **Service Agreements**, which lists the same agreements with buttons named **Edit**, **Send**, **Signed** and **Vary**. |

Page: `/ops/agreements`

### Steps
1. Open **Service agreements**. `→ /ops/agreements`
2. On a row marked **Drafted**, click **Open** to check the agreement.
3. Change **Start**, **End**, the lines or **Notes** if needed, then click **Save draft**.
4. Click **Send** on the row.
5. When the client has signed, click **Record signed** on the row.
6. Choose the signed copy (a PDF or an image) and click **Mark signed**.
7. To change a signed agreement, click **Variation** on its row. It shows only when the row reads **80% threshold**, **Fully used** or **Ends within 30 days**; otherwise the row shows **View**, and you click **Vary** on the agreement in Client Management → **Admin & Billing** → **Service Agreements** instead.
8. Type the **Reason** and click **Draft variation**. The variation then goes through **Open**, **Send** and **Record signed** like the first version.

### What you see after
- "Marked sent — {client} is notified in their portal." or "Marked sent — {client} has no portal login, so share the agreement with them directly." The row shows **Awaiting signature**.
- "Agreement signed." The copy is filed in the client's documents and the row shows its signed status, for example **Active**.
- "Variation drafted — edit it, then send it for signing." The current agreement stays in force until the variation is signed; then "Variation signed — it replaces the previous version." appears.
- The **Utilised** column shows how much of the agreement's value is used. Managers are notified when an agreement passes 80% of its value and again at 100%.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only a draft can be edited or sent." | The agreement was already sent or signed. | Reload the page. To change a signed agreement, start a variation. |
| "This agreement can't be signed in its current state." | It isn't a draft or sent agreement any more. | Reload the page to see its status. |
| "A variation is already in progress for this agreement." | A variation was drafted earlier. | Finish that variation instead. |
| "The signed copy didn't upload to the right place — try again." | The file went to the wrong folder. | Try again. |
| "Signed copy not found." | The signed file can't be found. | Record the signed copy again. |

**Draft variation** stays greyed out until you type a reason.

### Rules behind it
- Only a draft can be sent. If the client has a portal login, they get a notification to review and sign it. — *Source:* `supabase/migrations/20260927120000_care_plan_intake_chain.sql` · `"if a.status <> 'draft' then raise exception 'not_draft'; end if;"` ; `supabase/migrations/20260927120000_care_plan_intake_chain.sql` · `"'Your service agreement is ready'"`
- The signed copy is filed in the client's documents as a signed service agreement, and a signed variation replaces the version it varies. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"'service_agreement', 'signed', v_uid::text)"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"update public.service_agreements set status = 'superseded'"`
- The agreement's total is the sum of its lines, or the plan budget when nothing is itemised. — *Source:* `supabase/migrations/20261019120300_service_agreement_line_amounts.sql` · `"-- The total is the sum of the lines; the plan budget only when nothing is itemised."`
- The 80% and 100% notices compare the plan's funding bucket spending with the signed agreement's value. — *Source:* `supabase/migrations/20260927130000_service_agreement_register.sql` · `"elsif v_pct >= 0.8 and a.alert_80_at is null then"`
- On this page a signed agreement offers **Variation** only when it is at 80% of its value, fully used or ends within 30 days, or has no signed copy; otherwise it offers **View**. Recording it signed with **Mark signed** always files the signed copy. The Client Management register offers **Vary** on any signed agreement with no variation in progress. — *Source:* `src/lib/provider-workspace.ts` · `"if (r.threshold === "over_80") return { agreement, utilised, status: "80% threshold", tone: "accent", action: "vary", actionLabel: "Variation" };"` ; `src/lib/provider-workspace.ts` · `"action: r.signed_document_id ? "view" : "vary", actionLabel: r.signed_document_id ? "View" : "Variation" };"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"update public.service_agreements set status = 'signed', signed_at = now(), signed_document_id = v_doc, updated_at = now()"` ; `src/lib/service-agreements.ts` · `"vary: r.status === "signed" && !r.open_variation_id,"`
- This page lists draft, sent and signed agreements only. — *Source:* `src/pages/provider/Agreements.tsx` · `"const rows = data.filter((r) => ["draft", "sent", "signed"].includes(r.status));"`

### Related
- [Upload a care plan and approve it](#upload-a-care-plan-and-approve-it)

## Prepare a plan review evidence pack

### What it's for
Build the evidence pack for a participant's plan review from shift records, goals and notes, print it, and
track the review through to closed.

### Who can do this
- Company admins, managers and platform admins. The database checks that you are staff of the
  organisation.

### Before you start
- The plan is approved, Active and has an end date. Other plans don't appear on the board.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Plan reviews** |
| Company admin or platform admin | Client Management → **Clinical** → **Plan Reviews**, which shows the same plans grouped under **Review due**, **Early review suggested** and **Watching**. There is no link to `/ops/reviews` for company admins. |

Page: `/ops/reviews` · also `/client-management?tab=plan_reviews`

### Steps
1. Open **Plan reviews**. `→ /ops/reviews`
2. Find the participant's card. Its tag shows **Review due**, **Early review suggested** or **Watching**, or the review's progress.
3. Click **Start evidence pack**, or **Evidence pack** if one is already built.
4. Check the pack: delivery, spending by category, goals, incidents and notes.
5. Click **Rebuild** to refresh it from the latest records, or **Print** to print it.
6. Click **Mark ready** when the pack is checked.
7. Click **Mark submitted** once you have sent it for the review.
8. Click **Close review** when the review is finished.

### What you see after
- "Evidence pack drafted from shift records, goals and notes" (or, on the Client Management tab, "Evidence pack built from shift records, goals and notes.") and the pack opens.
- "Review marked {status}." after each status change. The card's tag follows the review.
- A plan with 60 days or fewer left gets its review opened and its pack built automatically by a daily job, and managers are notified.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Build the evidence pack first." | There is no pack yet. | Click **Rebuild**, then try again. |
| "This review is closed." | The review was closed earlier. | Nothing more can be changed on it. |
| "Your access is read-only." | You are signed in with read-only (auditor) access. | Ask a manager to do it. |

### Rules behind it
- A plan is due for review with 60 days or fewer left, and an early review is suggested when it is spending at 1.25 times its pace or more with at least a quarter of the plan gone. — *Source:* `supabase/migrations/20260927140000_plan_reviews.sql` · `"case when pl.plan_end_date - current_date <= 60 then 'due'"` ; `supabase/migrations/20260927140000_plan_reviews.sql` · `"when (pl.burn->>'pace')::numeric >= 1.25 and (pl.burn->>'elapsed_pct')::numeric >= 25 then 'early_review'"`
- A daily job opens due reviews, builds their packs and notifies managers. — *Source:* `supabase/migrations/20260927140000_plan_reviews.sql` · `"select cron.schedule('plan-review-triggers', '40 20 * * *'"` ; `supabase/migrations/20260927140000_plan_reviews.sql` · `"perform public._notify_tenant_managers(p.tenant_id, 'Plan review due',"`
- **Mark ready** and **Mark submitted** need a built pack. **Mark submitted** only records the review's status; ProtectorCare doesn't send the pack anywhere. — *Source:* `supabase/migrations/20260927140000_plan_reviews.sql` · `"if _status in ('ready','submitted') and r.evidence is null then raise exception 'evidence_missing'; end if;"` ; `supabase/migrations/20260927140000_plan_reviews.sql` · `"set status = _status, notes = coalesce(nullif(btrim(_notes), ''), notes), updated_at = now(),"`
- The pack's spending figures come from the plan's funding buckets. — *Source:* `supabase/migrations/20260927140000_plan_reviews.sql` · `"from public.funding_buckets b"`

### Related
- [Keep a funding category tracker for a care plan](#keep-a-funding-category-tracker-for-a-care-plan)
- [Add goals and funded supports to a care plan](#add-goals-and-funded-supports-to-a-care-plan)

## Move a client through the intake pipeline

### What it's for
See every new client's progress from referral to active service on one board, and move a card by hand
when the paperwork is ahead of the records.

### Who can do this
- Company admins, managers and platform admins, when your organisation has the CRM module switched on.

### Before you start
- Your organisation has the **CRM** module switched on. The page needs it.

### Where
| You are | How to get there |
|---|---|
| Manager | Sidebar → **Care Operations** → **Intake pipeline** (listed only while CRM is switched on) |
| Company admin or platform admin | There is no sidebar or search link: go to `/ops/pipeline` |

Page: `/ops/pipeline`

### Steps
1. Open **Intake pipeline**. `→ /ops/pipeline`
2. Find the client's card in one of the columns: **Referral received**, **Docs & consent**, **Agreement signed**, **Scheduled** or **Active**.
3. To move it, drag the card to another column, or click the arrow at the bottom of the card.

### What you see after
- "Moved to {column}". A card you moved away from the column its records give shows "Moved manually". If it is ahead of its records, a warning such as "No signed service agreement is on file yet." appears on it too.
- Cards move on by themselves as records arrive: consent or a care plan, a signed agreement, a booked visit, a delivered visit. Clients leave the board a month after their first delivered visit.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load the pipeline: {error}" | The board couldn't be loaded. | Reload the page. |
| "That record is no longer available." | The client was deleted or belongs to another organisation. | Reload the page. |
| "Your access is read-only." | You are signed in with read-only (auditor) access. | Ask a manager to move it. |

### Rules behind it
- A column you choose by hand stays until you move the card again; the board stops moving that card on by itself. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"coalesce(s.m_stage, s.auto_s)"`
- Each move is recorded in the audit log. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"'intake_stage_moved'"`
- Established clients leave the board 30 days after their first delivered visit. — *Source:* `supabase/migrations/20260928120000_provider_workspace.sql` · `"where not (coalesce(s.m_stage, s.auto_s) = 'active' and s.first_d is not null and s.first_d < current_date - 30)"`
- The page opens only with the CRM module switched on. — *Source:* `src/App.tsx` · `"<Route path="/ops/pipeline" element={<ModuleRoute moduleId="crm" roles={MANAGER_ROLES}>"`

### Related
- [Upload a care plan and approve it](#upload-a-care-plan-and-approve-it)
- [Send a service agreement and record it signed](#send-a-service-agreement-and-record-it-signed)
