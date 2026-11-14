---
title: Onboarding plan-managed clients
personas: [plan_manager]
roles: []
modules: []
routes: [/entity?s=pmonboard]
sources:
  - src/components/entities/pm/PmWorkspaceSections.tsx
  - src/components/entities/pm/PlanExtractionReview.tsx
  - src/lib/pm-workspace.ts
  - supabase/migrations/20260926120000_pm_workspace.sql
  - supabase/migrations/20260930010100_pm_gaps_review.sql
  - src/hooks/use-pm-workspace.ts
  - src/lib/entity-sections.ts
  - src/lib/plan-extraction.ts
  - src/pages/EntityPortal.tsx
  - src/components/portals/PmOnboardingInbox.tsx
  - supabase/functions/ai-assistant/index.ts
  - supabase/migrations/20261019110000_pm_onboarding_upload_policy.sql
  - src/hooks/use-pm-ndia.ts
covers: [PM-01, PM-02]
gaps: [NEW-plan-manager-11, NEW-plan-manager-12, NEW-plan-manager-13, NEW-plan-manager-14, NEW-plan-manager-15]
status: current
last_verified: 444becf
---

# Onboarding plan-managed clients

When a participant chooses your firm for plan management, you bring them on by sending a request. The
request carries their details, their NDIS plan and the plan's budgets by support category, and goes to
the provider that holds your participants' records (Protector & Care). When the provider confirms it,
the client record is created (or an existing one is linked), your firm is linked to the participant,
and the budgets you staged are loaded for the plan period. You don't create the client record yourself,
and nothing on this page is sent to the NDIA.

## Onboard a plan-managed client

### What it's for
Send a new plan-managed client's details, NDIS plan and plan budgets to the provider, who creates the client record when they confirm.
You can have ProtectorCare read the name, dates and budgets from a PDF plan for you, and check them
before anything is used.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. The **Onboard client** section is
  listed only for them, and the server makes the same check before it accepts a request.
- Other members of the firm don't see the section.

### Before you start
- Your firm must be approved, and you must be one of its owners or admins.
- Have the participant's NDIS plan. A PDF plan can be read for you; a photo of the plan can be attached, but you type its details yourself.
- To stage budgets, you need the plan's start and end dates.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Onboard client** (listed under **Plan management** when your firm also does support coordination). On a phone, pick **Onboard client** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Onboard client** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=pmonboard`

### Steps
1. Open **Onboard client**. `→ /entity?s=pmonboard`
2. Click **+ Onboard client**.
3. If you have the plan as a file, choose it in **NDIS plan (PDF or photo)**.
4. For a PDF plan, click **Read details from the plan** and wait until **Reading the plan…** goes away.
5. In **Read from the plan — check before using**, untick anything that is wrong (look closely at anything marked **unsure — check it**), then click **Use ticked values**. Click **Discard** to use none of it.
6. Check or type **Participant's name**, and fill in **Email (for their portal invite)**, **Phone** and **Date of birth** if you have them.
7. Check or enter **Plan start** and **Plan end**.
8. Under **Plan budgets by support category**, click **Add budget** for each category on the plan that isn't listed yet, choose its **Support category** and type the amount in **Amount $**.
9. Type anything the provider should know in **Notes for the provider**.
10. Click **Send to provider**.

