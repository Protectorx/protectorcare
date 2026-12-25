---
title: Subcontractor shifts and payments
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: []
routes: [/admin/subcontractor-claims, /admin/billing-ops, /admin/restricted-payments]
sources:
  - src/pages/SubcontractorClaims.tsx
  - src/lib/subcontractor-claims.ts
  - src/pages/BillingOps.tsx
  - src/pages/admin/RestrictedPayments.tsx
  - src/components/admin/Tier2StepUp.tsx
  - src/lib/admin-design.ts
  - src/lib/coordination-billing.ts
  - src/hooks/use-coordinator-session.ts
  - src/pages/ClientManagement.tsx
  - src/components/AppSidebar.tsx
  - src/pages/Finance.tsx
  - src/components/finance/ShiftInvoiceGenerator.tsx
  - docs/business-rules.md
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql
  - supabase/migrations/20261002050000_tier2_dual_approval.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260928140000_subcontractor_design.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260816140000_phase5_claiming_gates.sql
  - supabase/migrations/20260718250000_ndis_papl_catalogue.sql
covers: [AUTH-01, AUTH-02, AUTH-03, COORD-BILL-01, PAY-02]
gaps: [GAP-016, GAP-032, GAP-033, GAP-070, NEW-staff-admin-finance-51, NEW-staff-admin-finance-52, NEW-staff-admin-finance-53, NEW-staff-admin-finance-54, NEW-staff-admin-finance-55, NEW-staff-admin-finance-56, NEW-staff-admin-finance-57]
status: current
last_verified: 444becf
---

# Subcontractor shifts and payments

Care-provider subcontractors deliver care under PRTCAS, the registered provider of record (BR-1). Before a
subcontractor's visit is billed, two different people sign it off: a coordinator (a manager, company admin
or platform admin) and PRTCAS (a PRTCAS operator). Billing then creates a *remittance*: the subcontractor's
share of the amount billed, which a Tier 2 user records as paid once the money has been transferred. This
page covers those sign-offs on **Subcontractor Claims**, paying remittances and billing coordination time on
**Billing Ops**, and holding payments to a payee on **Restricted payments**. ProtectorCare never moves money
itself: **Mark paid** records a transfer you made from your bank. Every list here shows only your own
organisation's records, and both sign-offs must come from people in the shift's own organisation. An
approved subcontractor works in a space inside the PRTCAS workspace, so the sign-off lists normally fill
up there, and both sign-offs are given there.

## Authorise a subcontractor's shift (coordinator sign-off)

### What it's for
Give your coordinator sign-off on a shift a subcontractor's worker delivered, for the amount and NDIS support item the row shows.
The shift is billed only once two different people have signed it: a coordinator and PRTCAS.

