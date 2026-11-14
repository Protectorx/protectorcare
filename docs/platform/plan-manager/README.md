# Plan manager

These pages are for plan-management firms: owners, admins and other members of a firm that manages
participants' NDIS plans. They cover onboarding a plan-managed client, receiving and entering provider
invoices, deciding them on the Claims board, checking validation and risk, claiming from the NDIA, paying
providers and sending participant statements. ProtectorCare doesn't send claims to the NDIA: you export a
bulk claim file, upload it in myplace yourself and import the results file back. It doesn't send money
either: you pay providers from your own bank and record the payment.

Help persona: plan_manager. The guides on these pages are generated into
`src/lib/help/generated/plan-manager.ts` by `npm run docs:guides -- plan-manager`. Getting around the firm
workspace, the Organisation page and the Team page are covered in `firms/`.

## Pages

| Page | What it covers |
|---|---|
| [Onboarding plan-managed clients](onboard-clients.md) | Sending a new client's details, NDIS plan and plan budgets to the provider (with the plan read for you), and withdrawing a request the provider hasn't decided yet. |
| [Invoice intake](invoice-intake.md) | Adding a provider invoice by upload, the firm's email intake address, checking and entering an invoice onto the Claims board, rejecting an invoice, dismissing a duplicate copy, and reading an invoice again. |
| [Claims board, validation and risk review](claims-board-validation-and-risk.md) | The five lanes of the Claims board, approving, querying or rejecting an invoice (with the affiliated-provider disclosure), sending back an invoice from a PRTCAS subcontractor, validation results, and holding or clearing a risk-flagged invoice. |
| [Claiming from the NDIA](ndia-claiming.md) | Drafting claim lines from an approved invoice, exporting a bulk claim file for myplace, withdrawing a draft line, downloading a batch again, importing NDIA payment results, and working through NDIA rejections. |
| [Remittance and provider payments](remittance-and-provider-payments.md) | Checking NDIA payments against your claims, investigating unmatched remittance lines, paying providers with a payment run, cancelling a run, and the remittance advice for a run or for one paid invoice. |
| [Participant statements](participant-statements.md) | Building a participant's plan statement, emailing it, printing or downloading it, and the list of statements sent. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
the first digit is the page (1 onboard-clients, 2 invoice-intake, 3 claims-board-validation-and-risk,
4 ndia-claiming, 5 remittance-and-provider-payments, 6 participant-statements) and the second counts within
that page. Everything here was traced in the repository's code at commit 444becf, not run against a live
database. Entries marked *Not cited* are recorded here only.

### Onboarding plan-managed clients

- NEW-plan-manager-11: Withdrawing a request the provider has already decided (the list was loaded before
  the decision) shows "Only your firm’s owners and admins can do this.", which suggests a permissions
  problem. The client already maps `already_decided` to "This request has already been decided.", but the
  server never raises it. Evidence: `supabase/migrations/20260926120000_pm_workspace.sql`
  withdraw_pm_onboarding (`where r.id = _request_id and r.status = 'submitted'`, then
  `if not found then raise exception 'not_authorised'`); `src/lib/pm-workspace.ts` `already_decided`.
- NEW-plan-manager-12: The NDIS number read from the plan is shown as "NDIS number on the plan: {n} (the
  provider records it when they confirm)." It isn't sent with the request (no column or RPC parameter), and
  confirming doesn't capture it or write it to the client record, so the provider has to key it again from
  the plan. Evidence: `src/components/entities/pm/PlanExtractionReview.tsx`; submit_pm_onboarding in
  `supabase/migrations/20260930010100_pm_gaps_review.sql`; decide_pm_onboarding's clients insert in
  `supabase/migrations/20260926120000_pm_workspace.sql` (no `ndis_number`).
- NEW-plan-manager-13: A Word (.docx) plan can be read with **Read details from the plan** but can't be
  sent: the form only accepts a PDF or an image. The file box has no clear button, so the only way to drop
  the file is to cancel the whole form. Evidence: `src/lib/plan-extraction.ts` canExtractPlan (.pdf/.docx);
  `src/lib/pm-workspace.ts` onboardingProblems (`/^(application\/pdf|image\/)/`);
  `src/components/entities/pm/PmWorkspaceSections.tsx` (`accept="application/pdf,image/*"`).
- NEW-plan-manager-14: The "Plan budgets not loaded" note sent to the plan manager ends "— check the budgets
  on the client record", but a firm that only does plan management has no Plan & budgets section, so it
  can't make that check. Evidence: `supabase/migrations/20260930010100_pm_gaps_review.sql`
  tg_pm_onboarding_load_budgets; `src/lib/entity-sections.ts` scShared (false when the firm has PM but not SC).