### What you see after
- "Sent to the provider — you’ll be notified when they confirm" — the form closes and the request appears at the top of **Requests** as **Awaiting provider**.
- "{budgets} staged — loaded when the provider confirms" — shown under the request when you staged budgets.
- When the provider decides, your firm's owners and admins get a notification: "Client onboarded" ("{name} is now on your caseload.") or "Onboarding declined" with the provider's reason. The request then shows **Onboarded** or **Declined**, and a decline reason appears after the date it was sent.
- If you staged budgets, a second notification says whether they went live: "Plan budgets live" or "Plan budgets not loaded". Under the request you see "{budgets} live" or "{budgets} not loaded — {reason}". The "not loaded" reason tells you to check the budgets on the client record, but a firm that only does plan management can't open that record: ask the provider to check them (NEW-plan-manager-14).
- Click **Plan** on a request to open the plan you attached.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter the person’s name." | **Participant's name** is empty or shorter than 2 characters. | Type the participant's full name. |
| "The email address doesn’t look right." | The email isn't in the form name@domain. | Correct it, or clear the box. The email is optional. |
| "The plan end is before its start." | **Plan end** is earlier than **Plan start**. | Check both dates against the plan. |
| "Enter the plan start and end — budgets are loaded for the plan period." | You staged a budget but left a plan date empty. | Enter both dates, or remove the budgets. |
| "Choose the support category for every budget." | A budget row has no category. A budget read from the plan whose wording matched no category arrives without one. | Choose its **Support category**, or remove the row. |
| "Every budget needs an amount above zero." | A budget row has no amount, zero, or more than $5,000,000. The message doesn't mention the upper limit (NEW-plan-manager-15). | Type the amount shown on the plan. |
| "Each support category can only be entered once." | Two rows have the same category. | Put the amount in one row and remove the other. |
| "The plan file is larger than 15 MB." | The file you chose is too big. | Attach a smaller copy of the plan. |
| "Attach the plan as a PDF or an image." | The file isn't a PDF or an image, for example a Word document. A Word plan can be read with **Read details from the plan**, but it can't be sent (NEW-plan-manager-13). | Attach a PDF or a photo of the plan instead. To send without a plan, click **Cancel** and start again without choosing a file. |
| "No text could be read from this plan (it may be a scan). Enter the details by hand." | The PDF is a scanned picture with no text in it. | Type the details yourself. You can still attach and send the plan. |
| "Nothing usable was found in this plan. Enter the details by hand." | No name, dates or budgets could be read from the plan. | Type the details yourself. |
| "Rate limit exceeded. Please try again later." | Too many plans were read in a short time, or your organisation's AI allowance is used up. | Wait a minute and click **Read details from the plan** again, or type the details yourself. |
| "The AI didn't return the plan's details. Enter them by hand, or try again shortly." | The reading service didn't answer. | Try again shortly, or type the details yourself. |
| "The AI's answer wasn't in the expected format. Enter the details by hand." | The answer couldn't be used. | Type the details yourself, or try **Read details from the plan** again. |
| "The NDIS plan couldn’t be attached: only active owners and admins of an active plan-management firm can attach plans for it." | The plan upload was refused: you aren't an active owner or admin, or the firm isn't active. Nothing was sent to the provider. | Ask your firm's owner to check your role, or contact Protector & Care. |
| "{reason} Nothing was sent to the provider." | The plan didn't upload for another reason, so the request wasn't created. | Click **Send to provider** again. |
| "Only your firm’s owners and admins can do this." | The server refused the request: you aren't an active owner or admin of an active plan-management firm. | Ask your firm's owner to check your role. |
| "Couldn’t open the plan file" | The link to the attached plan couldn't be created. | Try **Plan** again shortly. |
| "Something went wrong — please try again." | Something unexpected stopped the request. | Click **Send to provider** again. |

### Rules behind it
- Only an active owner or admin of an active plan-management firm can send a request; anyone else is refused with not_authorised. — *Source:* `supabase/migrations/20260930010100_pm_gaps_review.sql` · `"where b.id = _entity_id and b.entity_type = 'plan_management' and b.status = 'active';"`
- If a member who isn't an owner or admin opens the link, the workspace shows its first section instead. — *Source:* `src/lib/entity-sections.ts` · `"return sections.find((s) => s.id === id) ?? sections[0];"`
- The form checks run in your browser before anything is sent: a name of at least 2 characters, a valid email if given, an end date on or after the start, and a PDF or image file of 15 MB or less. — *Source:* `src/lib/pm-workspace.ts` · `"if (file && file.size > 15 * 1024 * 1024)"`
- The plan uploads first. If the upload fails, the request isn't created. — *Source:* `src/hooks/use-pm-workspace.ts` · `"the request is not created when the plan didn't upload"`
- Only your firm's active owners and admins can upload plans for it. — *Source:* `supabase/migrations/20261019110000_pm_onboarding_upload_policy.sql` · `"and m.role in ('owner', 'admin')"`
- The attached plan can be opened by your firm's owners and admins, and by the provider's managers once it is attached to a request sent to them. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"where r.plan_file_path = storage.objects.name"`
- **Plan** opens a link that works for 5 minutes. — *Source:* `src/hooks/use-pm-workspace.ts` · `"createSignedUrl(path, 300)"`
- **Read details from the plan** sends the plan's text to ProtectorCare's AI assistant. It reads only PDF and Word (.docx) files, and only about the first 17,500 characters of the text, so check every budget against a long plan. — *Source:* `src/lib/plan-extraction.ts` · `"export const MAX_PLAN_CHARS = 17500"` ; `src/lib/plan-extraction.ts` · `"export const READABLE_PLAN_EXTENSIONS"`
- For a firm without its own workspace, plan reading is limited to 10 reads a minute for the firm. — *Source:* `supabase/functions/ai-assistant/index.ts` · `"_window_seconds: 60, _max_count: 10"`
- Nothing read from the plan reaches the form until you tick it and click **Use ticked values**, and nothing is sent until you click **Send to provider**. A category already in your budgets isn't added twice. — *Source:* `src/components/entities/pm/PlanExtractionReview.tsx` · `"Nothing reaches the onboarding form until"` ; `src/lib/pm-workspace.ts` · `"if (b.category && have.has(b.category)) continue;"`
- The NDIS number shown under **Read from the plan — check before using** isn't sent with the request, and confirming doesn't add it to the client record. Put it in **Notes for the provider** if they need it (NEW-plan-manager-12). — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"insert into public.clients (tenant_id, name, email, phone, date_of_birth, segment, status, plan_management_type)"`
- Staged budgets need the plan's start and end dates. There can be at most 16, one per support category, each above zero and no more than $5,000,000. — *Source:* `supabase/migrations/20260930010100_pm_gaps_review.sql` · `"raise exception 'plan_dates_required'"` ; `supabase/migrations/20260930010100_pm_gaps_review.sql` · `"v_amt <= 0 or v_amt > 5000000"`
- The provider's managers are notified of each new request and confirm or decline it. A decline needs a reason, and the reason is sent back to you. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"'Plan-managed client to onboard'"` ; `supabase/migrations/20260926120000_pm_workspace.sql` · `"raise exception 'reason_required'"`
- On confirmation the provider either creates a new NDIS client recorded as plan-managed, or links a client they already have. Your firm becomes the participant's plan manager, and any active plan-management link to another firm ends. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"values (r.tenant_id, r.participant_name, r.email, r.phone, r.date_of_birth, 'ndis', 'active', 'plan_managed')"` ; `supabase/migrations/20260926120000_pm_workspace.sql` · `"service_kind = 'pm' and status = 'active' and entity_id <> r.entity_id"`
- Your staged budgets are loaded for the plan period on confirmation, unless the client already has live budgets for that period. Then nothing is loaded and the request says why: ask the provider to check the budgets on the client record. — *Source:* `supabase/migrations/20260930010100_pm_gaps_review.sql` · `"for this plan period, so the staged budgets were not loaded"`
- When the provider confirms, their screen tries to send the participant a portal invite to the email on the client record (the email you gave, when a new record is created), and shows the provider whether it went. — *Source:* `src/components/portals/PmOnboardingInbox.tsx` · `"void sendInvites(outcome?.clientId ?? null)"`
- Decision notifications go to your firm's owners and admins only. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"'/entity?s=pmonboard', true);"`