### Who can do this
- Managers, company admins and platform admins of the organisation the shift belongs to give the coordinator sign-off, **Authorise (SC)** ("SC" is the support coordinator). The server checks both the role and the organisation.
- [PRTCAS operators](../../_glossary.md#prtcas) (platform admins, and company admins of the PRTCAS workspace) also see **Authorise (PRTCAS)** and give the PRTCAS sign-off, but only on shifts of the organisation they belong to: the server checks the organisation before the role. A subcontractor's shifts normally sit in the PRTCAS workspace, so PRTCAS signs them there. In any other organisation, only a platform admin who belongs to it can give the PRTCAS sign-off.
- One person can never give both sign-offs on the same shift.
- Auditor logins can't give either sign-off.

### Before you start
- The shift is listed in the **Shift authorisations** card with an amount and an NDIS support item. If either didn't load, the buttons stay greyed out until you reload the page.
- Check the amount and the support item first: your sign-off covers exactly what the row shows.
- Visits a subcontractor staged as claims aren't in this card. Sign those in the claims table at the top of the page instead.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Subcontractor Claims** |
| Manager | No sidebar link (GAP-016). Open a **Subcontractor invoice submitted** notification, or use this guide's Take me there link. |

Page: `/admin/subcontractor-claims` · Card: **Shift authorisations**

### Steps
1. Open **Subcontractor Claims**. `→ /admin/subcontractor-claims`
2. Scroll to the **Shift authorisations** card under the claims table.
3. Check the row: participant and worker, visit date, rostered times, shift status, the amount and how it is worked out, and the NDIS support item.
4. Click **Authorise (SC)** to give your sign-off, or click **Reject** if the shift shouldn't be billed.
5. If a warning says the amount or the support item changed, check the refreshed row, then click **Authorise (SC)** again.

### What you see after
- "Coordinator sign-off recorded — PRTCAS must sign next." — the row now shows **SC ✓** and stays in the card until a PRTCAS operator signs.
- "Shift authorised — {amount} added to the week's draft invoice." — both sign-offs are in, the shift was completed, and it was billed on the participant's weekly draft invoice. The row leaves the card.
- "Shift authorised. It hasn't been billed yet." — both sign-offs are in, but the shift isn't completed yet. It is billed after it is completed.
- "Shift authorisation rejected." — both sign-offs are cleared. The row stays in the card marked **Rejected**, so a wrong rejection can be authorised again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "The amount changed since the list was loaded, so nothing was recorded." | The shift now bills a different amount from the one you were shown, for example because its attendance or price changed. The message gives both amounts. | Check the refreshed row, then sign or reject again. |
| "The support item changed since the list was loaded, so nothing was recorded." | The shift now bills on a different NDIS support item. | Check the new support item, then sign or reject again. |
| "Coordinator sign-off recorded, but PRTCAS's earlier sign-off no longer counts." | PRTCAS signed for a different amount, unit or support item from the one you signed, so their sign-off was cleared and yours counts as the first. | A PRTCAS operator must sign again for what the row shows now. |
| "Shift authorised, but it wasn't billed." | Both sign-offs are in, but billing refused the shift. The second line of the message says why. | Fix what it names, then bill the shift again from Finance → **From Shifts** → **Add to weekly invoices**. |
| "This shift was already authorised." | Someone gave the last sign-off before you clicked. | Nothing to do. |
| "the same person cannot provide both authorization legs" | You already gave the other sign-off on this shift. | Another person must give this one. |
| "Auditor logins can't sign off deliveries." | You are signed in with an auditor login. | Sign in with your own manager or admin login. |
| "The amount didn't load — reload the page before signing." | The row has no amount you could sign, so its buttons are greyed out. | Reload the page. |
| "Nothing was recorded: the amount you were shown wasn't sent with your decision." | The page didn't send the amount it showed, so the server refused the sign-off. | Reload the page, check the amount, then sign or reject again. |

### Rules behind it
- Both sign-offs need someone in the shift's own organisation: the coordinator sign-off a manager, company admin or platform admin, and the PRTCAS sign-off a PRTCAS operator. The organisation is checked first, so a PRTCAS operator from another organisation is refused. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"if public.get_user_tenant_id(v_uid) is distinct from s.tenant_id then"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"The PRTCAS (provider) leg: any PRTCAS operator"`
- A PRTCAS operator is a platform admin, or a company admin of the PRTCAS workspace. The **Shift authorisations** card lists only your own organisation's shifts. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"and exists (select 1 from public.tenants t"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"where cs.tenant_id = public.get_user_tenant_id(auth.uid())"`
- Two different people must sign: the server refuses a second sign-off from the person who gave the first. Auditor logins are refused outright. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"the same person cannot provide both authorization legs"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"raise exception 'auditor_login_cannot_sign'"`
- Your sign-off carries the amount and support item the row showed. If the shift now bills anything else, to the cent, nothing is recorded. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"raise exception 'amount_changed'"` ; `src/lib/subcontractor-claims.ts` · `"So what a sign-off covers is the amount and the item its signer saw."`
- When the other person has already signed for a different amount, unit or item, their sign-off is cleared and yours counts as the first. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"perform public._reset_shift_legs(_shift_id, 'amount_at_sign_off');"`
- With both sign-offs the shift is authorised, and a completed shift is billed straight away. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"v_bill := public.bill_completed_shift(_shift_id, v_uid);"`
- Rejecting clears both sign-offs. A rejected shift stays in the card so it can be authorised later. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Clear BOTH legs so a later re-authorization starts clean"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Rejected shifts stay visible so a wrong rejection can be re-authorised."`
- When billing reaches a subcontractor's completed shift that doesn't have both sign-offs, the shift isn't billed: it is marked **Liability**, and the subcontractor bears the cost until both people authorise it. A shift whose sign-offs were cleared by a later change just waits for two fresh sign-offs instead. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"The subcontractor bears the cost until the support coordinator and PRTCAS authorize the shift."` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"return jsonb_build_object('billed', false, 'reason', 'awaiting_reauthorisation');"`
- Changing the shift's participant, date or times, price, support item or subcontractor clears both sign-offs, unless the shift is already on an invoice. It then needs two fresh sign-offs. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"whose client, date/times, price, support item or delivering subcontractor changes goes back to pending with both legs cleared"`
- A shift with no price yet is shown, and signed, at $0.00. — *Source:* `src/lib/subcontractor-claims.ts` · `"No price yet: it bills nothing, so it is shown — and signed — at $0.00."` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"0 when the shift has no price"`
- A visit staged as a subcontractor claim is not listed in this card; it is signed from the claims table. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"a staged subcontractor visit is signed from the claims list"`

### Not available
> You can't give the PRTCAS sign-off unless you are a PRTCAS operator who belongs to the shift's organisation: the **Authorise (PRTCAS)** button appears only for PRTCAS operators, and the server refuses one from another organisation. A coordinator's sign-off alone never bills the shift, so these sign-offs are given in the PRTCAS workspace, where a subcontractor's shifts normally sit. (GAP-032)

### Related
- [Sign or reject a subcontractor delivery claim](#sign-or-reject-a-subcontractor-delivery-claim)
- [Pay or release a subcontractor remittance](#pay-or-release-a-subcontractor-remittance)
- [BR-1 in the glossary](../../_glossary.md#br-1)

### Help guide
```help-guide
id: authorise-subcontractor-shift
version: 1
keywords: [subcontractor, authorise, sign off, shift authorisation, amount changed, authorise sc, coordinator sign-off]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /admin/subcontractor-claims
lead: Your sign-off is the coordinator one. A PRTCAS operator in the shift's own organisation gives the PRTCAS sign-off, normally in the PRTCAS workspace.
```

## Sign or reject a subcontractor delivery claim

### What it's for
Give your coordinator sign-off on a delivery claim a subcontractor staged, or reject it so the visit isn't billed.
Each claim needs two sign-offs from two different people before the visit is billed and the subcontractor's remittance is created.

### Who can do this
- Managers, company admins and platform admins of the claim's own organisation sign the coordinator leg (**Sign as coordinator**). A PRTCAS operator of that organisation is offered the PRTCAS leg (**Sign as PRTCAS**) while that leg is still open.
- Any of them can reject a claim that hasn't been decided. Auditor logins can't sign or reject.

### Before you start
- The claim is in the table at the top of **Subcontractor Claims**. Only claims waiting for review are listed.
- For an **Own workspace** claim, know the amount to approve: both people must agree the same amount and the same NDIS support item.
- The **Checks** column (ABN, insurance, agreement) is for your information. It doesn't stop a sign-off.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Subcontractor Claims** |
| Manager | No sidebar link (GAP-016). Open a **Subcontractor invoice submitted** notification, or use this guide's Take me there link. |

Page: `/admin/subcontractor-claims` · Table: the claims list at the top of the page

### Steps
1. Open **Subcontractor Claims**. `→ /admin/subcontractor-claims`
2. Find the claim in the table and read its **Visit**, **Amount**, **Sign-offs** and **Checks** columns.
3. Click **Sign as coordinator** on the row. If the row shows a reason and **Reject…** instead, you can only reject it.
4. In the dialog, check **Delivered in**, **Date / hours**, the support item and **Sign-offs**.
5. For an **Own workspace** claim, choose the **Fee tier** and check or type the **NDIS claimable amount (gross)**.
6. Click **Sign as coordinator** to sign, or click **Reject** to refuse the claim.

### What you see after
- "Coordinator sign-off recorded — PRTCAS must sign next." — the **Sign-offs** column marks your leg as done, and the claim waits for a PRTCAS operator.
- "Authorised{ at amount} — remittance created{, invoice number}." — both sign-offs are in. The visit is billed, and the subcontractor's remittance appears in **Billing Ops** (and under **Awaiting payment**, unless it is on hold).
- "Claim rejected — this visit won't be billed." — the claim leaves the list. For a **PRTCAS space** claim, its shift is rejected too.
- "Coordinator sign-off recorded{ at amount}. The amount changed, so the earlier sign-off was cleared — {PRTCAS} must sign at the new amount." — you changed the amount on an **Own workspace** claim that PRTCAS had already approved.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "You signed the coordinator leg: another person must sign the PRTCAS leg" | You have already given the coordinator sign-off on this claim. | Wait for a PRTCAS operator to sign. |
| "Only a PRTCAS operator can sign the PRTCAS leg" | Someone else gave the coordinator sign-off, and only the PRTCAS leg is open. | A PRTCAS operator signs it. You can still reject the claim with **Reject…**. |
| "Both sign-offs are in: the visit is waiting to be billed" | A **PRTCAS space** claim has both sign-offs, but billing hasn't created the remittance yet. | Check the shift's alerts for the reason billing stopped. |
| "No active plan of the participant covers the visit date ({date}), so this claim can't be billed." | No active plan covers the visit date, so the claim can't be signed. | Add or correct the participant's plan for that date, or reject the claim. |
| "More than one active plan of the participant covers the visit date ({date}), so it isn't clear which plan to bill." | Two or more active plans overlap on the visit date. | Leave one active plan for that date, or reject the claim. |
| "The participant's plan is NDIA-managed, so the claim needs an NDIS support item" | The visit has no support item that is in the price guide on its date. | Ask the subcontractor to set the visit's support item, or reject the claim. |
| "The visit is now {status}, not completed" | The visit changed after it was claimed (for example it was cancelled), so the claim can't be authorised. | Reject the claim, or correct the visit first. |
| "Enter an amount above $0.00." | The **NDIS claimable amount (gross)** box is empty or not above zero. | Type the amount to approve. |
| "This claim has already been decided — the list has been refreshed." | Someone signed the last leg or rejected the claim while you had it open. | Check the refreshed list. |
| "The visit is already billed on invoice {number}: correct it through the invoice, not the claim." | You tried to reject a **PRTCAS space** claim whose visit is already on an invoice. | Correct it on the invoice instead. |
| "Auditor logins can't sign off deliveries." | You are signed in with an auditor login. | Sign in with your own manager or admin login. |

### Rules behind it
- The button follows the server: a PRTCAS operator is offered the PRTCAS leg while it is open; otherwise managers and admins are offered the coordinator leg. Nobody is offered a second leg on the same claim. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"when coalesce(_is_operator, false) and _prtcas_by is null then 'prtcas'"`
- A **PRTCAS space** claim is signed through its shift, and its amount is what the shift bills; billing the shift creates the remittance. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Space (BR-1): the shift's two legs (authorize_shift) are the only gate"`
- On an **Own workspace** claim both people sign the same amount: a different amount clears the earlier sign-off, and a changed support item clears both. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"A different amount: the earlier sign-off was for another amount, so it no longer counts."` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"a different item clears both"`
- When both have signed an **Own workspace** claim, the invoice, the remittance, the NDIA claim draft or plan-manager review, and the budget debit are created together or not at all. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"the invoice, remittance, NDIA draft or plan-manager review and budget debit are created all or nothing"`
- The **Fee tier** you choose is recorded with the remittance for reporting. It doesn't change the fee. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"the recorded tier is descriptive only (_fee_pct is ignored)"`
- A claim whose participant plan can't be billed on the visit date can't be signed at all, first sign-off included. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"a claim that can't be billed as it stands is not signed at all"`
- Rejecting a **PRTCAS space** claim also rejects its shift, so the shift can't be billed. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"the shift is rejected too, so its own billing refuses it"`
- Before signing, the server checks the visit still exists, is completed and is for the same participant. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"The visit is now %s, not completed"`
- Known limit: on a **PRTCAS space** claim, the first sign-off records the amount current when you click, not the one you saw when the page loaded. — *Source:* `docs/business-rules.md` · `"a space claim's sign-off is recorded for the amount and item current when it is"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"A space claim signed from the claims list still records the"`
- The **Checks** column only changes the colour of its tag; it doesn't block anything. — *Source:* `src/pages/SubcontractorClaims.tsx` · `"<Tag tone={chk.ok ? "neutral" : "accent"}>{chk.label}</Tag>"`

### Related
- [Authorise a subcontractor's shift (coordinator sign-off)](#authorise-a-subcontractors-shift-coordinator-sign-off)
- [Pay or release a subcontractor remittance](#pay-or-release-a-subcontractor-remittance)

### Help guide
```help-guide
id: sign-subcontractor-claim
version: 1
keywords: [delivery claim, sign as coordinator, reject claim, subcontractor claim, own workspace, fee tier]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /admin/subcontractor-claims
```

## Pay or release a subcontractor remittance

### What it's for
Record that you've paid a subcontractor its share of an authorised visit, or release the compliance holds that stop it being paid.
ProtectorCare doesn't move the money: you transfer it from your bank, then record it here.

### Who can do this
- [Tier 2](../../_glossary.md#tier-1-tier-2) users: managers, company admins and platform admins of the organisation the remittance belongs to. A platform admin of another organisation is refused.
- Every payment step needs a session verified with MFA ([AAL2](../../_glossary.md#aal2)).
- With Tier 2 dual approval on, two different Tier 2 users are needed: one requests the payment and the other pays it.
- Releasing holds needs a Tier 2 user who isn't part of that subcontractor.

### Before you start
- Turn on MFA and verify this session with it. Without it, **Request payment** and **Mark paid** stay greyed out (GAP-033).
- Transfer the subcontractor's share from your bank first. **Mark paid** only records the transfer.
- With Tier 2 dual approval on, you need a second Tier 2 user who also uses MFA. The note above the list says which applies.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Billing Ops**, then scroll to **Subcontractor remittances** |
| Manager | No sidebar link (GAP-016). Use this guide's Take me there link, or **Pay in Billing Ops (2 approvers)** on a remittance under **Awaiting payment** in **Subcontractor Claims**. |

Page: `/admin/billing-ops` · Section: **Subcontractor remittances**. When dual approval is off, **Mark paid** is also on each remittance under **Awaiting payment** on `/admin/subcontractor-claims`.

### Steps
1. Open **Billing Ops** and scroll to **Subcontractor remittances**. `→ /admin/billing-ops`
2. If a row shows **on hold**, and the subcontractor's compliance faults have been dealt with, click **Release holds**, then **Yes, release holds**.
3. If the note above the list says your second factor is needed, click **Verify with MFA** and enter your code.
4. With dual approval on, click **Request payment** on the row, then **Yes, request it**.
5. The second Tier 2 user transfers the money, then clicks **Approve & mark paid** and **Yes, mark paid**.
6. With dual approval off, transfer the money, then click **Mark paid** and **Yes, mark paid**.

### What you see after
- "Payment requested — a second Tier 2 approver with MFA must now pay it." — the row says it is awaiting a second approver, and your button reads **Waiting for a second approver**. Click **Withdraw** to cancel your request.
- "Remittance marked paid" — the remittance is recorded as paid and leaves the list.
- "Holds released ({count} compliance fault{s} resolved) — remittances returned to pending" — every open compliance fault of that subcontractor is marked resolved, and its held remittances can be paid.
- "Payment request withdrawn." — the remittance is back to waiting for a request.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Verify with MFA first" | The button is greyed out because this session wasn't verified with MFA. | Click **Verify with MFA** in the note above the list, or turn MFA on in Settings. |
| "Couldn't mark paid: {reason}" | The server refused the payment. The reason follows the colon. | Use the rows below. |
| "This needs a session verified with two-factor authentication." | Your session isn't verified with MFA. | Sign in again with your code, then try again. |
| "A second Tier 2 approver must approve this — not the person who requested or first approved it." | You requested this payment, so you can't also pay it. | A different Tier 2 user pays it. |
| "Request the payment first — a second Tier 2 approver then pays it." | Dual approval is on and the payment wasn't requested, or a later adjustment of the shift cleared the request. | Click **Request payment** again. |
| "This remittance was superseded by a later adjustment of the same shift. Pay the latest re-posted amount instead." | The shift's amount was adjusted, and this row was replaced. | Click **Refresh** and pay the newer row. |
| "This remittance is on hold: {reason}. Resolve the compliance faults first." | The subcontractor has unresolved compliance faults. | Deal with the faults, then click **Release holds**. |
| "You cannot release compliance holds on your own organisation" | You belong to the subcontractor whose holds you tried to release. | Someone outside that subcontractor must release them. |
| "Couldn't load the payment approval policy, so payments are unavailable: {message}" | The page couldn't tell whether dual approval is on, so it shows no payment buttons. | Reload the page. |
| "Approval policy unavailable" | The same problem, shown on **Subcontractor Claims** under **Awaiting payment**. | Reload the page. |

### Rules behind it
- Only Tier 2 users of the remittance's own organisation can request, pay or withdraw, platform admins included. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"Own tenant only, platform_admin included"`
- Paying always needs an MFA-verified session, whether dual approval is on or off. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"IF NOT public._is_aal2() THEN RAISE EXCEPTION 'mfa_required'"`
- With dual approval on, a payment needs a request first, and the person who requested it can't pay it. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"IF v_self THEN RAISE EXCEPTION 'second_approver_required'"` ; `supabase/migrations/20261002050000_tier2_dual_approval.sql` · `"if not public._dual_factor_on() then raise exception 'dual_factor_off'; end if;"`
- Dual approval is one switch for the whole platform. It is on unless a PRTCAS operator turns it off. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"('dual_factor_override', 'true'::jsonb)"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"create or replace function public.prtcas_set_dual_factor(_on boolean)"`
- A new remittance is put on hold when its subcontractor has two or more unresolved compliance faults in the last 90 days, and a held remittance can't be paid. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Two or more unresolved compliance faults in the last 90 days."` ; `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"This remittance is on hold: %. Resolve the compliance faults first."`
- **Release holds** resolves every open fault of that subcontractor in your organisation and returns its held remittances to pending. For a platform admin it resolves the subcontractor's faults and releases its held remittances in every organisation. You can't release your own organisation's holds. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"update public.provider_remittances set status = 'pending', updated_at = now()"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"and (v_platform or tenant_id = v_tenant);"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"You cannot release compliance holds on your own organisation"`- A shift whose remittance was adjusted settles as one net amount across all its unpaid rows. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"An adjusted shift settles its net across all unpaid rows at once"`
- **Mark paid** only changes the remittance's status to paid; it moves no money. — *Source:* `supabase/migrations/20261002050300_tier2_remittance_tenant_mfa_exports.sql` · `"SET status = 'paid', paid_at = now(), paid_by = v_uid, updated_at = now()"`
- By default nothing checks that the funder has paid before you record a remittance as paid. Check that yourself first. — *Source:* `supabase/migrations/20260816140000_phase5_claiming_gates.sql` · `"require_funder_payment_before_remittance boolean not null default false"`
- A negative row (a reversal after an adjustment) is recovered from the subcontractor, not paid: its buttons say **Request recovery sign-off**, **Approve & mark recovered** or **Mark recovered**. — *Source:* `src/pages/BillingOps.tsx` · `"Request recovery sign-off"`
- Each row shows the gross amount, the fee percentage and amount PRTCAS keeps, and the amount to remit. — *Source:* `src/pages/BillingOps.tsx` · `"fee {r.platform_fee_pct}%"`

### Not available
> By default nothing checks that the funder has paid before you record a remittance as paid, and no screen turns that check on. Confirm the funder's payment yourself first. (NEW-staff-admin-finance-56)

> **Billing Ops** names each subcontractor only as **Provider** and a short code. To see the subcontractor's name, use **Awaiting payment** on **Subcontractor Claims**. (NEW-staff-admin-finance-55)

> The fee percentage written in the Subcontractor Claims page description isn't confirmed. Go by the fee shown on each remittance row. (GAP-070)

> **Release holds** asks for no MFA and no second approver, unlike paying, and it makes the held money payable straight away. Check that the subcontractor's compliance faults really are dealt with before you release. (NEW-staff-admin-finance-57)

### Related
- Guide `turn-on-mfa`
- [Sign or reject a subcontractor delivery claim](#sign-or-reject-a-subcontractor-delivery-claim)
- [Restrict or release a payee](#restrict-or-release-a-payee)

### Help guide
```help-guide
id: pay-subcontractor-remittance
version: 1
keywords: [remittance, pay subcontractor, mark paid, mfa, second approver, release holds, on hold]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /admin/billing-ops
lead: ProtectorCare doesn't send the money. Transfer it from your bank, then record it here.
```

## Approve coordination time for billing

### What it's for
Turn draft coordination time into an invoice, priced at the NDIS Coordination of Supports rate.
The draft entries come from the time coordinators log in Client Management.

### Who can do this
- Managers, company admins and platform admins. The route admits only them, and only they can write coordination entries and invoices.

### Before you start
- Draft entries exist. They are created when a manager or admin picks a participant in the **Coordinating** bar in Client Management: time counts while that participant stays selected, and each call counts from **Start call** to **End call**.
- Each entry is priced when the time is logged, from the published NDIA price catalogue, not your organisation's Price Guide. An entry with no price shows **No rate** and can't be billed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Billing Ops**, then **Coordination billing** |
| Manager | No sidebar link (GAP-016). Use this guide's Take me there link. |

Page: `/admin/billing-ops` · Section: **Coordination billing**

### Steps
1. Open **Billing Ops** and find **Coordination billing**. `→ /admin/billing-ops`
2. Check the entry: participant, minutes, support item and amount.
3. Click **Approve & bill**.
4. Check the participant, minutes and amount in the confirmation, then click **Yes, bill it**.

### What you see after
- "Coordination time billed" — an invoice with the INV-COORD prefix is created for the amount, due in 14 days. A draft NDIS claim is added, the participant's Coordination budget is debited, and the entry leaves the list.
- If the participant has no active Coordination budget, nothing is debited, and you see the same message.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No rate" | The entry was priced at $0.00, because the published NDIA price catalogue had no price for support item 07_002_0106_8_3 on the day the time was logged, or the price couldn't be looked up. Your organisation's Price Guide isn't used, so adding the item there changes nothing. | It can't be re-priced on this screen. Contact ProtectorCare support. |
| "Couldn't bill: {reason}" | Billing was refused. When the reason is `not_draft`, someone else billed this entry first. | For `not_draft`, click **Refresh**. For any other reason, contact ProtectorCare support. |
| "invoice {number} was created but the entry could not be marked billed" | The invoice was created, but the entry is still listed as a draft. | Don't click **Approve & bill** again: that would create a second invoice for the same time. Contact ProtectorCare support. |
| "Couldn't load coordination billing: {message}" | The list couldn't be read. | Click **Refresh**. |

### Rules behind it
- Coordination time bills the participant picked in the **Coordinating** bar. Time on their records counts only while you are active (it stops after 2 minutes idle), and a session or call under 10 seconds isn't billed. — *Source:* `src/pages/ClientManagement.tsx` · `"Coordinator time bills the SELECTED participant"` ; `src/hooks/use-coordinator-session.ts` · `"const IDLE_TIMEOUT_MS = 120000;"` ; `src/hooks/use-coordinator-session.ts` · `"const MIN_SESSION_SECONDS = 10;"`
- Each entry is priced at the national price for support item 07_002_0106_8_3 in ProtectorCare's copy of the published NDIA price catalogue, on the day the time is logged. Your organisation's Price Guide isn't used. If the catalogue has no price, or the lookup fails, the entry is priced at $0.00. — *Source:* `src/hooks/use-coordinator-session.ts` · `"07_002_0106_8_3"` ; `src/hooks/use-coordinator-session.ts` · `"_geography: "national","` ; `supabase/migrations/20260718250000_ndis_papl_catalogue.sql` · `"FROM ndis.papl_catalogue c"` ; `src/hooks/use-coordinator-session.ts` · `"unitPrice = Number(cap) || 0;"`
- **Approve & bill** creates the invoice (due in 14 days), adds a draft NDIS claim and marks the entry billed. Only a draft entry can be billed. — *Source:* `src/lib/coordination-billing.ts` · `"INV-COORD"` ; `src/lib/coordination-billing.ts` · `"14 * 86400000"` ; `src/lib/coordination-billing.ts` · `"Auto-generated from approved coordination time."` ; `src/lib/coordination-billing.ts` · `"not_draft"`
- The budget debit and the NDIS claim draft are best effort: if either fails, the entry is still billed and the success message still shows. — *Source:* `src/lib/coordination-billing.ts` · `"Coordination budget debit failed (non-fatal)"` ; `src/lib/coordination-billing.ts` · `"Coordination NDIS claim draft failed (non-fatal)"`
- Only managers, company admins and platform admins can write coordination entries. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"'coordinator_billing_entries', 'tenant_ccss_credentials'];"`

### Not available
> **Approve & bill** is several separate saves, not one. If the budget debit or the draft NDIS claim fails, the entry is still billed and "Coordination time billed" still shows. The invoice it creates doesn't name the participant either. (NEW-staff-admin-finance-52, NEW-staff-admin-finance-53)

> An entry priced at $0.00 shows **No rate** for good: no screen can re-price or remove it. (NEW-staff-admin-finance-54)

### Related
- [Pay or release a subcontractor remittance](#pay-or-release-a-subcontractor-remittance)

### Help guide
```help-guide
id: approve-coordination-billing
version: 1
keywords: [coordination billing, 0106, coordinator time, approve and bill, coordination of supports]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /admin/billing-ops
```

## Restrict or release a payee

### What it's for
Hold plan-manager payment runs for a payee's ABN until the restriction is released.
A release needs an MFA-verified session and, while dual approval is on, a second Tier 2 approver.

### Who can do this
- Managers, company admins and platform admins can restrict a payee. Restricting needs no MFA and no second person.
- Releasing needs an MFA-verified session. With dual approval on, one person requests the release and a different one approves it.

### Before you start
- Have the payee's ABN. Payment runs match payees by ABN, so a restriction without one holds nothing.
- To release a payee, verify your session with MFA first (GAP-033).
- With dual approval on, a second manager or admin with MFA must approve the release.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Finance** → **Restricted payments** |
| Manager | No sidebar link (GAP-016). Use this guide's Take me there link. |

Page: `/admin/restricted-payments`

### Steps
1. Open **Restricted payments**. `→ /admin/restricted-payments`
2. Click **+ Restrict a payee**.
3. Fill in **Payee**, **ABN** (11 digits) and **Reason**.
4. Click **Restrict**.
5. To release it later, click **Release (needs 2nd approver)** on the payee's card (**Release** when dual approval is off).
6. Type what was resolved, then click **Request release** (or **Release**).
7. A different manager or admin with MFA clicks **Approve release** on the same card.

### What you see after
- "Payee restricted — payment runs will hold them. Audit-logged." — the payee's card shows **Restricted** and how much is held. When invoices are held, **View held invoices** lists them.
- "Release requested — awaiting a second Tier 2 approver with MFA." — the card shows **Awaiting 2nd approver**. Your own button reads **Waiting for a second approver**.
- "Release approved — payments can go out on the next run. Audit-logged." — the card shows **Cleared**.
- "Released — normal payment terms restored. Audit-logged." — dual approval is off, so your release took effect straight away.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That ABN is already under restriction." | A live restriction for this ABN already exists. | Use the existing card. |
| "An ABN has 11 digits." | The ABN isn't 11 digits. | Check the ABN and type it again. |
| "This needs a session verified with two-factor authentication." | Your session isn't verified with MFA. | Sign in again with your code, then request or approve the release. |
| "A different Tier 2 approver must approve" | You requested this release, so you can't approve it. | Ask another manager or admin to approve it. |
| "A second Tier 2 approver must approve this — not the person who requested or first approved it." | The server refused your approval of your own request. | Ask another manager or admin to approve it. |
| "This payee is no longer restricted." | Someone released it already. | Reload the page. |
| "No release has been requested yet." | The release request was withdrawn or never made. | Reload the page and request the release. |
| "No ABN recorded — payment runs match payees by ABN" | The restriction has no ABN, so it holds nothing. | Restrict the payee again with its ABN. |

### Rules behind it
- A restriction is enforced on plan-manager payment runs: a run line for a restricted ABN is refused. It doesn't hold subcontractor remittances in Billing Ops. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"Nothing is paid to a restricted payee: a plan-manager payment batch refuses the line."` ; `src/pages/admin/RestrictedPayments.tsx` · `"plan-manager payment runs refuse them"`
- The ABN must have 11 digits, and an ABN can have only one live restriction at a time. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if v_abn is not null and length(v_abn) <> 11 then raise exception 'invalid_abn'; end if;"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"raise exception 'already_restricted';"`
- Any manager, company admin or platform admin can restrict a payee, without MFA. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'"`
- Requesting a release always needs MFA. With dual approval on it only records the request; with it off, the payee is released at once. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"if public._dual_factor_on() then"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;"`
- The person who requested a release can't approve it. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"if r.release_requested_by = v_uid then raise exception 'second_approver_required'"`
- Held invoices are invoices from that ABN that were received and aren't in a payment run yet. They go out on the next run after the release. — *Source:* `src/pages/admin/RestrictedPayments.tsx` · `"Invoices from this ABN received and not yet in a payment run."`
- Every restriction and release is written to the audit log. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"'payment_restricted', 'payment_restrictions'"`

### Not available
> A restriction holds only plan-manager payment runs. It doesn't stop a subcontractor remittance to the same business being requested or marked paid in **Billing Ops**. (NEW-staff-admin-finance-51)

### Related
- [Pay or release a subcontractor remittance](#pay-or-release-a-subcontractor-remittance)
- Guide `turn-on-mfa`

### Help guide
```help-guide
id: restrict-payee
version: 1
keywords: [restricted payee, hold payments, release, restrict payee, abn, payment restriction]
roles: [platform_admin, company_admin, manager]
prtcasOnly: false
modules: []
surface: desktop
route: /admin/restricted-payments
```
