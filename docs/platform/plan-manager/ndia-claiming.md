---
title: Claiming from the NDIA
personas: [plan_manager]
roles: []
modules: []
routes: [/entity?s=claims, /entity?s=submissions, /entity?s=rejections]
sources:
  - src/components/entities/pm/PmNdiaSections.tsx
  - src/hooks/use-pm-ndia.ts
  - src/hooks/use-pm-design.ts
  - src/lib/claim-rejection-map.ts
  - src/components/entities/pm/PmClaimsBoard.tsx
  - src/lib/pm-claims-board.ts
  - src/lib/entity-sections.ts
  - src/components/entities/EntityOrganisationPanel.tsx
  - src/lib/pm-ndia.ts
  - src/lib/ndis-bulk-claim.ts
  - src/lib/pm-intake-lines.ts
  - src/pages/EntityPortal.tsx
  - supabase/migrations/20260925110000_pm_ndia_claiming.sql
  - supabase/migrations/20260925120000_pm_subcontractor_redirect.sql
  - supabase/migrations/20260926120000_pm_workspace.sql
  - supabase/migrations/20260928110000_pm_design.sql
  - supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql
covers: [PM-07, PM-08, PM-09, PM-10]
gaps: [GAP-061, NEW-plan-manager-41, NEW-plan-manager-42, NEW-plan-manager-43]
status: current
last_verified: 444becf
---

# Claiming from the NDIA

