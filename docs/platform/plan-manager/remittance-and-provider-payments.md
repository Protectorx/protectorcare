---
title: Remittance and provider payments
personas: [plan_manager]
roles: []
modules: []
routes: [/entity?s=remittance]
sources:
  - src/components/entities/pm/PmNdiaSections.tsx
  - src/components/entities/PmPaymentRunPanel.tsx
  - src/components/entities/pm/PmRemittanceAdvice.tsx
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/AppSidebar.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/entities/pm/PmClaimsBoard.tsx
  - src/lib/pm-claims-board.ts
  - src/hooks/use-pm-design.ts
  - src/hooks/use-pm-gaps.ts
  - src/hooks/use-pm-ndia.ts
  - supabase/migrations/20260806101000_pm_payment_runs.sql
  - supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql
  - supabase/migrations/20260925120000_pm_subcontractor_redirect.sql
  - supabase/migrations/20260928110000_pm_design.sql
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20260930010000_pm_gaps.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
covers: [PM-11, PM-12]
gaps: [NEW-plan-manager-34, NEW-plan-manager-51, NEW-plan-manager-52, NEW-plan-manager-53, NEW-plan-manager-54, NEW-plan-manager-55, NEW-plan-manager-56, NEW-plan-manager-57]
status: current
last_verified: 444becf
---

# Remittance and provider payments

The **Remittance** section is where the money side of plan management comes together. Its top table
lists the claim lines the NDIA has paid, next to each line's invoice, so you can see what was paid in
full, what was paid short and which providers you have already paid. Lines in an NDIA results file
that matched none of your claims are listed there too, for you to investigate. Under **Provider
payments** you pay providers: you group approved invoices into a payment run, transfer the money from
your own bank, then record the transfer reference. ProtectorCare does not send any money and does not
make a bank file. It records what you paid, charges it to the participant's budget, and gives you a
remittance advice to send to each provider. NDIA results get into ProtectorCare only when you import
the results file under **Submission queue**. Nothing arrives from the NDIA by itself.

## Check NDIA payments against your claims

### What it's for
See which claim lines the NDIA has paid, whether each was paid in full or short, and which providers still need paying.
Use it after you import an NDIA results file.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. Only they see the **Remittance**
  section.
- Other members of the firm don't see the section.

### Before you start
- Import the NDIA results file under **Submission queue**. Until you do, this table is empty.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Remittance** (listed under **Plan management** when your firm also does support coordination). On a phone, pick **Remittance** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Remittance** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=remittance`

### Steps
1. Open **Remittance**. `→ /entity?s=remittance`
2. In the table, find the line in the **Remittance line** column (your claim batch number, the result date and the claim reference) and its invoice in the **Claim** column.
3. Read the **Match** column: **Matched** means the NDIA paid the full claim, **Short** shows how much less it paid, and **Provider paid** means you have already paid the provider for that invoice.
4. For a line whose provider isn't paid yet, click **Pay provider** to tick that invoice in the payment run under **Provider payments**.

### What you see after
- "Ticked in the provider payment run below — create the run to pay it" — the page scrolls down to **Provider payments**, with the invoice ticked in **Ready to pay**. Nothing is paid until you create the run and mark it paid (see [Pay providers with a payment run](#pay-providers-with-a-payment-run)).
- Once the invoice is in a payment run that isn't paid yet, the line shows the run's number where **Pay provider** was.
- Once that run is marked paid, the line shows **Provider paid** and a **Receipt** button.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No NDIA payments recorded yet. Import results under Submission queue." | No NDIA results have been imported for your firm, and there are no unmatched lines. | Import the NDIA results file under **Submission queue**, then come back. |
| "PRTCAS subcontractor — must bill through PRTCAS" | The invoice came straight from a PRTCAS subcontractor. You can't pay it here, because the subcontractor must bill PRTCAS and PRTCAS bills you. | Don't pay the subcontractor. Pay PRTCAS when its invoice for the same supports reaches you. |

### Rules behind it
- The table lists the claim lines the NDIA paid in full or in part. Rejected lines are handled under Rejections, not here. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"(claims.data ?? []).filter((c) => c.status === "paid" || c.status === "partial")"`
- A line is short when the NDIA paid less than the claimed amount. The tag shows the difference. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"const short = Number(c.payment_amount ?? 0) < Number(c.total) - 0.005;"`
- An amount in the results file is never recorded as more than the claim or less than zero. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"else least(greatest(coalesce(nullif(o->>'amount','')::numeric, total), 0), total) end"`
- **Provider paid** wins over the other tags: once you have paid the provider, a short line shows **Provider paid**, not **Short**. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"{providerPaid ? <Tag tone="neutral">Provider paid</Tag>"`
- A payment run pays the provider the invoice total, whatever the NDIA paid on the claim. A short payment has no follow-up in ProtectorCare (NEW-plan-manager-56). — *Source:* `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"v_rec.pname, v_rec.pabn, v_rec.invoice_number, v_rec.total, v_bucket_id);"`
- For supports a PRTCAS subcontractor delivered, you pay PRTCAS, which pays the subcontractor. Independent providers are paid in full. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"For supports delivered by a PRTCAS subcontractor you pay PRTCAS, which keeps its fee and pays the subcontractor; independent providers are paid in full."`
- **Pay provider** on a **Claims board** card only opens this section. It doesn't tick the invoice. The **Pay provider** button on a line in this table does. — *Source:* `src/components/entities/pm/PmClaimsBoard.tsx` · `"onClick={() => onGo("remittance")}>Pay provider"` ; `src/components/entities/pm/PmNdiaSections.tsx` · `"onClick={() => pay(c.invoice_id)}>Pay provider"`
- Only owners and admins of an active plan-management firm see the section. — *Source:* `src/lib/entity-sections.ts` · `"description: "NDIA remittance matched to claims and provider payments.", when: (c) => c.pmAdmin"` ; `src/pages/EntityPortal.tsx` · `"e.entity_type === "plan_management" && e.status === "active" && ["owner", "admin"].includes(e.member_role)"`