- NEW-plan-manager-15: "Every budget needs an amount above zero." is also shown for an amount above
  $5,000,000, which the message doesn't mention. Evidence: `src/lib/pm-workspace.ts` onboardingProblems
  (`Number(b.amount) > 5_000_000`); `supabase/migrations/20260930010100_pm_gaps_review.sql` `v_amt > 5000000`.

### Invoice intake

- NEW-plan-manager-21: Invoices entered through Invoice intake are never linked to a provider record, so
  the affiliated-provider disclosure on the Claims board and the affiliated-provider risk signal never apply
  to them, even when the provider is affiliated with the umbrella. The PRTCAS-subcontractor send-back still
  works, because it also matches on ABN. Evidence: `pm_invoice_intake.matched_provider_id` is written only by
  the legacy convert_pm_intake_to_invoice (revoked in
  `supabase/migrations/20261021110000_revoke_legacy_convert_pm_intake.sql`); resolve_invoice_provider in
  `supabase/migrations/20260929040000_weekly_participant_invoices.sql` falls back to
  `pi.matched_provider_id` (null), so `pm_invoice_reviews.provider_affiliated` is false;
  `supabase/migrations/20260928110000_pm_design.sql` (`'code','affiliated','weight',15` reads
  `r.provider_affiliated`).
- NEW-plan-manager-22: The line under the **Invoice intake** heading says details are "read and matched
  automatically". Nothing matches the participant or the provider, and an emailed invoice isn't read at all
  until someone clicks **Read again**. Evidence: `src/lib/entity-sections.ts` (description of `invoices`);
  save_pm_intake_extraction in `supabase/migrations/20261019110100_pm_intake_duplicates.sql` sets no
  participant or provider; only `src/components/entities/PmInvoiceIntakePanel.tsx` calls
  extract-provider-invoice.
- NEW-plan-manager-23: An emailed invoice document can be opened or read only once its malware scan is
  `clean`. With no malware scanner configured, scan-upload records `error`, so emailed documents would stay
  unopenable and unreadable for good, while the card only says "once malware scanning has passed it".
  Evidence: pm_invoices_entity_read policy in `supabase/migrations/20260806100000_pm_invoice_intake.sql` and
  `supabase/functions/extract-provider-invoice/index.ts` both require `clean` for emailed documents;
  `supabase/functions/_shared/av.ts` (`AV_PROVIDER unset → { status: "unconfigured" }`);
  `supabase/functions/scan-upload/index.ts` writes `error` for anything not clean or infected.
- NEW-plan-manager-24: If an upload fails after the intake card is created, an empty card (no document) is
  left in Invoice intake and has to be rejected by hand. Evidence:
  `src/components/entities/PmInvoiceIntakePanel.tsx` upload mutation (create_pm_invoice_intake first, then
  the storage upload, then attach_pm_intake_file; a later failure throws without removing the row).
- NEW-plan-manager-25: *Not cited.* A failed read, or a missing reader, is never saved to the intake card.
  So the card texts "Automatic reading isn’t configured…" and "Couldn’t be read automatically (…)", and the
  Claims board tag "Read failed — enter manually", appear only for emails with no attachment, never for
  uploads. Evidence: `supabase/functions/extract-provider-invoice/index.ts` calls save_pm_intake_extraction
  only with status `ok`; `src/components/entities/PmInvoiceIntakePanel.tsx` and `src/lib/pm-claims-board.ts`
  check for `unavailable`/`failed`.
