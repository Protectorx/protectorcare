---
title: "Home"
personas: [support_coordinator]
roles: []
modules: []
routes: [/entity?s=overview]
sources:
  - src/components/entities/sc/ScApprovalsSections.tsx
  - src/lib/sc-approvals.ts
  - src/components/entities/EntityWorkQueue.tsx
  - src/lib/sc-utilisation.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/entities/FamilyRequestsPanel.tsx
  - src/components/QueryError.tsx
  - src/components/entities/OnboardingForm.tsx
  - src/components/entities/sc/ScSections.tsx
  - src/hooks/use-entity-badges.ts
  - src/lib/query-errors.ts
  - src/components/AppSidebar.tsx
covers: [SC-01]
gaps: [GAP-062, GAP-074, NEW-support-coordinator-11]
status: current
last_verified: 444becf
---

# Home

Home is the first section of the support-coordination workspace. It shows today's date, three counts,
the newest requests waiting on you, the participants whose budgets or plan dates need attention, family
access requests, and the firms you belong to. Apart from family access requests, Home only counts and
links: clicking a request opens the section where you deal with it, not the request itself. You accept,
approve, decline and release in **RFS inbox**, **Approvals** and **Job board approvals**.

## Triage your day from Home

### What it's for
See what is waiting on you across your caseload and jump to the section where you deal with it. Use it
at the start of each day, and whenever a number on the rail changes.

### Who can do this
- Any active member of an approved support-coordination firm. The workspace decides from your firm
  memberships: there is no role or module gate on the page itself.
- Firms that do both support coordination and plan management also get Home. Firms that only do plan
  management don't.
- Only the firm's owners and admins see family access requests on Home.

### Before you start
- Your firm must be approved. Until then, the workspace shows only the onboarding pack, with no sections in the rail.
- If your firm is **Suspended**, every section opens the onboarding pack instead. Members without their own workspace see no sections in the rail; owners and admins still see the sections listed in the sidebar.

### Where
| You are | How to get there |
|---|---|
| A member of the firm (not an owner or admin) | Sign in: the workspace opens on **Home**. From another section, click **Home** at the top of the left rail. |
| A member of the firm, on a phone | Choose **Home** in the section list at the top of the screen. |
| An owner or admin of the firm | Sign in: you land on the dashboard of your firm's own workspace. In the sidebar, click **Home** under **Coordination** at the top. |

Page: `/entity?s=overview`

### Steps
1. Open **Home**. `→ /entity?s=overview`
2. Read the three tiles under today's date: **participants**, **new requests** and **awaiting your approval**.
3. Click a tile to open its list: **participants** opens **Participants**, **new requests** opens **RFS inbox**, and **awaiting your approval** opens **Approvals**.
4. Under **New requests**, click a row to open the section where you deal with it.
5. Under **Needs attention**, click a participant to open their profile in **Participants**.
6. If more participants need attention than the card shows, click **View all {n} in Budgets** to open **Plan & budgets**.

### What you see after
- The tiles count: **participants**, everyone engaged with your firm; **new requests**, requests for service still marked **New**; **awaiting your approval**, job board listings waiting for your approval plus pending client and family service requests plus delivered shifts you haven't released for payment yet.
- **New requests** lists up to 8 of the newest items. A client or family request ("{who} request · needs your approval", tagged **Approve**) opens **Approvals**. A job board listing ("Job board listing · needs your approval", tagged **Approve**) opens **Job board approvals**. A request for service (tagged **New**, with its source such as **PACE RFS**, **My Aged Care referral**, **Provider referral** or **Self / family referral**) opens **RFS inbox**.
- "No new requests from clients, family or referrers right now." — nothing new is waiting for you, or the requests could not be read (see the table below).
- **Needs attention** lists up to 6 participants whose plan has at least one warning, the most urgent first. Each row shows the participant's most urgent warning and their budget use as a percentage with a band: **Over-utilised**, **Needs attention**, **Under-utilised**, **On track** or **Not assessable**.
- The warnings are: "Funding fully committed — no budget left to allocate", "Projected to run out around {date} — before the plan ends {date}", "Spending faster than the plan is elapsing", "Underspending — unused funding can reduce the next plan; review supports", "Plan ends in {days} — start the reassessment", "Plan end date has passed" and "No funding buckets loaded — utilisation cannot be assessed".
- "Nothing needs attention — every plan is tracking within range." — no participant has a warning. If no participant is engaged with your firm at all, the card doesn't appear. It is also missing when the caseload figures couldn't be read the first time Home loaded (see the table below).
- **View all {n} in Budgets** opens **Plan & budgets**. The **Whole caseload** table there lists every engaged participant with their most urgent warning.
- **Family access requests** lists family members waiting for read-only portal access to a participant you support, or says "No pending family access requests." Approving them is described with the other firm tasks.
- **Your business** lists each firm you belong to, its type, "your role: {role}" and its status.
- The rail badges count: **RFS inbox**, new requests; **Job board approvals**, listings waiting for you; **Approvals**, service requests and shifts waiting for you (not listings); **Plan & budgets**, participants with a support category that is fully used or projected to run out before the plan ends. So the **awaiting your approval** tile can be higher than the **Approvals** badge.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load some data on this page" with "{message} What you see may be incomplete — retry before acting on it." | A list or count on Home could not be read. The part that failed still looks empty: the tiles show 0, **New requests** shows "No new requests from clients, family or referrers right now.", or the **Needs attention** card is missing altogether. | Refresh the page before you act on an empty list or a 0. If it keeps happening, contact Protector & Care support and quote the message. |
| "Couldn't load the work queue: {message}" | The caseload budget figures for **Needs attention** loaded earlier but could not be refreshed. When they can't be read the first time, the card doesn't appear at all. | Refresh the page. If it keeps happening, contact Protector & Care support and quote the message. |
| "Couldn't load {list}" with "This is a loading error, not an empty list." | The family access requests could not be read. | Click **Try again**. If it keeps happening, refresh the page. |
| "No new requests from clients, family or referrers right now." while you expected requests | Home shows the same message, and 0 in the tiles, when the requests could not be read. The only sign of the failure is the pop-up "Couldn't load some data on this page". | Refresh the page. If the counts still look wrong, contact Protector & Care support. |
| "No active entity membership. Contact Protector & Care if you believe this is an error." | Your login isn't an active member of any firm, so there is nothing to count. | Contact Protector & Care, as the message says. |
| "Suspended" on the onboarding pack instead of Home | Your firm has been suspended, for example because a required compliance document expired. Every section opens the onboarding pack. Members without their own workspace see no sections in the rail; owners and admins still see them in the sidebar. | Contact Protector & Care. See Not available below. |