Your plan-management firm claims plan-managed supports from the NDIA under its own NDIS registration, then
pays the provider. In ProtectorCare you draft claim lines from an approved invoice, export them as an NDIA
bulk payment request file, upload that file in [myplace](../_glossary.md#myplace) yourself, and import the
NDIA's payment results file back. ProtectorCare does not send anything to the NDIA: a claim reaches the NDIA
only when you upload the file in myplace. Paying the provider and looking into results that match no claim
happen under Remittance.

## Draft an NDIA claim from an approved invoice

### What it's for
Turn an approved provider invoice into NDIA claim lines, one per support item and delivery period, checked
against the NDIS price limits. The lines then wait in the Submission queue until you export them.

### Who can do this
- Owners and admins of an active plan-management firm. Other members of the firm can open the Claims board,
  but its cards show them no buttons, and the server refuses a claim from anyone else.

### Before you start
- The invoice is approved: its card is in **Ready for Claim** with the tag **Approved — draft claim** or **Provider paid — claim NDIA**.
- The participant is still engaged with your firm for plan management.
- You know the NDIS support item number for each support on the invoice.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, working in the firm workspace | Left rail → **Claims board**. On a phone, choose **Claims board** from the section list at the top of the page. |
| Owner or admin of a firm with its own organisation workspace | Sidebar → **Plan management** → **Claims board** |

Page: `/entity?s=claims`

### Steps
1. Open the **Claims board**. `→ /entity?s=claims`
2. On the invoice's card in **Ready for Claim**, click **Draft claim**.
3. In **Claim from the NDIA**, check each line the dialog started from the invoice: **Support item**, **From**, **To**, **Measured in** (**Hours** or **Quantity**), **Unit price**, **Location** and **GST**.
4. Lower the **Unit price** of any line whose hint under it says the line is over the price limit.
5. To claim a support the invoice's lines don't show, click **Add line** and fill it in.
6. Check that the total under the lines is not more than the invoice total.
7. Click **Draft claim lines**.

### What you see after
- "{n} claim line{s} drafted" — the dialog closes and the lines are saved as drafts.
- The card stays in **Ready for Claim** with the tag "Draft · {n} line{s}", and its button becomes **Export in queue**, which opens the Submission queue.
- The lines are listed in **Submission queue** under **Validated — ready for the next NDIA upload**, ready to export.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only your firm's owners and admins can claim." | Your login isn't an owner or admin of an active plan-management firm. | Ask an owner or admin of your firm to draft the claim. |
| "Approve the invoice before claiming it." | The invoice hasn't been approved. | Click **Approve** on its card on the Claims board first. |
| "This participant isn't currently engaged with your firm for plan management." | Your firm's plan-management engagement with the participant isn't active. | You can't claim for them here. Contact Protector & Care if the engagement should still be active. |
| "This invoice already has a live claim." | Lines for this invoice are already drafted, exported or paid. | Find them in **Submission queue**. Withdraw the drafts first if you need to draft them again. |
| "Line for {item} is over the NDIS price limit (${limit})." | The line's unit price is above the price limit for that support item, location and delivery date. | Lower the **Unit price** to the limit or below, or check the **Location** and **From** date. |
| "Lines total ${total}, more than the invoice (${invoice})." | Together the lines claim more than the invoice total. | Reduce the hours, quantity or price, or remove a line. |
| "{item} isn't in the NDIS support catalogue for that date." | The support item number isn't in the NDIS catalogue on the line's **From** date. | Check the number against the invoice, and the delivery date. |
| "Each line needs either hours or a quantity, not both." | A line has both hours and a quantity, or neither. | Choose **Hours** or **Quantity** in **Measured in** and enter one number. |
| "This provider is a PRTCAS subcontractor — it must bill through PRTCAS, so this invoice can't be approved, paid or claimed. Send it back." | The invoice came straight from a PRTCAS subcontractor, which must bill through PRTCAS. | Don't claim it. Send it back so the subcontractor bills PRTCAS, and PRTCAS invoices your firm. |
| "Couldn't load the invoice's lines ({error}) — enter them below." | The invoice's own lines couldn't be read, so the dialog starts with one empty line. | Enter the lines yourself, or close the dialog and try again. |

### Rules behind it
- Only an owner or admin of an active plan-management firm can draft a claim. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"AND b.entity_type = 'plan_management' AND b.status = 'active'"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"IF NOT public._is_pm_admin(r.entity_id, v_uid) THEN RAISE EXCEPTION 'not_authorised'"`
- The invoice must be approved, and the participant's plan-management engagement with your firm must be active. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"IF r.decision <> 'approved' THEN RAISE EXCEPTION 'invoice_not_approved'"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"AND pe.service_kind = 'pm' AND pe.status = 'active'"`
- An invoice has one live set of claim lines. It can be claimed again only once every earlier line was rejected or closed. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"One live claim set per invoice; re-claiming is allowed once every earlier line was rejected or cancelled."`
- Each support item must be in the NDIS catalogue on the line's From date, and its unit price must not be above the price limit for that item, location and date. An item with no price limit (quotable) passes the limit check. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"RAISE EXCEPTION 'unknown_support_item:%', v_item;"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"IF v_cap IS NOT NULL AND v_unit > v_cap THEN RAISE EXCEPTION 'over_price_cap:%:%', v_item, v_cap;"`
- The price limit hint in the dialog is advice only; the server checks the limit again when you draft. — *Source:* `src/hooks/use-pm-ndia.ts` · `"advisory; the server enforces."`
- A line's total is its hours or quantity times the unit price, rounded to the cent, and all lines together may not be more than the invoice total (a 1-cent allowance). — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"v_line_total := round(coalesce(v_qty, v_hours) * v_unit, 2);"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"IF v_sum > coalesce(v_inv.total, 0) + 0.01 THEN RAISE EXCEPTION 'claims_exceed_invoice:%:%'"`
- The dialog starts from the invoice's own lines: hourly lines (unit H) are claimed in hours and the rest by quantity, and a line the provider charged GST on starts as P1, every other line as P2. — *Source:* `src/lib/pm-intake-lines.ts` · `"const hourly = (l.unit ?? "").toUpperCase() === "H";"` ; `src/lib/pm-intake-lines.ts` · `"gst_code: Number(l.tax_rate ?? 0) > 0 ? "P1" : "P2""`
- **Draft claim lines** stays greyed out until every line has a support item, a From date, a unit price above zero and either hours or a quantity, and the lines don't add up to more than the invoice. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"disabled={!ready || !complete || sum > limit + 0.01 || draft.isPending}"`
- Each line's claim reference is the invoice number, a dash and a running number. If another invoice of your firm already claims under the same number, a 6-character tag from the invoice is added so the reference stays unique. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"v_ref_base := left(v_ref_base, 33) || '-' || upper(left(replace(_invoice_id::text, '-', ''), 6));"`
- An invoice that came straight from a PRTCAS subcontractor can't be claimed. — *Source:* `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` · `"CREATE TRIGGER pm_claim_subcontractor_redirect BEFORE INSERT ON public.pm_ndia_claims"`

### Related
- Guide `pm-approve-invoice` (approve the invoice first)
- [Export a bulk claim batch for myplace](#export-a-bulk-claim-batch-for-myplace)
- [Withdraw a draft claim line](#withdraw-a-draft-claim-line)

### Help guide
```help-guide
id: pm-draft-ndia-claim
version: 1
keywords: [draft claim, claim ndia, ndia claim, claim lines, support item, price limit, ready for claim]
personas: [plan_manager]
entitySection: claims
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=claims
```

## Export a bulk claim batch for myplace

### What it's for
Put your drafted claim lines into one NDIA bulk payment request file, then upload that file in the myplace
provider portal yourself. ProtectorCare makes the file but doesn't send it to the NDIA.

### Who can do this
- Owners and admins of an active plan-management firm. The Submission queue is shown only to them, and the
  server refuses an export from anyone else.

### Before you start
- Your firm's **NDIS registration ID** is on record. You can see it under **Organisation**.
- Every participant on the lines has an NDIS number on record.
- You can sign in to the myplace provider portal for your firm.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, working in the firm workspace | Left rail → **Submission queue**. On a phone, choose **Submission queue** from the section list at the top of the page. |
| Owner or admin of a firm with its own organisation workspace | Sidebar → **Plan management** → **Submission queue** |
| On the Claims board | Click **Export in queue** on a card in **Ready for Claim**. |

Page: `/entity?s=submissions`

### Steps
1. Open **Submission queue**. `→ /entity?s=submissions`
2. In the table under **Validated — ready for the next NDIA upload**, untick any line you don't want in this upload. Every draft starts ticked.
3. Click **Export**. The button shows how many lines are ticked and their total.
4. Save the CSV file your browser downloads. It is named after the batch number.
5. Sign in to the myplace provider portal and upload the file as a bulk payment request.

### What you see after
- "{batch} exported — upload the file in the myplace provider portal, then import the results here" — the lines leave the drafts table and a batch card appears: "Exported {date} · awaiting NDIA results", tagged **Awaiting results**.
- If myplace refuses the file, click **Retry — download again** on the batch card and upload the new file.
- On the Claims board, once all of an invoice's draft lines are exported, its card moves to **Pending Payment** with the tag "Claimed {date}".
- ProtectorCare marks the lines as exported as soon as the file is made. It can't tell whether you uploaded the file, so the lines wait for results until you import them.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Add your firm's NDIS registration number under Organisation before exporting." | Your firm has no NDIS registration ID on record. | The **NDIS registration ID** on **Organisation** is read-only, so contact Protector & Care to have it recorded (GAP-061). |
| "A participant on these lines has no NDIS number on record." | At least one ticked line is for a participant whose NDIS number isn't recorded, and the NDIA file needs it. | Untick that participant's lines and export the rest. Ask Protector & Care to add the participant's NDIS number. |
| "Some lines are no longer drafts — refresh and try again." | A ticked line was exported or withdrawn since the page loaded. | Refresh the page, check the ticks and click **Export** again. |
| "Only your firm's owners and admins can claim." | Your login isn't an owner or admin of an active plan-management firm. | Ask an owner or admin of your firm to export. |
| "Nothing was exported" | No lines came back to put in the file. | Refresh the page and try again. |

### Rules behind it
- Only an owner or admin of an active plan-management firm can export, and only when the firm's NDIS registration ID is on record. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"IF NOT public._is_pm_admin(_entity_id, v_uid) THEN RAISE EXCEPTION 'not_authorised'"` ; `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"IF v_reg IS NULL THEN RAISE EXCEPTION 'registration_number_missing'"`
- Every ticked line must still be one of your firm's drafts, and every participant on them needs an NDIS number on record. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"RAISE EXCEPTION 'claims_not_exportable'"` ; `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"p.ndis_number_enc IS NULL) THEN"`
- The batch number is `PMC-`, the date in Sydney time and a running number for your firm. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"v_num := 'PMC-' || to_char(now() AT TIME ZONE 'Australia/Sydney', 'YYYYMMDD')"`
- The lines are marked exported, in that batch, the moment the file is made. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"UPDATE public.pm_ndia_claims SET status = 'exported', batch_id = v_batch WHERE id = ANY(_claim_ids);"`
- The file holds participants' full NDIS numbers, so every export is written to the audit log. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"'ndis_numbers_decrypted', true"`
- The file's columns follow the NDIA bulk payment request template, and hours are written as hours and minutes. — *Source:* `src/lib/ndis-bulk-claim.ts` · `"export const NDIA_BULK_COLUMNS = ["` ; `src/lib/ndis-bulk-claim.ts` · `"NDIA wants HHH:MM, not a decimal"`
- Every draft is ticked until you untick it. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"Every draft is selected until the user narrows it."`

### Not available
> A firm approved without an NDIS registration ID can't add one itself: the export message says to add it under **Organisation**, but **NDIS registration ID** there is read-only. Contact Protector & Care to have it recorded. (GAP-061)

### Related
- [Download a batch again to retry the upload](#download-a-batch-again-to-retry-the-upload)
- [Import NDIA payment results](#import-ndia-payment-results)
- [Withdraw a draft claim line](#withdraw-a-draft-claim-line)

### Help guide
```help-guide
id: pm-export-bulk-claim
version: 1
keywords: [export claim, export, bulk claim, bulk payment request, myplace, csv, batch, submission queue, upload claim, submit claim, retry, download again]
personas: [plan_manager]
entitySection: submissions
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=submissions
lead: ProtectorCare doesn't send claims to the NDIA. You export the file here and upload it in myplace yourself.
```

## Withdraw a draft claim line

### What it's for
Take a drafted line out of the Submission queue so it is never sent to the NDIA. Once every line of an
invoice is withdrawn, the invoice can be claimed again with new lines.

### Who can do this
- Owners and admins of an active plan-management firm.

### Before you start
- The line is still a draft. Exported lines can't be withdrawn; they wait for their NDIA result.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, working in the firm workspace | Left rail → **Submission queue**. On a phone, choose **Submission queue** from the section list at the top of the page. |
| Owner or admin of a firm with its own organisation workspace | Sidebar → **Plan management** → **Submission queue** |

Page: `/entity?s=submissions`

### Steps
1. Open **Submission queue**. `→ /entity?s=submissions`
2. In the drafts table, click **Withdraw** on the line.
3. Type why in **Reason**.
4. Click **Close line**.

### What you see after
- "Line closed" — the line leaves the queue. It stays on record as closed, with your reason.
- When no live lines are left on the invoice, its card goes back to **Ready for Claim** with **Draft claim**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only drafts and rejected lines can be closed." | The line was exported or closed since the page loaded. | Refresh the page. An exported line waits for its NDIA result. |
| "Only your firm's owners and admins can claim." | Your login isn't an owner or admin of an active plan-management firm. | Ask an owner or admin of your firm. |

### Rules behind it
- Only a draft or a rejected line can be closed. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"IF c.status NOT IN ('draft','rejected') THEN RAISE EXCEPTION 'not_cancellable'"`
- A reason is required: **Close line** stays greyed out until you type one, and the server refuses a blank reason. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"disabled={!reason.trim() || cancel.isPending}"` ; `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'reason_required'"`
- Every change to a claim line's status is recorded in its history. — *Source:* `supabase/migrations/20260925110000_pm_ndia_claiming.sql` · `"Status history is written by trigger so no path can move a claim silently."`

### Related
- [Draft an NDIA claim from an approved invoice](#draft-an-ndia-claim-from-an-approved-invoice)
- [Export a bulk claim batch for myplace](#export-a-bulk-claim-batch-for-myplace)

## Download a batch again to retry the upload

### What it's for
Get a new file for the lines of an exported batch that are still waiting for an NDIA result, so you can
upload it in myplace again. Use it when myplace refused the upload or you lost the file.

### Who can do this
- Owners and admins of an active plan-management firm.

### Before you start
- The batch card shows **Awaiting results** or **Partial**: some of its lines have no NDIA result yet.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, working in the firm workspace | Left rail → **Submission queue**. On a phone, choose **Submission queue** from the section list at the top of the page. |
| Owner or admin of a firm with its own organisation workspace | Sidebar → **Plan management** → **Submission queue** |

Page: `/entity?s=submissions`

### Steps
1. Open **Submission queue**. `→ /entity?s=submissions`
2. Find the batch's card. Its heading starts with the batch number.
3. Click **Retry — download again**.
4. Upload the downloaded file in the myplace provider portal.

### What you see after
- "{batch}: {n} line{s} downloaded again — upload the file in the myplace provider portal" — the file is named after the batch number, with `-retry` on the end.
- The file holds only the lines still waiting for a result. Lines already paid or rejected are left out, so they aren't claimed twice.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Every line in this batch already has an NDIA result — there is nothing to re-send." | Results for every line of the batch have been imported. | Nothing to upload. Check paid lines on the Claims board and rejected lines under **Rejections**. |
| "That batch isn't in your firm's records." | The batch number doesn't belong to your firm. | Refresh the page and use the button on the batch's own card. |
| "Add your firm's NDIS registration number under Organisation before exporting." | Your firm has no NDIS registration ID on record. | Contact Protector & Care to have it recorded (GAP-061). |

### Rules behind it
- Only lines still waiting for a result go into the file. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"where c.batch_id = v_batch and c.status = 'exported'"`
- The button appears only on a batch that still has lines waiting for a result. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"actions={canAct && b.awaiting > 0 ? ("`
- Every download is written to the audit log, because the file holds full NDIS numbers. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"'pm_ndia_claim_reexport'"`
- The file is named after the batch with `-retry` added. — *Source:* `src/hooks/use-pm-design.ts` · `"${batchNumber}-retry.csv"`

### Related
- [Export a bulk claim batch for myplace](#export-a-bulk-claim-batch-for-myplace)
- [Import NDIA payment results](#import-ndia-payment-results)

## Import NDIA payment results

### What it's for
Record what the NDIA paid or rejected by importing the payment results file you downloaded from myplace.
Paid lines move on to provider payment, rejected lines go to Rejections, and results that match none of
your claims are listed under Remittance.

### Who can do this
- Owners and admins of an active plan-management firm.

### Before you start
- You've downloaded the NDIA's payment results file for your upload from myplace, as a CSV file.
- The file has a claim reference column: each row is matched to your lines on its claim reference.
- Choose the results file, not the file you exported. A row with no status and no reject code is recorded as paid in full (NEW-plan-manager-41).

### Where
| You are | How to get there |
|---|---|
| Owner or admin, working in the firm workspace | Left rail → **Submission queue**. On a phone, choose **Submission queue** from the section list at the top of the page. |
| Owner or admin of a firm with its own organisation workspace | Sidebar → **Plan management** → **Submission queue** |

Page: `/entity?s=submissions`

### Steps
1. Open **Submission queue**. `→ /entity?s=submissions`
2. Click **Import NDIA results**.
3. Choose the payment results CSV file.

### What you see after
- "{n} line{s} updated" — each matched line is now paid, partly paid or rejected. The message adds "· {n} already recorded" for lines that already had a result, and "· {n} reference{s} not matched ({references}) — listed under Remittance to investigate" for references that match none of your waiting lines.
- On the Claims board, an invoice the NDIA has paid shows the tag **NDIA paid — pay provider** in **Pending Payment** until you pay the provider. Rejected lines appear under **Rejections**.
- References that match no waiting line are kept under **Remittance**, tagged **Unmatched**, for you to investigate.
- For each rejected line, your firm's owners and admins get the notification "NDIA claim rejected", which opens **Rejections**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No claim references found in that file" | No row in the file has a claim reference: there is no column called ClaimReference, Claim Ref or Reference, or the file is empty. | Check that you chose the NDIA's payment results CSV file. |
| "Only your firm's owners and admins can claim." | Your login isn't an owner or admin of an active plan-management firm. | Ask an owner or admin of your firm to import the results. |

### Rules behind it
- Each row is matched on a column called ClaimReference, ClaimRef or Reference (spaces and capitals don't matter). Rows without a claim reference are skipped. — *Source:* `src/lib/ndis-bulk-claim.ts` · `"pick(r, ["claimreference", "claimref", "reference"])"`
- A row with a reject code, or a status that says rejected, error, failed or declined, is recorded as rejected; a status containing "part" as partly paid; anything else as paid. — *Source:* `src/lib/ndis-bulk-claim.ts` · `"if (rejectCode || /reject|error|fail|declin/.test(statusRaw)) paymentStatus = "rejected";"` ; `src/lib/ndis-bulk-claim.ts` · `"else paymentStatus = "paid";"`
- Only your firm's lines that are waiting for a result are updated. A line that already has a result is not changed by a later import; it is counted as already recorded. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"where entity_id = _entity_id and claim_reference = o->>'claim_reference' and status = 'exported'"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"x.status in ('paid','partial','rejected','cancelled')) then"`
- The amount recorded as paid is never below zero or above the amount claimed. When the row gives no amount, the full claimed amount is recorded. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"least(greatest(coalesce(nullif(o->>'amount','')::numeric, total), 0), total)"`
- A reference that matches none of your lines is kept once for investigation, so importing the same file twice doesn't list it twice. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"insert into public.pm_ndia_remittance_exceptions"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"Kept once: re-importing the same file neither stacks duplicates"`
- Only owners and admins of an active plan-management firm can import. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;"`
- When a line becomes rejected, your firm's owners and admins are notified, with a link to Rejections. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"perform public._notify_entity_members(new.entity_id, 'NDIA claim rejected',"` ; `supabase/migrations/20260926120000_pm_workspace.sql` · `"'warning', '/entity?s=rejections', true);"`

### Not available
> ProtectorCare doesn't check that the file you import is an NDIA payment results file. Every row with no
> status and no reject code is recorded as paid in full, so importing the bulk claim file you exported marks
> all of its lines as paid, and a later import can't correct them. If that happens, contact Protector & Care
> before you pay any provider. (NEW-plan-manager-41)

### Related
- Guide `pm-investigate-remittance` (results that match no claim)
- Guide `pm-pay-providers` (pay the provider once the NDIA has paid)
- [Fix an NDIA rejection](#fix-an-ndia-rejection)

### Help guide
```help-guide
id: pm-import-ndia-results
version: 1
keywords: [import results, ndia results, payment results, results file, import, paid, ndia paid]
personas: [plan_manager]
entitySection: submissions
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=submissions
```

## Fix an NDIA rejection

### What it's for
Work through each line the NDIA rejected: void a duplicate, alert the coordinator, fix the service booking,
or correct the claim and draft it again. The button on each row depends on why the NDIA rejected the line.

### Who can do this
- Owners and admins of an active plan-management firm. The Rejections section is shown only to them.

### Before you start
- The NDIA's results are imported, and the line is listed under **Rejections**.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, working in the firm workspace | Left rail → **Rejections**. On a phone, choose **Rejections** from the section list at the top of the page. |
| Owner or admin of a firm with its own organisation workspace | Sidebar → **Plan management** → **Rejections** |
| On the Claims board | Click **Fix & re-claim** or **Open rejection** on a card in **Exceptions**. |

Page: `/entity?s=rejections`

### Steps
1. Open **Rejections**. `→ /entity?s=rejections`
2. Find the line and read its **Code**, **Meaning** and **Fix**.
3. If the NDIA says the line duplicates a claim already paid, click **Void**.
4. If the plan or funding period has run out of funds, click **Alert coordinator**. The line stays in the list afterwards: its row has no other button.
5. If there is no service booking, click **Open myplace** and create or extend the booking there. The line stays in the list: its row has no other button.
6. For any other reason, click **Fix & re-claim**.
7. Correct the lines in **Claim from the NDIA**, then click **Draft claim lines**.
8. If the row shows **Close** instead, click it, type a **Reason** and click **Close line**.

### What you see after
- After **Void** or **Close**: "Line closed" — the line leaves the open rejections. If no live lines are left on the invoice, its card goes back to **Ready for Claim**: don't draft a voided duplicate again (NEW-plan-manager-43).
- After **Alert coordinator**: "Coordinator alerted — they can raise a budget reallocation or plan review" — members of each support-coordination firm engaged with the participant get the notification "Plan funds: claim rejected", and the button becomes **Coordinator alerted ✓**.
- After **Fix & re-claim**: "{n} claim line{s} drafted" — the new lines wait in **Submission queue** for your next export, and the rejected line leaves the open rejections.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This participant has no support coordinator on the platform to alert." | No support-coordination firm is actively engaged with the participant on ProtectorCare. | Contact the participant or their support coordinator yourself. |
| "Only rejected lines can be raised with the coordinator." | The line is no longer rejected. | Refresh the page. |
| "Only drafts and rejected lines can be closed." | The line was closed or claimed again since the page loaded. | Refresh the page. |
| "This invoice already has a live claim." | Other lines of the invoice are still drafted, exported or paid, so it can't be claimed again yet. | Wait until every line of the invoice is rejected or closed. |
| "Only your firm's owners and admins can claim." | Your login isn't an owner or admin of an active plan-management firm. | Ask an owner or admin of your firm. |

### Rules behind it
- The button on each row comes from the NDIA's reject code and reason, matched against known wording (for example "duplicate", "insufficient funds" or "service booking"). — *Source:* `src/lib/claim-rejection-map.ts` · `"Classification is PATTERN-based on the NDIA reason text"` ; `src/components/entities/pm/PmNdiaSections.tsx` · `"if (cause.key === "duplicate_claim") {"`
- **Void** closes the line with the reason "Duplicate claim — the original line is already paid". — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"Duplicate claim — the original line is already paid"`
- **Alert coordinator** sends an in-app notification to the members of every support-coordination firm actively engaged with the participant, linking to their Plan & budgets. It is refused when there is none. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"pe.service_kind = 'sc' and pe.status = 'active'"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"if v_n = 0 then raise exception 'no_coordinator'; end if;"`
- The alert is recorded in the line's history, so the button stays as **Coordinator alerted ✓**. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"jsonb_build_object('coordinator_alerted', v_n)"`
- **Open myplace** opens the PRODA sign-in page in a new tab. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"const MYPLACE_URL = "https://proda.humanservices.gov.au/";"`
- A row offers **Fix & re-claim** only when every line of the invoice is rejected or closed; otherwise it offers **Close**. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"if (review && claimable.has(c.invoice_id)) return"` ; `src/components/entities/pm/PmNdiaSections.tsx` · `"Re-claiming opens once every line of the invoice is rejected or closed"`
- Rows for a no-funds or missing-booking rejection show only **Alert coordinator** or **Open myplace**. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"if (cause.key === "no_funds") {"` ; `src/components/entities/pm/PmNdiaSections.tsx` · `"if (cause.key === "service_booking_missing") {"`
- Once the invoice is claimed again, the rejected line leaves the open rejections but keeps its status as history. — *Source:* `src/lib/pm-ndia.ts` · `"the rejected line keeps its status as history"`

### Not available
> A no-funds or missing-booking rejection has no **Close** or **Fix & re-claim** button on its row, so the
> line stays in the open rejections for good, even after you alert the coordinator or fix the booking, and
> that invoice can't be claimed again here. Contact Protector & Care if it needs to be claimed again.
> (NEW-plan-manager-42)

### Related
- [Draft an NDIA claim from an approved invoice](#draft-an-ndia-claim-from-an-approved-invoice)
- [Import NDIA payment results](#import-ndia-payment-results)

### Help guide
```help-guide
id: pm-fix-rejection
version: 1
keywords: [rejection, rejected claim, error code, re-claim, reclaim, void, alert coordinator, insufficient funds, service booking, duplicate claim]
personas: [plan_manager]
entitySection: rejections
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=rejections
```