- NEW-plan-manager-26: Invoices rejected at intake stay on the Claims board under **Exceptions** ("Rejected at
  intake") for good: unlike invoices rejected on the board, they never drop off after 30 days. Evidence:
  `src/lib/pm-claims-board.ts` buildPmBoard (`if (i.status === "rejected")` pushes to `exceptions` with no age
  filter); get_pm_intake_queue returns every status.

### Claims board, validation and risk review

- NEW-plan-manager-31: **Query** and **Send back — bill via PRTCAS** on the Claims board send nothing to the
  provider, although the card's tag reads "Queried with provider" and the Query box says the invoice waits
  "until the provider answers". Only Risk review's hold notifies, and only for invoices raised in
  ProtectorCare. Evidence: `src/components/entities/pm/PmClaimsBoard.tsx` (Query and Send back call
  record_pm_invoice_decision); `supabase/migrations/20261029130000_two_person_identity.sql`
  record_pm_invoice_decision (no notification);
  `supabase/migrations/20260926120000_pm_workspace.sql` (`pm_review_notify after insert` only).
- NEW-plan-manager-32: The affiliated-provider approval box says the reason "is logged as a
  conflict-of-interest disclosure", but the server stores it only as the decision's reason. No
  conflict-of-interest disclosure record or audit log entry is written for plan-manager approvals.
  Evidence: `src/pages/EntityPortal.tsx` (dialog text);
  `supabase/migrations/20261029130000_two_person_identity.sql` record_pm_invoice_decision (`SET decision =
  _decision, reasoning = _reasoning, reviewer_id = v_uid, decided_at = now()` only).
- NEW-plan-manager-33: The plan-management counts beside **Invoice intake**, **Validation** and **Risk
  review** appear only in the standalone firm workspace rail. Firms with their own organisation workspace
  use the main sidebar, which shows only support-coordination counts. The Invoice intake count also leaves
  out duplicates. Evidence: `src/components/AppSidebar.tsx`
  (`useEntitySectionBadges(isPartnerWorkspace && partnerCaps.hasSC)`); `src/pages/EntityPortal.tsx` passes
  `pmBadges` only to the workspace layout; get_pm_workspace_badges in
  `supabase/migrations/20260928110000_pm_design.sql` counts intake statuses received, extracted and
  needs_info only.
- NEW-plan-manager-34: A refusal for role reasons on Risk review (hold or clear) and on resolving an
  unmatched remittance line shows "Only your firm’s owners and admins can claim.", which is claim wording on
  actions that aren't claims, because pmDesignError falls through to pmClaimError's `not_authorised`
  mapping. Evidence: `src/hooks/use-pm-design.ts` pmDesignError; `src/hooks/use-pm-ndia.ts`
  (`[/^not_authorised$/, "Only your firm’s owners and admins can claim."]`).
- NEW-plan-manager-35: The "Plan funds ✓ — {amount} left across budgets" tag adds up every current budget of
  the participant, so it can show ✓ when the support category the invoice draws on is short. Evidence:
  get_pm_invoice_funds in `supabase/migrations/20260930010000_pm_gaps.sql` (`sum(b.allocated_amount -
  coalesce(b.spent_amount, 0) - coalesce(b.committed_amount, 0))` over all of the client's live budgets).

### Claiming from the NDIA

- NEW-plan-manager-41: **Import NDIA results** records any row with no reject code and no status as paid in
  full. Importing the bulk file you exported instead of the myplace results file (it has a ClaimReference
  column) marks every waiting line as paid at its full claimed amount. The Claims board then prompts "NDIA
  paid — pay provider", and a later, correct import can't change those lines because they count as already
  recorded. Evidence: `src/lib/ndis-bulk-claim.ts` parsePaymentOutcomes (`else paymentStatus = "paid";`);
  pm_record_ndia_outcomes in `supabase/migrations/20260928110000_pm_design.sql`
  (`least(greatest(coalesce(nullif(o->>'amount','')::numeric, total), 0), total)` and the already-recorded
  branch); `NDIA_BULK_COLUMNS` includes `ClaimReference`.
- NEW-plan-manager-42: Some NDIA rejections can never be resolved in ProtectorCare. A no-funds rejection
  offers only **Alert coordinator**, and a missing-service-booking rejection only **Open myplace**, with no
  Close or Fix & re-claim, so those lines stay in the open rejections for good, and once the booking is fixed
  the invoice can't be claimed again. Evidence: `src/components/entities/pm/PmNdiaSections.tsx`
  PmRejectionsSection action() (early returns for `no_funds` and `service_booking_missing`).
- NEW-plan-manager-43: Voiding a duplicate-claim rejection, or closing every rejected line, puts the invoice
  back in **Ready for Claim** with "Approved — draft claim" and **Draft claim**, which invites a second claim
  for a support the NDIA has said is a duplicate. Evidence: `src/lib/pm-claims-board.ts` placeInvoice
  (`if (live === 0) return { lane: "ready_for_claim"`); get_pm_claims_board in
  `supabase/migrations/20260928110000_pm_design.sql` counts only `rejected` lines, so voided lines drop out.

### Remittance and provider payments

- NEW-plan-manager-51: Some server refusals appear as raw codes. Creating a payment run shows
  `payee_restricted` or `subcontractor_must_bill_via_prtcas` (PmPaymentRunPanel shows `e.message` with no
  mapping, although `src/hooks/use-pm-ndia.ts` already has a sentence for the subcontractor code), and
  resolving an unmatched remittance line someone else has just resolved shows `not_found`. Evidence:
  `src/components/entities/PmPaymentRunPanel.tsx` (`toast.error(e.message)`);
  `supabase/migrations/20260928130000_admin_prtcas_design.sql` (`payee_restricted`);
  `supabase/migrations/20260928110000_pm_design.sql` pm_resolve_remittance_exception (`not_found`).
- NEW-plan-manager-52: The empty **Ready to pay** list says "Invoices appear here once you have approved them
  in the review queue." Approval happens on the Claims board, and no section is called the review queue.
  Evidence: `src/components/entities/PmPaymentRunPanel.tsx` (empty-state text).
- NEW-plan-manager-53: **Cancel** on a payment run takes effect on one click, with no confirmation, while
  **Mark paid** has a confirmation box. Evidence: `src/components/entities/PmPaymentRunPanel.tsx`
  (`onClick={() => cancel.mutate(b.id)}`).
- NEW-plan-manager-54: The **Remittance advice** download is offered on every run, cancelled ones included,
  so an advice can be downloaded for a run that was never paid. Evidence:
  `src/components/entities/PmPaymentRunPanel.tsx` (the button is rendered for every run);
  get_pm_payment_batch_items in `supabase/migrations/20260806101000_pm_payment_runs.sql` doesn't filter
  cancelled runs.
- NEW-plan-manager-55: **Ready to pay** doesn't leave out invoices a PRTCAS subcontractor sent directly
  (for example one approved before the redirect rule), so such an invoice is listed and fails only when the
  run is created, with the raw `subcontractor_must_bill_via_prtcas`. Evidence: get_pm_payable_invoices in
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` (no subcontractor filter);
  `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` (trigger on pm_payment_batch_items).
- NEW-plan-manager-56: A short NDIA payment has no follow-up in the app, a payment run still pays the
  provider the full invoice total, and the **Short** tag disappears once the provider is paid. Whether that
  is intended needs an owner or domain check. Evidence: `src/components/entities/pm/PmNdiaSections.tsx`
  (Provider paid is checked before Short);
  `supabase/migrations/20260806107000_pm_payments_write_through_budget_ledger.sql` (the run item amount is
  `v_rec.total`).
- NEW-plan-manager-57: Once a **Charge to** category is chosen for a ticked invoice (or chosen for you), it
  can't be set back to not charged: the list has no empty option, and unticking doesn't clear the choice.
  Evidence: `src/components/entities/PmPaymentRunPanel.tsx` (`placeholder="Not charged to a budget"`, no
  empty SelectItem; the `buckets` state survives unticking).

### Participant statements

- NEW-plan-manager-61: Emailing a statement for this quarter or **Full plan to date** is refused with "The
  statement period can’t end in the future." every morning in Australia, until 10 am AEST (11 am AEDT,
  earlier in Adelaide and Perth). The browser ends the period on its local date, but the server compares it
  with its own date in UTC. Evidence: `src/lib/pm-statement.ts` (`to: iso(now)`);
  `supabase/migrations/20260930010000_pm_gaps.sql` (`if _to > current_date then raise exception
  'period_in_future'`); `supabase/migrations/20260809120000_timezone_and_shift_span_fixes.sql` (the database
  session zone is UTC).
- NEW-plan-manager-62: A statement email can go out under the identity of the organisation that holds the
  participant's record (Protector & Care, the tenant every self-registered firm is attached to). The queued
  email carries that organisation's tenant, so when it sends from its own verified domain, the statement is
  sent from its domain and name. Otherwise it comes from "{firm} <noreply@…>". Any reply-to comes from that
  organisation's sender settings, so a reply never reaches the firm, while the email tells the participant
  "If anything here looks wrong, reply to your plan manager." (A paused domain of that organisation also
  holds the statement.) Evidence: pm_send_participant_statement in
  `supabase/migrations/20260930010000_pm_gaps.sql` (`'tenant_id', v_client.tenant_id`);
  `supabase/functions/process-email-queue/index.ts` (`if (sender.mode === 'tenant' && sender.from_address)`);
  resolve_email_sender in `supabase/migrations/20261001030000_tenant_email_domains.sql`.
- NEW-plan-manager-63: The **Sent to** status can never show a bounce, a spam complaint or delivery, so a
  statement that bounced still reads "Sent". The only sign is that the next send to that address is refused.
  Evidence: get_pm_statement_sends in `supabase/migrations/20260930010000_pm_gaps.sql` (matches
  `email_send_log.message_id` to the statement's own message id); record_email_feedback in
  `supabase/migrations/20261001030000_tenant_email_domains.sql` logs feedback under the SES message id; no
  function writes `delivered`.
- NEW-plan-manager-64: A statement send refused because your membership is no longer active shows "Only your
  firm’s owners and admins can do this.", which is wrong for statements: any active member may send one. The
  `not_authorised` sentence in pmGapError is shared with admin-only actions. Evidence:
  `src/hooks/use-pm-gaps.ts` (`[/^not_authorised$/, …]`); pm_send_participant_statement in
  `supabase/migrations/20260930010000_pm_gaps.sql` (`_pm_is_member`).