### Rules behind it
- Home is the first section for a support-coordination firm, and opening the workspace without a section opens it. Firms that only do plan management have no Home. — *Source:* `src/lib/entity-sections.ts` · `"const scShared = (c: EntityCaps) => c.hasSC || !c.hasPM;"` ; `src/lib/entity-sections.ts` · `"return sections.find((s) => s.id === id) ?? sections[0];"`
- While your firm's onboarding is anything other than approved, every section shows the onboarding form. In the standalone workspace the rail has no sections; in a firm's own workspace the sidebar lists the sections whatever the firm's status. — *Source:* `src/pages/EntityPortal.tsx` · `"const content = onboardingIncomplete && onboarding ? <OnboardingForm onboarding={onboarding} /> : ("` ; `src/pages/EntityPortal.tsx` · `"sections={onboardingIncomplete ? [] : sections}"` ; `src/components/AppSidebar.tsx` · `"hasSC: partnerEntities.some((e) => e.entity_type === "support_coordination"),"`
- An approved firm is suspended automatically once a required document with an expiry date has expired. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Auto-suspend any active entity with a required, expiring doc now past expiry."`
- When a support-coordination firm is approved, its owners and admins get the firm's own workspace and the company admin role, so they sign in to a dashboard. Other members stay in the standalone workspace. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"perform public.provision_subcontractor_workspace(_entity_id);"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin')"` ; `supabase/functions/invite-entity-member/index.ts` · `"Members are intentionally left tenant-less"`
- If your login is due an MFA check, you are sent to the MFA page before the workspace opens. — *Source:* `src/App.tsx` · `"if (mfaRequired) return <Navigate to="/mfa""`
- **awaiting your approval** adds pending job board listings, pending client and family service requests, and unreleased delivered shifts. **new requests** counts requests for service with the status new. — *Source:* `src/lib/sc-approvals.ts` · `"approvals: jobs + requests + shifts"` ; `src/lib/sc-approvals.ts` · `"const newRequests = i.rfs.filter((r) => r.status === "new").length;"`
- Requests for service are counted only for firms you are an active member of, and only while the firm itself is active. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where public._is_sc_member(r.entity_id, v_uid)"` ; `supabase/migrations/20260926110000_sc_workspace.sql` · `"and b.entity_type = 'support_coordination' and b.status = 'active');"`
- Delivered shifts are completed shifts from the last 45 days for participants your firm is engaged to coordinate. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"where s.status = 'completed' and s.shift_date >= current_date - 45"`
- Job board listings are counted for participants you coordinate. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"WHERE public._is_participant_coordinator(l.participant_id, v_uid)"`
- **New requests** shows at most 8 rows, newest first. Delivered shifts are counted in the tile but not listed there. — *Source:* `src/lib/sc-approvals.ts` · `"limit = 8"` ; `src/lib/sc-approvals.ts` · `"return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);"`
- The tiles and **New requests** fall back to an empty list when a read fails, so the part that failed looks the same as nothing waiting. The only sign is the app-wide pop-up "Couldn't load some data on this page", shown for every failed read that a screen doesn't report itself. — *Source:* `src/components/entities/sc/ScApprovalsSections.tsx` · `"approvalCounts({ rfs: rfs.data ?? []"` ; `src/lib/query-errors.ts` · `"return !meta.errorInline;"` ; `src/App.tsx` · `"if (!shouldToastQueryError(query)) return;"`
- The **Needs attention** card is hidden whenever it has no rows, and a failed first read leaves it with none, so it disappears. "Couldn't load the work queue" shows only when a later refresh fails after the card has loaded. — *Source:* `src/components/entities/EntityWorkQueue.tsx` · `"const { data: rows = [], isLoading, error } = useQuery({"` ; `src/components/entities/EntityWorkQueue.tsx` · `"if (!isLoading && rows.length === 0) return null;"`
- The **participants** tile and **Needs attention** cover every participant with an active engagement with your firm, including plan-managed participants when your firm also does plan management. — *Source:* `src/pages/EntityPortal.tsx` · `"participantCount={allPicker.length}"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'"`
- Each participant's current plan is used: an active plan first, then the plan with the latest start date. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"(cp.status = 'active') DESC,"`
- Budget use counts committed money as used: spent plus committed, divided by the amount allocated. — *Source:* `src/lib/sc-utilisation.ts` · `"Committed counts as used — an SC cannot re-spend money already booked."`
- The bands are: below 50% **Under-utilised**, 50% to 70% **Needs attention**, 70% to 95% **On track**, above 95% **Over-utilised**. With nothing allocated, the band is **Not assessable**. — *Source:* `src/lib/sc-utilisation.ts` · `"export const DEFAULT_BANDS: BandThresholds = { under: 0.5, attention: 0.7, onTrack: 0.95 };"`
- Spending is compared with how much of the plan has elapsed, within 10 percentage points. "Projected to run out" appears only when the straight-line projection lands more than 14 days before the plan ends. — *Source:* `src/lib/sc-utilisation.ts` · `"export const PACE_TOLERANCE = 0.1;"` ; `src/lib/sc-utilisation.ts` · `"export const EXHAUST_TOLERANCE_DAYS = 14;"`
- The reassessment warning starts 60 days before the plan end date. — *Source:* `src/lib/sc-utilisation.ts` · `"daysRemaining <= 60 && daysRemaining >= 0"`
- **Needs attention** includes only participants with at least one warning. They are sorted by band (**Over-utilised**, then **Needs attention**, **Under-utilised**, **On track**, **Not assessable**), then by fewest days left in the plan, and the card shows the first 6. — *Source:* `src/lib/sc-utilisation.ts` · `".filter((r) => r.utilisation.flags.length > 0)"` ; `src/components/entities/EntityWorkQueue.tsx` · `"limit = 6,"`
- Family access requests are returned only to the firm's owners and admins. Other members always see "No pending family access requests." — *Source:* `supabase/migrations/20260722230000_worker_authority_tightening.sql` · `"WHERE m.user_id=v_uid AND m.active AND m.role IN ('owner','admin')"`
- The **Approvals** badge counts service requests and shifts only; pending listings are on the **Job board approvals** badge. — *Source:* `src/hooks/use-entity-badges.ts` · `"approvals: badge(c.requests + c.shifts),"`