### Not available
> **Pay provider** is offered on a **Short** line too, but a payment run always pays the provider the
> full invoice total, and charges that total to the budget chosen in **Charge to**, whatever the NDIA paid.
> ProtectorCare has no follow-up for a short payment, and the **Short** tag is replaced by
> **Provider paid** once the provider is paid. Sort out a short payment with the provider before you put
> that invoice in a run. (NEW-plan-manager-56)

### Related
- Guide `pm-import-ndia-results` (import the NDIA results that fill this table)
- [Investigate an unmatched remittance line](#investigate-an-unmatched-remittance-line)
- [Pay providers with a payment run](#pay-providers-with-a-payment-run)

## Investigate an unmatched remittance line

### What it's for
Record what you found about a line in an NDIA results file that matched none of your claims.
The note stays with the line, so anyone checking your remittance later can see how it was explained.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. Only they see the **Remittance**
  section, and the server makes the same check before it saves the note.

### Before you start
- Unmatched lines appear after you import an NDIA results file under **Submission queue**. When a reference in the file matches none of your claims, the import message says it is listed under Remittance to investigate.
- Look the line up in myplace or your bank records first, so you can say what it was.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Remittance** (listed under **Plan management** when your firm also does support coordination). On a phone, pick **Remittance** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Remittance** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=remittance`

### Steps
1. Open **Remittance**. `→ /entity?s=remittance`
2. Find the line tagged **Unmatched**. Its **Remittance line** column starts with **NDIA results file**, and its **Claim** column says **Unreferenced line — matches no claim**.
3. Click **Investigate**.
4. Read the reference, amount and status at the top of the **Unmatched remittance line** box.
5. Type what you found in **What you found**.
6. Click **Mark resolved**.

### What you see after
- "Resolved — your note is kept with the remittance line" — the line is tagged **Resolved**, and your note replaces **Unreferenced line — matches no claim** in the **Claim** column.
- Resolved lines stay in the table for 30 days after they are resolved, then drop off the list. The note is still kept.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `not_found` | The line was resolved in the meantime, probably by another owner or admin, or it no longer exists. The raw code is what ProtectorCare shows (NEW-plan-manager-51). | Refresh the page and read the note on the line. |
| "Only your firm's owners and admins can claim." | You are no longer an owner or admin of the firm, or the firm is no longer active. The message talks about claiming, but it is the same check (NEW-plan-manager-34). | Ask an owner of your firm to check your role, or to resolve the line. |

### Rules behind it
- **Mark resolved** stays greyed out until you type something in **What you found**. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"disabled={!note.trim() || resolve.isPending}"`
- Resolving saves your note, the time and who you are. It changes no claim, invoice or payment. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"update public.pm_ndia_remittance_exceptions set resolved_at = now(), resolved_by = v_uid, resolution = left(btrim(_resolution), 2000)"`
- The note is kept to its first 2,000 characters. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"resolution = left(btrim(_resolution), 2000)"`
- A results line counts as unmatched only when its reference matches none of your exported claims, and no claim already has a result for it. A line repeated from an earlier file is not raised again. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"file that repeats earlier lines) is not a mystery payment"`
- Importing the same file again doesn't add the line twice, and doesn't reopen a line already resolved. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"Kept once: re-importing the same file neither stacks duplicates nor re-opens a line already"`
- Resolved lines are listed for 30 days. Open lines are listed first. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"(x.resolved_at is null or x.resolved_at > now() - interval '30 days')"`
- Only owners and admins of an active plan-management firm can resolve a line. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"if not public._is_pm_admin(v_entity, v_uid) then raise exception 'not_authorised'; end if;"`

### Related
- [Check NDIA payments against your claims](#check-ndia-payments-against-your-claims)
- Guide `pm-import-ndia-results`

### Help guide
```help-guide
id: pm-investigate-remittance
version: 1
keywords: [unmatched, remittance, reconcile, unmatched line, investigate, ndia results, no claim, unreferenced]
personas: [plan_manager]
entitySection: remittance
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=remittance
```

## Pay providers with a payment run

### What it's for
Pay approved provider invoices together, record the bank transfer, and charge each invoice to the participant's budget.
ProtectorCare doesn't send the money. You make the transfer from your own bank, then record it here.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. Only they see the **Remittance**
  section, and the server checks that you are an owner or admin of the firm before it creates, pays
  or cancels a run.

### Before you start
- Approve the invoices first on the **Claims board**. Only approved invoices that aren't paid and aren't in another open run are listed under **Ready to pay**.
- **Ready to pay** doesn't wait for the NDIA result. An approved invoice is listed as soon as it is approved.
- Have access to your bank, because you make the transfer outside ProtectorCare.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Remittance** (listed under **Plan management** when your firm also does support coordination), then scroll to **Provider payments**. On a phone, pick **Remittance** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Remittance**, then scroll to **Provider payments** |
| From the Claims board | Click **Pay provider** on a card in **Pending Payment**. It opens **Remittance**. |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=remittance`

### Steps
1. Open **Remittance** and scroll down to **Provider payments**. `→ /entity?s=remittance`
2. Under **Ready to pay**, tick each invoice you want to pay.
3. For each ticked invoice, choose the participant's budget category in **Charge to**.
4. Check the count and total under the list, then click **Create payment run**.
5. In your own bank, transfer the run's total to the providers, and note the transfer reference.
6. Under **Payment runs**, find the run marked **Awaiting payment** and click **Mark paid**.
7. In **Record the payment**, type the reference in **Bank transfer reference**.
8. Click **Confirm paid**.

### What you see after
- "Payment run {number} created with {invoices}" — the run appears under **Payment runs** as **Awaiting payment**, and its invoices leave **Ready to pay**. The amounts are set aside (committed) on the participants' budgets.
- "{invoices} marked paid" — after **Confirm paid**, the run shows **Paid** with the date and your reference. Each invoice is marked paid, and its amount moves from committed to spent on the participant's budget.
- Providers whose invoices were raised in ProtectorCare get a notification in ProtectorCare, "Plan manager paid your invoices", with the transfer reference. Providers whose invoices came in through your invoice intake aren't told, so send them the remittance advice (see [Download a payment run's remittance advice](#download-a-payment-runs-remittance-advice)).
- When some invoices had no budget category, either message ends with "{count} not charged to a budget".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing waiting to be paid. Invoices appear here once you have approved them in the review queue." | No approved invoice is waiting. Each one is already paid or in an open run. The review queue it mentions is the **Claims board** (NEW-plan-manager-52). | Approve invoices on the **Claims board** first. |
| "{count} will be paid without being charged to a budget" | Some ticked invoices have nothing chosen in **Charge to**. They will be paid, but not charged to any participant's plan. | Choose a category in **Charge to** for each one, unless you mean to leave it out of the plan. |
| "Couldn’t load budgets" | The participant's budget categories couldn't be read, so **Charge to** can't be filled in. | Refresh the page and tick the invoice again. |
| "Invoice {number} is already in an open payment run" | Another run that isn't paid yet already holds this invoice, perhaps one another admin just created. Nothing was created. | Refresh the page. The invoice is under **Payment runs**. |
| "Invoice {number} has not been approved (currently {decision})" | The invoice's decision changed after the list loaded. Nothing was created. | Refresh the page and check the invoice on the **Claims board**. |
| "Invoice {number} is already marked paid" | The invoice was paid in the meantime. Nothing was created. | Refresh the page and leave it out. |
| `payee_restricted` | Protector & Care has restricted payments to this provider's ABN. Nothing was created (NEW-plan-manager-51). | Untick the invoice and create the run without it. Contact Protector & Care about the restriction. |
| `subcontractor_must_bill_via_prtcas` | The invoice came straight from a PRTCAS subcontractor, which must bill PRTCAS instead. **Ready to pay** still lists such an invoice. Nothing was created (NEW-plan-manager-51, NEW-plan-manager-55). | Untick it, then click **Send back — bill via PRTCAS** on its **Claims board** card. |
| "Payment run {number} was already marked paid on {date}" | Someone recorded this run's payment already. | Refresh the page. Don't transfer the money again. |
| "Payment run {number} was cancelled" | The run was cancelled before you confirmed it. Its invoices are back in **Ready to pay**. | If you already made the transfer, put those invoices in a new run and mark it paid with the same reference. |
| "Not an administrator of this plan management entity" | You are no longer an owner or admin of the firm. | Ask an owner of your firm to check your role. |

### Rules behind it
- **Ready to pay** lists approved invoices that aren't marked paid and aren't in a run that is still open. It doesn't wait for the NDIA result. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"and i.status <> 'paid'::invoice_status"`
- When the participant has exactly one current budget category, it is chosen for you in **Charge to**. With two or more, you choose, because charging the wrong category would leave their remaining balance wrong. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"(select case when count(*) = 1 then min(b.id::text)::uuid end"`
- An invoice left without a budget category is still paid, but isn't charged to the participant's plan. — *Source:* `src/components/entities/PmPaymentRunPanel.tsx` · `"paid — it just isn't charged to the plan"`
- Once a category is chosen in **Charge to**, it can't be set back to none: the list has no empty choice, and unticking the invoice keeps the choice (NEW-plan-manager-57). — *Source:* `src/components/entities/PmPaymentRunPanel.tsx` · `"placeholder="Not charged to a budget""`
- The category you choose must belong to the participant on that invoice. — *Source:* `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"raise exception 'Selected budget category does not belong to the participant on invoice %',"`
- Creating a run sets each charged amount aside as committed on the participant's budget. Marking it paid moves the amount to spent. — *Source:* `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"(v_tenant, v_rec.participant_id, v_bucket_id, 'commit', v_rec.total,"` ; `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"(v_item.tenant_id, v_item.participant_id, v_item.funding_bucket_id, 'debit', v_item.amount,"`
- Marking a run paid records a bank-transfer payment for each invoice and marks the invoice paid. It can't be undone. — *Source:* `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"'bank_transfer'::payment_method"` ; `src/components/entities/PmPaymentRunPanel.tsx` · `"It cannot be undone."`
- **Confirm paid** stays greyed out until you type a bank transfer reference. — *Source:* `src/components/entities/PmPaymentRunPanel.tsx` · `"disabled={!reference.trim() || markPaid.isPending}"`
- Runs are numbered PR-, then the year and month, then a running number for that month. — *Source:* `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"select 'PR-' || to_char(now(), 'YYYYMM') || '-' ||"`
- Nothing can be paid to a provider whose ABN Protector & Care has restricted. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"Nothing is paid to a restricted payee: a plan-manager payment batch refuses the line."`
- An invoice a PRTCAS subcontractor sent you directly can never go into a payment run. — *Source:* `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` · `"-- ── 3. payment: never into a payment run (covers anything approved before this rule)"`
- When a run is marked paid, the managers of each provider whose invoices were raised in ProtectorCare are notified. Invoices that came through intake are skipped. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"'Plan manager paid your invoices'"` ; `supabase/migrations/20260930010000_pm_gaps.sql` · `"i.source_type is distinct from 'pm_intake'"`
- Old links to the payments section open **Remittance**. — *Source:* `src/lib/entity-sections.ts` · `"const MOVED: Record<string, EntitySectionId> = { ndia: "submissions", payments: "remittance" };"`

### Not available
> A payment run always pays the provider the full invoice total, and charges that total to the budget
> chosen in **Charge to**, even when the NDIA paid less on the claim (a **Short** line under **Remittance**).
> **Ready to pay** doesn't show what the NDIA paid. Check **Remittance** for **Short** lines and sort
> them out with the provider before you tick those invoices. (NEW-plan-manager-56)

### Related
- Guide `pm-approve-invoice` (approve the invoices first)
- [Cancel a payment run](#cancel-a-payment-run)
- [Download a payment run's remittance advice](#download-a-payment-runs-remittance-advice)
- [Print a remittance advice for one paid invoice](#print-a-remittance-advice-for-one-paid-invoice)

### Help guide
```help-guide
id: pm-pay-providers
version: 1
keywords: [pay provider, payment run, remittance advice, bank transfer, ready to pay, mark paid, charge to, budget category]
personas: [plan_manager]
entitySection: remittance
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=remittance
lead: ProtectorCare doesn't send the money. You transfer it from your own bank, then record the payment here.
```

## Cancel a payment run

### What it's for
Cancel a payment run you haven't paid yet, so its invoices can be paid again in another run.
Use it when a run holds the wrong invoices or categories.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. The server checks that you are an
  owner or admin of the firm before it cancels a run.

### Before you start
- You can cancel only a run marked **Awaiting payment**. A paid run can't be cancelled.
- There is no confirmation step. The run is cancelled as soon as you click (NEW-plan-manager-53).

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Remittance**, then scroll to **Payment runs**. On a phone, pick **Remittance** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Remittance**, then scroll to **Payment runs** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=remittance`

### Steps
1. Open **Remittance** and scroll down to **Payment runs**. `→ /entity?s=remittance`
2. Find the run marked **Awaiting payment**.
3. Click **Cancel** on that run.

### What you see after
- "Payment run cancelled — those invoices are payable again" — the run shows **Cancelled**, and its invoices are back under **Ready to pay**.
- The amounts the run had set aside are released on the participants' budgets.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Payment run {number} has been paid and cannot be cancelled" | The run was marked paid, perhaps by another admin, before you clicked. | Refresh the page. A paid run stays paid. |
| "Not an administrator of this plan management entity" | You are no longer an owner or admin of the firm. | Ask an owner of your firm to check your role. |

### Rules behind it
- **Mark paid** and **Cancel** are shown only on runs that are awaiting payment. — *Source:* `src/components/entities/PmPaymentRunPanel.tsx` · `"{b.status === "draft" && ("`
- Cancelling releases each set-aside amount with an offsetting entry, so the cancelled run stays in the budget history. — *Source:* `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"'Released — payment run ' || v_batch.batch_number || ' cancelled',"`
- The run is recorded as cancelled by the plan manager. — *Source:* `src/components/entities/PmPaymentRunPanel.tsx` · `"_reason: "Cancelled by plan manager""`
- Cancelling a run that is already cancelled changes nothing. — *Source:* `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"if v_batch.status = 'cancelled' then return; end if;"`

### Related
- [Pay providers with a payment run](#pay-providers-with-a-payment-run)

## Download a payment run's remittance advice

### What it's for
Download the list of invoices in a payment run, by provider, as a CSV file to send with the payment.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. The server returns a run's lines
  only to the firm's owners and admins.

### Before you start
- The download icon is on every run, including runs awaiting payment and cancelled runs. Send providers the advice for a run marked **Paid** (NEW-plan-manager-54).

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Remittance**, then scroll to **Payment runs**. On a phone, pick **Remittance** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Remittance**, then scroll to **Payment runs** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=remittance`

### Steps
1. Open **Remittance** and scroll down to **Payment runs**. `→ /entity?s=remittance`
2. On the run, click the download icon (**Remittance advice**).
3. Check the lines: **Provider**, **Invoice**, **Participant**, **Charged to** and **Amount**.
4. Click **Download CSV**.

### What you see after
- A CSV file named after the run downloads. It has a line per invoice (provider, ABN, invoice, participant, participant reference, budget category and amount) and a total line.
- "Participant NDIS numbers are shown masked on remittances, because this document goes to a third party." — the participant reference in the file is the masked NDIS number.
- An invoice that wasn't charged to a budget shows **Not charged**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load this run’s invoices: {error}" | The run's lines couldn't be read. **Download CSV** stays greyed out. | Click **Close**, refresh the page and try again. |

### Rules behind it
- **Download CSV** stays greyed out until the run's lines have loaded. — *Source:* `src/components/entities/PmPaymentRunPanel.tsx` · `"disabled={batchItems.length === 0}"`
- The file uses the participant's masked NDIS number, never the full one. — *Source:* `supabase/migrations/20260806101000_pm_payment_runs.sql` · `"Uses the masked participant number, never the full one"`
- Lines are sorted by provider, then invoice number. — *Source:* `supabase/migrations/20260806101000_pm_payment_runs.sql` · `"order by i.provider_name nulls last, i.invoice_number;"`

### Related
- [Print a remittance advice for one paid invoice](#print-a-remittance-advice-for-one-paid-invoice)
- [Pay providers with a payment run](#pay-providers-with-a-payment-run)

## Print a remittance advice for one paid invoice

### What it's for
Print, or save as a PDF, the remittance advice for one invoice you have paid, to send to the provider.
It shows what was paid, when, and under which transfer reference.

### Who can do this
- Owners and admins of an approved (active) plan-management firm. The server returns the advice only
  to them.

### Before you start
- The invoice must have been paid in a payment run that is marked **Paid**. Its line in the top table then shows **Provider paid** and a **Receipt** button.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace | Left-hand rail → **Remittance** (listed under **Plan management** when your firm also does support coordination). On a phone, pick **Remittance** from the section list at the top of the screen. |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Remittance** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=remittance`

### Steps
1. Open **Remittance**. `→ /entity?s=remittance`
2. Find the line tagged **Provider paid** and click **Receipt**.
3. Check **Paid to**, **Participant**, **Your invoice**, **Amount paid**, **Paid on** and **Transfer reference**.
4. Click **Print / save as PDF**.
5. In your browser's print window, choose a printer, or choose to save as a PDF.

### What you see after
- The advice opens in a new browser window with your browser's print window over it. It shows your firm's name and ABN, and the provider's name and ABN.
- "For the provider — print it or save it as a PDF and send it with the payment." — ProtectorCare doesn't send the advice for you.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This invoice hasn’t been paid in a payment run yet." | The invoice is marked paid, but not through a payment run that was marked paid, so there is no advice to show. | Use the bank record of the payment instead. |
| "Only your firm’s owners and admins can do this." | You are no longer an owner or admin of an active plan-management firm. | Ask an owner of your firm to check your role. |

### Rules behind it
- If your browser blocks the new window, nothing opens. Allow pop-ups for ProtectorCare, then click **Print / save as PDF** again. — *Source:* `src/components/entities/pm/PmRemittanceAdvice.tsx` · `"if (!w || !html) return;"`
- The advice is read from the paid payment run. Nothing on it is typed in by hand. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"join public.pm_payment_batches pb on pb.id = bi.batch_id and pb.status = 'paid'"`
- **Receipt** is shown only on lines whose provider has been paid. — *Source:* `src/components/entities/pm/PmNdiaSections.tsx` · `"{canAct && providerPaid && <Button"`

### Related
- [Download a payment run's remittance advice](#download-a-payment-runs-remittance-advice)
- [Check NDIA payments against your claims](#check-ndia-payments-against-your-claims)