### Not available
> The **Read from the plan — check before using** box says
> "NDIS number on the plan: {number} (the provider records it when they confirm)."
> The NDIS number isn't sent with your request, and confirming doesn't save it, so a new client record
> has no NDIS number until Protector & Care adds it. Put the number in **Notes for the provider** and ask
> Protector & Care to record it. Until it is recorded, the NDIA claim export refuses that participant's
> lines with "A participant on these lines has no NDIS number on record." (NEW-plan-manager-12)

### Related
- [Withdraw an onboarding request](#withdraw-an-onboarding-request)
- Guide `pm-withdraw-onboarding`
- Guide `pm-enter-invoice` (entering a provider invoice for a participant)

### Help guide
```help-guide
id: pm-onboard-client
version: 1
keywords: [onboard client, new participant, new client, plan, ndis plan, budgets, read plan, send to provider]
personas: [plan_manager]
entitySection: pmonboard
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=pmonboard
```

## Withdraw an onboarding request

### What it's for
Cancel an onboarding request you sent, while the provider hasn't confirmed or declined it yet.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. When you withdraw, the server checks
  again that you are an active owner or admin of the firm.

### Before you start
- The request must still show **Awaiting provider**. **Withdraw** appears only on those requests.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Onboard client** (listed under **Plan management** when your firm also does support coordination). On a phone, pick **Onboard client** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Onboard client** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=pmonboard`

### Steps
1. Open **Onboard client**. `→ /entity?s=pmonboard`
2. Under **Requests**, find the participant's request marked **Awaiting provider**.
3. Click **Withdraw** on that request. It is withdrawn straight away, without a second question.

### What you see after
- "Request withdrawn" — the request now shows **Withdrawn**. This can't be undone: to send it again, start a new request with **+ Onboard client**.
- The provider isn't notified. The request simply leaves their list of clients to onboard.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only your firm’s owners and admins can do this." | You are no longer an owner or admin of the firm, or the provider confirmed or declined the request after your page loaded. The same message is shown for both (NEW-plan-manager-11). | Reload the page. If the request now shows **Onboarded** or **Declined**, it can't be withdrawn. Otherwise ask your firm's owner to check your role. |
| "Something went wrong — please try again." | Something unexpected stopped the withdrawal. | Click **Withdraw** again. |

### Rules behind it
- Only an active owner or admin of the firm can withdraw, and only while the request is still waiting for the provider. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"where r.id = _request_id and r.status = 'submitted'"`
- Withdrawing sends no notification. Notifications go out only for a new request and for the provider's confirm or decline. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"elsif new.status in ('confirmed','declined') and old.status = 'submitted' then"`
- The provider's list shows only requests still waiting for them. — *Source:* `src/components/portals/PmOnboardingInbox.tsx` · `"const pending = data.filter"`
- Requests are never deleted: a withdrawn request stays in your list. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"revoke insert, update, delete on public.pm_onboarding_requests from anon, authenticated;"`

### Related
- [Onboard a plan-managed client](#onboard-a-plan-managed-client)
- Guide `pm-onboard-client`

### Help guide
```help-guide
id: pm-withdraw-onboarding
version: 1
keywords: [withdraw, cancel onboarding, cancel request, withdraw request]
personas: [plan_manager]
entitySection: pmonboard
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=pmonboard
```
