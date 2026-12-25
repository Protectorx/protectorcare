---
title: Claims board, validation and risk review
personas: [plan_manager]
roles: []
modules: []
routes: [/entity?s=claims, /entity?s=validation, /entity?s=risk]
sources:
  - src/components/entities/pm/PmClaimsBoard.tsx
  - src/lib/pm-claims-board.ts
  - src/pages/EntityPortal.tsx
  - src/components/entities/pm/PmRiskSection.tsx
  - src/lib/pm-risk.ts
  - src/components/entities/pm/PmWorkspaceSections.tsx
  - src/lib/pm-workspace.ts
  - src/lib/entity-sections.ts
  - src/lib/pm-intake-lines.ts
  - src/hooks/use-pm-design.ts
  - src/hooks/use-pm-ndia.ts
  - src/hooks/use-pm-workspace.ts
  - src/components/AppSidebar.tsx
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260928110000_pm_design.sql
  - supabase/migrations/20260926120000_pm_workspace.sql
  - supabase/migrations/20260925120000_pm_subcontractor_redirect.sql
  - supabase/migrations/20260927100000_fix_first_hardening.sql
  - supabase/migrations/20260930010000_pm_gaps.sql
  - supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql
covers: [PM-05, PM-06, PM-13]
gaps: [NEW-plan-manager-21, NEW-plan-manager-26, NEW-plan-manager-31, NEW-plan-manager-32, NEW-plan-manager-33, NEW-plan-manager-34, NEW-plan-manager-35]
status: current
last_verified: 444becf
---

# Claims board, validation and risk review

