---
title: Participants and plan budgets
personas: [support_coordinator]
roles: []
modules: []
routes: [/entity?s=participants, /entity?s=budgets]
sources:
  - src/components/entities/sc/ScSections.tsx
  - src/lib/sc-workspace.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/entities/ParticipantReports.tsx
  - src/components/entities/ParticipantStatementDialog.tsx
  - src/components/entities/CaseloadUtilisationPanel.tsx
  - src/lib/sc-utilisation.ts
  - src/lib/sc-burn-rate.ts
  - src/hooks/use-entity-badges.ts
  - src/components/QueryError.tsx
  - src/lib/edge-function-error.ts
  - src/components/entities/ParticipantEngagementsTab.tsx
  - supabase/functions/participant-reports/index.ts
  - supabase/migrations/20260928100000_sc_design.sql
  - supabase/migrations/20260926110000_sc_workspace.sql
  - supabase/migrations/20260720030000_entity_portal_firewall.sql
  - supabase/migrations/20260720040000_fairness_entity_wiring.sql
  - supabase/migrations/20260806105000_entity_participant_budget_expose_id.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [SC-06, SC-17]
gaps: [GAP-028, NEW-support-coordinator-21, NEW-support-coordinator-31, NEW-support-coordinator-32, NEW-support-coordinator-33, NEW-support-coordinator-34]
status: current
last_verified: 444becf
---

# Participants and plan budgets

**Participants** is your profile hub for each participant your firm supports: their NDIS number, plan,
primary contact, supports, provider and consents, the documents on their record, the external reports
you've uploaded, and their plan statement. **Plan & budgets** shows how fast each participant's funding
is being used, category by category, and how your whole caseload compares. Apart from the reports you
upload, both show the record kept by Protector & Care, the registered provider: you can't change a
participant's details, documents or budgets here, and you see only the participants linked to your firm.
The **Import records**, **Export caseload** and **+ Onboard client** buttons at the top of
**Participants** are covered in [Requests and onboarding](requests-and-onboarding.md), and your own
coordination billing (**My billing**) in [Case notes, goals and reports](case-notes-goals-and-reports.md).

## Open a participant's profile and documents

### What it's for
See a participant's NDIS number, plan, primary contact, supports, provider, consents and documents in one place.
Use it before you contact the participant, their family or their provider.

### Who can do this
- Any member of an approved support-coordination firm: owner, admin or member. **Participants** is
  listed for every member.
- The participant must have an active link with your firm. The full profile and the documents list need
  a support-coordination link. If your firm only manages the participant's plan, you see a short plan
  summary instead.

### Before you start
- The participant must be linked to your firm for support coordination: either you accepted a provider's referral for them in **RFS inbox**, or Protector & Care recorded your firm as their support coordinator.

### Where
| You are | How to get there |
|---|---|
| In the firm workspace on a computer | Left-hand rail → **Participants** |
| In the firm workspace on a phone | The section list at the top of the page → **Participants** |
| In your firm's own ProtectorCare workspace | Main sidebar → **Coordination** → **Participants** |

Page: `/entity?s=participants`

### Steps
1. Open **Participants**. `→ /entity?s=participants`
2. Click the participant's name in the row of names at the top of the page. The first name is selected when the page opens.
3. Read the **Field** and **Value** table.
4. Scroll down to **Documents** to see what is filed on the participant's record.