### Not available
> There is no way to renew your firm's compliance documents in the workspace after approval, yet the firm is suspended automatically when a required document expires. A suspended firm's members see the onboarding pack marked **Suspended** instead of Home. Contact Protector & Care: PRTCAS must re-approve the firm. (GAP-062)
>
> There is no phone app for support-coordination firms. The coordinator phone app and the Coordination page are for coordinators employed inside a provider's organisation. On a phone, open the workspace in your browser. (GAP-074)
>
> When your requests or caseload figures can't be loaded, Home doesn't say so where you look: the tiles show 0, **New requests** shows "No new requests from clients, family or referrers right now.", and if the caseload figures fail the first time, the **Needs attention** card disappears, just as when nothing is waiting. The only sign is the pop-up "Couldn't load some data on this page". Refresh the page before you rely on an empty list. (NEW-support-coordinator-11)

### Related
- [PRTCAS](../_glossary.md#prtcas): who Protector & Care is.
- [Accept or decline a request for service](requests-and-onboarding.md#accept-or-decline-a-request-for-service) from **RFS inbox** (guide `sc-accept-request`).
- [Approve or decline a client or family service request](agreements-approvals-and-job-board.md#approve-or-decline-a-client-or-family-service-request) (guide `sc-service-request-decide`).
- [Release a delivered shift for payment](agreements-approvals-and-job-board.md#release-a-delivered-shift-for-payment) (guide `sc-release-shift`).
- [Approve or decline a job board listing](agreements-approvals-and-job-board.md#approve-or-decline-a-job-board-listing) (guide `sc-job-board-approve`).
- [Check plan budgets and burn rate](participants-and-budgets.md#check-plan-budgets-and-burn-rate) (guide `sc-budgets-burn`).
- [Compare budget use across your whole caseload](participants-and-budgets.md#compare-budget-use-across-your-whole-caseload): the **Whole caseload** table.
