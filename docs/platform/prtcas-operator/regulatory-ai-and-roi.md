---
title: Regulatory notices, AI register and ROI
personas: [prtcas_operator]
roles: [platform_admin, company_admin]
modules: []
routes: [/admin/regulatory-notices, /admin/ai-automations, /admin/roi]
sources:
  - src/components/AppSidebar.tsx
  - src/pages/admin/RegulatoryNotices.tsx
  - src/pages/admin/AiAutomations.tsx
  - src/pages/admin/RoiTelemetry.tsx
  - src/lib/admin-design.ts
  - src/components/QueryError.tsx
  - src/App.tsx
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20261028190000_help_handover.sql
  - src/lib/ai-learning.ts
  - src/components/client-management/CarePlanUpload.tsx
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
covers: [op-regulatory-notice, op-ai-register]
gaps: [NEW-prtcas-operator-81, NEW-prtcas-operator-82, NEW-prtcas-operator-83]
status: current
last_verified: 444becf
---

# Regulatory notices, AI register and ROI

Three PRTCAS-only pages for running the platform as a whole. Regulatory Notices is one shared list of
notices from regulators that affect every organisation on ProtectorCare, such as NDIA pricing changes,
NDIS Commission alerts and Fair Work determinations. You record each notice, then acknowledge it once
PRTCAS has acted on it. It isn't where an organisation reports its own incidents to the NDIS Commission:
that happens under Reportable incidents and Regulatory Notifications inside each organisation. AI &
automations sets out the human-in-the-loop policy and holds the AI training register, where you log
supervised hours and record mistakes. It also shows what AI output is waiting for review across the
network. ROI & telemetry shows network-wide figures and is read only.

> Not available: the training register on AI & automations is a record kept by hand. Nothing in the app reads it to decide whether an automation may act on its own. (NEW-prtcas-operator-81)

## Record and acknowledge a regulatory notice

### What it's for
Keep a record of a regulator's notice that affects the whole platform, then acknowledge it once PRTCAS has acted on it.
The form suggests the NDIA, the NDIS Commission and Fair Work as regulators. Acknowledging a notice is recorded
in the audit log.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. The page is PRTCAS-only. A company admin of any other organisation who types its address lands on the dashboard, and the server shows no notices to anyone who isn't a PRTCAS operator and refuses to let them record or change one.
- Any PRTCAS operator can mark any notice in progress or acknowledge it, including a notice another operator recorded.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. The **Regulatory Notices** link is hidden in the tenant-admin view. Expand the sidebar if you can't see **Signed in as**.
- Have the regulator's name and a short title ready. Both are required. The effective date and the description are optional.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **Platform** → **Regulatory Notices** |
| Company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Platform** → **Regulatory Notices** |

Page: `/admin/regulatory-notices`

### Steps
1. In the sidebar, under **Platform**, click **Regulatory Notices**. `→ /admin/regulatory-notices`
2. Click **+ Record notice**.
3. In **Regulator**, type who issued the notice.
4. If the notice takes effect on a set date, pick it in **Effective**.
5. In **Title**, type a short title.
6. In **What was done / what to do**, describe the change and what PRTCAS needs to do about it.
7. Click **Record**.
8. When work on the notice starts, click **Mark in progress** on its card.
9. Once the notice has been actioned, click **Acknowledge** on its card.

### What you see after
- "Notice recorded." — the notice appears at the top of the list with the **Open** tag. Its card shows the regulator and the effective date above the title, and your description under it. Nobody is notified.
- "Marked in progress" — the tag changes to **In progress** and the **Mark in progress** button goes.
- "Acknowledged — recorded in the audit log" — the tag changes to **Acknowledged**, the card's buttons go and the notice moves below the ones still open. An audit log entry records who acknowledged it.
- The number beside **Regulatory Notices** in the sidebar counts the notices not yet acknowledged.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Already acknowledged." | Another operator acknowledged the notice while your page was open. An acknowledged notice can't be changed. | Reload the page to see its current status. |
| "Only PRTCAS operators can do that." | The server doesn't count your login as a PRTCAS operator. | Ask a PRTCAS platform admin to check your role. |
| "Couldn't load {list}" | The notices didn't load. This is a loading error, not an empty list. | Click **Try again**. |

