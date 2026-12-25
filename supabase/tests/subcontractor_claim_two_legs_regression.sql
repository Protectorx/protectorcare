-- Subcontractor claim review: one gate, two people, money once (20261029120000_subcontractor_claim_two_legs). Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Fixture: the PRTCAS tenant T (created as the platform tenant when there is none); mgr / mgr2 = managers, adm =
-- company_admin (a PRTCAS operator: company_admin of the platform tenant), op = platform_admin of T; out = a manager with
-- no tenant; t2mgr = a manager of another tenant. ent = an approved BR-1 space subcontractor (owner own, space worker
-- e_space) delivering to Alice; e_sub = a worker of subcontractor P1 (no claim, the control). leg = a legacy own-tenant
-- subcontractor (tenant T1, admin t1adm, workers emp_a with a provider link and emp_b without) delivering to mirror
-- clients of Pat (ndia_managed, with an older CANCELLED plan_managed plan too), PatPM (plan_managed, plan manager on the
-- platform), PatPend (classification pending), PatNone (no plan) and PatSelf (self_managed). Visits are 2 h x $100
-- with a geofence-verified check-in, submitted by the subcontractor (pending_review) unless a pin says otherwise.
--
-- Pins:
--   A1  _subcontractor_claim_next_leg is server-only; get_subcontractor_review_claims / review_subcontractor_claim are
--       executable by authenticated and not by anon; bill_completed_shift stays server-only
--   K1  the claim's two legs can't be the same person (table CHECK)
--   Q1  the shift-authorisation queue no longer lists a staged space visit, and still lists a subcontractor shift
--       without a claim; Q1b nor a mirror-client visit, staged or not (in T1's own queue)
--   Q2  get_subcontractor_review_claims: model, amounts, legs, signed_by_me and next_leg_for_me per caller (space and
--       mirror)
--   O1  owner rule: a PRTCAS company_admin gives the PRTCAS leg on a shift; O2 a PRTCAS manager can't
--   S1  space, claim legs first: one manager's sign-off records the coordinator leg only (no invoice line, remittance or
--       debit) [F2]; S1b the same person can't sign again; S1c another manager can't sign the PRTCAS leg; S1d a space
--       authorisation refuses a typed amount; S1e a PRTCAS company_admin's sign-off authorises and bills it, and the claim
--       ends authorized with that remittance; S1f every other biller then adds nothing: one invoice line, one remittance,
--       one budget debit, one NDIS claim after the week is issued, no claim invoice [F1]; S1g the final signer is
--       recorded
--   S2  space, shift legs first (claim pending_review): billing authorises the claim with the remittance; the claim
--       review then refuses (already_reviewed); one line / remittance / debit [F1]
--   S3  space, shift legs given while the claim is still a draft: not billed (claim_not_submitted); after the
--       subcontractor submits, the sweeper bills it once and the claim is authorized
--   S4  space reject: the claim and the shift are rejected; both legs on the shift afterwards still don't bill it
--       (claim_rejected)
--   S5  RSC-5 space: a cancelled visit can't be authorised (it can be rejected); S5b nor one moved to another participant
--   S6  RSC-8: a NULL decision (and 'approve') is refused
--   S7  RSC-3: a manager with no tenant, another tenant's manager and the space owner are refused
--   S8  a space claim authorised by the claim review before 20261029120000 (it raised its own invoice) is never billed
--       again through the shift (billed_through_prtcas_claim) [F1, legacy rows]
--   S11 a PRTCAS operator who signed the PRTCAS leg first can't sign the coordinator leg too (space), and is not
--       offered it; M11 the same on a mirror claim
--   S9  a space visit billed through its shift before its claim was reviewed: the review links the claim to that
--       billing's remittance (authorized, no second money); S10 such a claim can't be rejected
--   W1  a staged visit awaiting review is not an unauthorised delivery: not billed (awaiting_claim_review), no liability,
--       no contractor fault, no alert; W1b the same for a draft claim before any sign-off; W2 the hourly sweeper doesn't
--       scan staged-not-ready or mirror visits
--   M1  mirror: one manager's sign-off records a leg and the amount, no money [F2]; M1b the same person can't sign again;
--       M1c another manager can't sign the PRTCAS leg; M1d a different amount from the PRTCAS operator clears the other leg
--       [RSC-1]; M1e the other person agreeing creates the money once: invoice total = line total, remittance linked to
--       the invoice with the flat fee, one NDIA draft, one budget debit, claim authorized by the final signer; the
--       cancelled older plan is not used [RSC-4]; M1f every step is audited; M1g nothing more bills it
--   M2  RSC-9: an amount that rounds to 0.00 is refused; $100 over 3 h bills one line of exactly $100
--   M3  RSC-2: a failure while creating the money (price cap enforced on the NDIA draft) refuses the whole authorisation
--       and nothing persists; an overflowing amount is refused at the first leg
--   M4  RSC-4: a pending classification and M4b no plan covering the date refuse the authorisation; M4d so does an
--       active engagement whose claim route is 'none'
--   M5  RSC-5 mirror: a cancelled visit and M5b one moved to another participant's mirror can't be authorised
--   M6  RSC-6: free text is never the support item — an NDIA claim with only free text is refused; M6b a self-managed
--       one bills with no item and no NDIA draft; M6c a service type that is a current PAPL item is used
--   M7  RSC-7: the plan-managed route queues the plan-manager review of PRTCAS's invoice
--   M8  F3: a mirror-client shift is never billed in the subcontractor's tenant (not even with a care plan there, nor by
--       the sweeper); M8b authorize_shift refuses it (billed_through_prtcas_claim)
--   M9  F4: the subcontractor editing its shift doesn't reverse or supersede PRTCAS's remittance
--   M10 mirror reject is recorded and audited
--   R1  RSC-11: record_funder_payment refuses a caller with no tenant; R2 a future date; R3 it is audited
--
-- Review round 1 (findings MP-1..MP-5, AUTHZ-1..AUTHZ-5, C1..C5). More fixture: emp = an in-tenant employee (no staff
-- role); aud1 / aud2 = auditor logins (the auditor role / an auditor_assignments row), each a dedicated auditor login
-- as task #5 (20261029130000) requires: no other role, so no staff role either (aud1 stamped into T as its session
-- leaves it, aud2 a bare login with a requested assignment); aud3 = a
-- manager with only an auditor_session_started audit row, which is no auditor marker (round 2, U3); PatTwo = a
-- participant with two active plans; ent2 = a second space subcontractor (its own subcontractor invoice, for the
-- accounting push).
--   A1  (also) resolve_invoice_participant and every new helper are server-only
--   S1h the space authorisation is audited: both leg rows, and the authorised row by the final signer, who is recorded
--       with both signers on the claim [AUTHZ-3]; S2b the same when billing runs inside authorize_shift; S9b the link
--       to an existing billing records the shift's signers and the caller as billed_by
--   L1  the list gives no leg for a cancelled visit and says why (the review's refusal) [AUTHZ-4]; L2 the leg refusals
--       in blocked_reason are the review's messages; L3 another tenant's manager lists none of T's claims; L4 an
--       in-tenant user with no staff role lists nothing
--   N1  an in-tenant user with no staff role can't authorise or reject [C3]
--   S5c a space visit taken out of the subcontractor's space can't be authorised [C3]
--   B1  the list shows exactly what billing bills when attendance differs from the roster [MP-1, C2]; B2 a signer's
--       attendance edit after their leg clears both legs (shift_authorization_reset, changed attendance); B2b the PRTCAS
--       sign-off then records a leg only (nobody bills an amount nobody saw); B2c the list shows the new amount, and the
--       re-signed visit bills exactly it
--   B3  native pre-authorisation before delivery still bills after check-in and check-out (no claim); B3b a space
--       visit authorised before delivery keeps its legs and bills once submitted
--   D1  MP-2: a mirror visit already on a live invoice in the subcontractor's tenant is not staged; D2 a staged one
--       can't be authorised (already billed in the subcontractor's own workspace) and can be rejected
--   I1  MP-3: free text in the mirror shift's item column is no item (an NDIA claim is refused); I2 the PAPL item is
--       snapshotted at the first sign-off and listed; I3 a different item at a later sign-off clears the other leg
--       (item_reset, audited, no money); I4 the re-signed claim bills the agreed item [AUTHZ-2]
--   M1h a mirror first sign-off without an amount is refused; M4c two active plans covering the date refuse the money
--       (ambiguous_engagement) [C3]; M7b the PRTCAS operator as final signer is reviewed_by [C4]
--   U1  AUTHZ-1: an auditor login (the auditor role or an assignment row) is refused every leg on a shift and every
--       authorise / reject on a space and a mirror claim (auditor_login_cannot_sign, 42501); U2 it is listed no leg
--       (a dedicated auditor login holds no staff role, so its claims list is empty)
--   F1  C5: a billing failure inside authorize_shift is reported as billing {billed:false, reason:billing_failed} with
--       no error text (the alert keeps it); F2 C1: the claim review reports billing_reason billing_failed
--   T1  AUTHZ-3: a space claim whose shift already has both legs is billed by a retry: 'billing_retried' while it fails
--       (not leg_recorded), the list says both sign-offs are in; once billed the claim records the later signer as
--       reviewed_by, both signers, and the retrier as billed_by
--   P5  MP-5: after a post-billing correction the claim points at the live rebill; the subcontractor accounting push
--       sends the live amount, a delivery reconciled to nothing has no line, and the paid rebill posts (not adjusted)
--   P5b once money has moved, a further correction leaves the claim on its paid row, which is flagged adjusted
--   H1  _shift_billable_amount: attendance hours, cents-rounded total, one occurrence for a non-hourly unit (PAPL row
--       current at the visit date, else the tenant price guide), else the rostered span (overnight too); H2 _papl_item_at: only a PAPL item current at the date; H3 _later_leg_signer picks the later
--       sign-off (a tie: the billing actor when they signed, else the PRTCAS leg); H3b a coordinator signing last is
--       reviewed_by
--   B2d each attendance change that moves the billed or supported hours (worked_hours, check_in, check_out, overrun
--       approval, shift_id, a row added or removed) clears a staged visit's legs; a notes edit does not; B2e a change on
--       a visit nobody has signed writes no reset; B2f after both legs with a failed billing it puts the shift back to
--       pending (not billable unsigned); B4 an invoiced visit's legs stay (its money follows the invoice)
--   S5d a claim whose visit was deleted can't be authorised; S5e it can still be rejected
--   W2  (also) a completed mirror-client visit with no claim is not scanned by the sweeper [C4]
--   W3  (replaced by X2 in round 2: a visit whose invoice was deleted is billed again only after two fresh sign-offs)
--   S1i the final signer's note is kept on an authorised space claim
--
-- Review round 2 (findings R1-1..R1-5, AZ1-F1..F3, R1-C1..C7). More fixture: PatEnded (its only active plan ended
-- before the visit) and PatLater (its only active plan starts after it); the fixture has no double booking of a
-- worker (R1-C7: ms16 no longer overlaps ms2).
--   B5  R1-1: a space visit signed before delivery keeps its legs through check-in and check-out (no claim yet), but
--       an overrun approved while its claim is still a draft clears them (attendance), and after the subcontractor
--       submits nothing bills it (awaiting_claim_review, no liability)
--   G1  R1-2: a tenant price-guide unit change of a staged visit's item clears its legs (price_guide, audited) and the
--       list shows the new amount; the PRTCAS sign-off then records a leg only; G1b deleting or adding the item's
--       price-guide row, or changing its effective date, item number or tenant (either way), clears them too; G1c a
--       price-only change (the same unit), or another tenant's row, does not; G1d an invoiced visit keeps its legs (and
--       another item's visit its own); G1e a visit whose claim is still a draft is reset too
--   X1  R1-3: removing a billed space visit's line clears its legs (invoice_removed) and reopens its claim
--       (pending_review, audited); billing it again waits for two fresh sign-offs (awaiting_claim_review, no
--       liability), which bill the corrected amount once, with the claim on the live rebill; X2 the same when the
--       invoice is deleted (the sweeper does not bill it again on its own); X3 cancelling the invoice is not a release
--       (legs and claim stay, the visit is not billed again), X3b deleting its live link is; X2b a deleted invoice
--       restored bills the visit again, and its claim, reopened, is linked to the payable rebill after two fresh
--       sign-offs; X4 a mirror claim is not
--       reopened by a shift link of its visit; X5 once paid, a visit billed again keeps its claim on the paid row; X1
--       (also) deleting a released history link changes nothing
--   U3  AZ1-F1: an audit_logs auditor_session_started row does not make an ordinary login an auditor login: it is
--       offered and signs its leg
--   I3  (now) AZ1-F2: after the visit's item changed, the list shows the new item with no sign-off counting, and the
--       next call records no leg (item_changed, both legs cleared, audited); I5 the same with the PRTCAS operator
--       signing first (the list too)
--   E1  AZ1-F3: an engagement that can't be billed (pending classification, no plan, no claim route, two plans, no
--       NDIA item) refuses the first sign-off too, and the list gives the same reason as blocked_reason (M4, M4b, M4c,
--       M4d, M6, I1); E2 R1-C2: a plan that ended before the visit, or starts after it, does not cover it; a plan of
--       another programme does not make it ambiguous (PatSelf, M6b)
--   C1  R1-C1: PRTCAS operator first at one amount, coordinator at another: the operator's leg is cleared (by and at),
--       no money
--   F3  R1-C3: a remittance failure on a staged visit rolls its billing back (billing_failed, no line, link or debit,
--       claim pending_review, alert), and a retry bills it cleanly once; F3b a shift with no claim is still billed with a
--       remittance_failed alert
--   F4  R1-C5: a failing retry that is the visit's first billing attempt raises the billing_failed alert
--   W4  R1-C3: when the sweeper's first billing of a staged visit fails at its remittance, nothing persists and the
--       sweeper raises the billing_failed alert; the next run bills it once; W4b a failing shift with no claim stays a
--       warning in the sweeper (no alert from it)
--   H4  _claim_payable_remittance: the claim's own row while live, else the latest live original or rebill of the
--       delivery in the shift's tenant (no superseded row, reversal, other tenant's row or older live row); X2 (also)
--       the re-signed visit's last sign-off given from the shift: billing itself puts the claim on the live rebill
--   X6  R1-3: the dispute correction path (issued, disputed, reverted to draft, the visit's line removed) releases the
--       visit like any removal: legs cleared, claim reopened, billing it again waits for two fresh sign-offs
--   P5c R1-5: a rebill created after the subcontractor's invoice was pushed posts as adjusted (P5: one created before
--       the push does not)
--   V1  R1-C4: the mirror fee is the flat umbrella fee whatever _fee_pct says; B2g an attendance row moved onto a signed
--       staged visit clears its legs; S5f a space claim whose visit is in another tenant can't be authorised (defence in
--       depth: the space-partition guard keeps space visits in the PRTCAS tenant)
--   R1-C5 pins: billing_reason is null on first sign-offs; the authorised responses carry invoice_number (and the
--       mirror one approved_gross and leg); the list shows no item for free text before any sign-off
--   H1  (also) zero worked hours bill the rostered span; a future-dated PAPL row, and another tenant's price-guide row,
--       don't set the unit; the price guide's 'Hour' is unit H; with two current PAPL rows the newest wins
--
-- Review round 3 (findings F-A, F-B; decisions D1..D5). More fixture: e_in = an in-house worker; TL_PG_PRE_ITEM = a
-- second price-guide-only item; PatRev = a participant whose only active plan is under review.
--   N2  D1: tenant staff can't insert a per-shift invoice (source_type client_shift or shift), point an invoice at a
--       shift (its type and id, or only its type), or move one to another shift (42501), and a refused write changes
--       nothing; an ordinary edit of one, server code (as postgres) and a SECURITY DEFINER function still can
--   H5  _shift_on_live_invoice: a live weekly line counts; a per-shift invoice row, a released link and a link on a
--       deleted invoice don't
--   X7  D1 (atk8): a billed space visit with a per-shift invoice row naming it: removing its line still clears the legs
--       and reopens the claim, and billing it again (overrun approved, the row deleted, bill_selected_shifts) waits for
--       two fresh sign-offs; X7b (atk8b) before billing, an overrun approved behind such a row clears the PRTCAS
--       operator's sign-off (overrun) and the manager's records a leg only; G1f nor does such a row shield a staged
--       visit from a price-guide change
--   B2d (now) D2: an attendance change clears a signed visit's legs only when it makes it bill more (a raise, a row
--       added, moved off or removed so the roster applies), audited attendance or overrun; a decrease, a check-in or
--       check-out time, a note or an overrun approval that bills the same keeps them; B2f a shorter visit after both
--       legs keeps them, a raise clears them; B4 a raise on an invoiced visit keeps them; B5 the overrun is audited as
--       'overrun'
--   P1  D2 (atk1 v1): a space visit pre-authorised on its shift card (no claim yet): an approved 6 h row added through
--       RLS clears both legs (attendance, by the manager), and the completed visit isn't billed; P2 (atk1 v3) the
--       worker's 8 h check-out (held at the roster) keeps them, the manager's overrun approval clears them (overrun)
--   P3  D2: a pre-authorisation survives a shorter visit (and a staff edit that bills the same); (round 4, D7) a
--       check-out 24 minutes over the roster, inside the roster guard's tolerance, clears it on a shift with no claim,
--       which then bills nothing (D8: awaiting_reauthorisation) until two fresh sign-offs bill the 2.4 h; P4 a staff
--       raise after the check-out clears it; P4b so do hours written on an open row; P5 a second check-in's check-out (4 h) clears
--       it; P6 an open row moved onto the visit and closed is no check-out; P7 nor one closed with an overrun approved
--   P8  D2: a sign-off given on a completed visit covers exactly its amount (a later 18-minute check-out clears it)
--   P9  D2: a subcontractor's shift with no claim, and P10 an in-house shift, holding a leg: a raise clears it
--   A1  (also) one review_subcontractor_claim (with _seen_item); shift_authorized_amounts is server-only (no client
--       grant, RLS on) and carries the auditor write block
--   H6  shift_authorized_amounts: what a sign-off covers (the roster before delivery: exactly what the shift bills
--       then), re-recorded at a later leg (a completed visit: its amount), removed with the legs, recorded for a shift
--       inserted holding legs; a shift holding a leg with no record fails closed
--   G2  D2: a pre-authorised shift's price-guide item: a price-only change or a new effective date keeps the legs, a
--       unit change clears them whether it bills more or less
--   BS1 D3 (atk6): bill_selected_shifts with an in-house visit and a staged visit whose remittance fails: the in-house
--       visit bills, the other is {shift_id, billed:false, reason:billing_failed, error} with nothing kept and a
--       billing_failed alert; billed 1, not_billed 1
--   I6  D4: on a mirror claim whose item changed, a caller who doesn't say what they were shown, was shown the old item,
--       or states no amount records nothing (item_changed); one shown the new item who states the amount records
--       their leg on it in one call (leg_recorded, item_reset, both audit rows), and the other person's sign-off bills
--       that item; I7 "no item" is '': null is not "no item", '' for a visit that now has an item is stale, '' for one
--       that has none records the leg on no item; L5 the list's item_changed (true then, false for a space claim, an
--       unsigned or unchanged mirror claim)
--   E3  D5 (E7b): a plan under review is no active plan: the first sign-off is refused and the list says why
--   W2  (also) D5 (S4): the sweeper doesn't scan a staged visit signed on its shift while its claim is a draft
--
-- Review round 4 (verifier F1..F5; decisions D7..D9). More fixture: PatR4 = a participant of T with its own plan from
-- long before the window (the round-4 visits are hers, so nobody is double-booked), allocated to the space
-- subcontractor; e_r4s = a space worker with his own login (wk: the WorkerPortal path, through RLS); e_r4p = a worker of
-- subcontractor P1 (no claim) with a valid screening document and a mobile session (the real worker_mobile_check_in /
-- worker_mobile_clock_out); her space visits are in a month no other pin uses, so their subcontractor invoice holds
-- only them.
--   R1  D7 through the real mobile RPCs (a shift with no claim, signed on the shift card before delivery): the check-in
--       keeps both legs; an on-time check-out and an early one keep them and the clock-out bills $200 / $150; a
--       check-out 20 minutes late (2.33 h on a 2 h roster) clears them (attendance) and its clock-out bills nothing
--   R2  D7 (verifier A6) the WorkerPortal path, a 30-minute space visit shown $50: the worker's own check-out at 59
--       minutes ($98) clears both legs (attendance); once completed and submitted it bills nothing
--       (awaiting_claim_review) until two fresh sign-offs on the claims list, which bill $98 once; R2b a WorkerPortal
--       check-in and early check-out keep them and the visit bills $175
--   R3  D7 (verifier staff close) one of the signers (mgr) closes the worker's open row through RLS at 2.5 h: both legs
--       cleared (attendance, by mgr), nothing billed until two fresh sign-offs, which bill $250 once
--   R4  D7 (verifier F2 / CA11) cumulative: a 1.2 h check-out and a second check-in keep the legs, the second
--       check-out (2.2 h in all) clears them; R4b the cover is the amount at the sign-off, not re-recorded by a shift
--       edit: after a 1.5 h check-out and a notes edit, a raise back to 2 h keeps them, 2.01 h ($201) clears them;
--       R4c no tolerance at all: on a $1/h shift a 0.01 h check-out over the roster (one cent) clears them, and on a
--       $67.56/h shift so does 0.01 h (68 cents)
--   R5  D8 the 20-minute-late shift of R1 (a subcontractor's, no claim): clock-out billing, bill_selected_shifts and
--       bill_completed_shift say awaiting_reauthorisation (exactly {shift_id, billed, reason}), with no liability,
--       unauthorized_subcontractor alert, contractor fault or liability audit row, and the marker is server-only
--       (shift_awaiting_reauthorisation: no client grant, RLS on, auditor block); W2 (also) the sweeper doesn't scan it;
--       R5b a raised, pre-authorised shift billed again after two fresh sign-offs bills the raised amount and is no
--       longer awaiting; R5c never authorised: a delivery with no sign-off, and one whose only leg (coordinator or
--       provider) was cleared by a reset, are still unauthorised deliveries (liability, alert, fault, audit row), and a forged reset audit row
--       (any login with a tenant can write one) changes nothing; R5d a rejection after a reset ends the wait (today's
--       unauthorised delivery); R5e an in-house shift whose legs were cleared still bills (the sweeper, W2); P2 / G2
--       (also) an overrun or price-guide reset of an authorised shift marks it too, saying what changed (and who)
--   D9  (verifier F3) BS1 (also) the billing_failed alert is high; RV3 a padded _seen_item (spaces around the item,
--       or only spaces for "no item") is the item it names; SI2 a legacy per-shift invoice row still stops
--       bill_completed_shift billing the visit again (existing); SI4 and it still stops the claim review rejecting a
--       space claim (already billed on invoice ...)
--
-- Review round 5 (verifier F1..F5, O1; decisions D11..D14). More fixture: PatR5 = a participant of T with her own plan,
-- each of her visits on a day of its own (d5 + n); e_r5a = a worker of subcontractor P1 (no claims), e_r5p2 = a worker
-- of a second subcontractor (P5B), e_r5in / e_r5in2 = in-house workers, e_r5s = a space worker. Every sign-off of the
-- suite now sends the amount the Shift authorisations card shows (tl_seen: what the shift bills now).
--   Y1  D11 (verifier F1, delete then sweeper): a P1 visit with no claim, signed before delivery ($200) and billed at
--       $200; mgr raises it to 2.4 h through RLS while it is invoiced (the legs stay), then deletes the draft (RLS):
--       the release clears the legs (invoice_removed, by mgr) and marks the shift awaiting re-authorisation; the
--       hourly sweeper bills nothing (no line, link or live remittance, no liability, alert or fault); two fresh
--       sign-offs shown $240 bill $240 once (one line, one live remittance), the cover $240, no longer awaiting
--   Y2  D11 (remove line, then bill_selected_shifts): exactly {billed:0, not_billed:1, results:[{shift_id, billed:false,
--       reason:awaiting_reauthorisation}]}, nothing billed; two fresh sign-offs bill $240 once
--   Y3  D11 (overrun approved after billing, line removed, re-billed): a 3 h check-out held at the roster bills $200;
--       the overrun approved while invoiced keeps the legs; after the line is removed nothing bills until two fresh
--       sign-offs, which bill $300 once
--   Y4  D11 the check at the money point itself (the cover lowered as postgres: a change no trigger saw): the sweeper's
--       billing call clears the legs (amount_at_billing, no user) and says exactly awaiting_reauthorisation, nothing
--       billed and nothing recorded against the subcontractor; Y5 a unit that differs and Y6 no record of what the
--       legs cover do the same through bill_selected_shifts (by mgr); Y8 an in-house shift's legs are cleared too and
--       it bills as before ($200); Y9 a shift holding one leg is cleared and is an unauthorised delivery (no marker);
--       YSP a staged space visit (claim draft) is cleared and waits for its claim review (awaiting_claim_review, not
--       claim_not_submitted); RV5 the claim review sends authorize_shift the visit's amount itself (0 with no price): a
--       space claim on a visit with no price is still signed and rejected from the claims list
--   Y10 D11 a release runs the check for every shift that holds a leg: an in-house shift raised while invoiced loses
--       its legs when its line is removed (and bills $240 again); Y11 a visit lowered while invoiced keeps them and
--       bills the $150 again
--   Q5  D12 the Shift authorisations list returns hours, unit and total as billing works them out (2.33 h / H / $233.00
--       for a visit checked out 20 minutes late; the roster before delivery; no total with no price; one occurrence of
--       a per-occurrence item), with exactly the sixteen columns, for authenticated and service_role only; AS1 one
--       authorize_shift (uuid, text, boolean, text, numeric), the same grants
--   AS2 D12 a client caller must say what it was shown: no amount (to sign or to reject) is amount_required (22023), a
--       cent more or less is amount_changed (23514), and neither records anything (no leg, rejection, audit row or
--       cover); AS3 the amount shown (to the cent) records the leg and the cover is that amount, which the second
--       sign-off then bills; AS4 a service_role or postgres session may leave it out, and an amount it does send is
--       checked; AS5 a shift with no price is shown no total and is signed at 0; AS6 an authorised shift answers
--       already:true (with any amount; without one, amount_required) and records nothing
--   SC1 D13 (verifier O1) a price edit of an authorised shift by staff (a notes edit first changes nothing): the scope
--       reset marks it awaiting re-authorisation ('price', by mgr) and billing records no liability, alert or fault;
--       two fresh sign-offs bill $220 once; SC2 a time edit and SC3 a support-item edit the same ('time',
--       'support item'); SC4 (verifier F3) moving an authorised visit to another subcontractor's worker clears it with
--       no wait: an unauthorised delivery of that subcontractor (liability, alert, fault against P5B); SC5 the same
--       after a reset had marked it (the move ends the wait); SC6 a reset visit moved to an in-house worker stays
--       P1's and keeps waiting; SC7 a scope reset of a shift holding one leg is no wait (an unauthorised delivery);
--       SC8 a reset in-house shift then delivered only by attendance of P1's worker (P1 recorded as the deliverer) ends
--       the wait: P1's unauthorised delivery
--   TL11 D14 one fresh leg after a reset does not end the wait: still awaiting_reauthorisation, no liability
--   AT2 D14 hours written on an open row (2.0 h, the cover: kept), then that row closed at 2.4 h, clear the legs
--
-- Review round 6 (verifier F1..F5; decisions D17..D20). More fixture: PatR6 = a participant of T with her own plan,
-- her visits in the month after PatR4's (d6 + n, a day each), delivered by e_r6a (a worker of subcontractor P1, no
-- claims); TL_R6_EACH_ITEM (per occurrence) and TL_R6_HOUR_ITEM (hourly) are price-guide-only items at $100. Every
-- sign-off of the suite now also sends the support item the card shows (tl_seen_item: '' for none).
--   Q5  (now) eighteen columns; AS1 (now) one authorize_shift (uuid, text, boolean, text, numeric, text)
--   IT1 D17 the list shows the item each visit bills on and its name: a PAPL item (its PAPL name), a price-guide-only
--       item (its price-guide name), none (null), free text (trimmed, no name)
--   IT2 D17 a client caller must say which item it was shown: none (to sign or to reject, an authorised shift too) is
--       item_required (22023), after amount_required, and nothing is recorded; a server session may leave it out, and
--       an item it does send is checked (item_changed); its leg covers the item worked out under the lock, and a leg
--       written by server code directly covers the item too
--   IT3 D17 (verifier F1, end to end): the card read at $100 on an hourly item, another manager then moves the visit
--       to a per-occurrence item at the same $100 (nobody had signed, nothing to clear): the sign-off on the item shown
--       is refused (item_changed 23514, its detail naming both items) with nothing recorded; after the list is read
--       again both sign the new item (one padded: trimmed), the cover holds it, and the visit bills on it once;
--       IT3b "no item" is '': '' (or spaces) signs a visit with none, an item for it is item_changed, '' for a visit that
--       has one is item_changed, free text signs as shown, and a rejection on the item shown is recorded (its audit row
--       says the item; on the stale item it is item_changed too)
--   IT4 D20 (verifier F4) a card amount with cents ($152.55): the list shows it, exactly that signs and bills once,
--       153 and 152.5 are amount_changed with the detail the app reads ("The shift now bills 152.55; the amount shown
--       was 153.")
--   IT5 D18 (verifier F5) the cover is what the signer sent, not worked out again: with the visit's hours raised to
--       2.4 h between the check and the coordinator leg (a change landing in that window), the leg covers the $200 mgr
--       sent; adm, shown $240, then clears it (amount_at_sign_off, by adm) and gives a first leg; mgr's fresh sign-off
--       at $240 bills $240 once; IT6 the same clearing when the first leg covered another item
--   IT7 D17 billing on another item than the legs covered clears them at the money point (amount_at_billing):
--       awaiting_reauthorisation, nothing billed; IT7b null-safe (a cover with no item, a visit on one: cleared by an
--       attendance change that bills less); IT8 an item edit while invoiced (same unit, same total) keeps the legs
--       until the line is removed, which clears them (invoice_removed, marked, by mgr); nothing bills until two fresh
--       sign-offs on the new item bill it once
--   IT10 D20 (verifier F3) the release trigger's DELETE arm: a manager's hard delete of the draft holding a raised,
--       pre-authorised visit clears its legs at the delete (invoice_removed, marked, by mgr; no link left), and billing
--       it then waits (awaiting_reauthorisation)
--   IT12 D18 the amount check locks the shift row before it reads anything, signed or not (an attendance edit of an
--       unsigned visit leaves this transaction's lock on the shift row, which a concurrent sign-off waits on)
--   IT13 D17/D18 a visit with no price yet (the card shows no total): its item is checked as well (item_changed), and the
--       leg covers the 0 its signer sent on the item sent
--   IT14 D18 the unit the cover holds is the one worked out with the check, not again after the leg write: a unit change
--       of the visit's item landing in that window leaves the cover at what mgr was shown ($200 hourly); adm, shown
--       $100 per occurrence, clears it (amount_at_sign_off) and gives a first leg
--   IT15 D17 the item's name is the PAPL item's even when the tenant's price guide names it otherwise, and an item of
--       spaces is no item ('' signs it)
--   IT16 D18 after a second sign-off clears the first leg (amount_at_sign_off), the same person may give the other leg as
--       a first one (op, platform_admin: coordinator, then PRTCAS); IT17 a leg written by server code directly records
--       the item the visit bills on again, even when an earlier cover named another
--
-- Review round 7 (scenario matrix F1, F2; verifier F1..F3; decisions D21..D24). More fixture: PatR7 = a participant of T
-- with her own plan, her visits a day each from d7 (ten weeks before w2's week; each one whose draft is deleted alone
-- in its billing week), delivered by e_r7a (a worker of subcontractor P1, no claims), e_r7in (in-house) and e_r7s (a
-- space worker); TL_R7_PG_ITEM (a price-guide-only item whose number and name are padded), TL_R7_BLANK_NAME (a blank
-- name), TL_R7_PAPL_ITEM (a PAPL item whose name is padded). shift_authorized_amounts now has one row per leg: tl_cover /
-- tl_covers read them; every earlier pin that read "the" cover reads both legs' (H6, P1, P3, R1, R2, R4b, R4c, Y1, Y4,
-- AS3, AS4, IT3, IT4) and expects the same amount on each.
--   H6  (now) D21 the later signer shown $150 after the first was shown $200: the first leg is cleared (amount_at_sign_off)
--       and the manager signs the $150 again; IT17 (now) the leg server code gives records its own cover, and the other
--       leg's cover is not rewritten
--   R7A D21 + D22 (matrix FB_plain, restored path): the restore of the deleted draft is refused naming the visit, with
--       nothing changed; the rest of the sequence ($220 coordinator, $120/h, $240 PRTCAS operator, bill selected) bills
--       nothing (awaiting_reauthorisation, one leg at $240)
--   R7B D21 (matrix, in-house cp sc ep sp rl bs): the PRTCAS operator shown $220 on an invoiced visit whose coordinator leg
--       covered $200 clears that leg (amount_at_sign_off, invoiced or not); it bills $220 once with only that leg;
--       R7C the item variant (cp sc ei sp rl bs): billed on the new item, the coordinator's leg on the old one cleared
--   R7D D21 an invoiced visit's lone coordinator leg ($200) is cleared by a PRTCAS sign-off shown $240; R7E one shown the
--       same $200 authorises it, and the coordinator's own cover row is not rewritten (same ctid)
--   R7W D22 a legacy invoice holding a mirror-client visit (no claim, a worker with no provider link) is not restored;
--       R7W2 nor one holding a visit authorised with no recorded signers (its leg columns emptied after the delete:
--       status only, server code or a legacy row), which billing then bills nothing (round 8, D25)
--   R7V D21 the second sign-off compares the other leg's cover in full: another unit at the same $100 clears it, so does a
--       held leg with no cover row; a shift authorised by server code without leg times gets a cover for each leg
--   R7F D21 any difference clears: a PRTCAS sign-off shown $180 (a shorter visit) after a $200 coordinator leg clears it;
--       both at $180 bill $180 once
--   R7G D22 a draft whose visit is still covered by both sign-offs restores as before (its line's item, written padded
--       before round 7, read by the same rule); R7H so does an in-house visit
--       without sign-offs; R7I an in-house visit restored at $200 loses a $180 sign-off (invoice_restored, by the
--       restorer) and its line is live again
--   R7J D22 one draft, an in-house visit and P1's whose sign-offs were cleared: with one fresh $220 leg (covering the
--       $200 line, but one leg) the restore is refused naming P1's visit only, nothing changed for either; the second leg
--       bills it on a new line, and the old draft can't be restored at all (23505)
--   X2b (now) D22 a space visit released from its deleted invoice (legs cleared, claim reopened): the restore is refused
--       naming it, nothing changed; two fresh sign-offs bill it on a new line (claim on the rebill), then 23505
--   R7S D22 (PatR7b) two current sign-offs that each cover $180 don't restore a $200 line (refused, nothing changed);
--       R7T nor does a visit whose claim was rejected, though both legs are given on its shift; R7U nor a subcontractor's
--       delivery moved to an in-house worker (P1 is still its recorded deliverer): two-person control, not BR-1
--   R7K D23 _support_item_code agrees with the shared fixture list (inlined below between $support_item_codes$ tags; the
--       same JSON as src/test/fixtures/support-item-codes.json, which a vitest check compares), and a padded PAPL item is
--       read as the item it names
--   R7L D23 (verifier F1) a tab-padded and an NBSP/BOM-padded item: listed as the PAPL item (name, hourly, $200), signed
--       with the card's item and with the raw padded text, billed once on the item shown (the budget debit in the item's
--       own bucket)
--   R7M D23 the shift-edit reset: padding added to an authorised visit's item keeps the sign-offs, a case change clears them
--   R7R D24 (verifier F3, B03) the list trims a padded price-guide or PAPL item name and shows a blank one as none (a
--       blank PAPL name gives way to the tenant price guide's); a
--       padded price-guide item number sets the unit; R7N its unit change clears that visit's sign-offs (price_guide),
--       and a staged space visit's of it (claim draft), and a billed visit of it carries the price guide's GST treatment
--   R7P D24 (verifier F2, R05) a space visit with no item signed by both from the claims list: billed once, both covers
--       and both audit rows with no item ('')
--   R7Q D24 (verifier F3, C07) item comparisons keep letter case: the card's item in another case is item_changed, and a
--       case change while invoiced clears the sign-offs when the line is removed
--   I6  (now) D23 the caller shown the new item sends it padded with an NBSP and a tab: still one call, leg_recorded
--
-- Review round 8 (verifier F1, F2; decisions D25, D26). More PatR7 visits, in weeks 5 and 6 from d7 (nothing deletes
-- their drafts).
--   R8A D25 (verifier F1, L05) a status without legs is not a sign-off, at the money point: P1's visit delivered, then
--       authorised by its status alone as postgres (no leg times; the leg trigger records a $200 cover per leg): billing
--       bills nothing (the status cleared, amount_at_billing; awaiting re-authorisation, no liability or alert), nor does
--       Invoicing (bill selected)
--   R8B the verifier's L05 sequence: P1's visit authorised by its status alone, then checked out 20 minutes late ($233):
--       the status cleared once (attendance), awaiting; billed nothing
--   R8C a staged space visit (claim submitted) authorised by its status alone: billing bills nothing
--       (awaiting_claim_review, the status cleared); two sign-offs from the claims list then bill it once at $200
--   R8D an in-house visit keeps BR-1: authorised by its status alone, billed $200 unsigned, its status cleared
--   R8E at the release: an invoiced P1 visit whose leg columns were emptied (status alone, a legacy row) loses the
--       status when its line is removed (invoice_removed), awaits re-authorisation and is billed nothing
--   R7W2 (now) at the restore: see above
--   R8F one sign-off and a status is one sign-off: P1's visit signed by the coordinator, then authorised by its status
--       as postgres (the PRTCAS leg held by the status alone): billing bills nothing (both legs cleared, amount_at_billing),
--       nor does Invoicing
--   R8H the mirror of R8F (verifier S03): P1's visit signed by the PRTCAS operator, then authorised by its status as
--       postgres (the coordinator leg held by the status alone): billing bills nothing (both legs cleared,
--       amount_at_billing), nor does Invoicing
--   R8G D26 (verifier F2, A19) the second sign-off compares the other leg's item exactly, letter case included: an
--       invoiced in-house visit with a lone coordinator leg on 'TL R8 Ab_Case', its item changed to 'TL R8 AB_CASE' while
--       invoiced (the leg stays): the PRTCAS operator's sign-off on 'TL R8 AB_CASE' clears the coordinator's leg
--       (amount_at_sign_off, by the operator) and is a first leg (pending)

\set ON_ERROR_STOP on
begin;

-- act as a user (transaction-local), or as postgres again
create or replace function pg_temp.tl_as(_uid uuid) returns void language plpgsql as $f$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
end $f$;
create or replace function pg_temp.tl_su() returns void language plpgsql as $f$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $f$;
-- round 5 (D12): the amount the Shift authorisations card shows for a shift, what it bills now (_shift_billable_amount;
-- 0 with no price), read as postgres whoever is acting: the app sends it back as authorize_shift's _seen_total
create or replace function pg_temp.tl_seen(_shift uuid) returns numeric language plpgsql as $f$
declare v_role text := current_setting('role'); v numeric;
begin
  perform set_config('role', 'postgres', true);
  select coalesce(b.total, 0) into v from public._shift_billable_amount(_shift) b;
  perform set_config('role', v_role, true);
  return v;
end $f$;
-- round 6 (D17): the support item the card shows for a shift (support_item_number: the item it bills on; '' when it
-- has none), read as postgres whoever is acting: the app sends it back as authorize_shift's _seen_item
create or replace function pg_temp.tl_seen_item(_shift uuid) returns text language plpgsql as $f$
declare v_role text := current_setting('role'); v text;
begin
  perform set_config('role', 'postgres', true);
  select coalesce(b.item, '') into v from public._shift_billable_amount(_shift) b;
  perform set_config('role', v_role, true);
  return v;
end $f$;
-- a sign-off that a later pin depends on (the app's: it sends the amount and item it showed): returns the result, or
-- {"error": ...} instead of aborting the suite
create or replace function pg_temp.tl_leg(_shift uuid, _role text) returns jsonb language plpgsql as $f$
begin
  return public.authorize_shift(_shift, _role, true, null, pg_temp.tl_seen(_shift), pg_temp.tl_seen_item(_shift));
exception when others then return jsonb_build_object('error', sqlerrm);
end $f$;
-- round 4: a rejection that a later pin depends on
create or replace function pg_temp.tl_reject(_shift uuid, _role text) returns jsonb language plpgsql as $f$
begin
  return public.authorize_shift(_shift, _role, false, 'tl rejected', pg_temp.tl_seen(_shift), pg_temp.tl_seen_item(_shift));
exception when others then return jsonb_build_object('error', sqlerrm);
end $f$;
create or replace function pg_temp.tl_sign(_claim uuid, _gross numeric) returns jsonb language plpgsql as $f$
begin
  return public.review_subcontractor_claim(_claim, 'authorize', _gross);
exception when others then return jsonb_build_object('error', sqlerrm);
end $f$;
create or replace function pg_temp.tl_sign_fee(_claim uuid, _gross numeric, _fee_pct numeric) returns jsonb language plpgsql as $f$
begin
  return public.review_subcontractor_claim(_claim, 'authorize', _gross, _fee_pct);
exception when others then return jsonb_build_object('error', sqlerrm);
end $f$;
-- an injected billing failure (F1, F2, T1): a trigger on invoice lines of chosen shifts raises
create or replace function pg_temp.tl_fail() returns trigger language plpgsql as $f$
begin raise exception 'injected billing fault'; end $f$;
-- a refusal's message and SQLSTATE, or 'ALLOWED' when the call went through
create or replace function pg_temp.tl_try(_sql text) returns text language plpgsql as $f$
begin
  execute _sql;
  return 'ALLOWED';
exception when others then return sqlstate || ' ' || sqlerrm;
end $f$;
-- round 6 (D20): the same with the refusal's detail, which the app reads (amount_changed, item_changed)
create or replace function pg_temp.tl_try_detail(_sql text) returns text language plpgsql as $f$
declare v_detail text;
begin
  execute _sql;
  return 'ALLOWED';
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  return sqlstate || ' ' || sqlerrm || ' | ' || coalesce(nullif(v_detail, ''), '-');
end $f$;
-- round 6 (D18): a change that lands between authorize_shift's check and its leg write (what another session's write
-- would be without the row lock): the visit's hours go up to 2.4 h as the coordinator leg is written
create or replace function pg_temp.tl_race() returns trigger language plpgsql as $f$
begin
  if new.coordinator_authorized_at is not null and old.coordinator_authorized_at is null then
    update public.client_attendance set worked_hours = 2.4 where shift_id = new.id;
  end if;
  return new;
end $f$;
-- ... and (IT14) the unit of the visit's (price-guide-only) item changes to per occurrence as the coordinator leg is written
create or replace function pg_temp.tl_race_unit() returns trigger language plpgsql as $f$
begin
  if new.coordinator_authorized_at is not null and old.coordinator_authorized_at is null then
    update public.ndis_price_guide set unit = 'Each' where tenant_id = new.tenant_id and support_item_number = new.ndis_support_item_number;
  end if;
  return new;
end $f$;
-- round 3: a rostered visit not delivered yet (as postgres); a geofence-verified check-in to it (an open attendance row,
-- _after the rostered start); the check-out the worker's app writes on that row; the shift's legs as text; how many
-- shift_authorization_reset rows carry a change
create or replace function pg_temp.tl_shift(_tenant uuid, _client uuid, _plan uuid, _emp uuid, _entity uuid, _d date,
                                            _start time, _end time, _item text) returns uuid
language plpgsql as $f$
declare v_s uuid;
begin
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, subcontractor_entity_id, shift_date,
                                    start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (_tenant, _client, _plan, _emp, _entity, _d, _start, _end, 'scheduled', 100, 'ndis', _item)
  returning id into v_s;
  return v_s;
end $f$;
create or replace function pg_temp.tl_checkin(_shift uuid, _after interval default interval '0') returns uuid
language plpgsql as $f$
declare v_a uuid;
begin
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  select cs.tenant_id, cs.client_id, cs.employee_id, cs.id, ((cs.shift_date + cs.start_time) at time zone 'UTC') + _after,
         c.latitude + 0.0001, c.longitude + 0.0001
    from public.client_shifts cs join public.clients c on c.id = cs.client_id where cs.id = _shift
  returning id into v_a;
  return v_a;
end $f$;
create or replace function pg_temp.tl_checkout(_att uuid, _hours numeric) returns void language plpgsql as $f$
begin
  update public.client_attendance
     set check_out = check_in + make_interval(secs => (_hours * 3600)::double precision), worked_hours = _hours
   where id = _att;
end $f$;
create or replace function pg_temp.tl_legs(_shift uuid) returns text language sql as $f$
  select coalesce(authorization_status, 'pending') || '|' || (coordinator_authorized_at is not null)::text || '|'
         || (provider_authorized_at is not null)::text
    from public.client_shifts where id = _shift;
$f$;
create or replace function pg_temp.tl_resets(_shift uuid, _changed text) returns int language sql as $f$
  select count(*)::int from public.audit_logs
   where entity_id = _shift and action = 'shift_authorization_reset' and new_data->'changed' = jsonb_build_array(_changed);
$f$;
-- round 7 (D21): what ONE leg covers ('total|unit|item', '-' for a missing part), null when that leg has no cover row;
-- both legs' covers as 'c=<cover>;p=<cover>' ('none' for a leg with no row); and that text for two equal covers
create or replace function pg_temp.tl_cover(_shift uuid, _leg text) returns text language sql as $f$
  select coalesce(x.total::text, '-') || '|' || coalesce(x.unit, '-') || '|' || coalesce(x.item, '-')
    from public.shift_authorized_amounts x where x.shift_id = _shift and x.leg = _leg;
$f$;
create or replace function pg_temp.tl_covers(_shift uuid) returns text language sql as $f$
  select 'c=' || coalesce(pg_temp.tl_cover(_shift, 'coordinator'), 'none') || ';p=' || coalesce(pg_temp.tl_cover(_shift, 'provider'), 'none');
$f$;
create or replace function pg_temp.tl_both(_total text, _unit text, _item text) returns text language sql as $f$
  select 'c=' || _total || '|' || _unit || '|' || coalesce(nullif(_item, ''), '-') || ';p=' || _total || '|' || _unit || '|' || coalesce(nullif(_item, ''), '-');
$f$;
-- round 7: a visit delivered as recorded (as postgres): one closed attendance row of _hours from the rostered start, then
-- completed (a space visit's claim is staged); the visit's live invoice lines ('count|amount|items'); everything a
-- restore could change for it (remittances, budget rows, invoice links, NDIA claims), as one text; and how the restore
-- refusal names it
create or replace function pg_temp.tl_deliver(_shift uuid, _hours numeric) returns void language plpgsql as $f$
begin
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  select cs.tenant_id, cs.client_id, cs.employee_id, cs.id, (cs.shift_date + cs.start_time) at time zone 'UTC',
         ((cs.shift_date + cs.start_time) at time zone 'UTC') + make_interval(secs => (_hours * 3600)::double precision), _hours,
         c.latitude + 0.0001, c.longitude + 0.0001
    from public.client_shifts cs join public.clients c on c.id = cs.client_id where cs.id = _shift;
  update public.client_shifts set status = 'completed', completed_at = now() where id = _shift;
end $f$;
create or replace function pg_temp.tl_live(_shift uuid) returns text language sql as $f$
  select count(*) || '|' || coalesce(sum(round(li.quantity * li.unit_price, 2))::text, '-') || '|'
         || coalesce(string_agg(coalesce(li.support_item_number, '-'), ',' order by li.created_at), '-')
    from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
   where li.shift_id = _shift and i.deleted_at is null and i.status::text <> 'cancelled';
$f$;
create or replace function pg_temp.tl_money(_shift uuid) returns text language sql as $f$
  select concat_ws('#',
    (select count(*) || ':' || coalesce(string_agg(pr.id::text || '/' || pr.entry_kind || '/' || pr.status || '/' || pr.gross_amount, ',' order by pr.id), '')
       from public.provider_remittances pr where pr.shift_id = _shift),
    (select count(*) || ':' || coalesce(string_agg(bl.id::text || '/' || bl.entry_type || '/' || bl.amount, ',' order by bl.id), '')
       from public.budget_ledger bl where bl.shift_id = _shift),
    (select count(*) || ':' || coalesce(string_agg(l.id::text || '/' || coalesce(l.released_reason, 'live') || '/' || (l.released_at is null)::text, ',' order by l.id), '')
       from public.invoice_shift_links l where l.shift_id = _shift),
    (select count(*)::text from public.ndis_claims nc where nc.shift_id = _shift));
$f$;
-- round 8 (D25): what billing wrote for a visit, as counts 'remittances|budget debits|invoice links|NDIA claims' (the
-- budget commitment a rostered visit carries is not billing)
create or replace function pg_temp.tl_billed(_shift uuid) returns text language sql as $f$
  select (select count(*) from public.provider_remittances pr where pr.shift_id = _shift)::text || '|'
         || (select count(*) from public.budget_ledger bl where bl.shift_id = _shift and bl.entry_type = 'debit')::text || '|'
         || (select count(*) from public.invoice_shift_links l where l.shift_id = _shift)::text || '|'
         || (select count(*) from public.ndis_claims nc where nc.shift_id = _shift)::text;
$f$;
create or replace function pg_temp.tl_visit_label(_shift uuid) returns text language sql as $f$
  select format('%s on %s %s–%s', c.name, to_char(cs.shift_date, 'FMDD Mon YYYY'), left(cs.start_time::text, 5), left(cs.end_time::text, 5))
    from public.client_shifts cs join public.clients c on c.id = cs.client_id where cs.id = _shift;
$f$;
-- round 3 (D4): a sign-off that says which support item the caller's row showed
create or replace function pg_temp.tl_sign_seen(_claim uuid, _gross numeric, _seen text) returns jsonb language plpgsql as $f$
begin
  return public.review_subcontractor_claim(_claim, 'authorize', _gross, null, null, null, _seen);
exception when others then return jsonb_build_object('error', sqlerrm);
end $f$;
-- round 3 (D1): server code (SECURITY DEFINER) may still create a per-shift invoice
create or replace function pg_temp.tl_definer_shift_invoice(_tenant uuid, _shift uuid, _no text) returns uuid
language plpgsql security definer as $f$
declare v uuid;
begin
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (_tenant, _no, 'draft', 0, 0, 0, 'client_shift', _shift) returning id into v;
  return v;
end $f$;
-- a delivered visit (as postgres): rostered, checked in at the client's address, completed (stages a claim)
-- From 1 January 2027 a platform worker needs a current clearance for NDIS supports (20261223235300). The suite's own
-- platform workers (space, provider-linked and legacy) hold one, so what is tested here is the claim path, whatever the
-- date. Called as the owner after each round adds workers.
create or replace function pg_temp.tl_clear_platform_workers() returns void language sql as $f$
  insert into public.screening_records (tenant_id, employee_id, state, check_number, expiry_date)
  select e.tenant_id, e.id, 'cleared', 'TL-' || left(e.id::text, 8), current_date + 1800
    from public.employees e
   where e.full_name like 'TL %' and public._works_through_platform(e.id)
     and not exists (select 1 from public.screening_records s where s.employee_id = e.id);
$f$;
create or replace function pg_temp.tl_visit(_tenant uuid, _client uuid, _plan uuid, _emp uuid, _entity uuid, _d date,
                                            _start time, _end time, _item text, _service text) returns uuid
language plpgsql as $f$
declare v_s uuid; v_lat numeric; v_lng numeric;
begin
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, subcontractor_entity_id, shift_date,
                                    start_time, end_time, status, unit_price, segment, ndis_support_item_number, service_type)
  values (_tenant, _client, _plan, _emp, _entity, _d, _start, _end, 'scheduled', 100, 'ndis', _item, _service)
  returning id into v_s;
  select latitude, longitude into v_lat, v_lng from public.clients where id = _client;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours,
                                        check_in_lat, check_in_lng)
  values (_tenant, _client, _emp, v_s, (_d + _start) at time zone 'UTC', (_d + _end) at time zone 'UTC',
          round((extract(epoch from (_end - _start)) / 3600.0)::numeric, 2), v_lat + 0.0001, v_lng + 0.0001);
  update public.client_shifts set status = 'completed', completed_at = now() where id = v_s;
  return v_s;
end $f$;

do $$
declare
  v_t uuid; v_t1 uuid; v_t2 uuid;
  v_mgr uuid; v_mgr2 uuid; v_adm uuid; v_op uuid; v_out uuid; v_own uuid; v_t1adm uuid; v_t2mgr uuid;
  v_alice uuid; v_bob uuid; v_pa uuid; v_pat uuid; v_pp uuid; v_patpm uuid; v_patpend uuid; v_patnone uuid; v_patself uuid;
  v_plan uuid; v_pment uuid;
  v_ent uuid; v_ent_prov uuid; v_e_space uuid; v_prov1 uuid; v_e_sub uuid;
  v_leg uuid; v_leg_prov uuid; v_emp_a uuid; v_emp_b uuid;
  v_m_pat uuid; v_m_patpm uuid; v_m_patpend uuid; v_m_patnone uuid; v_m_patself uuid;
  v_item text := '01_011_0107_1_1'; w2 date; v_si_other uuid;
  sp1 uuid; sp2 uuid; sp3 uuid; sp4 uuid; sp5 uuid; sp6 uuid; sp7 uuid; sp8 uuid; sp9 uuid; sp10 uuid; s_ctrl uuid;
  c8 uuid; c9 uuid; c10 uuid; v_cl public.subcontractor_shift_claims; sp11 uuid; c11 uuid; ms14 uuid; ms15 uuid; mc15 uuid;
  ms1 uuid; ms2 uuid; ms3 uuid; ms4 uuid; ms5 uuid; ms6 uuid; ms7 uuid; ms8 uuid; ms9 uuid; ms10 uuid; ms11 uuid;
  ms12 uuid; ms13 uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid;
  mc1 uuid; mc2 uuid; mc3 uuid; mc4 uuid; mc5 uuid; mc6 uuid; mc7 uuid; mc8 uuid; mc9 uuid; mc10 uuid; mc11 uuid;
  v_inv uuid; v_rem uuid; v_rem_row record; v_inv_row record; v_claim record; v_row record;
  j jsonb; j2 jsonb; v_n int; v_n2 int; v_txt text; v_num numeric; v_b boolean; v_uuid uuid;
  v_emp uuid; v_aud1 uuid; v_aud2 uuid; v_aud3 uuid; v_pattwo uuid; v_m_pattwo uuid; v_ent2 uuid; v_ent2_prov uuid;
  v_e_space2 uuid; v_who uuid; v_si uuid; v_rebill uuid; v_sql text; v_own2 uuid;
  sp12 uuid; sp13 uuid; sp14 uuid; sp16 uuid; sp17 uuid; sp_r uuid; sp_z uuid; s_pre uuid; s_fail uuid; s_aud uuid;
  ms16 uuid; ms17 uuid; ms18 uuid; ms19 uuid; ms20 uuid; ms21 uuid; ms22 uuid;
  c12 uuid; c13 uuid; c14 uuid; c16 uuid; c17 uuid; c_r uuid; c_z uuid; mc16 uuid; mc17 uuid; mc18 uuid; mc19 uuid; mc22 uuid;
  sp_w uuid; c_w uuid; v_inv2 uuid; sp_a uuid; c_a uuid;
  -- round 2
  v_patended uuid; v_patlater uuid; v_m_patended uuid; v_m_patlater uuid;
  ms23 uuid; ms24 uuid; ms25 uuid; ms26 uuid; ms27 uuid; ms28 uuid;
  mc23 uuid; mc24 uuid; mc25 uuid; mc26 uuid; mc27 uuid; mc28 uuid;
  sp_d uuid; sp_pg uuid; sp_rm uuid; sp_v uuid; sp_rf uuid; sp_nl uuid; sp_mv uuid; sp_tn uuid; sp_p uuid;
  c_d uuid; c_pg uuid; c_rm uuid; c_v uuid; c_rf uuid; c_nl uuid; c_mv uuid; c_tn uuid; c_p uuid;
  v_line uuid; v_att uuid; v_pg uuid; v_frac numeric; sp_x uuid; c_x uuid; sp_pg2 uuid; s_rf2 uuid; sp_rs uuid; c_rs uuid;
  sp_sw uuid; c_sw uuid; s_sw2 uuid; sp_dp uuid; c_dp uuid; sp_h4 uuid; c_h4 uuid;
  r_orig uuid; r_rev uuid; r_reb uuid; r_reb_sup uuid; r_other uuid;
  -- round 3
  v_case jsonb; v_att0 uuid; v_n3 int; v_txt2 text; v_txt3 text; v_txt4 text; v_txt5 text; j3 jsonb;
  v_e_in uuid; v_pg2 uuid; v_patrev uuid; v_m_patrev uuid; v_inv3 uuid; v_inv4 uuid; v_inv5 uuid; v_inv6 uuid;
  v_inv7 uuid; v_txt6 text; v_txt7 text; v_txt8 text;
  v_att2 uuid; v_item2 text := '01_010_0107_1_1'; v_row2 record;
  sp_f1 uuid; c_f1 uuid; sp_f2 uuid; c_f2 uuid; s_g1f uuid; s_g2 uuid;
  s_p1 uuid; s_p2 uuid; s_p3 uuid; s_p3b uuid; s_p4 uuid; s_p5 uuid; s_p6 uuid; s_p6b uuid; s_p7 uuid; s_p8 uuid;
  s_p4b uuid; s_p9 uuid; s_p10 uuid; s_h6 uuid; s_h6b uuid; s_bs_in uuid; s_bs_st uuid; c_bs uuid; s_s4 uuid;
  ms_i6 uuid; mc_i6 uuid; ms_i7 uuid; mc_i7 uuid; ms_rev uuid; mc_rev uuid;
  -- round 4
  v_patr4 uuid; v_e_r4s uuid; v_e_r4p uuid; v_wk uuid; v_tok text; v_now timestamp; d4 date;
  s_r1_on uuid; s_r1_early uuid; s_r1_late uuid; s_r2 uuid; s_r2b uuid; s_r3 uuid; s_r4a uuid; s_r4b uuid; s_r4c1 uuid; s_r4c2 uuid;
  s_r5b uuid; s_r5c1 uuid; s_r5c2 uuid; s_r5c3 uuid; s_r5d uuid; s_r5e uuid; s_si2 uuid; s_si4 uuid;
  c_r2 uuid; c_r2b uuid; c_r3 uuid; c_si4 uuid; ms_rv3a uuid; mc_rv3a uuid; ms_rv3b uuid; mc_rv3b uuid; v_inv8 uuid;
  -- round 5
  v_patr5 uuid; v_plan5 uuid; v_prov5b uuid; v_e_r5a uuid; v_e_r5p2 uuid; v_e_r5in uuid; v_e_r5in2 uuid; v_e_r5s uuid; d5 date;
  v_inv9 uuid; v_line2 uuid; v_line3 uuid;
  s_y1 uuid; s_y2 uuid; s_y3 uuid; s_y4 uuid; s_y5 uuid; s_y6 uuid; s_y8 uuid; s_y9 uuid; s_y10 uuid; s_y11 uuid; s_ysp uuid;
  s_q1 uuid; s_q2 uuid; s_q3 uuid; s_sc1 uuid; s_sc2 uuid; s_sc3 uuid; s_sc4 uuid; s_sc5 uuid; s_sc6 uuid; s_sc7 uuid;
  s_tl11 uuid; s_at2 uuid; s_q4 uuid; s_ysp2 uuid; c_ysp2 uuid; s_sc8 uuid;
  -- round 6
  v_patr6 uuid; v_plan6 uuid; v_e_r6a uuid; d6 date; v_inv10 uuid; v_line4 uuid;
  s_it1 uuid; s_it2 uuid; s_it3 uuid; s_it4 uuid; s_it5 uuid; s_it6 uuid; s_it7 uuid; s_it8 uuid; s_it9 uuid;
  s_it10 uuid; s_it11 uuid; s_it12 uuid; s_it13 uuid; s_it14 uuid; s_it15 uuid; s_it16 uuid; s_it17 uuid;
  -- round 7
  v_patr7 uuid; v_plan7 uuid; v_e_r7a uuid; v_e_r7in uuid; v_e_r7s uuid; d7 date; v_cov text; v_cov2 text; v_codes jsonb;
  v_code jsonb; v_item3 text := '01_015_0107_1_1'; v_ctid tid; v_inv11 uuid; v_inv12 uuid; v_inv13 uuid; v_inv14 uuid;
  v_inv15 uuid; v_line5 uuid; v_line6 uuid; c_r7p uuid;
  s_r7a uuid; s_r7b uuid; s_r7c uuid; s_r7d uuid; s_r7e uuid; s_r7f uuid; s_r7g uuid; s_r7h uuid; s_r7i uuid; s_r7j uuid;
  s_r7k uuid; s_r7l uuid; s_r7m uuid; s_r7n uuid; s_r7o uuid; s_r7p uuid; s_r7q uuid; s_r7r uuid; s_r7s uuid;
  v_patr7b uuid; v_plan7b uuid; s_r7t uuid; s_r7u uuid; s_r7v uuid; s_r7w uuid; s_r7x uuid; c_r7u uuid; v_inv16 uuid;
  v_inv17 uuid; v_inv18 uuid; v_bkt_core uuid; s_r7y uuid; s_r7z1 uuid; s_r7z2 uuid; s_r7z3 uuid; s_r7m1 uuid; s_r7w2 uuid;
  v_inv19 uuid; v_inv20 uuid; v_line7 uuid;
  -- round 8
  s_r8a uuid; s_r8b uuid; s_r8c uuid; s_r8d uuid; s_r8e uuid; s_r8f uuid; s_r8h uuid; s_r8g uuid; c_r8c uuid; v_line8 uuid;
  fails text := '';
begin
  -- ---- fixtures (as postgres) -----------------------------------------------------------------------------------
  select id into v_t from public.tenants where is_platform;
  if v_t is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('TL PRTCAS', 'tl-' || substr(md5(random()::text), 1, 8), 'enterprise', true)
      returning id into v_t;
  end if;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now())
    on conflict do nothing;
  insert into public.tenants (name, slug, plan, timezone) values ('TL Legacy Sub', 'tls-' || substr(md5(random()::text), 1, 8), 'starter', 'UTC')
    returning id into v_t1;
  insert into public.tenants (name, slug, plan, timezone) values ('TL Other Co', 'tlo-' || substr(md5(random()::text), 1, 8), 'starter', 'UTC')
    returning id into v_t2;
  v_mgr := gen_random_uuid(); v_mgr2 := gen_random_uuid(); v_adm := gen_random_uuid(); v_op := gen_random_uuid();
  v_out := gen_random_uuid(); v_own := gen_random_uuid(); v_t1adm := gen_random_uuid(); v_t2mgr := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'tl-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_mgr2, v_adm, v_op, v_out, v_own, v_t1adm, v_t2mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_mgr, v_t, 'TL Manager'), (v_mgr2, v_t, 'TL Manager Two'), (v_adm, v_t, 'TL PRTCAS Admin'), (v_op, v_t, 'TL Platform Admin'),
    (v_out, null, 'TL Outsider'), (v_own, null, 'TL Space Owner'), (v_t1adm, v_t1, 'TL Legacy Admin'), (v_t2mgr, v_t2, 'TL Other Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_mgr, 'manager'), (v_mgr2, 'manager'), (v_adm, 'company_admin'), (v_op, 'platform_admin'), (v_out, 'manager'),
    (v_own, 'provider'), (v_t1adm, 'company_admin'), (v_t2mgr, 'manager')
    on conflict do nothing;
  if not public.is_prtcas_operator(v_adm) or public.is_prtcas_operator(v_mgr) then
    raise exception 'fixture: adm must be a PRTCAS operator and mgr must not';
  end if;
  -- round 1: an in-tenant employee with no staff role, two auditor logins and a manager with a session audit row.
  -- (task #5 merge) An auditor login is a dedicated account (20261029130000): it holds no other role, and an assignment
  -- is issued only to a bare login (no role, no organisation, no membership, no worker record). aud1 holds only the
  -- auditor role and is stamped into T, as its session leaves it; aud2 is a bare login with a requested assignment
  -- (a requested assignment stamps nothing). Neither holds a staff role any more.
  v_emp := gen_random_uuid(); v_aud1 := gen_random_uuid(); v_aud2 := gen_random_uuid(); v_aud3 := gen_random_uuid();
  v_own2 := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'tl-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_emp, v_aud1, v_aud2, v_aud3, v_own2]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_emp, v_t, 'TL Employee'), (v_aud1, v_t, 'TL Auditor (role)'), (v_aud2, null, 'TL Auditor (assignment)'),
    (v_aud3, v_t, 'TL Auditor (session)'), (v_own2, null, 'TL Space Owner Two')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_emp, 'employee'), (v_aud1, 'auditor'), (v_aud3, 'manager'), (v_own2, 'provider')
    on conflict do nothing;
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status) values (v_aud2, v_t, v_op, 'requested');
  if exists (select 1 from public.user_roles where user_id = v_aud1 and role <> 'auditor')
     or exists (select 1 from public.auditor_assignments where auditor_user_id = v_aud1)
     or exists (select 1 from public.user_roles where user_id = v_aud2)
     or public.get_user_tenant_id(v_aud1) is distinct from v_t then
    raise exception 'fixture: aud1 must hold only the auditor role (stamped into T) and aud2 only an assignment';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (v_t, v_aud3, 'auditor_session_started', 'auditor_assignment', '{"tier": 1, "access": "read_only"}'::jsonb);
  update public.claim_gate_config set require_funder_payment_before_remittance = false, remittance_days_after_funder_payment = 0,
                                      price_cap_mode = 'warn' where tenant_id = v_t;
  if not found then
    insert into public.claim_gate_config (tenant_id, require_funder_payment_before_remittance, remittance_days_after_funder_payment, price_cap_mode)
    values (v_t, false, 0, 'warn');
  end if;

  w2 := public.billing_week_start(current_date) - 14;

  -- participants (all at one address, so a check-in there is geofence-verified)
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Alice', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_alice;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Bob', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_bob;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_pat;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat PM', 'ndis', 'active', 'plan_managed', -33.790, 150.990, 150) returning id into v_patpm;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Pending', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patpend;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat None', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patnone;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Self', 'ndis', 'active', 'self_managed', -33.790, 150.990, 150) returning id into v_patself;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Two', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_pattwo;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Ended', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patended;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Later', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patlater;

  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_alice, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pa;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_alice, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture');
  -- Pat: an older CANCELLED plan_managed plan still covers the dates; the active ndia_managed plan governs
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, created_at)
  values (v_t, v_pat, 'ndis', 'ndis', 'cancelled', w2 - 60, current_date + 300, 100000, now() - interval '400 days') returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_pat, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', w2 - 60, 'regression fixture (cancelled plan)');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_pat, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pp;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pp, v_pat, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patpm, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patpm, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', w2 - 30, 'regression fixture');
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, ndis_registration_id)
  values (v_t, 'plan_management', 'TL Plan Managers', 'active', '4050012399') returning id into v_pment;
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_patpm, v_pment, 'pm', 'active');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patpend, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patpend, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'pending', w2 - 30, 'regression fixture');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patself, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patself, 1, 'ndis.self_managed', 'ndis', 'self_managed', 'active', w2 - 30, 'regression fixture');
  -- PatSelf also has an active aged-care plan over the same dates: another programme, so its NDIS engagement is still
  -- one plan (M6b bills it)
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patself, 'aged_care', 'aged_care', 'active', w2 - 30, current_date + 300, 100000);
  -- PatTwo: two active plans cover the same dates (ambiguous)
  for v_n in 1..2 loop
    insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
    values (v_t, v_pattwo, 'ndis', 'ndis', 'active', w2 - 30 + v_n, current_date + 300, 100000) returning id into v_plan;
    insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
    values (v_t, v_plan, v_pattwo, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30 + v_n, 'regression fixture (two plans)');
  end loop;
  -- round 2 (R1-C2): PatEnded's only active plan ended before its visit; PatLater's only active plan starts after it
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patended, 'ndis', 'ndis', 'active', w2 - 60, w2, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patended, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 60, 'regression fixture (plan ended)');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patlater, 'ndis', 'ndis', 'active', w2 + 10, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patlater, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 + 10, 'regression fixture (plan starts later)');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  select v_t, x, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true
    from unnest(array[v_alice, v_pat, v_patpm, v_patpend, v_patnone, v_patself, v_pattwo, v_patended, v_patlater]) x;
  -- round 2 (R1-2): an item with no PAPL row, whose unit comes from T's price guide
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_PG_SPACE_ITEM', 'TL price-guide space item', 'Each', 100, w2 - 60) returning id into v_pg;

  -- the BR-1 space subcontractor, approved through onboarding, with Alice and Bob allocated and one space worker
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_t, 'provider', 'TL Space Care Pty Ltd')
    returning id into v_ent;
  perform pg_temp.tl_as(v_mgr);
  perform public.record_onboarding_review(v_ent, 'approve', null);
  perform pg_temp.tl_su();
  select provider_id into v_ent_prov from public.business_entities where id = v_ent;
  if v_ent_prov is null then raise exception 'fixture: onboarding did not link the entity to a provider'; end if;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_ent, v_own, 'owner', true)
    on conflict (entity_id, user_id) do update set role = 'owner', active = true;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_ent_prov, v_alice, 'active'), (v_ent_prov, v_bob, 'active');
  insert into public.employees (tenant_id, full_name, is_active, provider_id, subcontractor_entity_id)
  values (v_t, 'TL Space Worker', true, v_ent_prov, v_ent) returning id into v_e_space;
  -- a second space subcontractor (its own subcontractor invoice: the accounting push, P5)
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_t, 'provider', 'TL Space Two Pty Ltd')
    returning id into v_ent2;
  perform pg_temp.tl_as(v_mgr);
  perform public.record_onboarding_review(v_ent2, 'approve', null);
  perform pg_temp.tl_su();
  select provider_id into v_ent2_prov from public.business_entities where id = v_ent2;
  if v_ent2_prov is null then raise exception 'fixture: onboarding did not link the second entity to a provider'; end if;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_ent2, v_own2, 'owner', true)
    on conflict (entity_id, user_id) do update set role = 'owner', active = true;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_ent2_prov, v_alice, 'active');
  insert into public.employees (tenant_id, full_name, is_active, provider_id, subcontractor_entity_id)
  values (v_t, 'TL Space Worker Two', true, v_ent2_prov, v_ent2) returning id into v_e_space2;
  -- the control: subcontractor P1's worker, no claim
  insert into ndis.providers (entity_name) values ('TL P1 Subcontractor') returning id into v_prov1;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'TL P1 Worker', true, v_prov1)
    returning id into v_e_sub;

  -- the legacy own-tenant subcontractor and its mirror clients
  insert into ndis.providers (entity_name) values ('TL Legacy Sub') returning id into v_leg_prov;
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'TL Legacy Sub Pty Ltd', 'TL Legacy Sub', 'active', v_leg_prov, v_t1) returning id into v_leg;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_leg, v_t1adm, 'owner', true);
  insert into ndis.provider_allocations (provider_id, participant_id, status)
  select v_leg_prov, x, 'active' from unnest(array[v_pat, v_patpm, v_patpend, v_patnone, v_patself, v_pattwo, v_patended, v_patlater]) x;
  select id into v_m_pat from public.clients where tenant_id = v_t1 and source_participant_id = v_pat;
  select id into v_m_patpm from public.clients where tenant_id = v_t1 and source_participant_id = v_patpm;
  select id into v_m_patpend from public.clients where tenant_id = v_t1 and source_participant_id = v_patpend;
  select id into v_m_patnone from public.clients where tenant_id = v_t1 and source_participant_id = v_patnone;
  select id into v_m_patself from public.clients where tenant_id = v_t1 and source_participant_id = v_patself;
  select id into v_m_pattwo from public.clients where tenant_id = v_t1 and source_participant_id = v_pattwo;
  select id into v_m_patended from public.clients where tenant_id = v_t1 and source_participant_id = v_patended;
  select id into v_m_patlater from public.clients where tenant_id = v_t1 and source_participant_id = v_patlater;
  if v_m_pat is null or v_m_patpm is null or v_m_patpend is null or v_m_patnone is null or v_m_patself is null or v_m_pattwo is null
     or v_m_patended is null or v_m_patlater is null then
    raise exception 'fixture: the allocations did not create the mirror clients';
  end if;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, provider_id) values (v_t1, 'TL Legacy Worker A', true, current_date - 200, v_leg_prov)
    returning id into v_emp_a;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t1, 'TL Legacy Worker B', true, current_date - 200)
    returning id into v_emp_b;
  perform pg_temp.tl_clear_platform_workers();

  -- the visits
  sp1 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2,      '09:00', '11:00', v_item, null);
  sp2 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 1,  '09:00', '11:00', v_item, null);
  sp4 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 3,  '09:00', '11:00', v_item, null);
  sp5 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 4,  '09:00', '11:00', v_item, null);
  sp6 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 5,  '09:00', '11:00', v_item, null);
  sp7 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 6,  '09:00', '11:00', v_item, null);
  sp8 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 7,  '09:00', '11:00', v_item, null);
  sp9 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 9,  '09:00', '11:00', v_item, null);
  sp10 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 10, '09:00', '11:00', v_item, null);
  sp11 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 11, '09:00', '11:00', v_item, null);
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_sub, w2 + 8, '13:00', '15:00', 'completed', 100, 'ndis', v_item) returning id into s_ctrl;

  ms1  := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2,      '09:00', '11:00', v_item, null);
  ms2  := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 1,  '09:00', '12:00', v_item, null);
  ms3  := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 2,  '09:00', '11:00', v_item, null);
  ms4  := pg_temp.tl_visit(v_t1, v_m_patpend, null, v_emp_b, null, w2 + 3,  '09:00', '11:00', v_item, null);
  ms5  := pg_temp.tl_visit(v_t1, v_m_patnone, null, v_emp_b, null, w2 + 4,  '09:00', '11:00', v_item, null);
  ms6  := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 5,  '09:00', '11:00', null, 'Garden maintenance');
  ms7  := pg_temp.tl_visit(v_t1, v_m_patself, null, v_emp_b, null, w2 + 6,  '09:00', '11:00', null, 'Garden maintenance');
  ms8  := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 7,  '09:00', '11:00', null, v_item);
  ms9  := pg_temp.tl_visit(v_t1, v_m_patpm,   null, v_emp_b, null, w2 + 8,  '09:00', '11:00', v_item, null);
  ms10 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 9,  '09:00', '11:00', v_item, null);
  ms11 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 10, '09:00', '11:00', v_item, null);
  ms12 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_a, null, w2 + 11, '09:00', '11:00', v_item, null);
  ms13 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 12, '09:00', '11:00', v_item, null);
  ms15 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 13, '09:00', '11:00', v_item, null);
  -- round 1 visits
  sp12 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 12, '13:00', '15:00', v_item, null);
  sp13 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 13, '09:00', '11:00', v_item, null);
  sp16 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 12, '09:00', '11:00', v_item, null);
  sp17 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 13, '13:00', '15:00', v_item, null);
  sp_r := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space2, v_ent2, w2 + 4, '13:00', '15:00', v_item, null);
  sp_z := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space2, v_ent2, w2 + 5, '13:00', '15:00', v_item, null);
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_sub, w2 + 11, '13:00', '15:00', 'completed', 100, 'ndis', v_item) returning id into s_fail;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_sub, w2 + 6, '13:00', '15:00', 'completed', 100, 'ndis', v_item) returning id into s_aud;
  ms16 := pg_temp.tl_visit(v_t1, v_m_pattwo,  null, v_emp_b, null, w2 + 1,  '13:00', '15:00', v_item, null);
  ms17 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 3,  '13:00', '15:00', v_item, null);
  ms18 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 4,  '13:00', '15:00', 'Garden maintenance', null);
  ms19 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 5,  '13:00', '15:00', v_item, null);
  ms20 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 6,  '13:00', '15:00', v_item, null);
  ms22 := pg_temp.tl_visit(v_t1, v_m_pat,     null, v_emp_b, null, w2 + 8,  '13:00', '15:00', v_item, null);
  -- round 2 visits (no worker is double-booked: the legacy worker's are 16:00-18:00, the space workers' on free days)
  ms23 := pg_temp.tl_visit(v_t1, v_m_patended, null, v_emp_b, null, w2 + 1, '16:00', '18:00', v_item, null);
  ms24 := pg_temp.tl_visit(v_t1, v_m_patlater, null, v_emp_b, null, w2 + 2, '16:00', '18:00', v_item, null);
  ms25 := pg_temp.tl_visit(v_t1, v_m_pat,      null, v_emp_b, null, w2 + 3, '16:00', '18:00', v_item, null);
  ms26 := pg_temp.tl_visit(v_t1, v_m_pat,      null, v_emp_b, null, w2 + 4, '16:00', '18:00', v_item, null);
  ms27 := pg_temp.tl_visit(v_t1, v_m_pat,      null, v_emp_b, null, w2 + 5, '16:00', '18:00', v_item, null);
  ms28 := pg_temp.tl_visit(v_t1, v_m_pat,      null, v_emp_b, null, w2 + 6, '16:00', '18:00', v_item, null);
  sp_pg := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 2,  '16:00', '18:00', 'TL_PG_SPACE_ITEM', null);
  sp_rm := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 14, '09:00', '11:00', v_item, null);
  sp_v  := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 21, '09:00', '11:00', v_item, null);
  sp_rf := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 27, '09:00', '11:00', v_item, null);
  sp_mv := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 25, '09:00', '11:00', v_item, null);
  sp_tn := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 24, '09:00', '11:00', v_item, null);
  sp_x  := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 28, '09:00', '11:00', v_item, null);
  sp_rs := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 20, '09:00', '11:00', v_item, null);
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_sub, w2 + 3, '13:00', '15:00', 'completed', 100, 'ndis', v_item) returning id into s_rf2;
  -- ms14: a rostered (not yet delivered) mirror-client visit by the worker with a provider link: no claim
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t1, v_m_pat, v_emp_a, current_date + 5, '09:00', '11:00', 'scheduled', 100, 'ndis', v_item) returning id into ms14;

  -- the subcontractors submit their invoices: every verified visit goes to pending_review
  perform pg_temp.tl_as(v_own);
  for v_uuid in select si.id from public.subcontractor_invoices si where si.entity_id = v_ent and si.status = 'draft' loop
    perform public.submit_subcontractor_invoice(v_uuid);
  end loop;
  perform pg_temp.tl_as(v_own2);
  for v_uuid in select si.id from public.subcontractor_invoices si where si.entity_id = v_ent2 and si.status = 'draft' loop
    perform public.submit_subcontractor_invoice(v_uuid);
  end loop;
  perform pg_temp.tl_as(v_t1adm);
  for v_uuid in select si.id from public.subcontractor_invoices si where si.entity_id = v_leg and si.status = 'draft' loop
    perform public.submit_subcontractor_invoice(v_uuid);
  end loop;
  perform pg_temp.tl_su();
  -- sp3 is delivered after the submission: its claim stays a draft
  sp3 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 2, '09:00', '11:00', v_item, null);

  select id into c1 from public.subcontractor_shift_claims where shift_id = sp1;
  select id into c2 from public.subcontractor_shift_claims where shift_id = sp2;
  select id into c3 from public.subcontractor_shift_claims where shift_id = sp3;
  select id into c4 from public.subcontractor_shift_claims where shift_id = sp4;
  select id into c5 from public.subcontractor_shift_claims where shift_id = sp5;
  select id into c6 from public.subcontractor_shift_claims where shift_id = sp6;
  select id into c7 from public.subcontractor_shift_claims where shift_id = sp7;
  select id into c8 from public.subcontractor_shift_claims where shift_id = sp8;
  select id into c9 from public.subcontractor_shift_claims where shift_id = sp9;
  select id into c10 from public.subcontractor_shift_claims where shift_id = sp10;
  select id into c11 from public.subcontractor_shift_claims where shift_id = sp11;
  select id into mc15 from public.subcontractor_shift_claims where shift_id = ms15;
  select id into mc1 from public.subcontractor_shift_claims where shift_id = ms1;
  select id into mc2 from public.subcontractor_shift_claims where shift_id = ms2;
  select id into mc3 from public.subcontractor_shift_claims where shift_id = ms3;
  select id into mc4 from public.subcontractor_shift_claims where shift_id = ms4;
  select id into mc5 from public.subcontractor_shift_claims where shift_id = ms5;
  select id into mc6 from public.subcontractor_shift_claims where shift_id = ms6;
  select id into mc7 from public.subcontractor_shift_claims where shift_id = ms7;
  select id into mc8 from public.subcontractor_shift_claims where shift_id = ms8;
  select id into mc9 from public.subcontractor_shift_claims where shift_id = ms9;
  select id into mc10 from public.subcontractor_shift_claims where shift_id = ms10;
  select id into mc11 from public.subcontractor_shift_claims where shift_id = ms11;
  select count(*) into v_n from public.subcontractor_shift_claims
   where id in (c1, c2, c4, c5, c6, c7, c8, c9, c10, c11, mc1, mc2, mc3, mc4, mc5, mc6, mc7, mc8, mc9, mc10, mc11, mc15)
     and status = 'pending_review';
  if v_n <> 22 then raise exception 'fixture: % of 22 claims reached pending_review', v_n; end if;
  select id into c12 from public.subcontractor_shift_claims where shift_id = sp12;
  select id into c13 from public.subcontractor_shift_claims where shift_id = sp13;
  select id into c16 from public.subcontractor_shift_claims where shift_id = sp16;
  select id into c17 from public.subcontractor_shift_claims where shift_id = sp17;
  select id into c_r from public.subcontractor_shift_claims where shift_id = sp_r;
  select id into c_z from public.subcontractor_shift_claims where shift_id = sp_z;
  select id into mc16 from public.subcontractor_shift_claims where shift_id = ms16;
  select id into mc17 from public.subcontractor_shift_claims where shift_id = ms17;
  select id into mc18 from public.subcontractor_shift_claims where shift_id = ms18;
  select id into mc19 from public.subcontractor_shift_claims where shift_id = ms19;
  select id into mc22 from public.subcontractor_shift_claims where shift_id = ms22;
  select count(*) into v_n from public.subcontractor_shift_claims
   where id in (c12, c13, c16, c17, c_r, c_z, mc16, mc17, mc18, mc19, mc22) and status = 'pending_review';
  if v_n <> 11 then raise exception 'fixture: % of 11 round-1 claims reached pending_review', v_n; end if;
  select id into mc23 from public.subcontractor_shift_claims where shift_id = ms23;
  select id into mc24 from public.subcontractor_shift_claims where shift_id = ms24;
  select id into mc25 from public.subcontractor_shift_claims where shift_id = ms25;
  select id into mc26 from public.subcontractor_shift_claims where shift_id = ms26;
  select id into mc27 from public.subcontractor_shift_claims where shift_id = ms27;
  select id into mc28 from public.subcontractor_shift_claims where shift_id = ms28;
  select id into c_pg from public.subcontractor_shift_claims where shift_id = sp_pg;
  select id into c_rm from public.subcontractor_shift_claims where shift_id = sp_rm;
  select id into c_v  from public.subcontractor_shift_claims where shift_id = sp_v;
  select id into c_rf from public.subcontractor_shift_claims where shift_id = sp_rf;
  select id into c_mv from public.subcontractor_shift_claims where shift_id = sp_mv;
  select id into c_tn from public.subcontractor_shift_claims where shift_id = sp_tn;
  select id into c_x  from public.subcontractor_shift_claims where shift_id = sp_x;
  select id into c_rs from public.subcontractor_shift_claims where shift_id = sp_rs;
  select count(*) into v_n from public.subcontractor_shift_claims
   where id in (mc23, mc24, mc25, mc26, mc27, mc28, c_pg, c_rm, c_v, c_rf, c_mv, c_tn, c_x, c_rs) and status = 'pending_review';
  if v_n <> 14 then raise exception 'fixture: % of 14 round-2 claims reached pending_review', v_n; end if;
  if exists (select 1 from public.subcontractor_shift_claims where shift_id in (s_fail, s_aud)) then
    raise exception 'fixture: the no-claim control shifts have a claim';
  end if;
  -- ms20: a completed mirror-client visit with no claim (the sweeper must still skip it, W2)
  delete from public.subcontractor_shift_claims where shift_id = ms20;
  if c3 is null or (select status from public.subcontractor_shift_claims where id = c3) <> 'draft' then
    raise exception 'fixture: sp3 has no draft claim';
  end if;
  if (select subcontractor_tenant_id from public.subcontractor_shift_claims where id = c1) is not null
     or (select subcontractor_tenant_id from public.subcontractor_shift_claims where id = mc1) is distinct from v_t1 then
    raise exception 'fixture: the claims are not one space and one mirror claim';
  end if;

  -- ---- A1: catalog -------------------------------------------------------------------------------------------------
  if to_regprocedure('public._subcontractor_claim_next_leg(uuid,boolean,boolean,uuid,uuid)') is null
     or has_function_privilege('authenticated', 'public._subcontractor_claim_next_leg(uuid,boolean,boolean,uuid,uuid)', 'execute')
     or has_function_privilege('anon', 'public._subcontractor_claim_next_leg(uuid,boolean,boolean,uuid,uuid)', 'execute') then
    fails := fails || coalesce('[A1 _subcontractor_claim_next_leg is missing or executable by the app] ', '[A1 (failed; its message had a NULL)] ');
  end if;
  foreach v_txt in array array['public.get_subcontractor_review_claims()',
                               'public.review_subcontractor_claim(uuid,text,numeric,numeric,text,text,text)',
                               'public.bill_selected_shifts(uuid[])'] loop
    if not has_function_privilege('authenticated', v_txt, 'execute') or has_function_privilege('anon', v_txt, 'execute') then
      fails := fails || coalesce('[A1 ' || v_txt || ' grants are not authenticated-only] ', '[A1 (failed; its message had a NULL)] ');
    end if;
  end loop;
  -- round 3 (D4): one review function, the one with _seen_item (the six-argument one is gone)
  if (select count(*) from pg_proc where proname = 'review_subcontractor_claim' and pronamespace = 'public'::regnamespace) <> 1
     or to_regprocedure('public.review_subcontractor_claim(uuid,text,numeric,numeric,text,text)') is not null then
    fails := fails || coalesce('[A1 review_subcontractor_claim is not exactly one function with _seen_item] ', '[A1 (failed; its message had a NULL)] ');
  end if;
  -- round 3 (D2): what the sign-offs cover is server-only: no client role can read or write it
  if has_table_privilege('authenticated', 'public.shift_authorized_amounts', 'select')
     or has_table_privilege('authenticated', 'public.shift_authorized_amounts', 'insert')
     or has_table_privilege('authenticated', 'public.shift_authorized_amounts', 'update')
     or has_table_privilege('authenticated', 'public.shift_authorized_amounts', 'delete')
     or has_table_privilege('anon', 'public.shift_authorized_amounts', 'select')
     or has_table_privilege('anon', 'public.shift_authorized_amounts', 'update')
     or not coalesce((select relrowsecurity from pg_class where oid = 'public.shift_authorized_amounts'::regclass), false) then
    fails := fails || coalesce('[A1 shift_authorized_amounts is readable or writable by the app, or has no RLS] ', '[A1 (failed; its message had a NULL)] ');
  end if;
  -- and an auditor login writes nothing to it, as on every table: checked here with the CI gate's helper, because the
  -- gate suites call _attach_auditor_write_block() first, which would re-attach a block this migration left out
  if exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'shift_authorized_amounts') then
    fails := fails || coalesce('[A1 shift_authorized_amounts has no auditor write block] ', '[A1 (failed; its message had a NULL)] ');
  end if;
  -- round 4 (D7): the check-out allowance is gone (no allowance column, no three-argument rule, no allowance helper)
  if to_regprocedure('public._shift_legs_check_amount(uuid,text,boolean)') is not null
     or to_regprocedure('public._shift_leg_amount(uuid)') is not null
     or exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'shift_authorized_amounts'
                  and column_name = 'checkout_total') then
    fails := fails || coalesce('[A1 the round-3 check-out allowance is still there] ', '[A1 (failed; its message had a NULL)] ');
  end if;
  -- round 4 (D8): which shifts await re-authorisation is server-only (it decides whether billing records a liability)
  if to_regclass('public.shift_awaiting_reauthorisation') is null
     or has_table_privilege('authenticated', 'public.shift_awaiting_reauthorisation', 'select')
     or has_table_privilege('authenticated', 'public.shift_awaiting_reauthorisation', 'insert')
     or has_table_privilege('authenticated', 'public.shift_awaiting_reauthorisation', 'update')
     or has_table_privilege('authenticated', 'public.shift_awaiting_reauthorisation', 'delete')
     or has_table_privilege('anon', 'public.shift_awaiting_reauthorisation', 'select')
     or has_table_privilege('anon', 'public.shift_awaiting_reauthorisation', 'insert')
     or not coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.shift_awaiting_reauthorisation')), false)
     or exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'shift_awaiting_reauthorisation') then
    fails := fails || coalesce('[A1 shift_awaiting_reauthorisation is missing, client-readable or -writable, has no RLS or no auditor write block] ', '[A1 (failed; its message had a NULL)] ');
  end if;
  if has_function_privilege('authenticated', 'public.bill_completed_shift(uuid,uuid)', 'execute') then
    fails := fails || coalesce('[A1 authenticated can execute bill_completed_shift] ', '[A1 (failed; its message had a NULL)] ');
  end if;
  -- round 1: AUTHZ-5 and the new helpers are server-only (round 2: and its new helpers and triggers)
  foreach v_txt in array array['public.resolve_invoice_participant(uuid)', 'public._is_auditor_login(uuid)',
                               'public._papl_item_at(text,date)', 'public._shift_billable_amount(uuid)',
                               'public._subcontractor_claim_visit_problem(text,uuid,uuid,uuid,uuid)',
                               'public._later_leg_signer(uuid,timestamptz,uuid,timestamptz,uuid)',
                               'public._subcontractor_claim_leg_refusal(uuid,uuid,uuid)',
                               'public.tg_attendance_claim_legs_reset()',
                               'public._subcontractor_claim_engagement(uuid,date,text)', 'public._claim_payable_remittance(uuid)',
                               'public._reset_shift_legs(uuid,text)', 'public.tg_price_guide_claim_legs_reset()',
                               'public.tg_shift_link_release_claim_reset()',
                               -- round 3
                               'public._shift_on_live_invoice(uuid)',
                               'public.tg_client_shift_leg_amount()', 'public.tg_invoices_no_client_shift_source()',
                               -- round 4 (D7: one rule, no check-out allowance)
                               'public._shift_legs_check_amount(uuid,text)'] loop
    if to_regprocedure(v_txt) is null or has_function_privilege('authenticated', v_txt, 'execute')
       or has_function_privilege('anon', v_txt, 'execute') then
      fails := fails || coalesce('[A1 ' || v_txt || ' is missing or executable by the app] ', '[A1 (failed; its message had a NULL)] ');
    end if;
  end loop;

  -- ---- K1: the claim's two legs are two people ----------------------------------------------------------------------
  begin
    update public.subcontractor_shift_claims set coordinator_reviewed_by = v_mgr, coordinator_reviewed_at = now(),
                                                 prtcas_reviewed_by = v_mgr, prtcas_reviewed_at = now() where id = mc10;
    fails := fails || coalesce('[K1 one person holds both legs of a claim] ', '[K1 (failed; its message had a NULL)] ');
  exception when check_violation then null; end;

  -- ---- Q1: the shift-authorisation queue ---------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  select count(*) filter (where shift_id in (sp1, sp2, sp4, sp5, sp6, sp7)), count(*) filter (where shift_id = s_ctrl)
    into v_n, v_n2 from public.get_shifts_awaiting_authorization();
  select v_n + count(*) into v_n from public.get_shifts_awaiting_authorization() where shift_id in (sp8, sp9, sp10, sp11);
  if v_n <> 0 then fails := fails || coalesce('[Q1 the shift queue lists ' || v_n || ' staged space visits] ', '[Q1 (failed; its message had a NULL)] '); end if;
  if v_n2 <> 1 then fails := fails || coalesce('[Q1 the shift queue lost the subcontractor shift without a claim] ', '[Q1 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_t1adm);
  select count(*) into v_n from public.get_shifts_awaiting_authorization() where shift_id in (ms12, ms14);
  if v_n <> 0 then fails := fails || coalesce('[Q1b the subcontractor''s own queue lists its mirror-client visit] ', '[Q1b (failed; its message had a NULL)] '); end if;

  -- ---- Q2: the claims list, before any sign-off ----------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  select q.delivery_model || '|' || coalesce(q.shift_amount::text, '-') || '|' || coalesce(q.approved_gross::text, '-') || '|'
         || q.coordinator_done || '|' || q.prtcas_done || '|' || coalesce(q.signed_by_me, '-') || '|' || coalesce(q.next_leg_for_me, '-')
    into v_txt from public.get_subcontractor_review_claims() q where q.id = c1;
  if v_txt is distinct from 'space|200.00|-|false|false|-|coordinator' then fails := fails || coalesce('[Q2 space row for mgr: ' || coalesce(v_txt, 'not listed') || '] ', '[Q2 (failed; its message had a NULL)] '); end if;
  select q.delivery_model || '|' || coalesce(q.shift_amount::text, '-') || '|' || coalesce(q.est_amount::text, '-') || '|' || coalesce(q.next_leg_for_me, '-')
    into v_txt from public.get_subcontractor_review_claims() q where q.id = mc1;
  if v_txt is distinct from 'mirror|-|200.00|coordinator' then fails := fails || coalesce('[Q2 mirror row for mgr: ' || coalesce(v_txt, 'not listed') || '] ', '[Q2 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  select q.next_leg_for_me into v_txt from public.get_subcontractor_review_claims() q where q.id = c1;
  if v_txt is distinct from 'prtcas' then fails := fails || coalesce('[Q2 PRTCAS operator''s next leg: ' || coalesce(v_txt, 'null') || '] ', '[Q2 (failed; its message had a NULL)] '); end if;

  -- ---- O1 / O2: the owner rule on a shift ----------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_ctrl, 'coordinator'); if j ? 'error' then fails := fails || coalesce('[O1 coordinator leg refused: ' || (j->>'error') || '] ', '[O1 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_mgr2);
  begin
    j := public.authorize_shift(s_ctrl, 'provider', true, null);
    fails := fails || coalesce('[O2 a PRTCAS manager gave the PRTCAS leg: ' || j::text || '] ', '[O2 (failed; its message had a NULL)] ');
  exception when insufficient_privilege then null; end;
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.authorize_shift(s_ctrl, 'provider', true, null, pg_temp.tl_seen(s_ctrl), pg_temp.tl_seen_item(s_ctrl));
    if j->>'status' is distinct from 'authorized' then fails := fails || coalesce('[O1 PRTCAS company_admin''s leg returned ' || j::text || '] ', '[O1 (failed; its message had a NULL)] '); end if;
  exception when others then fails := fails || coalesce('[O1 a PRTCAS company_admin was refused the PRTCAS leg: ' || sqlerrm || '] ', '[O1 (failed; its message had a NULL)] '); end;

  -- ---- S1: space, claim legs first ------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.review_subcontractor_claim(c1, 'authorize', 200);
    fails := fails || coalesce('[S1d a space authorisation took a typed amount: ' || j::text || '] ', '[S1d (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like '%comes from the shift%' then fails := fails || coalesce('[S1d unexpected: ' || sqlerrm || '] ', '[S1d (failed; its message had a NULL)] '); end if;
  end;
  begin
    j := public.review_subcontractor_claim(c1, 'authorize', null);
    if j->>'status' is distinct from 'leg_recorded' or j->>'model' is distinct from 'space' or j->>'leg' is distinct from 'coordinator'
       or not (j->>'coordinator_done')::boolean or (j->>'prtcas_done')::boolean
       or (j ? 'billing_reason') is not true or j->>'billing_reason' is not null then
      fails := fails || coalesce('[S1 one manager''s sign-off returned ' || j::text || '] ', '[S1 (failed; its message had a NULL)] ');
    end if;
  exception when others then fails := fails || coalesce('[S1 the manager''s sign-off was refused: ' || sqlerrm || '] ', '[S1 (failed; its message had a NULL)] '); end;
  begin
    j := public.review_subcontractor_claim(c1, 'authorize', null);
    fails := fails || coalesce('[S1b the same manager signed twice: ' || j::text || '] ', '[S1b (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'You signed the coordinator leg%' then fails := fails || coalesce('[S1b unexpected: ' || sqlerrm || '] ', '[S1b (failed; its message had a NULL)] '); end if;
  end;
  select q.coordinator_done || '|' || q.prtcas_done || '|' || coalesce(q.signed_by_me, '-') || '|' || coalesce(q.next_leg_for_me, '-')
    into v_txt from public.get_subcontractor_review_claims() q where q.id = c1;
  if v_txt is distinct from 'true|false|coordinator|-' then fails := fails || coalesce('[Q2 space row after mgr signed, for mgr: ' || coalesce(v_txt, 'null') || '] ', '[Q2 (failed; its message had a NULL)] '); end if;
  select q.blocked_reason into v_txt from public.get_subcontractor_review_claims() q where q.id = c1;
  if v_txt is distinct from 'You signed the coordinator leg: another person must sign the PRTCAS leg' then
    fails := fails || coalesce('[L2 the signer is told ' || coalesce(v_txt, 'nothing') || '] ', '[L2 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr2);
  select coalesce(q.next_leg_for_me, '-') into v_txt from public.get_subcontractor_review_claims() q where q.id = c1;
  if v_txt is distinct from '-' then fails := fails || coalesce('[Q2 another manager is offered the ' || v_txt || ' leg] ', '[Q2 (failed; its message had a NULL)] '); end if;
  select q.blocked_reason into v_txt from public.get_subcontractor_review_claims() q where q.id = c1;
  if v_txt is distinct from 'Only a PRTCAS operator can sign the PRTCAS leg' then
    fails := fails || coalesce('[L2 another manager is told ' || coalesce(v_txt, 'nothing') || '] ', '[L2 (failed; its message had a NULL)] ');
  end if;
  begin
    j := public.review_subcontractor_claim(c1, 'authorize', null);
    fails := fails || coalesce('[S1c a second manager signed the PRTCAS leg: ' || j::text || '] ', '[S1c (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'Only a PRTCAS operator%' then fails := fails || coalesce('[S1c unexpected: ' || sqlerrm || '] ', '[S1c (failed; its message had a NULL)] '); end if;
  end;
  perform pg_temp.tl_su();
  select count(*) into v_n from public.invoice_line_items where shift_id = sp1;
  select count(*) into v_n2 from public.provider_remittances where shift_id = sp1;
  if v_n <> 0 or v_n2 <> 0
     or exists (select 1 from public.budget_ledger where entry_type = 'debit' and (shift_id = sp1 or source_id = c1))
     or exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = c1)
     or (select status from public.subcontractor_shift_claims where id = c1) <> 'pending_review' then
    fails := fails || coalesce('[S1 one person''s sign-off created money (lines ' || v_n || ', remittances ' || v_n2 || ')] ', '[S1 (failed; its message had a NULL)] ');
  end if;
  -- S1e: the PRTCAS operator (company_admin) signs the PRTCAS leg
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.review_subcontractor_claim(c1, 'authorize', null, null, null, 'checked');
    if j->>'status' is distinct from 'authorized' or j->>'leg' is distinct from 'prtcas' or j->>'remittance_id' is null
       or not coalesce((j->'billing'->>'billed')::boolean, false) then
      fails := fails || coalesce('[S1e the second sign-off returned ' || j::text || '] ', '[S1e (failed; its message had a NULL)] ');
    end if;
    -- R1-C5: the authorised response names the invoice it was billed on
    if (j->>'invoice_id')::uuid is distinct from public.shift_invoice_id(sp1) or j->>'invoice_id' is null
       or j->>'invoice_number' is distinct from (select invoice_number from public.invoices where id = public.shift_invoice_id(sp1)) then
      fails := fails || coalesce('[R1-C5 the authorised space response does not name its invoice: ' || j::text || '] ', '[R1-C5 (failed; its message had a NULL)] ');
    end if;
  exception when others then fails := fails || coalesce('[S1e the PRTCAS operator''s sign-off was refused: ' || sqlerrm || '] ', '[S1e (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c1;
  select * into v_rem_row from public.provider_remittances where shift_id = sp1 and entry_kind = 'original';
  if v_claim.status is distinct from 'authorized' or v_claim.remittance_id is null or v_claim.remittance_id is distinct from v_rem_row.id then
    fails := fails || coalesce('[S1e the claim is ' || coalesce(v_claim.status, 'null') || ' with remittance ' || coalesce(v_claim.remittance_id::text, 'null') || '] ', '[S1e (failed; its message had a NULL)] ');
  end if;
  if v_rem_row.gross_amount is distinct from 200.00 or v_rem_row.invoice_id is null then
    fails := fails || coalesce('[S1e the remittance is ' || coalesce(v_rem_row.gross_amount::text, 'missing') || ' on invoice ' || coalesce(v_rem_row.invoice_id::text, 'null') || '] ', '[S1e (failed; its message had a NULL)] ');
  end if;
  if v_claim.reviewed_by is distinct from v_adm then fails := fails || coalesce('[S1g the final signer was not recorded] ', '[S1g (failed; its message had a NULL)] '); end if;
  if not exists (select 1 from public.client_shifts where id = sp1 and coordinator_authorized_by = v_mgr and provider_authorized_by = v_adm
                    and authorization_status = 'authorized') then
    fails := fails || coalesce('[S1e the shift''s legs are not mgr + adm] ', '[S1e (failed; its message had a NULL)] ');
  end if;
  -- S1h: audited, and both signers are on the claim [C4, AUTHZ-3]
  if v_claim.coordinator_reviewed_by is distinct from v_mgr or v_claim.prtcas_reviewed_by is distinct from v_adm
     or v_claim.coordinator_reviewed_at is null or v_claim.prtcas_reviewed_at is null then
    fails := fails || coalesce('[S1h the claim does not record both signers] ', '[S1h (failed; its message had a NULL)] ');
  end if;
  select string_agg(coalesce((user_id = v_mgr)::text, 'null') || ':' || coalesce(new_data->>'leg', '-'), ',' order by new_data->>'leg')
    into v_txt from public.audit_logs where entity_id = c1 and action = 'subcontractor_claim_leg_recorded';
  if v_txt is distinct from 'true:coordinator,false:prtcas' then
    fails := fails || coalesce('[S1h the space sign-offs are not audited: ' || coalesce(v_txt, 'none') || '] ', '[S1h (failed; its message had a NULL)] ');
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = c1 and action = 'subcontractor_claim_authorized' and user_id = v_adm
                    and new_data->>'via' = 'shift_authorisation' and new_data->>'billed_by' = v_adm::text
                    and new_data->>'coordinator_by' = v_mgr::text and new_data->>'prtcas_by' = v_adm::text) then
    fails := fails || coalesce('[S1h the space authorisation is not audited by the final signer] ', '[S1h (failed; its message had a NULL)] ');
  end if;
  -- S1f: every other biller adds nothing
  perform pg_temp.tl_as(v_op);
  j := pg_temp.tl_leg(sp1, 'provider'); if j ? 'error' then fails := fails || coalesce('[S1f provider leg refused: ' || (j->>'error') || '] ', '[S1f (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_mgr);
  j := public.bill_selected_shifts(array[sp1]);
  perform pg_temp.tl_su();
  j := public.bill_completed_shift(sp1, null);
  j := public.bill_unbilled_completed_shifts(100000);
  select l.invoice_id into v_inv from public.invoice_shift_links l where l.shift_id = sp1 and l.released_at is null;
  j := public._issue_weekly_invoice(v_inv, null);
  if not coalesce((j->>'issued')::boolean, false) then fails := fails || coalesce('[S1f the week did not issue: ' || j::text || '] ', '[S1f (failed; its message had a NULL)] '); end if;
  select count(*) into v_n from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
   where li.shift_id = sp1 and i.deleted_at is null;
  if v_n <> 1 then fails := fails || coalesce('[S1f ' || v_n || ' invoice lines for one visit] ', '[S1f (failed; its message had a NULL)] '); end if;
  select count(*) into v_n from public.provider_remittances where shift_id = sp1;
  if v_n <> 1 then fails := fails || coalesce('[S1f ' || v_n || ' remittances for one visit] ', '[S1f (failed; its message had a NULL)] '); end if;
  select count(*) into v_n from public.budget_ledger where entry_type = 'debit' and (shift_id = sp1 or source_id = c1);
  if v_n <> 1 then fails := fails || coalesce('[S1f ' || v_n || ' budget debits for one visit] ', '[S1f (failed; its message had a NULL)] '); end if;
  select count(*) into v_n from public.ndis_claims where shift_id = sp1;
  if v_n <> 1 then fails := fails || coalesce('[S1f ' || v_n || ' NDIS claims for one visit] ', '[S1f (failed; its message had a NULL)] '); end if;
  if exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = c1) then
    fails := fails || coalesce('[S1f a space claim raised its own invoice] ', '[S1f (failed; its message had a NULL)] ');
  end if;

  -- ---- S11 / M11: a PRTCAS operator who signed first can't sign the other leg too ---------------------------------------
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c11, null);
  if j->>'leg' is distinct from 'prtcas' or j->>'status' is distinct from 'leg_recorded' then fails := fails || coalesce('[S11 the operator''s first sign-off: ' || j::text || '] ', '[S11 (failed; its message had a NULL)] '); end if;
  j := pg_temp.tl_sign(mc15, 200);
  if j->>'leg' is distinct from 'prtcas' or j->>'status' is distinct from 'leg_recorded' then fails := fails || coalesce('[M11 the operator''s first sign-off: ' || j::text || '] ', '[M11 (failed; its message had a NULL)] '); end if;
  select string_agg(q.id::text || '|' || coalesce(q.signed_by_me, '-') || '|' || coalesce(q.next_leg_for_me, '-'), ',' order by q.delivery_model desc)
    into v_txt from public.get_subcontractor_review_claims() q where q.id in (c11, mc15);
  if v_txt is distinct from c11::text || '|prtcas|-,' || mc15::text || '|prtcas|-' then
    fails := fails || coalesce('[S11/M11 the operator is offered the other leg: ' || coalesce(v_txt, 'not listed') || '] ', '[S11/M11 (failed; its message had a NULL)] ');
  end if;
  j := pg_temp.tl_sign(c11, null);
  if coalesce(j->>'error', '') not like 'You signed the PRTCAS leg%' then fails := fails || coalesce('[S11 the operator signed both legs: ' || j::text || '] ', '[S11 (failed; its message had a NULL)] '); end if;
  j := pg_temp.tl_sign(mc15, 200);
  if coalesce(j->>'error', '') not like 'You signed the PRTCAS leg%' then fails := fails || coalesce('[M11 the operator signed both legs: ' || j::text || '] ', '[M11 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_su();
  if exists (select 1 from public.provider_remittances where shift_id in (sp11, ms15))
     or (select authorization_status from public.client_shifts where id = sp11) = 'authorized' then
    fails := fails || coalesce('[S11/M11 one operator''s two sign-offs created money] ', '[S11/M11 (failed; its message had a NULL)] ');
  end if;

  -- ---- S2: space, shift legs first ------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp2, 'coordinator'); if j ? 'error' then fails := fails || coalesce('[S2 coordinator leg refused: ' || (j->>'error') || '] ', '[S2 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(sp2, 'provider'); if j ? 'error' then fails := fails || coalesce('[S2 provider leg refused: ' || (j->>'error') || '] ', '[S2 (failed; its message had a NULL)] '); end if;
  if not coalesce((j->'billing'->>'billed')::boolean, false) then fails := fails || coalesce('[S2 both shift legs did not bill it: ' || j::text || '] ', '[S2 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c2;
  if v_claim.status is distinct from 'authorized'
     or v_claim.remittance_id is distinct from (select id from public.provider_remittances where shift_id = sp2 and entry_kind = 'original') then
    fails := fails || coalesce('[S2 billing left the claim ' || coalesce(v_claim.status, 'null') || '] ', '[S2 (failed; its message had a NULL)] ');
  end if;
  if v_claim.reviewed_by is distinct from v_adm or v_claim.coordinator_reviewed_by is distinct from v_mgr
     or v_claim.prtcas_reviewed_by is distinct from v_adm
     or not exists (select 1 from public.audit_logs where entity_id = c2 and action = 'subcontractor_claim_authorized' and user_id = v_adm
                       and new_data->>'billed_by' = v_adm::text) then
    fails := fails || coalesce('[S2b the shift-legs-first authorisation does not record its signers] ', '[S2b (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr2);
  begin
    j := public.review_subcontractor_claim(c2, 'authorize', null);
    fails := fails || coalesce('[S2 the claim review signed an already billed visit: ' || j::text || '] ', '[S2 (failed; its message had a NULL)] ');
  exception when others then if sqlerrm <> 'already_reviewed' then fails := fails || coalesce('[S2 unexpected: ' || sqlerrm || '] ', '[S2 (failed; its message had a NULL)] '); end if; end;
  perform pg_temp.tl_su();
  j := public.bill_completed_shift(sp2, null);
  select count(*) into v_n from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id where li.shift_id = sp2 and i.deleted_at is null;
  select count(*) into v_n2 from public.provider_remittances where shift_id = sp2;
  if v_n <> 1 or v_n2 <> 1 or (select count(*) from public.budget_ledger where entry_type = 'debit' and (shift_id = sp2 or source_id = c2)) <> 1 then
    fails := fails || coalesce('[S2 one visit has ' || v_n || ' lines and ' || v_n2 || ' remittances] ', '[S2 (failed; its message had a NULL)] ');
  end if;

  -- ---- S3: space, shift legs given while the claim is a draft ----------------------------------------------------------
  -- W1b: before any sign-off, a visit whose claim is still a draft waits for its review too (awaiting_claim_review, not
  -- an unauthorised delivery)
  j := public.bill_completed_shift(sp3, null);
  if coalesce((j->>'billed')::boolean, true) or j->>'reason' is distinct from 'awaiting_claim_review'
     or coalesce((select subcontractor_liability from public.client_shifts where id = sp3), false) then
    fails := fails || coalesce('[W1b a draft claim on a visit with no sign-offs: ' || j::text || '] ', '[W1b (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp3, 'coordinator'); if j ? 'error' then fails := fails || coalesce('[S3 coordinator leg refused: ' || (j->>'error') || '] ', '[S3 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(sp3, 'provider'); if j ? 'error' then fails := fails || coalesce('[S3 provider leg refused: ' || (j->>'error') || '] ', '[S3 (failed; its message had a NULL)] '); end if;
  if j->>'status' is distinct from 'authorized' or j->'billing'->>'reason' is distinct from 'claim_not_submitted' then
    fails := fails || coalesce('[S3 a visit the subcontractor had not submitted billed: ' || j::text || '] ', '[S3 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  if exists (select 1 from public.invoice_line_items where shift_id = sp3) or exists (select 1 from public.provider_remittances where shift_id = sp3) then
    fails := fails || coalesce('[S3 an unsubmitted visit was billed] ', '[S3 (failed; its message had a NULL)] ');
  end if;
  select sub_invoice_id into v_uuid from public.subcontractor_shift_claims where id = c3;
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_uuid);
  perform pg_temp.tl_su();
  j := public.bill_unbilled_completed_shifts(100000);
  select * into v_claim from public.subcontractor_shift_claims where id = c3;
  select count(*) into v_n from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id where li.shift_id = sp3 and i.deleted_at is null;
  if v_claim.status is distinct from 'authorized' or v_claim.remittance_id is null or v_n <> 1
     or (select count(*) from public.provider_remittances where shift_id = sp3) <> 1 then
    fails := fails || coalesce('[S3 after submission the sweeper left the claim ' || coalesce(v_claim.status, 'null') || ' with ' || v_n || ' lines] ', '[S3 (failed; its message had a NULL)] ');
  end if;

  -- ---- S4: space reject -----------------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.review_subcontractor_claim(c4, 'reject', null, null, null, 'not delivered as claimed');
    if j->>'status' is distinct from 'rejected' then fails := fails || coalesce('[S4 reject returned ' || j::text || '] ', '[S4 (failed; its message had a NULL)] '); end if;
  exception when others then fails := fails || coalesce('[S4 reject was refused: ' || sqlerrm || '] ', '[S4 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if (select status from public.subcontractor_shift_claims where id = c4) is distinct from 'rejected'
     or (select authorization_status from public.client_shifts where id = sp4) is distinct from 'rejected' then
    fails := fails || coalesce('[S4 the claim or the shift was not rejected] ', '[S4 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp4, 'coordinator'); if j ? 'error' then fails := fails || coalesce('[S4b coordinator leg refused: ' || (j->>'error') || '] ', '[S4b (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(sp4, 'provider'); if j ? 'error' then fails := fails || coalesce('[S4b provider leg refused: ' || (j->>'error') || '] ', '[S4b (failed; its message had a NULL)] '); end if;
  if coalesce((j->'billing'->>'billed')::boolean, false) or j->'billing'->>'reason' is distinct from 'claim_rejected' then
    fails := fails || coalesce('[S4b a rejected claim''s visit billed through the shift: ' || j::text || '] ', '[S4b (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  if exists (select 1 from public.provider_remittances where shift_id = sp4) or exists (select 1 from public.invoice_line_items where shift_id = sp4) then
    fails := fails || coalesce('[S4b money exists for a rejected claim] ', '[S4b (failed; its message had a NULL)] ');
  end if;

  -- ---- S5: RSC-5 space ----------------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set status = 'cancelled' where id = sp5;
  select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt
    from public.get_subcontractor_review_claims() q where q.id = c5;
  if v_txt is distinct from '-|The visit is now cancelled, not completed: this claim can''t be authorised. Reject it, or correct the visit first.' then
    fails := fails || coalesce('[L1 the list for a cancelled visit: ' || coalesce(v_txt, 'not listed') || '] ', '[L1 (failed; its message had a NULL)] ');
  end if;
  begin
    j := public.review_subcontractor_claim(c5, 'authorize', null);
    fails := fails || coalesce('[S5 a cancelled visit was signed: ' || j::text || '] ', '[S5 (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'The visit is now cancelled%' then fails := fails || coalesce('[S5 unexpected: ' || sqlerrm || '] ', '[S5 (failed; its message had a NULL)] '); end if;
  end;
  begin
    j := public.review_subcontractor_claim(c5, 'reject', null);
    if j->>'status' is distinct from 'rejected' then fails := fails || coalesce('[S5 a stale claim could not be rejected: ' || j::text || '] ', '[S5 (failed; its message had a NULL)] '); end if;
  exception when others then fails := fails || coalesce('[S5 rejecting a stale claim was refused: ' || sqlerrm || '] ', '[S5 (failed; its message had a NULL)] '); end;
  update public.client_shifts set client_id = v_bob, care_plan_id = null where id = sp6;
  begin
    j := public.review_subcontractor_claim(c6, 'authorize', null);
    fails := fails || coalesce('[S5b a visit moved to another participant was signed: ' || j::text || '] ', '[S5b (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'The visit was moved to another participant%' then fails := fails || coalesce('[S5b unexpected: ' || sqlerrm || '] ', '[S5b (failed; its message had a NULL)] '); end if;
  end;

  -- ---- S6: RSC-8 ----------------------------------------------------------------------------------------------------
  begin
    j := public.review_subcontractor_claim(mc10, null, 200);
    fails := fails || coalesce('[S6 a NULL decision was accepted: ' || j::text || '] ', '[S6 (failed; its message had a NULL)] ');
  exception when others then if sqlerrm <> 'invalid decision' then fails := fails || coalesce('[S6 unexpected: ' || sqlerrm || '] ', '[S6 (failed; its message had a NULL)] '); end if; end;
  begin
    j := public.review_subcontractor_claim(c7, 'approve', null);
    fails := fails || coalesce('[S6b decision ''approve'' was accepted: ' || j::text || '] ', '[S6b (failed; its message had a NULL)] ');
  exception when others then if sqlerrm <> 'invalid decision' then fails := fails || coalesce('[S6b unexpected: ' || sqlerrm || '] ', '[S6b (failed; its message had a NULL)] '); end if; end;

  -- ---- S7: RSC-3 ----------------------------------------------------------------------------------------------------
  foreach v_uuid in array array[v_out, v_t2mgr, v_own] loop
    perform pg_temp.tl_as(v_uuid);
    begin
      j := public.review_subcontractor_claim(c7, 'authorize', null);
      fails := fails || coalesce('[S7 an outsider signed a claim: ' || j::text || '] ', '[S7 (failed; its message had a NULL)] ');
    exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S7 unexpected: ' || sqlerrm || '] ', '[S7 (failed; its message had a NULL)] '); end if; end;
    begin
      j := public.review_subcontractor_claim(mc10, 'reject', null);
      fails := fails || coalesce('[S7b an outsider rejected a claim: ' || j::text || '] ', '[S7b (failed; its message had a NULL)] ');
    exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S7b unexpected: ' || sqlerrm || '] ', '[S7b (failed; its message had a NULL)] '); end if; end;
  end loop;

  -- ---- S8: a space claim the pre-20261029120000 review authorised (with its own invoice) -----------------------------------
  perform pg_temp.tl_su();
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, source_type, source_id, reference)
  values (v_t, 'TL-LEGACY-' || left(c8::text, 8), 200, 0, 200, current_date + 14, 'subcontractor_claim', c8, 'TL Alice');
  update public.subcontractor_shift_claims set status = 'authorized', reviewed_by = v_mgr, reviewed_at = now() where id = c8;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp8, 'coordinator'); if j ? 'error' then fails := fails || coalesce('[S8 coordinator leg refused: ' || (j->>'error') || '] ', '[S8 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(sp8, 'provider'); if j ? 'error' then fails := fails || coalesce('[S8 provider leg refused: ' || (j->>'error') || '] ', '[S8 (failed; its message had a NULL)] '); end if;
  if coalesce((j->'billing'->>'billed')::boolean, false) or j->'billing'->>'reason' is distinct from 'billed_through_prtcas_claim' then
    fails := fails || coalesce('[S8 a legacy claim-billed visit billed again through its shift: ' || j::text || '] ', '[S8 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  if exists (select 1 from public.invoice_line_items where shift_id = sp8) then fails := fails || coalesce('[S8 a second invoice line] ', '[S8 (failed; its message had a NULL)] '); end if;

  -- ---- S9 / S10: a visit billed through its shift before its claim was reviewed ---------------------------------------
  foreach v_uuid in array array[c9, c10] loop
    select * into v_cl from public.subcontractor_shift_claims where id = v_uuid;
    delete from public.subcontractor_shift_claims where id = v_uuid;
    perform pg_temp.tl_as(v_mgr);
    j := pg_temp.tl_leg(v_cl.shift_id, 'coordinator'); if j ? 'error' then fails := fails || coalesce('[S9 coordinator leg refused: ' || (j->>'error') || '] ', '[S9 (failed; its message had a NULL)] '); end if;
    perform pg_temp.tl_as(v_adm);
    j := pg_temp.tl_leg(v_cl.shift_id, 'provider'); if j ? 'error' then fails := fails || coalesce('[S9 provider leg refused: ' || (j->>'error') || '] ', '[S9 (failed; its message had a NULL)] '); end if;
    perform pg_temp.tl_su();
    if not coalesce((j->'billing'->>'billed')::boolean, false) then fails := fails || coalesce('[S9 fixture: the visit was not billed: ' || j::text || '] ', '[S9 (failed; its message had a NULL)] '); end if;
    insert into public.subcontractor_shift_claims select v_cl.*;
  end loop;
  perform pg_temp.tl_as(v_mgr2);
  begin
    j := public.review_subcontractor_claim(c9, 'authorize', null);
    if j->>'status' is distinct from 'authorized' or (j->>'remittance_id')::uuid is distinct from
         (select id from public.provider_remittances where shift_id = sp9 and entry_kind = 'original') then
      fails := fails || coalesce('[S9 the review of a billed visit returned ' || j::text || '] ', '[S9 (failed; its message had a NULL)] ');
    end if;
  exception when others then fails := fails || coalesce('[S9 the review of a billed visit was refused: ' || sqlerrm || '] ', '[S9 (failed; its message had a NULL)] '); end;
  begin
    j := public.review_subcontractor_claim(c10, 'reject', null);
    fails := fails || coalesce('[S10 a billed visit''s claim was rejected: ' || j::text || '] ', '[S10 (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'The visit is already billed%' then fails := fails || coalesce('[S10 unexpected: ' || sqlerrm || '] ', '[S10 (failed; its message had a NULL)] '); end if;
  end;
  perform pg_temp.tl_su();
  if (select status from public.subcontractor_shift_claims where id = c9) is distinct from 'authorized'
     or (select count(*) from public.provider_remittances where shift_id = sp9) <> 1
     or (select count(*) from public.invoice_line_items where shift_id = sp9) <> 1 then
    fails := fails || coalesce('[S9 the billed visit''s claim is not authorized with its one remittance] ', '[S9 (failed; its message had a NULL)] ');
  end if;
  select * into v_claim from public.subcontractor_shift_claims where id = c9;
  if v_claim.reviewed_by is distinct from v_adm or v_claim.coordinator_reviewed_by is distinct from v_mgr
     or v_claim.prtcas_reviewed_by is distinct from v_adm
     or not exists (select 1 from public.audit_logs where entity_id = c9 and action = 'subcontractor_claim_authorized'
                       and new_data->>'via' = 'existing_shift_billing' and new_data->>'billed_by' = v_mgr2::text and user_id = v_adm) then
    fails := fails || coalesce('[S9b the link to the existing billing does not record the signers and the caller] ', '[S9b (failed; its message had a NULL)] ');
  end if;

  -- ---- W1: a staged visit awaiting review is not an unauthorised delivery ------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  j := public.bill_selected_shifts(array[sp7]);
  if coalesce((j->'results'->0->>'billed')::boolean, true) or j->'results'->0->>'reason' is distinct from 'awaiting_claim_review' then
    fails := fails || coalesce('[W1 a staged visit awaiting review: ' || j::text || '] ', '[W1 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  if coalesce((select subcontractor_liability from public.client_shifts where id = sp7), false)
     or exists (select 1 from public.contractor_compliance_faults where shift_id = sp7)
     or exists (select 1 from public.shift_alerts where shift_id = sp7 and alert_type = 'unauthorized_subcontractor') then
    fails := fails || coalesce('[W1 a staged visit awaiting review was treated as an unauthorised delivery] ', '[W1 (failed; its message had a NULL)] ');
  end if;

  -- ---- M1: mirror, two legs and the amount ------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.review_subcontractor_claim(mc1, 'authorize', 200);
    if j->>'status' is distinct from 'leg_recorded' or j->>'model' is distinct from 'mirror' or j->>'leg' is distinct from 'coordinator'
       or (j->>'approved_gross')::numeric is distinct from 200.00
       or (j ? 'billing_reason') is not true or j->>'billing_reason' is not null then
      fails := fails || coalesce('[M1 the first sign-off returned ' || j::text || '] ', '[M1 (failed; its message had a NULL)] ');
    end if;
  exception when others then fails := fails || coalesce('[M1 the first sign-off was refused: ' || sqlerrm || '] ', '[M1 (failed; its message had a NULL)] '); end;
  begin
    j := public.review_subcontractor_claim(mc1, 'authorize', 200);
    fails := fails || coalesce('[M1b the same manager signed twice: ' || j::text || '] ', '[M1b (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'You signed the coordinator leg%' then fails := fails || coalesce('[M1b unexpected: ' || sqlerrm || '] ', '[M1b (failed; its message had a NULL)] '); end if;
  end;
  perform pg_temp.tl_su();
  if exists (select 1 from public.provider_remittances where shift_id = ms1)
     or exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = mc1)
     or exists (select 1 from public.budget_ledger where entry_type = 'debit' and source_id = mc1) then
    fails := fails || coalesce('[M1 one person''s sign-off created money] ', '[M1 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_adm);
  select q.delivery_model || '|' || coalesce(q.approved_gross::text, '-') || '|' || q.coordinator_done || '|' || q.prtcas_done
         || '|' || coalesce(q.signed_by_me, '-') || '|' || coalesce(q.next_leg_for_me, '-')
    into v_txt from public.get_subcontractor_review_claims() q where q.id = mc1;
  if v_txt is distinct from 'mirror|200.00|true|false|-|prtcas' then fails := fails || coalesce('[Q2 mirror row for the operator: ' || coalesce(v_txt, 'null') || '] ', '[Q2 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_mgr2);
  begin
    j := public.review_subcontractor_claim(mc1, 'authorize', 200);
    fails := fails || coalesce('[M1c a second manager signed the PRTCAS leg: ' || j::text || '] ', '[M1c (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'Only a PRTCAS operator%' then fails := fails || coalesce('[M1c unexpected: ' || sqlerrm || '] ', '[M1c (failed; its message had a NULL)] '); end if;
  end;
  -- M1d: the operator signs a different amount: the manager's sign-off no longer counts
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.review_subcontractor_claim(mc1, 'authorize', 250);
    if j->>'status' is distinct from 'leg_recorded' or not coalesce((j->>'amount_reset')::boolean, false) or j->>'leg' is distinct from 'prtcas'
       or (j->>'coordinator_done')::boolean or (j->>'approved_gross')::numeric is distinct from 250.00 then
      fails := fails || coalesce('[M1d a different amount returned ' || j::text || '] ', '[M1d (failed; its message had a NULL)] ');
    end if;
  exception when others then fails := fails || coalesce('[M1d a different amount was refused: ' || sqlerrm || '] ', '[M1d (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if exists (select 1 from public.provider_remittances where shift_id = ms1) then
    fails := fails || coalesce('[M1d two different amounts created money] ', '[M1d (failed; its message had a NULL)] ');
  end if;
  -- M1e: the manager agrees to 250 (no amount = the approved one)
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.review_subcontractor_claim(mc1, 'authorize', null, null, null, 'agreed');
    if j->>'status' is distinct from 'authorized' or j->>'invoice_id' is null or j->>'remittance_id' is null then
      fails := fails || coalesce('[M1e the agreeing sign-off returned ' || j::text || '] ', '[M1e (failed; its message had a NULL)] ');
    end if;
  exception when others then fails := fails || coalesce('[M1e the agreeing sign-off was refused: ' || sqlerrm || '] ', '[M1e (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = mc1;
  select * into v_rem_row from public.provider_remittances where shift_id = ms1;
  select * into v_inv_row from public.invoices where source_type = 'subcontractor_claim' and source_id = mc1;
  -- R1-C5: the authorised mirror response carries the invoice number, the agreed amount and the final leg
  if j->>'invoice_number' is distinct from v_inv_row.invoice_number or v_inv_row.invoice_number is null
     or (j->>'approved_gross')::numeric is distinct from 250.00 or j->>'leg' is distinct from 'coordinator'
     or (j->>'invoice_id')::uuid is distinct from v_inv_row.id then
    fails := fails || coalesce('[R1-C5 the authorised mirror response: ' || j::text || '] ', '[R1-C5 (failed; its message had a NULL)] ');
  end if;
  if v_claim.status is distinct from 'authorized' or v_claim.remittance_id is distinct from v_rem_row.id or v_claim.reviewed_by is distinct from v_mgr
     or v_claim.approved_gross is distinct from 250.00 then
    fails := fails || coalesce('[M1e the claim is ' || coalesce(v_claim.status, 'null') || ', reviewed by the final signer: ' || (v_claim.reviewed_by is not distinct from v_mgr) || '] ', '[M1e (failed; its message had a NULL)] ');
  end if;
  if v_rem_row.gross_amount is distinct from 250.00 or v_rem_row.platform_fee_amount is distinct from 45.00
     or v_rem_row.remittance_amount is distinct from 205.00 or v_rem_row.invoice_id is distinct from v_inv_row.id
     or v_rem_row.tenant_id is distinct from v_t or v_rem_row.status is distinct from 'pending' then
    fails := fails || coalesce('[M1e remittance ' || coalesce(v_rem_row.gross_amount::text, 'missing') || '/' || coalesce(v_rem_row.remittance_amount::text, '-')
             || ' on ' || coalesce(v_rem_row.invoice_id::text, 'no invoice') || '] ', '[M1e (failed; its message had a NULL)] ');
  end if;
  select coalesce(sum(li.subtotal), 0), count(*), max(li.quantity::text || 'x' || li.unit_price::text) into v_num, v_n, v_txt
    from public.invoice_line_items li where li.invoice_id = v_inv_row.id;
  if v_inv_row.total is distinct from 250.00 or v_num is distinct from v_inv_row.total or v_n <> 1 or v_txt is distinct from '2.00x125.00' then
    fails := fails || coalesce('[M1e invoice ' || coalesce(v_inv_row.total::text, 'missing') || ' vs lines ' || v_num || ' (' || coalesce(v_txt, '-') || ')] ', '[M1e (failed; its message had a NULL)] ');
  end if;
  select count(*), max(total), max(quantity * unit_price) into v_n, v_num, v_txt from public.ndis_claims where shift_id = ms1;
  if v_n <> 1 or v_num is distinct from 250.00 or v_txt::numeric is distinct from 250.00 then
    fails := fails || coalesce('[M1e ' || v_n || ' NDIA drafts for one delivery (total ' || coalesce(v_num::text, '-') || ')] ', '[M1e (failed; its message had a NULL)] ');
  end if;
  if exists (select 1 from public.pm_invoice_reviews where invoice_id = v_inv_row.id) then
    fails := fails || coalesce('[M1e the cancelled plan_managed plan routed it to a plan manager] ', '[M1e (failed; its message had a NULL)] ');
  end if;
  select count(*), max(amount) into v_n, v_num from public.budget_ledger where entry_type = 'debit' and source_id = mc1;
  if v_n <> 1 or v_num is distinct from 250.00 then fails := fails || coalesce('[M1e ' || v_n || ' budget debits (' || coalesce(v_num::text, '-') || ')] ', '[M1e (failed; its message had a NULL)] '); end if;
  -- M1f
  select count(*) filter (where action = 'subcontractor_claim_leg_recorded'), count(*) filter (where action = 'subcontractor_claim_amount_reset')
    into v_n, v_n2 from public.audit_logs where entity_id = mc1;
  if v_n <> 3 or v_n2 <> 1 or not exists (select 1 from public.audit_logs where entity_id = mc1 and action = 'subcontractor_claim_authorized') then
    fails := fails || coalesce('[M1f audit: ' || v_n || ' legs, ' || v_n2 || ' resets] ', '[M1f (failed; its message had a NULL)] ');
  end if;
  -- M1g: nothing more bills it
  j := public.bill_completed_shift(ms1, null);
  if j->>'reason' is distinct from 'billed_through_prtcas_claim' then fails := fails || coalesce('[M1g the mirror shift billed: ' || j::text || '] ', '[M1g (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.review_subcontractor_claim(mc1, 'authorize', null);
    fails := fails || coalesce('[M1g an authorised claim was signed again] ', '[M1g (failed; its message had a NULL)] ');
  exception when others then if sqlerrm <> 'already_reviewed' then fails := fails || coalesce('[M1g unexpected: ' || sqlerrm || '] ', '[M1g (failed; its message had a NULL)] '); end if; end;
  perform pg_temp.tl_su();

  -- ---- M2: RSC-9 rounding ----------------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.review_subcontractor_claim(mc2, 'authorize', 0.004);
    fails := fails || coalesce('[M2 an amount that rounds to 0.00 was accepted: ' || j::text || '] ', '[M2 (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like 'a positive gross%' then fails := fails || coalesce('[M2 unexpected: ' || sqlerrm || '] ', '[M2 (failed; its message had a NULL)] '); end if;
  end;
  j := pg_temp.tl_sign(mc2, 100); if j ? 'error' then fails := fails || coalesce('[M2b sign-off refused: ' || (j->>'error') || '] ', '[M2b (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(mc2, 100); if j ? 'error' then fails := fails || coalesce('[M2b sign-off refused: ' || (j->>'error') || '] ', '[M2b (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_su();
  select i.total, (select sum(li.subtotal) from public.invoice_line_items li where li.invoice_id = i.id),
         (select max(li.quantity::text || 'x' || li.unit_price::text) from public.invoice_line_items li where li.invoice_id = i.id)
    into v_num, v_n, v_txt
    from public.invoices i where i.source_type = 'subcontractor_claim' and i.source_id = mc2;
  if v_num is distinct from 100.00 or v_txt is distinct from '1x100.00' or v_n <> 100 then
    fails := fails || coalesce('[M2b $100 over 3 h: invoice ' || coalesce(v_num::text, 'missing') || ', line ' || coalesce(v_txt, '-') || '] ', '[M2b (failed; its message had a NULL)] ');
  end if;
  if exists (select 1 from public.ndis_claims where shift_id = ms2 and round(quantity * unit_price, 2) <> total) then
    fails := fails || coalesce('[M2b the NDIA draft does not reconcile to its total] ', '[M2b (failed; its message had a NULL)] ');
  end if;

  -- ---- M3: RSC-2 all or nothing --------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.review_subcontractor_claim(mc3, 'authorize', 14000000000);
    fails := fails || coalesce('[M3b an overflowing amount was accepted: ' || j::text || '] ', '[M3b (failed; its message had a NULL)] ');
  exception when others then null; end;
  perform pg_temp.tl_su();
  if (select approved_gross from public.subcontractor_shift_claims where id = mc3) is not null then
    fails := fails || coalesce('[M3b a refused sign-off left an amount] ', '[M3b (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(mc3, 500); if j ? 'error' then fails := fails || coalesce('[M3 sign-off refused: ' || (j->>'error') || '] ', '[M3 (failed; its message had a NULL)] '); end if;     -- $250/h, above the item's price cap
  perform pg_temp.tl_su();
  update public.claim_gate_config set price_cap_mode = 'enforce' where tenant_id = v_t;
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.review_subcontractor_claim(mc3, 'authorize', 500);
    fails := fails || coalesce('[M3 the price-capped NDIA draft did not refuse the authorisation: ' || j::text || '] ', '[M3 (failed; its message had a NULL)] ');
  exception when others then null; end;
  perform pg_temp.tl_su();
  update public.claim_gate_config set price_cap_mode = 'warn' where tenant_id = v_t;
  select * into v_claim from public.subcontractor_shift_claims where id = mc3;
  if v_claim.status is distinct from 'pending_review' or v_claim.prtcas_reviewed_by is not null or v_claim.remittance_id is not null
     or exists (select 1 from public.provider_remittances where shift_id = ms3)
     or exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = mc3)
     or exists (select 1 from public.budget_ledger where entry_type = 'debit' and source_id = mc3)
     or exists (select 1 from public.ndis_claims where shift_id = ms3) then
    fails := fails || coalesce('[M3 a failed authorisation left part of its money (claim ' || coalesce(v_claim.status, 'null') || ')] ', '[M3 (failed; its message had a NULL)] ');
  end if;

  -- ---- M4 / E1: RSC-4 + AZ1-F3 engagement: an engagement that can't be billed is not signed at all -----------------
  -- (the first sign-off is refused too, and the list gives the review's reason as blocked_reason, word for word)
  foreach v_uuid in array array[mc4, mc5] loop
    foreach v_who in array array[v_mgr, v_adm] loop
      perform pg_temp.tl_as(v_who);
      select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt
        from public.get_subcontractor_review_claims() q where q.id = v_uuid;
      j := pg_temp.tl_sign(v_uuid, 200);
      if (v_uuid = mc4 and coalesce(j->>'error', '') not like 'The participant''s engagement is not claimable on % (classification_pending): the claim can''t be billed.')
         or (v_uuid = mc5 and coalesce(j->>'error', '') not like 'No active plan of the participant covers % (no_engagement_for_service_date): the claim can''t be billed.') then
        fails := fails || coalesce(case when v_uuid = mc4 then '[M4 a pending classification: ' else '[M4b a claim with no plan: ' end || 'a sign-off returned ' || j::text || '] ', '[M4 (failed; its message had a NULL)] ');
      end if;
      if v_txt is distinct from '-|' || coalesce(j->>'error', '?') then
        fails := fails || coalesce('[E1 the list does not give the review''s reason: ' || coalesce(v_txt, 'not listed') || '] ', '[E1 (failed; its message had a NULL)] ');
      end if;
    end loop;
  end loop;
  perform pg_temp.tl_su();
  if exists (select 1 from public.provider_remittances where shift_id in (ms4, ms5))
     or exists (select 1 from public.subcontractor_shift_claims where id in (mc4, mc5)
                  and (coordinator_reviewed_at is not null or prtcas_reviewed_at is not null or approved_gross is not null)) then
    fails := fails || coalesce('[M4 a sign-off or money was recorded for an unclaimable engagement] ', '[M4 (failed; its message had a NULL)] ');
  end if;
  -- M4d: an active, claimable engagement whose claim route is 'none' (allowed by classification_configs) is refused too
  insert into public.classification_configs (key, program, management_type, label, claim_route, invoice_prefix)
  values ('tl.no_route', 'ndis', 'self_managed', 'TL no claim route', 'none', 'NDIS');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patnone, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patnone, 1, 'tl.no_route', 'ndis', 'self_managed', 'active', w2 - 30, 'regression fixture (no claim route)');
  foreach v_who in array array[v_mgr, v_adm] loop
    perform pg_temp.tl_as(v_who);
    select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt
      from public.get_subcontractor_review_claims() q where q.id = mc5;
    j := pg_temp.tl_sign(mc5, 200);
    if coalesce(j->>'error', '') not like 'The participant''s engagement has no claim route on %: the claim can''t be billed.'
       or v_txt is distinct from '-|' || coalesce(j->>'error', '?') then
      fails := fails || coalesce('[M4d an engagement with no claim route: ' || j::text || ' / list ' || coalesce(v_txt, 'not listed') || '] ', '[M4d (failed; its message had a NULL)] ');
    end if;
  end loop;
  perform pg_temp.tl_su();
  if exists (select 1 from public.provider_remittances where shift_id = ms5)
     or exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = mc5) then
    fails := fails || coalesce('[M4d an engagement with no claim route was billed] ', '[M4d (failed; its message had a NULL)] ');
  end if;
  -- PatNone has no plan again (its classification goes with it); when the pin failed an invoice holds it, so it stays
  begin delete from public.care_plans where id = v_plan; exception when foreign_key_violation then null; end;

  -- ---- M5: RSC-5 mirror ---------------------------------------------------------------------------------------------
  update public.client_shifts set status = 'cancelled' where id = ms10;
  update public.client_shifts set client_id = v_m_patself where id = ms11;
  foreach v_uuid in array array[mc10, mc11] loop
    perform pg_temp.tl_as(v_mgr);
    begin
      j := public.review_subcontractor_claim(v_uuid, 'authorize', 200);
      fails := fails || coalesce(case when v_uuid = mc10 then '[M5 a cancelled visit was signed: ' else '[M5b a re-pointed visit was signed: ' end || j::text || '] ', '[M5 (failed; its message had a NULL)] ');
    exception when others then
      if sqlerrm not like 'The visit %' then fails := fails || coalesce('[M5 unexpected: ' || sqlerrm || '] ', '[M5 (failed; its message had a NULL)] '); end if;
    end;
  end loop;
  -- M10: a mirror reject is recorded and audited
  begin
    j := public.review_subcontractor_claim(mc10, 'reject', null, null, null, 'cancelled visit');
    if j->>'status' is distinct from 'rejected' or j->>'model' is distinct from 'mirror' then fails := fails || coalesce('[M10 reject returned ' || j::text || '] ', '[M10 (failed; its message had a NULL)] '); end if;
  exception when others then fails := fails || coalesce('[M10 reject was refused: ' || sqlerrm || '] ', '[M10 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if (select status from public.subcontractor_shift_claims where id = mc10) is distinct from 'rejected'
     or not exists (select 1 from public.audit_logs where entity_id = mc10 and action = 'subcontractor_claim_rejected' and user_id = v_mgr) then
    fails := fails || coalesce('[M10 the reject was not recorded and audited] ', '[M10 (failed; its message had a NULL)] ');
  end if;

  -- ---- M6: RSC-6 support item ----------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  -- (AZ1-F3: an NDIA-managed claim with only free text is refused at its first sign-off already)
  j := pg_temp.tl_sign(mc6, 200);
  if coalesce(j->>'error', '') is distinct from 'An NDIA-managed claim needs an NDIS support item on the visit: the claim can''t be billed.' then
    fails := fails || coalesce('[M6 the first sign-off of an NDIA claim with only free text: ' || j::text || '] ', '[M6 (failed; its message had a NULL)] ');
  end if;
  j := pg_temp.tl_sign(mc7, 200); if j ? 'error' then fails := fails || coalesce('[M6b sign-off refused: ' || (j->>'error') || '] ', '[M6b (failed; its message had a NULL)] '); end if;
  j := pg_temp.tl_sign(mc8, 200); if j ? 'error' then fails := fails || coalesce('[M6c sign-off refused: ' || (j->>'error') || '] ', '[M6c (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.review_subcontractor_claim(mc6, 'authorize', 200);
    fails := fails || coalesce('[M6 an NDIA claim with only free text was billed: ' || j::text || '] ', '[M6 (failed; its message had a NULL)] ');
  exception when others then
    if sqlerrm not like '%needs an NDIS support item%' then fails := fails || coalesce('[M6 unexpected: ' || sqlerrm || '] ', '[M6 (failed; its message had a NULL)] '); end if;
  end;
  j := pg_temp.tl_sign(mc7, 200); if j ? 'error' then fails := fails || coalesce('[M6b sign-off refused: ' || (j->>'error') || '] ', '[M6b (failed; its message had a NULL)] '); end if;
  j := pg_temp.tl_sign(mc8, 200); if j ? 'error' then fails := fails || coalesce('[M6c sign-off refused: ' || (j->>'error') || '] ', '[M6c (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_su();
  select li.support_item_number into v_txt from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
   where i.source_type = 'subcontractor_claim' and i.source_id = mc7;
  if v_txt is not null or not exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = mc7)
     or exists (select 1 from public.ndis_claims where shift_id = ms7) then
    fails := fails || coalesce('[M6b free text became the support item: ' || coalesce(v_txt, 'null') || '] ', '[M6b (failed; its message had a NULL)] ');
  end if;
  if exists (select 1 from public.ndis_claims where support_item_number = 'Garden maintenance') then
    fails := fails || coalesce('[M6 an NDIA draft carries free text] ', '[M6 (failed; its message had a NULL)] ');
  end if;
  select support_item_number into v_txt from public.ndis_claims where shift_id = ms8;
  if v_txt is distinct from v_item then fails := fails || coalesce('[M6c a current PAPL item in the service type was not used: ' || coalesce(v_txt, 'no claim') || '] ', '[M6c (failed; its message had a NULL)] '); end if;

  -- ---- M7: RSC-7 plan-managed --------------------------------------------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(mc9, 200); if j ? 'error' then fails := fails || coalesce('[M7 sign-off refused: ' || (j->>'error') || '] ', '[M7 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(mc9, 200); if j ? 'error' then fails := fails || coalesce('[M7 sign-off refused: ' || (j->>'error') || '] ', '[M7 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_su();
  select id into v_inv from public.invoices where source_type = 'subcontractor_claim' and source_id = mc9;
  if not exists (select 1 from public.pm_invoice_reviews r where r.invoice_id = v_inv and r.participant_id = v_patpm and r.entity_id = v_pment) then
    fails := fails || coalesce('[M7 the plan-manager review was not created] ', '[M7 (failed; its message had a NULL)] ');
  end if;
  if (select invoice_id from public.provider_remittances where shift_id = ms9) is distinct from v_inv or v_inv is null then
    fails := fails || coalesce('[M7 the remittance is not linked to PRTCAS''s invoice] ', '[M7 (failed; its message had a NULL)] ');
  end if;
  if exists (select 1 from public.ndis_claims where shift_id = ms9) then fails := fails || coalesce('[M7 a plan-managed claim drafted an NDIA claim] ', '[M7 (failed; its message had a NULL)] '); end if;
  if (select reviewed_by from public.subcontractor_shift_claims where id = mc9) is distinct from v_adm then
    fails := fails || coalesce('[M7b the PRTCAS operator who signed last is not reviewed_by] ', '[M7b (failed; its message had a NULL)] ');
  end if;

  -- ---- M8: F3 mirror-client shifts are billed only through the claim ------------------------------------------------------
  -- the subcontractor gives its mirror client a claimable care plan of its own
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t1, v_m_pat, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t1, v_plan, v_m_pat, 1, 'ndis.self_managed', 'ndis', 'self_managed', 'active', w2 - 30, 'regression fixture');
  j := public.bill_completed_shift(ms13, null);
  if j->>'reason' is distinct from 'billed_through_prtcas_claim' then fails := fails || coalesce('[M8 a mirror-client shift billed in the subcontractor''s tenant: ' || j::text || '] ', '[M8 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_t1adm);
  begin
    j := public.bill_my_completed_shift(ms13);
    if coalesce((j->>'billed')::boolean, false) then fails := fails || coalesce('[M8 bill_my_completed_shift billed a mirror-client shift] ', '[M8 (failed; its message had a NULL)] '); end if;
  exception when others then null; end;
  begin
    j := public.authorize_shift(ms12, 'coordinator', true, null);
    fails := fails || coalesce('[M8b a mirror-client shift took a leg: ' || j::text || '] ', '[M8b (failed; its message had a NULL)] ');
  exception when check_violation then
    if sqlerrm <> 'billed_through_prtcas_claim' then fails := fails || coalesce('[M8b unexpected: ' || sqlerrm || '] ', '[M8b (failed; its message had a NULL)] '); end if;
  end;
  perform pg_temp.tl_su();
  j := public.bill_unbilled_completed_shifts(100000);
  if exists (select 1 from public.invoice_shift_links where shift_id in (ms1, ms2, ms12, ms13))
     or exists (select 1 from public.invoices where tenant_id = v_t1 and billing_client_id = v_m_pat) then
    fails := fails || coalesce('[M8 the sweeper billed a mirror-client shift] ', '[M8 (failed; its message had a NULL)] ');
  end if;

  -- ---- M9: F4 the subcontractor's edit leaves PRTCAS's remittance alone -------------------------------------------------
  perform pg_temp.tl_as(v_t1adm);
  update public.client_shifts set end_time = '11:30' where id = ms1;
  get diagnostics v_n = row_count;
  perform pg_temp.tl_su();
  if v_n <> 1 then fails := fails || coalesce('[M9 fixture: the subcontractor''s edit matched ' || v_n || ' rows] ', '[M9 (failed; its message had a NULL)] '); end if;
  select count(*), max(status) into v_n, v_txt from public.provider_remittances where shift_id = ms1;
  if v_n <> 1 or v_txt is distinct from 'pending' then
    fails := fails || coalesce('[M9 the subcontractor''s edit rewrote PRTCAS''s remittance: ' || v_n || ' rows, ' || coalesce(v_txt, '-') || '] ', '[M9 (failed; its message had a NULL)] ');
  end if;

  -- ---- R: RSC-11 record_funder_payment ----------------------------------------------------------------------------------
  select id into v_rem from public.provider_remittances where shift_id = sp1 and entry_kind = 'original';
  if v_rem is null then fails := fails || coalesce('[R fixture: sp1 has no remittance] ', '[X (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_out);
  begin
    perform public.record_funder_payment(v_rem, now() - interval '1 day');
    fails := fails || coalesce('[R1 a manager with no tenant recorded a funder payment] ', '[R1 (failed; its message had a NULL)] ');
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || coalesce('[R1 unexpected: ' || sqlerrm || '] ', '[R1 (failed; its message had a NULL)] '); end if; end;
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.record_funder_payment(v_rem, now() + interval '3 days');
    fails := fails || coalesce('[R2 a future funder payment was recorded] ', '[R2 (failed; its message had a NULL)] ');
  exception when others then if sqlerrm not like '%future%' then fails := fails || coalesce('[R2 unexpected: ' || sqlerrm || '] ', '[R2 (failed; its message had a NULL)] '); end if; end;
  begin
    perform public.record_funder_payment(v_rem, now() - interval '1 day');
  exception when others then fails := fails || coalesce('[R3 recording a funder payment was refused: ' || sqlerrm || '] ', '[R3 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if not exists (select 1 from public.audit_logs where entity_id = v_rem and action = 'funder_payment_recorded' and user_id = v_mgr) then
    fails := fails || coalesce('[R3 the funder payment was not audited] ', '[R3 (failed; its message had a NULL)] ');
  end if;
  if (select funder_paid_at from public.provider_remittances where id = v_rem) is null then fails := fails || coalesce('[R3 funder_paid_at not set] ', '[R3 (failed; its message had a NULL)] '); end if;

  -- =============================================================================================== review round 1
  -- ---- L3 / L4 / N1: the claims list's tenant and staff gates; a non-staff caller can't review ---------------------
  perform pg_temp.tl_as(v_mgr);
  select count(*) into v_n from public.get_subcontractor_review_claims() q where q.id in (c7, c17, mc22);
  if v_n <> 3 then fails := fails || coalesce('[L3 fixture: the manager lists ' || v_n || ' of 3 claims] ', '[L3 (failed; its message had a NULL)] '); end if;
  -- T2 has no claims, so its manager lists nothing (the ids are compared as variables: a subquery on the claims table
  -- would run under T2's RLS and see none of T's claims either way)
  perform pg_temp.tl_as(v_t2mgr);
  select count(*), count(*) filter (where q.id in (c7, c17, mc22)) into v_n, v_n2 from public.get_subcontractor_review_claims() q;
  if v_n <> 0 or v_n2 <> 0 then
    fails := fails || coalesce('[L3 another tenant''s manager lists ' || v_n || ' claims, ' || v_n2 || ' of them T''s] ', '[L3 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_emp);
  select count(*) into v_n from public.get_subcontractor_review_claims();
  if v_n <> 0 then fails := fails || coalesce('[L4 an in-tenant user with no staff role lists ' || v_n || ' claims] ', '[L4 (failed; its message had a NULL)] '); end if;
  foreach v_sql in array array[format('select public.review_subcontractor_claim(%L, ''authorize'', null)', c17),
                               format('select public.review_subcontractor_claim(%L, ''reject'', null)', c17),
                               format('select public.review_subcontractor_claim(%L, ''authorize'', 200)', mc22),
                               format('select public.review_subcontractor_claim(%L, ''reject'', null)', mc22)] loop
    v_txt := pg_temp.tl_try(v_sql);
    if v_txt is distinct from '42501 not_authorised' then
      fails := fails || coalesce('[N1 an in-tenant user with no staff role: ' || v_txt || '] ', '[N1 (failed; its message had a NULL)] ');
    end if;
  end loop;
  perform pg_temp.tl_su();

  -- ---- S5c: a space visit taken out of the subcontractor's space ----------------------------------------------------
  update public.client_shifts set subcontractor_entity_id = null, employee_id = null where id = sp12;
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''authorize'', null)', c12));
  if v_txt not like '23514 The visit is no longer in this subcontractor''s space%' then
    fails := fails || coalesce('[S5c a visit out of the subcontractor''s space: ' || v_txt || '] ', '[S5c (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  if exists (select 1 from public.client_shifts where id = sp12 and coordinator_authorized_at is not null) then
    fails := fails || coalesce('[S5c a leg was recorded] ', '[S5c (failed; its message had a NULL)] ');
  end if;

  -- ---- B1 / B2: the space amount is what billing bills, and the sign-offs are bound to it ---------------------------
  -- the worker left early: 1.5 h of a 2 h roster (before anyone signed)
  update public.client_attendance set worked_hours = 1.5, check_out = check_in + interval '90 minutes' where shift_id = sp13;
  perform pg_temp.tl_as(v_mgr);
  select q.shift_amount::text || '|' || q.est_amount::text into v_txt from public.get_subcontractor_review_claims() q where q.id = c13;
  if v_txt is distinct from '150.00|200.00' then
    fails := fails || coalesce('[B1 the list shows ' || coalesce(v_txt, 'nothing') || ', not what billing bills (150.00)] ', '[B1 (failed; its message had a NULL)] ');
  end if;
  j := pg_temp.tl_sign(c13, null);
  if j->>'leg' is distinct from 'coordinator' then fails := fails || coalesce('[B2 fixture: the coordinator sign-off: ' || j::text || '] ', '[B2 (failed; its message had a NULL)] '); end if;
  -- B2: the signer then raises the hours (through RLS, as a manager may)
  update public.client_attendance set worked_hours = 1.75, check_out = check_in + interval '105 minutes' where shift_id = sp13;
  get diagnostics v_n = row_count;
  perform pg_temp.tl_su();
  if v_n <> 1 then fails := fails || coalesce('[B2 fixture: the attendance edit matched ' || v_n || ' rows] ', '[B2 (failed; its message had a NULL)] '); end if;
  if exists (select 1 from public.client_shifts where id = sp13
               and (coordinator_authorized_at is not null or coordinator_authorized_by is not null
                    or provider_authorized_at is not null or authorization_status is distinct from 'pending')) then
    fails := fails || coalesce('[B2 the attendance edit left the coordinator leg in place] ', '[B2 (failed; its message had a NULL)] ');
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = sp13 and action = 'shift_authorization_reset' and user_id = v_mgr
                    and new_data->'changed' = '["attendance"]'::jsonb and old_data->>'coordinator_authorized_by' = v_mgr::text) then
    fails := fails || coalesce('[B2 the reset is not audited] ', '[B2 (failed; its message had a NULL)] ');
  end if;
  -- B2b: the PRTCAS operator signs: only a leg, no money
  perform pg_temp.tl_as(v_adm);
  select q.shift_amount::text || '|' || q.coordinator_done || '|' || coalesce(q.next_leg_for_me, '-') into v_txt
    from public.get_subcontractor_review_claims() q where q.id = c13;
  if v_txt is distinct from '175.00|false|prtcas' then fails := fails || coalesce('[B2c the operator is shown ' || coalesce(v_txt, 'nothing') || '] ', '[B2c (failed; its message had a NULL)] '); end if;
  j := pg_temp.tl_sign(c13, null);
  if j->>'status' is distinct from 'leg_recorded' or j->>'leg' is distinct from 'prtcas' or coalesce((j->>'coordinator_done')::boolean, true) then
    fails := fails || coalesce('[B2b the PRTCAS sign-off after the edit: ' || j::text || '] ', '[B2b (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  if exists (select 1 from public.invoice_line_items where shift_id = sp13) or exists (select 1 from public.provider_remittances where shift_id = sp13) then
    fails := fails || coalesce('[B2b an amount nobody saw was billed] ', '[B2b (failed; its message had a NULL)] ');
  end if;
  -- B2c: the coordinator signs the amount the list now shows; the visit bills exactly that
  perform pg_temp.tl_as(v_mgr);
  select q.shift_amount into v_num from public.get_subcontractor_review_claims() q where q.id = c13;
  j := pg_temp.tl_sign(c13, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or (j->'billing'->>'total')::numeric is distinct from v_num or v_num is distinct from 175.00
     or (select round(sum(li.quantity * li.unit_price), 2) from public.invoice_line_items li where li.shift_id = sp13) is distinct from 175.00
     or (select gross_amount from public.provider_remittances where shift_id = sp13 and entry_kind = 'original') is distinct from 175.00 then
    fails := fails || coalesce('[B2c the re-signed visit billed ' || coalesce(j->'billing'->>'total', j::text) || ' against a listed ' || coalesce(v_num::text, '-') || '] ', '[B2c (failed; its message had a NULL)] ');
  end if;

  -- ---- B3: native pre-authorisation before delivery keeps working -----------------------------------------------------
  -- (a) a subcontractor worker's shift with no claim: both legs before the visit, then check-in, check-out, completion
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_sub, w2 + 10, '13:00', '15:00', 'scheduled', 100, 'ndis', v_item) returning id into s_pre;
  -- (b) a space visit authorised before delivery (its claim is staged on completion)
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, subcontractor_entity_id, shift_date,
                                    start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 9, '13:00', '15:00', 'scheduled', 100, 'ndis', v_item) returning id into sp14;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_pre, 'coordinator'); j2 := pg_temp.tl_leg(sp14, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_pre, 'provider'); j2 := pg_temp.tl_leg(sp14, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or j2->>'status' is distinct from 'authorized' then
    fails := fails || coalesce('[B3 fixture: the pre-authorisations: ' || j::text || ' / ' || j2::text || '] ', '[B3 (failed; its message had a NULL)] ');
  end if;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  select v_t, v_alice, x.emp, x.s, ((w2 + x.d) + time '13:00') at time zone 'UTC', -33.790 + 0.0001, 150.990 + 0.0001
    from (values (s_pre, v_e_sub, 10), (sp14, v_e_space, 9)) x(s, emp, d);
  update public.client_attendance a set check_out = a.check_in + interval '2 hours', worked_hours = 2 where a.shift_id in (s_pre, sp14);
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_pre, sp14);
  if (select count(*) from public.client_shifts where id in (s_pre, sp14) and authorization_status = 'authorized'
        and coordinator_authorized_by = v_mgr and provider_authorized_by = v_adm) <> 2 then
    fails := fails || coalesce('[B3 check-in or check-out undid a pre-authorisation] ', '[B3 (failed; its message had a NULL)] ');
  end if;
  j := public.bill_completed_shift(s_pre, null);
  if not coalesce((j->>'billed')::boolean, false) then fails := fails || coalesce('[B3 a pre-authorised shift did not bill: ' || j::text || '] ', '[B3 (failed; its message had a NULL)] '); end if;
  select id, sub_invoice_id into c14, v_si from public.subcontractor_shift_claims where shift_id = sp14;
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_su();
  j := public.bill_unbilled_completed_shifts(100000);
  select * into v_claim from public.subcontractor_shift_claims where id = c14;
  if v_claim.status is distinct from 'authorized' or v_claim.remittance_id is null
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = sp14 and i.deleted_at is null) <> 1 then
    fails := fails || coalesce('[B3b a space visit authorised before delivery: claim ' || coalesce(v_claim.status, 'missing') || '] ', '[B3b (failed; its message had a NULL)] ');
  end if;

  -- ---- D1 / D2: MP-2 a mirror visit already billed in the subcontractor's own workspace ------------------------------
  -- D1: invoiced in T1 (a per-shift invoice) before it became a mirror visit: completing it stages no claim
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t1, v_m_pat, v_emp_b, w2 + 7, '13:00', '15:00', 'scheduled', 100, 'ndis', v_item) returning id into ms21;
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, source_type, source_id, reference)
  values (v_t1, 'TL-T1-' || left(ms21::text, 8), 200, 0, 200, current_date + 14, 'client_shift', ms21, 'TL T1 own client');
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t1, v_m_pat, v_emp_b, ms21, ((w2 + 7) + time '13:00') at time zone 'UTC', ((w2 + 7) + time '15:00') at time zone 'UTC', 2,
          -33.790 + 0.0001, 150.990 + 0.0001);
  update public.client_shifts set status = 'completed', completed_at = now() where id = ms21;
  if exists (select 1 from public.subcontractor_shift_claims where shift_id = ms21) then
    fails := fails || coalesce('[D1 a mirror visit billed in the subcontractor''s workspace was staged for PRTCAS] ', '[D1 (failed; its message had a NULL)] ');
  end if;
  -- D2: a staged claim whose visit then shows a live T1 invoice
  insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, source_type, source_id, reference)
  values (v_t1, 'TL-T1-' || left(ms19::text, 8), 200, 0, 200, current_date + 14, 'client_shift', ms19, 'TL T1 own client');
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''authorize'', 200)', mc19));
  if v_txt not like '23514 The visit is already billed in the subcontractor''s own workspace: this claim can''t be authorised%' then
    fails := fails || coalesce('[D2 a visit billed in the subcontractor''s workspace: ' || v_txt || '] ', '[D2 (failed; its message had a NULL)] ');
  end if;
  select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt from public.get_subcontractor_review_claims() q where q.id = mc19;
  if v_txt not like '-|The visit is already billed in the subcontractor''s own workspace%' then
    fails := fails || coalesce('[D2 the list for it: ' || coalesce(v_txt, 'not listed') || '] ', '[D2 (failed; its message had a NULL)] ');
  end if;
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''reject'', null)', mc19));
  perform pg_temp.tl_su();
  if (select status from public.subcontractor_shift_claims where id = mc19) is distinct from 'rejected'
     or exists (select 1 from public.provider_remittances where shift_id in (ms19, ms21)) then
    fails := fails || coalesce('[D2 the claim could not be rejected, or money was created] ', '[D2 (failed; its message had a NULL)] ');
  end if;

  -- ---- I1..I4: MP-3 / AUTHZ-2 the mirror support item is validated and bound to the sign-offs -----------------------
  -- I1: free text in the shift's item column is no item: the list shows no item before any sign-off (R1-C5) and why it
  -- can't be signed, and an NDIA-managed claim is refused at its first sign-off (AZ1-F3)
  perform pg_temp.tl_as(v_mgr);
  select coalesce(q.approved_item, '-') || '|' || coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt
    from public.get_subcontractor_review_claims() q where q.id = mc18;
  if v_txt is distinct from '-|-|An NDIA-managed claim needs an NDIS support item on the visit: the claim can''t be billed.' then
    fails := fails || coalesce('[I1 the list for a free-text item: ' || coalesce(v_txt, 'not listed') || '] ', '[I1 (failed; its message had a NULL)] ');
  end if;
  j := pg_temp.tl_sign(mc18, 200);
  if coalesce(j->>'error', '') not like '%needs an NDIS support item%' then
    fails := fails || coalesce('[I1 the first sign-off on a free-text item: ' || j::text || '] ', '[I1 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(mc18, 200);
  if coalesce(j->>'error', '') not like '%needs an NDIS support item%' then
    fails := fails || coalesce('[I1 free text on the shift was billed as the item: ' || j::text || '] ', '[I1 (failed; its message had a NULL)] ');
  end if;
  -- I2: the PAPL item is snapshotted at the first sign-off, and listed (before that: the item it would snapshot)
  select q.approved_item into v_txt from public.get_subcontractor_review_claims() q where q.id = mc17;
  if v_txt is distinct from v_item then fails := fails || coalesce('[I2 the list before the first sign-off shows item ' || coalesce(v_txt, 'none') || '] ', '[I2 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(mc17, 200);
  perform pg_temp.tl_su();
  if j->>'approved_item' is distinct from v_item or (select approved_item from public.subcontractor_shift_claims where id = mc17) is distinct from v_item then
    fails := fails || coalesce('[I2 the first sign-off did not snapshot the item: ' || j::text || '] ', '[I2 (failed; its message had a NULL)] ');
  end if;
  -- I3: the subcontractor changes its shift's item after the coordinator signed item A. AZ1-F2: the list shows the new
  -- item with no sign-off counting, and the PRTCAS operator's call records NO leg: both sign-offs are cleared and the
  -- new item snapshotted (item_changed, audited), so no leg binds an item its signer was not shown
  perform pg_temp.tl_as(v_t1adm);
  update public.client_shifts set ndis_support_item_number = '01_013_0107_1_1' where id = ms17;
  get diagnostics v_n = row_count;
  foreach v_who in array array[v_adm, v_mgr] loop
    perform pg_temp.tl_as(v_who);
    select coalesce(q.approved_item, '-') || '|' || q.coordinator_done || '|' || q.prtcas_done || '|' || coalesce(q.signed_by_me, '-')
           || '|' || coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt
      from public.get_subcontractor_review_claims() q where q.id = mc17;
    if v_n <> 1 or v_txt is distinct from ('01_013_0107_1_1|false|false|-|' || (case when v_who = v_adm then 'prtcas' else 'coordinator' end) || '|-') then
      fails := fails || coalesce('[I3 the list after the item changed (edit rows ' || v_n || '): ' || coalesce(v_txt, 'not listed') || '] ', '[I3 (failed; its message had a NULL)] ');
    end if;
  end loop;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(mc17, null);
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = mc17;
  if j->>'status' is distinct from 'item_changed' or j->>'leg' is not null or not coalesce((j->>'item_reset')::boolean, false)
     or coalesce((j->>'amount_reset')::boolean, true) or coalesce((j->>'coordinator_done')::boolean, true)
     or coalesce((j->>'prtcas_done')::boolean, true) or j->>'approved_item' is distinct from '01_013_0107_1_1'
     or v_claim.coordinator_reviewed_by is not null or v_claim.coordinator_reviewed_at is not null
     or v_claim.prtcas_reviewed_by is not null or v_claim.prtcas_reviewed_at is not null
     or v_claim.approved_item is distinct from '01_013_0107_1_1' or v_claim.status is distinct from 'pending_review' then
    fails := fails || coalesce('[I3 a different item at the second sign-off: ' || j::text || '] ', '[I3 (failed; its message had a NULL)] ');
  end if;
  if exists (select 1 from public.provider_remittances where shift_id = ms17)
     or not exists (select 1 from public.audit_logs where entity_id = mc17 and action = 'subcontractor_claim_item_reset' and user_id = v_adm
                       and old_data->>'approved_item' = v_item and old_data->>'coordinator_by' = v_mgr::text
                       and new_data->>'approved_item' = '01_013_0107_1_1' and new_data->'leg' = 'null'::jsonb)
     or exists (select 1 from public.audit_logs where entity_id = mc17 and action = 'subcontractor_claim_leg_recorded' and user_id = v_adm) then
    fails := fails || coalesce('[I3 money was created, a leg was recorded, or the reset is not audited] ', '[I3 (failed; its message had a NULL)] ');
  end if;
  -- I4: both sign-offs are given again on the new item (the first states the amount); the money carries it
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(mc17, 200);
  if j->>'status' is distinct from 'leg_recorded' or j->>'leg' is distinct from 'prtcas' or j->>'approved_item' is distinct from '01_013_0107_1_1' then
    fails := fails || coalesce('[I4 the first sign-off on the new item: ' || j::text || '] ', '[I4 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(mc17, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or j->>'approved_item' is distinct from '01_013_0107_1_1'
     or (select support_item_number from public.ndis_claims where shift_id = ms17) is distinct from '01_013_0107_1_1'
     or (select li.support_item_number from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where i.source_type = 'subcontractor_claim' and i.source_id = mc17) is distinct from '01_013_0107_1_1' then
    fails := fails || coalesce('[I4 the agreed item was not billed: ' || j::text || '] ', '[I4 (failed; its message had a NULL)] ');
  end if;
  -- I5: the same when the PRTCAS operator signed first (R1-C1): the coordinator's call after the item changed records
  -- no leg, and the operator's leg is gone (by and at)
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(mc26, 200);
  if j->>'leg' is distinct from 'prtcas' then fails := fails || coalesce('[I5 fixture: the operator''s first sign-off: ' || j::text || '] ', '[I5 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_t1adm);
  update public.client_shifts set ndis_support_item_number = '01_013_0107_1_1' where id = ms26;
  -- the list already shows the new item with neither sign-off counting, to the operator who signed too
  foreach v_who in array array[v_adm, v_mgr] loop
    perform pg_temp.tl_as(v_who);
    select coalesce(q.approved_item, '-') || '|' || q.coordinator_done || '|' || q.prtcas_done || '|' || coalesce(q.signed_by_me, '-')
           || '|' || coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt
      from public.get_subcontractor_review_claims() q where q.id = mc26;
    if v_txt is distinct from ('01_013_0107_1_1|false|false|-|' || (case when v_who = v_adm then 'prtcas' else 'coordinator' end) || '|-') then
      fails := fails || coalesce('[I5 the list after the item changed: ' || coalesce(v_txt, 'not listed') || '] ', '[I5 (failed; its message had a NULL)] ');
    end if;
  end loop;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(mc26, null);
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = mc26;
  if j->>'status' is distinct from 'item_changed' or j->>'leg' is not null
     or v_claim.prtcas_reviewed_by is not null or v_claim.prtcas_reviewed_at is not null
     or v_claim.coordinator_reviewed_by is not null or v_claim.coordinator_reviewed_at is not null
     or exists (select 1 from public.provider_remittances where shift_id = ms26)
     or exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = mc26) then
    fails := fails || coalesce('[I5 an item change after the operator signed first: ' || j::text || '] ', '[I5 (failed; its message had a NULL)] ');
  end if;

  -- ---- M1h / M4c: a mirror first sign-off needs an amount; two active plans are ambiguous ----------------------------
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''authorize'', null)', mc22));
  if v_txt is distinct from '22023 a positive gross claim amount is required' then
    fails := fails || coalesce('[M1h a first sign-off without an amount: ' || v_txt || '] ', '[M1h (failed; its message had a NULL)] ');
  end if;
  -- M4c: two active plans covering the date: no sign-off at all (AZ1-F3), and the list says why
  select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt
    from public.get_subcontractor_review_claims() q where q.id = mc16;
  j := pg_temp.tl_sign(mc16, 200);
  perform pg_temp.tl_su();
  if coalesce(j->>'error', '') not like 'More than one active plan of the participant covers % (ambiguous_engagement)%'
     or v_txt is distinct from '-|' || coalesce(j->>'error', '?')
     or exists (select 1 from public.provider_remittances where shift_id = ms16)
     or exists (select 1 from public.subcontractor_shift_claims where id = mc16 and coordinator_reviewed_at is not null) then
    fails := fails || coalesce('[M4c two active plans: ' || j::text || ' / list ' || coalesce(v_txt, 'not listed') || '] ', '[M4c (failed; its message had a NULL)] ');
  end if;

  -- ---- U1 / U2: AUTHZ-1 an auditor login signs nothing ----------------------------------------------------------------
  foreach v_who in array array[v_aud1, v_aud2] loop
    if not public._is_auditor_login(v_who) then fails := fails || coalesce('[U1 fixture: not an auditor login] ', '[U1 (failed; its message had a NULL)] '); end if;
    perform pg_temp.tl_as(v_who);
    foreach v_sql in array array[format('select public.authorize_shift(%L, ''coordinator'', true, null)', s_aud),
                                 format('select public.authorize_shift(%L, ''provider'', true, null)', s_aud),
                                 format('select public.authorize_shift(%L, ''coordinator'', false, null)', s_aud),
                                 format('select public.review_subcontractor_claim(%L, ''authorize'', null)', c17),
                                 format('select public.review_subcontractor_claim(%L, ''reject'', null)', c17),
                                 format('select public.review_subcontractor_claim(%L, ''authorize'', 200)', mc22),
                                 format('select public.review_subcontractor_claim(%L, ''reject'', null)', mc22)] loop
      v_txt := pg_temp.tl_try(v_sql);
      if v_txt is distinct from '42501 auditor_login_cannot_sign' then
        fails := fails || coalesce('[U1 ' || case v_who when v_aud1 then 'auditor role' else 'assignment row' end
                                   || ': ' || v_txt || ' for ' || left(v_sql, 60) || '] ', '[U1 (failed; its message had a NULL)] ');
      end if;
    end loop;
    -- U2: a dedicated auditor login holds no staff role, so the claims list offers it nothing (no claim, so no leg)
    select string_agg(coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-'), ', ') into v_txt
      from public.get_subcontractor_review_claims() q;
    if v_txt is not null then
      fails := fails || coalesce('[U2 an auditor login is listed ' || v_txt || '] ', '[U2 (failed; its message had a NULL)] ');
    end if;
  end loop;
  perform pg_temp.tl_su();
  if exists (select 1 from public.client_shifts where id in (s_aud, sp17)
               and (coordinator_authorized_at is not null or provider_authorized_at is not null or authorization_status = 'rejected'))
     or (select count(*) from public.subcontractor_shift_claims where id in (c17, mc22) and status = 'pending_review'
           and coordinator_reviewed_at is null and prtcas_reviewed_at is null) <> 2 then
    fails := fails || coalesce('[U1 an auditor login changed a sign-off] ', '[U1 (failed; its message had a NULL)] ');
  end if;
  -- U3: AZ1-F1 an auditor_session_started audit row is no auditor marker: any login with a tenant can insert one naming
  -- anyone (aud3 has one, a forged one names mgr2). aud3, a plain manager, is offered its leg and signs it
  perform pg_temp.tl_as(v_emp);
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
    values (v_t, v_mgr2, 'auditor_session_started', 'auditor_assignment', '{"tier": 1, "access": "read_only", "tl": "forged"}'::jsonb);
  exception when others then null;   -- (refused once audit_logs inserts are tightened, task #12)
  end;
  perform pg_temp.tl_su();
  if public._is_auditor_login(v_aud3) or public._is_auditor_login(v_mgr2)
     or not exists (select 1 from public.audit_logs where user_id = v_aud3 and action = 'auditor_session_started') then
    fails := fails || coalesce('[U3 an audit_logs session row made an ordinary login an auditor login] ', '[U3 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_aud3);
  select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt from public.get_subcontractor_review_claims() q where q.id = mc22;
  j := pg_temp.tl_sign(mc22, 200);
  j2 := pg_temp.tl_leg(s_aud, 'coordinator');
  perform pg_temp.tl_su();
  if v_txt is distinct from 'coordinator|-' or j->>'status' is distinct from 'leg_recorded' or j->>'leg' is distinct from 'coordinator'
     or j2 ? 'error' or (select coordinator_reviewed_by from public.subcontractor_shift_claims where id = mc22) is distinct from v_aud3 then
    fails := fails || coalesce('[U3 a manager with a session audit row could not sign: ' || coalesce(v_txt, 'not listed') || ' / ' || j::text || ' / ' || j2::text || '] ', '[U3 (failed; its message had a NULL)] ');
  end if;

  -- ---- F1 / F2 / T1: a billing failure, and the retry ----------------------------------------------------------------
  -- sp_a (B2f): a submitted space visit whose billing fails once both legs are in
  sp_a := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 6, '09:00', '11:00', v_item, null);
  select id, sub_invoice_id into c_a, v_uuid from public.subcontractor_shift_claims where shift_id = sp_a;
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_uuid);
  perform pg_temp.tl_su();
  -- sp_nl (F4): both legs given on its shift while its claim is still a draft (claim_not_submitted), then submitted, so
  -- the review's retry is its first billing attempt
  sp_nl := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 26, '09:00', '11:00', v_item, null);
  select id, sub_invoice_id into c_nl, v_uuid from public.subcontractor_shift_claims where shift_id = sp_nl;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp_nl, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(sp_nl, 'provider');
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_uuid);
  perform pg_temp.tl_su();
  if j->'billing'->>'reason' is distinct from 'claim_not_submitted'
     or (select status from public.subcontractor_shift_claims where id = c_nl) is distinct from 'pending_review'
     or exists (select 1 from public.shift_alerts where shift_id = sp_nl and alert_type = 'billing_failed') then
    fails := fails || coalesce('[F4 fixture: native legs on a draft claim, then submitted: ' || j::text || '] ', '[F4 (failed; its message had a NULL)] ');
  end if;
  execute format('create trigger tl_inject_fault before insert on public.invoice_line_items for each row when (new.shift_id in (%L, %L, %L, %L)) execute function pg_temp.tl_fail()',
                 s_fail, sp16, sp_a, sp_nl);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_a, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_a, null);
  perform pg_temp.tl_su();
  if j->>'billing_reason' is distinct from 'billing_failed'
     or (select authorization_status from public.client_shifts where id = sp_a) is distinct from 'authorized' then
    fails := fails || coalesce('[B2f fixture: both legs with a failing billing: ' || j::text || '] ', '[B2f (failed; its message had a NULL)] ');
  end if;
  -- F1: a subcontractor shift with no claim: the second leg's billing raises
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_fail, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_fail, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or j->'billing' is distinct from '{"billed": false, "reason": "billing_failed"}'::jsonb then
    fails := fails || coalesce('[F1 authorize_shift reported a billing failure as ' || j::text || '] ', '[F1 (failed; its message had a NULL)] ');
  end if;
  if not exists (select 1 from public.shift_alerts where shift_id = s_fail and alert_type = 'billing_failed' and description like '%injected billing fault%') then
    fails := fails || coalesce('[F1 the billing_failed alert does not keep the error] ', '[F1 (failed; its message had a NULL)] ');
  end if;
  -- F2: the space claim review
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c16, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c16, null);
  if j->>'status' is distinct from 'leg_recorded' or j->>'billing_reason' is distinct from 'billing_failed'
     or j->'billing'->>'reason' is distinct from 'billing_failed' or not coalesce((j->>'prtcas_done')::boolean, false) then
    fails := fails || coalesce('[F2 the review reported a billing failure as ' || j::text || '] ', '[F2 (failed; its message had a NULL)] ');
  end if;
  -- T1: someone who signed neither leg retries while it still fails
  perform pg_temp.tl_as(v_mgr2);
  select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt from public.get_subcontractor_review_claims() q where q.id = c16;
  if v_txt is distinct from '-|Both sign-offs are in: the visit is waiting to be billed' then
    fails := fails || coalesce('[T1 the list for a visit with both sign-offs: ' || coalesce(v_txt, 'not listed') || '] ', '[T1 (failed; its message had a NULL)] ');
  end if;
  j := pg_temp.tl_sign(c16, null);
  if j->>'status' is distinct from 'billing_retried' or j->>'leg' is not null or j->>'billing_reason' is distinct from 'billing_failed' then
    fails := fails || coalesce('[T1 a failing retry returned ' || j::text || '] ', '[T1 (failed; its message had a NULL)] ');
  end if;
  -- F4: R1-C5 a failing retry that is the visit's first billing attempt says so and raises the billing_failed alert
  perform pg_temp.tl_as(v_mgr2);
  j := pg_temp.tl_sign(c_nl, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'billing_retried' or j->>'billing_reason' is distinct from 'billing_failed'
     or not exists (select 1 from public.shift_alerts where shift_id = sp_nl and alert_type = 'billing_failed'
                       and description like '%injected billing fault%') then
    fails := fails || coalesce('[F4 a failing first billing by the retry: ' || j::text || '] ', '[F4 (failed; its message had a NULL)] ');
  end if;
  execute 'drop trigger tl_inject_fault on public.invoice_line_items';
  -- B2f: after both legs (billing failed, claim still pending_review) an hour taken off keeps them (round 3, D2: a
  -- decrease bills less than both people were shown), and a raise puts the shift back to pending with no legs, so
  -- billing waits for two new sign-offs instead of billing it unsigned
  update public.client_attendance set worked_hours = 1.5 where shift_id = sp_a;
  if (select authorization_status from public.client_shifts where id = sp_a and coordinator_authorized_at is not null
         and provider_authorized_at is not null) is distinct from 'authorized' then
    fails := fails || coalesce('[B2f a shorter visit cleared both sign-offs] ', '[B2f (failed; its message had a NULL)] ');
  end if;
  update public.client_attendance set worked_hours = 2.4 where shift_id = sp_a;
  j := public.bill_completed_shift(sp_a, null);
  if (select authorization_status || '|' || (coordinator_authorized_at is null)::text || '|' || (provider_authorized_at is null)::text
        from public.client_shifts where id = sp_a) is distinct from 'pending|true|true'
     or coalesce((j->>'billed')::boolean, true) or j->>'reason' is distinct from 'awaiting_claim_review' then
    fails := fails || coalesce('[B2f an attendance change after both legs left the visit billable: ' || j::text || '] ', '[B2f (failed; its message had a NULL)] ');
  end if;
  -- the coordinator signed last (the PRTCAS leg an hour earlier)
  update public.client_shifts set provider_authorized_at = provider_authorized_at - interval '1 hour' where id = sp16;
  perform pg_temp.tl_as(v_mgr2);
  j := pg_temp.tl_sign(c16, null);
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c16;
  if j->>'status' is distinct from 'authorized' or j->>'leg' is not null or v_claim.status is distinct from 'authorized'
     or v_claim.reviewed_by is distinct from v_mgr or v_claim.coordinator_reviewed_by is distinct from v_mgr
     or v_claim.prtcas_reviewed_by is distinct from v_adm then
    fails := fails || coalesce('[T1 the retried claim: ' || j::text || ', reviewed by mgr: ' || coalesce((v_claim.reviewed_by = v_mgr)::text, 'null') || '] ', '[T1 (failed; its message had a NULL)] ');
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = c16 and action = 'subcontractor_claim_authorized' and user_id = v_mgr
                    and new_data->>'billed_by' = v_mgr2::text) then
    fails := fails || coalesce('[T1 the authorisation is audited to the retrier, not the signer] ', '[T1 (failed; its message had a NULL)] ');
  end if;

  -- ---- F3: R1-C3 a remittance failure on a staged visit rolls its whole billing back ---------------------------------
  execute format('create trigger tl_inject_remit_fault before insert on public.provider_remittances for each row when (new.shift_id in (%L, %L)) execute function pg_temp.tl_fail()',
                 sp_rf, s_rf2);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_rf, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_rf, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'leg_recorded' or j->>'billing_reason' is distinct from 'billing_failed'
     or j->'billing' is distinct from '{"billed": false, "reason": "billing_failed"}'::jsonb then
    fails := fails || coalesce('[F3 the review reported a remittance failure as ' || j::text || '] ', '[F3 (failed; its message had a NULL)] ');
  end if;
  if exists (select 1 from public.invoice_line_items where shift_id = sp_rf) or exists (select 1 from public.invoice_shift_links where shift_id = sp_rf)
     or exists (select 1 from public.budget_ledger where shift_id = sp_rf and entry_type = 'debit')
     or exists (select 1 from public.provider_remittances where shift_id = sp_rf)
     or (select status from public.subcontractor_shift_claims where id = c_rf) is distinct from 'pending_review' then
    fails := fails || coalesce('[F3 part of a failed billing persisted (a line, link, debit or remittance)] ', '[F3 (failed; its message had a NULL)] ');
  end if;
  if not exists (select 1 from public.shift_alerts where shift_id = sp_rf and alert_type = 'billing_failed'
                   and description like 'The subcontractor''s remittance could not be recorded%injected billing fault%')
     or exists (select 1 from public.shift_alerts where shift_id = sp_rf and alert_type = 'remittance_failed') then
    fails := fails || coalesce('[F3 the remittance failure is not alerted as a billing failure] ', '[F3 (failed; its message had a NULL)] ');
  end if;
  -- F3b: a subcontractor shift with no claim keeps the rule it had: billed, with a remittance_failed alert
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_rf2, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_rf2, 'provider');
  perform pg_temp.tl_su();
  if not coalesce((j->'billing'->>'billed')::boolean, false) or coalesce((j->'billing'->>'remittance_created')::boolean, true)
     or exists (select 1 from public.provider_remittances where shift_id = s_rf2)
     or not exists (select 1 from public.shift_alerts where shift_id = s_rf2 and alert_type = 'remittance_failed') then
    fails := fails || coalesce('[F3b a remittance failure on a shift with no claim: ' || j::text || '] ', '[F3b (failed; its message had a NULL)] ');
  end if;
  execute 'drop trigger tl_inject_remit_fault on public.provider_remittances';
  -- a retry (by someone who signed neither leg) then bills it cleanly, once
  perform pg_temp.tl_as(v_mgr2);
  j := pg_temp.tl_sign(c_rf, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized'
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id where li.shift_id = sp_rf and i.deleted_at is null) <> 1
     or (select count(*) from public.provider_remittances where shift_id = sp_rf) <> 1
     or (select count(*) from public.budget_ledger where shift_id = sp_rf and entry_type = 'debit') <> 1
     or (select remittance_id from public.subcontractor_shift_claims where id = c_rf) is distinct from
          (select id from public.provider_remittances where shift_id = sp_rf) then
    fails := fails || coalesce('[F3 the retry after a remittance failure: ' || j::text || '] ', '[F3 (failed; its message had a NULL)] ');
  end if;

  -- ---- P5: MP-5 after a post-billing correction the claim and the accounting push follow the live remittance ----------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_r, null); j := pg_temp.tl_sign(c_z, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_r, null); j2 := pg_temp.tl_sign(c_z, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or j2->>'status' is distinct from 'authorized' then
    fails := fails || coalesce('[P5 fixture: ' || j::text || ' / ' || j2::text || '] ', '[P5 (failed; its message had a NULL)] ');
  end if;
  -- corrected after billing: sp_r was 1.5 h, sp_z was not delivered at all
  update public.client_attendance set worked_hours = 1.5, check_out = check_in + interval '90 minutes' where shift_id = sp_r;
  update public.client_attendance set worked_hours = null, check_out = check_in where shift_id = sp_z;
  select id into v_rebill from public.provider_remittances where shift_id = sp_r and entry_kind = 'rebill' and status = 'pending';
  if v_rebill is null or (select gross_amount from public.provider_remittances where id = v_rebill) is distinct from 150.00
     or (select remittance_id from public.subcontractor_shift_claims where id = c_r) is distinct from v_rebill then
    fails := fails || coalesce('[P5 the claim does not point at the live rebill] ', '[P5 (failed; its message had a NULL)] ');
  end if;
  select count(*), coalesce(sum((l->>'quantity')::numeric * (l->>'unit_price')::numeric), 0) into v_n, v_num
    from public.accounting_subcontractor_invoices_to_push(v_ent2, 100) a cross join lateral jsonb_array_elements(a.lines) l;
  if v_n <> 1 or v_num is distinct from 150.00 then
    fails := fails || coalesce('[P5 the accounting push sends ' || v_n || ' lines worth ' || v_num || ', not the live 150.00] ', '[P5 (failed; its message had a NULL)] ');
  end if;
  select sub_invoice_id into v_si from public.subcontractor_shift_claims where id = c_r;
  -- (the correction was an hour before the push: the pushed line already has the rebill's amount)
  update public.provider_remittances set created_at = now() - interval '1 hour' where id = v_rebill;
  perform public.mark_subcontractor_invoice_synced(v_si, 'tl-xero-1', 'xero');
  update public.provider_remittances set status = 'paid', paid_at = now() where id = v_rebill;
  select string_agg(q.remittance_id::text || '|' || q.gross_amount::text || '|' || q.adjusted, ',') into v_txt
    from public.accounting_subcontractor_remittances_to_post(v_ent2, 'xero', 100) q;
  if v_txt is distinct from v_rebill::text || '|150.00|false' then
    fails := fails || coalesce('[P5 the paid rebill is queued as ' || coalesce(v_txt, 'nothing') || '] ', '[P5 (failed; its message had a NULL)] ');
  end if;
  -- P5b: once money has moved, a further correction leaves the claim on its paid row, flagged adjusted (manual posting)
  update public.client_attendance set worked_hours = 1.25, check_out = check_in + interval '75 minutes' where shift_id = sp_r;
  select string_agg(q.remittance_id::text || '|' || q.adjusted, ',') into v_txt
    from public.accounting_subcontractor_remittances_to_post(v_ent2, 'xero', 100) q;
  if (select remittance_id from public.subcontractor_shift_claims where id = c_r) is distinct from v_rebill
     or (select count(*) from public.provider_remittances where shift_id = sp_r and status = 'pending' and entry_kind in ('reversal', 'rebill')) <> 2
     or v_txt is distinct from v_rebill::text || '|true' then
    fails := fails || coalesce('[P5b a correction after payment moved the claim or was not flagged: ' || coalesce(v_txt, 'nothing queued') || '] ', '[P5b (failed; its message had a NULL)] ');
  end if;

  -- ---- H1..H3: the round-1 helpers, directly ------------------------------------------------------------------------
  -- H1 _shift_billable_amount is bill_completed_shift's rule: attendance hours, cents-rounded total; a non-hourly PAPL
  --    unit bills one occurrence; no attendance -> the rostered span
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 1, '09:00', '11:00', 'scheduled', 33.33, 'ndis', v_item) returning id into v_uuid;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_bob, v_e_sub, v_uuid, ((w2 + 1) + time '09:00') at time zone 'UTC', ((w2 + 1) + time '10:20') at time zone 'UTC', 1.33);
  select b.hours::text || '|' || b.quantity::text || '|' || b.unit || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '1.33|1.33|H|44.33' then fails := fails || coalesce('[H1 hourly: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 2, '09:00', '11:00', 'scheduled', 50, 'ndis', '01_010_0107_1_1') returning id into v_uuid;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_bob, v_e_sub, v_uuid, ((w2 + 2) + time '09:00') at time zone 'UTC', ((w2 + 2) + time '11:00') at time zone 'UTC', 2);
  select b.hours::text || '|' || b.quantity::text || '|' || b.unit || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '2.00|1|E|50.00' then fails := fails || coalesce('[H1 one occurrence: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 3, '10:00', '12:30', 'scheduled', 100, 'ndis', v_item) returning id into v_uuid;
  select b.hours::text || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '2.50|250.00' then fails := fails || coalesce('[H1 rostered span: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_PRICE_GUIDE_ITEM', 'TL price-guide-only item', 'Each', 40, w2 - 30);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 4, '09:00', '11:00', 'scheduled', 40, 'ndis', 'TL_PRICE_GUIDE_ITEM') returning id into v_uuid;
  select b.quantity::text || '|' || b.unit || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '1|E|40.00' then fails := fails || coalesce('[H1 price-guide unit: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 15, '22:00', '02:00', 'scheduled', 10, 'ndis', v_item) returning id into v_uuid;
  select b.hours::text || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '4.00|40.00' then fails := fails || coalesce('[H1 overnight rostered span: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  insert into ndis.papl_catalogue (item_number, unit, effective_from, effective_to) values ('TL_OLD_EACH_ITEM', 'E', date '2020-01-01', date '2020-12-31');
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 16, '09:00', '11:00', 'scheduled', 30, 'ndis', 'TL_OLD_EACH_ITEM') returning id into v_uuid;
  select b.quantity::text || '|' || b.unit || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '2.00|H|60.00' then fails := fails || coalesce('[H1 an expired PAPL unit was used: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  -- R1-C6: attendance summing to zero hours bills the rostered span
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 17, '09:00', '11:00', 'scheduled', 10, 'ndis', v_item) returning id into v_uuid;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_bob, v_e_sub, v_uuid, ((w2 + 17) + time '09:00') at time zone 'UTC', ((w2 + 17) + time '09:00') at time zone 'UTC', 0);
  select b.hours::text || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '2.00|20.00' then fails := fails || coalesce('[H1 zero worked hours: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  -- a PAPL row effective after the visit (next year's guide loaded early) does not set the unit
  insert into ndis.papl_catalogue (item_number, unit, effective_from, effective_to)
  values ('TL_FUTURE_ITEM', 'H', w2 - 365, null), ('TL_FUTURE_ITEM', 'E', w2 + 100, null);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 18, '09:00', '11:00', 'scheduled', 10, 'ndis', 'TL_FUTURE_ITEM') returning id into v_uuid;
  select b.quantity::text || '|' || b.unit || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '2.00|H|20.00' then fails := fails || coalesce('[H1 a future-dated PAPL unit was used: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  -- another tenant's price-guide row does not set the unit, and the price guide's 'Hour' is unit H
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_PG_TENANT_ITEM', 'TL tenant item', 'Hour', 10, w2 - 60), (v_t2, 'TL_PG_TENANT_ITEM', 'TL other tenant''s row', 'Each', 10, w2 - 10);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 19, '09:00', '11:00', 'scheduled', 10, 'ndis', 'TL_PG_TENANT_ITEM') returning id into v_uuid;
  select b.quantity::text || '|' || b.unit || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '2.00|H|20.00' then fails := fails || coalesce('[H1 the price-guide unit (another tenant''s row, or Hour unmapped): ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  -- with two current PAPL rows the newest wins (the price guide holds one row per tenant and item)
  insert into ndis.papl_catalogue (item_number, unit, effective_from, effective_to)
  values ('TL_TWO_ROWS_ITEM', 'H', w2 - 400, null), ('TL_TWO_ROWS_ITEM', 'E', w2 - 30, null);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_bob, v_e_sub, w2 + 20, '09:00', '11:00', 'scheduled', 10, 'ndis', 'TL_TWO_ROWS_ITEM') returning id into v_uuid;
  select b.quantity::text || '|' || b.unit || '|' || b.total::text into v_txt from public._shift_billable_amount(v_uuid) b;
  if v_txt is distinct from '1|E|10.00' then fails := fails || coalesce('[H1 two current PAPL rows, the newest did not win: ' || coalesce(v_txt, 'no row') || '] ', '[H1 (failed; its message had a NULL)] '); end if;
  -- H2 _papl_item_at: only a PAPL item current at the date
  insert into ndis.papl_catalogue (item_number, unit, effective_from, effective_to) values ('TL_WITHDRAWN_ITEM', 'H', date '2020-01-01', date '2020-12-31');
  if public._papl_item_at(v_item, w2) is distinct from v_item or public._papl_item_at('Garden maintenance', w2) is not null
     or public._papl_item_at('TL_WITHDRAWN_ITEM', w2) is not null or public._papl_item_at(v_item, date '2026-01-01') is not null
     or public._papl_item_at(null, w2) is not null then
    fails := fails || coalesce('[H2 _papl_item_at accepts an item that is not current at the date] ', '[H2 (failed; its message had a NULL)] ');
  end if;
  -- H3 _later_leg_signer: the later sign-off; on a tie the billing actor when they signed, else the PRTCAS leg
  if public._later_leg_signer(v_mgr, now(), v_adm, now() + interval '1 hour', v_mgr) is distinct from v_adm
     or public._later_leg_signer(v_mgr, now() + interval '1 hour', v_adm, now(), v_adm) is distinct from v_mgr
     or public._later_leg_signer(v_mgr, now(), v_adm, now(), v_mgr) is distinct from v_mgr
     or public._later_leg_signer(v_mgr, now(), v_adm, now(), v_mgr2) is distinct from v_adm
     or public._later_leg_signer(null, null, null, null, v_mgr2) is distinct from v_mgr2 then
    fails := fails || coalesce('[H3 _later_leg_signer does not pick the later signer] ', '[H3 (failed; its message had a NULL)] ');
  end if;

  -- ---- B2d: round 3 (D2) an attendance change clears a signed visit's legs exactly when it makes the visit bill more ----
  -- (sp12's claim is pending_review; its shift is not invoiced.) Each case starts from a fresh coordinator sign-off, so
  -- it covers what the visit bills just before the change. Until round 3 every change of these columns cleared the
  -- legs; now a decrease, or a change that bills the same, keeps them, and an overrun approval is audited as 'overrun'.
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, notes)
  values (v_t, v_alice, v_e_space, sp12, ((w2 + 12) + time '13:00') at time zone 'UTC', ((w2 + 12) + time '14:00') at time zone 'UTC', 1, 'tl second row')
  returning id into v_rebill;   -- (an attendance id here)
  select id into v_att0 from public.client_attendance where shift_id = sp12 and id <> v_rebill;
  -- B2e: nobody has signed sp12 yet, so that attendance row cleared nothing (no reset row)
  if exists (select 1 from public.audit_logs where entity_id = sp12 and action = 'shift_authorization_reset'
               and new_data->'changed' @> '["attendance"]'::jsonb) then
    fails := fails || coalesce('[B2e an attendance change on a visit with no sign-offs wrote a reset] ', '[B2e (failed; its message had a NULL)] ');
  end if;
  -- 2 h + 1 h = 300.00 when the first case is signed
  foreach v_case in array array[
      jsonb_build_object('sql', format('update public.client_attendance set notes = ''tl edited note'' where id = %L', v_rebill), 'reset', false),
      jsonb_build_object('sql', format('update public.client_attendance set worked_hours = 0.9 where id = %L', v_rebill), 'reset', false),
      jsonb_build_object('sql', format('update public.client_attendance set check_in = check_in + interval ''5 minutes'' where id = %L', v_rebill), 'reset', false),
      jsonb_build_object('sql', format('update public.client_attendance set check_out = check_out - interval ''5 minutes'' where id = %L', v_rebill), 'reset', false),
      jsonb_build_object('sql', format('update public.client_attendance set overrun_approved_at = now() where id = %L', v_rebill), 'reset', false),
      jsonb_build_object('sql', format('update public.client_attendance set overrun_approved_by = %L where id = %L', v_mgr, v_rebill), 'reset', false),
      jsonb_build_object('sql', format('update public.client_attendance set worked_hours = 1.2 where id = %L', v_rebill), 'reset', true, 'changed', 'attendance'),
      jsonb_build_object('sql', format('update public.client_attendance set worked_hours = 1.5, overrun_approved_at = now() - interval ''1 minute'' where id = %L', v_rebill), 'reset', true, 'changed', 'overrun'),
      jsonb_build_object('sql', format('update public.client_attendance set worked_hours = 1.6, overrun_approved_by = %L where id = %L', v_mgr2, v_rebill), 'reset', true, 'changed', 'overrun'),
      jsonb_build_object('sql', format('update public.client_attendance set shift_id = null where id = %L', v_rebill), 'reset', false),
      jsonb_build_object('sql', format('insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours) values (%L, %L, %L, %L, %L, %L, 0.5)',
             v_t, v_alice, v_e_space, sp12, ((w2 + 12) + time '13:00') at time zone 'UTC', ((w2 + 12) + time '13:30') at time zone 'UTC'), 'reset', true, 'changed', 'attendance'),
      jsonb_build_object('sql', format('delete from public.client_attendance where shift_id = %L and worked_hours = 0.5', sp12), 'reset', false),
      jsonb_build_object('sql', format('update public.client_attendance set worked_hours = 1.5 where id = %L', v_att0), 'reset', false),
      -- the visit's last row moved off it: billing falls back to the 2 h roster, more than the 1.5 h signed
      jsonb_build_object('sql', format('update public.client_attendance set shift_id = null where id = %L', v_att0), 'reset', true, 'changed', 'attendance'),
      jsonb_build_object('sql', format('insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, notes) values (%L, %L, %L, %L, %L, %L, 1, ''tl last row'')',
             v_t, v_alice, v_e_space, sp12, ((w2 + 12) + time '13:00') at time zone 'UTC', ((w2 + 12) + time '14:00') at time zone 'UTC'), 'reset', false),
      -- and the last row removed: the same
      jsonb_build_object('sql', format('delete from public.client_attendance where shift_id = %L and notes = ''tl last row''', sp12), 'reset', true, 'changed', 'attendance')] loop
    if exists (select 1 from public.client_shifts where id = sp12 and coordinator_authorized_at is not null) then
      perform pg_temp.tl_as(v_mgr); perform public.authorize_shift(sp12, 'coordinator', false, null, pg_temp.tl_seen(sp12), pg_temp.tl_seen_item(sp12)); perform pg_temp.tl_su();
    end if;
    perform pg_temp.tl_as(v_mgr);
    j := pg_temp.tl_leg(sp12, 'coordinator');
    perform pg_temp.tl_su();
    if j ? 'error' then fails := fails || coalesce('[B2d fixture: the leg was refused: ' || (j->>'error') || '] ', '[B2d (failed; its message had a NULL)] '); end if;
    select count(*) into v_n3 from public.audit_logs where entity_id = sp12 and action = 'shift_authorization_reset'
       and new_data->'changed' = jsonb_build_array(coalesce(v_case->>'changed', 'attendance'));
    execute v_case->>'sql';
    v_b := exists (select 1 from public.client_shifts where id = sp12 and coordinator_authorized_at is not null);
    if v_b is distinct from not (v_case->>'reset')::boolean then
      fails := fails || coalesce('[B2d ' || case when v_b then 'the legs survived' else 'the legs were cleared' end || ': ' || left(v_case->>'sql', 90) || '] ', '[B2d (failed; its message had a NULL)] ');
    elsif (v_case->>'reset')::boolean
          and (select count(*) from public.audit_logs where entity_id = sp12 and action = 'shift_authorization_reset'
                 and user_id is null and new_data->'changed' = jsonb_build_array(v_case->>'changed')) is distinct from v_n3 + 1 then
      fails := fails || coalesce('[B2d the reset is not audited as ' || (v_case->>'changed') || ': ' || left(v_case->>'sql', 90) || '] ', '[B2d (failed; its message had a NULL)] ');
    end if;
  end loop;

  -- ---- B4: an attendance edit on an invoiced visit leaves its legs (its money follows the invoice) ----------------------
  -- (round 3: a raise, which would clear an uninvoiced visit's legs)
  update public.client_attendance set worked_hours = 2.4 where shift_id = sp10;
  if not exists (select 1 from public.client_shifts where id = sp10 and authorization_status = 'authorized'
                   and coordinator_authorized_at is not null and provider_authorized_at is not null)
     or (select status from public.subcontractor_shift_claims where id = c10) is distinct from 'pending_review' then
    fails := fails || coalesce('[B4 an attendance edit cleared the legs of an invoiced visit] ', '[B4 (failed; its message had a NULL)] ');
  end if;

  -- ---- S5d: a claim whose visit was deleted can't be authorised (and says so) -------------------------------------------
  delete from public.client_attendance where shift_id = sp12;
  delete from public.shift_pay where shift_id = sp12;
  delete from public.client_shifts where id = sp12;
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''authorize'', null)', c12));
  if v_txt not like '23514 The visit this claim is for no longer exists:%' then
    fails := fails || coalesce('[S5d a claim for a deleted visit: ' || v_txt || '] ', '[S5d (failed; its message had a NULL)] ');
  end if;
  -- S5e: it can still be rejected (there is no shift left to reject)
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''reject'', null, null, null, ''visit deleted'')', c12));
  perform pg_temp.tl_su();
  if v_txt is distinct from 'ALLOWED' or (select status from public.subcontractor_shift_claims where id = c12) is distinct from 'rejected' then
    fails := fails || coalesce('[S5e a claim whose visit was deleted can''t be rejected: ' || v_txt || '] ', '[S5e (failed; its message had a NULL)] ');
  end if;

  -- ---- H3b: the coordinator signs last (same time): reviewed_by is the coordinator -----------------------------------
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c17, null);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c17, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or (select reviewed_by from public.subcontractor_shift_claims where id = c17) is distinct from v_mgr then
    fails := fails || coalesce('[H3b the coordinator who signed last is not reviewed_by: ' || j::text || '] ', '[H3b (failed; its message had a NULL)] ');
  end if;

  -- ---- X2: R1-3 an authorised space visit whose invoice was deleted is billed again only after two fresh sign-offs ----
  -- (its own week, so deleting that weekly invoice releases only this visit)
  sp_w := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 7, '09:00', '11:00', v_item, null);
  select id, sub_invoice_id into c_w, v_uuid from public.subcontractor_shift_claims where shift_id = sp_w;
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_uuid);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_w, null);
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.review_subcontractor_claim(c_w, 'authorize', null, null, null, 'tl W3 final sign-off');
  exception when others then j := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.tl_su();
  v_inv := public.shift_invoice_id(sp_w);
  if j->>'status' is distinct from 'authorized' or v_inv is null then
    fails := fails || coalesce('[W3 fixture: the visit was not authorised and billed: ' || j::text || '] ', '[W3 (failed; its message had a NULL)] ');
  end if;
  -- S1i: the final signer's note is kept on the authorised space claim
  if (select review_note from public.subcontractor_shift_claims where id = c_w) is distinct from 'tl W3 final sign-off' then
    fails := fails || coalesce('[S1i the final sign-off note was not kept on the space claim] ', '[S1i (failed; its message had a NULL)] ');
  end if;
  update public.invoices set deleted_at = now() where id = v_inv;
  select * into v_claim from public.subcontractor_shift_claims where id = c_w;
  if v_claim.status is distinct from 'pending_review' or v_claim.reviewed_by is not null
     or exists (select 1 from public.client_shifts where id = sp_w
                  and (coordinator_authorized_at is not null or provider_authorized_at is not null or authorization_status = 'authorized'))
     or not exists (select 1 from public.audit_logs where entity_id = sp_w and action = 'shift_authorization_reset'
                       and new_data->'changed' = '["invoice_removed"]'::jsonb)
     or not exists (select 1 from public.audit_logs where entity_id = c_w and action = 'subcontractor_claim_reopened'
                       and new_data->>'released' = 'invoice_deleted' and old_data->>'status' = 'authorized') then
    fails := fails || coalesce('[X2 deleting the invoice did not clear the legs and reopen the claim (claim ' || coalesce(v_claim.status, '-') || ')] ', '[X2 (failed; its message had a NULL)] ');
  end if;
  -- the sweeper does not bill it on its own, and waiting for the sign-offs is no unauthorised delivery
  perform public.bill_unbilled_completed_shifts(100000);
  j := public.bill_completed_shift(sp_w, null);
  if public.shift_invoice_id(sp_w) is not null or j->>'reason' is distinct from 'awaiting_claim_review'
     or coalesce((select subcontractor_liability from public.client_shifts where id = sp_w), false) then
    fails := fails || coalesce('[X2 the released visit was billed again with no sign-off: ' || j::text || '] ', '[X2 (failed; its message had a NULL)] ');
  end if;
  -- two fresh sign-offs bill it again, once, on a new invoice; the claim is on the live rebill. The second one is
  -- given from the shift (authorize_shift), so billing itself authorises the claim on a re-billing (no new original)
  perform pg_temp.tl_as(v_mgr2);
  j := pg_temp.tl_sign(c_w, null);
  perform pg_temp.tl_as(v_op);
  j := pg_temp.tl_leg(sp_w, 'provider');
  perform pg_temp.tl_su();
  v_inv2 := public.shift_invoice_id(sp_w);
  select * into v_claim from public.subcontractor_shift_claims where id = c_w;
  if j->>'status' is distinct from 'authorized' or not coalesce((j->'billing'->>'billed')::boolean, false)
     or v_inv2 is null or v_inv2 = v_inv or v_claim.status is distinct from 'authorized'
     or v_claim.coordinator_reviewed_by is distinct from v_mgr2 or v_claim.prtcas_reviewed_by is distinct from v_op
     or (select count(*) from public.provider_remittances where shift_id = sp_w and entry_kind = 'original') <> 1
     or (select status from public.provider_remittances where id = v_claim.remittance_id) is distinct from 'pending'
     or (select entry_kind from public.provider_remittances where id = v_claim.remittance_id) is distinct from 'rebill'
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = sp_w and i.deleted_at is null) <> 1 then
    fails := fails || coalesce('[X2 the re-signed visit (invoice ' || coalesce(v_inv2::text, 'none') || ', claim ' || coalesce(v_claim.status, '-') || '): ' || j::text || '] ', '[X2 (failed; its message had a NULL)] ');
  end if;

  -- =============================================================================================== review round 2
  -- ---- B5: R1-1 a space visit signed before delivery: delivery keeps the legs, a draft-claim overrun clears them ----
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, subcontractor_entity_id, shift_date,
                                    start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 1, '16:00', '18:00', 'scheduled', 100, 'ndis', v_item) returning id into sp_d;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp_d, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(sp_d, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' then fails := fails || coalesce('[B5 fixture: the pre-authorisation: ' || j::text || '] ', '[B5 (failed; its message had a NULL)] '); end if;
  -- delivered: check-in, check-out with 8 h recorded (held at the 2 h roster), then completion stages the draft claim
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  values (v_t, v_alice, v_e_space, sp_d, ((w2 + 1) + time '16:00') at time zone 'UTC', -33.790 + 0.0001, 150.990 + 0.0001)
  returning id into v_att;
  update public.client_attendance set check_out = check_in + interval '8 hours', worked_hours = 8 where id = v_att;
  update public.client_shifts set status = 'completed', completed_at = now() where id = sp_d;
  select id, sub_invoice_id into c_d, v_si from public.subcontractor_shift_claims where shift_id = sp_d;
  if (select status from public.subcontractor_shift_claims where id = c_d) is distinct from 'draft'
     or (select worked_hours = 2 and recorded_hours = 8 from public.client_attendance where id = v_att) is not true
     or not exists (select 1 from public.client_shifts where id = sp_d and authorization_status = 'authorized'
                      and coordinator_authorized_by = v_mgr and provider_authorized_by = v_adm) then
    fails := fails || coalesce('[B5 delivery undid a pre-authorisation, or the visit is not staged as a draft] ', '[B5 (failed; its message had a NULL)] ');
  end if;
  -- while the claim is still a draft, one manager approves the 8 h: both legs are cleared
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.approve_hours_overrun(sp_d, 8, 'tl approved while the claim is a draft');
  exception when others then fails := fails || coalesce('[B5 fixture: the overrun approval was refused: ' || sqlerrm || '] ', '[B5 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if exists (select 1 from public.client_shifts where id = sp_d
               and (coordinator_authorized_at is not null or provider_authorized_at is not null or authorization_status = 'authorized'))
     or not exists (select 1 from public.audit_logs where entity_id = sp_d and action = 'shift_authorization_reset' and user_id = v_mgr
                       and new_data->'changed' = '["overrun"]'::jsonb) then
    fails := fails || coalesce('[B5 an overrun approved while the claim was a draft left the legs in place] ', '[B5 (failed; its message had a NULL)] ');
  end if;
  -- the subcontractor submits; nothing bills the 8 h nobody signed, and it is no unauthorised delivery
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_su();
  perform public.bill_unbilled_completed_shifts(100000);
  j := public.bill_completed_shift(sp_d, null);
  if (select status from public.subcontractor_shift_claims where id = c_d) is distinct from 'pending_review'
     or j->>'reason' is distinct from 'awaiting_claim_review'
     or exists (select 1 from public.invoice_line_items where shift_id = sp_d) or exists (select 1 from public.provider_remittances where shift_id = sp_d)
     or coalesce((select subcontractor_liability from public.client_shifts where id = sp_d), false) then
    fails := fails || coalesce('[B5 the visit was billed with no sign-off on its amount: ' || j::text || '] ', '[B5 (failed; its message had a NULL)] ');
  end if;

  -- ---- G1: R1-2 a price-guide change of a staged visit's item clears its legs -------------------------------------
  perform pg_temp.tl_as(v_mgr);
  select q.shift_amount into v_num from public.get_subcontractor_review_claims() q where q.id = c_pg;
  j := pg_temp.tl_sign(c_pg, null);
  if v_num is distinct from 100.00 or j->>'leg' is distinct from 'coordinator' then
    fails := fails || coalesce('[G1 fixture: a 2 h visit of a price-guide ''Each'' item lists ' || coalesce(v_num::text, '-') || ' / ' || j::text || '] ', '[G1 (failed; its message had a NULL)] ');
  end if;
  -- the manager (tenant staff may write the price guide) makes the item hourly
  update public.ndis_price_guide set unit = 'Hour' where id = v_pg;
  get diagnostics v_n = row_count;
  perform pg_temp.tl_su();
  if v_n <> 1 or exists (select 1 from public.client_shifts where id = sp_pg and (coordinator_authorized_at is not null or authorization_status = 'authorized'))
     or not exists (select 1 from public.audit_logs where entity_id = sp_pg and action = 'shift_authorization_reset' and user_id = v_mgr
                       and new_data->'changed' = '["price_guide"]'::jsonb and old_data->>'coordinator_authorized_by' = v_mgr::text) then
    fails := fails || coalesce('[G1 a price-guide unit change left the coordinator leg (rows ' || v_n || ')] ', '[G1 (failed; its message had a NULL)] ');
  end if;
  -- the PRTCAS operator is shown the new amount, and its sign-off records a leg only
  perform pg_temp.tl_as(v_adm);
  select q.shift_amount::text || '|' || q.coordinator_done || '|' || coalesce(q.next_leg_for_me, '-') into v_txt
    from public.get_subcontractor_review_claims() q where q.id = c_pg;
  j := pg_temp.tl_sign(c_pg, null);
  perform pg_temp.tl_su();
  if v_txt is distinct from '200.00|false|prtcas' or j->>'status' is distinct from 'leg_recorded' or coalesce((j->>'coordinator_done')::boolean, true)
     or exists (select 1 from public.invoice_line_items where shift_id = sp_pg) or exists (select 1 from public.provider_remittances where shift_id = sp_pg) then
    fails := fails || coalesce('[G1 after the unit change: list ' || coalesce(v_txt, 'not listed') || ', sign-off ' || j::text || '] ', '[G1 (failed; its message had a NULL)] ');
  end if;
  -- G1b: every change that can pick another unit clears them: the row removed or added, the effective date, the item
  -- number either way, the row's tenant either way (one leg at a time, so nothing bills in between)
  foreach v_sql in array array[
      format('delete from public.ndis_price_guide where id = %L', v_pg),
      format('insert into public.ndis_price_guide (id, tenant_id, support_item_number, support_item_name, unit, price_national, effective_from) values (%L, %L, ''TL_PG_SPACE_ITEM'', ''TL row again'', ''Hour'', 100, %L)', v_pg, v_t, w2 - 60),
      format('update public.ndis_price_guide set effective_from = %L where id = %L', w2 - 50, v_pg),
      format('update public.ndis_price_guide set support_item_number = ''TL_PG_OTHER_ITEM'' where id = %L', v_pg),
      format('update public.ndis_price_guide set support_item_number = ''TL_PG_SPACE_ITEM'' where id = %L', v_pg),
      format('update public.ndis_price_guide set tenant_id = %L where id = %L', v_t2, v_pg),
      format('update public.ndis_price_guide set tenant_id = %L where id = %L', v_t, v_pg)] loop
    if not exists (select 1 from public.client_shifts where id = sp_pg and (coordinator_authorized_at is not null or provider_authorized_at is not null)) then
      perform pg_temp.tl_as(v_mgr);
      j := pg_temp.tl_leg(sp_pg, 'coordinator');
      perform pg_temp.tl_su();
      if j ? 'error' then fails := fails || coalesce('[G1b fixture: the leg was refused: ' || (j->>'error') || '] ', '[G1b (failed; its message had a NULL)] '); end if;
    end if;
    execute v_sql;
    if exists (select 1 from public.client_shifts where id = sp_pg and (coordinator_authorized_at is not null or provider_authorized_at is not null)) then
      fails := fails || coalesce('[G1b the legs survived: ' || left(v_sql, 100) || '] ', '[G1b (failed; its message had a NULL)] ');
    end if;
  end loop;
  -- G1c: a change that bills nothing different (the same unit with a new price, any price) and another tenant's row
  -- leave them
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp_pg, 'coordinator');
  perform pg_temp.tl_su();
  update public.ndis_price_guide set unit = unit, price_national = 130 where id = v_pg;
  update public.ndis_price_guide set price_national = 140 where id = v_pg;
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t2, 'TL_PG_SPACE_ITEM', 'TL other tenant''s row', 'Each', 100, w2 - 5);
  if not exists (select 1 from public.client_shifts where id = sp_pg and coordinator_authorized_by = v_mgr and coordinator_authorized_at is not null) then
    fails := fails || coalesce('[G1c a price-only change or another tenant''s row cleared the legs: ' || j::text || '] ', '[G1c (failed; its message had a NULL)] ');
  end if;

  -- G1e: a staged visit whose claim is still a draft is reset too
  sp_pg2 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 3, '16:00', '18:00', 'TL_PG_SPACE_ITEM', null);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp_pg2, 'coordinator');
  perform pg_temp.tl_su();
  update public.ndis_price_guide set unit = 'Each' where id = v_pg;
  if (select status from public.subcontractor_shift_claims where shift_id = sp_pg2) is distinct from 'draft' or j ? 'error'
     or exists (select 1 from public.client_shifts where id = sp_pg2 and coordinator_authorized_at is not null) then
    fails := fails || coalesce('[G1e a price-guide change left a draft claim''s visit signed: ' || j::text || '] ', '[G1e (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp_pg, 'coordinator');
  perform pg_temp.tl_su();

  -- ---- X1: R1-3 a billed space visit taken off its invoice needs two fresh sign-offs to be billed again ------------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_rm, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_rm, null);
  perform pg_temp.tl_su();
  select l.line_item_id into v_line from public.invoice_shift_links l where l.shift_id = sp_rm and l.released_at is null;
  if j->>'status' is distinct from 'authorized' or v_line is null then
    fails := fails || coalesce('[X1 fixture: the visit was not authorised and billed: ' || j::text || '] ', '[X1 (failed; its message had a NULL)] ');
  end if;
  -- one manager removes the line from the draft weekly invoice
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.remove_weekly_invoice_line(v_line, 'tl correction after review');
  exception when others then fails := fails || coalesce('[X1 fixture: the line could not be removed: ' || sqlerrm || '] ', '[X1 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c_rm;
  if v_claim.status is distinct from 'pending_review' or v_claim.reviewed_by is not null
     or v_claim.coordinator_reviewed_by is not null or v_claim.coordinator_reviewed_at is not null
     or v_claim.prtcas_reviewed_by is not null or v_claim.prtcas_reviewed_at is not null
     or exists (select 1 from public.client_shifts where id = sp_rm
                  and (coordinator_authorized_at is not null or provider_authorized_at is not null or authorization_status is distinct from 'pending'))
     or not exists (select 1 from public.audit_logs where entity_id = sp_rm and action = 'shift_authorization_reset' and user_id = v_mgr
                       and new_data->'changed' = '["invoice_removed"]'::jsonb)
     or not exists (select 1 from public.audit_logs where entity_id = c_rm and action = 'subcontractor_claim_reopened' and user_id = v_mgr
                       and new_data->>'released' = 'removed_by_staff' and old_data->>'prtcas_by' = v_adm::text) then
    fails := fails || coalesce('[X1 removing the line did not clear the legs and reopen the claim (claim ' || coalesce(v_claim.status, '-') || ')] ', '[X1 (failed; its message had a NULL)] ');
  end if;
  -- it is listed for signing again; the same manager raising the hours and billing it alone bills nothing
  perform pg_temp.tl_as(v_mgr);
  select coalesce(q.next_leg_for_me, '-') || '|' || q.coordinator_done || '|' || q.prtcas_done into v_txt
    from public.get_subcontractor_review_claims() q where q.id = c_rm;
  update public.client_attendance set worked_hours = 2.4, check_out = check_in + interval '144 minutes' where shift_id = sp_rm;
  j := public.bill_selected_shifts(array[sp_rm]);
  perform pg_temp.tl_su();
  if v_txt is distinct from 'coordinator|false|false' or coalesce((j->'results'->0->>'billed')::boolean, true)
     or j->'results'->0->>'reason' is distinct from 'awaiting_claim_review' or public.shift_invoice_id(sp_rm) is not null
     or coalesce((select subcontractor_liability from public.client_shifts where id = sp_rm), false) then
    fails := fails || coalesce('[X1 one manager re-billed a removed visit (list ' || coalesce(v_txt, 'not listed') || '): ' || j::text || '] ', '[X1 (failed; its message had a NULL)] ');
  end if;
  -- two fresh sign-offs bill the corrected amount once; the claim and the budget follow the live rebill. (Deleting the
  -- released history link in between changes no billing, so the first new sign-off stands.)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_rm, null);
  perform pg_temp.tl_su();
  delete from public.invoice_shift_links where shift_id = sp_rm and released_at is not null;
  get diagnostics v_n = row_count;
  if v_n <> 1 or not exists (select 1 from public.client_shifts where id = sp_rm and coordinator_authorized_by = v_mgr) then
    fails := fails || coalesce('[X1 deleting a released history link (' || v_n || ' rows) cleared a new sign-off] ', '[X1 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_rm, null);
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c_rm;
  select * into v_rem_row from public.provider_remittances where id = v_claim.remittance_id;
  if j->>'status' is distinct from 'authorized' or (j->'billing'->>'total')::numeric is distinct from 240.00
     or v_claim.status is distinct from 'authorized' or v_claim.prtcas_reviewed_by is distinct from v_adm
     or v_rem_row.entry_kind is distinct from 'rebill' or v_rem_row.status is distinct from 'pending' or v_rem_row.gross_amount is distinct from 240.00
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = sp_rm and i.deleted_at is null) <> 1
     or (select count(*) from public.provider_remittances where shift_id = sp_rm and entry_kind = 'original') <> 1
     or (select count(*) from public.provider_remittances where shift_id = sp_rm and status <> 'superseded') <> 1
     or (select sum(amount) from public.budget_ledger where shift_id = sp_rm and entry_type = 'debit') is distinct from 240.00 then
    fails := fails || coalesce('[X1 the re-signed visit: ' || j::text || ', claim on ' || coalesce(v_rem_row.entry_kind || '/' || v_rem_row.status || '/' || v_rem_row.gross_amount, 'nothing') || '] ', '[X1 (failed; its message had a NULL)] ');
  end if;

  -- ---- X3: cancelling (voiding) an issued invoice is not a release: the legs and the claim stay, nothing bills again ---
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_v, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_v, null);
  perform pg_temp.tl_su();
  v_inv := public.shift_invoice_id(sp_v);
  j2 := public._issue_weekly_invoice(v_inv, null);
  update public.invoices set status = 'cancelled' where id = v_inv;
  j := public.bill_completed_shift(sp_v, v_mgr);
  if not coalesce((j2->>'issued')::boolean, false)
     or not exists (select 1 from public.client_shifts where id = sp_v and authorization_status = 'authorized'
                      and coordinator_authorized_at is not null and provider_authorized_at is not null)
     or (select status from public.subcontractor_shift_claims where id = c_v) is distinct from 'authorized'
     or public.shift_invoice_id(sp_v) is distinct from v_inv or not coalesce((j->>'existing')::boolean, false)
     or (select count(*) from public.invoice_line_items where shift_id = sp_v) <> 1
     or exists (select 1 from public.audit_logs where entity_id = sp_v and action = 'shift_authorization_reset') then
    fails := fails || coalesce('[X3 a cancelled invoice: issue ' || j2::text || ', billing ' || j::text || '] ', '[X3 (failed; its message had a NULL)] ');
  end if;

  -- X3b: deleting the cancelled invoice's live link (server side, as a cascade does; the app can't write links) does
  -- release the visit: legs cleared, claim reopened
  delete from public.invoice_shift_links where shift_id = sp_v and released_at is null;
  get diagnostics v_n = row_count;
  if v_n <> 1 or (select status from public.subcontractor_shift_claims where id = c_v) is distinct from 'pending_review'
     or exists (select 1 from public.client_shifts where id = sp_v and (coordinator_authorized_at is not null or authorization_status = 'authorized'))
     or not exists (select 1 from public.audit_logs where entity_id = c_v and action = 'subcontractor_claim_reopened'
                       and new_data->>'released' = 'link_deleted') then
    fails := fails || coalesce('[X3b deleting a live link (' || v_n || ' rows) did not release the visit] ', '[X3b (failed; its message had a NULL)] ');
  end if;

  -- ---- X2b: round 7 (D22, scenario matrix F2): a deleted invoice whose space visit left it (its legs cleared, its claim
  -- reopened) is not restored - Data Recycle's restore is refused naming the visit, and nothing changes; two fresh
  -- sign-offs bill the visit on a new line, the claim on that billing's payable row (the reconcile's rebill, never the
  -- superseded original), and the deleted invoice can then not be restored at all (23505: its week has a new draft)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_rs, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_rs, null);
  perform pg_temp.tl_su();
  v_inv := public.shift_invoice_id(sp_rs);
  update public.invoices set deleted_at = now() where id = v_inv;
  v_txt2 := pg_temp.tl_money(sp_rs);
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv));
  perform pg_temp.tl_su();
  if v_inv is null or v_txt2 is null
     or v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(sp_rs) || '. | -'
     or (select deleted_at from public.invoices where id = v_inv) is null or public.shift_invoice_id(sp_rs) is not null
     or pg_temp.tl_money(sp_rs) is distinct from v_txt2
     or (select status from public.subcontractor_shift_claims where id = c_rs) is distinct from 'pending_review'
     or exists (select 1 from public.client_shifts where id = sp_rs and (coordinator_authorized_at is not null or provider_authorized_at is not null)) then
    fails := fails || coalesce('[X2b a deleted invoice was restored with a space visit whose sign-offs its release cleared (or the refusal changed something): ' || coalesce(v_txt, '-') || '] ', '[X2b (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_rs, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_rs, null);
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv));
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c_rs;
  if j->>'status' is distinct from 'authorized' or v_claim.status is distinct from 'authorized'
     or (select status from public.provider_remittances where id = v_claim.remittance_id) is distinct from 'pending'
     or (select entry_kind from public.provider_remittances where id = v_claim.remittance_id) is distinct from 'rebill'
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = sp_rs and i.deleted_at is null) is distinct from 1::bigint
     or public.shift_invoice_id(sp_rs) is not distinct from v_inv
     -- (refused as a duplicate: the week has a new draft, or the visit is billed on another invoice - 23505 either way)
     or left(v_txt, 6) is distinct from '23505 ' then
    fails := fails || coalesce('[X2b the re-signed space visit was not billed once on a new line, or the old invoice could still be restored: ' || coalesce(j::text, '-') || ' / ' || coalesce(v_txt, '-') || '] ', '[X2b (failed; its message had a NULL)] ');
  end if;

  -- ---- X4: a mirror claim's money is PRTCAS's claim invoice: a shift link of its visit coming and going leaves it ---
  select id into v_inv from public.invoices where tenant_id = v_t1 and source_type = 'client_shift' and source_id = ms19;
  insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id) values (v_t1, ms1, v_inv);
  delete from public.invoice_shift_links where shift_id = ms1;
  if (select status from public.subcontractor_shift_claims where id = mc1) is distinct from 'authorized'
     or exists (select 1 from public.audit_logs where entity_id = mc1 and action = 'subcontractor_claim_reopened') then
    fails := fails || coalesce('[X4 a mirror claim was reopened by a shift link of its visit] ', '[X4 (failed; its message had a NULL)] ');
  end if;

  -- ---- X5: once the subcontractor was paid, a visit billed again keeps its claim on the paid row ---------------------
  -- (the reversal and the rebill are payable adjustments, flagged for manual posting as after any paid correction)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_x, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_x, null);
  perform pg_temp.tl_su();
  select remittance_id into v_rem from public.subcontractor_shift_claims where id = c_x;
  update public.provider_remittances set status = 'paid', paid_at = now() where id = v_rem;
  select l.line_item_id into v_line from public.invoice_shift_links l where l.shift_id = sp_x and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  begin
    j2 := public.remove_weekly_invoice_line(v_line, 'tl correction after payment');
  exception when others then fails := fails || coalesce('[X5 fixture: the line could not be removed: ' || sqlerrm || '] ', '[X5 (failed; its message had a NULL)] '); end;
  j := pg_temp.tl_sign(c_x, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_x, null);
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c_x;
  if j->>'status' is distinct from 'authorized' or v_rem is null or v_claim.remittance_id is distinct from v_rem
     or (select status from public.provider_remittances where id = v_rem) is distinct from 'paid'
     or (select count(*) from public.provider_remittances where shift_id = sp_x and status = 'pending' and entry_kind in ('reversal', 'rebill')) <> 2 then
    fails := fails || coalesce('[X5 a paid visit billed again: ' || j::text || '] ', '[X5 (failed; its message had a NULL)] ');
  end if;

  -- ---- C1: R1-C1 the PRTCAS operator signs first at one amount, the coordinator at another ---------------------------
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(mc25, 200);
  if j->>'leg' is distinct from 'prtcas' then fails := fails || coalesce('[C1 fixture: the operator''s first sign-off: ' || j::text || '] ', '[C1 (failed; its message had a NULL)] '); end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(mc25, 250);
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = mc25;
  if j->>'status' is distinct from 'leg_recorded' or j->>'leg' is distinct from 'coordinator' or not coalesce((j->>'amount_reset')::boolean, false)
     or coalesce((j->>'prtcas_done')::boolean, true) or (j->>'approved_gross')::numeric is distinct from 250.00
     or v_claim.prtcas_reviewed_by is not null or v_claim.prtcas_reviewed_at is not null
     or v_claim.coordinator_reviewed_by is distinct from v_mgr or v_claim.approved_gross is distinct from 250.00
     or exists (select 1 from public.provider_remittances where shift_id = ms25)
     or exists (select 1 from public.invoices where source_type = 'subcontractor_claim' and source_id = mc25)
     or exists (select 1 from public.ndis_claims where shift_id = ms25)
     or exists (select 1 from public.budget_ledger where entry_type = 'debit' and source_id = mc25) then
    fails := fails || coalesce('[C1 a different amount after the operator signed first: ' || j::text || '] ', '[C1 (failed; its message had a NULL)] ');
  end if;

  -- ---- E2: R1-C2 a plan that ended before the visit, or starts after it, does not cover it -----------------------------
  foreach v_uuid in array array[mc23, mc24] loop
    perform pg_temp.tl_as(v_mgr);
    j := pg_temp.tl_sign(v_uuid, 200);
    if coalesce(j->>'error', '') not like 'No active plan of the participant covers % (no_engagement_for_service_date): the claim can''t be billed.' then
      fails := fails || coalesce('[E2 ' || case when v_uuid = mc23 then 'a plan that ended before the visit' else 'a plan that starts after the visit' end || ': ' || j::text || '] ', '[E2 (failed; its message had a NULL)] ');
    end if;
  end loop;
  perform pg_temp.tl_su();
  if exists (select 1 from public.provider_remittances where shift_id in (ms23, ms24))
     or exists (select 1 from public.subcontractor_shift_claims where id in (mc23, mc24) and coordinator_reviewed_at is not null) then
    fails := fails || coalesce('[E2 a visit no plan covers was signed or billed] ', '[E2 (failed; its message had a NULL)] ');
  end if;

  -- ---- V1: R1-C4 the mirror fee is the flat umbrella fee whatever _fee_pct says -----------------------------------------
  v_frac := public.umbrella_fee_fraction();
  foreach v_uuid in array array[mc27, mc28] loop
    v_num := case when v_uuid = mc27 then 0 else 50 end;
    perform pg_temp.tl_as(v_mgr);
    j := pg_temp.tl_sign_fee(v_uuid, 200, v_num);
    perform pg_temp.tl_as(v_adm);
    j := pg_temp.tl_sign_fee(v_uuid, 200, v_num);
    perform pg_temp.tl_su();
    select pr.* into v_rem_row from public.provider_remittances pr
      join public.subcontractor_shift_claims c on c.shift_id = pr.shift_id where c.id = v_uuid;
    if j->>'status' is distinct from 'authorized' or v_rem_row.platform_fee_amount is distinct from round(200 * v_frac, 2)
       or v_rem_row.remittance_amount is distinct from round(200 - round(200 * v_frac, 2), 2)
       or v_rem_row.platform_fee_pct is distinct from round(v_frac * 100, 2) then
      fails := fails || coalesce('[V1 _fee_pct ' || v_num || ' set the fee: ' || j::text || ', fee ' || coalesce(v_rem_row.platform_fee_amount::text, '-') || '] ', '[V1 (failed; its message had a NULL)] ');
    end if;
  end loop;

  -- ---- B2g: R1-C4 an attendance row moved onto a signed staged visit clears its legs --------------------------------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_mv, null);
  perform pg_temp.tl_su();
  if j->>'leg' is distinct from 'coordinator' then fails := fails || coalesce('[B2g fixture: the coordinator sign-off: ' || j::text || '] ', '[B2g (failed; its message had a NULL)] '); end if;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t, v_alice, v_e_space, sp7, ((w2 + 6) + time '09:00') at time zone 'UTC', ((w2 + 6) + time '10:00') at time zone 'UTC', 1,
          -33.790 + 0.0001, 150.990 + 0.0001)
  returning id into v_att;
  update public.client_attendance set shift_id = sp_mv where id = v_att;
  if exists (select 1 from public.client_shifts where id = sp_mv and coordinator_authorized_at is not null)
     or not exists (select 1 from public.audit_logs where entity_id = sp_mv and action = 'shift_authorization_reset'
                       and new_data->'changed' = '["attendance"]'::jsonb) then
    fails := fails || coalesce('[B2g an attendance row moved onto a signed visit left its legs] ', '[B2g (failed; its message had a NULL)] ');
  end if;

  -- ---- S5f: R1-C4 a space claim and its visit in different tenants can't be authorised ---------------------------------
  -- (defence in depth: the space-partition guard keeps a space visit in the PRTCAS tenant and only server code writes
  -- claims, so the mismatch is made on the claim; that tenant's manager passes the caller checks and meets the re-check)
  update public.subcontractor_shift_claims set tenant_id = v_t2 where id = c_tn;
  perform pg_temp.tl_as(v_t2mgr);
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''authorize'', null)', c_tn));
  perform pg_temp.tl_su();
  update public.subcontractor_shift_claims set tenant_id = v_t where id = c_tn;
  if v_txt not like '23514 The visit is no longer in this subcontractor''s space%' then
    fails := fails || coalesce('[S5f a visit moved to another tenant: ' || v_txt || '] ', '[S5f (failed; its message had a NULL)] ');
  end if;

  -- ---- P5c: R1-5 a rebill created after the subcontractor's invoice was pushed posts as adjusted ----------------------
  -- (a visit of the second space subcontractor on its own subcontractor invoice)
  sp_p := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space2, v_ent2, w2 + 7, '13:00', '15:00', v_item, null);
  select id, sub_invoice_id into c_p, v_si from public.subcontractor_shift_claims where shift_id = sp_p;
  perform pg_temp.tl_as(v_own2);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_p, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_p, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' then fails := fails || coalesce('[P5c fixture: ' || j::text || '] ', '[P5c (failed; its message had a NULL)] '); end if;
  -- pushed half an hour ago
  perform public.mark_subcontractor_invoice_synced(v_si, 'tl-xero-2', 'xero');
  update public.subcontractor_invoices set sync_attempted_at = now() - interval '30 minutes' where id = v_si;
  -- then corrected to 1.5 h before payment: the claim moves to the rebill, which is paid
  update public.client_attendance set worked_hours = 1.5, check_out = check_in + interval '90 minutes' where shift_id = sp_p;
  select c.remittance_id into v_rem from public.subcontractor_shift_claims c where c.id = c_p;
  update public.provider_remittances set status = 'paid', paid_at = now() where id = v_rem;
  select q.gross_amount::text || '|' || q.adjusted into v_txt
    from public.accounting_subcontractor_remittances_to_post(v_ent2, 'xero', 100) q where q.remittance_id = v_rem;
  if v_txt is distinct from '150.00|true' or (select entry_kind from public.provider_remittances where id = v_rem) is distinct from 'rebill'
     or exists (select 1 from public.provider_remittances x where x.shift_id = sp_p and x.id <> v_rem and x.status <> 'superseded') then
    fails := fails || coalesce('[P5c a rebill made after the push is queued as ' || coalesce(v_txt, 'nothing') || '] ', '[P5c (failed; its message had a NULL)] ');
  end if;

  -- ---- G1d: R1-2 a price-guide change leaves an invoiced visit's legs (its money follows the invoice) ----------------
  -- (sp10 holds both legs and is invoiced, sp11 holds the operator's leg and is not; both claims are pending_review)
  update public.ndis_price_guide set unit = case when unit = 'Each' then 'Hour' else 'Each' end
   where tenant_id = v_t and support_item_number = v_item;
  if not found then
    insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
    values (v_t, v_item, 'TL row for the PAPL item', 'Hour', 100, w2 - 5);
  end if;
  if not exists (select 1 from public.client_shifts where id = sp10 and authorization_status = 'authorized'
                   and coordinator_authorized_at is not null and provider_authorized_at is not null)
     or exists (select 1 from public.client_shifts where id = sp11 and provider_authorized_at is not null)
     or not exists (select 1 from public.audit_logs where entity_id = sp11 and action = 'shift_authorization_reset'
                       and new_data->'changed' = '["price_guide"]'::jsonb)
     or not exists (select 1 from public.client_shifts where id = sp_pg and coordinator_authorized_by = v_mgr) then
    fails := fails || coalesce('[G1d a price-guide change: the invoiced visit lost its legs, the staged one kept them, or another item''s visit lost them] ', '[G1d (failed; its message had a NULL)] ');
  end if;

  -- ---- W4: R1-C3 the sweeper's first billing of a staged visit whose remittance fails ----------------------------------
  -- (both legs given while the claim was a draft, so the sweeper bills it once the subcontractor submits): the billing
  -- rolls back whole and the sweeper raises the billing_failed alert; W4b a shift with no claim whose billing fails in
  -- the sweeper stays a warning (no alert from the sweeper), as before; the next run bills the staged visit once
  sp_sw := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 29, '09:00', '11:00', v_item, null);
  select id, sub_invoice_id into c_sw, v_si from public.subcontractor_shift_claims where shift_id = sp_sw;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(sp_sw, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(sp_sw, 'provider');
  perform pg_temp.tl_su();
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number)
  values (v_t, v_alice, v_pa, v_e_sub, w2 - 29, '13:00', '15:00', 'completed', 100, 'ndis', v_item) returning id into s_sw2;
  execute format('create trigger tl_inject_line_fault_w4 before insert on public.invoice_line_items for each row when (new.shift_id = %L) execute function pg_temp.tl_fail()', s_sw2);
  perform pg_temp.tl_as(v_mgr);
  j2 := pg_temp.tl_leg(s_sw2, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j2 := pg_temp.tl_leg(s_sw2, 'provider');
  perform pg_temp.tl_su();
  if (select status from public.subcontractor_shift_claims where id = c_sw) is distinct from 'draft'
     or j->'billing'->>'reason' is distinct from 'claim_not_submitted' or public.shift_invoice_id(sp_sw) is not null
     or j2->'billing'->>'reason' is distinct from 'billing_failed' or public.shift_invoice_id(s_sw2) is not null then
    fails := fails || coalesce('[W4 fixture: ' || j::text || ' / ' || j2::text || '] ', '[W4 (failed; its message had a NULL)] ');
  end if;
  -- (authorize_shift raised its own alert for the no-claim shift; only the sweeper's is looked at below)
  delete from public.shift_alerts where shift_id = s_sw2;
  execute format('create trigger tl_inject_remit_fault_w4 before insert on public.provider_remittances for each row when (new.shift_id = %L) execute function pg_temp.tl_fail()', sp_sw);
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_su();
  perform public.bill_unbilled_completed_shifts(100000);
  if (select status from public.subcontractor_shift_claims where id = c_sw) is distinct from 'pending_review'
     or exists (select 1 from public.invoice_line_items where shift_id = sp_sw) or exists (select 1 from public.invoice_shift_links where shift_id = sp_sw)
     or exists (select 1 from public.budget_ledger where shift_id = sp_sw and entry_type = 'debit')
     or exists (select 1 from public.provider_remittances where shift_id = sp_sw) then
    fails := fails || coalesce('[W4 part of the sweeper''s failed billing of a staged visit persisted] ', '[W4 (failed; its message had a NULL)] ');
  end if;
  if not exists (select 1 from public.shift_alerts where shift_id = sp_sw and alert_type = 'billing_failed'
                   and description like 'The subcontractor''s remittance could not be recorded%injected billing fault%') then
    fails := fails || coalesce('[W4 the sweeper''s failed billing of a staged visit raised no billing_failed alert] ', '[W4 (failed; its message had a NULL)] ');
  end if;
  if exists (select 1 from public.shift_alerts where shift_id = s_sw2)
     or public.shift_invoice_id(s_sw2) is not null then
    fails := fails || coalesce('[W4b the sweeper alerted (or billed) a failing shift with no claim] ', '[W4b (failed; its message had a NULL)] ');
  end if;
  execute 'drop trigger tl_inject_remit_fault_w4 on public.provider_remittances';
  execute 'drop trigger tl_inject_line_fault_w4 on public.invoice_line_items';
  perform public.bill_unbilled_completed_shifts(100000);
  select * into v_claim from public.subcontractor_shift_claims where id = c_sw;
  if v_claim.status is distinct from 'authorized' or v_claim.prtcas_reviewed_by is distinct from v_adm
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = sp_sw and i.deleted_at is null) <> 1
     or (select count(*) from public.provider_remittances where shift_id = sp_sw) <> 1
     or (select count(*) from public.budget_ledger where shift_id = sp_sw and entry_type = 'debit') <> 1
     or v_claim.remittance_id is distinct from (select id from public.provider_remittances where shift_id = sp_sw) then
    fails := fails || coalesce('[W4 the next sweep did not bill the staged visit cleanly once (claim ' || coalesce(v_claim.status, '-') || ')] ', '[W4 (failed; its message had a NULL)] ');
  end if;

  -- ---- X6: R1-3 the dispute correction path: an issued weekly invoice disputed, reverted to draft and the visit's line
  -- removed releases it like any removal (legs cleared, claim reopened); billing it again waits for two fresh sign-offs
  sp_dp := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 30, '09:00', '11:00', v_item, null);
  select id, sub_invoice_id into c_dp, v_si from public.subcontractor_shift_claims where shift_id = sp_dp;
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_dp, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_dp, null);
  perform pg_temp.tl_su();
  v_inv := public.shift_invoice_id(sp_dp);
  if j->>'status' is distinct from 'authorized' or v_inv is null then
    fails := fails || coalesce('[X6 fixture: the visit was not authorised and billed: ' || j::text || '] ', '[X6 (failed; its message had a NULL)] ');
  end if;
  j2 := public._issue_weekly_invoice(v_inv, null);
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.dispute_weekly_invoice(v_inv, 'tl the participant disputes the visit');
    perform public.reopen_weekly_invoice(v_inv, 'tl correcting the disputed week');
    select l.line_item_id into v_line from public.invoice_shift_links l where l.shift_id = sp_dp and l.released_at is null;
    perform public.remove_weekly_invoice_line(v_line, 'tl removed while correcting the dispute');
  exception when others then
    fails := fails || coalesce('[X6 fixture: the dispute correction was refused: ' || sqlerrm || '] ', '[X6 (failed; its message had a NULL)] ');
  end;
  j := public.bill_selected_shifts(array[sp_dp]);
  perform pg_temp.tl_su();
  select * into v_claim from public.subcontractor_shift_claims where id = c_dp;
  if not coalesce((j2->>'issued')::boolean, false)
     or v_claim.status is distinct from 'pending_review' or v_claim.reviewed_by is not null or v_claim.prtcas_reviewed_by is not null
     or exists (select 1 from public.client_shifts where id = sp_dp
                  and (coordinator_authorized_at is not null or provider_authorized_at is not null or authorization_status = 'authorized'))
     or not exists (select 1 from public.audit_logs where entity_id = sp_dp and action = 'shift_authorization_reset' and user_id = v_mgr
                       and new_data->'changed' = '["invoice_removed"]'::jsonb)
     or not exists (select 1 from public.audit_logs where entity_id = c_dp and action = 'subcontractor_claim_reopened'
                       and new_data->>'released' = 'removed_by_staff' and new_data->>'invoice_id' = v_inv::text)
     or j->'results'->0->>'reason' is distinct from 'awaiting_claim_review' or public.shift_invoice_id(sp_dp) is not null then
    fails := fails || coalesce('[X6 a line removed while correcting a dispute (claim ' || coalesce(v_claim.status, '-') || '): ' || j::text || '] ', '[X6 (failed; its message had a NULL)] ');
  end if;

  -- ---- H4: _claim_payable_remittance, directly (the row a space claim takes when billing authorises it) ------------
  -- the claim's own row while it is not superseded; else the delivery's latest live original or rebill in the shift's
  -- tenant: never a superseded row, a reversal, another tenant's row, or an older live row
  sp_h4 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 23, '09:00', '11:00', v_item, null);
  select id into c_h4 from public.subcontractor_shift_claims where shift_id = sp_h4;
  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount, platform_fee_amount, remittance_amount, status, entry_kind, created_at)
  values (v_t, v_ent_prov, v_alice, sp_h4, 200, 36, 164, 'paid', 'original', now() - interval '4 hours') returning id into r_orig;
  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount, platform_fee_amount, remittance_amount, status, entry_kind, created_at)
  values (v_t, v_ent_prov, v_alice, sp_h4, 150, 27, 123, 'pending', 'rebill', now() - interval '2 hours') returning id into r_reb;
  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount, platform_fee_amount, remittance_amount, status, entry_kind, created_at)
  values (v_t, v_ent_prov, v_alice, sp_h4, -200, -36, -164, 'pending', 'reversal', now() - interval '1 hour') returning id into r_rev;
  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount, platform_fee_amount, remittance_amount, status, entry_kind, created_at)
  values (v_t, v_ent_prov, v_alice, sp_h4, 175, 31.50, 143.50, 'superseded', 'rebill', now() - interval '30 minutes') returning id into r_reb_sup;
  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount, platform_fee_amount, remittance_amount, status, entry_kind, created_at)
  values (v_t2, v_ent_prov, v_alice, sp_h4, 180, 32.40, 147.60, 'pending', 'rebill', now() - interval '10 minutes') returning id into r_other;
  update public.subcontractor_shift_claims set remittance_id = null where id = c_h4;
  if public._claim_payable_remittance(c_h4) is distinct from r_reb then
    fails := fails || coalesce('[H4 with no row of its own the claim takes ' || coalesce(public._claim_payable_remittance(c_h4)::text, 'nothing') || ', not the latest live rebill] ', '[H4 (failed; its message had a NULL)] ');
  end if;
  update public.subcontractor_shift_claims set remittance_id = r_orig where id = c_h4;
  if public._claim_payable_remittance(c_h4) is distinct from r_orig then
    fails := fails || coalesce('[H4 the claim left its own live (paid) row] ', '[H4 (failed; its message had a NULL)] ');
  end if;
  update public.subcontractor_shift_claims set remittance_id = r_reb_sup where id = c_h4;
  if public._claim_payable_remittance(c_h4) is distinct from r_reb then
    fails := fails || coalesce('[H4 the claim kept its superseded row] ', '[H4 (failed; its message had a NULL)] ');
  end if;
  update public.subcontractor_shift_claims set remittance_id = null where id = c_h4;
  delete from public.provider_remittances where shift_id = sp_h4;

  -- =================================================================================================================
  -- Review round 3 (findings F-A, F-B; decisions D1..D5). More fixture: e_in = an in-house worker of T (no provider);
  -- TL_PG_PRE_ITEM = a second item with no PAPL row ('Each' in T's price guide); PatRev = a participant whose only
  -- active plan is under review. The new visits are 19:00-21:00 (no worker or participant is double-booked).
  -- =================================================================================================================
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'TL In-house Worker', true) returning id into v_e_in;
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_PG_PRE_ITEM', 'TL price-guide item signed before delivery', 'Each', 100, w2 - 60) returning id into v_pg2;

  -- ---- X7 / N2 / H5: D1 (F-A) a per-shift invoice row naming a billed visit doesn't shield it ------------------------
  -- a space visit whose worker recorded 8 h (held at the 2 h roster), signed by two people and billed at $200 (atk8)
  sp_f1 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 14, '19:00', '21:00', v_item, null);
  update public.client_attendance set check_out = check_in + interval '8 hours', worked_hours = 8 where shift_id = sp_f1;
  select id, sub_invoice_id into c_f1, v_si from public.subcontractor_shift_claims where shift_id = sp_f1;
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_f1, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_f1, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or (j->'billing'->>'total')::numeric is distinct from 200.00
     or not public._shift_on_live_invoice(sp_f1) then
    fails := fails || coalesce('[X7 fixture: the visit signed and billed at 200: ' || j::text || '] ', '[X7 (failed; its message had a NULL)] ');
  end if;
  -- N2: tenant staff can no longer add a per-shift invoice naming a visit (source_type client_shift or shift), nor point
  -- an invoice at a shift, nor move a per-shift invoice to another shift; an ordinary edit of one still goes through
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id, created_by) values (%L, %L, ''draft'', 0, 0, 0, ''client_shift'', %L, %L)',
                                 v_t, 'TL-N2-A-' || left(sp_f1::text, 8), sp_f1, v_mgr));
  v_txt2 := pg_temp.tl_try(format('insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id, created_by) values (%L, %L, ''draft'', 0, 0, 0, ''shift'', %L, %L)',
                                  v_t, 'TL-N2-B-' || left(sp_f1::text, 8), sp_f1, v_mgr));
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, created_by)
  values (v_t, 'TL-N2-M-' || left(sp_f1::text, 8), 'draft', 10, 0, 10, 'manual', v_mgr) returning id into v_inv4;
  v_txt3 := pg_temp.tl_try(format('update public.invoices set source_type = ''client_shift'', source_id = %L where id = %L', sp_f1, v_inv4));
  -- a manual invoice that already carries the visit's id as its source_id: only the type changes
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id, created_by)
  values (v_t, 'TL-N2-T-' || left(sp_f1::text, 8), 'draft', 10, 0, 10, 'manual', sp_f1, v_mgr) returning id into v_inv7;
  v_txt6 := pg_temp.tl_try(format('update public.invoices set source_type = ''shift'' where id = %L', v_inv7));
  perform pg_temp.tl_su();
  -- what those writes left (read now), then undo whatever a broken guard let through, so the per-shift fixture rows
  -- below don't trip the one-source-row index (idx_invoices_source_dedup) and the later pins still see this visit
  v_txt7 := coalesce((select source_type || '|' || coalesce(source_id::text, '-') from public.invoices where id = v_inv4), '-')
            || '/' || coalesce((select source_type from public.invoices where id = v_inv7), '-')
            || '/' || (select count(*) from public.invoices
                        where invoice_number in ('TL-N2-A-' || left(sp_f1::text, 8), 'TL-N2-B-' || left(sp_f1::text, 8)))::text;
  delete from public.invoices
   where id = v_inv7 or invoice_number in ('TL-N2-A-' || left(sp_f1::text, 8), 'TL-N2-B-' || left(sp_f1::text, 8));
  update public.invoices set source_type = 'manual', source_id = null where id = v_inv4;
  -- the same per-shift row written by server code (as postgres: a legacy row), and through a SECURITY DEFINER function
  -- (on a visit no other per-shift row names)
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'TL-LEG-' || left(sp_f1::text, 8), 'draft', 0, 0, 0, 'client_shift', sp_f1) returning id into v_inv3;
  perform pg_temp.tl_as(v_mgr);
  v_txt4 := pg_temp.tl_try(format('update public.invoices set source_id = %L where id = %L', s_ctrl, v_inv3));
  v_txt5 := pg_temp.tl_try(format('update public.invoices set notes = ''tl edited'' where id = %L', v_inv3));
  v_uuid := pg_temp.tl_definer_shift_invoice(v_t, s_aud, 'TL-DEF-' || left(s_aud::text, 8));
  perform pg_temp.tl_su();
  v_txt8 := coalesce((select source_type || '|' || coalesce(source_id::text, '-') from public.invoices where id = v_inv3), '-');
  update public.invoices set source_type = 'client_shift', source_id = sp_f1 where id = v_inv3;
  if v_txt not like '42501 Per-shift invoices are retired%' or v_txt2 not like '42501 Per-shift invoices are retired%'
     or v_txt3 not like '42501 Per-shift invoices are retired%' or v_txt4 not like '42501 Per-shift invoices are retired%'
     or v_txt6 not like '42501 Per-shift invoices are retired%' then
    fails := fails || coalesce('[N2 staff wrote a per-shift invoice: ' || v_txt || ' / ' || v_txt2 || ' / ' || v_txt3 || ' / ' || v_txt4 || ' / ' || v_txt6 || '] ', '[N2 (failed; its message had a NULL)] ');
  end if;
  if v_txt7 is distinct from 'manual|-/manual/0' or v_txt8 is distinct from 'client_shift|' || sp_f1::text then
    fails := fails || coalesce('[N2 a refused write changed an invoice anyway: ' || v_txt7 || ' / ' || v_txt8 || '] ', '[N2 (failed; its message had a NULL)] ');
  end if;
  if v_txt5 is distinct from 'ALLOWED' or (select notes from public.invoices where id = v_inv3) is distinct from 'tl edited'
     or not exists (select 1 from public.invoices where id = v_uuid and source_type = 'client_shift' and source_id = s_aud) then
    fails := fails || coalesce('[N2 an ordinary edit, or a server-side per-shift invoice, was refused: ' || coalesce(v_txt5, '-') || '] ', '[N2 (failed; its message had a NULL)] ');
  end if;
  delete from public.invoices where id = v_uuid;
  -- H5: a per-shift invoice row is not a live invoice link
  if not public._shift_on_live_invoice(sp_f1) or public.shift_invoice_id(sp_f1) is null then
    fails := fails || coalesce('[H5 the billed visit is not on a live invoice] ', '[H5 (failed; its message had a NULL)] ');
  end if;
  -- X7 (atk8): one manager removes the weekly line: the legacy row no longer keeps the sign-offs and the authorised
  -- claim (the round-2 "still billed on another live invoice" exit asked shift_invoice_id)
  perform pg_temp.tl_as(v_mgr);
  -- (round 6: guarded, so a visit that was not billed fails this pin by name instead of aborting the suite)
  begin
    j := public.remove_weekly_invoice_line((select li.id from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
                                             where li.shift_id = sp_f1 and i.source_type = 'participant_week' and i.deleted_at is null), 'tl correction');
  exception when others then fails := fails || coalesce('[X7 fixture: the weekly line could not be removed: ' || sqlerrm || '] ', '[X7 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if pg_temp.tl_legs(sp_f1) is distinct from 'pending|false|false'
     or (select status from public.subcontractor_shift_claims where id = c_f1) is distinct from 'pending_review'
     or pg_temp.tl_resets(sp_f1, 'invoice_removed') is distinct from 1
     or not exists (select 1 from public.audit_logs where entity_id = c_f1 and action = 'subcontractor_claim_reopened')
     or public._shift_on_live_invoice(sp_f1) or public.shift_invoice_id(sp_f1) is distinct from v_inv3 then
    fails := fails || coalesce('[X7 a per-shift invoice row kept the removed visit''s sign-offs: ' || pg_temp.tl_legs(sp_f1) || '] ', '[X7 (failed; its message had a NULL)] ');
  end if;
  -- the manager approves the worker's 8 h, deletes the per-shift row and invoices the visit by hand: nothing bills it
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.approve_hours_overrun(sp_f1, 8, 'tl approved after the removal');
  exception when others then fails := fails || coalesce('[X7 fixture: the overrun approval was refused: ' || sqlerrm || '] ', '[X7 (failed; its message had a NULL)] '); end;
  update public.invoices set deleted_at = now() where id = v_inv3;
  j := public.bill_selected_shifts(array[sp_f1]);
  perform pg_temp.tl_su();
  if coalesce((j->'results'->0->>'billed')::boolean, true) or j->'results'->0->>'reason' is distinct from 'awaiting_claim_review'
     or exists (select 1 from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
                 where li.shift_id = sp_f1 and i.deleted_at is null)
     or coalesce((select sum(gross_amount) from public.provider_remittances where shift_id = sp_f1 and status <> 'superseded'), 0) <> 0
     or (select status from public.subcontractor_shift_claims where id = c_f1) is distinct from 'pending_review' then
    fails := fails || coalesce('[X7 one manager billed the visit again with nobody''s fresh sign-off: ' || j::text || '] ', '[X7 (failed; its message had a NULL)] ');
  end if;

  -- ---- X7b: D1 + D2 (atk8b) the same row before billing: the PRTCAS operator signs $200, then one manager approves
  --      the 8 h behind a per-shift invoice row: the operator's sign-off is cleared, and the manager's records a leg only
  sp_f2 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 13, '19:00', '21:00', v_item, null);
  update public.client_attendance set check_out = check_in + interval '8 hours', worked_hours = 8 where shift_id = sp_f2;
  select id, sub_invoice_id into c_f2, v_si from public.subcontractor_shift_claims where shift_id = sp_f2;
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_as(v_adm);
  select q.shift_amount into v_num from public.get_subcontractor_review_claims() q where q.id = c_f2;
  j := pg_temp.tl_sign(c_f2, null);
  perform pg_temp.tl_su();
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'TL-LEG-' || left(sp_f2::text, 8), 'draft', 0, 0, 0, 'client_shift', sp_f2) returning id into v_inv5;
  if v_num is distinct from 200.00 or j->>'leg' is distinct from 'prtcas' or public._shift_on_live_invoice(sp_f2) then
    fails := fails || coalesce('[X7b fixture: the operator shown 200 signs: ' || j::text || '] ', '[X7b (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.approve_hours_overrun(sp_f2, 8, 'tl approved behind a per-shift row');
  exception when others then fails := fails || coalesce('[X7b fixture: the overrun approval was refused: ' || sqlerrm || '] ', '[X7b (failed; its message had a NULL)] '); end;
  select q.shift_amount::text || '|' || q.prtcas_done || '|' || coalesce(q.next_leg_for_me, '-') into v_txt
    from public.get_subcontractor_review_claims() q where q.id = c_f2;
  j := pg_temp.tl_sign(c_f2, null);
  perform pg_temp.tl_su();
  if not exists (select 1 from public.audit_logs where entity_id = sp_f2 and action = 'shift_authorization_reset' and user_id = v_mgr
                    and new_data->'changed' = '["overrun"]'::jsonb and old_data->>'provider_authorized_by' = v_adm::text)
     or v_txt is distinct from '800.00|false|coordinator'
     or j->>'status' is distinct from 'leg_recorded' or coalesce((j->>'prtcas_done')::boolean, true)
     or exists (select 1 from public.invoice_line_items where shift_id = sp_f2) or exists (select 1 from public.provider_remittances where shift_id = sp_f2) then
    fails := fails || coalesce('[X7b an overrun behind a per-shift row kept the operator''s sign-off: ' || coalesce(v_txt, '-') || ' / ' || j::text || '] ', '[X7b (failed; its message had a NULL)] ');
  end if;

  -- ---- P1: D2 (atk1 v1) a space visit signed on its shift card before delivery (no claim yet): one manager adds an
  --      approved 6 h attendance row through RLS: both legs are cleared, and nothing bills the 8 h nobody signed
  s_p1 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 29, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p1, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p1, 'provider');
  perform pg_temp.tl_su();
  v_cov := pg_temp.tl_covers(s_p1);
  -- H6: what each of the two sign-offs covers is recorded: exactly the 2 h roster (round 4, D7: no check-out
  -- allowance; round 7, D21: one cover per leg)
  if j->>'status' is distinct from 'authorized' or v_cov is distinct from pg_temp.tl_both('200.00', 'H', v_item) then
    fails := fails || coalesce('[P1 fixture / H6 the pre-authorisation covers ' || coalesce(v_cov, '-') || ': ' || j::text || '] ', '[P1 (failed; its message had a NULL)] ');
  end if;
  v_att := pg_temp.tl_checkin(s_p1);
  if pg_temp.tl_legs(s_p1) is distinct from 'authorized|true|true' then
    fails := fails || coalesce('[P1 the worker''s check-in undid the pre-authorisation] ', '[P1 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours,
                                        overrun_approved_at, overrun_approved_by)
  values (v_t, v_alice, v_e_space, s_p1, ((w2 - 29) + time '19:00') at time zone 'UTC', (((w2 - 29) + time '19:00') at time zone 'UTC') + interval '6 hours',
          6, now(), v_mgr);
  perform pg_temp.tl_su();
  if pg_temp.tl_legs(s_p1) is distinct from 'pending|false|false'
     or not exists (select 1 from public.audit_logs where entity_id = s_p1 and action = 'shift_authorization_reset' and user_id = v_mgr
                       and new_data->'changed' = '["attendance"]'::jsonb and old_data->>'provider_authorized_by' = v_adm::text)
     or exists (select 1 from public.shift_authorized_amounts where shift_id = s_p1) then
    fails := fails || coalesce('[P1 an approved attendance row added before the claim existed left the legs: ' || pg_temp.tl_legs(s_p1) || '] ', '[P1 (failed; its message had a NULL)] ');
  end if;
  -- the worker checks out, the visit is completed (its claim is staged): nothing bills it
  perform pg_temp.tl_checkout(v_att, 2);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_p1;
  j := public.bill_completed_shift(s_p1, null);
  if j->>'reason' is distinct from 'awaiting_claim_review'
     or exists (select 1 from public.invoice_line_items where shift_id = s_p1) or exists (select 1 from public.provider_remittances where shift_id = s_p1)
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_p1), true) then
    fails := fails || coalesce('[P1 the visit billed with nobody''s sign-off on the 8 h: ' || j::text || '] ', '[P1 (failed; its message had a NULL)] ');
  end if;

  -- ---- P2: D2 (atk1 v3) through the app: the worker checks out 8 h (held at the 2 h roster: the legs stay), then the
  --      manager approves the overrun from the alert before the visit is completed: both legs are cleared ('overrun')
  s_p2 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 28, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p2, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p2, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_p2);
  perform pg_temp.tl_checkout(v_att, 8);
  if (select worked_hours = 2 and recorded_hours = 8 from public.client_attendance where id = v_att) is not true
     or pg_temp.tl_legs(s_p2) is distinct from 'authorized|true|true' then
    fails := fails || coalesce('[P2 the worker''s 8 h check-out (held at the roster) undid the pre-authorisation: ' || pg_temp.tl_legs(s_p2) || '] ', '[P2 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.approve_hours_overrun(s_p2, 8, 'tl approved from the alert');
  exception when others then fails := fails || coalesce('[P2 fixture: the overrun approval was refused: ' || sqlerrm || '] ', '[P2 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_p2;
  j := public.bill_completed_shift(s_p2, null);
  if pg_temp.tl_legs(s_p2) is distinct from 'pending|false|false'
     or not exists (select 1 from public.audit_logs where entity_id = s_p2 and action = 'shift_authorization_reset' and user_id = v_mgr
                       and new_data->'changed' = '["overrun"]'::jsonb)
     or j->>'reason' is distinct from 'awaiting_claim_review'
     or exists (select 1 from public.invoice_line_items where shift_id = s_p2) or exists (select 1 from public.provider_remittances where shift_id = s_p2) then
    fails := fails || coalesce('[P2 an overrun approved before completion left the legs or billed: ' || pg_temp.tl_legs(s_p2) || ' / ' || j::text || '] ', '[P2 (failed; its message had a NULL)] ');
  end if;
  -- round 4 (D8): the authorised visit is awaiting re-authorisation, and the marker says what changed and who changed it
  if (select m.changed || '|' || (m.reset_by is not distinct from v_mgr)::text from public.shift_awaiting_reauthorisation m
       where m.shift_id = s_p2) is distinct from 'overrun|true' then
    fails := fails || coalesce('[P2 the overrun reset did not mark the visit awaiting re-authorisation (overrun, by mgr): '
                               || coalesce((select m.changed || '/' || coalesce(m.reset_by::text, '-') from public.shift_awaiting_reauthorisation m where m.shift_id = s_p2), 'no marker') || '] ',
                               '[P2 (failed; its message had a NULL)] ');
  end if;

  -- ---- P3: D2 native pre-authorisation survives a shorter visit (space) and a staff edit that bills the same; round 4
  --      (D7) not a check-out that bills more: on a shift with no claim, a check-out 24 minutes over the roster (inside
  --      the roster guard's 30-minute tolerance) clears both legs (attendance), and the completed shift bills nothing
  --      (D8: awaiting_reauthorisation, no liability) until two fresh sign-offs, which bill the 2.4 h (the in-schedule
  --      check-in / check-out is B3)
  s_p3 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 27, '19:00', '21:00', v_item);
  s_p3b := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_sub, null, w2 - 26, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p3, 'coordinator'); j2 := pg_temp.tl_leg(s_p3b, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p3, 'provider'); j2 := pg_temp.tl_leg(s_p3b, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_p3);
  perform pg_temp.tl_checkout(v_att, 1.5);
  v_att2 := pg_temp.tl_checkin(s_p3b);
  v_b := pg_temp.tl_legs(s_p3b) = 'authorized|true|true';
  perform pg_temp.tl_checkout(v_att2, 2.4);
  if pg_temp.tl_legs(s_p3) is distinct from 'authorized|true|true' or not coalesce(v_b, false)
     or pg_temp.tl_covers(s_p3) is distinct from pg_temp.tl_both('200.00', 'H', v_item) then
    fails := fails || coalesce('[P3 a shorter visit, or the check-in before a late check-out, undid a pre-authorisation: ' || pg_temp.tl_legs(s_p3) || ' / ' || coalesce(v_b::text, '-') || '] ', '[P3 (failed; its message had a NULL)] ');
  end if;
  if pg_temp.tl_legs(s_p3b) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_p3b, 'attendance') is distinct from 1
     or exists (select 1 from public.shift_authorized_amounts where shift_id = s_p3b)
     or (select m.changed from public.shift_awaiting_reauthorisation m where m.shift_id = s_p3b) is distinct from 'attendance' then
    fails := fails || coalesce('[P3 a check-out 24 minutes over the roster kept the pre-authorisation of $200 (it bills $240): ' || pg_temp.tl_legs(s_p3b) || '] ', '[P3 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set check_in = check_in + interval '1 minute' where id = v_att;
  perform pg_temp.tl_su();
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_p3b;
  j := public.bill_completed_shift(s_p3b, null);
  if pg_temp.tl_legs(s_p3) is distinct from 'authorized|true|true'
     or j is distinct from '{"billed": false, "reason": "awaiting_reauthorisation"}'::jsonb
     or exists (select 1 from public.invoice_line_items where shift_id = s_p3b) or exists (select 1 from public.provider_remittances where shift_id = s_p3b)
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_p3b), true) then
    fails := fails || coalesce('[P3 the shift whose sign-offs the late check-out cleared was billed or held liable: ' || coalesce(j::text, '-') || '] ', '[P3 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p3b, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p3b, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or not coalesce((j->'billing'->>'billed')::boolean, false)
     or (j->'billing'->>'total')::numeric is distinct from 240.00
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_p3b and i.deleted_at is null) is distinct from 1::bigint
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_p3b) then
    fails := fails || coalesce('[P3 two fresh sign-offs did not bill the 2.4 h once: ' || coalesce(j::text, '-') || '] ', '[P3 (failed; its message had a NULL)] ');
  end if;

  -- ---- P4: after the worker's check-out, a staff raise is not a check-out: it clears both legs -----------------------
  s_p4 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 25, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p4, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p4, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_p4);
  perform pg_temp.tl_checkout(v_att, 2);
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.2 where id = v_att;
  perform pg_temp.tl_su();
  if pg_temp.tl_legs(s_p4) is distinct from 'pending|false|false'
     or not exists (select 1 from public.audit_logs where entity_id = s_p4 and action = 'shift_authorization_reset' and user_id = v_mgr
                       and new_data->'changed' = '["attendance"]'::jsonb) then
    fails := fails || coalesce('[P4 a staff raise after the check-out kept the pre-authorisation: ' || pg_temp.tl_legs(s_p4) || '] ', '[P4 (failed; its message had a NULL)] ');
  end if;

  -- P4b: hours written on an open row without closing it are no check-out either: 2.3 h clears both legs
  s_p4b := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 9, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p4b, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p4b, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_p4b);
  update public.client_attendance set worked_hours = 2.3 where id = v_att;
  if pg_temp.tl_legs(s_p4b) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_p4b, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[P4b hours written on an open row counted as its check-out: ' || pg_temp.tl_legs(s_p4b) || '] ', '[P4b (failed; its message had a NULL)] ');
  end if;
  -- P4b's row is left open above; since 20261225014700 a worker has one open record at a time, so it is closed here,
  -- with triggers off (nothing the probes after this count changes), before the same worker checks in to P5.
  set local session_replication_role = replica;
  update public.client_attendance set check_out = check_in + interval '2 hours' where id = v_att;
  set local session_replication_role = origin;

  -- ---- P5: a second check-in on a pre-authorised visit: its check-out makes the visit bill 4 h: both legs cleared ---
  s_p5 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 24, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p5, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p5, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_p5);
  perform pg_temp.tl_checkout(v_att, 2);
  v_att2 := pg_temp.tl_checkin(s_p5, interval '2 hours');
  v_b := pg_temp.tl_legs(s_p5) = 'authorized|true|true';
  perform pg_temp.tl_checkout(v_att2, 2);
  if not coalesce(v_b, false) or pg_temp.tl_legs(s_p5) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_p5, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[P5 a second check-in and check-out kept the pre-authorisation (or the check-in alone cleared it): ' || pg_temp.tl_legs(s_p5) || '] ', '[P5 (failed; its message had a NULL)] ');
  end if;

  -- ---- P6: an open row moved onto a pre-authorised visit and closed there is no check-out of it: cleared ------------
  s_p6 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 23, '19:00', '21:00', v_item);
  s_p6b := pg_temp.tl_shift(v_t, v_bob, null, v_e_sub, null, w2 - 23, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p6, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p6, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_p6);
  perform pg_temp.tl_checkout(v_att, 2);
  v_att2 := pg_temp.tl_checkin(s_p6b);
  update public.client_attendance set shift_id = s_p6, check_out = check_in + interval '18 minutes', worked_hours = 0.3 where id = v_att2;
  if pg_temp.tl_legs(s_p6) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_p6, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[P6 an open row moved onto the visit and closed counted as its check-out: ' || pg_temp.tl_legs(s_p6) || '] ', '[P6 (failed; its message had a NULL)] ');
  end if;
  -- H5 (also): a link on a deleted invoice is not live (s_p6b: no claim, not billed)
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, deleted_at)
  values (v_t, 'TL-H5-DEL-' || left(s_p6b::text, 8), 'draft', 0, 0, 0, 'manual', now()) returning id into v_inv6;
  insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id) values (v_t, s_p6b, v_inv6);
  if public._shift_on_live_invoice(s_p6b) or public.shift_invoice_id(s_p6b) is distinct from v_inv6 then
    fails := fails || coalesce('[H5 a link on a deleted invoice counts as live] ', '[H5 (failed; its message had a NULL)] ');
  end if;
  delete from public.invoice_shift_links where shift_id = s_p6b and invoice_id = v_inv6;

  -- ---- P7: an open row closed with an overrun approved is no check-out: 2.3 h clears both legs ('overrun') ----------
  s_p7 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 22, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p7, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_p7, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_p7);
  update public.client_attendance set check_out = check_in + interval '138 minutes', worked_hours = 2.3,
         overrun_approved_at = now(), overrun_approved_by = v_mgr
   where id = v_att;
  if pg_temp.tl_legs(s_p7) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_p7, 'overrun') is distinct from 1 then
    fails := fails || coalesce('[P7 a row closed with an overrun approved counted as a check-out: ' || pg_temp.tl_legs(s_p7) || '] ', '[P7 (failed; its message had a NULL)] ');
  end if;

  -- ---- P8: a sign-off given on a completed visit covers exactly its amount: a later check-out of 18 more minutes
  --      clears it
  s_p8 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 21, '19:00', '21:00', v_item, null);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p8, 'coordinator');
  perform pg_temp.tl_su();
  select * into v_row2 from public.shift_authorized_amounts where shift_id = s_p8;
  v_att := pg_temp.tl_checkin(s_p8, interval '30 minutes');
  perform pg_temp.tl_checkout(v_att, 0.3);
  if j->>'status' is distinct from 'pending' or v_row2.total is distinct from 200.00
     or pg_temp.tl_legs(s_p8) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_p8, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[P8 a sign-off on a completed visit let a check-out raise it: ' || coalesce(v_row2.total::text, '-') || ' / ' || pg_temp.tl_legs(s_p8) || '] ', '[P8 (failed; its message had a NULL)] ');
  end if;

  -- ---- P9 / P10: D2 a subcontractor's shift with no claim, and an in-house shift, holding a leg: a raise clears it ---
  s_p9 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_sub, null, w2 - 20, '19:00', '21:00', v_item);
  s_p10 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_in, null, w2 - 19, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_p9, 'coordinator'); j2 := pg_temp.tl_leg(s_p10, 'coordinator');
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours,
                                        overrun_approved_at, overrun_approved_by)
  select v_t, v_alice, x.emp, x.s, ((w2 + x.d) + time '19:00') at time zone 'UTC', (((w2 + x.d) + time '19:00') at time zone 'UTC') + interval '3 hours',
         3, now(), v_mgr
    from (values (s_p9, v_e_sub, -20), (s_p10, v_e_in, -19)) x(s, emp, d);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'pending' or j2->>'status' is distinct from 'pending'
     or pg_temp.tl_legs(s_p9) is distinct from 'pending|false|false' or pg_temp.tl_legs(s_p10) is distinct from 'pending|false|false'
     or (select count(*) from public.audit_logs where entity_id in (s_p9, s_p10) and action = 'shift_authorization_reset'
           and user_id = v_mgr and new_data->'changed' = '["attendance"]'::jsonb) is distinct from 2::bigint then
    fails := fails || coalesce('[P9/P10 a raise on a shift with no claim or an in-house shift kept its leg: ' || pg_temp.tl_legs(s_p9) || ' / ' || pg_temp.tl_legs(s_p10) || '] ', '[P9 (failed; its message had a NULL)] ');
  end if;

  -- ---- H6: shift_authorized_amounts follows the legs: a later leg records what it covers (what the shift bills when
  --      the second person signs), a shift inserted holding legs gets a row, and a shift holding a leg with no row fails
  --      closed (any attendance change clears it)
  s_h6 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 11, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_h6, 'coordinator');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_h6);
  perform pg_temp.tl_checkout(v_att, 1.5);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_h6;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_h6, 'provider');
  perform pg_temp.tl_su();
  -- round 7 (D21): the later signer was shown $150, the first $200: their covers differ, so the first leg is cleared
  -- (amount_at_sign_off) and the later one is a first sign-off; the manager, shown $150 too, then signs it again
  v_cov := pg_temp.tl_legs(s_h6) || '|' || pg_temp.tl_covers(s_h6);
  perform pg_temp.tl_as(v_mgr);
  j2 := pg_temp.tl_leg(s_h6, 'coordinator');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'pending' or v_cov is distinct from 'pending|false|true|c=none;p=150.00|H|' || v_item
     or pg_temp.tl_resets(s_h6, 'amount_at_sign_off') is distinct from 1
     or j2->>'status' is distinct from 'authorized' or pg_temp.tl_covers(s_h6) is distinct from pg_temp.tl_both('150.00', 'H', v_item) then
    fails := fails || coalesce('[H6 the later sign-off on the completed 1.5 h visit (shown $150, the first signer $200): ' || coalesce(v_cov, '-') || ' / ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_covers(s_h6) || '] ', '[H6 (failed; its message had a NULL)] ');
  end if;
  update public.client_attendance set worked_hours = 1.8 where id = v_att;
  if pg_temp.tl_legs(s_h6) is distinct from 'pending|false|false' or exists (select 1 from public.shift_authorized_amounts where shift_id = s_h6) then
    fails := fails || coalesce('[H6 a raise above the later signer''s amount kept the legs, or the row stayed] ', '[H6 (failed; its message had a NULL)] ');
  end if;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price,
                                    segment, ndis_support_item_number, authorization_status, coordinator_authorized_by, coordinator_authorized_at,
                                    provider_authorized_by, provider_authorized_at)
  values (v_t, v_alice, v_pa, v_e_sub, w2 - 10, '19:00', '21:00', 'scheduled', 100, 'ndis', v_item, 'authorized', v_mgr, now(), v_adm, now())
  returning id into s_h6b;
  if pg_temp.tl_covers(s_h6b) is distinct from pg_temp.tl_both('200.00', 'H', v_item) then
    fails := fails || coalesce('[H6 a shift inserted holding both legs has no record of what they cover] ', '[H6 (failed; its message had a NULL)] ');
  end if;
  delete from public.shift_authorized_amounts where shift_id = s_h6b;
  v_att := pg_temp.tl_checkin(s_h6b);
  if pg_temp.tl_legs(s_h6b) is distinct from 'pending|false|false' then
    fails := fails || coalesce('[H6 a shift holding legs with no record of what they cover kept them through an attendance change] ', '[H6 (failed; its message had a NULL)] ');
  end if;

  -- ---- G2: D2 a price-guide change of a pre-authorised shift's item (no claim): cleared only when the shift would bill
  --      more or by another unit (a staged visit is cleared on any such change: G1); G1f D1 a per-shift invoice row
  --      doesn't shield a staged visit from a price-guide change
  s_g2 := pg_temp.tl_shift(v_t, v_alice, v_pa, v_e_sub, null, w2 - 18, '19:00', '21:00', 'TL_PG_PRE_ITEM');
  foreach v_case in array array[
      jsonb_build_object('sql', format('update public.ndis_price_guide set price_national = 120 where id = %L', v_pg2), 'reset', false),
      jsonb_build_object('sql', format('update public.ndis_price_guide set effective_from = %L where id = %L', w2 - 50, v_pg2), 'reset', false),
      jsonb_build_object('sql', format('update public.ndis_price_guide set unit = ''Hour'' where id = %L', v_pg2), 'reset', true),
      -- bills less (one occurrence again), but by another unit
      jsonb_build_object('sql', format('update public.ndis_price_guide set unit = ''Each'' where id = %L', v_pg2), 'reset', true)] loop
    if pg_temp.tl_legs(s_g2) is distinct from 'authorized|true|true' then
      if pg_temp.tl_legs(s_g2) is distinct from 'pending|false|false' then
        perform pg_temp.tl_as(v_mgr); perform public.authorize_shift(s_g2, 'coordinator', false, null, pg_temp.tl_seen(s_g2), pg_temp.tl_seen_item(s_g2)); perform pg_temp.tl_su();
      end if;
      perform pg_temp.tl_as(v_mgr);
      j := pg_temp.tl_leg(s_g2, 'coordinator');
      perform pg_temp.tl_as(v_adm);
      j := pg_temp.tl_leg(s_g2, 'provider');
      perform pg_temp.tl_su();
      if j->>'status' is distinct from 'authorized' then fails := fails || coalesce('[G2 fixture: the pre-authorisation: ' || j::text || '] ', '[G2 (failed; its message had a NULL)] '); end if;
    end if;
    v_n3 := pg_temp.tl_resets(s_g2, 'price_guide');
    perform pg_temp.tl_as(v_mgr);
    execute v_case->>'sql';
    perform pg_temp.tl_su();
    v_b := pg_temp.tl_legs(s_g2) = 'authorized|true|true';
    if v_b is distinct from not (v_case->>'reset')::boolean
       or ((v_case->>'reset')::boolean and pg_temp.tl_resets(s_g2, 'price_guide') is distinct from v_n3 + 1)
       -- round 4 (D8): a reset of the authorised shift marks it awaiting re-authorisation (price_guide); no reset, no marker
       or ((v_case->>'reset')::boolean
           and (select m.changed from public.shift_awaiting_reauthorisation m where m.shift_id = s_g2) is distinct from 'price_guide')
       or (not (v_case->>'reset')::boolean and exists (select 1 from public.shift_awaiting_reauthorisation m where m.shift_id = s_g2)) then
      fails := fails || coalesce('[G2 ' || case when v_b then 'the legs survived' else 'the legs were cleared' end || ': ' || left(v_case->>'sql', 80) || '] ', '[G2 (failed; its message had a NULL)] ');
    end if;
  end loop;
  s_g1f := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 12, '19:00', '21:00', 'TL_PG_PRE_ITEM', null);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_g1f, 'coordinator');
  perform pg_temp.tl_su();
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'TL-LEG-' || left(s_g1f::text, 8), 'draft', 0, 0, 0, 'client_shift', s_g1f);
  update public.ndis_price_guide set unit = 'Hour' where id = v_pg2;
  if j->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_g1f) is distinct from 'pending|false|false'
     or pg_temp.tl_resets(s_g1f, 'price_guide') is distinct from 1 then
    fails := fails || coalesce('[G1f a per-shift invoice row kept a staged visit''s legs through a price-guide change: ' || pg_temp.tl_legs(s_g1f) || '] ', '[G1f (failed; its message had a NULL)] ');
  end if;

  -- ---- BS1: D3 one failing visit does not fail the manual batch (atk6) ------------------------------------------------
  -- an in-house visit, and a space visit signed while its claim was a draft then submitted, whose remittance fails
  s_bs_in := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_in, null, w2 - 17, '19:00', '21:00', v_item, null);
  s_bs_st := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 - 16, '19:00', '21:00', v_item, null);
  select id, sub_invoice_id into c_bs, v_si from public.subcontractor_shift_claims where shift_id = s_bs_st;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_bs_st, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_bs_st, 'provider');
  perform pg_temp.tl_as(v_own);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_su();
  if j->'billing'->>'reason' is distinct from 'claim_not_submitted' or public.shift_invoice_id(s_bs_in) is not null
     or (select status from public.subcontractor_shift_claims where id = c_bs) is distinct from 'pending_review'
     or exists (select 1 from public.shift_alerts where shift_id = s_bs_st and alert_type = 'billing_failed') then
    fails := fails || coalesce('[BS1 fixture: ' || j::text || '] ', '[BS1 (failed; its message had a NULL)] ');
  end if;
  execute format('create trigger tl_inject_bs_fault before insert on public.provider_remittances for each row when (new.shift_id = %L) execute function pg_temp.tl_fail()', s_bs_st);
  perform pg_temp.tl_as(v_mgr);
  begin
    j := public.bill_selected_shifts(array[s_bs_in, s_bs_st]::uuid[]);
    v_txt := 'ALLOWED';
  exception when others then
    v_txt := sqlstate || ' ' || sqlerrm; j := '{}'::jsonb;
  end;
  perform pg_temp.tl_su();
  execute 'drop trigger tl_inject_bs_fault on public.provider_remittances';
  select e into j2 from jsonb_array_elements(j->'results') e where e->>'shift_id' = s_bs_st::text;
  select e into j3 from jsonb_array_elements(j->'results') e where e->>'shift_id' = s_bs_in::text;
  if v_txt is distinct from 'ALLOWED' or (j->>'billed')::int is distinct from 1 or (j->>'not_billed')::int is distinct from 1
     or jsonb_array_length(j->'results') is distinct from 2 then
    fails := fails || coalesce('[BS1 the batch with one failing visit: ' || coalesce(v_txt, '-') || ' / ' || j::text || '] ', '[BS1 (failed; its message had a NULL)] ');
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(j2) k) is distinct from array['billed', 'error', 'reason', 'shift_id']
     or coalesce((j2->>'billed')::boolean, true) or j2->>'reason' is distinct from 'billing_failed'
     or j2->>'error' not like '%injected billing fault%' then
    fails := fails || coalesce('[BS1 the failing visit''s entry: ' || coalesce(j2::text, 'missing') || '] ', '[BS1 (failed; its message had a NULL)] ');
  end if;
  if not coalesce((j3->>'billed')::boolean, false) or j3->>'invoice_id' is null or public.shift_invoice_id(s_bs_in) is null then
    fails := fails || coalesce('[BS1 the in-house visit was not billed: ' || coalesce(j3::text, 'missing') || '] ', '[BS1 (failed; its message had a NULL)] ');
  end if;
  if public.shift_invoice_id(s_bs_st) is not null or exists (select 1 from public.provider_remittances where shift_id = s_bs_st)
     or exists (select 1 from public.budget_ledger where shift_id = s_bs_st and entry_type = 'debit')
     or (select status from public.subcontractor_shift_claims where id = c_bs) is distinct from 'pending_review'
     or (select count(*) from public.shift_alerts where shift_id = s_bs_st and alert_type = 'billing_failed' and status = 'open'
           and severity = 'high' and description like '%injected billing fault%') is distinct from 1::bigint then
    fails := fails || coalesce('[BS1 the failing visit kept part of its billing, or no billing_failed alert was raised: '
                               || (public.shift_invoice_id(s_bs_st) is not null)::text || '/'
                               || (select count(*) from public.provider_remittances where shift_id = s_bs_st)::text || '/'
                               || (select count(*) from public.budget_ledger where shift_id = s_bs_st and entry_type = 'debit')::text || '/'
                               || coalesce((select status from public.subcontractor_shift_claims where id = c_bs), '-') || '/'
                               || (select count(*) from public.shift_alerts where shift_id = s_bs_st and alert_type = 'billing_failed')::text || '/'
                               || coalesce((select string_agg(status || ':' || coalesce(description, '-'), ';') from public.shift_alerts where shift_id = s_bs_st and alert_type = 'billing_failed'), '-')
                               || '] ', '[BS1 (failed; its message had a NULL)] ');
  end if;

  -- ---- I6 / I7 / L5: D4 one call, not two, when the caller saw the new item ---------------------------------------
  -- I6: a mirror claim of Pat; each round the coordinator signs, then the visit's item changes. A caller who says
  -- nothing (_seen_item null), was shown the old item, or states no amount records nothing (item_changed, as round 2);
  -- one shown the new item who states the amount records their leg on it in the same call (item_reset)
  ms_i6 := pg_temp.tl_visit(v_t1, v_m_pat, null, v_emp_b, null, w2 + 7, '19:00', '21:00', v_item, null);
  select id, sub_invoice_id into mc_i6, v_si from public.subcontractor_shift_claims where shift_id = ms_i6;
  ms_i7 := pg_temp.tl_visit(v_t1, v_m_patself, null, v_emp_b, null, w2 + 8, '19:00', '21:00', v_item, 'Garden maintenance');
  select id, sub_invoice_id into mc_i7, v_si_other from public.subcontractor_shift_claims where shift_id = ms_i7;
  perform pg_temp.tl_as(v_t1adm);
  perform public.submit_subcontractor_invoice(v_si);
  -- (an invoice is for one calendar month: when the two visits fall either side of a month's end, the second is on
  -- an invoice of its own, which is submitted too)
  if v_si_other is distinct from v_si then perform public.submit_subcontractor_invoice(v_si_other); end if;
  perform pg_temp.tl_su();
  if (select count(*) from public.subcontractor_shift_claims where id in (mc_i6, mc_i7) and status = 'pending_review') is distinct from 2::bigint then
    fails := fails || coalesce('[I6 fixture: the mirror claims are not pending_review] ', '[I6 (failed; its message had a NULL)] ');
  end if;
  foreach v_case in array array[
      jsonb_build_object('item', v_item2, 'seen', v_item, 'gross', 250, 'status', 'item_changed'),
      jsonb_build_object('item', v_item, 'seen', null, 'gross', 250, 'status', 'item_changed'),
      jsonb_build_object('item', v_item2, 'seen', v_item2, 'gross', null, 'status', 'item_changed'),
      -- (round 7, D23: the item shown arrives padded with an NBSP and a tab: it is the item it names)
      jsonb_build_object('item', v_item, 'seen', chr(160) || v_item || chr(9), 'gross', 250, 'status', 'leg_recorded')] loop
    perform pg_temp.tl_as(v_mgr);
    j := pg_temp.tl_sign(mc_i6, 200);
    select q.item_changed into v_b from public.get_subcontractor_review_claims() q where q.id = mc_i6;
    perform pg_temp.tl_su();
    if v_b is distinct from false then
      fails := fails || coalesce('[L5 a signed mirror claim whose item did not change is listed as item_changed] ', '[L5 (failed; its message had a NULL)] ');
    end if;
    update public.client_shifts set ndis_support_item_number = v_case->>'item' where id = ms_i6;
    perform pg_temp.tl_as(v_adm);
    select coalesce(q.approved_item, '-') || '|' || q.item_changed || '|' || q.coordinator_done || '|' || coalesce(q.next_leg_for_me, '-')
      into v_txt from public.get_subcontractor_review_claims() q where q.id = mc_i6;
    v_n3 := (select count(*)::int from public.audit_logs where entity_id = mc_i6 and action = 'subcontractor_claim_item_reset');
    j2 := pg_temp.tl_sign_seen(mc_i6, (v_case->>'gross')::numeric, v_case->>'seen');
    perform pg_temp.tl_su();
    select * into v_cl from public.subcontractor_shift_claims where id = mc_i6;
    if j->>'leg' is distinct from 'coordinator' or v_txt is distinct from (v_case->>'item') || '|true|false|prtcas' then
      fails := fails || coalesce('[I6 fixture / list after the item changed: ' || coalesce(v_txt, 'not listed') || ' / ' || j::text || '] ', '[I6 (failed; its message had a NULL)] ');
    elsif j2->>'status' is distinct from v_case->>'status' or (j2->>'item_reset')::boolean is distinct from true
          or j2->>'approved_item' is distinct from v_case->>'item' or v_cl.approved_item is distinct from v_case->>'item'
          or v_cl.coordinator_reviewed_by is not null or v_cl.coordinator_reviewed_at is not null
          or (select count(*)::int from public.audit_logs where entity_id = mc_i6 and action = 'subcontractor_claim_item_reset') is distinct from v_n3 + 1 then
      fails := fails || coalesce('[I6 seen ' || coalesce(v_case->>'seen', 'null') || ', gross ' || coalesce(v_case->>'gross', 'null') || ': ' || j2::text || '] ', '[I6 (failed; its message had a NULL)] ');
    elsif v_case->>'status' = 'item_changed'
          and (j2->>'leg' is not null or v_cl.prtcas_reviewed_by is not null or v_cl.prtcas_reviewed_at is not null) then
      fails := fails || coalesce('[I6 a caller not shown the new item recorded a leg: ' || j2::text || '] ', '[I6 (failed; its message had a NULL)] ');
    elsif v_case->>'status' = 'leg_recorded'
          and (j2->>'leg' is distinct from 'prtcas' or coalesce((j2->>'coordinator_done')::boolean, true)
               or not coalesce((j2->>'prtcas_done')::boolean, false) or coalesce((j2->>'amount_reset')::boolean, true)
               or (j2->>'approved_gross')::numeric is distinct from 250.00 or v_cl.approved_gross is distinct from 250.00
               or v_cl.prtcas_reviewed_by is distinct from v_adm or v_cl.prtcas_reviewed_at is null
               or not exists (select 1 from public.audit_logs where entity_id = mc_i6 and action = 'subcontractor_claim_item_reset'
                                and user_id = v_adm and new_data->>'leg' = 'prtcas' and new_data->>'approved_item' = v_item)
               or not exists (select 1 from public.audit_logs where entity_id = mc_i6 and action = 'subcontractor_claim_leg_recorded'
                                and user_id = v_adm and (new_data->>'item_reset')::boolean is true)) then
      fails := fails || coalesce('[I6 one call by a caller shown the new item: ' || j2::text || '] ', '[I6 (failed; its message had a NULL)] ');
    end if;
  end loop;
  -- the list no longer says the item changed; the other person's sign-off on it creates the money, on that item
  perform pg_temp.tl_as(v_mgr);
  select q.item_changed::text || '|' || q.coordinator_done || '|' || q.prtcas_done into v_txt
    from public.get_subcontractor_review_claims() q where q.id = mc_i6;
  j := pg_temp.tl_sign(mc_i6, null);
  perform pg_temp.tl_su();
  if v_txt is distinct from 'false|false|true' or j->>'status' is distinct from 'authorized'
     or (select li.support_item_number || '|' || round(li.quantity * li.unit_price, 2)::text from public.invoice_line_items li
          where li.invoice_id = (j->>'invoice_id')::uuid) is distinct from v_item || '|250.00' then
    fails := fails || coalesce('[I6 the claim re-signed in one call did not bill the item both people saw: ' || coalesce(v_txt, '-') || ' / ' || j::text || '] ', '[I6 (failed; its message had a NULL)] ');
  end if;
  -- I7: "no item" is sent as '' (PatSelf's service type is free text, so a visit with no item number has none). A
  -- caller who doesn't say (null) is not told apart from one shown no item; '' when the visit now has an item is a
  -- stale row; '' when it now has none is the caller shown that, whose leg is recorded on no item
  foreach v_case in array array[
      jsonb_build_object('item', null, 'seen', null, 'status', 'item_changed'),
      jsonb_build_object('item', v_item, 'seen', '', 'status', 'item_changed'),
      jsonb_build_object('item', null, 'seen', '', 'status', 'leg_recorded')] loop
    perform pg_temp.tl_as(v_mgr);
    j := pg_temp.tl_sign(mc_i7, 200);
    perform pg_temp.tl_su();
    update public.client_shifts set ndis_support_item_number = v_case->>'item' where id = ms_i7;
    perform pg_temp.tl_as(v_adm);
    select coalesce(q.approved_item, '-') || '|' || q.item_changed into v_txt from public.get_subcontractor_review_claims() q where q.id = mc_i7;
    j2 := pg_temp.tl_sign_seen(mc_i7, 200, v_case->>'seen');
    perform pg_temp.tl_su();
    if j->>'leg' is distinct from 'coordinator' or v_txt is distinct from coalesce(v_case->>'item', '-') || '|true'
       or j2->>'status' is distinct from v_case->>'status' or (j2->>'item_reset')::boolean is distinct from true
       or j2->>'approved_item' is distinct from v_case->>'item'
       or (v_case->>'status' = 'item_changed') is distinct from (j2->>'leg' is null) then
      fails := fails || coalesce('[I7 item ' || coalesce(v_case->>'item', 'none') || ', seen ' || coalesce('''' || (v_case->>'seen') || '''', 'null') || ': ' || coalesce(v_txt, '-') || ' / ' || j::text || ' / ' || j2::text || '] ', '[I7 (failed; its message had a NULL)] ');
    end if;
  end loop;
  perform pg_temp.tl_as(v_mgr);
  j3 := pg_temp.tl_sign(mc_i7, null);
  perform pg_temp.tl_su();
  if j3->>'status' is distinct from 'authorized'
     or exists (select 1 from public.invoice_line_items li where li.invoice_id = (j3->>'invoice_id')::uuid and li.support_item_number is not null)
     or not exists (select 1 from public.invoice_line_items li where li.invoice_id = (j3->>'invoice_id')::uuid)
     or exists (select 1 from public.ndis_claims where shift_id = ms_i7) then
    fails := fails || coalesce('[I7 the claim signed on no item did not bill with no item: ' || j3::text || '] ', '[I7 (failed; its message had a NULL)] ');
  end if;

  -- ---- E3: D5 (E7b) a plan under review is no active plan: the first sign-off is refused and the list says why ------
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Review', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patrev;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patrev, 'ndis', 'ndis', 'active', 'pending_review', w2 - 30, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patrev, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture (plan under review)');
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_leg_prov, v_patrev, 'active');
  select id into v_m_patrev from public.clients where tenant_id = v_t1 and source_participant_id = v_patrev;
  ms_rev := pg_temp.tl_visit(v_t1, v_m_patrev, null, v_emp_b, null, w2 + 9, '19:00', '21:00', v_item, null);
  select id, sub_invoice_id into mc_rev, v_si from public.subcontractor_shift_claims where shift_id = ms_rev;
  perform pg_temp.tl_as(v_t1adm);
  perform public.submit_subcontractor_invoice(v_si);
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''authorize'', 200)', mc_rev));
  select coalesce(q.next_leg_for_me, '-') || '|' || coalesce(q.blocked_reason, '-') into v_txt2 from public.get_subcontractor_review_claims() q where q.id = mc_rev;
  perform pg_temp.tl_su();
  if v_m_patrev is null or v_txt not like '23514 No active plan of the participant covers % (no_engagement_for_service_date)%'
     or v_txt2 not like '-|No active plan of the participant covers % (no_engagement_for_service_date)%'
     or exists (select 1 from public.subcontractor_shift_claims where id = mc_rev and (coordinator_reviewed_at is not null or prtcas_reviewed_at is not null)) then
    fails := fails || coalesce('[E3 a plan under review let the claim be signed: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || '] ', '[E3 (failed; its message had a NULL)] ');
  end if;

  -- L5: item_changed is false for a space claim (any listed), and for a mirror claim nobody has signed (PatRev's)
  perform pg_temp.tl_as(v_mgr);
  if exists (select 1 from public.get_subcontractor_review_claims() q
              where q.item_changed is distinct from false and (q.delivery_model = 'space' or q.id = mc_rev))
     or not exists (select 1 from public.get_subcontractor_review_claims() q where q.id = mc_rev)
     or not exists (select 1 from public.get_subcontractor_review_claims() q where q.delivery_model = 'space') then
    fails := fails || coalesce('[L5 item_changed is set on a space claim or an unsigned mirror claim] ', '[L5 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();

  -- S4 (D5): a staged visit signed on its shift while its claim is still a draft, which the sweeper must not rescan
  -- every run (W2 below takes it out of reach and counts)
  s_s4 := pg_temp.tl_visit(v_t, v_alice, v_pa, v_e_space, v_ent, w2 + 7, '19:00', '21:00', v_item, null);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_s4, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_s4, 'provider');
  perform pg_temp.tl_su();
  if j->'billing'->>'reason' is distinct from 'claim_not_submitted'
     or (select status from public.subcontractor_shift_claims where shift_id = s_s4) is distinct from 'draft' then
    fails := fails || coalesce('[S4 fixture: a draft claim''s visit signed on its shift: ' || j::text || '] ', '[S4 (failed; its message had a NULL)] ');
  end if;

  -- =================================================================================================================
  -- Review round 4 (verifier F1..F5; decisions D7..D9). PatR4 has her own plan (from long before the window), so the
  -- round-4 visits double-book nobody; her space visits are on d4 (w2 - 75 on), a month no other pin uses, so their
  -- subcontractor invoice holds only them. e_r4s = a space worker with his own login (wk, the WorkerPortal path);
  -- e_r4p = a worker of subcontractor P1 (no claim) with a valid screening document and a mobile session.
  -- =================================================================================================================
  d4 := date_trunc('month', w2 - 75)::date + 1;   -- d4 .. d4 + 12 lie in one month, which no other pin uses
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Round4', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patr4;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patr4, 'ndis', 'ndis', 'active', w2 - 120, current_date + 300, 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, v_patr4, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 120, 'regression fixture (round 4)');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_patr4, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_ent_prov, v_patr4, 'active');
  v_wk := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_wk, 'tl-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
          '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_wk, v_t, 'TL Round4 Worker Login')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_wk, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, is_active, provider_id, subcontractor_entity_id, user_id)
  values (v_t, 'TL Round4 Space Worker', true, v_ent_prov, v_ent, v_wk) returning id into v_e_r4s;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'TL Round4 P1 Worker', true, v_prov1)
    returning id into v_e_r4p;
  perform pg_temp.tl_clear_platform_workers();
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_e_r4p, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);
  select x.session_token into v_tok from public.worker_mobile_issue_session(v_e_r4p, '{}'::jsonb) x;
  perform pg_temp.tl_as(v_wk);
  v_b := public.my_employee_id() is not distinct from v_e_r4s and not public.is_tenant_staff(v_wk);
  perform pg_temp.tl_su();
  if v_patr4 is null or v_e_r4s is null or v_e_r4p is null or v_tok is null or not coalesce(v_b, false) then
    fails := fails || coalesce('[R fixture: the round-4 participant, workers, worker login or mobile session] ', '[R fixture (failed; its message had a NULL)] ');
  end if;

  -- ---- R1: D7 through the real mobile RPCs. Three back-to-back 2 h rosters of e_r4p around now (the check-in window
  --      is 2 h either side of the roster), each signed on the shift card before delivery ($200 shown)
  v_now := date_trunc('minute', now() at time zone 'UTC');
  s_r1_late := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, (v_now - interval '230 minutes')::date,
                                (v_now - interval '230 minutes')::time, (v_now - interval '110 minutes')::time, v_item);
  s_r1_on := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, (v_now - interval '110 minutes')::date,
                              (v_now - interval '110 minutes')::time, (v_now + interval '10 minutes')::time, v_item);
  s_r1_early := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, (v_now + interval '10 minutes')::date,
                                 (v_now + interval '10 minutes')::time, (v_now + interval '130 minutes')::time, v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r1_late, 'coordinator'); j2 := pg_temp.tl_leg(s_r1_on, 'coordinator'); j3 := pg_temp.tl_leg(s_r1_early, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r1_late, 'provider'); j2 := pg_temp.tl_leg(s_r1_on, 'provider'); j3 := pg_temp.tl_leg(s_r1_early, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or j2->>'status' is distinct from 'authorized' or j3->>'status' is distinct from 'authorized'
     or (select count(*) from public.shift_authorized_amounts where shift_id in (s_r1_late, s_r1_on, s_r1_early) and total = 200.00 and unit = 'H') is distinct from 6::bigint then
    fails := fails || coalesce('[R1 fixture: the pre-authorisations: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || ' / ' || coalesce(j3::text, '-') || '] ', '[R1 (failed; its message had a NULL)] ');
  end if;
  -- the worker checks in to each (worker_mobile_check_in): an open row, the visit in progress, the legs kept. Since
  -- 20261225014700 a worker has one open record at a time, so each visit is checked in and clocked out before the next
  -- (pg_temp.tl_r1_in); the time on site is set on the open row: 140 minutes (20 late), 120 (on time), 90 (early);
  -- now() is the transaction's, so the hours are exact.
  create or replace function pg_temp.tl_r1_in(_tok text, _s uuid, _mins int, _mgr uuid, _adm uuid) returns text language plpgsql as $r1$
  declare j jsonb;
  begin
    begin
      j := public.worker_mobile_check_in(_tok, _s, -33.790, 150.990);
    exception when others then
      return '[R1 fixture: a mobile check-in was refused: ' || sqlerrm || '] ';
    end;
    if j->>'ok' is distinct from 'true'
       or (select count(*) from public.client_shifts where id = _s and status = 'in_progress'
             and authorization_status = 'authorized' and coordinator_authorized_by = _mgr and provider_authorized_by = _adm) is distinct from 1::bigint
       or exists (select 1 from public.audit_logs where entity_id = _s and action = 'shift_authorization_reset') then
      return '[R1 a mobile check-in undid a pre-authorisation: ' || coalesce(j::text, '-') || '] ';
    end if;
    update public.client_attendance set check_in = now() - make_interval(mins => _mins) where shift_id = _s and check_out is null;
    return '';
  end $r1$;
  -- on time and early: the clock-out keeps both legs and its billing call bills what the visit took, at most the $200 shown
  fails := fails || coalesce(pg_temp.tl_r1_in(v_tok, s_r1_on, 120, v_mgr, v_adm), '[R1 (failed; its message had a NULL)] ');
  begin
    v_num := public.worker_mobile_clock_out(v_tok, s_r1_on, -33.790, 150.990, 'tl on time');
  exception when others then
    v_num := null; fails := fails || coalesce('[R1 fixture: the on-time mobile clock-out failed: ' || sqlerrm || '] ', '[R1 (failed; its message had a NULL)] ');
  end;
  if v_num is distinct from 2.00 or pg_temp.tl_legs(s_r1_on) is distinct from 'authorized|true|true'
     or (select round(sum(li.quantity * li.unit_price), 2) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_r1_on and i.deleted_at is null) is distinct from 200.00 then
    fails := fails || coalesce('[R1 an on-time mobile check-out did not keep the legs and bill the $200 shown: ' || coalesce(v_num::text, '-') || ' / ' || pg_temp.tl_legs(s_r1_on) || '] ', '[R1 (failed; its message had a NULL)] ');
  end if;
  fails := fails || coalesce(pg_temp.tl_r1_in(v_tok, s_r1_early, 90, v_mgr, v_adm), '[R1 (failed; its message had a NULL)] ');
  begin
    v_num := public.worker_mobile_clock_out(v_tok, s_r1_early, -33.790, 150.990, 'tl early');
  exception when others then
    v_num := null; fails := fails || coalesce('[R1 fixture: the early mobile clock-out failed: ' || sqlerrm || '] ', '[R1 (failed; its message had a NULL)] ');
  end;
  if v_num is distinct from 1.50 or pg_temp.tl_legs(s_r1_early) is distinct from 'authorized|true|true'
     or pg_temp.tl_covers(s_r1_early) is distinct from pg_temp.tl_both('200.00', 'H', v_item)
     or (select round(sum(li.quantity * li.unit_price), 2) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_r1_early and i.deleted_at is null) is distinct from 150.00 then
    fails := fails || coalesce('[R1 an early mobile check-out did not keep the legs and bill the $150 it took: ' || coalesce(v_num::text, '-') || ' / ' || pg_temp.tl_legs(s_r1_early) || '] ', '[R1 (failed; its message had a NULL)] ');
  end if;
  -- 20 minutes late (2.33 h on a 2 h roster, inside the roster guard's 30 minutes): both legs cleared, nothing billed
  fails := fails || coalesce(pg_temp.tl_r1_in(v_tok, s_r1_late, 140, v_mgr, v_adm), '[R1 (failed; its message had a NULL)] ');
  begin
    v_num := public.worker_mobile_clock_out(v_tok, s_r1_late, -33.790, 150.990, 'tl late');
  exception when others then
    v_num := null; fails := fails || coalesce('[R1 fixture: the late mobile clock-out failed: ' || sqlerrm || '] ', '[R1 (failed; its message had a NULL)] ');
  end;
  if v_num is distinct from 2.33
     or (select worked_hours from public.client_attendance where shift_id = s_r1_late) is distinct from 2.33
     or pg_temp.tl_legs(s_r1_late) is distinct from 'pending|false|false'
     or (select count(*) from public.audit_logs where entity_id = s_r1_late and action = 'shift_authorization_reset' and user_id is null
           and new_data->'changed' = '["attendance"]'::jsonb and old_data->>'authorization_status' = 'authorized') is distinct from 1::bigint
     or exists (select 1 from public.invoice_line_items where shift_id = s_r1_late)
     or exists (select 1 from public.provider_remittances where shift_id = s_r1_late) then
    fails := fails || coalesce('[R1 a mobile check-out 20 minutes late kept the $200 sign-offs or billed the $233: ' || coalesce(v_num::text, '-') || ' / ' || pg_temp.tl_legs(s_r1_late) || '] ', '[R1 (failed; its message had a NULL)] ');
  end if;

  -- ---- R5: D8 that late visit is a subcontractor's (no claim) awaiting re-authorisation, not an unauthorised delivery:
  --      the clock-out's billing call recorded nothing against the subcontractor, and every biller says why
  j := public.bill_completed_shift(s_r1_late, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := public.bill_selected_shifts(array[s_r1_late]);
  perform pg_temp.tl_su();
  if j is distinct from '{"billed": false, "reason": "awaiting_reauthorisation"}'::jsonb
     or j2 is distinct from jsonb_build_object('billed', 0, 'not_billed', 1, 'results',
                                               jsonb_build_array(jsonb_build_object('shift_id', s_r1_late, 'billed', false, 'reason', 'awaiting_reauthorisation'))) then
    fails := fails || coalesce('[R5 the billers do not say the visit awaits re-authorisation: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[R5 (failed; its message had a NULL)] ');
  end if;
  if coalesce((select subcontractor_liability from public.client_shifts where id = s_r1_late), true)
     or exists (select 1 from public.shift_alerts where shift_id = s_r1_late and alert_type = 'unauthorized_subcontractor')
     or exists (select 1 from public.contractor_compliance_faults where shift_id = s_r1_late)
     or exists (select 1 from public.audit_logs where entity_id = s_r1_late and action = 'subcontractor_liability_unauthorized')
     or (select m.changed || '|' || (m.reset_by is null)::text from public.shift_awaiting_reauthorisation m where m.shift_id = s_r1_late)
          is distinct from 'attendance|true' then
    fails := fails || coalesce('[R5 a reset was recorded as an unauthorised delivery (liability, alert, fault or audit row), or no marker] ', '[R5 (failed; its message had a NULL)] ');
  end if;
  -- (left awaiting: W2 below checks the sweeper doesn't scan it)

  -- ---- R5b: D8 (verifier F5) a pre-authorised, completed shift of P1 whose hours mgr raises through RLS: awaiting
  --      re-authorisation (no liability, alert or fault), then two fresh sign-offs bill the raised amount once
  s_r5b := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 6, '19:00', '21:00', v_item);
  s_r5c1 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 7, '19:00', '21:00', v_item);
  s_r5c2 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 8, '19:00', '21:00', v_item);
  s_r5c3 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 5, '19:00', '21:00', v_item);
  s_r5d := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 9, '19:00', '21:00', v_item);
  s_r5e := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_in, null, d4 + 10, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r5b, 'coordinator'); j := pg_temp.tl_leg(s_r5c2, 'coordinator');
  j := pg_temp.tl_leg(s_r5d, 'coordinator'); j := pg_temp.tl_leg(s_r5e, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_leg(s_r5c3, 'provider')->>'status';
  j := pg_temp.tl_leg(s_r5b, 'provider'); j2 := pg_temp.tl_leg(s_r5d, 'provider'); j3 := pg_temp.tl_leg(s_r5e, 'provider');
  perform pg_temp.tl_su();
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  select v_t, v_patr4, cs.employee_id, cs.id, (cs.shift_date + time '19:00') at time zone 'UTC', (cs.shift_date + time '21:00') at time zone 'UTC', 2,
         -33.790, 150.990
    from public.client_shifts cs where cs.id in (s_r5b, s_r5c1, s_r5c2, s_r5c3, s_r5d, s_r5e);
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_r5b, s_r5c1, s_r5c2, s_r5c3, s_r5d, s_r5e);
  if j->>'status' is distinct from 'authorized' or j2->>'status' is distinct from 'authorized' or j3->>'status' is distinct from 'authorized'
     or pg_temp.tl_legs(s_r5b) is distinct from 'authorized|true|true' or pg_temp.tl_legs(s_r5c2) is distinct from 'pending|true|false'
     or pg_temp.tl_legs(s_r5c1) is distinct from 'pending|false|false'
     or v_txt is distinct from 'pending' or pg_temp.tl_legs(s_r5c3) is distinct from 'pending|false|true' then
    fails := fails || coalesce('[R5 fixture: the sign-offs before the raise: ' || pg_temp.tl_legs(s_r5b) || ' / ' || pg_temp.tl_legs(s_r5c2) || ' / ' || coalesce(j::text, '-') || '] ', '[R5 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.4 where shift_id in (s_r5b, s_r5c2, s_r5c3, s_r5d, s_r5e);
  -- R5c: a forged reset audit row for the never-signed delivery. Since task #12 a client can no longer insert one
  -- (shift_authorization_reset is a server-only audit action: audit_logs_client_own_row refuses it, here as manager A);
  -- one forged before that (written below as the owner) must still change nothing
  v_txt := pg_temp.tl_try(format('insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data) '
                                 'values (%L, %L, ''shift_authorization_reset'', ''client_shift'', %L, '
                                 '''{"authorization_status": "authorized"}''::jsonb, ''{"changed": ["attendance"]}''::jsonb)', v_t, v_mgr, s_r5c1));
  if v_txt is null or v_txt not like '42501 %audit_logs_client_own_row%' then
    fails := fails || coalesce('[R5c a client inserted a server-only shift_authorization_reset audit row: ' || v_txt || '] ', '[R5c (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_t, v_mgr, 'shift_authorization_reset', 'client_shift', s_r5c1,
          '{"authorization_status": "authorized"}'::jsonb, '{"changed": ["attendance"]}'::jsonb);
  if (select count(*) from public.shift_awaiting_reauthorisation where shift_id in (s_r5b, s_r5d, s_r5e) and changed = 'attendance'
        and reset_by = v_mgr) is distinct from 3::bigint
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id in (s_r5c1, s_r5c2, s_r5c3))
     or pg_temp.tl_resets(s_r5c2, 'attendance') is distinct from 1 or pg_temp.tl_legs(s_r5c2) is distinct from 'pending|false|false'
     or pg_temp.tl_resets(s_r5c3, 'attendance') is distinct from 1 or pg_temp.tl_legs(s_r5c3) is distinct from 'pending|false|false' then
    fails := fails || coalesce('[R5 the raise: which shifts await re-authorisation (only those that were authorised)] ', '[R5 (failed; its message had a NULL)] ');
  end if;
  -- R5d: a rejection after the reset ends the wait (the marker goes); a leg given later and cleared again by a raise
  -- leaves it an unauthorised delivery
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_reject(s_r5d, 'provider');
  perform pg_temp.tl_as(v_mgr);
  j2 := pg_temp.tl_leg(s_r5d, 'coordinator');
  update public.client_attendance set worked_hours = 2.5 where shift_id = s_r5d;
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'rejected' or coalesce(j2 ? 'error', true)
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_r5d)
     or pg_temp.tl_legs(s_r5d) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r5d, 'attendance') is distinct from 2 then
    fails := fails || coalesce('[R5d a rejection after the reset left the shift awaiting re-authorisation: ' || coalesce(j::text, '-') || ' / ' || pg_temp.tl_legs(s_r5d) || '] ', '[R5d (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := public.bill_selected_shifts(array[s_r5b, s_r5c1, s_r5c2, s_r5c3, s_r5d]);
  perform pg_temp.tl_su();
  select e into j2 from jsonb_array_elements(j->'results') e where e->>'shift_id' = s_r5b::text;
  if j2 is distinct from jsonb_build_object('shift_id', s_r5b, 'billed', false, 'reason', 'awaiting_reauthorisation')
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_r5b), true)
     or exists (select 1 from public.shift_alerts where shift_id = s_r5b and alert_type = 'unauthorized_subcontractor')
     or exists (select 1 from public.contractor_compliance_faults where shift_id = s_r5b)
     or exists (select 1 from public.audit_logs where entity_id = s_r5b and action = 'subcontractor_liability_unauthorized') then
    fails := fails || coalesce('[R5b the raised pre-authorised shift was billed or held liable: ' || coalesce(j2::text, '-') || '] ', '[R5b (failed; its message had a NULL)] ');
  end if;
  -- R5c / R5d: never authorised (no sign-off, a forged audit row; one leg - either - cleared by a reset; rejected): today's
  -- unauthorised delivery - liability, the alert, a contractor fault and the liability audit row
  if (select count(*) from jsonb_array_elements(j->'results') e
       where e->>'shift_id' in (s_r5c1::text, s_r5c2::text, s_r5c3::text, s_r5d::text) and e->>'reason' = 'unauthorized_subcontractor'
         and e->>'billed' = 'false') is distinct from 4::bigint
     or (select count(*) from public.client_shifts where id in (s_r5c1, s_r5c2, s_r5c3, s_r5d) and subcontractor_liability) is distinct from 4::bigint
     or (select count(distinct shift_id) from public.shift_alerts where shift_id in (s_r5c1, s_r5c2, s_r5c3, s_r5d)
           and alert_type = 'unauthorized_subcontractor' and status = 'open') is distinct from 4::bigint
     or (select count(distinct shift_id) from public.contractor_compliance_faults where shift_id in (s_r5c1, s_r5c2, s_r5c3, s_r5d)
           and fault_type = 'unauthorized_delivery') is distinct from 4::bigint
     or (select count(distinct entity_id) from public.audit_logs where entity_id in (s_r5c1, s_r5c2, s_r5c3, s_r5d)
           and action = 'subcontractor_liability_unauthorized') is distinct from 4::bigint then
    fails := fails || coalesce('[R5c a never-authorised delivery is no longer an unauthorised delivery: ' || coalesce(j::text, '-') || '] ', '[R5c (failed; its message had a NULL)] ');
  end if;
  -- R5b: two fresh sign-offs bill the 2.4 h once; the shift no longer awaits re-authorisation
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r5b, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r5b, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or not coalesce((j->'billing'->>'billed')::boolean, false)
     or (j->'billing'->>'total')::numeric is distinct from 240.00
     or (select count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_r5b and i.deleted_at is null) is distinct from 1::bigint
     or (select count(*) from public.provider_remittances where shift_id = s_r5b and gross_amount = 240.00) is distinct from 1::bigint
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_r5b) then
    fails := fails || coalesce('[R5b two fresh sign-offs did not bill the raised amount once: ' || coalesce(j::text, '-') || '] ', '[R5b (failed; its message had a NULL)] ');
  end if;
  -- (R5e: the in-house shift s_r5e awaits nobody's sign-off to bill: the sweeper bills it, checked after W2)

  -- ---- R2 / R2b / R3 / SI4: space visits of PatR4 on d4 (one subcontractor invoice, theirs alone) -------------------
  s_r2 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4s, v_ent, d4, '19:00', '19:30', v_item);
  s_r2b := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4s, v_ent, d4 + 1, '19:00', '21:00', v_item);
  s_r3 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4s, v_ent, d4 + 2, '19:00', '21:00', v_item);
  s_si4 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4s, v_ent, d4 + 3, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r2, 'coordinator'); j2 := pg_temp.tl_leg(s_r2b, 'coordinator'); j3 := pg_temp.tl_leg(s_r3, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r2, 'provider'); j2 := pg_temp.tl_leg(s_r2b, 'provider'); j3 := pg_temp.tl_leg(s_r3, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or j2->>'status' is distinct from 'authorized' or j3->>'status' is distinct from 'authorized'
     or pg_temp.tl_covers(s_r2) is distinct from pg_temp.tl_both('50.00', 'H', v_item) then
    fails := fails || coalesce('[R2 fixture: the pre-authorisations ($50 shown for the 30-minute visit): ' || coalesce(j::text, '-') || '] ', '[R2 (failed; its message had a NULL)] ');
  end if;
  -- the worker checks in to each as WorkerPortal writes it: the legs stay. These visits are on other days, and since
  -- 20261224151000 a worker's own API write takes the server's time, so the rows are written as the owner with the
  -- worker still the caller (auth.uid(), which the reset and its audit row read).
  -- (Since 20261225014700 a worker has one open record at a time, so each visit is checked in, checked for its
  -- sign-offs, and checked out before the next: the pins are the same.)
  -- R2: his check-out of the 30-minute visit at 59 minutes ($98); R2b: of the 2 h visit at 1 h 45 ($175), as
  -- WorkerPortal's checkOut sends it (check_out, location, worked_hours); as the owner with the worker the caller (above)
  perform pg_temp.tl_as(v_wk); perform set_config('role', 'postgres', true);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  values (v_t, v_patr4, v_e_r4s, s_r2, (d4 + time '19:00') at time zone 'UTC', -33.790, 150.990);
  if (select count(*) from public.client_shifts where id = s_r2 and authorization_status = 'authorized'
        and coordinator_authorized_at is not null and provider_authorized_at is not null) is distinct from 1::bigint then
    fails := fails || coalesce('[R2 the worker''s own check-in (WorkerPortal) undid a pre-authorisation (R2)] ', '[R2 (failed; its message had a NULL)] ');
  end if;
  update public.client_attendance
     set check_out = check_in + interval '59 minutes', check_out_lat = -33.790, check_out_lng = 150.990, worked_hours = 0.98
   where shift_id = s_r2 and check_out is null;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  values (v_t, v_patr4, v_e_r4s, s_r2b, ((d4 + 1) + time '19:00') at time zone 'UTC', -33.790, 150.990);
  if (select count(*) from public.client_shifts where id = s_r2b and authorization_status = 'authorized'
        and coordinator_authorized_at is not null and provider_authorized_at is not null) is distinct from 1::bigint then
    fails := fails || coalesce('[R2 the worker''s own check-in (WorkerPortal) undid a pre-authorisation (R2b)] ', '[R2 (failed; its message had a NULL)] ');
  end if;
  update public.client_attendance
     set check_out = check_in + interval '105 minutes', check_out_lat = -33.790, check_out_lng = 150.990, worked_hours = 1.75
   where shift_id = s_r2b and check_out is null;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  values (v_t, v_patr4, v_e_r4s, s_r3, ((d4 + 2) + time '19:00') at time zone 'UTC', -33.790, 150.990);
  if (select count(*) from public.client_shifts where id = s_r3 and authorization_status = 'authorized'
        and coordinator_authorized_at is not null and provider_authorized_at is not null) is distinct from 1::bigint
     or (select count(*) from public.client_attendance where shift_id = s_r3 and check_out is null) is distinct from 1::bigint then
    fails := fails || coalesce('[R2 the worker''s own check-in (WorkerPortal) undid a pre-authorisation (R3)] ', '[R2 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_su();
  -- R3: one of the two signers (mgr) closes his open row on the 2 h visit through RLS at 2.5 h ($250)
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set check_out = check_in + interval '150 minutes', worked_hours = 2.5
   where shift_id = s_r3 and check_out is null;
  perform pg_temp.tl_su();
  if pg_temp.tl_legs(s_r2) is distinct from 'pending|false|false'
     or (select count(*) from public.audit_logs where entity_id = s_r2 and action = 'shift_authorization_reset' and user_id = v_wk
           and new_data->'changed' = '["attendance"]'::jsonb) is distinct from 1::bigint then
    fails := fails || coalesce('[R2 the worker''s own check-out of a 30-minute visit at 59 minutes kept the $50 sign-offs: ' || pg_temp.tl_legs(s_r2) || '] ', '[R2 (failed; its message had a NULL)] ');
  end if;
  if pg_temp.tl_legs(s_r2b) is distinct from 'authorized|true|true' or pg_temp.tl_resets(s_r2b, 'attendance') is distinct from 0 then
    fails := fails || coalesce('[R2b the worker''s early check-out (WorkerPortal) undid a pre-authorisation: ' || pg_temp.tl_legs(s_r2b) || '] ', '[R2b (failed; its message had a NULL)] ');
  end if;
  if pg_temp.tl_legs(s_r3) is distinct from 'pending|false|false'
     or (select count(*) from public.audit_logs where entity_id = s_r3 and action = 'shift_authorization_reset' and user_id = v_mgr
           and new_data->'changed' = '["attendance"]'::jsonb and old_data->>'coordinator_authorized_by' = v_mgr::text) is distinct from 1::bigint then
    fails := fails || coalesce('[R3 a signer closing the worker''s open row at 2.5 h kept the $200 sign-offs: ' || pg_temp.tl_legs(s_r3) || '] ', '[R3 (failed; its message had a NULL)] ');
  end if;
  -- SI4's visit: delivered unsigned, 2 h
  v_att := pg_temp.tl_checkin(s_si4);
  perform pg_temp.tl_checkout(v_att, 2);
  -- all four completed (each claim is staged as a draft on one subcontractor invoice) and submitted by the owner
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_r2, s_r2b, s_r3, s_si4);
  select sc.sub_invoice_id into v_si from public.subcontractor_shift_claims sc where sc.shift_id = s_r2;
  select id into c_r2 from public.subcontractor_shift_claims where shift_id = s_r2;
  select id into c_r2b from public.subcontractor_shift_claims where shift_id = s_r2b;
  select id into c_r3 from public.subcontractor_shift_claims where shift_id = s_r3;
  select id into c_si4 from public.subcontractor_shift_claims where shift_id = s_si4;
  if v_si is null or c_r2b is null or c_r3 is null or c_si4 is null
     or exists (select 1 from public.subcontractor_shift_claims sc where sc.sub_invoice_id = v_si and sc.shift_id not in (s_r2, s_r2b, s_r3, s_si4))
     or (select count(distinct sc.sub_invoice_id) from public.subcontractor_shift_claims sc where sc.shift_id in (s_r2, s_r2b, s_r3, s_si4)) is distinct from 1::bigint then
    fails := fails || coalesce('[R2 fixture: the round-4 space claims are not alone on one subcontractor invoice] ', '[R2 fixture (failed; its message had a NULL)] ');
  else
    perform pg_temp.tl_as(v_own);
    perform public.submit_subcontractor_invoice(v_si);
    perform pg_temp.tl_su();
  end if;
  -- billing them from Invoicing: R2b bills the $175 it took; R2 and R3 wait for two fresh sign-offs
  perform pg_temp.tl_as(v_mgr);
  j := public.bill_selected_shifts(array[s_r2, s_r2b, s_r3]);
  select q.shift_amount::text || '|' || q.coordinator_done || '|' || q.prtcas_done into v_txt
    from public.get_subcontractor_review_claims() q where q.id = c_r2;
  select q.shift_amount::text || '|' || q.coordinator_done || '|' || q.prtcas_done into v_txt2
    from public.get_subcontractor_review_claims() q where q.id = c_r3;
  perform pg_temp.tl_su();
  if (select count(*) from jsonb_array_elements(j->'results') e
       where e->>'shift_id' in (s_r2::text, s_r3::text) and e->>'reason' = 'awaiting_claim_review' and e->>'billed' = 'false') is distinct from 2::bigint
     or exists (select 1 from public.invoice_line_items where shift_id in (s_r2, s_r3))
     or exists (select 1 from public.provider_remittances where shift_id in (s_r2, s_r3))
     or (select count(*) from public.client_shifts where id in (s_r2, s_r3) and coalesce(subcontractor_liability, false)) is distinct from 0::bigint
     or v_txt is distinct from '98.00|false|false' or v_txt2 is distinct from '250.00|false|false' then
    fails := fails || coalesce('[R2/R3 a visit whose sign-offs were cleared was billed, or the list does not show the new amount: ' || coalesce(j::text, '-') || ' / ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || '] ', '[R2 (failed; its message had a NULL)] ');
  end if;
  if (select status from public.subcontractor_shift_claims where id = c_r2b) is distinct from 'authorized'
     or (select round(sum(li.quantity * li.unit_price), 2) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_r2b and i.deleted_at is null) is distinct from 175.00 then
    fails := fails || coalesce('[R2b the pre-authorised visit checked out early did not bill the $175 it took: ' || coalesce(j::text, '-') || '] ', '[R2b (failed; its message had a NULL)] ');
  end if;
  -- two fresh sign-offs on the claims list (mgr, then the PRTCAS operator) bill $98 and $250, once each
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_r2, null); j2 := pg_temp.tl_sign(c_r3, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_r2, null); j2 := pg_temp.tl_sign(c_r3, null);
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or j2->>'status' is distinct from 'authorized'
     or (select round(sum(li.quantity * li.unit_price), 2) || '|' || count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_r2 and i.deleted_at is null) is distinct from '98.00|1'
     or (select round(sum(li.quantity * li.unit_price), 2) || '|' || count(*) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_r3 and i.deleted_at is null) is distinct from '250.00|1'
     or (select string_agg(pr.gross_amount::text, ',' order by pr.gross_amount) from public.provider_remittances pr
          where pr.shift_id in (s_r2, s_r3) and pr.status <> 'superseded') is distinct from '98.00,250.00' then
    fails := fails || coalesce('[R2/R3 two fresh sign-offs did not bill the $98 and the $250 once: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[R2 (failed; its message had a NULL)] ');
  end if;

  -- ---- SI4: D9 a legacy per-shift invoice row (written by server code) still stops the claim review rejecting a space
  --      claim: the visit is already billed on that invoice
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'TL-LEG4-' || left(s_si4::text, 8), 'draft', 0, 0, 0, 'client_shift', s_si4) returning id into v_inv8;
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''reject'', null, null, null, ''tl round 4'')', c_si4));
  perform pg_temp.tl_su();
  if v_txt is distinct from '23514 The visit is already billed on invoice TL-LEG4-' || left(s_si4::text, 8) || ': correct it through the invoice, not the claim.'
     or (select status from public.subcontractor_shift_claims where id = c_si4) is distinct from 'pending_review'
     or (select coalesce(authorization_status, 'pending') from public.client_shifts where id = s_si4) is distinct from 'pending' then
    fails := fails || coalesce('[SI4 a space claim whose visit has a per-shift invoice row was rejected: ' || coalesce(v_txt, '-') || '] ', '[SI4 (failed; its message had a NULL)] ');
  end if;

  -- ---- SI2: D9 the same row still stops bill_completed_shift billing an (in-house) visit again ----------------------
  s_si2 := pg_temp.tl_visit(v_t, v_patr4, v_plan, v_e_in, null, d4 + 4, '19:00', '21:00', v_item, null);
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'TL-LEG4-' || left(s_si2::text, 8), 'draft', 0, 0, 0, 'client_shift', s_si2) returning id into v_inv8;
  j := public.bill_completed_shift(s_si2, null);
  if not coalesce((j->>'billed')::boolean, false) or not coalesce((j->>'existing')::boolean, false)
     or j->>'invoice_id' is distinct from v_inv8::text
     or exists (select 1 from public.invoice_line_items where shift_id = s_si2) then
    fails := fails || coalesce('[SI2 a visit with a per-shift invoice row was billed again: ' || coalesce(j::text, '-') || '] ', '[SI2 (failed; its message had a NULL)] ');
  end if;

  -- ---- R4: D7 (verifier F2 / CA11) cumulative: P1 shifts of PatR4 signed before delivery ($200) ---------------------
  s_r4a := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 11, '19:00', '21:00', v_item);
  s_r4b := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 12, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r4a, 'coordinator'); j2 := pg_temp.tl_leg(s_r4b, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r4a, 'provider'); j2 := pg_temp.tl_leg(s_r4b, 'provider');
  perform pg_temp.tl_su();
  -- a 1.2 h check-out keeps them, so does a second check-in; its 1.0 h check-out (2.2 h in all, $220) clears them
  v_att := pg_temp.tl_checkin(s_r4a);
  perform pg_temp.tl_checkout(v_att, 1.2);
  v_att2 := pg_temp.tl_checkin(s_r4a, interval '80 minutes');
  v_txt := pg_temp.tl_legs(s_r4a);
  perform pg_temp.tl_checkout(v_att2, 1.0);
  if j->>'status' is distinct from 'authorized' or v_txt is distinct from 'authorized|true|true'
     or pg_temp.tl_legs(s_r4a) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r4a, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[R4 two check-outs within the $200 each but $220 together kept the sign-offs: ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_r4a) || '] ', '[R4 (failed; its message had a NULL)] ');
  end if;
  -- R4b: what they cover is fixed when they are given: a 1.5 h check-out and a shift edit leave it at $200, so a raise
  -- back to 2 h keeps them and 2.01 h clears them (any raise, however small: $201 against the $200 signed)
  v_att := pg_temp.tl_checkin(s_r4b);
  perform pg_temp.tl_checkout(v_att, 1.5);
  update public.client_shifts set notes = 'tl round 4 note' where id = s_r4b;
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.0 where id = v_att;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_r4b) || '|' || coalesce(pg_temp.tl_covers(s_r4b), '-');
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.01 where id = v_att;
  perform pg_temp.tl_su();
  if j2->>'status' is distinct from 'authorized' or v_txt is distinct from 'authorized|true|true|' || pg_temp.tl_both('200.00', 'H', v_item)
     or pg_temp.tl_legs(s_r4b) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r4b, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[R4b the cover moved after the sign-offs: ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_r4b) || '] ', '[R4b (failed; its message had a NULL)] ');
  end if;
  -- R4c: no tolerance, however small the raise: P1 shifts of PatR4 priced $1/h and $67.56/h, signed before delivery
  -- ($2.00 and $135.12 shown), each checked out at 2.01 h ($2.01 and $135.80)
  s_r4c1 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 13, '19:00', '21:00', v_item);
  s_r4c2 := pg_temp.tl_shift(v_t, v_patr4, v_plan, v_e_r4p, null, d4 + 14, '19:00', '21:00', v_item);
  update public.client_shifts set unit_price = case id when s_r4c1 then 1.00 else 67.56 end where id in (s_r4c1, s_r4c2);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r4c1, 'coordinator'); j2 := pg_temp.tl_leg(s_r4c2, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r4c1, 'provider'); j2 := pg_temp.tl_leg(s_r4c2, 'provider');
  perform pg_temp.tl_su();
  v_txt := (select string_agg(a.total::text, ',' order by a.total) from public.shift_authorized_amounts a where a.shift_id in (s_r4c1, s_r4c2));
  v_att := pg_temp.tl_checkin(s_r4c1);
  perform pg_temp.tl_checkout(v_att, 2.01);
  v_att2 := pg_temp.tl_checkin(s_r4c2);
  perform pg_temp.tl_checkout(v_att2, 2.01);
  if j->>'status' is distinct from 'authorized' or j2->>'status' is distinct from 'authorized' or v_txt is distinct from '2.00,2.00,135.12,135.12'
     or (select string_agg(b.total::text, ',' order by b.total) from public.client_shifts cs cross join lateral public._shift_billable_amount(cs.id) b
          where cs.id in (s_r4c1, s_r4c2)) is distinct from '2.01,135.80'
     or pg_temp.tl_legs(s_r4c1) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r4c1, 'attendance') is distinct from 1
     or pg_temp.tl_legs(s_r4c2) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r4c2, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[R4c a raise of a cent (or 68 cents) kept the sign-offs: ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_r4c1) || ' / ' || pg_temp.tl_legs(s_r4c2) || '] ', '[R4c (failed; its message had a NULL)] ');
  end if;

  -- ---- RV3: D9 a padded _seen_item is the item it names (btrim): spaces around the new item, or only spaces for "no
  --      item", record the leg in one call. Two mirror claims, alone on a new subcontractor invoice (E3 submitted the last)
  ms_rv3a := pg_temp.tl_visit(v_t1, v_m_pat, null, v_emp_b, null, w2 + 9, '13:00', '15:00', v_item, null);
  ms_rv3b := pg_temp.tl_visit(v_t1, v_m_patself, null, v_emp_b, null, w2 + 9, '15:30', '17:30', v_item, 'Garden maintenance');
  select id, sub_invoice_id into mc_rv3a, v_si from public.subcontractor_shift_claims where shift_id = ms_rv3a;
  select id into mc_rv3b from public.subcontractor_shift_claims where shift_id = ms_rv3b;
  if mc_rv3b is null or v_si is null
     or exists (select 1 from public.subcontractor_shift_claims sc where sc.sub_invoice_id = v_si and sc.id not in (mc_rv3a, mc_rv3b))
     or (select sub_invoice_id from public.subcontractor_shift_claims where id = mc_rv3b) is distinct from v_si then
    fails := fails || coalesce('[RV3 fixture: the two mirror claims are not alone on one subcontractor invoice] ', '[RV3 fixture (failed; its message had a NULL)] ');
  else
    perform pg_temp.tl_as(v_t1adm);
    perform public.submit_subcontractor_invoice(v_si);
    perform pg_temp.tl_su();
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(mc_rv3a, 200); j2 := pg_temp.tl_sign(mc_rv3b, 200);
  perform pg_temp.tl_su();
  update public.client_shifts set ndis_support_item_number = v_item2 where id = ms_rv3a;
  update public.client_shifts set ndis_support_item_number = null where id = ms_rv3b;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign_seen(mc_rv3a, 200, '  ' || v_item2 || ' ');
  j2 := pg_temp.tl_sign_seen(mc_rv3b, 200, '   ');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'leg_recorded' or (j->>'item_reset')::boolean is distinct from true
     or j->>'approved_item' is distinct from v_item2 or j->>'leg' is distinct from 'prtcas'
     or j2->>'status' is distinct from 'leg_recorded' or (j2->>'item_reset')::boolean is distinct from true
     or j2->>'approved_item' is not null or j2->>'leg' is distinct from 'prtcas'
     or (select approved_item from public.subcontractor_shift_claims where id = mc_rv3a) is distinct from v_item2 then
    fails := fails || coalesce('[RV3 a padded _seen_item was not taken as the item it names: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[RV3 (failed; its message had a NULL)] ');
  end if;

  -- =================================================================================================================
  -- Review round 5 (verifier F1..F5, O1; decisions D11..D14). PatR5 has her own plan; each of her visits is on a day of
  -- its own (d5 + n), so nobody is double-booked, and Y1 is billed first, so the draft deleted holds only its line.
  -- =================================================================================================================
  -- PatR4's month (the PAPL row of v_item is current there, so a visit bills by the hour); PatR5 and her workers are
  -- her own, so sharing the days double-books nobody and puts nothing on another participant's weekly draft
  d5 := d4;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Round5', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patr5;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patr5, 'ndis', 'ndis', 'active', d5 - 30, current_date + 300, 100000) returning id into v_plan5;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan5, v_patr5, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', d5 - 30, 'regression fixture (round 5)');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_patr5, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_ent_prov, v_patr5, 'active');
  insert into ndis.providers (entity_name) values ('TL Round5 Subcontractor P5B') returning id into v_prov5b;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'TL Round5 P1 Worker', true, v_prov1)
    returning id into v_e_r5a;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'TL Round5 P5B Worker', true, v_prov5b)
    returning id into v_e_r5p2;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'TL Round5 In-house Worker', true)
    returning id into v_e_r5in;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'TL Round5 In-house Worker 2', true)
    returning id into v_e_r5in2;
  insert into public.employees (tenant_id, full_name, is_active, provider_id, subcontractor_entity_id)
  values (v_t, 'TL Round5 Space Worker', true, v_ent_prov, v_ent) returning id into v_e_r5s;
  perform pg_temp.tl_clear_platform_workers();
  if v_patr5 is null or v_plan5 is null or v_prov5b is null or v_e_r5a is null or v_e_r5p2 is null or v_e_r5in is null
     or v_e_r5in2 is null or v_e_r5s is null then
    fails := fails || coalesce('[Y fixture: the round-5 participant or workers] ', '[Y fixture (failed; its message had a NULL)] ');
  end if;

  -- ---- Y1: D11 (verifier F1) raised while invoiced, the draft deleted, then the hourly sweeper -----------------------
  s_y1 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_y1, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_y1, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_y1);
  perform pg_temp.tl_checkout(v_att, 2);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_y1;
  j2 := public.bill_completed_shift(s_y1, null);
  select l.invoice_id into v_inv9 from public.invoice_shift_links l where l.shift_id = s_y1 and l.released_at is null;
  if j->>'status' is distinct from 'authorized' or (j2->>'total')::numeric is distinct from 200.00 or v_inv9 is null
     or pg_temp.tl_legs(s_y1) is distinct from 'authorized|true|true'
     or (select count(*) from public.invoice_shift_links l where l.invoice_id = v_inv9) is distinct from 1::bigint then
    fails := fails || coalesce('[Y1 fixture: the pre-authorised visit alone on its draft at $200: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[Y1 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.4 where shift_id = s_y1;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_y1) || '|' || coalesce(pg_temp.tl_covers(s_y1), '-')
           || '|' || coalesce((select b.total::text from public._shift_billable_amount(s_y1) b), '-');
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv9;
  perform pg_temp.tl_su();
  if v_txt is distinct from 'authorized|true|true|' || pg_temp.tl_both('200.00', 'H', v_item) || '|240.00'
     or pg_temp.tl_legs(s_y1) is distinct from 'pending|false|false'
     or (select count(*) from public.audit_logs where entity_id = s_y1 and action = 'shift_authorization_reset' and user_id = v_mgr
           and new_data->'changed' = '["invoice_removed"]'::jsonb and old_data->>'authorization_status' = 'authorized') is distinct from 1::bigint
     or (select m.changed || '|' || (m.reset_by is not distinct from v_mgr)::text from public.shift_awaiting_reauthorisation m
          where m.shift_id = s_y1) is distinct from 'invoice_removed|true' then
    fails := fails || coalesce('[Y1 deleting the draft of a visit raised while invoiced kept its $200 sign-offs: ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_y1) || '] ', '[Y1 (failed; its message had a NULL)] ');
  end if;
  j := public.bill_unbilled_completed_shifts(100000);
  if exists (select 1 from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id where li.shift_id = s_y1 and i.deleted_at is null)
     or exists (select 1 from public.invoice_shift_links where shift_id = s_y1 and released_at is null)
     or exists (select 1 from public.provider_remittances where shift_id = s_y1 and status <> 'superseded')
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_y1), true)
     or exists (select 1 from public.shift_alerts where shift_id = s_y1 and alert_type = 'unauthorized_subcontractor')
     or exists (select 1 from public.contractor_compliance_faults where shift_id = s_y1) then
    fails := fails || coalesce('[Y1 the hourly sweeper billed the raised visit on its old sign-offs, or held the subcontractor liable: ' || coalesce(j::text, '-') || '] ', '[Y1 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_y1, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_y1, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or (j->'billing'->>'total')::numeric is distinct from 240.00
     or (select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) from public.invoice_line_items li
          join public.invoices i on i.id = li.invoice_id where li.shift_id = s_y1 and i.deleted_at is null) is distinct from '1|240.00'
     or (select count(*) || '|' || sum(pr.gross_amount) from public.provider_remittances pr where pr.shift_id = s_y1 and pr.status <> 'superseded')
          is distinct from '1|240.00'
     or pg_temp.tl_covers(s_y1) is distinct from pg_temp.tl_both('240.00', 'H', v_item)
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_y1) then
    fails := fails || coalesce('[Y1 two fresh sign-offs shown $240 did not bill $240 once: ' || coalesce(j::text, '-') || '] ', '[Y1 (failed; its message had a NULL)] ');
  end if;

  -- ---- Y2: D11 raised while invoiced, the line removed, then bill_selected_shifts ----------------------------------
  s_y2 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 1, '19:00', '21:00', v_item);
  -- ---- Y3: D11 a 3 h check-out held at the roster, the overrun approved after billing, the line removed ------------
  s_y3 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 2, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_y2, 'coordinator'); j2 := pg_temp.tl_leg(s_y3, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_y2, 'provider'); j2 := pg_temp.tl_leg(s_y3, 'provider');
  perform pg_temp.tl_su();
  v_att := pg_temp.tl_checkin(s_y2);
  perform pg_temp.tl_checkout(v_att, 2);
  v_att2 := pg_temp.tl_checkin(s_y3);
  perform pg_temp.tl_checkout(v_att2, 3);
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_y2, s_y3);
  j := public.bill_completed_shift(s_y2, null);
  j2 := public.bill_completed_shift(s_y3, null);
  select l.line_item_id into v_line2 from public.invoice_shift_links l where l.shift_id = s_y2 and l.released_at is null;
  select l.line_item_id into v_line3 from public.invoice_shift_links l where l.shift_id = s_y3 and l.released_at is null;
  if (j->>'total')::numeric is distinct from 200.00 or (j2->>'total')::numeric is distinct from 200.00
     or v_line2 is null or v_line3 is null
     or (select worked_hours = 2 and recorded_hours = 3 from public.client_attendance where id = v_att2) is not true
     or pg_temp.tl_legs(s_y2) is distinct from 'authorized|true|true' or pg_temp.tl_legs(s_y3) is distinct from 'authorized|true|true' then
    fails := fails || coalesce('[Y2/Y3 fixture: the pre-authorised visits billed at $200: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[Y2 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.4 where shift_id = s_y2;
  begin
    j := public.approve_hours_overrun(s_y3, 3, 'tl round 5 approved after billing');
  exception when others then fails := fails || coalesce('[Y3 fixture: the overrun approval was refused: ' || sqlerrm || '] ', '[Y3 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_y2) || '|' || coalesce((select b.total::text from public._shift_billable_amount(s_y2) b), '-') || '|'
           || pg_temp.tl_legs(s_y3) || '|' || coalesce((select b.total::text from public._shift_billable_amount(s_y3) b), '-');
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.remove_weekly_invoice_line(v_line2, 'tl round 5 dispute correction');
    perform public.remove_weekly_invoice_line(v_line3, 'tl round 5 dispute correction');
  exception when others then fails := fails || coalesce('[Y2/Y3 fixture: a line could not be removed: ' || sqlerrm || '] ', '[Y2 (failed; its message had a NULL)] '); end;
  j := public.bill_selected_shifts(array[s_y2]);
  j2 := public.bill_selected_shifts(array[s_y3]);
  perform pg_temp.tl_su();
  if v_txt is distinct from 'authorized|true|true|240.00|authorized|true|true|300.00'
     or j is distinct from jsonb_build_object('billed', 0, 'not_billed', 1, 'results',
                                              jsonb_build_array(jsonb_build_object('shift_id', s_y2, 'billed', false, 'reason', 'awaiting_reauthorisation')))
     or j2 is distinct from jsonb_build_object('billed', 0, 'not_billed', 1, 'results',
                                               jsonb_build_array(jsonb_build_object('shift_id', s_y3, 'billed', false, 'reason', 'awaiting_reauthorisation')))
     or pg_temp.tl_legs(s_y2) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_y2, 'invoice_removed') is distinct from 1
     or pg_temp.tl_legs(s_y3) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_y3, 'invoice_removed') is distinct from 1
     or (select count(*) from public.shift_awaiting_reauthorisation where shift_id in (s_y2, s_y3) and changed = 'invoice_removed') is distinct from 2::bigint
     or exists (select 1 from public.invoice_shift_links where shift_id in (s_y2, s_y3) and released_at is null)
     or exists (select 1 from public.provider_remittances where shift_id in (s_y2, s_y3) and status <> 'superseded')
     or (select count(*) from public.client_shifts where id in (s_y2, s_y3) and coalesce(subcontractor_liability, true)) is distinct from 0::bigint then
    fails := fails || coalesce('[Y2/Y3 a visit raised (or its overrun approved) while invoiced was billed again on its old sign-offs: ' || coalesce(v_txt, '-') || ' / ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[Y2 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_y2, 'coordinator'); j2 := pg_temp.tl_leg(s_y3, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_y2, 'provider'); j2 := pg_temp.tl_leg(s_y3, 'provider');
  perform pg_temp.tl_su();
  if (j->'billing'->>'total')::numeric is distinct from 240.00 or (j2->'billing'->>'total')::numeric is distinct from 300.00
     or (select string_agg(x.v, ',' order by x.v) from (
           select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) as v from public.invoice_line_items li
             join public.invoices i on i.id = li.invoice_id where li.shift_id in (s_y2, s_y3) and i.deleted_at is null group by li.shift_id) x)
          is distinct from '1|240.00,1|300.00'
     or (select string_agg(pr.gross_amount::text, ',' order by pr.gross_amount) from public.provider_remittances pr
          where pr.shift_id in (s_y2, s_y3) and pr.status <> 'superseded') is distinct from '240.00,300.00' then
    fails := fails || coalesce('[Y2/Y3 two fresh sign-offs did not bill $240 and $300 once: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[Y2 (failed; its message had a NULL)] ');
  end if;

  -- ---- Y4..Y9, YSP: D11 the check at the money point itself. Delivered 2 h ($200) and completed; what the sign-offs
  --      cover is then lowered as postgres (a change no trigger saw), and billing runs
  s_y4 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 3, '19:00', '21:00', v_item);
  s_y5 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 4, '19:00', '21:00', v_item);
  s_y6 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 5, '19:00', '21:00', v_item);
  s_y8 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5in, null, d5 + 6, '19:00', '21:00', v_item);
  s_y9 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 7, '19:00', '21:00', v_item);
  s_ysp := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5s, v_ent, d5 + 8, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_y4, 'coordinator'); j := pg_temp.tl_leg(s_y5, 'coordinator'); j := pg_temp.tl_leg(s_y6, 'coordinator');
  j := pg_temp.tl_leg(s_y8, 'coordinator'); j := pg_temp.tl_leg(s_y9, 'coordinator'); j := pg_temp.tl_leg(s_ysp, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_y4, 'provider'); j := pg_temp.tl_leg(s_y5, 'provider'); j := pg_temp.tl_leg(s_y6, 'provider');
  j := pg_temp.tl_leg(s_y8, 'provider'); j := pg_temp.tl_leg(s_ysp, 'provider');
  perform pg_temp.tl_su();
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  select v_t, v_patr5, cs.employee_id, cs.id, (cs.shift_date + time '19:00') at time zone 'UTC', (cs.shift_date + time '21:00') at time zone 'UTC', 2,
         -33.790, 150.990
    from public.client_shifts cs where cs.id in (s_y4, s_y5, s_y6, s_y8, s_y9, s_ysp);
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_y4, s_y5, s_y6, s_y8, s_y9, s_ysp);
  if (select count(*) from public.client_shifts where id in (s_y4, s_y5, s_y6, s_y8, s_ysp) and authorization_status = 'authorized') is distinct from 5::bigint
     or pg_temp.tl_legs(s_y9) is distinct from 'pending|true|false'
     or (select count(*) from public.shift_authorized_amounts where shift_id in (s_y4, s_y5, s_y6, s_y8, s_y9, s_ysp)
           and total = 200.00 and unit = 'H') is distinct from 11::bigint
     or (select status from public.subcontractor_shift_claims where shift_id = s_ysp) is distinct from 'draft' then
    fails := fails || coalesce('[Y4 fixture: the signed, delivered visits (and the staged draft claim)] ', '[Y4 (failed; its message had a NULL)] ');
  end if;
  update public.shift_authorized_amounts set total = 150.00 where shift_id in (s_y4, s_y8, s_y9, s_ysp);
  update public.shift_authorized_amounts set unit = 'E' where shift_id = s_y5;
  delete from public.shift_authorized_amounts where shift_id = s_y6;
  j := public.bill_completed_shift(s_y4, null);
  j3 := public.bill_completed_shift(s_ysp, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := public.bill_selected_shifts(array[s_y5, s_y6, s_y8, s_y9]);
  perform pg_temp.tl_su();
  if j is distinct from '{"billed": false, "reason": "awaiting_reauthorisation"}'::jsonb
     or pg_temp.tl_legs(s_y4) is distinct from 'pending|false|false'
     or (select count(*) from public.audit_logs where entity_id = s_y4 and action = 'shift_authorization_reset' and user_id is null
           and new_data->'changed' = '["amount_at_billing"]'::jsonb and old_data->>'authorization_status' = 'authorized') is distinct from 1::bigint
     or (select m.changed || '|' || (m.reset_by is null)::text from public.shift_awaiting_reauthorisation m where m.shift_id = s_y4)
          is distinct from 'amount_at_billing|true'
     or exists (select 1 from public.invoice_line_items where shift_id = s_y4) or exists (select 1 from public.provider_remittances where shift_id = s_y4)
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_y4), true)
     or exists (select 1 from public.shift_alerts where shift_id = s_y4 and alert_type = 'unauthorized_subcontractor')
     or exists (select 1 from public.contractor_compliance_faults where shift_id = s_y4)
     or exists (select 1 from public.audit_logs where entity_id = s_y4 and action = 'subcontractor_liability_unauthorized') then
    fails := fails || coalesce('[Y4 billing above what the sign-offs covered was not stopped at the money point: ' || coalesce(j::text, '-') || ' / ' || pg_temp.tl_legs(s_y4) || '] ', '[Y4 (failed; its message had a NULL)] ');
  end if;
  if (select count(*) from jsonb_array_elements(j2->'results') e
       where e in (jsonb_build_object('shift_id', s_y5, 'billed', false, 'reason', 'awaiting_reauthorisation'),
                   jsonb_build_object('shift_id', s_y6, 'billed', false, 'reason', 'awaiting_reauthorisation'))) is distinct from 2::bigint
     or pg_temp.tl_legs(s_y5) is distinct from 'pending|false|false' or pg_temp.tl_legs(s_y6) is distinct from 'pending|false|false'
     or (select count(*) from public.shift_awaiting_reauthorisation where shift_id in (s_y5, s_y6) and changed = 'amount_at_billing'
           and reset_by = v_mgr) is distinct from 2::bigint
     or (select count(*) from public.audit_logs where entity_id in (s_y5, s_y6) and action = 'shift_authorization_reset' and user_id = v_mgr
           and new_data->'changed' = '["amount_at_billing"]'::jsonb) is distinct from 2::bigint
     or exists (select 1 from public.invoice_line_items where shift_id in (s_y5, s_y6))
     or (select count(*) from public.client_shifts where id in (s_y5, s_y6) and coalesce(subcontractor_liability, true)) is distinct from 0::bigint then
    fails := fails || coalesce('[Y5/Y6 another unit, or no record of what the sign-offs covered, was billed on them: ' || coalesce(j2::text, '-') || '] ', '[Y5 (failed; its message had a NULL)] ');
  end if;
  select e into j from jsonb_array_elements(j2->'results') e where e->>'shift_id' = s_y8::text;
  if not coalesce((j->>'billed')::boolean, false) or (j->>'total')::numeric is distinct from 200.00
     or pg_temp.tl_legs(s_y8) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_y8, 'amount_at_billing') is distinct from 1 then
    fails := fails || coalesce('[Y8 an in-house shift billed above its sign-offs did not lose them, or was not billed: ' || coalesce(j::text, '-') || ' / ' || pg_temp.tl_legs(s_y8) || '] ', '[Y8 (failed; its message had a NULL)] ');
  end if;
  select e into j from jsonb_array_elements(j2->'results') e where e->>'shift_id' = s_y9::text;
  if j->>'reason' is distinct from 'unauthorized_subcontractor' or coalesce((j->>'billed')::boolean, true)
     or pg_temp.tl_legs(s_y9) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_y9, 'amount_at_billing') is distinct from 1
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_y9)
     or not coalesce((select subcontractor_liability from public.client_shifts where id = s_y9), false) then
    fails := fails || coalesce('[Y9 a shift holding one leg, billed above it, is not an unauthorised delivery with the leg cleared: ' || coalesce(j::text, '-') || '] ', '[Y9 (failed; its message had a NULL)] ');
  end if;
  if j3 is distinct from '{"billed": false, "reason": "awaiting_claim_review"}'::jsonb
     or pg_temp.tl_legs(s_ysp) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_ysp, 'amount_at_billing') is distinct from 1
     or exists (select 1 from public.invoice_line_items where shift_id = s_ysp) then
    fails := fails || coalesce('[YSP a staged space visit billed above its sign-offs did not lose them and wait for its claim review: ' || coalesce(j3::text, '-') || '] ', '[YSP (failed; its message had a NULL)] ');
  end if;
  -- RV5: D12 the claim review passes authorize_shift the visit's amount itself, 0 when it has no price: a space claim
  -- on a visit with no price is still signed (a leg) and rejected from the claims list
  s_ysp2 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5s, v_ent, d5 + 23, '19:00', '21:00', v_item);
  update public.client_shifts set unit_price = null where id = s_ysp2;
  v_att := pg_temp.tl_checkin(s_ysp2);
  perform pg_temp.tl_checkout(v_att, 2);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_ysp2;
  select id, sub_invoice_id into c_ysp2, v_si from public.subcontractor_shift_claims where shift_id = s_ysp2;
  perform pg_temp.tl_as(v_own);
  begin
    perform public.submit_subcontractor_invoice(v_si);
  exception when others then fails := fails || coalesce('[RV5 fixture: the subcontractor could not submit the visit: ' || sqlerrm || '] ', '[RV5 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_ysp2, null);
  perform pg_temp.tl_as(v_adm);
  begin
    j2 := public.review_subcontractor_claim(c_ysp2, 'reject', null, null, null, 'tl round 5 no price');
  exception when others then j2 := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'leg_recorded' or j->>'leg' is distinct from 'coordinator'
     or j2->>'status' is distinct from 'rejected'
     or (select coalesce(authorization_status, 'pending') from public.client_shifts where id = s_ysp2) is distinct from 'rejected'
     or (select string_agg(l.action || ':' || coalesce(l.new_data->>'seen_total', '-'), ',' order by l.action) from public.audit_logs l
          where l.entity_id = s_ysp2 and l.action in ('shift_authorization_leg', 'shift_authorization_rejected'))
        is distinct from 'shift_authorization_leg:0,shift_authorization_rejected:0' then
    fails := fails || coalesce('[RV5 a space claim on a visit with no price could not be signed and rejected from the claims list: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[RV5 (failed; its message had a NULL)] ');
  end if;

  -- ---- Y10 / Y11: D11 a release checks every shift that holds a leg: an in-house shift raised while invoiced, and a
  --      P1 visit lowered while invoiced, each billed at $200 and then taken off the invoice
  s_y10 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5in2, null, d5 + 9, '19:00', '21:00', v_item);
  s_y11 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 10, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_y10, 'coordinator'); j := pg_temp.tl_leg(s_y11, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_y10, 'provider'); j := pg_temp.tl_leg(s_y11, 'provider');
  perform pg_temp.tl_su();
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  select v_t, v_patr5, cs.employee_id, cs.id, (cs.shift_date + time '19:00') at time zone 'UTC', (cs.shift_date + time '21:00') at time zone 'UTC', 2,
         -33.790, 150.990
    from public.client_shifts cs where cs.id in (s_y10, s_y11);
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_y10, s_y11);
  j := public.bill_completed_shift(s_y10, null);
  j2 := public.bill_completed_shift(s_y11, null);
  select l.line_item_id into v_line2 from public.invoice_shift_links l where l.shift_id = s_y10 and l.released_at is null;
  select l.line_item_id into v_line3 from public.invoice_shift_links l where l.shift_id = s_y11 and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.4 where shift_id = s_y10;
  update public.client_attendance set worked_hours = 1.5 where shift_id = s_y11;
  begin
    perform public.remove_weekly_invoice_line(v_line2, 'tl round 5 correction');
    perform public.remove_weekly_invoice_line(v_line3, 'tl round 5 correction');
  exception when others then fails := fails || coalesce('[Y10/Y11 fixture: a line could not be removed: ' || sqlerrm || '] ', '[Y10 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_y10) || '|' || pg_temp.tl_resets(s_y10, 'invoice_removed') || '|' || pg_temp.tl_legs(s_y11) || '|'
           || pg_temp.tl_resets(s_y11, 'invoice_removed');
  perform pg_temp.tl_as(v_mgr);
  j3 := public.bill_selected_shifts(array[s_y10, s_y11]);
  perform pg_temp.tl_su();
  if (j->>'total')::numeric is distinct from 200.00 or (j2->>'total')::numeric is distinct from 200.00
     or v_txt is distinct from 'pending|false|false|1|authorized|true|true|0'
     or (j3->>'billed')::int is distinct from 2
     or (select string_agg(x.v, ',' order by x.v) from (
           select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) as v from public.invoice_line_items li
             join public.invoices i on i.id = li.invoice_id where li.shift_id in (s_y10, s_y11) and i.deleted_at is null group by li.shift_id) x)
          is distinct from '1|150.00,1|240.00' then
    fails := fails || coalesce('[Y10/Y11 the release did not check every signed shift (in-house raised: cleared; lowered: kept): ' || coalesce(v_txt, '-') || ' / ' || coalesce(j3::text, '-') || '] ', '[Y10 (failed; its message had a NULL)] ');
  end if;

  -- ---- Q5 / AS1..AS5: D12 the signer is shown what they sign, and the server checks it -------------------------------
  s_q1 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 11, '19:00', '21:00', v_item);
  s_q2 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 12, '19:00', '21:00', v_item);
  s_q3 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 13, '19:00', '21:00', v_item);
  update public.client_shifts set unit_price = null where id = s_q3;
  -- Q4: an item billed per occurrence (a price-guide-only item, unit Each): one unit of $100 for the 2 h roster
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_R5_EACH_ITEM', 'TL round 5 per-occurrence item', 'Each', 100, d5 - 60);
  s_q4 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 24, '19:00', '21:00', 'TL_R5_EACH_ITEM');
  -- Q1: delivered unsigned, checked out 20 minutes late (2.33 h)
  v_att := pg_temp.tl_checkin(s_q1);
  perform pg_temp.tl_checkout(v_att, 2.33);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_q1;
  perform pg_temp.tl_as(v_mgr);
  select q.hours || '|' || q.unit || '|' || coalesce(q.total::text, 'none') into v_txt from public.get_shifts_awaiting_authorization() q where q.shift_id = s_q1;
  select q.hours || '|' || q.unit || '|' || coalesce(q.total::text, 'none') into v_txt2 from public.get_shifts_awaiting_authorization() q where q.shift_id = s_q2;
  select q.hours || '|' || q.unit || '|' || coalesce(q.total::text, 'none') into v_txt3 from public.get_shifts_awaiting_authorization() q where q.shift_id = s_q3;
  select q.hours || '|' || q.unit || '|' || coalesce(q.total::text, 'none') into v_txt4 from public.get_shifts_awaiting_authorization() q where q.shift_id = s_q4;
  perform pg_temp.tl_su();
  if v_txt is distinct from '2.33|H|233.00' or v_txt2 is distinct from '2.00|H|200.00' or v_txt3 is distinct from '2.00|H|none'
     or v_txt4 is distinct from '2.00|E|100.00'
     or pg_get_function_result('public.get_shifts_awaiting_authorization()'::regprocedure) is distinct from
        'TABLE(shift_id uuid, shift_date date, start_time time without time zone, end_time time without time zone, status text, client_name text, employee_name text, provider_name text, authorization_status text, subcontractor_liability boolean, coordinator_done boolean, provider_done boolean, unit_price numeric, hours numeric, unit text, total numeric, support_item_number text, support_item_name text)'
     or not has_function_privilege('authenticated', 'public.get_shifts_awaiting_authorization()', 'execute')
     or not has_function_privilege('service_role', 'public.get_shifts_awaiting_authorization()', 'execute')
     or has_function_privilege('anon', 'public.get_shifts_awaiting_authorization()', 'execute') then
    fails := fails || coalesce('[Q5 the Shift authorisations list does not show what the shift bills (hours, unit, total): ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(v_txt3, '-') || ' / ' || coalesce(v_txt4, '-') || '] ', '[Q5 (failed; its message had a NULL)] ');
  end if;
  if (select count(*) from pg_proc where proname = 'authorize_shift' and pronamespace = 'public'::regnamespace) is distinct from 1::bigint
     or (select pg_get_function_identity_arguments(p.oid) from pg_proc p where p.proname = 'authorize_shift' and p.pronamespace = 'public'::regnamespace)
          is distinct from '_shift_id uuid, _role text, _approve boolean, _note text, _seen_total numeric, _seen_item text'
     or not has_function_privilege('authenticated', 'public.authorize_shift(uuid, text, boolean, text, numeric, text)', 'execute')
     or not has_function_privilege('service_role', 'public.authorize_shift(uuid, text, boolean, text, numeric, text)', 'execute')
     or has_function_privilege('anon', 'public.authorize_shift(uuid, text, boolean, text, numeric, text)', 'execute') then
    fails := fails || coalesce('[AS1 authorize_shift is not one function taking the amount and item shown, for authenticated and service_role] ', '[AS1 (failed; its message had a NULL)] ');
  end if;
  -- AS2: the app must send the amount it showed ($233.00), to the cent; a refusal records nothing
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null)', s_q1)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', false, null)', s_q1)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 232.99, %L)', s_q1, pg_temp.tl_seen_item(s_q1))) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 233.01, %L)', s_q1, pg_temp.tl_seen_item(s_q1))) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', false, null, 200, %L)', s_q1, pg_temp.tl_seen_item(s_q1)));
  perform pg_temp.tl_su();
  if v_txt is distinct from '22023 amount_required|22023 amount_required|23514 amount_changed|23514 amount_changed|23514 amount_changed'
     or pg_temp.tl_legs(s_q1) is distinct from 'pending|false|false'
     or exists (select 1 from public.audit_logs where entity_id = s_q1 and action in ('shift_authorization_leg', 'shift_authorization_rejected'))
     or exists (select 1 from public.shift_authorized_amounts where shift_id = s_q1) then
    fails := fails || coalesce('[AS2 a sign-off without the amount shown, or with another amount, was not refused (or recorded something): ' || coalesce(v_txt, '-') || '] ', '[AS2 (failed; its message had a NULL)] ');
  end if;
  -- AS3: the amount shown, to the cent: the leg is recorded for it, and the second sign-off bills it
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 233.004, %L)', s_q1, pg_temp.tl_seen_item(s_q1)));
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.authorize_shift(s_q1, 'provider', true, null, 233.00, pg_temp.tl_seen_item(s_q1));
  exception when others then j := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.tl_su();
  if v_txt is distinct from 'ALLOWED' or j->>'status' is distinct from 'authorized' or (j->'billing'->>'total')::numeric is distinct from 233.00
     or pg_temp.tl_covers(s_q1) is distinct from pg_temp.tl_both('233.00', 'H', pg_temp.tl_seen_item(s_q1))
     or (select string_agg(l.new_data->>'seen_total', ',' order by l.created_at, l.new_data->>'role') from public.audit_logs l
          where l.entity_id = s_q1 and l.action = 'shift_authorization_leg') is distinct from '233.004,233.00'
     or (select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) from public.invoice_line_items li
          join public.invoices i on i.id = li.invoice_id where li.shift_id = s_q1 and i.deleted_at is null) is distinct from '1|233.00' then
    fails := fails || coalesce('[AS3 the amount shown did not record the legs for it and bill it: ' || coalesce(v_txt, '-') || ' / ' || coalesce(j::text, '-') || '] ', '[AS3 (failed; its message had a NULL)] ');
  end if;
  -- AS6: once authorised, a call answers already:true and records nothing (an amount is still required, but a stale
  -- one does not matter: nothing is signed)
  v_n := (select count(*)::int from public.audit_logs where entity_id = s_q1 and action like 'shift_authoriz%');
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null)', s_q1));
  begin
    j := public.authorize_shift(s_q1, 'coordinator', true, null, 233.00, pg_temp.tl_seen_item(s_q1));
    j2 := public.authorize_shift(s_q1, 'coordinator', true, null, 1.00, pg_temp.tl_seen_item(s_q1));
  exception when others then j := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.tl_su();
  if v_txt is distinct from '22023 amount_required'
     or j is distinct from '{"status": "authorized", "already": true}'::jsonb or j2 is distinct from '{"status": "authorized", "already": true}'::jsonb
     or (select count(*)::int from public.audit_logs where entity_id = s_q1 and action like 'shift_authoriz%') is distinct from v_n
     or (select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) from public.invoice_line_items li
          join public.invoices i on i.id = li.invoice_id where li.shift_id = s_q1 and i.deleted_at is null) is distinct from '1|233.00' then
    fails := fails || coalesce('[AS6 a call on an authorised shift recorded something or did not say already: ' || coalesce(v_txt, '-') || ' / ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[AS6 (failed; its message had a NULL)] ');
  end if;
  -- AS4: a service_role session (server code) or a postgres one may leave it out; an amount it sends is checked
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'service_role')::text, true);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null)', s_q2));
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'service_role')::text, true);
  v_txt := v_txt || '|' || pg_temp.tl_try(format('select public.authorize_shift(%L, ''provider'', true, null, 199.99)', s_q2));
  perform set_config('role', 'postgres', true);
  v_txt := v_txt || '|' || pg_temp.tl_try(format('select public.authorize_shift(%L, ''provider'', true, null)', s_q2));
  perform pg_temp.tl_su();
  if v_txt is distinct from 'ALLOWED|23514 amount_changed|ALLOWED' or pg_temp.tl_legs(s_q2) is distinct from 'authorized|true|true'
     or pg_temp.tl_covers(s_q2) is distinct from pg_temp.tl_both('200.00', 'H', pg_temp.tl_seen_item(s_q2)) then
    fails := fails || coalesce('[AS4 a server session was asked for the amount, or its wrong amount was taken: ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_q2) || '] ', '[AS4 (failed; its message had a NULL)] ');
  end if;
  -- AS5: no price yet: the list shows no total, and the app signs it at 0 (it bills nothing)
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 0, %L)', s_q3, pg_temp.tl_seen_item(s_q3)));
  perform pg_temp.tl_su();
  if v_txt is distinct from 'ALLOWED' or pg_temp.tl_legs(s_q3) is distinct from 'pending|true|false' then
    fails := fails || coalesce('[AS5 a shift with no price could not be signed at 0: ' || coalesce(v_txt, '-') || '] ', '[AS5 (failed; its message had a NULL)] ');
  end if;

  -- ---- SC1..SC7: D13 what a reset by an edit of the shift means. P1 visits signed before delivery, delivered 2 h,
  --      completed, not billed yet
  s_sc1 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 14, '19:00', '21:00', v_item);
  s_sc2 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 15, '19:00', '21:00', v_item);
  s_sc3 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 16, '19:00', '21:00', v_item);
  s_sc4 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 17, '19:00', '21:00', v_item);
  s_sc5 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 18, '19:00', '21:00', v_item);
  s_sc6 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 19, '19:00', '21:00', v_item);
  s_sc7 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 20, '19:00', '21:00', v_item);
  s_tl11 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 21, '19:00', '21:00', v_item);
  s_at2 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5a, null, d5 + 22, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_sc1, 'coordinator'); j := pg_temp.tl_leg(s_sc2, 'coordinator'); j := pg_temp.tl_leg(s_sc3, 'coordinator');
  j := pg_temp.tl_leg(s_sc4, 'coordinator'); j := pg_temp.tl_leg(s_sc5, 'coordinator'); j := pg_temp.tl_leg(s_sc6, 'coordinator');
  j := pg_temp.tl_leg(s_sc7, 'coordinator'); j := pg_temp.tl_leg(s_tl11, 'coordinator'); j := pg_temp.tl_leg(s_at2, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_sc1, 'provider'); j := pg_temp.tl_leg(s_sc2, 'provider'); j := pg_temp.tl_leg(s_sc3, 'provider');
  j := pg_temp.tl_leg(s_sc4, 'provider'); j := pg_temp.tl_leg(s_sc5, 'provider'); j := pg_temp.tl_leg(s_sc6, 'provider');
  j := pg_temp.tl_leg(s_tl11, 'provider'); j := pg_temp.tl_leg(s_at2, 'provider');
  perform pg_temp.tl_su();
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  select v_t, v_patr5, cs.employee_id, cs.id, (cs.shift_date + time '19:00') at time zone 'UTC', (cs.shift_date + time '21:00') at time zone 'UTC', 2,
         -33.790, 150.990
    from public.client_shifts cs where cs.id in (s_sc1, s_sc2, s_sc3, s_sc4, s_sc5, s_sc6, s_sc7, s_tl11);
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_sc1, s_sc2, s_sc3, s_sc4, s_sc5, s_sc6, s_sc7, s_tl11);
  if (select count(*) from public.client_shifts where id in (s_sc1, s_sc2, s_sc3, s_sc4, s_sc5, s_sc6, s_tl11, s_at2)
        and authorization_status = 'authorized' and delivered_provider_id is not distinct from case when status = 'completed' then v_prov1 end) is distinct from 8::bigint
     or pg_temp.tl_legs(s_sc7) is distinct from 'pending|true|false' then
    fails := fails || coalesce('[SC fixture: the signed P1 visits] ', '[SC fixture (failed; its message had a NULL)] ');
  end if;
  -- SC1 / SC2 / SC3: staff edit the price, the times, the support item (SC1: a notes edit first changes nothing)
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set notes = 'tl round 5 note' where id = s_sc1;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_sc1) || '|' || (exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_sc1))::text;
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set unit_price = 110 where id = s_sc1;
  update public.client_shifts set end_time = '21:30' where id = s_sc2;
  update public.client_shifts set ndis_support_item_number = v_item2 where id = s_sc3;
  perform pg_temp.tl_su();
  if v_txt is distinct from 'authorized|true|true|false'
     or (select string_agg(m.shift_id::text || ':' || m.changed || ':' || (m.reset_by is not distinct from v_mgr)::text, ',' order by m.changed)
           from public.shift_awaiting_reauthorisation m where m.shift_id in (s_sc1, s_sc2, s_sc3))
        is distinct from s_sc1::text || ':price:true,' || s_sc3::text || ':support item:true,' || s_sc2::text || ':time:true'
     or (select count(*) from public.client_shifts where id in (s_sc1, s_sc2, s_sc3) and authorization_status = 'pending'
           and coordinator_authorized_at is null and provider_authorized_at is null) is distinct from 3::bigint then
    fails := fails || coalesce('[SC1-3 a price, time or item edit of an authorised shift did not mark it awaiting re-authorisation: ' || coalesce(v_txt, '-') || '] ', '[SC1 (failed; its message had a NULL)] ');
  end if;
  j := public.bill_completed_shift(s_sc1, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := public.bill_selected_shifts(array[s_sc2, s_sc3]);
  perform pg_temp.tl_su();
  if j is distinct from '{"billed": false, "reason": "awaiting_reauthorisation"}'::jsonb
     or j2 is distinct from jsonb_build_object('billed', 0, 'not_billed', 2, 'results', jsonb_build_array(
          jsonb_build_object('shift_id', s_sc2, 'billed', false, 'reason', 'awaiting_reauthorisation'),
          jsonb_build_object('shift_id', s_sc3, 'billed', false, 'reason', 'awaiting_reauthorisation')))
       and j2 is distinct from jsonb_build_object('billed', 0, 'not_billed', 2, 'results', jsonb_build_array(
          jsonb_build_object('shift_id', s_sc3, 'billed', false, 'reason', 'awaiting_reauthorisation'),
          jsonb_build_object('shift_id', s_sc2, 'billed', false, 'reason', 'awaiting_reauthorisation')))
     or (select count(*) from public.client_shifts where id in (s_sc1, s_sc2, s_sc3) and coalesce(subcontractor_liability, true)) is distinct from 0::bigint
     or exists (select 1 from public.shift_alerts where shift_id in (s_sc1, s_sc2, s_sc3) and alert_type = 'unauthorized_subcontractor')
     or exists (select 1 from public.contractor_compliance_faults where shift_id in (s_sc1, s_sc2, s_sc3))
     or exists (select 1 from public.audit_logs where entity_id in (s_sc1, s_sc2, s_sc3) and action = 'subcontractor_liability_unauthorized') then
    fails := fails || coalesce('[SC1-3 a shift reset by an edit was billed as an unauthorised delivery: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[SC1 (failed; its message had a NULL)] ');
  end if;
  -- SC1: two fresh sign-offs, shown $220, bill it once
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_sc1, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_sc1, 'provider');
  perform pg_temp.tl_su();
  if (j->'billing'->>'total')::numeric is distinct from 220.00
     or (select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) from public.invoice_line_items li
          join public.invoices i on i.id = li.invoice_id where li.shift_id = s_sc1 and i.deleted_at is null) is distinct from '1|220.00'
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_sc1) then
    fails := fails || coalesce('[SC1 two fresh sign-offs shown $220 did not bill it once: ' || coalesce(j::text, '-') || '] ', '[SC1 (failed; its message had a NULL)] ');
  end if;
  -- SC4: moved to P5B's worker while authorised; SC5: the same after a raise had reset it (marked); SC6: a reset visit
  -- moved to an in-house worker; SC7: a price edit of a shift holding one leg
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.4 where shift_id in (s_sc5, s_sc6);
  perform pg_temp.tl_su();
  v_txt := (select string_agg(m.changed, ',' order by m.shift_id = s_sc6) from public.shift_awaiting_reauthorisation m where m.shift_id in (s_sc5, s_sc6));
  perform pg_temp.tl_as(v_mgr);
  begin
    update public.client_shifts set employee_id = v_e_r5p2 where id in (s_sc4, s_sc5);
    update public.client_shifts set employee_id = v_e_r5in where id = s_sc6;
    update public.client_shifts set unit_price = 110 where id = s_sc7;
  exception when others then fails := fails || coalesce('[SC4-7 fixture: a reassignment or price edit was refused: ' || sqlerrm || '] ', '[SC4 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if v_txt is distinct from 'attendance,attendance'
     or (select count(*) from public.client_shifts where id in (s_sc4, s_sc5) and delivered_provider_id = v_prov5b
           and authorization_status = 'pending' and coordinator_authorized_at is null and provider_authorized_at is null) is distinct from 2::bigint
     or (select count(*) from public.audit_logs where entity_id = s_sc4 and action = 'shift_authorization_reset'
           and new_data->'changed' = '["subcontractor"]'::jsonb) is distinct from 1::bigint
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id in (s_sc4, s_sc5, s_sc7))
     or (select m.changed from public.shift_awaiting_reauthorisation m where m.shift_id = s_sc6) is distinct from 'attendance'
     or (select delivered_provider_id from public.client_shifts where id = s_sc6) is distinct from v_prov1
     or pg_temp.tl_legs(s_sc7) is distinct from 'pending|false|false' then
    fails := fails || coalesce('[SC4-7 the wait for re-authorisation after a change of subcontractor: ' || coalesce(v_txt, '-') || '] ', '[SC4 (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_mgr);
  j := public.bill_selected_shifts(array[s_sc4, s_sc5, s_sc6, s_sc7]);
  perform pg_temp.tl_su();
  if (select count(*) from jsonb_array_elements(j->'results') e
       where e->>'shift_id' in (s_sc4::text, s_sc5::text, s_sc7::text) and e->>'reason' = 'unauthorized_subcontractor' and e->>'billed' = 'false') is distinct from 3::bigint
     or (select count(*) from public.client_shifts where id in (s_sc4, s_sc5, s_sc7) and subcontractor_liability) is distinct from 3::bigint
     or (select string_agg(f.provider_id::text, ',' order by f.provider_id) from public.contractor_compliance_faults f
          where f.shift_id in (s_sc4, s_sc5) and f.fault_type = 'unauthorized_delivery') is distinct from v_prov5b::text || ',' || v_prov5b::text
     or (select count(distinct shift_id) from public.shift_alerts where shift_id in (s_sc4, s_sc5, s_sc7)
           and alert_type = 'unauthorized_subcontractor' and status = 'open') is distinct from 3::bigint then
    fails := fails || coalesce('[SC4/SC5/SC7 a delivery never authorised for its subcontractor was not an unauthorised delivery: ' || coalesce(j::text, '-') || '] ', '[SC4 (failed; its message had a NULL)] ');
  end if;
  if not exists (select 1 from jsonb_array_elements(j->'results') e
                  where e = jsonb_build_object('shift_id', s_sc6, 'billed', false, 'reason', 'awaiting_reauthorisation'))
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_sc6), true)
     or exists (select 1 from public.contractor_compliance_faults where shift_id = s_sc6) then
    fails := fails || coalesce('[SC6 a reset P1 visit moved to an in-house worker stopped waiting for re-authorisation: ' || coalesce(j::text, '-') || '] ', '[SC6 (failed; its message had a NULL)] ');
  end if;
  -- SC8: an in-house shift authorised, then reset by a price edit (it waits), then delivered only by attendance - a
  -- manual timesheet of P1's worker records P1 as who delivered it: P1's delivery was never authorised, so no wait
  s_sc8 := pg_temp.tl_shift(v_t, v_patr5, v_plan5, v_e_r5in2, null, d5 + 25, '19:00', '21:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_sc8, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_sc8, 'provider');
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set unit_price = 110 where id = s_sc8;
  perform pg_temp.tl_su();
  v_txt := coalesce((select m.changed from public.shift_awaiting_reauthorisation m where m.shift_id = s_sc8), 'no wait');
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t, v_patr5, v_e_r5a, s_sc8, ((d5 + 25) + time '19:00') at time zone 'UTC', ((d5 + 25) + time '21:00') at time zone 'UTC', 2, -33.790, 150.990);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_sc8;
  j := public.bill_completed_shift(s_sc8, null);
  if v_txt is distinct from 'price'
     or (select delivered_provider_id from public.client_shifts where id = s_sc8) is distinct from v_prov1
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_sc8)
     or j->>'reason' is distinct from 'unauthorized_subcontractor'
     or not coalesce((select subcontractor_liability from public.client_shifts where id = s_sc8), false) then
    fails := fails || coalesce('[SC8 a delivery recorded by attendance for a subcontractor kept the wait of the in-house sign-offs: ' || coalesce(v_txt, '-') || ' / ' || coalesce(j::text, '-') || '] ', '[SC8 (failed; its message had a NULL)] ');
  end if;

  -- ---- TL11: D14 one fresh leg after a reset leaves the shift awaiting re-authorisation ----------------------------
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.4 where shift_id = s_tl11;
  j := pg_temp.tl_leg(s_tl11, 'coordinator');
  perform pg_temp.tl_su();
  j2 := public.bill_completed_shift(s_tl11, null);
  if j->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_tl11) is distinct from 'pending|true|false'
     or j2 is distinct from '{"billed": false, "reason": "awaiting_reauthorisation"}'::jsonb
     or (select m.changed from public.shift_awaiting_reauthorisation m where m.shift_id = s_tl11) is distinct from 'attendance'
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_tl11), true)
     or exists (select 1 from public.shift_alerts where shift_id = s_tl11 and alert_type = 'unauthorized_subcontractor')
     or exists (select 1 from public.contractor_compliance_faults where shift_id = s_tl11) then
    fails := fails || coalesce('[TL11 one fresh leg after a reset ended the wait for re-authorisation: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[TL11 (failed; its message had a NULL)] ');
  end if;

  -- ---- AT2: D14 hours written on an open row (2.0 h: the cover, kept), then that row closed at 2.4 h --------------------
  v_att := pg_temp.tl_checkin(s_at2);
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.0 where id = v_att;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_at2) || '|' || coalesce((select (check_out is null)::text from public.client_attendance where id = v_att), '-');
  perform pg_temp.tl_checkout(v_att, 2.4);
  if v_txt is distinct from 'authorized|true|true|true'
     or (select worked_hours from public.client_attendance where id = v_att) is distinct from 2.40
     or pg_temp.tl_legs(s_at2) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_at2, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[AT2 closing an open row that already carried the covered hours, at 2.4 h, kept the $200 sign-offs: ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_at2) || '] ', '[AT2 (failed; its message had a NULL)] ');
  end if;

  -- =================================================================================================================
  -- Review round 6 (verifier F1..F5; decisions D17..D20). PatR6 has her own plan; her visits are in the month after
  -- PatR4's (d6 + n, a day each), delivered by e_r6a, a worker of subcontractor P1 (no claims), so her weekly drafts
  -- hold only her visits (IT10's is in a week of its own).
  -- =================================================================================================================
  d6 := d4 + 35;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Round6', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patr6;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patr6, 'ndis', 'ndis', 'active', d6 - 30, current_date + 300, 100000) returning id into v_plan6;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan6, v_patr6, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', d6 - 30, 'regression fixture (round 6)');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_patr6, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'TL Round6 P1 Worker', true, v_prov1)
    returning id into v_e_r6a;
  perform pg_temp.tl_clear_platform_workers();
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_R6_EACH_ITEM', 'TL round 6 per-occurrence item', 'Each', 100, d6 - 60),
         (v_t, 'TL_R6_HOUR_ITEM', 'TL round 6 hourly item', 'Hour', 100, d6 - 60),
         (v_t, 'TL_R6_UNIT_ITEM', 'TL round 6 item whose unit changes (IT14)', 'Hour', 100, d6 - 60);
  s_it1 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6, '07:00', '08:00', v_item);
  s_it2 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 1, '07:00', '09:00', null);
  s_it3 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 2, '07:00', '09:00', '  TL R6 free text ');
  s_it4 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 3, '07:00', '08:30', v_item);
  update public.client_shifts set unit_price = 101.70 where id = s_it4;
  s_it5 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 4, '07:00', '09:00', v_item);
  s_it6 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 5, '07:00', '09:00', v_item);
  s_it7 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 6, '07:00', '09:00', v_item);
  s_it8 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 7, '07:00', '09:00', v_item);
  s_it9 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 8, '07:00', '09:00', v_item);
  s_it12 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 9, '07:00', '09:00', v_item);
  s_it10 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 22, '07:00', '09:00', v_item);
  if v_patr6 is null or v_plan6 is null or v_e_r6a is null or s_it1 is null or s_it10 is null then
    fails := fails || coalesce('[IT fixture: the round-6 participant, worker or visits] ', '[IT fixture (failed; its message had a NULL)] ');
  end if;

  -- ---- IT1: D17 the list shows the support item each visit bills on, and its name --------------------------------------
  -- s_q3: the PAPL item (one leg, still listed); s_q4: a price-guide-only item; s_it2: none; s_it3: free text, padded
  perform pg_temp.tl_as(v_mgr);
  select string_agg(coalesce(q.support_item_number, '-') || '/' || coalesce(q.support_item_name, '-'), ',' order by q.shift_date)
    into v_txt from public.get_shifts_awaiting_authorization() q where q.shift_id in (s_q3, s_q4, s_it2, s_it3);
  perform pg_temp.tl_su();
  if v_txt is distinct from '01_011_0107_1_1/Assistance With Self-Care Activities - Standard - Weekday Daytime,'
                            || 'TL_R5_EACH_ITEM/TL round 5 per-occurrence item,-/-,TL R6 free text/-' then
    fails := fails || coalesce('[IT1 the Shift authorisations list does not show the support item each visit bills on: ' || coalesce(v_txt, '-') || '] ', '[IT1 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT2: D17 a client caller must say which item it was shown -------------------------------------------------------
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 100)', s_it1)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', false, null, 100)', s_it1)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, null, %L)', s_it1, v_item)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null)', s_it1)) || '|'
           -- an authorised shift too, as for the amount (AS6)
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200)', s_q2));
  perform pg_temp.tl_su();
  if v_txt is distinct from '22023 item_required|22023 item_required|22023 amount_required|22023 amount_required|22023 item_required'
     or pg_temp.tl_legs(s_it1) is distinct from 'pending|false|false'
     or exists (select 1 from public.audit_logs where entity_id = s_it1 and action in ('shift_authorization_leg', 'shift_authorization_rejected'))
     or exists (select 1 from public.shift_authorized_amounts where shift_id = s_it1) then
    fails := fails || coalesce('[IT2 a sign-off without the item shown was not refused (or recorded something): ' || coalesce(v_txt, '-') || '] ', '[IT2 (failed; its message had a NULL)] ');
  end if;
  -- a service_role session may leave both out (its leg covers what was worked out under the lock, the item included);
  -- an item it does send is checked
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'service_role')::text, true);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, null, ''TL_R6_OTHER'')', s_it9)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null)', s_it9));
  perform pg_temp.tl_su();
  -- a leg written by server code directly covers the item too (the leg trigger)
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price,
                                    segment, ndis_support_item_number, coordinator_authorized_by, coordinator_authorized_at)
  values (v_t, v_patr6, v_plan6, v_e_r6a, d6 + 10, '07:00', '09:00', 'scheduled', 100, 'ndis', 'TL_R6_HOUR_ITEM', v_mgr, now())
  returning id into s_it11;
  if v_txt is distinct from '23514 item_changed|ALLOWED' or pg_temp.tl_legs(s_it9) is distinct from 'pending|true|false'
     or (select total || '|' || unit || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it9)
          is distinct from '200.00|H|01_011_0107_1_1'
     or (select total || '|' || unit || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it11)
          is distinct from '200.00|H|TL_R6_HOUR_ITEM' then
    fails := fails || coalesce('[IT2 a server session''s item was not checked, or its leg does not cover the item: ' || coalesce(v_txt, '-') || '] ', '[IT2 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT3: D17 (verifier F1, end to end) the item changed between the list and the click ------------------------------
  perform pg_temp.tl_as(v_mgr);
  select q.total || '|' || q.unit || '|' || coalesce(q.support_item_number, '-') into v_txt
    from public.get_shifts_awaiting_authorization() q where q.shift_id = s_it1;
  -- another manager moves the visit to a per-occurrence item at the same $100 (nobody has signed: nothing to clear)
  perform pg_temp.tl_as(v_mgr2);
  update public.client_shifts set ndis_support_item_number = 'TL_R6_EACH_ITEM' where id = s_it1;
  -- mgr signs what the card showed: refused, nothing recorded
  perform pg_temp.tl_as(v_mgr);
  v_txt2 := pg_temp.tl_try_detail(format('select public.authorize_shift(%L, ''coordinator'', true, null, 100, %L)', s_it1, v_item)) || '|'
            || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', false, null, 100, %L)', s_it1, v_item));
  perform pg_temp.tl_su();
  if v_txt is distinct from '100.00|H|01_011_0107_1_1'
     or v_txt2 is distinct from '23514 item_changed | The shift now bills on TL_R6_EACH_ITEM; the item shown was 01_011_0107_1_1.|23514 item_changed'
     or pg_temp.tl_legs(s_it1) is distinct from 'pending|false|false'
     or exists (select 1 from public.audit_logs where entity_id = s_it1 and action in ('shift_authorization_leg', 'shift_authorization_rejected'))
     or exists (select 1 from public.shift_authorized_amounts where shift_id = s_it1) then
    fails := fails || coalesce('[IT3 a sign-off on the item the card showed was taken after the item changed at the same amount: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || '] ', '[IT3 (failed; its message had a NULL)] ');
  end if;
  -- the card reads the list again: both sign the item it shows now (adm's app pads it), and the visit bills on it once
  perform pg_temp.tl_as(v_mgr);
  select q.total || '|' || q.unit || '|' || coalesce(q.support_item_number, '-') || '|' || coalesce(q.support_item_name, '-') into v_txt
    from public.get_shifts_awaiting_authorization() q where q.shift_id = s_it1;
  v_txt2 := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 100, ''TL_R6_EACH_ITEM'')', s_it1));
  perform pg_temp.tl_as(v_adm);
  v_txt2 := v_txt2 || '|' || pg_temp.tl_try(format('select public.authorize_shift(%L, ''provider'', true, null, 100.00, ''  TL_R6_EACH_ITEM '')', s_it1));
  perform pg_temp.tl_su();
  v_txt3 := pg_temp.tl_legs(s_it1) || '|' || coalesce(pg_temp.tl_covers(s_it1), 'no cover');
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t, v_patr6, v_e_r6a, s_it1, (d6 + time '07:00') at time zone 'UTC', (d6 + time '08:00') at time zone 'UTC', 1, -33.790, 150.990);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_it1;
  j := public.bill_completed_shift(s_it1, null);
  if v_txt is distinct from '100.00|E|TL_R6_EACH_ITEM|TL round 6 per-occurrence item' or v_txt2 is distinct from 'ALLOWED|ALLOWED'
     or v_txt3 is distinct from 'authorized|true|true|' || pg_temp.tl_both('100.00', 'E', 'TL_R6_EACH_ITEM')
     or (select string_agg(l.new_data->>'seen_item', ',' order by l.created_at, l.new_data->>'role') from public.audit_logs l
          where l.entity_id = s_it1 and l.action = 'shift_authorization_leg') is distinct from 'TL_R6_EACH_ITEM,  TL_R6_EACH_ITEM '
     or coalesce((j->>'billed')::boolean, false) is distinct from true
     or (select count(*) || '|' || string_agg(li.support_item_number || '|' || li.unit || '|' || round(li.quantity * li.unit_price, 2), ',')
           from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_it1 and i.deleted_at is null) is distinct from '1|TL_R6_EACH_ITEM|E|100.00' then
    fails := fails || coalesce('[IT3 the visit signed on the item shown after the re-read did not bill on it once: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(v_txt3, '-') || ' / ' || coalesce(j::text, '-') || '] ', '[IT3 (failed; its message had a NULL)] ');
  end if;
  -- IT3b: "no item" is '' (s_it2 has none, s_q4 has one, s_it3 is free text)
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try_detail(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200, ''TL_R6_EACH_ITEM'')', s_it2)) || '|'
           || pg_temp.tl_try_detail(format('select public.authorize_shift(%L, ''coordinator'', true, null, 100, '''')', s_q4)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200, ''   '')', s_it2)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200, ''TL R6 free text'')', s_it3)) || '|'
           || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', false, null, 100, ''TL_R5_EACH_ITEM'')', s_q4));
  perform pg_temp.tl_su();
  if v_txt is distinct from '23514 item_changed | The shift now bills on no support item; the item shown was TL_R6_EACH_ITEM.|'
                            || '23514 item_changed | The shift now bills on TL_R5_EACH_ITEM; the item shown was no support item.|ALLOWED|ALLOWED|ALLOWED'
     or (select coalesce(authorization_status, 'pending') from public.client_shifts where id = s_q4) is distinct from 'rejected'
     or (select string_agg(l.new_data->>'seen_item', ',') from public.audit_logs l
          where l.entity_id = s_q4 and l.action = 'shift_authorization_rejected') is distinct from 'TL_R5_EACH_ITEM'
     or (select total || '|' || unit || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it2) is distinct from '200.00|H|-'
     or (select total || '|' || unit || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it3) is distinct from '200.00|H|TL R6 free text'
     then
    fails := fails || coalesce('[IT3b "no item" ('''') was not the item of a visit with none, or not refused for one with an item (or the rejection on the item shown was not recorded): ' || coalesce(v_txt, '-') || '] ', '[IT3b (failed; its message had a NULL)] ');
  end if;

  -- ---- IT4: D20 (verifier F4) a card amount with cents: 1.5 h x $101.70 = $152.55, delivered, signed and billed --------
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t, v_patr6, v_e_r6a, s_it4, ((d6 + 3) + time '07:00') at time zone 'UTC', ((d6 + 3) + time '08:30') at time zone 'UTC', 1.5, -33.790, 150.990);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_it4;
  perform pg_temp.tl_as(v_mgr);
  select q.hours || '|' || q.unit || '|' || q.total into v_txt from public.get_shifts_awaiting_authorization() q where q.shift_id = s_it4;
  v_txt2 := pg_temp.tl_try_detail(format('select public.authorize_shift(%L, ''coordinator'', true, null, 153, %L)', s_it4, v_item)) || '|'
            || pg_temp.tl_try_detail(format('select public.authorize_shift(%L, ''coordinator'', true, null, 152.5, %L)', s_it4, v_item)) || '|'
            || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 152.55, %L)', s_it4, v_item));
  perform pg_temp.tl_as(v_adm);
  begin
    j := public.authorize_shift(s_it4, 'provider', true, null, 152.55, v_item);
  exception when others then j := jsonb_build_object('error', sqlerrm); end;
  perform pg_temp.tl_su();
  if v_txt is distinct from '1.50|H|152.55'
     or v_txt2 is distinct from '23514 amount_changed | The shift now bills 152.55; the amount shown was 153.|'
                                || '23514 amount_changed | The shift now bills 152.55; the amount shown was 152.5.|ALLOWED'
     or j->>'status' is distinct from 'authorized' or (j->'billing'->>'total')::numeric is distinct from 152.55
     or pg_temp.tl_covers(s_it4) is distinct from pg_temp.tl_both('152.55', 'H', v_item)
     or (select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) from public.invoice_line_items li
          join public.invoices i on i.id = li.invoice_id where li.shift_id = s_it4 and i.deleted_at is null) is distinct from '1|152.55' then
    fails := fails || coalesce('[IT4 a card amount with cents was not signed and billed exactly (or a near miss was not refused with the detail the app reads): ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(j::text, '-') || '] ', '[IT4 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT5: D18 (verifier F5) the cover is what the signer sent: a raise lands between the check and the leg write ----
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  select v_t, v_patr6, v_e_r6a, cs.id, (cs.shift_date + time '07:00') at time zone 'UTC', (cs.shift_date + time '09:00') at time zone 'UTC', 2,
         -33.790, 150.990
    from public.client_shifts cs where cs.id in (s_it5, s_it6, s_it7, s_it8);
  update public.client_shifts set status = 'completed', completed_at = now() where id in (s_it5, s_it6, s_it7, s_it8);
  execute format('create trigger tl_inject_race before update on public.client_shifts for each row when (new.id = %L) execute function pg_temp.tl_race()', s_it5);
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200, %L)', s_it5, v_item));
  perform pg_temp.tl_su();
  execute 'drop trigger tl_inject_race on public.client_shifts';
  v_txt2 := pg_temp.tl_legs(s_it5) || '|' || coalesce((select total || '|' || unit || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it5), 'no cover')
            || '|' || coalesce((select b.total::text from public._shift_billable_amount(s_it5) b), '-');
  -- adm's card shows $240: the coordinator leg covers $200, so it is cleared and adm gives a first sign-off
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_it5, 'provider');
  perform pg_temp.tl_su();
  v_txt3 := pg_temp.tl_legs(s_it5) || '|' || coalesce((select total::text from public.shift_authorized_amounts where shift_id = s_it5), 'no cover');
  perform pg_temp.tl_as(v_mgr);
  j2 := pg_temp.tl_leg(s_it5, 'coordinator');
  perform pg_temp.tl_su();
  if v_txt is distinct from 'ALLOWED' or v_txt2 is distinct from 'pending|true|false|200.00|H|01_011_0107_1_1|240.00'
     or j->>'status' is distinct from 'pending' or j->'billing' is distinct from 'null'::jsonb or v_txt3 is distinct from 'pending|false|true|240.00'
     or (select count(*) from public.audit_logs where entity_id = s_it5 and action = 'shift_authorization_reset'
           and new_data->'changed' = '["amount_at_sign_off"]'::jsonb and user_id = v_adm) is distinct from 1::bigint
     or exists (select 1 from public.shift_awaiting_reauthorisation where shift_id = s_it5)
     or j2->>'status' is distinct from 'authorized' or (j2->'billing'->>'total')::numeric is distinct from 240.00
     or (select count(*) || '|' || sum(round(li.quantity * li.unit_price, 2)) from public.invoice_line_items li
          join public.invoices i on i.id = li.invoice_id where li.shift_id = s_it5 and i.deleted_at is null) is distinct from '1|240.00' then
    fails := fails || coalesce('[IT5 a raise landing between the check and the leg write was covered or billed unseen: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(v_txt3, '-') || ' / ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[IT5 (failed; its message had a NULL)] ');
  end if;
  -- IT6: the first leg covered another item (a change no reset saw): the second sign-off clears it and is a first one
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_it6, 'coordinator');
  perform pg_temp.tl_su();
  update public.shift_authorized_amounts set item = 'TL_R6_OTHER' where shift_id = s_it6;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_it6, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_it6) is distinct from 'pending|false|true'
     or pg_temp.tl_resets(s_it6, 'amount_at_sign_off') is distinct from 1
     or (select coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it6) is distinct from v_item
     or exists (select 1 from public.invoice_line_items where shift_id = s_it6) then
    fails := fails || coalesce('[IT6 a second sign-off authorised a visit whose first leg covered another item: ' || coalesce(j::text, '-') || '] ', '[IT6 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT7: D17 billing on another item than the legs covered clears them at the money point --------------------------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_it7, 'coordinator'); j := pg_temp.tl_leg(s_it8, 'coordinator');
  perform pg_temp.tl_su();
  -- (the cover's item moved as postgres before the second leg would bill: a change no trigger saw)
  execute format('create trigger tl_inject_fault before insert on public.invoice_line_items for each row when (new.shift_id = %L) execute function pg_temp.tl_fail()', s_it7);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_it7, 'provider'); j2 := pg_temp.tl_leg(s_it8, 'provider');
  perform pg_temp.tl_su();
  execute 'drop trigger tl_inject_fault on public.invoice_line_items';
  update public.shift_authorized_amounts set item = 'TL_R6_OTHER' where shift_id = s_it7;
  v_txt := pg_temp.tl_legs(s_it7);
  j := public.bill_completed_shift(s_it7, null);
  if v_txt is distinct from 'authorized|true|true'
     or j is distinct from '{"billed": false, "reason": "awaiting_reauthorisation"}'::jsonb
     or pg_temp.tl_legs(s_it7) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_it7, 'amount_at_billing') is distinct from 1
     or (select m.changed from public.shift_awaiting_reauthorisation m where m.shift_id = s_it7) is distinct from 'amount_at_billing'
     or exists (select 1 from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id where li.shift_id = s_it7 and i.deleted_at is null)
     or coalesce((select subcontractor_liability from public.client_shifts where id = s_it7), true) then
    fails := fails || coalesce('[IT7 billing on another item than the sign-offs covered was not stopped at the money point: ' || coalesce(v_txt, '-') || ' / ' || coalesce(j::text, '-') || '] ', '[IT7 (failed; its message had a NULL)] ');
  end if;
  -- IT7b: the item comparison is null-safe: s_it9's leg (IT2) covers $200 on v_item; with the cover's item taken away
  -- (as postgres), an attendance row that bills less ($190) still clears it - the visit bills on an item it didn't cover
  update public.shift_authorized_amounts set item = null where shift_id = s_it9;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t, v_patr6, v_e_r6a, s_it9, ((d6 + 8) + time '07:00') at time zone 'UTC', ((d6 + 8) + time '08:54') at time zone 'UTC', 1.9, -33.790, 150.990);
  if pg_temp.tl_legs(s_it9) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_it9, 'attendance') is distinct from 1 then
    fails := fails || coalesce('[IT7b a visit billing on an item its cover did not hold (none) kept its leg: ' || pg_temp.tl_legs(s_it9) || '] ', '[IT7b (failed; its message had a NULL)] ');
  end if;
  -- IT8: an item edit while invoiced (an hourly item at the same price: same unit, same $200) keeps the legs until the
  -- line is removed, which clears them; two fresh sign-offs on the new item bill it once
  select l.line_item_id into v_line4 from public.invoice_shift_links l where l.shift_id = s_it8 and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  begin
    update public.client_shifts set ndis_support_item_number = 'TL_R6_HOUR_ITEM' where id = s_it8;
  exception when others then fails := fails || coalesce('[IT8 fixture: the item edit of an invoiced visit was refused: ' || sqlerrm || '] ', '[IT8 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_it8) || '|' || coalesce((select b.total || '|' || b.unit || '|' || b.item from public._shift_billable_amount(s_it8) b), '-');
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.remove_weekly_invoice_line(v_line4, 'tl round 6 correction');
  exception when others then fails := fails || coalesce('[IT8 fixture: the line could not be removed: ' || sqlerrm || '] ', '[IT8 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  v_txt2 := pg_temp.tl_legs(s_it8) || '|' || pg_temp.tl_resets(s_it8, 'invoice_removed') || '|'
            || coalesce((select m.changed || '|' || (m.reset_by is not distinct from v_mgr)::text from public.shift_awaiting_reauthorisation m where m.shift_id = s_it8), 'no wait');
  perform pg_temp.tl_as(v_mgr);
  j := public.bill_selected_shifts(array[s_it8]);
  j2 := pg_temp.tl_leg(s_it8, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j3 := pg_temp.tl_leg(s_it8, 'provider');
  perform pg_temp.tl_su();
  if (j2->>'error') is not null or v_txt is distinct from 'authorized|true|true|200.00|H|TL_R6_HOUR_ITEM'
     or v_txt2 is distinct from 'pending|false|false|1|invoice_removed|true'
     or j is distinct from jsonb_build_object('billed', 0, 'not_billed', 1, 'results', jsonb_build_array(
          jsonb_build_object('shift_id', s_it8, 'billed', false, 'reason', 'awaiting_reauthorisation')))
     or j3->>'status' is distinct from 'authorized'
     or (select count(*) || '|' || string_agg(li.support_item_number || '|' || round(li.quantity * li.unit_price, 2), ',')
           from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
          where li.shift_id = s_it8 and i.deleted_at is null) is distinct from '1|TL_R6_HOUR_ITEM|200.00' then
    fails := fails || coalesce('[IT8 an item changed while invoiced was billed again on the old sign-offs: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(j::text, '-') || ' / ' || coalesce(j3::text, '-') || '] ', '[IT8 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT10: D20 (verifier F3) a manager's hard delete of the draft holding a raised, pre-authorised visit -------------
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_it10, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_it10, 'provider');
  perform pg_temp.tl_su();
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t, v_patr6, v_e_r6a, s_it10, ((d6 + 22) + time '07:00') at time zone 'UTC', ((d6 + 22) + time '09:00') at time zone 'UTC', 2, -33.790, 150.990);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_it10;
  j := public.bill_completed_shift(s_it10, null);
  select l.invoice_id into v_inv10 from public.invoice_shift_links l where l.shift_id = s_it10 and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.client_attendance set worked_hours = 2.4 where shift_id = s_it10;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_it10) || '|' || (select count(*) from public.invoice_line_items where invoice_id = v_inv10);
  perform pg_temp.tl_as(v_mgr);
  v_n := null;
  begin
    delete from public.invoices where id = v_inv10;
    get diagnostics v_n = row_count;
  exception when others then fails := fails || coalesce('[IT10 fixture: the manager could not delete the draft: ' || sqlerrm || '] ', '[IT10 (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  v_txt2 := pg_temp.tl_legs(s_it10) || '|' || pg_temp.tl_resets(s_it10, 'invoice_removed') || '|'
            || coalesce((select m.changed || '|' || (m.reset_by is not distinct from v_mgr)::text from public.shift_awaiting_reauthorisation m where m.shift_id = s_it10), 'no wait')
            || '|' || (select count(*) from public.invoice_shift_links where shift_id = s_it10);
  j2 := public.bill_completed_shift(s_it10, null);
  if (j->>'total')::numeric is distinct from 200.00 or v_txt is distinct from 'authorized|true|true|1' or v_n is distinct from 1
     or v_txt2 is distinct from 'pending|false|false|1|invoice_removed|true|0'
     or j2 is distinct from '{"billed": false, "reason": "awaiting_reauthorisation"}'::jsonb
     or exists (select 1 from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id where li.shift_id = s_it10 and i.deleted_at is null) then
    fails := fails || coalesce('[IT10 a hard delete of the draft kept the sign-offs of a visit raised while invoiced: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[IT10 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT12: D18 the amount check locks the shift row before it reads anything ----------------------------------------
  -- s_it12 is unsigned and not billed (its attendance reconcile has nothing to look at). An attendance edit that changes
  -- the hours runs the amount check; made in a sub-block, the check's row lock is that sub-transaction's, so the shift
  -- row's xmax changes (to the sub-transaction, or a multixact with this transaction's earlier lock). Nothing else in
  -- that edit touches the shift row. (Two sessions: a sign-off holding the row makes such an edit wait, and the check
  -- then sees the legs it recorded and clears them; see the round-6 report.)
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, check_in_lat, check_in_lng)
  values (v_t, v_patr6, v_e_r6a, s_it12, ((d6 + 9) + time '07:00') at time zone 'UTC', ((d6 + 9) + time '09:00') at time zone 'UTC', 2, -33.790, 150.990)
  returning id into v_att;
  update public.client_shifts set notes = 'tl round 6 lock' where id = s_it12;
  v_txt := (select xmax::text from public.client_shifts where id = s_it12);
  begin
    update public.client_attendance set worked_hours = 1.9 where id = v_att;
  exception when others then fails := fails || coalesce('[IT12 fixture: the attendance edit failed: ' || sqlerrm || '] ', '[IT12 (failed; its message had a NULL)] '); end;
  v_txt2 := (select xmax::text from public.client_shifts where id = s_it12);
  if v_txt is null or v_txt2 is null or v_txt2 is not distinct from v_txt
     or pg_temp.tl_legs(s_it12) is distinct from 'pending|false|false' then
    fails := fails || coalesce('[IT12 the amount check did not lock the shift row before reading it: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || '] ', '[IT12 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT13: D17/D18 a visit with no price yet: its item is checked too, and the leg covers the 0 its signer sent ---------
  s_it13 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 11, '07:00', '09:00', v_item);
  s_it14 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 12, '07:00', '09:00', 'TL_R6_UNIT_ITEM');
  update public.client_shifts set unit_price = null where id = s_it13;
  perform pg_temp.tl_as(v_mgr);
  select coalesce(q.total::text, 'none') || '|' || coalesce(q.support_item_number, '-') into v_txt
    from public.get_shifts_awaiting_authorization() q where q.shift_id = s_it13;
  -- another manager moves it to another item (no price either way, nobody has signed)
  perform pg_temp.tl_as(v_mgr2);
  update public.client_shifts set ndis_support_item_number = 'TL_R6_HOUR_ITEM' where id = s_it13;
  perform pg_temp.tl_as(v_mgr);
  v_txt2 := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 0, %L)', s_it13, v_item)) || '|'
            || pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 0, ''TL_R6_HOUR_ITEM'')', s_it13));
  perform pg_temp.tl_su();
  if v_txt is distinct from 'none|01_011_0107_1_1' or v_txt2 is distinct from '23514 item_changed|ALLOWED'
     or pg_temp.tl_legs(s_it13) is distinct from 'pending|true|false'
     or (select coalesce(total::text, 'null') || '|' || coalesce(unit, '-') || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it13)
          is distinct from '0.00|H|TL_R6_HOUR_ITEM' then
    fails := fails || coalesce('[IT13 a visit with no price was signed on an item not shown, or its leg does not cover the 0 sent: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / '
                               || coalesce((select coalesce(total::text, 'null') || '|' || coalesce(unit, '-') || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it13), 'no cover') || '] ', '[IT13 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT14: D18 the cover's unit is the one worked out with the check, not again after the leg write ------------------
  execute format('create trigger tl_inject_race_unit before update on public.client_shifts for each row when (new.id = %L) execute function pg_temp.tl_race_unit()', s_it14);
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200, ''TL_R6_UNIT_ITEM'')', s_it14));
  perform pg_temp.tl_su();
  execute 'drop trigger tl_inject_race_unit on public.client_shifts';
  v_txt2 := pg_temp.tl_legs(s_it14) || '|' || coalesce((select total || '|' || unit || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it14), 'no cover')
            || '|' || coalesce((select b.total || '|' || b.unit from public._shift_billable_amount(s_it14) b), '-');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_it14, 'provider');
  perform pg_temp.tl_su();
  if v_txt is distinct from 'ALLOWED' or v_txt2 is distinct from 'pending|true|false|200.00|H|TL_R6_UNIT_ITEM|100.00|E'
     or j->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_it14) is distinct from 'pending|false|true'
     or pg_temp.tl_resets(s_it14, 'amount_at_sign_off') is distinct from 1
     or (select total || '|' || unit from public.shift_authorized_amounts where shift_id = s_it14) is distinct from '100.00|E' then
    fails := fails || coalesce('[IT14 a unit change landing between the check and the leg write was covered unseen: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(j::text, '-') || '] ', '[IT14 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT15: D17 the item's name is the PAPL item's; an item of spaces is no item ----------------------------------------
  insert into ndis.papl_catalogue (item_number, item_name, unit, effective_from) values ('TL_R6_PAPL_ITEM', 'TL round 6 PAPL name', 'H', d6 - 60);
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_R6_PAPL_ITEM', 'TL round 6 tenant name', 'Hour', 100, d6 - 60);
  s_it15 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 13, '07:00', '09:00', 'TL_R6_PAPL_ITEM');
  s_it16 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 14, '07:00', '09:00', '   ');
  perform pg_temp.tl_as(v_mgr);
  select string_agg(coalesce(q.support_item_number, '-') || '/' || coalesce(q.support_item_name, '-'), ',' order by q.shift_date)
    into v_txt from public.get_shifts_awaiting_authorization() q where q.shift_id in (s_it15, s_it16);
  v_txt2 := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200, '''')', s_it16));
  perform pg_temp.tl_su();
  if v_txt is distinct from 'TL_R6_PAPL_ITEM/TL round 6 PAPL name,-/-' or v_txt2 is distinct from 'ALLOWED'
     or (select total || '|' || coalesce(item, '-') from public.shift_authorized_amounts where shift_id = s_it16) is distinct from '200.00|-' then
    fails := fails || coalesce('[IT15 the list does not name the PAPL item as the PAPL does, or an item of spaces is not "no item": ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || '] ', '[IT15 (failed; its message had a NULL)] ');
  end if;

  -- ---- IT16: D18 the same person may give the other leg once the first was cleared at the sign-off ----------------------
  s_it17 := pg_temp.tl_shift(v_t, v_patr6, v_plan6, v_e_r6a, null, d6 + 15, '07:00', '09:00', v_item);
  perform pg_temp.tl_as(v_op);
  j := pg_temp.tl_leg(s_it17, 'coordinator');
  perform pg_temp.tl_su();
  -- (the cover's item moved as postgres: a change no reset saw)
  update public.shift_authorized_amounts set item = 'TL_R6_OTHER' where shift_id = s_it17;
  perform pg_temp.tl_as(v_op);
  j2 := pg_temp.tl_leg(s_it17, 'provider');
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'pending' or j2->>'status' is distinct from 'pending' or (j2->>'provider_done')::boolean is distinct from true
     or (j2->>'coordinator_done')::boolean is distinct from false or pg_temp.tl_legs(s_it17) is distinct from 'pending|false|true'
     or (select count(*) from public.audit_logs where entity_id = s_it17 and action = 'shift_authorization_reset'
           and new_data->'changed' = '["amount_at_sign_off"]'::jsonb and user_id = v_op) is distinct from 1::bigint
     or (select provider_authorized_by from public.client_shifts where id = s_it17) is distinct from v_op then
    fails := fails || coalesce('[IT16 after its first leg was cleared at the sign-off, the same person could not give the other leg as a first one: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[IT16 (failed; its message had a NULL)] ');
  end if;
  -- IT17: s_it11's coordinator leg was written by server code (IT2); with its cover's item moved (as postgres), server
  -- code writes the PRTCAS leg directly too: THAT leg's cover records the item the visit bills on; (round 7, D21) the
  -- coordinator leg's own cover is not rewritten by the other leg
  update public.shift_authorized_amounts set item = 'TL_R6_OTHER' where shift_id = s_it11 and leg = 'coordinator';
  update public.client_shifts set provider_authorized_by = v_adm, provider_authorized_at = now() where id = s_it11;
  if pg_temp.tl_covers(s_it11) is distinct from 'c=200.00|H|TL_R6_OTHER;p=200.00|H|TL_R6_HOUR_ITEM' then
    fails := fails || coalesce('[IT17 a leg written by server code did not record its own cover, or rewrote the other leg''s: ' || pg_temp.tl_covers(s_it11) || '] ', '[IT17 (failed; its message had a NULL)] ');
  end if;

  -- =================================================================================================================
  -- Review round 7 (scenario matrix F1, F2; verifier F1..F3; decisions D21..D24). PatR7 has her own plan; her visits are
  -- delivered by e_r7a (a worker of subcontractor P1, no claims), e_r7in (in-house) and e_r7s (a space worker). Each
  -- visit whose draft is deleted and restored is alone in its billing week (weeks 0 to 4 from d7); the others share
  -- weeks 5 to 9, and nothing deletes their drafts.
  -- =================================================================================================================
  d7 := public.billing_week_start(w2) - 70;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Round7', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patr7;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patr7, 'ndis', 'ndis', 'active', d7 - 30, current_date + 300, 100000) returning id into v_plan7;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan7, v_patr7, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', d7 - 30, 'regression fixture (round 7)');
  -- (two buckets: an older capacity one first, so a debit whose item code can't be read lands visibly in the wrong one)
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active, created_at)
  values (v_t, v_patr7, 'ndis', 'Capacity', 'capacity', 100000, true, now() - interval '1 day');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_patr7, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true) returning id into v_bkt_core;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_ent_prov, v_patr7, 'active');
  -- PatR7b: a second participant of T (her own plan), so three more deleted drafts each have a week of their own
  insert into public.clients (tenant_id, name, segment, status, plan_management_type, latitude, longitude, geofence_radius_meters)
  values (v_t, 'TL Pat Round7b', 'ndis', 'active', 'ndia_managed', -33.790, 150.990, 150) returning id into v_patr7b;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_patr7b, 'ndis', 'ndis', 'active', d7 - 30, current_date + 300, 100000) returning id into v_plan7b;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan7b, v_patr7b, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', d7 - 30, 'regression fixture (round 7b)');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_patr7b, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_ent_prov, v_patr7b, 'active');
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'TL Round7 P1 Worker', true, v_prov1)
    returning id into v_e_r7a;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'TL Round7 In-house Worker', true)
    returning id into v_e_r7in;
  insert into public.employees (tenant_id, full_name, is_active, provider_id, subcontractor_entity_id)
  values (v_t, 'TL Round7 Space Worker', true, v_ent_prov, v_ent) returning id into v_e_r7s;
  perform pg_temp.tl_clear_platform_workers();
  -- D23 / B03: a price-guide-only item whose number (tab) and name (tab, NBSP) are padded, one whose name is blank, and a
  -- PAPL item whose name is padded (BOM, ideographic space)
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from, gst_treatment)
  values (v_t, 'TL_R7_PG_ITEM' || chr(9), chr(9) || ' TL round 7 padded name ' || chr(160), 'Each', 100, d7 - 60, 'gst_free'),
         (v_t, 'TL_R7_BLANK_NAME', '   ', 'Hour', 100, d7 - 60, null);
  insert into ndis.papl_catalogue (item_number, item_name, unit, effective_from)
  values ('TL_R7_PAPL_ITEM', chr(65279) || 'TL round 7 PAPL name' || chr(12288), 'H', d7 - 60),
         ('TL_R7_PAPL_BLANK', chr(9) || '  ' || chr(160), 'H', d7 - 60);
  -- (a PAPL item whose name is blank: the tenant's price guide names it)
  insert into public.ndis_price_guide (tenant_id, support_item_number, support_item_name, unit, price_national, effective_from)
  values (v_t, 'TL_R7_PAPL_BLANK', 'TL round 7 tenant name', 'Hour', 100, d7 - 60);
  s_r7a := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7, '07:00', '09:00', v_item);           -- week 0
  s_r7g := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 7, '07:00', '09:00', v_item);       -- week 1
  s_r7h := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7in, null, d7 + 14, '07:00', '09:00', v_item);     -- week 2
  s_r7i := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7in, null, d7 + 21, '07:00', '09:00', v_item);     -- week 3
  s_r7j := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7in, null, d7 + 28, '07:00', '09:00', v_item);     -- week 4
  s_r7k := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 29, '07:00', '09:00', v_item);      -- week 4
  s_r7b := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7in, null, d7 + 35, '07:00', '09:00', v_item);
  s_r7c := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7in, null, d7 + 36, '07:00', '09:00', v_item);
  s_r7d := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 42, '07:00', '09:00', v_item);
  s_r7e := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 43, '07:00', '09:00', v_item);
  s_r7f := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 49, '07:00', '09:00', v_item);
  s_r7l := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 50, '07:00', '09:00', v_item || chr(9));
  s_r7m := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 51, '07:00', '09:00', chr(160) || v_item || chr(160) || chr(65279));
  s_r7q := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 57, '07:00', '09:00', 'tl r7 case item');
  s_r7n := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 63, '07:00', '09:00', 'tl r7 scope item');
  s_r7o := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 64, '07:00', '09:00', 'TL_R7_PG_ITEM');
  s_r7r := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 65, '07:00', '09:00', 'TL_R7_PAPL_ITEM');
  s_r7s := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 66, '07:00', '09:00', 'TL_R7_BLANK_NAME');
  s_r7x := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 59, '07:00', '09:00', 'TL_R7_PG_ITEM');
  s_r7y := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 67, '07:00', '09:00', 'TL_R7_PAPL_BLANK');
  s_r7z1 := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 68, '07:00', '08:00', v_item);
  s_r7z2 := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 69, '07:00', '09:00', v_item);
  s_r7t := pg_temp.tl_shift(v_t, v_patr7b, v_plan7b, v_e_r7a, null, d7 + 1, '07:00', '09:00', v_item);   -- PatR7b week 0
  s_r7v := pg_temp.tl_shift(v_t, v_patr7b, v_plan7b, v_e_r7a, null, d7 + 15, '07:00', '09:00', v_item);  -- PatR7b week 2
  if v_patr7 is null or v_plan7 is null or v_e_r7a is null or v_e_r7in is null or v_e_r7s is null or s_r7a is null or s_r7s is null then
    fails := fails || coalesce('[R7 fixture: the round-7 participant, workers or visits] ', '[R7 fixture (failed; its message had a NULL)] ');
  end if;

  -- ---- R7A: D21 + D22 (scenario matrix FB_plain, restored path): P1's visit signed at $200 on the card, delivered,
  --      billed; the manager deletes the draft (the release keeps the sign-offs: $200 <= $200) and raises the price to
  --      $110/h (on no invoice: both cleared, awaiting); the company_admin's Data Recycle restore is refused naming the
  --      visit, and nothing changes. The rest of the sequence then bills nothing: the coordinator signs the $220 the
  --      card shows, the price goes to $120/h (that lone leg is cleared: on no invoice), the PRTCAS operator signs the
  --      $240 the card shows (a first leg), and Invoicing's bill selected waits (awaiting_reauthorisation)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7a, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7a, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7a, 2);
  j2 := public.bill_completed_shift(s_r7a, null);
  select l.invoice_id into v_inv11 from public.invoice_shift_links l where l.shift_id = s_r7a and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv11;
  update public.client_shifts set unit_price = 110 where id = s_r7a;
  perform pg_temp.tl_su();
  v_txt2 := pg_temp.tl_legs(s_r7a);
  v_cov := pg_temp.tl_money(s_r7a);
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv11));
  perform pg_temp.tl_su();
  v_cov2 := pg_temp.tl_money(s_r7a);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7a, 'coordinator');
  update public.client_shifts set unit_price = 120 where id = s_r7a;
  perform pg_temp.tl_as(v_adm);
  j3 := pg_temp.tl_leg(s_r7a, 'provider');
  perform pg_temp.tl_as(v_mgr);
  j := public.bill_selected_shifts(array[s_r7a]);
  perform pg_temp.tl_su();
  if (j2->>'total')::numeric is distinct from 200.00 or v_inv11 is null or v_cov is null
     or v_txt2 is distinct from 'pending|false|false'
     or v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(s_r7a) || '. | -'
     or v_cov2 is distinct from v_cov or (select deleted_at from public.invoices where id = v_inv11) is null
     or j3->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_r7a) is distinct from 'pending|false|true'
     or pg_temp.tl_covers(s_r7a) is distinct from 'c=none;p=240.00|H|' || v_item
     or j is distinct from jsonb_build_object('billed', 0, 'not_billed', 1, 'results', jsonb_build_array(
          jsonb_build_object('shift_id', s_r7a, 'billed', false, 'reason', 'awaiting_reauthorisation')))
     or pg_temp.tl_live(s_r7a) is distinct from '0|-|-' then
    fails := fails || coalesce('[R7A the restored-path sequence billed a visit without two sign-offs that covered it, or the restore changed something: '
                               || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || coalesce(j3::text, '-') || ' / ' || coalesce(j::text, '-')
                               || ' / ' || pg_temp.tl_covers(s_r7a) || ' / ' || pg_temp.tl_live(s_r7a) || '] ', '[R7A (failed; its message had a NULL)] ');
  end if;

  -- ---- R7B: D21 (scenario matrix, in-house: cp sc ep sp rl bs) an in-house visit billed unsigned (BR-1) at $200; the
  --      coordinator signs the $200 it bills; the price goes to $110/h while it is invoiced (the lone leg stays); the PRTCAS
  --      operator signs the $220 it bills now: the coordinator's cover differs, so that leg is cleared (amount_at_sign_off,
  --      invoiced or not) and this is a first leg; the line is removed (the release keeps the leg: it covers $220) and
  --      Invoicing bills $220 - nobody holding a leg was shown less
  perform pg_temp.tl_deliver(s_r7b, 2);
  perform pg_temp.tl_deliver(s_r7c, 2);
  j := public.bill_completed_shift(s_r7b, null);
  j2 := public.bill_completed_shift(s_r7c, null);
  select l.line_item_id into v_line5 from public.invoice_shift_links l where l.shift_id = s_r7b and l.released_at is null;
  select l.line_item_id into v_line6 from public.invoice_shift_links l where l.shift_id = s_r7c and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  j3 := pg_temp.tl_leg(s_r7b, 'coordinator');
  update public.client_shifts set unit_price = 110 where id = s_r7b;
  perform pg_temp.tl_su();
  v_cov := pg_temp.tl_legs(s_r7b) || '|' || pg_temp.tl_covers(s_r7b);
  perform pg_temp.tl_as(v_adm);
  j3 := pg_temp.tl_leg(s_r7b, 'provider');
  perform pg_temp.tl_su();
  v_cov2 := pg_temp.tl_legs(s_r7b) || '|' || pg_temp.tl_covers(s_r7b);
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.remove_weekly_invoice_line(v_line5, 'tl round 7 removal');
  exception when others then fails := fails || coalesce('[R7B fixture: the line could not be removed: ' || sqlerrm || '] ', '[R7B (failed; its message had a NULL)] '); end;
  j := public.bill_selected_shifts(array[s_r7b]);
  perform pg_temp.tl_su();
  if (j2->>'total')::numeric is distinct from 200.00
     or v_cov is distinct from 'pending|true|false|c=200.00|H|' || v_item || ';p=none'
     or j3->>'status' is distinct from 'pending' or (j3->>'coordinator_done')::boolean is distinct from false
     or v_cov2 is distinct from 'pending|false|true|c=none;p=220.00|H|' || v_item
     or (select count(*) from public.audit_logs where entity_id = s_r7b and action = 'shift_authorization_reset'
           and new_data->'changed' = '["amount_at_sign_off"]'::jsonb and user_id = v_adm) is distinct from 1::bigint
     or (j->>'billed')::int is distinct from 1 or pg_temp.tl_live(s_r7b) is distinct from '1|220.00|' || v_item
     or pg_temp.tl_legs(s_r7b) is distinct from 'pending|false|true' then
    fails := fails || coalesce('[R7B an in-house visit billed above what its first signer was shown kept that leg: ' || coalesce(v_cov, '-') || ' / ' || coalesce(v_cov2, '-')
                               || ' / ' || coalesce(j::text, '-') || ' / ' || pg_temp.tl_live(s_r7b) || '] ', '[R7B (failed; its message had a NULL)] ');
  end if;
  -- R7C: the item variant (cp sc ei sp rl bs): the item moves to 01_015 at the same $200 while invoiced; the PRTCAS
  -- operator signs the item it bills on now; the coordinator's cover names another item: cleared; billed on 01_015
  perform pg_temp.tl_as(v_mgr);
  j3 := pg_temp.tl_leg(s_r7c, 'coordinator');
  update public.client_shifts set ndis_support_item_number = v_item3 where id = s_r7c;
  perform pg_temp.tl_as(v_adm);
  j3 := pg_temp.tl_leg(s_r7c, 'provider');
  perform pg_temp.tl_su();
  v_cov := pg_temp.tl_legs(s_r7c) || '|' || pg_temp.tl_covers(s_r7c);
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.remove_weekly_invoice_line(v_line6, 'tl round 7 removal');
  exception when others then fails := fails || coalesce('[R7C fixture: the line could not be removed: ' || sqlerrm || '] ', '[R7C (failed; its message had a NULL)] '); end;
  j := public.bill_selected_shifts(array[s_r7c]);
  perform pg_temp.tl_su();
  if j3->>'status' is distinct from 'pending' or v_cov is distinct from 'pending|false|true|c=none;p=200.00|H|' || v_item3
     or pg_temp.tl_resets(s_r7c, 'amount_at_sign_off') is distinct from 1
     or (j->>'billed')::int is distinct from 1 or pg_temp.tl_live(s_r7c) is distinct from '1|200.00|' || v_item3 then
    fails := fails || coalesce('[R7C an in-house visit billed on an item its first signer was not shown kept that leg: ' || coalesce(v_cov, '-') || ' / ' || pg_temp.tl_live(s_r7c) || '] ', '[R7C (failed; its message had a NULL)] ');
  end if;

  -- ---- R7D / R7E: D21 the comparison runs on an invoiced visit too. P1's visits signed at $200, billed; the PRTCAS leg
  --      then taken off as postgres while invoiced (a change no reset sees), so each holds the coordinator's $200 leg
  --      alone. R7D: the price goes to $120/h while invoiced (the leg stays); the PRTCAS operator signs the $240 it
  --      bills now: the coordinator's leg is cleared (round 6 kept it and overwrote the cover). R7E: the PRTCAS operator
  --      signs the same $200: authorised, and the coordinator's own cover row is not rewritten (one row per leg)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7d, 'coordinator'); j2 := pg_temp.tl_leg(s_r7e, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7d, 'provider'); j2 := pg_temp.tl_leg(s_r7e, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7d, 2);
  perform pg_temp.tl_deliver(s_r7e, 2);
  j := public.bill_completed_shift(s_r7d, null);
  j2 := public.bill_completed_shift(s_r7e, null);
  update public.client_shifts set authorization_status = 'pending', provider_authorized_by = null, provider_authorized_at = null
   where id in (s_r7d, s_r7e);
  select x.ctid into v_ctid from public.shift_authorized_amounts x where x.shift_id = s_r7e and x.leg = 'coordinator';
  v_cov := pg_temp.tl_covers(s_r7d) || '#' || pg_temp.tl_covers(s_r7e);
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set unit_price = 120 where id = s_r7d;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7d, 'provider');
  j2 := pg_temp.tl_leg(s_r7e, 'provider');
  perform pg_temp.tl_su();
  if v_cov is distinct from 'c=200.00|H|' || v_item || ';p=none#c=200.00|H|' || v_item || ';p=none' or v_ctid is null
     or j->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_r7d) is distinct from 'pending|false|true'
     or pg_temp.tl_covers(s_r7d) is distinct from 'c=none;p=240.00|H|' || v_item
     or pg_temp.tl_resets(s_r7d, 'amount_at_sign_off') is distinct from 1
     or pg_temp.tl_live(s_r7d) is distinct from '1|200.00|' || v_item then
    fails := fails || coalesce('[R7D a second sign-off on an invoiced visit kept a first leg shown another amount: ' || coalesce(v_cov, '-') || ' / ' || coalesce(j::text, '-') || ' / ' || pg_temp.tl_covers(s_r7d) || '] ', '[R7D (failed; its message had a NULL)] ');
  end if;
  if j2->>'status' is distinct from 'authorized' or pg_temp.tl_covers(s_r7e) is distinct from pg_temp.tl_both('200.00', 'H', v_item)
     or pg_temp.tl_resets(s_r7e, 'amount_at_sign_off') is distinct from 0
     or (select x.ctid from public.shift_authorized_amounts x where x.shift_id = s_r7e and x.leg = 'coordinator') is distinct from v_ctid
     or pg_temp.tl_live(s_r7e) is distinct from '1|200.00|' || v_item then
    fails := fails || coalesce('[R7E a second sign-off at the first one''s amount on an invoiced visit was not taken, or rewrote the first leg''s cover: ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_covers(s_r7e) || '] ', '[R7E (failed; its message had a NULL)] ');
  end if;

  -- ---- R7F: D21 "differ" means any difference: the coordinator was shown the $200 roster, the visit then took 1.8 h
  --      (a decrease: the leg stays); the PRTCAS operator is shown $180, not $200: the coordinator's leg is cleared and
  --      re-given at $180, which bills $180 once
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7f, 'coordinator');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7f, 1.8);
  v_cov := pg_temp.tl_legs(s_r7f) || '|' || pg_temp.tl_covers(s_r7f);
  perform pg_temp.tl_as(v_adm);
  j2 := pg_temp.tl_leg(s_r7f, 'provider');
  perform pg_temp.tl_as(v_mgr);
  j3 := pg_temp.tl_leg(s_r7f, 'coordinator');
  perform pg_temp.tl_su();
  if v_cov is distinct from 'pending|true|false|c=200.00|H|' || v_item || ';p=none'
     or j2->>'status' is distinct from 'pending' or pg_temp.tl_resets(s_r7f, 'amount_at_sign_off') is distinct from 1
     or j3->>'status' is distinct from 'authorized' or (j3->'billing'->>'total')::numeric is distinct from 180.00
     or pg_temp.tl_covers(s_r7f) is distinct from pg_temp.tl_both('180.00', 'H', v_item)
     or pg_temp.tl_live(s_r7f) is distinct from '1|180.00|' || v_item then
    fails := fails || coalesce('[R7F a second sign-off shown less than the first leg stood beside it: ' || coalesce(v_cov, '-') || ' / ' || coalesce(j2::text, '-') || ' / ' || coalesce(j3::text, '-') || '] ', '[R7F (failed; its message had a NULL)] ');
  end if;

  -- ---- R7G: D22 a draft whose visits are all still covered restores as before: P1's visit signed and billed at $200,
  --      its draft deleted (the sign-offs stay: $200 <= $200), restored by the company_admin: the line is live again
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7g, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7g, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7g, 2);
  j := public.bill_completed_shift(s_r7g, null);
  select l.invoice_id into v_inv12 from public.invoice_shift_links l where l.shift_id = s_r7g and l.released_at is null;
  -- (its line as billing wrote it before round 7: the item padded with a tab - still the item both signers covered)
  update public.invoice_line_items set support_item_number = v_item || chr(9) where shift_id = s_r7g and invoice_id = v_inv12;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv12;
  perform pg_temp.tl_su();
  v_txt2 := pg_temp.tl_legs(s_r7g) || '|' || pg_temp.tl_live(s_r7g);
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try(format('update public.invoices set deleted_at = null where id = %L', v_inv12));
  perform pg_temp.tl_su();
  if v_inv12 is null or v_txt is distinct from 'ALLOWED' or v_txt2 is distinct from 'authorized|true|true|0|-|-'
     or (select deleted_at from public.invoices where id = v_inv12) is not null
     or not exists (select 1 from public.invoice_shift_links l where l.shift_id = s_r7g and l.invoice_id = v_inv12 and l.released_at is null)
     or pg_temp.tl_live(s_r7g) is distinct from '1|200.00|' || v_item || chr(9) or pg_temp.tl_legs(s_r7g) is distinct from 'authorized|true|true' then
    fails := fails || coalesce('[R7G a draft whose visit is still covered by both sign-offs was not restored as before: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || '] ', '[R7G (failed; its message had a NULL)] ');
  end if;
  -- R7H: an in-house visit without sign-offs (BR-1) restores as before
  perform pg_temp.tl_deliver(s_r7h, 2);
  j := public.bill_completed_shift(s_r7h, null);
  select l.invoice_id into v_inv13 from public.invoice_shift_links l where l.shift_id = s_r7h and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv13;
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try(format('update public.invoices set deleted_at = null where id = %L', v_inv13));
  perform pg_temp.tl_su();
  if v_inv13 is null or v_txt is distinct from 'ALLOWED' or pg_temp.tl_live(s_r7h) is distinct from '1|200.00|' || v_item
     or pg_temp.tl_legs(s_r7h) is distinct from 'pending|false|false'
     or exists (select 1 from public.audit_logs where entity_id = s_r7h and action = 'shift_authorization_reset') then
    fails := fails || coalesce('[R7H an in-house visit without sign-offs was not restored as before: ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_live(s_r7h) || '] ', '[R7H (failed; its message had a NULL)] ');
  end if;
  -- R7I: an in-house visit billed at $200, its draft deleted; it then took 1.8 h and the coordinator signs the $180 it
  -- bills; restored, its $200 line bills under BR-1, and the $180 sign-off (which doesn't cover it) is cleared
  -- (invoice_restored, by the company_admin), as billing clears it
  perform pg_temp.tl_deliver(s_r7i, 2);
  j := public.bill_completed_shift(s_r7i, null);
  select l.invoice_id into v_inv14 from public.invoice_shift_links l where l.shift_id = s_r7i and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv14;
  update public.client_attendance set worked_hours = 1.8 where shift_id = s_r7i;
  j := pg_temp.tl_leg(s_r7i, 'coordinator');
  perform pg_temp.tl_su();
  v_txt2 := pg_temp.tl_legs(s_r7i) || '|' || pg_temp.tl_covers(s_r7i);
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try(format('update public.invoices set deleted_at = null where id = %L', v_inv14));
  perform pg_temp.tl_su();
  if v_inv14 is null or v_txt2 is distinct from 'pending|true|false|c=180.00|H|' || v_item || ';p=none'
     or v_txt is distinct from 'ALLOWED' or pg_temp.tl_live(s_r7i) is distinct from '1|200.00|' || v_item
     or pg_temp.tl_legs(s_r7i) is distinct from 'pending|false|false'
     or (select count(*) from public.audit_logs where entity_id = s_r7i and action = 'shift_authorization_reset'
           and new_data->'changed' = '["invoice_restored"]'::jsonb and user_id = v_adm) is distinct from 1::bigint then
    fails := fails || coalesce('[R7I an in-house visit restored at $200 kept a sign-off shown $180: ' || coalesce(v_txt2, '-') || ' / ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_r7i) || '] ', '[R7I (failed; its message had a NULL)] ');
  end if;

  -- ---- R7J: D22 one draft, two visits: an in-house one (no sign-offs) and P1's, signed at $200; both billed on it, the
  --      draft deleted, P1's visit's price raised to $110/h (its sign-offs cleared). With the coordinator's fresh $220 leg
  --      alone (it covers the $200 line, but one leg is not two), the restore is refused naming P1's visit only, and
  --      nothing changes for either visit; the PRTCAS operator's $220 then authorises and bills it on a new line, after
  --      which the old draft can't be restored at all (23505)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7k, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7k, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7j, 2);
  perform pg_temp.tl_deliver(s_r7k, 2);
  j := public.bill_completed_shift(s_r7j, null);
  j2 := public.bill_completed_shift(s_r7k, null);
  select l.invoice_id into v_inv15 from public.invoice_shift_links l where l.shift_id = s_r7j and l.released_at is null;
  v_b := exists (select 1 from public.invoice_shift_links l where l.shift_id = s_r7k and l.invoice_id = v_inv15 and l.released_at is null);
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv15;
  update public.client_shifts set unit_price = 110 where id = s_r7k;
  j := pg_temp.tl_leg(s_r7k, 'coordinator');
  perform pg_temp.tl_su();
  v_cov := pg_temp.tl_money(s_r7j) || '#' || pg_temp.tl_money(s_r7k) || '#' || pg_temp.tl_legs(s_r7k);
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv15));
  perform pg_temp.tl_su();
  v_cov2 := pg_temp.tl_money(s_r7j) || '#' || pg_temp.tl_money(s_r7k) || '#' || pg_temp.tl_legs(s_r7k);
  if v_inv15 is null or not coalesce(v_b, false) or v_cov is null
     or v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(s_r7k) || '. | -'
     or v_cov2 is distinct from v_cov or (select deleted_at from public.invoices where id = v_inv15) is null
     or pg_temp.tl_legs(s_r7k) is distinct from 'pending|true|false'
     or pg_temp.tl_live(s_r7j) is distinct from '0|-|-' or pg_temp.tl_live(s_r7k) is distinct from '0|-|-' then
    fails := fails || coalesce('[R7J a draft with one visit not covered by two sign-offs was restored, or the refusal changed something: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_cov, '-') || ' / ' || coalesce(v_cov2, '-') || '] ', '[R7J (failed; its message had a NULL)] ');
  end if;
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7k, 'provider');
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv15));
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or pg_temp.tl_live(s_r7k) is distinct from '1|220.00|' || v_item
     or public.shift_invoice_id(s_r7k) is not distinct from v_inv15
     -- (refused as a duplicate: the week has a new draft, or the visit is billed on another invoice - 23505 either way)
     or left(v_txt, 6) is distinct from '23505 ' then
    fails := fails || coalesce('[R7J the re-signed visit was not billed once on a new line, or the old draft could still be restored: ' || coalesce(j::text, '-') || ' / ' || coalesce(v_txt, '-') || '] ', '[R7J (failed; its message had a NULL)] ');
  end if;

  -- ---- R7S: D22 two current sign-offs that don't cover the line: PatR7b's P1 visit billed at $200, its draft deleted, its
  --      price lowered to $90/h (the sign-offs cleared); both sign the $180 it bills now (the billing at the second
  --      sign-off fails, injected: authorised, not billed). The $200 line is not restored (each sign-off covers $180)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7t, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7t, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7t, 2);
  j := public.bill_completed_shift(s_r7t, null);
  select l.invoice_id into v_inv16 from public.invoice_shift_links l where l.shift_id = s_r7t and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv16;
  update public.client_shifts set unit_price = 90 where id = s_r7t;
  perform pg_temp.tl_su();
  execute format('create trigger tl_inject_fault before insert on public.invoice_line_items for each row when (new.shift_id = %L) execute function pg_temp.tl_fail()', s_r7t);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7t, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j2 := pg_temp.tl_leg(s_r7t, 'provider');
  perform pg_temp.tl_su();
  execute 'drop trigger tl_inject_fault on public.invoice_line_items';
  v_txt2 := pg_temp.tl_legs(s_r7t) || '|' || pg_temp.tl_covers(s_r7t) || '|' || pg_temp.tl_live(s_r7t);
  v_cov := pg_temp.tl_money(s_r7t);
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv16));
  perform pg_temp.tl_su();
  if v_inv16 is null or v_cov is null or j2->'billing'->>'reason' is distinct from 'billing_failed'
     or v_txt2 is distinct from 'authorized|true|true|' || pg_temp.tl_both('180.00', 'H', v_item) || '|0|-|-'
     or v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(s_r7t) || '. | -'
     or pg_temp.tl_money(s_r7t) is distinct from v_cov or pg_temp.tl_live(s_r7t) is distinct from '0|-|-' then
    fails := fails || coalesce('[R7S a $200 line was restored for a visit both of whose sign-offs cover $180: ' || coalesce(v_txt2, '-') || ' / ' || coalesce(v_txt, '-') || ' / ' || coalesce(j2::text, '-') || '] ', '[R7S (failed; its message had a NULL)] ');
  end if;

  -- ---- R7T: D22 a rejected claim: PatR7b's space visit signed from the claims list and billed; its draft deleted (legs
  --      cleared, claim reopened), the claim rejected (now allowed: on no live invoice), then both legs given on its shift
  --      (authorised; billing refuses a rejected claim): the restore is refused, as billing would refuse it
  s_r7u := pg_temp.tl_visit(v_t, v_patr7b, v_plan7b, v_e_r7s, v_ent, d7 + 8, '07:00', '09:00', v_item, null);
  select id into c_r7u from public.subcontractor_shift_claims where shift_id = s_r7u;
  update public.subcontractor_shift_claims set status = 'pending_review' where id = c_r7u and status = 'draft';
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_r7u, null);
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_sign(c_r7u, null);
  perform pg_temp.tl_su();
  select l.invoice_id into v_inv17 from public.invoice_shift_links l where l.shift_id = s_r7u and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv17;
  v_txt3 := pg_temp.tl_try(format('select public.review_subcontractor_claim(%L, ''reject'', null, null, null, ''tl round 7'')', c_r7u));
  j := pg_temp.tl_leg(s_r7u, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j2 := pg_temp.tl_leg(s_r7u, 'provider');
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv17));
  perform pg_temp.tl_su();
  if c_r7u is null or v_inv17 is null or v_txt3 is distinct from 'ALLOWED'
     or (select status from public.subcontractor_shift_claims where id = c_r7u) is distinct from 'rejected'
     or j2->>'status' is distinct from 'authorized' or j2->'billing'->>'reason' is distinct from 'claim_rejected'
     or v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(s_r7u) || '. | -'
     or pg_temp.tl_live(s_r7u) is distinct from '0|-|-' then
    fails := fails || coalesce('[R7T a deleted invoice was restored with a visit whose claim was rejected: ' || coalesce(v_txt3, '-') || ' / ' || coalesce(j2::text, '-') || ' / ' || coalesce(v_txt, '-') || '] ', '[R7T (failed; its message had a NULL)] ');
  end if;

  -- ---- R7U: D22 a subcontractor's delivery moved to an in-house worker stays the subcontractor's: PatR7b's P1 visit
  --      signed, delivered and billed; its draft deleted and its worker changed to an in-house one (the sign-offs
  --      cleared; P1 is still recorded as the deliverer): the restore is refused (two-person control), not let through
  --      as an in-house visit
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7v, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7v, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7v, 2);
  j := public.bill_completed_shift(s_r7v, null);
  select l.invoice_id into v_inv18 from public.invoice_shift_links l where l.shift_id = s_r7v and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv18;
  update public.client_shifts set employee_id = v_e_r7in where id = s_r7v;
  perform pg_temp.tl_su();
  v_txt2 := pg_temp.tl_legs(s_r7v) || '|' || ((select delivered_provider_id from public.client_shifts where id = s_r7v) is not distinct from v_prov1)::text;
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv18));
  perform pg_temp.tl_su();
  if v_inv18 is null or v_txt2 is distinct from 'pending|false|false|true'
     or v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(s_r7v) || '. | -'
     or pg_temp.tl_live(s_r7v) is distinct from '0|-|-' then
    fails := fails || coalesce('[R7U a subcontractor''s delivery moved to an in-house worker was restored unsigned: ' || coalesce(v_txt2, '-') || ' / ' || coalesce(v_txt, '-') || '] ', '[R7U (failed; its message had a NULL)] ');
  end if;

  -- ---- R7V: D21 the second sign-off compares the other leg's own cover in full: (a) the same $100 and item but another
  --      unit (the coordinator's cover moved to per occurrence as postgres: a change no reset saw) clears it; (b) a held
  --      coordinator leg with no cover row at all (removed as postgres) is cleared too (failing closed); (c) a shift
  --      authorised by server code with no leg times gets a cover for each leg, what it bills
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7z1, 'coordinator'); j2 := pg_temp.tl_leg(s_r7z2, 'coordinator');
  perform pg_temp.tl_su();
  update public.shift_authorized_amounts set unit = 'E' where shift_id = s_r7z1 and leg = 'coordinator';
  delete from public.shift_authorized_amounts where shift_id = s_r7z2 and leg = 'coordinator';
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7z1, 'provider'); j2 := pg_temp.tl_leg(s_r7z2, 'provider');
  perform pg_temp.tl_su();
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price,
                                    segment, ndis_support_item_number, authorization_status)
  values (v_t, v_patr7, v_plan7, v_e_r7a, d7 + 70, '07:00', '09:00', 'scheduled', 100, 'ndis', v_item, 'authorized')
  returning id into s_r7z3;
  if j->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_r7z1) is distinct from 'pending|false|true'
     or pg_temp.tl_resets(s_r7z1, 'amount_at_sign_off') is distinct from 1
     or pg_temp.tl_covers(s_r7z1) is distinct from 'c=none;p=100.00|H|' || v_item then
    fails := fails || coalesce('[R7V(a) a second sign-off stood beside a first leg whose cover named another unit: ' || coalesce(j::text, '-') || ' / ' || pg_temp.tl_covers(s_r7z1) || '] ', '[R7V (failed; its message had a NULL)] ');
  end if;
  if j2->>'status' is distinct from 'pending' or pg_temp.tl_legs(s_r7z2) is distinct from 'pending|false|true'
     or pg_temp.tl_resets(s_r7z2, 'amount_at_sign_off') is distinct from 1 then
    fails := fails || coalesce('[R7V(b) a second sign-off stood beside a first leg with no cover: ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_legs(s_r7z2) || '] ', '[R7V (failed; its message had a NULL)] ');
  end if;
  if pg_temp.tl_covers(s_r7z3) is distinct from pg_temp.tl_both('200.00', 'H', v_item) then
    fails := fails || coalesce('[R7V(c) a shift authorised by server code with no leg times has no cover per leg: ' || pg_temp.tl_covers(s_r7z3) || '] ', '[R7V (failed; its message had a NULL)] ');
  end if;

  -- ---- R7W: D22 a mirror-client visit is never billed on an invoice line here: a legacy invoice of the legacy
  --      subcontractor's tenant (written as postgres, as before 20261029120000) holding a mirror visit with no claim and a
  --      worker with no provider link (nothing makes it look two-person), deleted, is not restored
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t1, v_m_pat, v_emp_b, d7 + 2, '07:00', '09:00', 'scheduled', 100, 'ndis', v_item) returning id into s_r7m1;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t1, 'TL-R7W-' || substr(md5(random()::text), 1, 8), 'draft', 200, 0, 200, 'manual') returning id into v_inv19;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order,
                                         support_item_number, unit, shift_id)
  values (v_t1, v_inv19, 'TL round 7 legacy mirror line', 2, 100, 0, d7 + 2, 1, v_item, 'H', s_r7m1) returning id into v_line7;
  insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id, line_item_id) values (v_t1, s_r7m1, v_inv19, v_line7);
  update public.invoices set deleted_at = now() where id = v_inv19;
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv19));
  if v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(s_r7m1) || '. | -'
     or exists (select 1 from public.subcontractor_shift_claims where shift_id = s_r7m1)
     or (select deleted_at from public.invoices where id = v_inv19) is null then
    fails := fails || coalesce('[R7W a deleted invoice holding a mirror-client visit was restored: ' || coalesce(v_txt, '-') || '] ', '[R7W (failed; its message had a NULL)] ');
  end if;
  -- R7W2: an authorisation with no recorded signers (authorised by its status alone: server code or a legacy row, no
  -- leg times) is not two sign-offs. PatR7b's P1 visit signed by both, delivered and billed; its draft deleted (the
  -- release keeps the legs: they cover $200); then its leg columns are emptied as postgres, the status left
  -- 'authorized'. The restore is refused with nothing changed, and (round 8, D25) the money point then bills it nothing:
  -- its status is cleared and it awaits re-authorisation
  s_r7w2 := pg_temp.tl_shift(v_t, v_patr7b, v_plan7b, v_e_r7a, null, d7 + 22, '07:00', '09:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7w2, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7w2, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7w2, 2);
  j := public.bill_completed_shift(s_r7w2, null);
  select l.invoice_id into v_inv20 from public.invoice_shift_links l where l.shift_id = s_r7w2 and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.invoices set deleted_at = now() where id = v_inv20;
  perform pg_temp.tl_su();
  update public.client_shifts
     set coordinator_authorized_by = null, coordinator_authorized_at = null, provider_authorized_by = null, provider_authorized_at = null
   where id = s_r7w2;
  v_txt2 := pg_temp.tl_legs(s_r7w2);
  v_cov := pg_temp.tl_money(s_r7w2);
  perform pg_temp.tl_as(v_adm);
  v_txt := pg_temp.tl_try_detail(format('update public.invoices set deleted_at = null where id = %L', v_inv20));
  perform pg_temp.tl_su();
  v_cov2 := pg_temp.tl_money(s_r7w2);
  j2 := public.bill_completed_shift(s_r7w2, null);
  if (j->>'total')::numeric is distinct from 200.00 or v_inv20 is null or v_txt2 is distinct from 'authorized|false|false'
     or v_txt is distinct from '23514 Re-sign these visits first, then bill them again: ' || pg_temp.tl_visit_label(s_r7w2) || '. | -'
     or v_cov is null or v_cov2 is distinct from v_cov or (select deleted_at from public.invoices where id = v_inv20) is null
     or j2->>'reason' is distinct from 'awaiting_reauthorisation' or pg_temp.tl_live(s_r7w2) is distinct from '0|-|-'
     or pg_temp.tl_legs(s_r7w2) is distinct from 'pending|false|false' then
    fails := fails || coalesce('[R7W2 a visit authorised with no recorded signers was restored or billed: ' || coalesce(j::text, '-') || ' / ' || coalesce(v_txt2, '-')
                               || ' / ' || coalesce(v_txt, '-') || ' / ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_live(s_r7w2) || '] ', '[R7W2 (failed; its message had a NULL)] ');
  end if;

  -- ---- R7K: D23 one whitespace rule: _support_item_code against the shared fixture list (the same JSON as
  --      src/test/fixtures/support-item-codes.json; a vitest check compares the two copies)
  v_codes := $support_item_codes$
{
  "_about": "Support item codes and how they are normalised: leading and trailing whitespace stripped exactly as String.prototype.trim strips it (TAB, LF, VT, FF, CR, SPACE, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF), an empty result is no item (null). Shared by the SQL rule public._support_item_code (supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql; this list is inlined in supabase/tests/subcontractor_claim_two_legs_regression.sql) and the Shift authorisations card (src/lib/subcontractor-claims.ts). Both copies must be the same JSON.",
  "cases": [
    {
      "name": "plain",
      "input": "01_011_0107_1_1",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "spaces around",
      "input": "  01_011_0107_1_1  ",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "tab after (verifier F1)",
      "input": "01_011_0107_1_1\t",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "tab before",
      "input": "\t01_011_0107_1_1",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "CR LF after",
      "input": "01_011_0107_1_1\r\n",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "LF before",
      "input": "\n01_011_0107_1_1",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "VT and FF",
      "input": "\u000b\f01_011_0107_1_1\u000b",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "NBSP around",
      "input": "\u00a001_011_0107_1_1\u00a0",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "BOM before",
      "input": "\ufeff01_011_0107_1_1",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "mixed",
      "input": " \t\u00a0\ufeff01_011_0107_1_1\r\n\u00a0 ",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "ideographic space",
      "input": "\u300001_011_0107_1_1\u3000",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "em space and thin space",
      "input": "\u200301_011_0107_1_1\u2009",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "ogham space mark",
      "input": "\u168001_011_0107_1_1",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "line and paragraph separators",
      "input": "01_011_0107_1_1\u2028\u2029",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "narrow NBSP and medium math space",
      "input": "\u202f01_011_0107_1_1\u205f",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "en quad and hair space",
      "input": "\u200001_011_0107_1_1\u200a",
      "normalised": "01_011_0107_1_1"
    },
    {
      "name": "inner spaces kept",
      "input": " TL R6 free text ",
      "normalised": "TL R6 free text"
    },
    {
      "name": "inner tab kept",
      "input": "01_011\t0107",
      "normalised": "01_011\t0107"
    },
    {
      "name": "inner NBSP kept",
      "input": "a\u00a0b",
      "normalised": "a\u00a0b"
    },
    {
      "name": "case kept",
      "input": " Ab_c ",
      "normalised": "Ab_c"
    },
    {
      "name": "empty is no item",
      "input": "",
      "normalised": null
    },
    {
      "name": "spaces only is no item",
      "input": "   ",
      "normalised": null
    },
    {
      "name": "whitespace only is no item",
      "input": "\t\r\n\u00a0\ufeff\u3000",
      "normalised": null
    },
    {
      "name": "null is no item",
      "input": null,
      "normalised": null
    },
    {
      "name": "NEL is not whitespace",
      "input": "\u0085x\u0085",
      "normalised": "\u0085x\u0085"
    },
    {
      "name": "zero-width space is not whitespace",
      "input": "\u200bx\u200b",
      "normalised": "\u200bx\u200b"
    },
    {
      "name": "Mongolian vowel separator is not whitespace",
      "input": "\u180ex",
      "normalised": "\u180ex"
    }
  ]
}
$support_item_codes$::jsonb;
  if jsonb_array_length(v_codes->'cases') is distinct from 27 then
    fails := fails || coalesce('[R7K the shared support item code list has ' || jsonb_array_length(v_codes->'cases') || ' cases, not 27] ', '[R7K (failed; its message had a NULL)] ');
  end if;
  for v_code in select e from jsonb_array_elements(v_codes->'cases') e loop
    if public._support_item_code(v_code->>'input') is distinct from (v_code->>'normalised') then
      fails := fails || coalesce('[R7K the support item code rule disagrees with the shared list on "' || (v_code->>'name') || '": '
                                 || coalesce(to_jsonb(public._support_item_code(v_code->>'input'))::text, 'null') || '] ', '[R7K (failed; its message had a NULL)] ');
    end if;
  end loop;
  -- ... and the PAPL lookup reads an item by it
  if public._papl_item_at(chr(160) || v_item || chr(9), d7) is distinct from v_item or public._papl_item_at(chr(9) || chr(12288), d7) is not null then
    fails := fails || coalesce('[R7K a padded PAPL item was not read as the item it names] ', '[R7K (failed; its message had a NULL)] ');
  end if;

  -- ---- R7L: D23 (verifier F1) a tab-padded and an NBSP/BOM-padded item sign from the card and bill once, on the item
  --      shown: the card lists the PAPL item (its name, hourly, $200); the coordinator sends the item the card shows, the
  --      PRTCAS operator's app the shift's raw text (one that doesn't trim): both are that item
  perform pg_temp.tl_as(v_mgr);
  select string_agg(coalesce(q.support_item_number, '-') || '|' || coalesce(q.support_item_name, '-') || '|' || q.unit || '|' || q.total, ',' order by q.shift_date)
    into v_txt from public.get_shifts_awaiting_authorization() q where q.shift_id in (s_r7l, s_r7m);
  j := pg_temp.tl_leg(s_r7l, 'coordinator');
  j2 := pg_temp.tl_leg(s_r7m, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  v_txt2 := pg_temp.tl_try(format('select public.authorize_shift(%L, ''provider'', true, null, 200, %L)', s_r7l, v_item || chr(9))) || '|'
            || pg_temp.tl_try(format('select public.authorize_shift(%L, ''provider'', true, null, 200, %L)', s_r7m, chr(160) || v_item || chr(160) || chr(65279)));
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7l, 2);
  perform pg_temp.tl_deliver(s_r7m, 2);
  j := public.bill_completed_shift(s_r7l, null);
  j2 := public.bill_completed_shift(s_r7m, null);
  j3 := public.bill_completed_shift(s_r7l, null);
  if v_txt is distinct from v_item || '|Assistance With Self-Care Activities - Standard - Weekday Daytime|H|200.00,'
                            || v_item || '|Assistance With Self-Care Activities - Standard - Weekday Daytime|H|200.00'
     or v_txt2 is distinct from 'ALLOWED|ALLOWED'
     or pg_temp.tl_covers(s_r7l) is distinct from pg_temp.tl_both('200.00', 'H', v_item)
     or pg_temp.tl_covers(s_r7m) is distinct from pg_temp.tl_both('200.00', 'H', v_item)
     or (j->>'total')::numeric is distinct from 200.00 or (j2->>'total')::numeric is distinct from 200.00
     or coalesce((j3->>'existing')::boolean, false) is distinct from true
     or pg_temp.tl_live(s_r7l) is distinct from '1|200.00|' || v_item or pg_temp.tl_live(s_r7m) is distinct from '1|200.00|' || v_item
     or (select string_agg(bl.funding_bucket_id::text || '/' || bl.amount, ',') from public.budget_ledger bl
          where bl.shift_id = s_r7m and bl.entry_type = 'debit') is distinct from v_bkt_core::text || '/200.00' then
    fails := fails || coalesce('[R7L a padded item did not sign from the card and bill once on the item shown: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-')
                               || ' / ' || pg_temp.tl_live(s_r7l) || ' / ' || pg_temp.tl_live(s_r7m) || '] ', '[R7L (failed; its message had a NULL)] ');
  end if;

  -- ---- R7M: D23 the shift-edit reset reads the item by the same rule: padding added to an authorised visit's item is no
  --      change (the sign-offs stay); a change of letter case is another item (cleared, 'support item')
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7n, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7n, 'provider');
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set ndis_support_item_number = 'tl r7 scope item' || chr(160) || chr(9) where id = s_r7n;
  perform pg_temp.tl_su();
  v_txt := pg_temp.tl_legs(s_r7n) || '|' || pg_temp.tl_resets(s_r7n, 'support item');
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set ndis_support_item_number = 'TL R7 SCOPE ITEM' where id = s_r7n;
  perform pg_temp.tl_su();
  if j->>'status' is distinct from 'authorized' or v_txt is distinct from 'authorized|true|true|0'
     or pg_temp.tl_legs(s_r7n) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r7n, 'support item') is distinct from 1 then
    fails := fails || coalesce('[R7M the shift-edit reset did not read the item by the one whitespace rule (padding is no change, case is): ' || coalesce(v_txt, '-') || ' / ' || pg_temp.tl_legs(s_r7n) || '] ', '[R7M (failed; its message had a NULL)] ');
  end if;

  -- ---- R7R: B03 / D23 the item's name by the same rule: a padded price-guide name and a padded PAPL name are trimmed, a
  --      blank one is no name; a price-guide item whose number is padded sets the unit (per occurrence, $100)
  perform pg_temp.tl_as(v_mgr);
  select string_agg(coalesce(q.support_item_number, '-') || '/' || coalesce(q.support_item_name, '-') || '/' || q.unit || '/' || q.total, ',' order by q.shift_date)
    into v_txt from public.get_shifts_awaiting_authorization() q where q.shift_id in (s_r7o, s_r7r, s_r7s, s_r7y);
  perform pg_temp.tl_su();
  if v_txt is distinct from 'TL_R7_PG_ITEM/TL round 7 padded name/E/100.00,TL_R7_PAPL_ITEM/TL round 7 PAPL name/H/200.00,TL_R7_BLANK_NAME/-/H/200.00,'
                            || 'TL_R7_PAPL_BLANK/TL round 7 tenant name/H/200.00' then
    fails := fails || coalesce('[R7R the list does not trim item names, or a padded price-guide item number did not set the unit: ' || coalesce(v_txt, '-') || '] ', '[R7R (failed; its message had a NULL)] ');
  end if;
  -- R7N: D23 the price-guide reset finds the visit of a padded price-guide item: its unit changes (Each -> Hour, as the
  -- tenant's import writes it), the per-occurrence sign-offs are cleared (price_guide)
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7o, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7o, 'provider');
  perform pg_temp.tl_su();
  v_cov := pg_temp.tl_legs(s_r7o) || '|' || pg_temp.tl_covers(s_r7o);
  s_r7w := pg_temp.tl_visit(v_t, v_patr7, v_plan7, v_e_r7s, v_ent, d7 + 58, '07:00', '09:00', 'TL_R7_PG_ITEM', null);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r7w, 'coordinator'); j2 := pg_temp.tl_leg(s_r7x, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7w, 'provider'); j2 := pg_temp.tl_leg(s_r7x, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7x, 2);
  j3 := public.bill_completed_shift(s_r7x, null);
  v_cov2 := pg_temp.tl_legs(s_r7w) || '|' || coalesce((select sc.status from public.subcontractor_shift_claims sc where sc.shift_id = s_r7w), 'no claim');
  update public.ndis_price_guide set unit = 'Hour' where tenant_id = v_t and support_item_number = 'TL_R7_PG_ITEM' || chr(9);
  if v_cov is distinct from 'authorized|true|true|' || pg_temp.tl_both('100.00', 'E', 'TL_R7_PG_ITEM')
     or pg_temp.tl_legs(s_r7o) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r7o, 'price_guide') is distinct from 1 then
    fails := fails || coalesce('[R7N a unit change of a padded price-guide item kept the per-occurrence sign-offs: ' || coalesce(v_cov, '-') || ' / ' || pg_temp.tl_legs(s_r7o) || '] ', '[R7N (failed; its message had a NULL)] ');
  end if;
  -- ... and of a staged space visit of it (claim draft: the staged-visit arm), and the billed visit's line has the
  -- price guide's GST treatment and unit
  if v_cov2 is distinct from 'authorized|true|true|draft'
     or pg_temp.tl_legs(s_r7w) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r7w, 'price_guide') is distinct from 1
     or (j3->>'total')::numeric is distinct from 100.00
     or (select string_agg(li.support_item_number || '/' || li.unit || '/' || coalesce(li.gst_treatment::text, '-'), ',') from public.invoice_line_items li
          join public.invoices i on i.id = li.invoice_id where li.shift_id = s_r7x and i.deleted_at is null) is distinct from 'TL_R7_PG_ITEM/E/gst_free' then
    fails := fails || coalesce('[R7N a staged visit of a padded price-guide item kept its sign-offs, or its billing missed the price guide row: ' || coalesce(v_cov2, '-') || ' / ' || pg_temp.tl_legs(s_r7w) || ' / ' || coalesce(j3::text, '-') || '] ', '[R7N (failed; its message had a NULL)] ');
  end if;

  -- ---- R7P: D24 (verifier F2, R05) a space visit with no support item, signed by both people from the claims list (the
  --      review sends '' for "no item"): authorised and billed once, each leg's cover with no item, both audit rows ''
  s_r7p := pg_temp.tl_visit(v_t, v_patr7, v_plan7, v_e_r7s, v_ent, d7 + 56, '07:00', '09:00', null, null);
  select id into c_r7p from public.subcontractor_shift_claims where shift_id = s_r7p;
  -- (the subcontractor's submit, as postgres: its draft subcontractor invoice can hold other pins' draft claims)
  update public.subcontractor_shift_claims set status = 'pending_review' where id = c_r7p and status = 'draft';
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_sign(c_r7p, null);
  perform pg_temp.tl_as(v_adm);
  j2 := pg_temp.tl_sign(c_r7p, null);
  perform pg_temp.tl_su();
  if c_r7p is null or j->>'status' is distinct from 'leg_recorded' or j2->>'status' is distinct from 'authorized'
     or pg_temp.tl_covers(s_r7p) is distinct from pg_temp.tl_both('200.00', 'H', '')
     or (select string_agg(coalesce(l.new_data->>'seen_item', 'null'), ',' order by l.new_data->>'role') from public.audit_logs l
          where l.entity_id = s_r7p and l.action = 'shift_authorization_leg') is distinct from ','
     or pg_temp.tl_live(s_r7p) is distinct from '1|200.00|-'
     or (select status from public.subcontractor_shift_claims where id = c_r7p) is distinct from 'authorized' then
    fails := fails || coalesce('[R7P a space visit with no item was not signed from the claims list and billed once: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_covers(s_r7p) || '] ', '[R7P (failed; its message had a NULL)] ');
  end if;

  -- ---- R7Q: D24 (verifier F3, C07) items are compared exactly, letter case included: the card's item in another case
  --      is item_changed; an item whose case changes while invoiced (the sign-offs stay) clears them when the line is
  --      removed (invoice_removed)
  perform pg_temp.tl_as(v_mgr);
  v_txt := pg_temp.tl_try(format('select public.authorize_shift(%L, ''coordinator'', true, null, 200, ''TL R7 CASE ITEM'')', s_r7q));
  j := pg_temp.tl_leg(s_r7q, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r7q, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r7q, 2);
  j2 := public.bill_completed_shift(s_r7q, null);
  select l.line_item_id into v_line6 from public.invoice_shift_links l where l.shift_id = s_r7q and l.released_at is null;
  perform pg_temp.tl_as(v_mgr);
  update public.client_shifts set ndis_support_item_number = 'TL R7 CASE ITEM' where id = s_r7q;
  perform pg_temp.tl_su();
  v_txt2 := pg_temp.tl_legs(s_r7q);
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.remove_weekly_invoice_line(v_line6, 'tl round 7 case');
  exception when others then fails := fails || coalesce('[R7Q fixture: the line could not be removed: ' || sqlerrm || '] ', '[R7Q (failed; its message had a NULL)] '); end;
  perform pg_temp.tl_su();
  if v_txt is distinct from '23514 item_changed' or (j2->>'total')::numeric is distinct from 200.00
     or v_txt2 is distinct from 'authorized|true|true'
     or pg_temp.tl_legs(s_r7q) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r7q, 'invoice_removed') is distinct from 1 then
    fails := fails || coalesce('[R7Q an item compared ignoring its letter case: ' || coalesce(v_txt, '-') || ' / ' || coalesce(v_txt2, '-') || ' / ' || pg_temp.tl_legs(s_r7q) || '] ', '[R7Q (failed; its message had a NULL)] ');
  end if;

  -- =================================================================================================================
  -- Review round 8 (verifier F1, F2; decisions D25, D26). More PatR7 visits, in weeks 5 and 6 from d7.
  -- ---- R8A: D25 (verifier F1, L05) a status without legs is not a sign-off, at the money point: P1's visit delivered
  --      (2 h, $200, pending), then authorised by its status alone as postgres (server code or a legacy row: no leg
  --      times; the leg trigger records a $200 cover per leg). Billing bills nothing: the status is cleared
  --      (amount_at_billing) and the visit awaits re-authorisation (no liability, no unauthorised-delivery alert); Invoicing
  --      (bill selected) bills nothing
  s_r8a := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 37, '07:00', '09:00', v_item);
  perform pg_temp.tl_deliver(s_r8a, 2);
  update public.client_shifts set authorization_status = 'authorized' where id = s_r8a;
  v_cov := pg_temp.tl_legs(s_r8a) || '|' || pg_temp.tl_covers(s_r8a);
  j := public.bill_completed_shift(s_r8a, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := public.bill_selected_shifts(array[s_r8a]);
  perform pg_temp.tl_su();
  if v_cov is distinct from 'authorized|false|false|' || pg_temp.tl_both('200.00', 'H', v_item)
     or j->>'billed' is distinct from 'false' or j->>'reason' is distinct from 'awaiting_reauthorisation'
     or (j2->>'billed')::int is distinct from 0
     or pg_temp.tl_legs(s_r8a) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r8a, 'amount_at_billing') is distinct from 1
     or not exists (select 1 from public.shift_awaiting_reauthorisation m where m.shift_id = s_r8a)
     or (select coalesce(cs.subcontractor_liability, false) from public.client_shifts cs where cs.id = s_r8a) is distinct from false
     or exists (select 1 from public.shift_alerts sa where sa.shift_id = s_r8a and sa.alert_type = 'unauthorized_subcontractor')
     or pg_temp.tl_live(s_r8a) is distinct from '0|-|-' or pg_temp.tl_billed(s_r8a) is distinct from '0|0|0|0' then
    fails := fails || coalesce('[R8A a visit authorised by its status alone was billed, or not left awaiting re-authorisation: ' || coalesce(v_cov, '-') || ' / ' || coalesce(j::text, '-')
                               || ' / ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_legs(s_r8a) || ' / ' || pg_temp.tl_live(s_r8a) || ' / ' || pg_temp.tl_billed(s_r8a) || '] ', '[R8A (failed; its message had a NULL)] ');
  end if;
  -- ---- R8B: D25 the verifier's L05 sequence: P1's visit authorised by its status alone as postgres before the visit
  --      ($200 covers); the worker checks in and out 20 minutes late (2.33 h = $233, which the roster guard accepts):
  --      the status is cleared once (attendance) and the visit awaits re-authorisation; billing and Invoicing bill nothing
  s_r8b := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 38, '07:00', '09:00', v_item);
  update public.client_shifts set authorization_status = 'authorized' where id = s_r8b;
  v_att := pg_temp.tl_checkin(s_r8b);
  perform pg_temp.tl_checkout(v_att, 2.33);
  update public.client_shifts set status = 'completed', completed_at = now() where id = s_r8b;
  j := public.bill_completed_shift(s_r8b, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := public.bill_selected_shifts(array[s_r8b]);
  perform pg_temp.tl_su();
  if j->>'reason' is distinct from 'awaiting_reauthorisation' or (j2->>'billed')::int is distinct from 0
     or pg_temp.tl_legs(s_r8b) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r8b, 'attendance') is distinct from 1
     or not exists (select 1 from public.shift_awaiting_reauthorisation m where m.shift_id = s_r8b)
     or pg_temp.tl_live(s_r8b) is distinct from '0|-|-' or pg_temp.tl_billed(s_r8b) is distinct from '0|0|0|0' then
    fails := fails || coalesce('[R8B a visit authorised by its status alone was billed above its covers after a late check-out: ' || coalesce(j::text, '-') || ' / ' || coalesce(j2::text, '-')
                               || ' / ' || pg_temp.tl_legs(s_r8b) || ' / ' || pg_temp.tl_live(s_r8b) || ' / ' || pg_temp.tl_billed(s_r8b) || '] ', '[R8B (failed; its message had a NULL)] ');
  end if;
  -- ---- R8C: D25 a staged space visit: the space worker's visit delivered, its claim submitted (pending_review, as
  --      postgres), then its status set to 'authorized' as postgres. Billing bills nothing (awaiting_claim_review; the
  --      status cleared, amount_at_billing); the two sign-offs from the claims list then bill it once at $200
  s_r8c := pg_temp.tl_visit(v_t, v_patr7, v_plan7, v_e_r7s, v_ent, d7 + 39, '07:00', '09:00', v_item, null);
  select id into c_r8c from public.subcontractor_shift_claims where shift_id = s_r8c;
  update public.subcontractor_shift_claims set status = 'pending_review' where id = c_r8c and status = 'draft';
  update public.client_shifts set authorization_status = 'authorized' where id = s_r8c;
  j := public.bill_completed_shift(s_r8c, null);
  v_txt := pg_temp.tl_legs(s_r8c) || '|' || pg_temp.tl_live(s_r8c);
  perform pg_temp.tl_as(v_mgr);
  j2 := pg_temp.tl_sign(c_r8c, null);
  perform pg_temp.tl_as(v_adm);
  j3 := pg_temp.tl_sign(c_r8c, null);
  perform pg_temp.tl_su();
  if c_r8c is null or j->>'reason' is distinct from 'awaiting_claim_review' or v_txt is distinct from 'pending|false|false|0|-|-'
     or pg_temp.tl_resets(s_r8c, 'amount_at_billing') is distinct from 1
     or j2->>'status' is distinct from 'leg_recorded' or j3->>'status' is distinct from 'authorized'
     or pg_temp.tl_live(s_r8c) is distinct from '1|200.00|' || v_item
     or (select status from public.subcontractor_shift_claims where id = c_r8c) is distinct from 'authorized' then
    fails := fails || coalesce('[R8C a staged space visit authorised by its status alone was billed, or two sign-offs did not bill it once: ' || coalesce(j::text, '-') || ' / ' || coalesce(v_txt, '-')
                               || ' / ' || coalesce(j2::text, '-') || ' / ' || coalesce(j3::text, '-') || ' / ' || pg_temp.tl_live(s_r8c) || '] ', '[R8C (failed; its message had a NULL)] ');
  end if;
  -- ---- R8D: D25 an in-house visit keeps BR-1: delivered, then authorised by its status alone as postgres; billing
  --      bills its $200 unsigned, as for any in-house visit, and clears the status (amount_at_billing)
  s_r8d := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7in, null, d7 + 40, '07:00', '09:00', v_item);
  perform pg_temp.tl_deliver(s_r8d, 2);
  update public.client_shifts set authorization_status = 'authorized' where id = s_r8d;
  j := public.bill_completed_shift(s_r8d, null);
  if (j->>'total')::numeric is distinct from 200.00 or pg_temp.tl_live(s_r8d) is distinct from '1|200.00|' || v_item
     or pg_temp.tl_legs(s_r8d) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r8d, 'amount_at_billing') is distinct from 1 then
    fails := fails || coalesce('[R8D an in-house visit authorised by its status alone was not billed under BR-1, or kept the status: ' || coalesce(j::text, '-') || ' / ' || pg_temp.tl_legs(s_r8d)
                               || ' / ' || pg_temp.tl_live(s_r8d) || '] ', '[R8D (failed; its message had a NULL)] ');
  end if;
  -- ---- R8E: D25 at the release: P1's visit signed by both on the card, delivered and billed ($200); its leg columns are
  --      then emptied as postgres while it is invoiced, the status left 'authorized' (a legacy row authorised by its
  --      status alone). The manager removes its line: the release clears the status (invoice_removed) and the visit
  --      awaits re-authorisation; Invoicing (bill selected) bills it nothing
  s_r8e := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 41, '07:00', '09:00', v_item);
  perform pg_temp.tl_as(v_mgr);
  j := pg_temp.tl_leg(s_r8e, 'coordinator');
  perform pg_temp.tl_as(v_adm);
  j := pg_temp.tl_leg(s_r8e, 'provider');
  perform pg_temp.tl_su();
  perform pg_temp.tl_deliver(s_r8e, 2);
  j := public.bill_completed_shift(s_r8e, null);
  select l.line_item_id into v_line8 from public.invoice_shift_links l where l.shift_id = s_r8e and l.released_at is null;
  update public.client_shifts
     set coordinator_authorized_by = null, coordinator_authorized_at = null, provider_authorized_by = null, provider_authorized_at = null
   where id = s_r8e;
  v_txt := pg_temp.tl_legs(s_r8e) || '|' || pg_temp.tl_live(s_r8e);
  perform pg_temp.tl_as(v_mgr);
  begin
    perform public.remove_weekly_invoice_line(v_line8, 'tl round 8 removal');
  exception when others then fails := fails || coalesce('[R8E fixture: the line could not be removed: ' || sqlerrm || '] ', '[R8E (failed; its message had a NULL)] '); end;
  j2 := public.bill_selected_shifts(array[s_r8e]);
  perform pg_temp.tl_su();
  if (j->>'total')::numeric is distinct from 200.00 or v_txt is distinct from 'authorized|false|false|1|200.00|' || v_item
     or pg_temp.tl_legs(s_r8e) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r8e, 'invoice_removed') is distinct from 1
     or not exists (select 1 from public.shift_awaiting_reauthorisation m where m.shift_id = s_r8e)
     or (j2->>'billed')::int is distinct from 0 or pg_temp.tl_live(s_r8e) is distinct from '0|-|-' then
    fails := fails || coalesce('[R8E a visit authorised by its status alone kept it through the release, or was billed again: ' || coalesce(j::text, '-') || ' / ' || coalesce(v_txt, '-')
                               || ' / ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_legs(s_r8e) || ' / ' || pg_temp.tl_live(s_r8e) || '] ', '[R8E (failed; its message had a NULL)] ');
  end if;
  -- ---- R8F: D25 one sign-off and a status is still one sign-off: P1's visit delivered ($200); the coordinator signs it
  --      on the card; then its status is set to 'authorized' as postgres (the PRTCAS leg held by the status alone; the
  --      leg trigger records a $200 cover for it). Billing bills nothing: both legs cleared (amount_at_billing), awaiting
  --      re-authorisation; Invoicing (bill selected) bills nothing
  s_r8f := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 45, '07:00', '09:00', v_item);
  perform pg_temp.tl_deliver(s_r8f, 2);
  perform pg_temp.tl_as(v_mgr);
  j3 := pg_temp.tl_leg(s_r8f, 'coordinator');
  perform pg_temp.tl_su();
  update public.client_shifts set authorization_status = 'authorized' where id = s_r8f;
  v_cov := pg_temp.tl_legs(s_r8f) || '|' || pg_temp.tl_covers(s_r8f);
  j := public.bill_completed_shift(s_r8f, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := public.bill_selected_shifts(array[s_r8f]);
  perform pg_temp.tl_su();
  if j3->>'status' is distinct from 'pending' or v_cov is distinct from 'authorized|true|false|' || pg_temp.tl_both('200.00', 'H', v_item)
     or j->>'reason' is distinct from 'awaiting_reauthorisation' or (j2->>'billed')::int is distinct from 0
     or pg_temp.tl_legs(s_r8f) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r8f, 'amount_at_billing') is distinct from 1
     or not exists (select 1 from public.shift_awaiting_reauthorisation m where m.shift_id = s_r8f)
     or pg_temp.tl_live(s_r8f) is distinct from '0|-|-' or pg_temp.tl_billed(s_r8f) is distinct from '0|0|0|0' then
    fails := fails || coalesce('[R8F a visit with one sign-off and an authorised status was billed: ' || coalesce(j3::text, '-') || ' / ' || coalesce(v_cov, '-') || ' / ' || coalesce(j::text, '-')
                               || ' / ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_legs(s_r8f) || ' / ' || pg_temp.tl_live(s_r8f) || ' / ' || pg_temp.tl_billed(s_r8f) || '] ', '[R8F (failed; its message had a NULL)] ');
  end if;
  -- ---- R8H: the mirror of R8F (verifier S03): P1's visit delivered ($200); the PRTCAS operator signs it on the card; then
  --      its status is set to 'authorized' as postgres (the coordinator leg held by the status alone). Billing bills
  --      nothing: both legs cleared (amount_at_billing), awaiting re-authorisation; Invoicing (bill selected) bills nothing
  s_r8h := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7a, null, d7 + 71, '07:00', '09:00', v_item);
  perform pg_temp.tl_deliver(s_r8h, 2);
  perform pg_temp.tl_as(v_adm);
  j3 := pg_temp.tl_leg(s_r8h, 'provider');
  perform pg_temp.tl_su();
  update public.client_shifts set authorization_status = 'authorized' where id = s_r8h;
  v_cov := pg_temp.tl_legs(s_r8h);
  j := public.bill_completed_shift(s_r8h, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := public.bill_selected_shifts(array[s_r8h]);
  perform pg_temp.tl_su();
  if j3->>'status' is distinct from 'pending' or v_cov is distinct from 'authorized|false|true'
     or j->>'reason' is distinct from 'awaiting_reauthorisation' or (j2->>'billed')::int is distinct from 0
     or pg_temp.tl_legs(s_r8h) is distinct from 'pending|false|false' or pg_temp.tl_resets(s_r8h, 'amount_at_billing') is distinct from 1
     or not exists (select 1 from public.shift_awaiting_reauthorisation m where m.shift_id = s_r8h)
     or pg_temp.tl_live(s_r8h) is distinct from '0|-|-' or pg_temp.tl_billed(s_r8h) is distinct from '0|0|0|0' then
    fails := fails || coalesce('[R8H a visit with only the PRTCAS sign-off and an authorised status was billed: ' || coalesce(j3::text, '-') || ' / ' || coalesce(v_cov, '-') || ' / ' || coalesce(j::text, '-')
                               || ' / ' || coalesce(j2::text, '-') || ' / ' || pg_temp.tl_legs(s_r8h) || ' / ' || pg_temp.tl_live(s_r8h) || ' / ' || pg_temp.tl_billed(s_r8h) || '] ', '[R8H (failed; its message had a NULL)] ');
  end if;
  -- ---- R8G: D26 (verifier F2, A19) the second sign-off compares the other leg's item exactly, letter case included: an
  --      in-house visit on 'TL R8 Ab_Case' billed unsigned (BR-1); the coordinator signs it on that item; its item
  --      becomes 'TL R8 AB_CASE' while it is invoiced (the leg stays); the PRTCAS operator signs 'TL R8 AB_CASE': the
  --      coordinator's leg is cleared (amount_at_sign_off, by the operator) and this is a first leg (pending)
  s_r8g := pg_temp.tl_shift(v_t, v_patr7, v_plan7, v_e_r7in, null, d7 + 44, '07:00', '09:00', 'TL R8 Ab_Case');
  perform pg_temp.tl_deliver(s_r8g, 2);
  j := public.bill_completed_shift(s_r8g, null);
  perform pg_temp.tl_as(v_mgr);
  j2 := pg_temp.tl_leg(s_r8g, 'coordinator');
  update public.client_shifts set ndis_support_item_number = 'TL R8 AB_CASE' where id = s_r8g;
  perform pg_temp.tl_su();
  v_cov := pg_temp.tl_legs(s_r8g) || '|' || pg_temp.tl_covers(s_r8g);
  perform pg_temp.tl_as(v_adm);
  j3 := pg_temp.tl_leg(s_r8g, 'provider');
  perform pg_temp.tl_su();
  if (j->>'total')::numeric is distinct from 200.00 or j2->>'status' is distinct from 'pending'
     or v_cov is distinct from 'pending|true|false|c=200.00|H|TL R8 Ab_Case;p=none'
     or j3->>'status' is distinct from 'pending' or (j3->>'coordinator_done')::boolean is distinct from false
     or pg_temp.tl_legs(s_r8g) is distinct from 'pending|false|true'
     or pg_temp.tl_covers(s_r8g) is distinct from 'c=none;p=200.00|H|TL R8 AB_CASE'
     or (select count(*) from public.audit_logs where entity_id = s_r8g and action = 'shift_authorization_reset'
           and new_data->'changed' = '["amount_at_sign_off"]'::jsonb and user_id = v_adm) is distinct from 1::bigint then
    fails := fails || coalesce('[R8G a second sign-off stood beside a first leg on the same item in another letter case: ' || coalesce(v_cov, '-') || ' / ' || coalesce(j3::text, '-')
                               || ' / ' || pg_temp.tl_legs(s_r8g) || ' / ' || pg_temp.tl_covers(s_r8g) || '] ', '[R8G (failed; its message had a NULL)] ');
  end if;

  -- ---- W2: the sweeper does not scan staged-not-ready or mirror visits ---------------------------------------------------
  -- After one run everything billable is billed, so a second run scans only what it skips. Taking our not-ready staged
  -- visits and mirror visits out of its reach must not change that count: it never scanned them.
  perform public.bill_unbilled_completed_shifts(100000);
  j := public.bill_unbilled_completed_shifts(100000);
  update public.client_shifts set status = 'cancelled'
   where id in (sp4, sp6, sp7, sp8, sp11, ms2, ms3, ms4, ms5, ms6, ms7, ms8, ms9, ms11, ms12, ms13, ms15, ms20,
                sp_d, sp_pg, sp_pg2, sp_mv, ms23, ms24, ms25, ms26,
                -- round 3 (S4): a draft claim's visit signed on its shift
                s_s4,
                -- round 4 (D8, R5): a subcontractor's shift awaiting re-authorisation
                s_r1_late) and status = 'completed';
  j2 := public.bill_unbilled_completed_shifts(100000);
  if (j->>'scanned')::int is distinct from (j2->>'scanned')::int then
    fails := fails || coalesce('[W2 the sweeper scans staged-not-ready or mirror visits (' || (j->>'scanned') || ' vs ' || (j2->>'scanned') || ')] ', '[W2 (failed; its message had a NULL)] ');
  end if;
  -- R5e: an in-house shift whose legs a reset cleared needs nobody's sign-off to bill: the sweeper billed it (2.4 h)
  if (select round(sum(li.quantity * li.unit_price), 2) from public.invoice_line_items li join public.invoices i on i.id = li.invoice_id
       where li.shift_id = s_r5e and i.deleted_at is null) is distinct from 240.00
     or pg_temp.tl_legs(s_r5e) is distinct from 'pending|false|false' then
    fails := fails || coalesce('[R5e the sweeper did not bill an in-house shift whose legs a reset cleared: ' || pg_temp.tl_legs(s_r5e) || '] ', '[R5e (failed; its message had a NULL)] ');
  end if;

  if fails is distinct from '' then raise exception 'subcontractor claim two legs regression: %', coalesce(fails, 'a failure message was NULL'); end if;
  raise notice 'subcontractor claim two legs regression: all pins hold';
end $$;

rollback;