### What you see after
- For a participant you coordinate, the table shows **NDIS number** (or **Aged care ID**), **Plan** (or **Package**), **Primary contact**, **Supports**, **Provider** and **Consents**, then **Plan manager** for a plan-managed participant and **Languages** when a language is recorded. A value that isn't on the record reads **Not recorded**.
- **Primary contact** reads **Self** when no contact is recorded. Otherwise it shows the contact's name and relationship, and the family-access consent that names them, if there is one.
- **Consents** lists up to 10 of the participant's consents, newest first, each with ✓ (in force) or ✗ (revoked or expired). It reads **None on record** when there are none.
- **Provider** shows the provider and, when there is one, the worker who delivered most of the participant's completed shifts in the last 90 days, marked "(regular worker)".
- For a participant your firm only plan-manages, the table shows **Service**, **Plan**, **Plan period** and **Total budget** instead, with no documents list.
- Each document shows its file name, type, status and date. When there are none you see "No documents on this participant’s record yet. The provider files the plan, agreements and reports."
- **Plan statement** opens the participant's plan statement. **Recommend providers**, shown for participants you coordinate, opens the provider recommendation form.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No participants have chosen your service yet. Participants select their coordinator themselves — you’ll see them here once engaged." | No participant has an active link with your firm yet. | See [Check why a participant or a detail isn't shown](#check-why-a-participant-or-a-detail-isnt-shown). |
| "No detail available for this participant." | The participant's details couldn't be loaded, or your firm's link with them ended after the page opened. | Refresh the page. If the participant has gone from the list, their link with your firm has ended. |

### Rules behind it
- You see a participant only while your firm has an active link with them and you are an active member of the firm. — *Source:* `supabase/migrations/20260720030000_entity_portal_firewall.sql` · `"JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'"`
- The full profile and the documents list come only through an active support-coordination link held by an approved support-coordination firm. — *Source:* `supabase/migrations/20260926110000_sc_workspace.sql` · `"b.entity_type = 'support_coordination' and b.status = 'active'"`
- The NDIS number and the aged-care ID are shown masked. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"case when c.segment = 'aged_care' then c.aged_care_number_mask else c.ndis_number_mask end"`
- **Plan** comes from the participant's active plan or, if none is active, the plan with the latest start date. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"order by (p.status = 'active') desc, p.plan_start_date desc nulls last limit 1"`
- The regular worker is the one with the most completed shifts for the participant in the last 90 days. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"s.status = 'completed' and s.shift_date >= current_date - 90"`
- A consent recorded only on a referrer's word (a referral attestation) isn't listed. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"coalesce(x.source, '') <> 'referral_attestation'"`
- The documents list shows the 100 most recent documents by name, type, status and date only. It holds no link to the files, so you can't open a document the provider filed. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"order by d.created_at desc limit 100"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"returns table(document_id uuid, file_name text, document_type text, status text, created_at timestamptz)"`
- Nothing on this page changes the participant's record. Protector & Care keeps it. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"Tables stay read-only to clients."`
- The participant you pick stays selected when you move to **Plan & budgets** or **Case notes**. — *Source:* `src/pages/EntityPortal.tsx` · `"One participant stays selected across Participants / Plan & budgets / Case notes (design)."`

### Not available
> For an aged-care participant, **Package** still shows "HCP Level {level}" from the Home Care Package programme, which Support at Home has replaced. Check the participant's current Support at Home classification with Protector & Care. (GAP-028)

### Related
- [Upload an OT, physio or GP report](#upload-an-ot-physio-or-gp-report)
- [Download a participant's plan statement](#download-a-participants-plan-statement)
- [Check why a participant or a detail isn't shown](#check-why-a-participant-or-a-detail-isnt-shown)

## Upload an OT, physio or GP report

### What it's for
Add an external report you've received, such as an OT, physio, GP or specialist report, to a participant's record.
The report is filed with Protector & Care, so the provider has it too.

### Who can do this
- Any member of a firm with an active link to the participant. ProtectorCare checks the link before it
  accepts the file.

### Before you start
- Have the report as a PDF, Word document, JPG or PNG file smaller than 15 MB.
- The participant must be in your **Participants** list.

### Where
| You are | How to get there |
|---|---|
| In the firm workspace on a computer | Left-hand rail → **Participants** |
| In the firm workspace on a phone | The section list at the top of the page → **Participants** |
| In your firm's own ProtectorCare workspace | Main sidebar → **Coordination** → **Participants** |

Page: `/entity?s=participants`

### Steps
1. Open **Participants**. `→ /entity?s=participants`
2. Click the participant's name in the row of names at the top of the page.
3. Under **External reports**, choose the kind of report: **OT report**, **Physio report**, **GP / doctor report**, **Specialist report** or **Other report**.
4. If you want the report listed under a title rather than its file name, type it in **Title (optional)**.
5. Click **Upload report**.
6. Choose the file. It uploads as soon as you choose it.

### What you see after
- "Report uploaded to the participant's record." — the report appears at the top of the list under **External reports**, with its title (or file name) and kind.
- To read a report again, click the open icon (a box with an arrow) beside it. It opens in a new tab.
- The report is filed on the participant's record with Protector & Care and marked as received, so it also appears under **Documents** once the page refreshes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "File must be under 15 MB" | The file is larger than 15 MB. Nothing was sent. | Save a smaller copy of the report, for example a PDF at a lower resolution, and upload that. |
| "Edge Function returned a non-2xx status code" | ProtectorCare refused the report, couldn't store it, or couldn't open it, and the screen doesn't say why. The usual reasons: your firm's link with the participant has ended, or your sign-in has expired. | Refresh the page and check the participant is still in your list, then try again. If it keeps happening, contact Protector & Care. |
| "Failed to send a request to the Edge Function" | The request didn't reach ProtectorCare, usually because the connection dropped. | Check your internet connection and try again. |
| "Couldn't load {list}" | The list of reports you've uploaded didn't load. This is a loading error, not an empty list. | Click **Try again**. |

### Rules behind it
- Your browser refuses a file over 15 MB before sending it, and ProtectorCare checks the same limit. — *Source:* `src/components/entities/ParticipantReports.tsx` · `"if (file.size > 15 * 1024 * 1024)"` ; `supabase/functions/participant-reports/index.ts` · `"const MAX_BYTES = 15 * 1024 * 1024; // 15 MB"`
- ProtectorCare accepts a report only from a member of a firm with an active link to the participant. Any other request is refused, but the screen shows only the general message. — *Source:* `supabase/functions/participant-reports/index.ts` · `"You're not engaged with this participant"` ; `src/lib/edge-function-error.ts` · `"supabase-js turns every non-2xx into a FunctionsHttpError"`
- The report is filed under the participant in Protector & Care's records, marked received and credited to your firm, and the upload is recorded in the audit log. — *Source:* `supabase/functions/participant-reports/index.ts` · `"status: "received","` ; `supabase/functions/participant-reports/index.ts` · `"uploaded_by: uploadedBy, notes: title"` ; `supabase/functions/participant-reports/index.ts` · `"subcontractor_participant_report"`
- Only the reports your firm uploaded are listed under **External reports**, and only those can be opened from there. — *Source:* `supabase/functions/participant-reports/index.ts` · `".eq("uploaded_by", uploadedBy)"`
- The open icon creates a link to the report that works for 5 minutes. — *Source:* `supabase/functions/participant-reports/index.ts` · `"createSignedUrl(doc.file_path as string, 300)"`
- A title is kept to 500 characters and a file name to 200. — *Source:* `supabase/functions/participant-reports/index.ts` · `"String(body.title).slice(0, 500)"` ; `supabase/functions/participant-reports/index.ts` · `"String(body?.file_name || "report.pdf").slice(0, 200)"`
- There is no way to delete or replace a report once it's uploaded: the service only uploads, lists and opens reports. Ask Protector & Care to remove one filed by mistake. — *Source:* `supabase/functions/participant-reports/index.ts` · `"Actions: upload (file base64)"`

### Not available
> When ProtectorCare refuses or can't store a report, you see only "Edge Function returned a non-2xx status code", never the reason. Check that the participant is still in your list and that the file is under 15 MB, then try again. (NEW-support-coordinator-31)
>
> You can't delete or replace a report once it's uploaded. Ask Protector & Care to remove one filed by mistake. (NEW-support-coordinator-32)

### Related
- [Open a participant's profile and documents](#open-a-participants-profile-and-documents)
- [Download a participant's plan statement](#download-a-participants-plan-statement) (guide `sc-plan-statement`)

### Help guide
```help-guide
id: sc-upload-report
version: 1
keywords: [report, upload report, external report, ot, ot report, physio, gp, doctor report, specialist report, allied health]
personas: [support_coordinator]
entitySection: participants
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=participants
```

## Download a participant's plan statement

### What it's for
See where a participant's plan money has gone in a period, by budget category, provider and invoice, and save it as a CSV file.

### Who can do this
- Any member of a firm with an active link to the participant, whether your firm coordinates their
  supports or manages their plan. ProtectorCare refuses the statement to anyone else.

### Before you start
- The participant must be in your **Participants** list.
- The statement covers 1 July of the current financial year to today unless you change the dates.

### Where
| You are | How to get there |
|---|---|
| In the firm workspace on a computer | Left-hand rail → **Participants** |
| In the firm workspace on a phone | The section list at the top of the page → **Participants** |
| In your firm's own ProtectorCare workspace | Main sidebar → **Coordination** → **Participants** |

Page: `/entity?s=participants`

### Steps
1. Open **Participants**. `→ /entity?s=participants`
2. Click the participant's name in the row of names at the top of the page.
3. Click **Plan statement**.
4. Set **From** and **To** to the first and last day of the period you want.
5. Check the totals and the **By budget category**, **By provider** and **Transactions** tables.
6. Click **Download** to save the statement as a CSV file.

### What you see after
- A CSV file named after the participant and the period downloads. It lists the participant, the period, each budget category's figures and every transaction, but not the **By provider** table.
- "In this period {invoiced} was invoiced and {paid} paid." — the first figure adds up the invoices issued between your dates. The second adds up those same invoices that have a payment recorded against them, whenever it was paid, even after **To**; an invoice paid only in part counts in full. **Allocated**, **Spent**, **Committed** and **Remaining** are the plan's current balances, not figures for the period.
- In **Transactions**, an invoice shows "Paid {date}" once a payment is recorded against it, and its status until then. An invoice that isn't charged to a budget category shows **Not charged**.
- "{n} invoice{s} {is/are} not charged to a budget category, so the category totals below will not add up to the transaction total." — shown when at least one invoice in the period isn't charged to a category.
- "No invoices in this period." — no invoice for the participant was issued between your dates.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No statement available." | The statement couldn't be built, usually because **From** or **To** is empty. | Fill in both dates. |
| "Not authorised to view this participant" | The full message ends with the words participant's statement. Your firm's link with the participant has ended, or your membership of the firm is no longer active. | Refresh the page. If the participant is still in your list, contact Protector & Care. |
| "Participant not found" | The participant's record has been removed. | Contact Protector & Care. |

### Rules behind it
- ProtectorCare builds the statement only for an active member of a firm with an active link to the participant. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"on pe.entity_id = m.entity_id and pe.status = 'active'"`
- The period starts on 1 July of the current financial year until you change it. — *Source:* `src/components/entities/ParticipantStatementDialog.tsx` · `"First day of the current Australian financial year"`
- **Allocated**, **Spent**, **Committed** and **Remaining** add up every active funding category on the participant's record, whatever dates you choose. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"where b.client_id = _participant_id and coalesce(b.is_active, true)"`
- The transactions are the participant's invoices issued between your dates. Weekly invoices still in draft are left out. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"i.issued_date between v_from and v_to"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"i.status::text <> 'draft'"`
- An invoice is charged to a budget category only when a plan manager's payment run in ProtectorCare charged it. Invoices paid any other way show **Not charged**. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"left join public.pm_payment_batch_items bi on bi.invoice_id = i.id and not bi.cancelled"`
- The paid date is the latest payment recorded against the invoice. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"(select max(p.paid_at) from public.payments p where p.invoice_id = i.id)"`
- The paid figure adds up the full total of each invoice in the period that has any payment recorded, with no date limit on the payment. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'paid_in_period', (select coalesce(sum(total), 0) from txns where paid_at is not null)"`
- The NDIS number on the statement and in the CSV is masked. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'ndis_number', v_client.ndis_number_mask"`
- **Download** stays greyed out until the statement has loaded. — *Source:* `src/components/entities/ParticipantStatementDialog.tsx` · `"disabled={!data} onClick={handleDownload}"`

### Not available
> The budget category on the statement comes only from a plan manager's payment runs in ProtectorCare. For an NDIA-managed or self-managed participant, every transaction shows **Not charged**, and the warning that the category totals won't add up appears on every statement. Use the **Transactions** table for those participants. (NEW-support-coordinator-33)

### Related
- [Open a participant's profile and documents](#open-a-participants-profile-and-documents)
- [Check plan budgets and burn rate](#check-plan-budgets-and-burn-rate)

### Help guide
```help-guide
id: sc-plan-statement
version: 1
keywords: [plan statement, statement, spending, transactions, invoices, where did the money go, download statement, csv]
personas: [support_coordinator]
entitySection: participants
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=participants
```

## Check plan budgets and burn rate

### What it's for
See how much of each support category in a participant's plan is used, and whether any category will run out before the plan ends.
The bars compare what is used with how much of the plan has elapsed, so you can raise a plan review in time.

### Who can do this
- Any member of an approved support-coordination firm. **Plan & budgets** is listed for every member and
  shows every participant linked to your firm. It is read-only.

### Before you start
- The participant must be in your **Participants** list.
- The participant's plan budgets must be loaded on their record. Protector & Care loads them; you can't add them here.
- The elapsed marker and the burn-rate alert need both the plan's start and end dates. A category that is fully used is flagged "Fully used." either way.

### Where
| You are | How to get there |
|---|---|
| In the firm workspace on a computer | Left-hand rail → **Plan & budgets**. A number beside it counts the participants with at least one alert. |
| In the firm workspace on a phone | The section list at the top of the page → **Plan & budgets** |
| In your firm's own ProtectorCare workspace | Main sidebar → **Coordination** → **Plan & budgets** |

Page: `/entity?s=budgets`

### Steps
1. Open **Plan & budgets**. `→ /entity?s=budgets`
2. Click the participant's name in the row of names at the top of the page.
3. Read the totals: **Plan total**, **Spent to date**, **Committed** and **Alerts**.
4. Read each support category's bar. The filled part is what is used, and the thin marker shows how much of the plan has elapsed.
5. Read any alert under a category.
6. Scroll down to **Whole caseload** to compare all your participants.

### What you see after
- "Burn rate {rate}× plan pace — funds exhaust ~{weeks} before plan end. Suggest plan review or frequency change." — at its average rate so far, the category will run out more than two weeks before the plan ends.
- "Fully used with {n} weeks of the plan left — supports in this category stop unless the plan is reviewed." — the category's money is all spent or committed while weeks of the plan remain. "Fully used." appears instead when the plan has ended or its dates aren't recorded.
- The page heading adds "Plan elapsed: {percent}%." when the plan's dates are recorded. **Spent to date** also shows the share used and the share of the plan elapsed; the share used counts committed money (agreements and bookings) as used.
- "The marker shows how much of the plan has elapsed. Projections are straight-line estimates from spend to date." — shown under the bars.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No funding categories are loaded for this participant yet." | No active funding categories are on the participant's record. | Ask Protector & Care to load the participant's plan budgets. |
| "Plan dates not recorded" | Shown under **Plan total**: the plan has no start date, so there is no elapsed marker and no burn-rate alert. | Ask Protector & Care to record the plan's start and end dates. |
| "No participants have chosen your service yet. Participants select their coordinator themselves — you’ll see them here once engaged." | No participant has an active link with your firm yet. | Once a participant has chosen your firm, ask Protector & Care to record your firm as their support coordinator. |

### Rules behind it
- A category's used amount is what is spent plus what is committed. — *Source:* `src/lib/sc-utilisation.ts` · `"const used = round2(spent + committed);"`
- A category counts as fully used once what is used reaches the amount allocated, with or without plan dates. An alert appears when a category is fully used, or when, at its average rate since the plan started, it would run out more than 14 days before the plan ends. — *Source:* `src/lib/sc-utilisation.ts` · `"export const EXHAUST_TOLERANCE_DAYS = 14;"` ; `src/lib/sc-utilisation.ts` · `"if (ratio !== null && used >= allocated && allocated > 0) {"` ; `src/lib/sc-utilisation.ts` · `"const perDay = used / elapsedDays;"` ; `src/lib/sc-burn-rate.ts` · `"funds exhaust ~"`
- A bar is drawn in the accent colour once its category is more than 78% used. — *Source:* `src/lib/sc-burn-rate.ts` · `"hot: u.ratio != null && u.ratio > 0.78"`
- The categories are every active funding category on the participant's record. The plan dates come from the plan with the latest start date. — *Source:* `supabase/migrations/20260806105000_entity_participant_budget_expose_id.sql` · `"WHERE b.client_id = _participant_id AND COALESCE(b.is_active, true)"` ; `supabase/migrations/20260720040000_fairness_entity_wiring.sql` · `"ORDER BY p.plan_start_date DESC NULLS LAST LIMIT 1"`
- The number beside **Plan & budgets** counts the participants with at least one category alert. — *Source:* `src/hooks/use-entity-badges.ts` · `"Participants with at least one category burning ahead of plan pace."`
- Nothing here changes the budgets: they are kept on the participant's record by Protector & Care. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"Tables stay read-only to clients."`

### Related
- [Compare budget use across your whole caseload](#compare-budget-use-across-your-whole-caseload)
- [Download a participant's plan statement](#download-a-participants-plan-statement)

### Help guide
```help-guide
id: sc-budgets-burn
version: 1
keywords: [budget, budgets, burn rate, plan elapsed, over-utilised, under-utilised, utilisation, funding, alerts, run out, plan and budgets]
personas: [support_coordinator]
entitySection: budgets
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=budgets
```

## Compare budget use across your whole caseload

### What it's for
See which of your participants are using their funding too fast or too slowly, side by side.

### Who can do this
- Any member of an approved support-coordination firm. The table covers every participant linked to your
  firm.

### Before you start
- A participant's plan budgets must be loaded before they can be banded. A participant with none shows **Not assessable**.

### Where
| You are | How to get there |
|---|---|
| In the firm workspace on a computer | Left-hand rail → **Plan & budgets** |
| In the firm workspace on a phone | The section list at the top of the page → **Plan & budgets** |
| In your firm's own ProtectorCare workspace | Main sidebar → **Coordination** → **Plan & budgets** |

Page: `/entity?s=budgets`

### Steps
1. Open **Plan & budgets**. `→ /entity?s=budgets`
2. Scroll down to **Whole caseload**.
3. Click a tile (**Over-utilised**, **Needs attention**, **On track** or **Under-utilised**) to list only the participants in that band.
4. Type part of a name in **Search participants…** to find one participant.
5. Click **Clear filter**, or the **Whole caseload** tile, to show every band again.
6. Click a participant's row to show their categories in the participant view above.

### What you see after
- Each tile shows how many participants are in that band and what share of your caseload that is.
- **Caseload total** adds up the money allocated and used across your caseload, with the overall utilisation and a count of the participants who need attention.
- The table lists each participant, highest utilisation first, with **Plan period** and the days left, **Allocated**, **Used**, **Remaining**, a utilisation bar with its band, and **Pace**.
- **Pace** reads **Underspending**, **On pace**, **Overspending**, **Exhausted** or **Not assessable**, and adds "runs out ~{date}" when the money will run out early.
- The most urgent warning shows under the participant's name, for example "Plan ends in {n} {days} — start the reassessment" or "Underspending — unused funding can reduce the next plan; review supports".
- "Utilisation counts committed funds as used. Pace compares spend against how much of the plan has elapsed; the projected run-out date is a straight-line estimate from spending so far, not a forecast."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load budget utilisation: {message}" | The caseload figures didn't load. | Refresh the page. If it keeps happening, contact Protector & Care. |
| "No participants are currently engaged with your business, so there is no budget to track." | No participant has an active link with your firm yet. | See [Check why a participant or a detail isn't shown](#check-why-a-participant-or-a-detail-isnt-shown). |
| "No participants match this filter." | No participant in the band you picked matches the name you typed. | Click **Clear filter**, or change the search. |

### Rules behind it
- The bands use the share of the plan used, counting committed money as used: under 50% is **Under-utilised**, 50–70% **Needs attention**, 70–95% **On track** and over 95% **Over-utilised**. The bands don't consider how far through the plan the participant is; **Pace** does. — *Source:* `src/lib/sc-utilisation.ts` · `"export const DEFAULT_BANDS: BandThresholds = { under: 0.5, attention: 0.7, onTrack: 0.95 };"`
- A participant with no money allocated is **Not assessable**: counted in **Whole caseload** but in no other tile. — *Source:* `src/lib/sc-utilisation.ts` · `"Fail-closed: a null ratio"` ; `src/lib/sc-utilisation.ts` · `"unknown: "Not assessable","`
- **Pace** compares the share used with the share of the plan elapsed. More than 10 percentage points ahead is **Overspending** and more than 10 behind is **Underspending**. A run-out projected more than 14 days before the plan ends also counts as **Overspending**. — *Source:* `src/lib/sc-utilisation.ts` · `"export const PACE_TOLERANCE = 0.1;"` ; `src/lib/sc-utilisation.ts` · `"if (exhaustsBeforePlanEnd && pace === "on_pace") pace = "overspending";"`
- The count of participants who need attention, beside **Caseload total** and on **Home**, counts participants with at least one warning. It isn't the **Needs attention** tile, which counts participants who have used 50–70%. — *Source:* `src/lib/sc-utilisation.ts` · `".filter((r) => r.utilisation.flags.length > 0)"`
- The warning that a plan ends soon appears in its last 60 days. — *Source:* `src/lib/sc-utilisation.ts` · `"daysRemaining <= 60 && daysRemaining >= 0"`
- The table uses the participant's current plan (an active one first, otherwise the one with the latest start) and only the funding categories for that plan or not tied to a plan. The participant view above adds up every active category and takes its dates from the plan with the latest start, so the two can differ for a participant with more than one plan. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"(cp.status = 'active') DESC"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"AND (p.id IS NULL OR fb.care_plan_id IS NULL OR fb.care_plan_id = p.id)"`

### Not available
> The **Whole caseload** table and the participant view above can show different totals and a different plan elapsed for the same participant, when the participant has more than one plan or old funding categories still marked active. Ask Protector & Care to check the participant's plans and funding categories before you rely on either figure. (NEW-support-coordinator-34)

### Related
- [Check plan budgets and burn rate](#check-plan-budgets-and-burn-rate) (guide `sc-budgets-burn`)

## Check why a participant or a detail isn't shown

### What it's for
Work out why a participant you support isn't in your list, and which details stay hidden even for participants who are.

### Who can do this
- Any member of a support-coordination firm.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| In the firm workspace on a computer | Left-hand rail → **Participants** |
| In the firm workspace on a phone | The section list at the top of the page → **Participants** |
| In your firm's own ProtectorCare workspace | Main sidebar → **Coordination** → **Participants** |

Page: `/entity?s=participants`

### Steps
1. Open **Participants**. `→ /entity?s=participants`
2. Look for the participant's name in the row of names at the top of the page.
3. If the name isn't there, open **Onboarding board** to see whether they are still being onboarded.
4. Once the participant has chosen your firm, ask Protector & Care to record your firm as their support coordinator.

### What you see after
- Once Protector & Care records your firm, the participant appears in **Participants**, **Plan & budgets** and your other coordination sections.
- "You see only the participants engaged with your business. Protector & Care is the registered provider; plan management and support coordination operate independently under its umbrella." — shown at the foot of every section.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No participants have chosen your service yet. Participants select their coordinator themselves — you’ll see them here once engaged." | No participant has an active link with your firm yet. | Ask Protector & Care to record your firm for each participant who has chosen you. |
| "No detail available for this participant." | The participant's details couldn't be loaded, or your firm's link with them ended after the page opened. | Refresh the page. If the participant has gone from the list, their link with your firm has ended. |

### Rules behind it
- A participant appears only while your firm has an active link with them. When the link ends, they disappear from every section. — *Source:* `supabase/migrations/20260720030000_entity_portal_firewall.sql` · `"JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'"`
- Protector & Care staff record each participant's chosen support coordinator. Recording a new one ends the previous firm's link. — *Source:* `src/components/entities/ParticipantEngagementsTab.tsx` · `"Record each participant's chosen Plan Manager and Support Coordinator"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"UPDATE public.participant_engagements SET status = 'ended', ended_at = now()"`
- Accepting a referral a provider sent you through ProtectorCare links the participant to your firm straight away. Accepting an NDIA or My Aged Care request, or onboarding a client yourself, only puts them on your **Onboarding board**; it doesn't add them to **Participants**. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"if r.source = 'tenant_referral' and r.participant_id is not null then"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"values (_entity_id, btrim(_participant_name), 'direct'"`
- Your firm reads participants only through checks that return a small set of details, never the provider's whole record. The profile has no address, phone number, email or date of birth for the participant, and only the name and relationship of the primary contact. — *Source:* `supabase/migrations/20260720030000_entity_portal_firewall.sql` · `"returning only the minimum fields PM/SC need to identify their"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"select cl.id, cl.name, cl.segment, cl.tenant_id, cl.ndis_number_mask, cl.aged_care_number_mask"` ; `supabase/migrations/20260928100000_sc_design.sql` · `"jsonb_build_object('name', cc.name, 'relationship', cc.relationship, 'nominee', cc.nominee_type::text,"`
- NDIS numbers and aged-care IDs are masked, in the profile and in the plan statement. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"c.ndis_number_mask"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_client.ndis_number_mask"`
- You can't open the documents the provider filed, only see their names. You can open only the external reports your firm uploaded. — *Source:* `supabase/migrations/20260928100000_sc_design.sql` · `"returns table(document_id uuid, file_name text, document_type text, status text, created_at timestamptz)"` ; `supabase/functions/participant-reports/index.ts` · `".eq("uploaded_by", uploadedBy)"`

### Not available
> A person you accepted from a request you logged or imported, or onboarded with **+ Onboard client**, stays on your **Onboarding board** only. Nothing links that card to a participant record, so they appear in **Participants** only once Protector & Care records your firm as their support coordinator. (NEW-support-coordinator-21)

### Related
- [Open a participant's profile and documents](#open-a-participants-profile-and-documents)
- [Check plan budgets and burn rate](#check-plan-budgets-and-burn-rate)
- [Accept or decline a request for service](requests-and-onboarding.md#accept-or-decline-a-request-for-service) (guide `sc-accept-request`)
- [Move a client along the onboarding board](requests-and-onboarding.md#move-a-client-along-the-onboarding-board) (guide `sc-onboarding-board`)