### Rules behind it
- The regulator and the title are required, and spaces around them are removed. **Record** stays greyed out until both have text. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if coalesce(btrim(_source), '') = '' or coalesce(btrim(_title), '') = '' then raise exception 'missing_fields'; end if;"` ; `src/pages/admin/RegulatoryNotices.tsx` · `"disabled={add.isPending || !f.source.trim() || !f.title.trim()}"`
- A notice only moves forward: from Open to In progress or Acknowledged, and from In progress to Acknowledged. An acknowledged notice is final. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if _status not in ('in_progress', 'acknowledged') then raise exception 'invalid_status'; end if;"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if r.status = 'acknowledged' then raise exception 'already_acknowledged'; end if;"`
- **Mark in progress** is offered only on an Open notice. **Acknowledge** is offered on Open and In progress notices. — *Source:* `src/pages/admin/RegulatoryNotices.tsx` · `"{n.status === "open" && <Button variant="outline""` ; `src/pages/admin/RegulatoryNotices.tsx` · `"actions={n.status === "acknowledged" ? undefined : <>"`
- Only acknowledging writes an audit log entry, with the notice's title and regulator. Recording a notice and marking it in progress don't. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'regulatory_notice_acknowledged', 'platform_regulatory_notices', r.id"`
- A notice can't be edited or deleted in the app. Logins can only read the list, and the two functions behind the page only add a notice or move its status. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"grant select on public.platform_regulatory_notices to authenticated;"`
- Only PRTCAS operators can see or change notices: a platform admin, or a company admin of the organisation flagged as the PRTCAS workspace. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"where t.id = public.get_user_tenant_id(_uid) and t.is_platform is true"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"using (public.is_prtcas_operator(auth.uid()));"` ; `src/App.tsx` · `"<PrtcasOnly><RegulatoryNotices /></PrtcasOnly>"`
- The list shows Open notices first, then In progress, then Acknowledged, newest first within each, and at most 100 notices. — *Source:* `src/pages/admin/RegulatoryNotices.tsx` · `".order("status", { ascending: true }).order("created_at", { ascending: false }).limit(100);"` ; `src/pages/admin/RegulatoryNotices.tsx` · `"const order = { open: 0, in_progress: 1, acknowledged: 2 } as const;"`
- The sidebar number counts every notice that isn't acknowledged, and only PRTCAS operators get it. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"(select count(*) from public.platform_regulatory_notices n where n.status <> 'acknowledged') end,"`

### Not available
> Once more than 100 notices have been recorded, the list fetches acknowledged notices first, so the Open and In progress notices are the ones left off the page. The sidebar number still counts them. If the number beside **Regulatory Notices** is higher than the open notices you can see, raise it with the ProtectorCare engineering team. (NEW-prtcas-operator-83)