This page is for plan-management firms. The **Claims board** shows every invoice under your firm's
review, from the moment it arrives until the provider is paid. Owners and admins use it to approve,
query or reject each invoice, and to send back invoices that a [PRTCAS](../_glossary.md#prtcas)
subcontractor sent to you directly. **Validation** checks each invoice line against the NDIS support
catalogue and price limits. **Risk review** lists invoices that have a risk score, so you can hold one
and query the provider, or clear the flag. The board never sends anything to the NDIA by itself. Claims
go to the NDIA only when you export a batch from the Submission queue and upload the file in
[myplace](../_glossary.md#myplace) yourself. Risk scores never hold an invoice either: every hold is
your decision.

## Follow an invoice across the claims board

### What it's for
See where each invoice under your firm's review is up to, from arrival to payment, and open its next step.
The board has five lanes. A card moves only when the decision, claim or payment behind it is recorded,
so you can't drag cards between lanes.

### Who can do this
- Every active member of an approved plan-management firm. The section is shown to anyone in a
  plan-management firm.
- Owners and admins also see new arrivals in **To Review** and the button on each card. Other members
  see the invoice cards read-only, with no buttons.

### Before you start
- Owners and admins get the notification "New invoice to review" when an invoice reaches your firm's review. It opens this board.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace, on a computer | Left-hand rail → **Claims board** (under the **Plan management** heading when your firm also does support coordination) |
| Member of a firm without its own workspace, on a phone | Pick **Claims board** from the section list at the top of the screen |
| Member of a firm with its own workspace | Sidebar → **Plan management** → **Claims board** |
| Owner or admin, from a notification | Click the "New invoice to review" notification |

Page: `/entity?s=claims`

### Steps
1. Open **Claims board**. `→ /entity?s=claims`
2. Find the invoice's card. Each card shows the invoice number and amount, then the participant and the provider.
3. Read the lane and the card's tag to see where the invoice is up to (see the table under What you see after).
4. Click the button on the card to take its next step.

### What you see after
- Each lane's heading shows how many cards it holds.
- Under the board: "Cards move as each decision, claim and payment is recorded — use the button on a card for its next step."
- A card leaves the board once the NDIA has paid the claim and the provider has been paid. A rejected invoice leaves it 30 days after the rejection, but an invoice rejected at intake stays (NEW-plan-manager-26).
- Owners and admins see these lanes, tags and buttons:

| Lane | Tag on the card | Button on the card |
|---|---|---|
| **To Review** | "Received", "Reading…", "Extracted — review", "Needs info" or "Read failed — enter manually" | **Check & enter** opens **Invoice intake** |
| **Awaiting Approval** | "{lines} failed validation", "Affiliated — disclose", "Validated" or "No line items" | **Approve**, **Query**, **Reject** |
| **Ready for Claim** | "Approved — draft claim" or "Provider paid — claim NDIA" | **Draft claim** |
| **Ready for Claim** | "Draft · {lines}" | **Export in queue** opens **Submission queue** |
| **Pending Payment** | "Claimed {date}" or "Claimed": the claim is waiting for the NDIA result | None |
| **Pending Payment** | "NDIA paid — pay provider" | **Pay provider** opens **Remittance** |
| **Pending Payment** | "Payment run {number}": the provider is in an open payment run | None |
| **Exceptions** | "Queried with provider" | **Approve**, **Reject** |
| **Exceptions** | "Rejected" or "Rejected at intake" | None |
| **Exceptions** | "Duplicate — not entered" | **Check & enter** |
| **Exceptions** | The NDIA rejection code, or "NDIA rejected" | **Fix & re-claim** opens **Rejections** |
| **Exceptions** | The rejection code and the number of lines, after the provider was paid | **Open rejection** opens **Rejections** |

- Cards in **Awaiting Approval** and queried cards also carry a plan-funds tag ("No plan budgets loaded", "Plan funds ✓ — {amount} left across budgets" or "Plan funds short — {amount} left across budgets") and, for invoices raised from shifts of a participant who has a support coordinator, a sign-off tag ("Coordinator released ✓", "Coordinator released all {shifts} shifts ✓", "Coordinator released {released} of {shifts} shifts" or "Not yet released by the coordinator").
- A card from a PRTCAS subcontractor that billed you directly carries "PRTCAS subcontractor — must bill through PRTCAS" (see [Send back an invoice from a PRTCAS subcontractor](#send-back-an-invoice-from-a-prtcas-subcontractor)).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No plan-management business is linked to your account." | Your login has no active membership of an active plan-management firm. | Contact ProtectorCare. |
| "Couldn’t load the claims board: {message}" | The board's data couldn't be loaded. | Refresh the page. If it keeps happening, contact ProtectorCare. |
| "Plan funds couldn’t be checked" | The plan-funds tag couldn't be worked out. The rest of the card is correct. | Refresh the page, or check the participant's budgets before you approve. |
| "Coordinator sign-off couldn’t be checked" | The coordinator sign-off tag couldn't be worked out. | Refresh the page. |

### Rules behind it
- A card's lane is worked out from the invoice's real state: the review decision, its NDIA claim lines, and whether the provider has been paid. — *Source:* `src/lib/pm-claims-board.ts` · `"an invoice moves between lanes only through the"`
- Only owners and admins of an active plan-management firm get the card buttons and the **To Review** arrivals; other members read the board. — *Source:* `src/pages/EntityPortal.tsx` · `"canDecide={!!pmEntity}"` ; `src/components/entities/pm/PmClaimsBoard.tsx` · `"enabled: !!entityId && canDecide"`
- Any active member of the firm can read the board. — *Source:* `src/pages/EntityPortal.tsx` · `"const pmMemberEntity = entities.find((e) => e.entity_type === "plan_management" && e.status === "active");"`
- Settled invoices (the NDIA paid the claim and the provider has been paid) leave the board, rejected invoices leave 30 days after the decision, and the board shows at most the 500 newest invoices. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"the NDIA paid the claim and the provider has been paid"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"not (r.decision = 'rejected' and r.decided_at < now() - interval '30 days')"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"limit 500;"`
- The plan-funds tag compares the invoice total with what is left across all of the participant's current plan budgets added together, not one budget, so it can show ✓ when the category the invoice draws on is short (NEW-plan-manager-35). — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"sum(b.allocated_amount - coalesce(b.spent_amount, 0) - coalesce(b.committed_amount, 0))"`
- The sign-off tag appears only when the participant has an active support coordinator and the invoice is for shifts recorded in ProtectorCare. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"pe.service_kind = 'sc' and pe.status = 'active'"` ; `src/lib/pm-intake-lines.ts` · `"if (!r || r.shifts === 0) return null;"`
- Owners and admins get a notification for each new invoice that reaches the firm's review. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"'New invoice to review'"`

### Related
- [Approve, query or reject an invoice](#approve-query-or-reject-an-invoice)
- [Send back an invoice from a PRTCAS subcontractor](#send-back-an-invoice-from-a-prtcas-subcontractor)
- Guide `pm-enter-invoice` (checking and entering an invoice, on the *Invoice intake* page)
- Guide `pm-draft-ndia-claim` and guide `pm-export-bulk-claim` (drafting and exporting claims, on the *NDIA claiming* page)
- Guide `pm-pay-providers` (paying providers, on the *Remittance and provider payments* page)

## Approve, query or reject an invoice

### What it's for
Decide what happens to a provider invoice on the Claims board: approve it so it can be claimed and paid, query it, or reject it.
An invoice from a provider affiliated with the umbrella (Protector & Care) needs a written disclosure
before you can approve it.

### Who can do this
- Owners and admins of an active plan-management firm. The buttons appear only for them, and the server
  checks again that you are an active owner or admin of the firm reviewing the invoice.
- The participant must still be actively engaged with your firm.

### Before you start
- The invoice's card is in **Awaiting Approval**, or in **Exceptions** with the tag "Queried with provider".
- Check the card's tags: "Plan funds ✓" or "Plan funds short" compares the invoice with what is left across the participant's current budgets, and "Coordinator released ✓" or "Not yet released by the coordinator" shows whether their support coordinator has released the shifts behind it.
- Open **Validation** first if the card says some lines failed validation. Neither the tags nor failed lines stop you approving.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace, on a computer | Left-hand rail → **Claims board** (under the **Plan management** heading when your firm also does support coordination) |
| Owner or admin, firm without its own workspace, on a phone | Pick **Claims board** from the section list at the top of the screen |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Claims board** |
| Other firm members | You can see the board, but not the buttons. Ask an owner or admin of your firm. |

Page: `/entity?s=claims`

### Steps
1. Open **Claims board**. `→ /entity?s=claims`
2. Find the invoice's card in **Awaiting Approval**, or a queried card in **Exceptions**.
3. To approve it, click **Approve**.
4. If **Affiliated provider — disclosure required** opens, type why this provider is in the participant's interest (at least 20 characters), then click **Approve with disclosure**.
5. To query it instead, click **Query**, type what needs checking in **Reason**, then click **Query invoice**.
6. To reject it, click **Reject**. The box says "The invoice won’t be paid or claimed. Say why — the reason is kept on the record." Type why in **Reason**, then click **Reject invoice**.
7. If the card carries the tag "PRTCAS subcontractor — must bill through PRTCAS", it can't be approved: click **Send back — bill via PRTCAS** instead.

### What you see after
- "Decision recorded" — an approved invoice moves to **Ready for Claim** with the tag "Approved — draft claim" (or "Provider paid — claim NDIA"), ready for **Draft claim**.
- A queried invoice moves to **Exceptions** with the tag "Queried with provider". ProtectorCare doesn't send your reason to the provider, so contact them yourself (NEW-plan-manager-31). You can approve or reject the invoice later from the same card.
- "Decision recorded" — a rejected invoice moves to **Exceptions** with the tag "Rejected". The card has no button, so a rejection can't be undone.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "not authorised for this invoice" | You are no longer an active owner or admin of the firm, or the participant is no longer actively engaged with your firm. | Ask your firm's owner to check your role. If the participant is no longer with your firm, contact ProtectorCare about the invoice. |
| "This provider is a PRTCAS subcontractor — it must bill through PRTCAS, so this invoice can’t be approved, paid or claimed. Send it back." | The provider is a PRTCAS subcontractor, so the invoice must come through PRTCAS. | Refresh the page, then click **Send back — bill via PRTCAS** on the card. |
| "No plan-management business is linked to your account." | Your login has no active membership of an active plan-management firm. | Contact ProtectorCare. |

### Rules behind it
- The server records a decision only from an active owner or admin of the firm reviewing the invoice, and only while the participant is actively engaged with that firm. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"AND m.active AND m.role IN ('owner','admin'))"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"RAISE EXCEPTION 'not authorised for this invoice'"`
- Approving an affiliated provider's invoice needs a written reason of at least 20 characters. **Approve with disclosure** stays greyed out until you have typed that much, and the server refuses a shorter one. — *Source:* `src/pages/EntityPortal.tsx` · `"reason.trim().length < 20"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"requires a written disclosure (min 20 chars)"`
- When a card has failed lines, its tag says so instead of "Affiliated — disclose", but approving an affiliated provider's invoice still asks for the disclosure. — *Source:* `src/lib/pm-claims-board.ts` · `"if (i.problem_lines > 0) return"` ; `src/pages/EntityPortal.tsx` · `"if (decision === "approved" && card.affiliated)"`
- Your reason (the disclosure, the query or the rejection) is saved with the decision, your login and the time. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"SET decision = _decision, reasoning = _reasoning, reviewer_id = v_uid, decided_at = now()"`
- **Query** is offered only in **Awaiting Approval**. A queried card offers **Approve** and **Reject**. — *Source:* `src/components/entities/pm/PmClaimsBoard.tsx` · `"laneId === "awaiting_approval" && <Button"` ; `src/lib/pm-claims-board.ts` · `"Queried with provider", tone: "outline", action: "decide""`
- **Query invoice** and **Reject invoice** stay greyed out until **Reason** has text in it. — *Source:* `src/components/entities/pm/PmClaimsBoard.tsx` · `"disabled={!why.trim() || deciding}"`
- Only approved invoices can be drafted as an NDIA claim or put in a payment run. — *Source:* `src/hooks/use-pm-ndia.ts` · `"Approve the invoice before claiming it."` ; `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` · `"has not been approved (currently %)"`
- The server refuses to approve an invoice that a PRTCAS subcontractor sent you directly. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"raise exception 'subcontractor_must_bill_via_prtcas'"`

### Not available
> ProtectorCare doesn't tell the provider about a query, although the card's tag reads
> "Queried with provider" and the **Query** box says the invoice waits "until the provider answers".
> Contact the provider yourself. (NEW-plan-manager-31)

> The **Affiliated provider — disclosure required** box says your reason
> "is logged as a conflict-of-interest disclosure". It is saved only as the reason on the decision, with
> your login and the time. (NEW-plan-manager-32)

> Invoices entered through **Invoice intake** are never linked to a provider record, so they never ask for
> the affiliated-provider disclosure, even when the provider is affiliated with the umbrella. Check the
> provider yourself before you approve. (NEW-plan-manager-21)

### Related
- [Follow an invoice across the claims board](#follow-an-invoice-across-the-claims-board)
- [Send back an invoice from a PRTCAS subcontractor](#send-back-an-invoice-from-a-prtcas-subcontractor)
- [Read validation results](#read-validation-results)
- Guide `pm-draft-ndia-claim` (the next step after approving, on the *NDIA claiming* page)

### Help guide
```help-guide
id: pm-approve-invoice
version: 1
keywords: [approve invoice, query, reject, affiliated, disclosure, claims board, subcontractor, prtcas, send back, bill via prtcas]
personas: [plan_manager]
entitySection: claims
entityCap: pmAdmin
modules: []
surface: desktop
route: /entity?s=claims
```

## Send back an invoice from a PRTCAS subcontractor

### What it's for
Return an invoice that a PRTCAS subcontractor sent straight to your firm, so the work is billed through PRTCAS instead.
Care providers that work as subcontractors under PRTCAS invoice PRTCAS, and PRTCAS invoices your firm
([BR-1](../_glossary.md#br-1)). Their direct invoices can't be approved, paid or claimed.

### Who can do this
- Owners and admins of an active plan-management firm. The button appears only for them.

### Before you start
- The card shows the tag "PRTCAS subcontractor — must bill through PRTCAS". On that card, **Send back — bill via PRTCAS** is the only button.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace, on a computer | Left-hand rail → **Claims board** |
| Owner or admin, firm without its own workspace, on a phone | Pick **Claims board** from the section list at the top of the screen |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Claims board** |

Page: `/entity?s=claims`

### Steps
1. Open **Claims board**. `→ /entity?s=claims`
2. Find the card with the tag "PRTCAS subcontractor — must bill through PRTCAS".
3. Click **Send back — bill via PRTCAS**.

### What you see after
- "Decision recorded" — the invoice is rejected with the reason "Provider is a PRTCAS subcontractor — it must invoice PRTCAS, and PRTCAS invoices the plan manager." It moves to **Exceptions** with the tag "Rejected".
- ProtectorCare doesn't send anything to the provider when you do this. Tell the provider to invoice PRTCAS instead (NEW-plan-manager-31).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "not authorised for this invoice" | You are no longer an active owner or admin of the firm, or the participant is no longer actively engaged with your firm. | Ask your firm's owner to check your role. |

### Rules behind it
- An invoice counts as a direct subcontractor invoice when its provider matches an active provider subcontractor of the umbrella, by provider record or ABN, and it isn't PRTCAS's own invoice for the subcontracted work. — *Source:* `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` · `"b.entity_type = 'provider' AND b.status = 'active'"` ; `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` · `"AND i.source_type IS DISTINCT FROM 'subcontractor_claim'"`
- The server refuses to approve such an invoice, to add it to a payment run, or to draft an NDIA claim for it. — *Source:* `supabase/migrations/20260927100000_fix_first_hardening.sql` · `"raise exception 'subcontractor_must_bill_via_prtcas'"` ; `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` · `"CREATE TRIGGER pm_payment_subcontractor_redirect BEFORE INSERT ON public.pm_payment_batch_items"` ; `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` · `"CREATE TRIGGER pm_claim_subcontractor_redirect BEFORE INSERT ON public.pm_ndia_claims"`
- The button records a rejection with a fixed reason. — *Source:* `src/components/entities/pm/PmClaimsBoard.tsx` · `"onDecide(c, "rejected", "Provider is a PRTCAS subcontractor"`

### Related
- [Approve, query or reject an invoice](#approve-query-or-reject-an-invoice)
- [BR-1 in the glossary](../_glossary.md#br-1)

## Read validation results

### What it's for
Check each invoice line under review against the NDIS support catalogue and price limits before you approve or claim it.

### Who can do this
- Owners and admins of an active plan-management firm. Other members don't have the **Validation**
  section.

### Before you start
- Lines appear for invoices waiting for your decision, and for invoices decided in the last 30 days, while the participant is still engaged with your firm.
- In the rail, the number beside **Validation** counts invoices waiting for your decision that have at least one failed line.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace, on a computer | Left-hand rail → **Validation** (under the **Plan management** heading when your firm also does support coordination) |
| Owner or admin, firm without its own workspace, on a phone | Pick **Validation** from the section list at the top of the screen |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Validation** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=validation`

### Steps
1. Open **Validation**. `→ /entity?s=validation`
2. Read the **Result** of each line. Lines that fail are listed first.
3. For a failed line, read the hint under the result and do what it says.
4. Go back to **Claims board** to approve, query or reject the invoice. `→ /entity?s=claims`

### What you see after
- "Fail — over price cap" — the unit price is above the price limit for the service date. The hint says "Ask the provider to reissue at or below the limit, or check a quote was agreed."
- "Fail — unknown item" — the support item number isn't in the catalogue on the service date. The hint says "The support item isn’t in the NDIS catalogue for that date — check the number and service date."
- "Fail — no support item" — the line has no support item number. The hint says "Add the NDIS support item number before claiming."
- "Pass" — the item is in the catalogue and the price is at or under the limit. "Pass — no cap (quotable)" — the item is in the catalogue but has no price limit.
- Each row shows **Invoice** (with the participant, the provider, and the decision once one is made), **Support item** (with the service date), **Claimed** (the unit price, and the quantity when it isn't 1), **Price cap** and **Result**. The provider is shown only for an invoice linked to a provider record, so invoices entered through **Invoice intake** show no provider here (NEW-plan-manager-21).
- Under the table: "Checked against the NDIS Pricing Arrangements in force on each service date (national limits). Over-cap lines are refused when an NDIA claim is drafted."
- When nothing needs checking: "No invoice lines are under review."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t run validation: {message}" | The check couldn't run. | Refresh the page. If it keeps happening, contact ProtectorCare. |

### Rules behind it
- Each line is checked on its own service date. A line with no service date uses the invoice's issue date. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"coalesce(l.service_date, i.issued_date, r.created_at::date) as sdate"`
- The page always checks against the national price limits. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"_geography text default 'national'"` ; `src/hooks/use-pm-workspace.ts` · `"rpc<ValidationLine[]>("get_pm_validation", { _entity_id: entityId })"`
- A line with no item fails first, then an item not in the catalogue on that date, then a price above the limit. An item with no limit passes. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"case when p.item is null then 'no_item'"`
- The support catalogue and price limits are the NDIS Pricing Arrangements as loaded into ProtectorCare. These statements are quoted from the code and still need a domain reviewer's check (owner decision D8). — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"from ndis.papl_catalogue k where k.item_number = l.item"`
- Lines are shown only while the participant's engagement with your firm is active, for invoices waiting for a decision or decided in the last 30 days, up to 1,000 lines. — *Source:* `supabase/migrations/20260926120000_pm_workspace.sql` · `"and (r.decision = 'pending' or r.decided_at > now() - interval '30 days')"` ; `supabase/migrations/20260926120000_pm_workspace.sql` · `"limit 1000;"`
- Failed lines don't stop an approval: the card on the board shows how many lines failed and still offers **Approve**. — *Source:* `src/lib/pm-claims-board.ts` · `"if (i.problem_lines > 0) return { lane: "awaiting_approval""`
- When you draft an NDIA claim, each claim line is checked again: an item not in the catalogue, or a price above the limit for the line's region, is refused. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"RAISE EXCEPTION 'unknown_support_item:%', v_item;"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"IF v_cap IS NOT NULL AND v_unit > v_cap THEN RAISE EXCEPTION 'over_price_cap:%:%'"`
- The count beside **Validation** is shown only in the workspace rail; firms with their own organisation workspace don't see it in the main sidebar (NEW-plan-manager-33). — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"r.decision = 'pending' and lp.problem_count > 0"` ; `src/components/AppSidebar.tsx` · `"useEntitySectionBadges(isPartnerWorkspace && partnerCaps.hasSC)"`

### Related
- [Approve, query or reject an invoice](#approve-query-or-reject-an-invoice)
- [Hold or clear a risk-flagged invoice](#hold-or-clear-a-risk-flagged-invoice)

### Help guide
```help-guide
id: pm-validation-results
version: 1
keywords: [validation, price cap, over limit, unknown item, support item, price limit]
personas: [plan_manager]
entitySection: validation
entityCap: pmAdmin
modules: []
surface: desktop
route: /entity?s=validation
```

## Hold or clear a risk-flagged invoice

### What it's for
Review invoices that have a risk score, then hold one and query the provider, or clear the flag.
Scores add up evidence from your firm's own records. Nothing is held automatically: every hold is your
decision.

### Who can do this
- Owners and admins of an active plan-management firm. Other members don't have the **Risk review**
  section, and the server checks the role again.

### Before you start
- An invoice is listed while it waits for your decision, or is approved but not yet claimed or in a payment run, if it reached your firm in the last 120 days and its score is above 0.
- **Hold & query provider** appears only on cards with a score of 50 or more (tag "Hold suggested"). Below 50 the tag is "Low" and you can only clear the flag.
- In the rail, the number beside **Risk review** counts the flags with a score of 50 or more.

### Where
| You are | How to get there |
|---|---|
| Owner or admin, firm without its own workspace, on a computer | Left-hand rail → **Risk review** (under the **Plan management** heading when your firm also does support coordination) |
| Owner or admin, firm without its own workspace, on a phone | Pick **Risk review** from the section list at the top of the screen |
| Owner or admin, firm with its own workspace | Sidebar → **Plan management** → **Risk review** |
| Other firm members | Not shown. Only owners and admins have this section. |

Page: `/entity?s=risk`

### Steps
1. Open **Risk review**. `→ /entity?s=risk`
2. Read the card: the risk score out of 100, the tag, and the evidence manifest under the invoice details.
3. To hold an invoice with a score of 50 or more, click **Hold & query provider**.
4. If you want to, type a question in **Your question for the provider (optional)**, then click **Hold & query**.
5. To clear the flag instead, click **Clear flag** (or **Clear** on a card with a score under 50).

### What you see after
- "Held — the invoice is queried with the manifest and the provider has been notified" — the invoice was raised in ProtectorCare, so the managers of the organisation that raised it get a notification. On the **Claims board** it moves to **Exceptions** with the tag "Queried with provider".
- "Held — the invoice is queried with the manifest. This provider isn’t on the platform: send them the query yourself." — the invoice came in by upload or email, so nobody is notified. Send the query to the provider yourself.
- "Flag cleared — noted in the audit log" — the card leaves the list. It comes back only if the invoice's score rises above the score you cleared it at.
- Each card shows "Risk score {score} / 100", the provider and invoice number, the participant, the amount, and either "awaiting approval" or "approved, not yet claimed".
- The manifest reads "Manifest: {signals}." with the heaviest evidence first. When nothing is flagged: "No open invoices are flagged."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This invoice is no longer flagged — refresh the list." | Since the list loaded, the invoice was decided, claimed, put in a payment run or reviewed, or its score fell to 0. | Refresh the page. |
| "Couldn’t load risk flags." | The list couldn't be loaded. | Refresh the page. If it keeps happening, contact ProtectorCare. |
| "Only your firm’s owners and admins can claim." | The server's owner-or-admin check failed: your role in the firm changed, or the firm is no longer active. The message talks about claiming, but it is the same check (NEW-plan-manager-34). | Ask your firm's owner to check your role. |

### Rules behind it
- ProtectorCare works out each score on the server, adding up these signals and capping the total at 100: a rate above the NDIS price limit (35), lines without a valid support item (10), the provider's NDIA rejections in the last 6 months (10 each, up to 25), invoice volume this month at least double the provider's 3-month average (20), a provider relationship in its first 90 days (10), a provider affiliated with the umbrella (15), and the same amount billed for the same participant within 14 days (20). "All line items within the price limits" is listed as reassurance and adds nothing. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"'code','over_cap','weight',35"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"least(25, 10 * s.rej_hist)"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"'code','affiliated','weight',15"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"least(100, coalesce("`
- A score of 50 or more is tagged "Hold suggested". — *Source:* `src/lib/pm-risk.ts` · `"export const HOLD_THRESHOLD = 50;"`
- Only open invoices from the last 120 days are scored. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"and v.icreated > now() - interval '120 days'"`
- A hold queries the invoice on the Claims board, with the score, the manifest and your question as the reason. This happens to an approved invoice too: it goes back to queried and must be approved again before it can be claimed or paid. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"update public.pm_invoice_reviews set decision = 'queried'"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"v_reason := 'Risk hold (score '"`
- The provider is notified only when the invoice has no intake record, that is, when it was raised in ProtectorCare and not uploaded or emailed to you. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"not exists (select 1 from public.pm_invoice_intake pi where pi.invoice_id = i.id)"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"'Invoice queried by the plan manager'"`
- Every hold and every clear is kept with the score and the manifest, and written to the audit log. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"'pm_risk_' || _outcome"`
- A reviewed invoice drops off the list until its score rises above the score it was reviewed at. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"and (lr.outcome is null or sd.sc > lr.score)"`
- The server lets only an active owner or admin of an active plan-management firm hold or clear a flag. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;"`
- The count beside **Risk review** is shown only in the workspace rail; firms with their own organisation workspace don't see it in the main sidebar (NEW-plan-manager-33). — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"f.score >= 50"` ; `src/components/AppSidebar.tsx` · `"useEntitySectionBadges(isPartnerWorkspace && partnerCaps.hasSC)"`

### Related
- [Approve, query or reject an invoice](#approve-query-or-reject-an-invoice)
- [Read validation results](#read-validation-results)

### Help guide
```help-guide
id: pm-risk-review
version: 1
keywords: [risk score, flagged, hold invoice, fraud, risk review, manifest]
personas: [plan_manager]
entitySection: risk
entityCap: pmAdmin
modules: []
surface: desktop
route: /entity?s=risk
```