### Related
- [Log supervised AI hours or record a mistake](#log-supervised-ai-hours-or-record-a-mistake)
- [Switch between the PRTCAS and tenant-admin views](access-views-and-staff.md#switch-between-the-prtcas-and-tenant-admin-views)

### Help guide
```help-guide
id: op-regulatory-notice
version: 1
keywords: [regulatory notice, regulatory notices, ndia pricing, commission alert, fair work, acknowledge notice, regulator, record notice]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/regulatory-notices
checks:
  - file: src/pages/admin/RegulatoryNotices.tsx
    text: '>Record</Button>'
```

## Log supervised AI hours or record a mistake

### What it's for
Add hours in which a person reviewed every output of an automation, or record a mistake an automation made while acting on its own.
Both go into the AI training register on the AI & automations page, which measures each automation against the
human-in-the-loop policy shown at the top of the page.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. The page is PRTCAS-only. A company admin of any other organisation who types its address lands on the dashboard, and every register function refuses anyone who isn't a PRTCAS operator.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. The **AI & automations** link is hidden in the tenant-admin view.
- Count only hours of operation in which a person reviewed every output of the automation. You can log at most 1,000 hours at a time.
- A mistake can be recorded only against a Tier 1 automation: one of the bars under **Confidence by automation · threshold for auto-act: 100%**.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **AI & Automation** → **AI & automations** |
| Company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **AI & Automation** → **AI & automations** |

Page: `/admin/ai-automations`

### Steps
1. In the sidebar, under **AI & Automation**, click **AI & automations**. `→ /admin/ai-automations`
2. To log hours, click **Log supervised hours**.
3. In **Automation**, click **Choose…** and pick the automation. Excluded paths aren't listed.
4. In **Hours**, type the number of supervised hours, from 0.1 to 1,000.
5. If you want to, type a note in **Note (optional)**.
6. Click **Log hours**.
7. To record a mistake instead, click **Record auto-act mistake**.
8. In **Automation**, pick the Tier 1 automation that made the mistake.
9. In **What went wrong**, describe the mistake.
10. Click **Record mistake**.

### What you see after
- "Supervised hours logged." — the hours are added to the automation's total, rounded to one decimal place. A Tier 1 automation's bar shows the new total.
- "Mistake recorded — back to act-with-approval for a further 10,000 supervised hours. Audit-logged." — the automation now needs its current supervised hours plus 10,000 (never fewer than it needed before), and its bar reads "Auto-act mistake recorded — {hours} more supervised hours before it may auto-act again."
- Hours logged on a Tier 2 module are kept, but Tier 2 modules have no bar, so nothing on this page changes. The supervised-hours total on ROI & telemetry includes Tier 2 hours, and its auto-act incidents figure counts every recorded mistake.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Log between 0.1 and 1,000 hours at a time." | The hours were 0 or less, or more than 1,000. | Type a number from 0.1 to 1,000. Log a longer period as several entries. |
| "Only Tier 1 automations can auto-act." | The automation set for the mistake isn't Tier 1. This happens when a Tier 2 module chosen in **Log supervised hours** is still set after you clicked **Cancel**. | Pick the automation again from the **Automation** list, then click **Record mistake**. |
| "Only PRTCAS operators can do that." | The server doesn't count your login as a PRTCAS operator. | Ask a PRTCAS platform admin to check your role. |
| "Couldn't load {list}" | The training register didn't load. This is a loading error, not an empty register. | Click **Try again**. |

### Rules behind it
- The register counts an automation as eligible to act on its own only when it is Tier 1, its supervised hours have reached its requirement (5,000 hours to start with) and its measured confidence is 100%. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"(r.tier = 'train' and r.supervised_hours >= r.required_hours and f.conf = 100) as auto_act_eligible"` ; `src/lib/admin-design.ts` · `"export const AUTO_ACT_MINIMUM_HOURS = 5000;"`
- Confidence is measured, never typed in. It is the share of verdicts on that automation's AI output, across every organisation, that were approvals, and outputs approved automatically count as approvals. Only automations linked to a feedback flow get a figure. The rest show "Confidence not measured yet", so the register never counts them as eligible. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"where r.feedback_flow is not null and fb.flow = r.feedback_flow"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"count(*) filter (where fb.action in ('approved', 'auto_approved'))"`
- An entry of hours must be more than 0 and at most 1,000, and it is rounded to one decimal place. Excluded paths never take hours. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if _hours is null or _hours <= 0 or _hours > 1000 then raise exception 'invalid_hours'; end if;"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"set supervised_hours = a.supervised_hours + round(_hours, 1)"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if r.tier = 'excluded' then raise exception 'excluded_from_training'; end if;"`
- A mistake can be recorded only against a Tier 1 automation, and it needs a description. The requirement becomes the higher of the old requirement and the current supervised hours plus 10,000. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if r.tier <> 'train' then raise exception 'not_a_trained_automation'; end if;"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"set required_hours = greatest(a.required_hours, a.supervised_hours + 10000)"`
- Recording a mistake writes an audit log entry with the automation, the new requirement and your description. Logged hours go only into the supervision log, not the audit log. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'ai_auto_act_mistake', 'ai_automation_register',"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"values (r.key, 'hours', round(_hours, 1), nullif(btrim(coalesce(_note, '')), ''), v_uid);"`
- Nothing on the page removes logged hours or a recorded mistake, and logins can't write to the register directly. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"revoke all on public.ai_automation_register from anon, authenticated;"`
- **Cancel** closes the dialog without clearing it. The automation, hours and note you entered are still set the next time you open either dialog. — *Source:* `src/pages/admin/AiAutomations.tsx` · `"<Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>"`
- Every register function checks that you are a PRTCAS operator, and the page sits behind the PRTCAS-only route gate. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"declare v_uid uuid := public._require_prtcas(); r public.ai_automation_register; v_total numeric;"` ; `src/App.tsx` · `"<PrtcasOnly><AiAutomations /></PrtcasOnly>"`
- Where the app does let AI output skip human review, it uses its own checks. A care plan read from an upload, for example, is approved automatically on the organisation's own record of 500 clean confirmations plus a high-confidence reading. That check doesn't look at this register. — *Source:* `src/components/client-management/CarePlanUpload.tsx` · `"shouldAutoApprove(await getAiStats("care_plan_extraction"), extractedData?.confidence)"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_required constant int := 500;"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"where tenant_id = v_tenant and flow = _flow;"`

### Not available
> The register is a record only. Nothing in the app reads it, so logging hours doesn't let any automation act on its own, and recording a mistake doesn't stop one. Care plans read from uploads, for example, are approved automatically by their own separate check, whatever the register says. If an automation acting on its own got something wrong, record it here and also raise it with the ProtectorCare engineering team, who can change the automation itself. (NEW-prtcas-operator-81)

### Related
- [Check what is waiting for review across the network](#check-what-is-waiting-for-review-across-the-network)
- [Read the ROI and telemetry figures](#read-the-roi-and-telemetry-figures)

### Help guide
```help-guide
id: op-log-ai-hours
version: 1
keywords: [ai, supervised hours, auto act, auto-act, mistake, ai register, training register, ai automations, log hours]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/ai-automations
lead: Logging hours here doesn't switch any automation to acting on its own. The register is a record only.
checks:
  - file: src/pages/admin/AiAutomations.tsx
    text: '<Label>Automation</Label>'
```

## Check what is waiting for review across the network

### What it's for
See how much AI output is waiting for a person to confirm it in organisations across the network, and who reviews it.
You can't review anything from here. Each organisation's own reviewer does.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. The page is PRTCAS-only, and the server refuses the figures to anyone who isn't a PRTCAS operator.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. The **AI & automations** link is hidden in the tenant-admin view.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **AI & Automation** → **AI & automations** |
| Company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **AI & Automation** → **AI & automations** |

Page: `/admin/ai-automations`

### Steps
1. In the sidebar, under **AI & Automation**, click **AI & automations**. `→ /admin/ai-automations`
2. Scroll down past the tier cards to the table with the columns **Staged change**, **Detail**, **Waiting** and **Reviewer**.
3. Read each row: what is waiting, how many and since when, and who reviews it.

### What you see after
- A row appears only for a kind of output with something waiting: "Care-plan extractions awaiting confirmation", reviewed by "Provider manager (each tenant)", and "Invoice extractions awaiting confirmation", reviewed by "Plan manager (each firm)".
- **Detail** reads "{count} pending", followed by "· oldest {date}" with the date of the oldest item. The **Waiting** column shows **Act with approval** on every row. It isn't a waiting time: the oldest item's date in **Detail** shows how long things have waited.
- "Nothing staged for review across the network." — nothing is waiting anywhere.
- The number beside **AI & automations** in the sidebar is the same total.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The staged changes didn't load. When the training register fails to load, the table isn't shown at all, only the register's loading error. This is a loading error, not an empty list. | Click **Try again**. |
| "Only PRTCAS operators can do that." | Shown under the loading error when the server doesn't count your login as a PRTCAS operator. | Ask a PRTCAS platform admin to check your role. |

### Rules behind it
- The care-plan row counts every care plan in any organisation that is waiting for review. The invoice row counts every plan-management invoice the AI has read that is still waiting for the plan manager. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"from public.care_plans cp where cp.review_status = 'pending_review'"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"from public.pm_invoice_intake i where i.status = 'extracted';"`
- These items are reviewed in each organisation, not on this page. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"What is staged for a human right now, network-wide (reviewed in each tenant, not here)."`
- The sidebar number beside **AI & automations** is the same two counts added together, and only PRTCAS operators get it. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"'ai_staged', case when v_prtcas then"`

### Related
- [Log supervised AI hours or record a mistake](#log-supervised-ai-hours-or-record-a-mistake)

## Read the ROI and telemetry figures

### What it's for
See network-wide figures the platform records: organisations and their plans, workers, completed shifts, NDIS claims and the AI register.
The page is read only. Nothing on it is estimated against a baseline.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. The page is PRTCAS-only, and the server refuses the figures to anyone who isn't a PRTCAS operator.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. The **ROI & telemetry** link is hidden in the tenant-admin view.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **Platform** → **ROI & telemetry** |
| Company admin of the PRTCAS workspace | Sidebar (PRTCAS view) → **Platform** → **ROI & telemetry** |

Page: `/admin/roi`

### Steps
1. In the sidebar, under **Platform**, click **ROI & telemetry**. `→ /admin/roi`
2. Read the four cards at the top: **Provider tenants**, **Shifts completed**, **Claims first-pass rate** and **Auto-act incidents**.
3. Read the bars under them: one for each plan, then **Tenants with their own API/MCP connected**, **Claims accepted first time (90 days)** and **Automations past the 5,000 h supervised minimum**.
4. Read the **Telemetry sources** card at the bottom for module switches and AI actions this cycle.

### What you see after
- **Provider tenants** counts every active organisation except the PRTCAS workspace. The line under it reads "{count} active workers billed".
- **Shifts completed** counts shifts dated in the last 30 days that are marked completed, across every organisation. When no NDIS claim was submitted in the last 90 days, the **Claims accepted first time (90 days)** bar reads "No submitted claims yet".
- **Auto-act incidents** is the number of mistakes recorded on AI & automations. With none, it reads "no resets — 10,000 h penalty never triggered".
- Each "Tenants on {plan}" bar shows how many active organisations are on that plan.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The figures didn't load. This is a loading error, not a page of zeros. | Click **Try again**. |
| "Only PRTCAS operators can do that." | Shown under the loading error when the server doesn't count your login as a PRTCAS operator. | Ask a PRTCAS platform admin to check your role. |

### Rules behind it
- Organisations are counted when they are active and aren't the PRTCAS workspace. Plans are shown by their pricing names, so the professional plan shows as Growth. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'tenants', (select count(*) from public.tenants t where not coalesce(t.is_platform, false) and coalesce(t.org_status, 'active') = 'active'),"` ; `src/lib/admin-design.ts` · `"case "professional": return "Growth";"`
- The worker figure counts every active employee record in every organisation, with no check of which organisations are active or billed. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'active_workers', (select count(*) from public.employees e where coalesce(e.is_active, true)),"`
- The first-pass figures count NDIS claims submitted in the last 90 days that have no rejection code and aren't marked rejected. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"count(*) filter (where nc.reject_code is null and coalesce(nc.status, '') <> 'rejected')"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"from public.ndis_claims nc where nc.submitted_at >= now() - interval '90 days';"`
- The automations bar counts the Tier 1 automations whose supervised hours have reached their own requirement, which is above 5,000 hours after a mistake. Its hours total adds up every automation's supervised hours, Tier 2 included. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'automations_past_minimum', (select count(*) from public.ai_automation_register r where r.tier = 'train' and r.supervised_hours >= r.required_hours),"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'supervised_hours', (select coalesce(sum(r.supervised_hours), 0) from public.ai_automation_register r),"`
- Only PRTCAS operators can read the figures, and the page sits behind the PRTCAS-only route gate. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"perform public._require_prtcas();"` ; `src/App.tsx` · `"<PrtcasOnly><RoiTelemetry /></PrtcasOnly>"`

### Not available
> Two figures count more than their labels say. "{count} active workers billed" counts every active employee record in every organisation, the PRTCAS workspace and inactive organisations included, not the workers on anyone's bill. **Claims accepted first time (90 days)** counts claims still waiting for the NDIA's answer as accepted. Check billing in Tenant billing and claim outcomes in each organisation before quoting either figure. (NEW-prtcas-operator-82)

### Related
- [Log supervised AI hours or record a mistake](#log-supervised-ai-hours-or-record-a-mistake)
