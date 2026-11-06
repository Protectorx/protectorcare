-- One gate, two people, money once: the subcontractor claim review.
--
-- Reproduced on a database built from main (findings F1-F4, RSC-1..RSC-9, RSC-11):
--   F1  A BR-1 space visit was billed twice: review_subcontractor_claim raised its own invoice, budget debit and
--       remittance, and bill_completed_shift (authorize_shift, the hourly sweeper, bill_selected_shifts) billed the
--       same shift again (a second participant invoice and a second budget debit).
--   F2  One PRTCAS manager alone could authorise a claim (and pay it), even for a visit PRTCAS had rejected.
--   F3  A legacy own-tenant subcontractor's mirror-client shift could be billed in its own tenant too.
--   F4  An edit of the claim's shift reversed and superseded the claim's remittance (target 0: no invoice links).
--   RSC-1 the reviewer-typed amount was unbounded and set by one person; RSC-2 the remittance stood when the invoice
--   half failed; RSC-3 a caller with no tenant passed the tenant check; RSC-4 the engagement gates were skipped;
--   RSC-5 a cancelled or re-pointed visit was still paid; RSC-6 free text became the NDIS support item; RSC-7 the
--   plan-managed route never queued the plan-manager review; RSC-8 a NULL decision authorised; RSC-9 an amount
--   rounding to 0.00 passed and the line did not reconcile to the total; RSC-11 record_funder_payment had the same
--   NULL-tenant comparison, took a future date and wrote no audit row.
--
-- The rule now (owner decision 2026-10-29, docs/business-rules.md BR-1): every subcontractor delivery is signed by two
-- different people, a coordinator leg (manager, company_admin or platform_admin of the tenant) and a PRTCAS leg (any
-- PRTCAS operator, public.is_prtcas_operator), and its money is created once.
--   * Space (BR-1): the shift's two legs (authorize_shift) are the only gate and bill_completed_shift the only money
--     path. review_subcontractor_claim records the caller's leg through authorize_shift; the claim becomes
--     'authorized' with the remittance billing creates.
--   * Mirror (legacy own_tenant_id): authorize_shift can never complete there, so the claim carries the two legs and
--     review_subcontractor_claim is the only money path, all or nothing.
--
-- What the two people agree on is bound to their sign-offs (review round 1, findings MP-1..MP-5, AUTHZ-1..AUTHZ-5,
-- C1..C5):
--   * Space: the claims list shows exactly what bill_completed_shift will bill (one helper computes both), and an
--     attendance change on a staged visit clears both shift legs, as a price or time change already does.
--   * Mirror: the support item is validated against the PAPL and snapshotted at the first sign-off; a different item at
--     a later sign-off clears the other leg, as a different amount does. A visit already billed in the subcontractor's
--     own workspace is never staged or authorised again.
--   * An auditor login (the auditor role or an auditor assignment) signs nothing (the minimum close of the
--     second-identity route; the durable fix is task #5). The list tells each caller what they can do and why not.
--   * A billing failure is reported as {billed:false, reason:'billing_failed'}; an authorised space claim records both
--     signers; after a post-billing correction the claim points at the live remittance, which accounting pushes.
--
-- Review round 2 (findings R1-1..R1-5, AZ1-F1..F3, R1-C1..C7):
--   * Space: an attendance change clears the legs of a staged visit whose claim is a draft too, not only once it is
--     submitted (R1-1); a tenant price-guide change of the visit's item clears them as well (R1-2); and when a billed
--     visit leaves its invoice (line removed, invoice deleted) its legs are cleared and an authorised claim goes back
--     to pending_review, so billing it again needs two fresh sign-offs (R1-3). A remittance failure on a staged
--     visit rolls the whole billing back instead of leaving it billed with nothing to pay (R1-C3).
--   * Mirror: when the visit's support item changed since the first sign-off, the next call clears both sign-offs and
--     takes a new snapshot but records no leg (status 'item_changed'), so every leg is given by someone shown the item
--     it binds (AZ1-F2). The engagement gates that do not depend on the caller (one active plan covering the date, a
--     claimable classification, a claim route, an item on the NDIA route) refuse every sign-off, and the claims list
--     shows the same reason (AZ1-F3).
--   * _is_auditor_login reads only the auditor role and auditor_assignments rows: audit_logs rows can be inserted by
--     any login with a tenant, so they can't decide who may sign (AZ1-F1).
--   * Accounting: a rebill created after the subcontractor's invoice was pushed posts as adjusted (R1-5).
--
-- Known limitation, not fixed here (R1-4): a sign-off carries nothing the signer saw. The review records the leg for
-- the amount (space) or item (mirror) current when it runs, so a change made between loading the claims list and
-- clicking binds the leg to a value the signer was not shown. Changes made after a leg exists clear it (attendance,
-- price, time, price guide, amount, item); only the window before the first leg is open. Closing it needs the review
-- to take the value the dialog showed and refuse a mismatch (a signature change). (Round 3 closed it for a mirror
-- claim's item, _seen_item; round 5 for the Shift authorisations card's amount, authorize_shift's _seen_total; round 6
-- for its support item, authorize_shift's _seen_item. A space claim signed from the claims list still records the
-- amount and item current when the review runs.)
--
-- Review round 3 (findings F-A, F-B; decisions D1..D5):
--   * "Already on an invoice, leave the sign-offs alone" means a live invoice link (not released, on an invoice that
--     is not deleted: _shift_on_live_invoice), not shift_invoice_id, which also counts a per-shift invoice row that no
--     link backs (F-A: tenant staff could add such a row and hide a visit from every reset). Clients can no longer
--     create a per-shift invoice (source_type client_shift / shift) at all; server code and service_role still can.
--   * What a shift's sign-offs cover is recorded when each leg is given (shift_authorized_amounts): the amount the
--     shift would bill then. On any shift that holds a leg and is not on a live invoice - with or without a
--     subcontractor claim, space or in-house - an attendance change, an overrun approval or a price-guide change that
--     makes it bill more than that, or by another unit, clears both legs (shift_authorization_reset, changed
--     attendance / overrun / price_guide). A decrease does not (F-B: the window before the claim exists).
--   * bill_selected_shifts bills each visit on its own: one whose billing raises is rolled back alone, reported
--     (billing_failed, with the error) and alerted, and the others bill.
--   * review_subcontractor_claim takes the support item the caller was shown (_seen_item): on a mirror claim whose
--     item changed, a first sign-off on the item shown resets the claim and records the caller's leg in one call, and
--     the claims list says when the item changed (item_changed).
--
-- Review round 4 (verifier F1..F5; decisions D7..D9):
--   * No check-out allowance (D7, F1): the cover is exactly what the shift would bill when its second leg is recorded
--     (total, unit). Any change that makes it bill more, or by another unit - whoever makes it, the worker's own
--     check-out included - clears both legs. A sign-off survives only what can't raise the amount: a check-in, a
--     check-out at or before the rostered end (or one the roster guard holds at the roster), a shorter visit. So a late
--     check-out inside the roster guard's 30-minute tolerance clears the sign-offs, and the visit waits for two fresh
--     ones at the amount it really bills.
--   * A reset is not an unauthorised delivery (D8, F5): a subcontractor's shift (no staged claim) whose authorisation
--     was cleared by _reset_shift_legs is awaiting re-authorisation: billing reports it not billed
--     (awaiting_reauthorisation) and records no subcontractor liability, unauthorized_subcontractor alert or contractor
--     fault, and the hourly sweeper doesn't rescan it. The marker is a server-only table
--     (shift_awaiting_reauthorisation), not the reset's audit row: any login with a tenant can insert audit_logs rows.
--     A subcontractor delivery that was never authorised keeps today's behaviour.
--
-- Review round 5 (verifier F1..F5, O1; decisions D11..D14):
--   * The amount is checked at the money point (D11, F1): bill_completed_shift, for every caller (the sweeper,
--     bill_selected_shifts, the worker's clock-out, authorize_shift, the claim review), runs the same check as the
--     resets on a shift that holds a sign-off: billing more than it covered, or by another unit, clears both legs
--     (shift_authorization_reset, changed [amount_at_billing]) before any money row, and an authorised subcontractor
--     delivery is then awaiting re-authorisation. When a live invoice link is released or deleted, every shift that
--     holds a sign-off gets that check too (changed [invoice_removed]), claim or not - so a visit raised while it was
--     invoiced is not billed again on the old sign-offs once it leaves the invoice.
--   * The signer is shown what they sign, and the server checks it (D12, F2): get_shifts_awaiting_authorization returns
--     the hours, unit and total the shift bills (_shift_billable_amount), and authorize_shift takes _seen_total, the
--     amount the caller was shown. A client caller (session role authenticated or anon) must send it (amount_required);
--     a different amount, to the cent, is refused with nothing recorded (amount_changed). So what a sign-off covers is
--     the amount its signer saw. A session of another role (service_role, server jobs) may leave it out; the claim
--     review, the one SECURITY DEFINER caller, passes the shift's current billable total (what its list shows).
--   * What a reset means (D13, F3, O1): any reset of an authorised shift - the shift-edit resets of
--     tg_client_shift_authorization_scope (price, times, support item, client) included - marks it awaiting
--     re-authorisation. A change of the subcontractor billing would hold it against (the worker's or entity's
--     provider, as recorded once delivered) ends the wait: that provider's delivery was never authorised and is an
--     unauthorised delivery as before.
--
-- Review round 6 (verifier F1..F5; decisions D17..D20):
--   * The signer is shown the support item, and the server checks it (D17, F1): get_shifts_awaiting_authorization also
--     returns the item the visit bills on (support_item_number: the shift's item as billing writes it on the line,
--     from _shift_billable_amount) and its name (support_item_name). authorize_shift takes _seen_item, the item the
--     caller was shown ('' for none): a client caller must send it (item_required), and another item, trimmed and
--     null-safe, is refused with nothing recorded (item_changed). The cover recorded with a leg (shift_authorized_amounts)
--     holds the item too, and any later change of the item clears the legs wherever the amount check runs (the
--     resets, the release of an invoice link, the money point), as a change of unit already did.
--   * No window between the check and the leg write (D18, F5): authorize_shift locks the shift row before it works out
--     the amount and item it compares, and the cover it records is the amount and item the caller sent, not worked out
--     again. The amount check (_shift_legs_check_amount) locks the shift row before it reads anything, so an attendance
--     change made while a sign-off holds that lock waits for it and then clears the legs; one committed before the
--     sign-off is refused as amount_changed. A second leg on a shift that would now bill more than the first leg
--     covered (or by another unit or item: a change no reset saw) clears that leg first (amount_at_sign_off), so each
--     signer was shown what is billed. The billing and reset row locks are no-key-update locks, like the check's, so
--     the new lock adds no deadlock between the worker's clock-out and a concurrent attendance insert.
--
-- Review round 7 (scenario matrix F1, F2; verifier F1..F3; decisions D21..D24):
--   * One cover per signer, never overwritten (D21, matrix F1): shift_authorized_amounts holds one row per leg (leg =
--     'coordinator' | 'provider'): the amount, unit and support item THAT leg's signer was shown. A leg's row is
--     written by that leg only (authorize_shift: what its caller sent; server code giving a leg directly: what the
--     shift bills then), never by the other leg. A second sign-off compares the other leg's row with what its caller
--     sends - invoiced or not - and when they differ at all (amount, unit or item) clears the other leg first
--     (amount_at_sign_off): both legs always cover the same thing. The money point and the release of an invoice link
--     bill only when what the visit bills is at or under EVERY held leg's cover, on the same unit and item
--     (_shift_legs_cover). Before, the second leg overwrote the one row, and on an invoiced visit the comparison was
--     skipped, so a visit could be billed above what its first signer was shown.
--   * Restoring a deleted invoice never bills an unsigned visit (D22, matrix F2): main's un-release arm of
--     tg_invoices_release_shift_links (now #4's) refuses the restore - nothing changes - when any visit it would
--     re-link would not be billed right now at its line's amount, unit and item: a subcontractor (or staged space)
--     visit needs both current sign-offs covering that line (and a submitted, not rejected claim); a mirror-client
--     visit is never billed on a weekly line. An in-house visit is billed without sign-offs (BR-1): a sign-off it holds
--     that does not cover its line is cleared (invoice_restored), as billing clears it.
--   * One whitespace rule for support item codes (D23, verifier F1): _support_item_code strips leading and trailing
--     whitespace exactly as JavaScript's String.prototype.trim does (tab, LF, VT, FF, CR, space, NBSP, U+1680,
--     U+2000-U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF) and makes '' null. Every place this migration
--     reads, records or compares an item uses it (_shift_billable_amount, the price-guide and PAPL lookups,
--     authorize_shift, review_subcontractor_claim, the covers, the shift-edit and price-guide resets, the invoice line
--     billing writes); the Shift authorisations card normalises the same way (a shared fixture list pins both).
--
-- Review round 8 (verifier F1, F2; decisions D25, D26):
--   * A status without legs is not a sign-off (D25, verifier F1): a shift whose authorization_status is 'authorized'
--     but which has no timestamp for a leg (the status written directly by server code, service_role or a legacy row:
--     nobody's sign-off recorded for that leg) does not hold that leg as signed. _shift_legs_cover, the predicate the
--     money point, the release of an invoice link, the attendance and price-guide resets and the restore share, finds
--     such a visit not covered whatever cover rows it has, so its legs are cleared there and it bills nothing: a
--     subcontractor's visit then awaits re-authorisation, a staged space visit awaits its claim review, and the
--     restore of a deleted invoice holding it is refused, as before. An in-house visit keeps BR-1: it bills without
--     sign-offs, its status alone cleared. Before, such a visit was billed at or under the covers the leg trigger
--     recorded when the status was written.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The mirror model's two legs live on the claim (a space claim copies its shift's legs when billing authorises
--    it). Written only by server code (table writes are revoked from authenticated and anon since 20261028160000).
-- ---------------------------------------------------------------------------------------------------------------
alter table public.subcontractor_shift_claims add column if not exists coordinator_reviewed_by uuid;
alter table public.subcontractor_shift_claims add column if not exists coordinator_reviewed_at timestamptz;
alter table public.subcontractor_shift_claims add column if not exists prtcas_reviewed_by uuid;
alter table public.subcontractor_shift_claims add column if not exists prtcas_reviewed_at timestamptz;
alter table public.subcontractor_shift_claims add column if not exists approved_gross numeric(12,2);
alter table public.subcontractor_shift_claims add column if not exists approved_item text;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.subcontractor_shift_claims'::regclass
                  and conname = 'subcontractor_shift_claims_two_people') then
    alter table public.subcontractor_shift_claims add constraint subcontractor_shift_claims_two_people
      check (coordinator_reviewed_by is null or prtcas_reviewed_by is null or coordinator_reviewed_by <> prtcas_reviewed_by);
  end if;
end $$;

comment on column public.subcontractor_shift_claims.coordinator_reviewed_by is
  'Who signed the coordinator leg (manager, company_admin or platform_admin of the claim''s tenant). Mirror model: recorded here at sign-off. Space model: the legs are the shift''s (client_shifts.coordinator_authorized_by) and are copied here when billing authorises the claim. Server code only.';
comment on column public.subcontractor_shift_claims.prtcas_reviewed_by is
  'Who signed the PRTCAS leg (a PRTCAS operator, is_prtcas_operator). Never the same person as the coordinator leg. Mirror model: recorded at sign-off; space model: copied from the shift''s provider leg when billing authorises the claim. Server code only.';
comment on column public.subcontractor_shift_claims.approved_gross is
  'Mirror model: the gross both legs agreed. A sign-off with a different amount clears the other leg. Server code only.';
comment on column public.subcontractor_shift_claims.approved_item is
  'Mirror model: the NDIS support item both legs agreed, snapshotted at the first sign-off (the visit''s item, else the claim''s service type, only when it is a PAPL item current at the visit date). A different item at a later sign-off clears the other leg; the money step bills only this snapshot. Server code only.';

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Which leg a caller would give: the one rule review_subcontractor_claim and get_subcontractor_review_claims use.
--    A PRTCAS operator gives the PRTCAS leg while it is open, otherwise staff give the coordinator leg; the same
--    person never holds both legs.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public._subcontractor_claim_next_leg(_uid uuid, _is_operator boolean, _is_staff boolean,
                                                                _coordinator_by uuid, _prtcas_by uuid)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when _uid is null then null
    when _uid = _coordinator_by or _uid = _prtcas_by then null
    when coalesce(_is_operator, false) and _prtcas_by is null then 'prtcas'
    when coalesce(_is_staff, false) and _coordinator_by is null then 'coordinator'
  end;
$$;

comment on function public._subcontractor_claim_next_leg(uuid, boolean, boolean, uuid, uuid) is
  'The sign-off a caller would record on a subcontractor delivery: ''prtcas'' for a PRTCAS operator while that leg is open, else ''coordinator'' for staff while that leg is open, else null (including when the caller already holds a leg). Server-side only.';

revoke all on function public._subcontractor_claim_next_leg(uuid, boolean, boolean, uuid, uuid) from public, anon, authenticated;

-- Why a caller with no leg to give can't sign: the message review_subcontractor_claim raises, which the claims list
-- shows as blocked_reason.
create or replace function public._subcontractor_claim_leg_refusal(_uid uuid, _coordinator_by uuid, _prtcas_by uuid)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when _uid = _coordinator_by then 'You signed the coordinator leg: another person must sign the PRTCAS leg'
    when _uid = _prtcas_by then 'You signed the PRTCAS leg: another person must sign the coordinator leg'
    else 'Only a PRTCAS operator can sign the PRTCAS leg'
  end;
$$;

comment on function public._subcontractor_claim_leg_refusal(uuid, uuid, uuid) is
  'The refusal for a caller _subcontractor_claim_next_leg gives no leg: they hold a leg already, or only a PRTCAS operator can sign the open one. Server-side only.';

revoke all on function public._subcontractor_claim_leg_refusal(uuid, uuid, uuid) from public, anon, authenticated;

-- AUTHZ-1 (the minimum close of the second-identity route; the durable fix, permanent auditor accounts and audited
-- role grants, is separate): a login that is an auditor, or has any auditor assignment, signs no leg.
-- AZ1-F1: it reads ONLY the auditor role and auditor_assignments rows. It deliberately does not read audit_logs
-- ('auditor_session_started'): any login with a tenant can insert an audit_logs row naming any user, so that arm let
-- anyone block any signer for good. The controller of an auditor login can still re-role it and delete its
-- assignment rows (the deleted-assignment variant); task #5's durable auditor marker (auditor_accounts) closes that
-- and redefines this function to consult it too, after this migration is merged.
create or replace function public._is_auditor_login(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select _uid is not null and (
    exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role = 'auditor'::app_role)
    or exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = _uid));
$$;

comment on function public._is_auditor_login(uuid) is
  'True for a login that holds the auditor role or has any auditor_assignments row. Such a login never signs a delivery leg (authorize_shift, review_subcontractor_claim). audit_logs is not consulted (any login with a tenant can insert rows there). Task #5 extends it with its durable auditor marker. Indexed lookups only (user_roles_user_id_role_key, auditor_assignments_auditor_user_id_tenant_id_status_key). Server-side only.';

revoke all on function public._is_auditor_login(uuid) from public, anon, authenticated;

-- Round 7 (D23, verifier F1): one whitespace rule for a support item code, wherever it is read, recorded or compared.
-- Leading and trailing whitespace goes - exactly the characters JavaScript's String.prototype.trim strips, so the
-- Shift authorisations card (src/lib/subcontractor-claims.ts) and this agree on every input: TAB, LF, VT, FF, CR, SPACE,
-- NBSP (U+00A0), U+1680, U+2000..U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF - and an empty result is
-- null ("no item"). Inner whitespace and letter case are kept: 'ab' and 'AB' are different items. Not stripped:
-- U+0085, U+180E, U+200B (not whitespace to JavaScript either). btrim with the characters spelled out, so the result
-- doesn't depend on the server's locale. The fixture list in supabase/tests/subcontractor_claim_two_legs_regression.sql
-- (also src/test/fixtures/support-item-codes.json) pins it.
create or replace function public._support_item_code(_code text)
returns text
language sql
immutable
strict
parallel safe
set search_path to 'public', 'pg_catalog'
as $$
  select nullif(btrim(_code, E'\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'), '');
$$;

comment on function public._support_item_code(text) is
  'A support item code (or name) as it is shown, recorded and compared: leading and trailing whitespace stripped exactly as JavaScript''s String.prototype.trim strips it (TAB, LF, VT, FF, CR, SPACE, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF), and '''' made null. Inner whitespace and case are kept. Server-side only.';

revoke all on function public._support_item_code(text) from public, anon, authenticated;

-- MP-3 / AUTHZ-2: an NDIS support item counts only when it is a PAPL item current at the visit date (free text, a
-- withdrawn item or a typo is no item). Round 7 (D23): the item is read by the one whitespace rule first (the PAPL's
-- own item numbers carry none), and it is returned that way.
create or replace function public._papl_item_at(_item text, _date date)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select x.item
    from (select public._support_item_code(_item) as item) x
   where x.item is not null
     and exists (select 1 from ndis.papl_catalogue pc
                  where pc.item_number = x.item and pc.effective_from <= _date
                    and (pc.effective_to is null or pc.effective_to >= _date));
$$;

comment on function public._papl_item_at(text, date) is
  'The item (read by _support_item_code) when it is a PAPL item current at the date, else null. Server-side only.';

revoke all on function public._papl_item_at(text, date) from public, anon, authenticated;

-- MP-1 / C2: what bill_completed_shift bills for a shift, the one source of truth for the billing itself and for the
-- amount the two signers of a space visit are shown. Hours: the attendance worked_hours, else the rostered span.
-- Unit: the PAPL item's unit at the visit date, else the tenant price guide's; 'H' bills the hours, anything else one
-- occurrence. Total: quantity x the shift's price, to the cent. (No row when the shift doesn't exist.)
-- Round 6 (D17): and the support item it bills on - the shift's item as bill_completed_shift writes it on the line
-- (ndis_support_item_number, trimmed; null when there is none, free text included as it is) - with that item's name (the
-- PAPL item current at the visit date, else the tenant price guide's): what the Shift authorisations card shows the
-- signer and authorize_shift checks (_seen_item) and records with the leg. The return type changed, so it is dropped
-- and created again (nothing depends on it in the catalog; every caller names the columns it reads).
-- Round 7 (D23): the item is the shift's ndis_support_item_number read by the one whitespace rule (_support_item_code):
-- that is the item the unit is looked up by (the PAPL, else the tenant price guide, whose item numbers are read by the
-- same rule), the item returned (shown, signed and written on the invoice line) and the one its name is found for; the
-- name is trimmed by the same rule. A visit whose item is ' 01_011_0107_1_1<TAB>' therefore bills, is shown and is
-- signed as 01_011_0107_1_1 (before, its padding hid it from the PAPL and it was billed hourly on the padded text).
drop function if exists public._shift_billable_amount(uuid);

create or replace function public._shift_billable_amount(_shift_id uuid)
returns table(hours numeric, quantity numeric, unit text, total numeric, item text, item_name text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  s record; v_hours numeric; v_unit text; v_qty numeric; v_name text; v_item text;
begin
  select cs.tenant_id, cs.shift_date, cs.start_time, cs.end_time, cs.unit_price, cs.ndis_support_item_number
    into s
  from public.client_shifts cs where cs.id = _shift_id;
  if not found then return; end if;
  v_item := public._support_item_code(s.ndis_support_item_number);

  select round(sum(a.worked_hours)::numeric, 2) into v_hours
  from public.client_attendance a
  where a.shift_id = _shift_id and a.worked_hours is not null;
  if v_hours is null or v_hours <= 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
      - (s.shift_date + s.start_time)
    )) / 3600.0)::numeric, 2);
  end if;

  -- ---- UNIT OF MEASURE (phase A2): 'H' bills worked hours, anything else one occurrence ----
  if v_item is not null then
    select pc.unit, pc.item_name into v_unit, v_name
      from ndis.papl_catalogue pc
     where pc.item_number = v_item
       and pc.effective_from <= s.shift_date
       and (pc.effective_to is null or pc.effective_to >= s.shift_date)
     order by pc.effective_from desc
     limit 1;
    if v_unit is null then
      select case g.unit when 'Hour' then 'H' when 'Each' then 'E' when 'Day' then 'D'
                         when 'Week' then 'WK' when 'Month' then 'MON' when 'Year' then 'YR'
                         else g.unit end
        into v_unit
        from public.ndis_price_guide g
       where g.tenant_id = s.tenant_id and public._support_item_code(g.support_item_number) = v_item
       order by g.effective_from desc nulls last
       limit 1;
    end if;
    -- round 6 (D17): the item's name, for the card (the PAPL item's, else the tenant price guide's)
    if public._support_item_code(v_name) is null then
      select g.support_item_name into v_name
        from public.ndis_price_guide g
       where g.tenant_id = s.tenant_id and public._support_item_code(g.support_item_number) = v_item
       order by g.effective_from desc nulls last
       limit 1;
    end if;
  end if;
  if coalesce(v_unit, 'H') in ('H', 'Hour') then
    v_qty := v_hours;
  else
    v_qty := 1;
  end if;

  return query select v_hours, v_qty, coalesce(v_unit, 'H'), round(v_qty * s.unit_price, 2),
                      v_item, public._support_item_code(v_name);
end $function$;

comment on function public._shift_billable_amount(uuid) is
  'What bill_completed_shift bills for the shift: hours (attendance worked_hours, else the rostered span), quantity (hours for an hourly unit, else 1), unit, total (quantity x unit_price, to the cent), and the support item it bills on (item: the shift''s ndis_support_item_number read by _support_item_code, null for none; billing writes exactly it on the line, and the unit is looked up by it) with its name (item_name: the PAPL item''s at the visit date, else the tenant price guide''s, by the same rule). bill_completed_shift, get_subcontractor_review_claims (shift_amount), get_shifts_awaiting_authorization, authorize_shift and the sign-off covers all use it. Server-side only.';

revoke all on function public._shift_billable_amount(uuid) from public, anon, authenticated;

-- Round 3 (D1): is the visit on a live invoice now? A live invoice_shift_links row (not released) on an invoice that is
-- not deleted. This is what "already invoiced, its money follows the invoice: leave its sign-offs alone" means in the
-- resets below. shift_invoice_id also counts a per-shift invoice row that no link backs, which tenant staff could add
-- to hide a visit from every reset (F-A); it stays only where "already billed" refuses something (billing twice,
-- staging or authorising a visit billed in a legacy subcontractor's own workspace, rejecting a billed claim).
create or replace function public._shift_on_live_invoice(_shift_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.invoice_shift_links l
                   join public.invoices i on i.id = l.invoice_id
                  where l.shift_id = _shift_id and l.released_at is null and i.deleted_at is null);
$$;

comment on function public._shift_on_live_invoice(uuid) is
  'True when the shift has a live invoice_shift_links row (released_at null) on an invoice that is not deleted. The resets of a shift''s sign-offs leave such a visit alone (its money follows its invoice). A per-shift invoice row with no link does not count. Server-side only.';

revoke all on function public._shift_on_live_invoice(uuid) from public, anon, authenticated;

-- The claim is a snapshot taken when the visit completed: is the visit still that visit? Null when it is, else what
-- changed. review_subcontractor_claim refuses to authorise (a reject is still allowed), and the claims list shows it.
create or replace function public._subcontractor_claim_visit_problem(_model text, _tenant_id uuid, _entity_id uuid,
                                                                     _participant_id uuid, _shift_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare s record;
begin
  select cs.id, cs.status, cs.tenant_id, cs.subcontractor_entity_id, cs.client_id
    into s
  from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null then
    return 'The visit this claim is for no longer exists';
  elsif s.status is distinct from 'completed' then
    return format('The visit is now %s, not completed', coalesce(s.status, 'unknown'));
  elsif _model = 'space' and (s.tenant_id is distinct from _tenant_id or s.subcontractor_entity_id is distinct from _entity_id) then
    return 'The visit is no longer in this subcontractor''s space';
  elsif _model = 'space' and s.client_id is distinct from _participant_id then
    return 'The visit was moved to another participant after it was claimed';
  elsif _model = 'mirror' and not exists (select 1 from public.clients mc
                                           where mc.id = s.client_id and mc.source_participant_id = _participant_id) then
    return 'The visit was moved to another participant after it was claimed';
  elsif _model = 'mirror' and public.shift_invoice_id(s.id) is not null then
    -- MP-2: the legacy subcontractor already billed this delivery in its own workspace (e.g. it was invoiced there
    -- before the visit was re-pointed to the mirror client): PRTCAS must not bill and pay it a second time. (Round 3:
    -- shift_invoice_id on purpose, legacy per-shift invoices included: this refuses money, it doesn't keep a sign-off.)
    return 'The visit is already billed in the subcontractor''s own workspace';
  end if;
  return null;
end $function$;

comment on function public._subcontractor_claim_visit_problem(text, uuid, uuid, uuid, uuid) is
  'Null when the claim''s visit is still the visit that was claimed (exists, completed; space: same tenant, subcontractor and participant; mirror: a mirror of the claim''s participant, not billed in the subcontractor''s own workspace), else the problem. Server-side only.';

revoke all on function public._subcontractor_claim_visit_problem(text, uuid, uuid, uuid, uuid) from public, anon, authenticated;

-- AUTHZ-3: who authorised a space delivery is the later of its shift's two sign-offs. When both carry the same time
-- (one transaction) the actor billing it counts when they are one of the two signers (the final signer inside
-- authorize_shift), else the PRTCAS leg.
create or replace function public._later_leg_signer(_coordinator_by uuid, _coordinator_at timestamptz,
                                                    _prtcas_by uuid, _prtcas_at timestamptz, _actor uuid)
returns uuid
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when _prtcas_at > _coordinator_at then _prtcas_by
    when _coordinator_at > _prtcas_at then _coordinator_by
    when _actor = _coordinator_by or _actor = _prtcas_by then _actor
    else coalesce(_prtcas_by, _coordinator_by, _actor)
  end;
$$;

comment on function public._later_leg_signer(uuid, timestamptz, uuid, timestamptz, uuid) is
  'The later of a shift''s two authorisation legs (the person whose sign-off authorised it). Server-side only.';

revoke all on function public._later_leg_signer(uuid, timestamptz, uuid, timestamptz, uuid) from public, anon, authenticated;

-- AZ1-F3: the mirror money step's gates that don't depend on who signs, as at the visit date (as bill_completed_shift
-- does for a space visit): exactly one active plan of the participant's programme covers the date, its classification
-- is claimable, it has a claim route, and the NDIA route has an item. review_subcontractor_claim refuses every
-- sign-off while one fails (a claim that can never be billed is not signed), with this message, and the claims list
-- shows the same message as blocked_reason. Returns {problem (null when billable), segment, participant_name,
-- care_plan_id, config} - the plan and config only when billable.
create or replace function public._subcontractor_claim_engagement(_participant_id uuid, _shift_date date, _item text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare v_seg text; v_name text; v_n int; v_plan uuid; v_cfg jsonb; v_problem text;
begin
  select case when coalesce(cl.segment, 'ndis') in ('aged_care', 'agedcare', 'hcp', 'sah') then 'aged_care'
              else coalesce(cl.segment, 'ndis') end, cl.name
    into v_seg, v_name
    from public.clients cl where cl.id = _participant_id;
  select count(*), (array_agg(cp.id))[1] into v_n, v_plan
    from public.care_plans cp
   where cp.client_id = _participant_id
     and case when coalesce(cp.segment, cp.plan_type) in ('aged_care', 'agedcare', 'hcp', 'sah')
              then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
     and _shift_date between cp.plan_start_date and cp.plan_end_date
     and coalesce(cp.status, 'active') = 'active' and coalesce(cp.review_status, 'active') = 'active';
  if v_n = 0 then
    v_problem := format('No active plan of the participant covers %s (no_engagement_for_service_date): the claim can''t be billed.', _shift_date);
  elsif v_n > 1 then
    v_problem := format('More than one active plan of the participant covers %s (ambiguous_engagement): the claim can''t be billed.', _shift_date);
  else
    v_cfg := public.resolve_engagement_config(v_plan, _shift_date);
    if not coalesce((v_cfg->>'claimable')::boolean, false) then
      v_problem := format('The participant''s engagement is not claimable on %s (%s): the claim can''t be billed.',
                          _shift_date, coalesce(v_cfg->>'reason', 'classification_not_claimable'));
    elsif v_cfg->>'claim_route' is null or v_cfg->>'claim_route' = 'none' then
      v_problem := format('The participant''s engagement has no claim route on %s: the claim can''t be billed.', _shift_date);
    elsif v_cfg->>'claim_route' = 'ndia_proda' and _item is null then
      v_problem := 'An NDIA-managed claim needs an NDIS support item on the visit: the claim can''t be billed.';
    end if;
  end if;
  return jsonb_build_object('problem', v_problem, 'segment', v_seg, 'participant_name', v_name,
                            'care_plan_id', case when v_problem is null then v_plan end,
                            'config', case when v_problem is null then v_cfg end);
end $function$;

comment on function public._subcontractor_claim_engagement(uuid, date, text) is
  'The caller-independent gates of a mirror claim''s money step at the visit date (one active plan covering it, claimable classification, a claim route, an item on the NDIA route): {problem, segment, participant_name, care_plan_id, config}. review_subcontractor_claim refuses every sign-off with problem; get_subcontractor_review_claims shows it as blocked_reason. Server-side only.';

revoke all on function public._subcontractor_claim_engagement(uuid, date, text) from public, anon, authenticated;

-- The remittance an authorised space claim points at (what the subcontractor accounting push reads): the row it
-- already points at while that row is still payable (once money has moved the claim keeps its paid row, and the
-- adjustment rows are flagged for manual posting), else the delivery's latest live original or rebill in the shift's
-- tenant (after a correction or a re-billing the earlier rows are superseded).
create or replace function public._claim_payable_remittance(_claim_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(
    (select pr.id from public.subcontractor_shift_claims c
       join public.provider_remittances pr on pr.id = c.remittance_id
      where c.id = _claim_id and pr.status <> 'superseded'),
    (select pr.id from public.subcontractor_shift_claims c
       join public.client_shifts cs on cs.id = c.shift_id
       join public.provider_remittances pr on pr.shift_id = c.shift_id and pr.tenant_id = cs.tenant_id
      where c.id = _claim_id and pr.entry_kind in ('original', 'rebill') and pr.status <> 'superseded'
      order by pr.created_at desc, (pr.entry_kind = 'rebill') desc, pr.id desc
      limit 1));
$$;

comment on function public._claim_payable_remittance(uuid) is
  'The payable remittance a space claim points at once authorised: its current row while not superseded, else the delivery''s latest live original or rebill in the shift''s tenant. Server-side only.';

revoke all on function public._claim_payable_remittance(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. authorize_shift: the PRTCAS (provider) leg is any PRTCAS operator, not platform_admin only (owner decision
--    2026-10-29). The tenant check is unchanged. A mirror-client visit is refused: it is signed on its claim. An
--    auditor login signs nothing (AUTHZ-1). A billing failure is reported as billing {billed:false,
--    reason:'billing_failed'} with no error text (the alert keeps it), not as billing null (C1, C5).
--    Round 5 (D12): a trailing _seen_total, the amount the caller was shown for the shift (the Shift authorisations
--    card's total: get_shifts_awaiting_authorization, i.e. _shift_billable_amount; 0 when it bills nothing yet, no
--    price). A client caller (session role authenticated or anon: the app, through PostgREST) must send it, to sign or
--    to reject: null is refused (amount_required, 22023). When it is sent, by anyone, it must be the shift's billable
--    total now, to the cent: otherwise nothing is recorded (amount_changed, 23514; the card reads the list again). So
--    what the legs cover (shift_authorized_amounts, recorded as each leg is given) is the amount the signer saw. A
--    SECURITY DEFINER function can't be told apart from its client caller here (current_user is the owner inside, and
--    the session role is still the client's), so the one such caller, review_subcontractor_claim, passes the current
--    total itself (what its list shows); a session of another role (service_role, a server job) may leave it out. Both
--    checks come after the caller checks, so they say nothing about a shift to someone who can't sign it. The
--    four-argument signature is dropped, so there is one function; the grants are as before.
--    Round 6 (D17, D18; verifier F1, F5): a trailing _seen_item, the support item the caller was shown (the card's
--    support_item_number; '' when it showed none). A client caller must send it as it sends the amount: null is
--    refused (item_required, 22023), and an item other than the one the shift bills on now (_shift_billable_amount's
--    item; trimmed, '' is "no item", null-safe) is refused with nothing recorded (item_changed, 23514; the card reads
--    the list again). The shift row is locked (for update, the first thing read) before the amount and item it
--    compares are worked out, and the cover recorded with the leg (shift_authorized_amounts) is the amount and item the
--    caller sent - for a server caller that sends none, the ones worked out under that lock - not worked out again
--    afterwards: nothing that lands between the check and the leg write is covered unseen. An attendance change made
--    meanwhile waits for the lock (_shift_legs_check_amount locks the row before it looks) and then clears the legs.
--    A second leg on a shift that would now bill more than the first leg covered, or by another unit or item (a change
--    that no reset saw), clears that leg first (shift_authorization_reset, changed [amount_at_sign_off]): its signer
--    was not shown this, so this sign-off is a first one. The five-argument signature is dropped; one function, the
--    grants as before.
--    Round 7 (D21, matrix F1): each leg has its own cover (shift_authorized_amounts, one row per leg), written by that
--    leg alone - the amount and item this caller sent (a server caller that sends none: what was worked out under the
--    lock) and the unit worked out under the lock - and never by the other leg. When the other leg is held, its cover
--    is compared with what this caller is recording, whether or not the visit is on an invoice (the live-invoice exit
--    of _shift_legs_check_amount no longer applies here): if they differ at all - amount (to the cent), unit or item -
--    both legs are cleared first (shift_authorization_reset, changed [amount_at_sign_off]) and this sign-off is a first
--    one. So two legs only ever stand together on one amount, unit and item that both signers were shown. (Before, the
--    second leg overwrote the one cover row, and on an invoiced visit the comparison was skipped: the first signer's
--    lower amount was lost.) (D23): _seen_item is read by _support_item_code, the same rule as the item it is compared
--    with, so an item padded with a tab or NBSP is the item it names.
-- ---------------------------------------------------------------------------------------------------------------
drop function if exists public.authorize_shift(uuid, text, boolean, text);
drop function if exists public.authorize_shift(uuid, text, boolean, text, numeric);

CREATE OR REPLACE FUNCTION public.authorize_shift(_shift_id uuid, _role text, _approve boolean, _note text DEFAULT NULL::text, _seen_total numeric DEFAULT NULL::numeric, _seen_item text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  s record;
  v_bill jsonb := null;
  v_coord boolean;
  v_prov boolean;
  v_total numeric;
  v_unit text;
  v_item text;
  -- round 7 (D21): what this leg covers (the amount and item sent, else worked out), and the other leg's cover
  v_rec_total numeric;
  v_rec_item text;
  v_other text;
  v_other_at timestamptz;
  o_total numeric;
  o_unit text;
  o_item text;
  -- a client session (the app, through PostgREST); a SECURITY DEFINER caller keeps its client's session role
  v_client boolean := coalesce(current_setting('role', true), 'none') in ('authenticated', 'anon');
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  -- An auditor login signs no leg: whoever controls it could give the other leg (AUTHZ-1).
  if public._is_auditor_login(v_uid) then
    raise exception 'auditor_login_cannot_sign' using errcode = '42501';
  end if;
  if _role not in ('coordinator', 'provider') then
    raise exception 'role must be coordinator or provider';
  end if;

  select * into s from public.client_shifts where id = _shift_id for update;
  if s.id is null then raise exception 'shift_not_found'; end if;

  -- is distinct from: a caller with no tenant (NULL) is refused too, not let through by a NULL comparison.
  if public.get_user_tenant_id(v_uid) is distinct from s.tenant_id then
    raise exception 'not_authorised' using errcode = '42501';
  end if;

  if _role = 'coordinator' then
    if not (public.has_role(v_uid, 'manager'::app_role)
         or public.has_role(v_uid, 'company_admin'::app_role)
         or public.has_role(v_uid, 'platform_admin'::app_role)) then
      raise exception 'not_authorised' using errcode = '42501';
    end if;
  else
    -- The PRTCAS (provider) leg: any PRTCAS operator (owner decision 2026-10-29, docs/business-rules.md BR-1).
    if not public.is_prtcas_operator(v_uid) then
      raise exception 'not_authorised' using errcode = '42501';
    end if;
  end if;

  -- A visit to a mirror client (a legacy own-tenant subcontractor's copy of a PRTCAS participant) is never signed
  -- here: PRTCAS signs it twice on its claim (review_subcontractor_claim), which is its only money path.
  if exists (select 1 from public.clients mc where mc.id = s.client_id and mc.source_participant_id is not null) then
    raise exception 'billed_through_prtcas_claim' using errcode = 'check_violation',
      hint = 'This visit is signed off and billed from PRTCAS''s subcontractor claims list.';
  end if;

  -- Round 5 (D12): the app says what amount its user was shown (the Shift authorisations card's total)
  if _seen_total is null and v_client then
    raise exception 'amount_required' using errcode = '22023',
      hint = 'Send the amount the shift was shown at (Subcontractor Claims → Shift authorisations), 0 when it has no price.';
  end if;
  -- Round 6 (D17): ... and the support item it was shown ('' when it showed none)
  if _seen_item is null and v_client then
    raise exception 'item_required' using errcode = '22023',
      hint = 'Send the support item the shift was shown with (Subcontractor Claims → Shift authorisations), an empty text when it showed none.';
  end if;

  if s.authorization_status = 'authorized' then
    return jsonb_build_object('status', 'authorized', 'already', true);
  end if;

  -- Round 5 (D12), round 6 (D17, D18): what the shift bills now, worked out under the row lock taken above (an
  -- attendance change waits for it: _shift_legs_check_amount). The amount sent must be it, to the cent (no price yet
  -- bills nothing: 0), and the item sent must be the one it bills on (trimmed; '' is no item). Otherwise nothing is
  -- recorded: the signer was shown something else.
  select b.total, b.unit, b.item into v_total, v_unit, v_item from public._shift_billable_amount(_shift_id) b;
  if _seen_total is not null and round(_seen_total, 2) is distinct from round(coalesce(v_total, 0), 2) then
    raise exception 'amount_changed' using errcode = 'check_violation',
      detail = format('The shift now bills %s; the amount shown was %s.', round(coalesce(v_total, 0), 2), _seen_total),
      hint = 'Reload Subcontractor Claims → Shift authorisations and sign the amount it shows now.';
  end if;
  -- (round 7, D23: the item sent is read by the same whitespace rule as the item it is compared with)
  if _seen_item is not null and public._support_item_code(_seen_item) is distinct from v_item then
    raise exception 'item_changed' using errcode = 'check_violation',
      detail = format('The shift now bills on %s; the item shown was %s.', coalesce(v_item, 'no support item'),
                      coalesce(public._support_item_code(_seen_item), 'no support item')),
      hint = 'Reload Subcontractor Claims → Shift authorisations and sign the support item it shows now.';
  end if;
  -- what this leg will cover: what the caller was shown (a server caller that sends neither: what was worked out above)
  v_rec_total := case when _seen_total is not null then round(_seen_total, 2) else v_total end;
  v_rec_item := case when _seen_item is not null then public._support_item_code(_seen_item) else v_item end;

  if not _approve then
    -- Clear BOTH legs so a later re-authorization starts clean (a rejection after one leg was
    -- recorded must not leave that leg to silently combine with a future opposite leg).
    update public.client_shifts
    set authorization_status = 'rejected',
        coordinator_authorized_by = null, coordinator_authorized_at = null,
        provider_authorized_by = null, provider_authorized_at = null,
        updated_at = now()
    where id = _shift_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorization_rejected', 'client_shift', _shift_id,
            jsonb_build_object('role', _role, 'note', _note, 'seen_total', _seen_total, 'seen_item', _seen_item));
    return jsonb_build_object('status', 'rejected');
  end if;

  -- Round 7 (D21, matrix F1): the other leg, when it is held, covers what ITS signer was shown (its own row). Unless
  -- that is exactly what this caller is recording - the same amount to the cent, unit and item - the two signers were
  -- shown different things: the other leg is cleared first (both legs: shift_authorization_reset, changed
  -- [amount_at_sign_off]) and this sign-off is a first one. Invoiced or not: a visit on an invoice is compared too
  -- (its line was billed before these legs; what they cover is what bills when it leaves that invoice). A held leg
  -- with no cover row (none is expected) is cleared, failing closed.
  v_other := case when _role = 'coordinator' then 'provider' else 'coordinator' end;
  v_other_at := case when _role = 'coordinator' then s.provider_authorized_at else s.coordinator_authorized_at end;
  if v_other_at is not null then
    select x.total, x.unit, x.item into o_total, o_unit, o_item
      from public.shift_authorized_amounts x where x.shift_id = _shift_id and x.leg = v_other;
    if not found
       or round(coalesce(o_total, 0), 2) is distinct from round(coalesce(v_rec_total, 0), 2)
       or o_unit is distinct from v_unit or o_item is distinct from v_rec_item then
      perform public._reset_shift_legs(_shift_id, 'amount_at_sign_off');
      select * into s from public.client_shifts where id = _shift_id;
    end if;
  end if;

  -- Two-person control: the same user may not satisfy both legs (a platform_admin qualifies as
  -- coordinator too, so without this one person could self-authorize end to end).
  if _role = 'coordinator' and s.provider_authorized_by is not null and s.provider_authorized_by = v_uid then
    raise exception 'the same person cannot provide both authorization legs' using errcode = '42501';
  end if;
  if _role = 'provider' and s.coordinator_authorized_by is not null and s.coordinator_authorized_by = v_uid then
    raise exception 'the same person cannot provide both authorization legs' using errcode = '42501';
  end if;

  if _role = 'coordinator' then
    update public.client_shifts
    set coordinator_authorized_by = v_uid, coordinator_authorized_at = now(), updated_at = now()
    where id = _shift_id;
  else
    update public.client_shifts
    set provider_authorized_by = v_uid, provider_authorized_at = now(), updated_at = now()
    where id = _shift_id;
  end if;

  -- Round 6 (D18), round 7 (D21): what THIS leg covers is what this caller was shown - the amount (to the cent) and
  -- the item it sent - not worked out again (the leg trigger's own record of this leg is replaced); the other leg's
  -- row is not touched. A server caller that sends neither covers what was worked out under the lock above; the unit
  -- is that one in both cases.
  insert into public.shift_authorized_amounts (shift_id, leg, total, unit, item, recorded_at)
  values (_shift_id, _role, v_rec_total, v_unit, v_rec_item, now())
  on conflict (shift_id, leg) do update
     set total = excluded.total, unit = excluded.unit, item = excluded.item, recorded_at = excluded.recorded_at;

  select coordinator_authorized_at is not null, provider_authorized_at is not null
    into v_coord, v_prov
  from public.client_shifts where id = _shift_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, v_uid, 'shift_authorization_leg', 'client_shift', _shift_id,
          jsonb_build_object('role', _role, 'coordinator_done', v_coord, 'provider_done', v_prov, 'note', _note,
                             'seen_total', _seen_total, 'seen_item', _seen_item));

  if v_coord and v_prov then
    update public.client_shifts
    set authorization_status = 'authorized', subcontractor_liability = false, updated_at = now()
    where id = _shift_id;

    update public.shift_alerts
    set status = 'resolved', resolved_at = now(), resolved_by = v_uid,
        resolution_notes = 'Shift authorized (coordinator + provider)'
    where shift_id = _shift_id and alert_type = 'unauthorized_subcontractor' and status = 'open';

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorized', 'client_shift', _shift_id,
            jsonb_build_object('note', _note));

    if s.status = 'completed' then
      begin
        v_bill := public.bill_completed_shift(_shift_id, v_uid);
      exception when others then
        perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
          'billing_failed', 'high', 'Shift authorized but billing failed', sqlerrm);
        -- every caller gets a reason; the error text stays in the alert, not in the response
        v_bill := jsonb_build_object('billed', false, 'reason', 'billing_failed');
      end;
    end if;
  end if;

  return jsonb_build_object(
    'status', case when v_coord and v_prov then 'authorized' else 'pending' end,
    'coordinator_done', v_coord, 'provider_done', v_prov, 'billing', v_bill);
end; $function$;

comment on function public.authorize_shift(uuid, text, boolean, text, numeric, text) is
  'Record the coordinator (manager, company_admin or platform_admin of the shift''s tenant) or PRTCAS (any PRTCAS operator, is_prtcas_operator) authorisation leg on a subcontractor-delivered shift, or reject it; two different people, never an auditor login (auditor_login_cannot_sign). _seen_total and _seen_item are the amount and support item the caller was shown (get_shifts_awaiting_authorization.total, 0 when the shift has no price; support_item_number, an empty text when it has none): both required from a client session (authenticated/anon: amount_required / item_required, 22023), and when given they must be what the shift bills now (to the cent; the item trimmed), else nothing is recorded (amount_changed / item_changed, 23514; the item read by _support_item_code). The shift row is locked before they are compared, and the caller''s leg covers exactly the amount and item sent (its own row of shift_authorized_amounts; the other leg''s row is never written here). When the other leg is held and its cover differs from what this caller records - amount, unit or item, invoiced or not - that leg is cleared first (amount_at_sign_off) and this is a first sign-off. Both legs -> authorized, liability cleared, and a completed shift is billed immediately (billing is the bill_completed_shift result, or {billed:false, reason:billing_failed} when billing raised). A mirror-client visit is refused (billed_through_prtcas_claim).';

revoke all on function public.authorize_shift(uuid, text, boolean, text, numeric, text) from public, anon;
grant execute on function public.authorize_shift(uuid, text, boolean, text, numeric, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. The shift-authorisation queue no longer lists a staged visit (it is signed from the claims list) or a
--    mirror-client visit. Still join-based (no per-row function calls).
--    Round 5 (D12): each row also says what the shift bills now - hours, unit and total, from _shift_billable_amount,
--    the helper billing uses - so the card shows the signer the amount they sign (and sends it back as
--    authorize_shift's _seen_total; a null total, no price yet, is sent as 0). The new columns change the return type,
--    so the function is dropped and re-created (EXECUTE as before: authenticated and service_role, not anon). The
--    shifts are picked by joins first; the amount is worked out only for the rows listed.
--    Round 6 (D17, verifier F1): and the support item it bills on, with its name (support_item_number,
--    support_item_name: _shift_billable_amount's item and item_name; null when the shift has none, which the card
--    sends back as ''), so the signer is shown the item as well as the amount, and authorize_shift's _seen_item gets
--    it back. Dropped and re-created again for the two new columns.
-- ---------------------------------------------------------------------------------------------------------------
drop function if exists public.get_shifts_awaiting_authorization();

CREATE OR REPLACE FUNCTION public.get_shifts_awaiting_authorization()
 RETURNS TABLE(shift_id uuid, shift_date date, start_time time without time zone, end_time time without time zone, status text, client_name text, employee_name text, provider_name text, authorization_status text, subcontractor_liability boolean, coordinator_done boolean, provider_done boolean, unit_price numeric, hours numeric, unit text, total numeric, support_item_number text, support_item_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with q as materialized (
  select cs.id, cs.shift_date, cs.start_time, cs.end_time, cs.status,
         c.name,
         e.full_name,
         p.entity_name,
         cs.authorization_status, coalesce(cs.subcontractor_liability, false) as liability,
         cs.coordinator_authorized_at is not null as coordinator_done,
         cs.provider_authorized_at is not null as provider_done,
         cs.unit_price
  from public.client_shifts cs
  join public.clients c on c.id = cs.client_id
  left join public.employees e on e.id = cs.employee_id
  left join public.business_entities dbe on dbe.id = cs.delivered_by_entity_id
  left join public.business_entities sbe on sbe.id = cs.subcontractor_entity_id
  -- the same order as public._shift_live_provider, then the recorded one (joins, not a per-row call: every in-house
  -- shift is 'pending' too)
  left join ndis.providers p on p.id = coalesce(e.provider_id, dbe.provider_id, sbe.provider_id, cs.delivered_provider_id)
  where cs.tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role)
         or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
    and coalesce(cs.authorization_status, 'pending') in ('pending', 'rejected')
    and coalesce(e.provider_id, dbe.provider_id, sbe.provider_id, cs.delivered_provider_id) is not null
    -- a staged subcontractor visit is signed from the claims list (review_subcontractor_claim), and a mirror-client
    -- visit is billed only through PRTCAS's claim
    and c.source_participant_id is null
    and not exists (select 1 from public.subcontractor_shift_claims sc where sc.shift_id = cs.id)
  )
  select q.id, q.shift_date, q.start_time, q.end_time, q.status, q.name, q.full_name, q.entity_name,
         q.authorization_status, q.liability, q.coordinator_done, q.provider_done, q.unit_price,
         b.hours, b.unit, b.total, b.item, b.item_name
    from q
    left join lateral public._shift_billable_amount(q.id) b on true
   order by q.shift_date desc, q.start_time;
$function$;

comment on function public.get_shifts_awaiting_authorization() is
  'Subcontractor-delivered shifts whose coordinator + PRTCAS authorisation is incomplete: the queue behind authorize_shift. Rejected shifts stay visible so a wrong rejection can be re-authorised. A visit with a staged subcontractor claim is signed from the claims list (get_subcontractor_review_claims) instead, and a mirror-client visit is billed only through PRTCAS''s claim, so neither is listed. hours, unit and total are what the shift bills now (_shift_billable_amount, as bill_completed_shift bills it; total null when it has no price): the amount the signer is shown and sends back as authorize_shift''s _seen_total (0 for a null total). support_item_number and support_item_name are the support item it bills on and its name (null when it has none): the item the signer is shown and sends back as authorize_shift''s _seen_item (an empty text for none).';

revoke all on function public.get_shifts_awaiting_authorization() from public, anon;
grant execute on function public.get_shifts_awaiting_authorization() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. bill_completed_shift: (a) a mirror-client visit is billed only through PRTCAS's claim; (b) a staged space
--    visit bills only once its claim is submitted and the shift has both legs, and waiting for that is not an
--    unauthorised delivery; (c) the claim takes the remittance billing creates, and records the shift's two signers
--    (reviewed_by = the later one; whoever ran this billing is billed_by in the audit row, AUTHZ-3); (d) the hours,
--    quantity, unit and total come from _shift_billable_amount, the same rule as before moved into one helper that the
--    claims list uses too (MP-1, C2); (e) round 2: a remittance failure on a staged visit rolls the billing back
--    (R1-C3), and the claim takes the delivery's payable row (_claim_payable_remittance), which is the reconcile's
--    rebill when a visit that left its invoice is billed again (R1-3); (f) round 4 (D8): a subcontractor's shift whose
--    authorisation was cleared by _reset_shift_legs (shift_awaiting_reauthorisation, still pending) is awaiting
--    re-authorisation, not an unauthorised delivery: {billed:false, reason:'awaiting_reauthorisation'}, with no
--    liability, contractor fault, liability audit row or unauthorized_subcontractor alert; (g) round 5 (D11): the
--    amount check at the money point - see the block below; round 7 (D21) it bills only at or under every held leg's
--    own cover (_shift_legs_cover), and round 8 (D25) only on legs actually signed: a shift authorised by its status
--    alone, with no leg timestamps, is not covered, so its status is cleared here and, under two-person control, it
--    bills nothing (awaiting re-authorisation, or its claim review); (h) round 7 (D23): the item written on the line
--    (and used for the GST, the budget bucket and the fee tier) is _shift_billable_amount's item, read by the one
--    whitespace rule - the item the signers were shown - not the shift's raw text. Everything else is unchanged.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bill_completed_shift(_shift_id uuid, _actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  s record;
  v_provider uuid;
  v_hours numeric;
  v_total numeric;
  v_invoice_id uuid;
  v_invoice_number text;
  v_prefix text;
  v_partner uuid;
  v_billing_name text;
  v_bucket uuid;
  v_code text;
  v_debited boolean := false;
  v_remit boolean := false;
  v_fee_tier text; v_fee_frac numeric; v_fee numeric; v_remit_amt numeric;
  v_on_hold boolean := false;
  v_desc text;
  v_eng jsonb; v_cfg jsonb; v_plan uuid; v_class_id uuid; v_route text;
  v_unit text; v_qty numeric; v_gst public.ndis_gst_treatment;
  v_week date; v_payer text; v_line uuid; v_sort int; v_existing uuid; v_new_invoice boolean := false;
  v_claim_id uuid; v_claim_status text; v_signer uuid;
  v_item text;  -- round 7 (D23): the item it bills on, as _shift_billable_amount reads it (what the signers were shown)
begin
  -- Row lock: two billers of the same shift (clock-out + sweeper + generator) serialise here. Round 6 (D18): a
  -- no-key-update lock, the one the amount check (_shift_legs_check_amount) takes: a biller that has just written the
  -- shift's attendance (the worker's clock-out, holding that lock already) then never waits here on the key-share
  -- lock of a concurrent attendance insert that is itself waiting for the clock-out.
  select cs.*, c.name as client_name
    into s
  from public.client_shifts cs
  join public.clients c on c.id = cs.client_id
  where cs.id = _shift_id
  for no key update of cs;
  if not found then return jsonb_build_object('billed', false, 'reason', 'shift_not_found'); end if;

  -- Already on a live invoice (weekly line or legacy per-shift invoice): never bill twice. (Round 3: shift_invoice_id
  -- on purpose here; a legacy per-shift invoice is a billing, and this refuses a second one.)
  v_existing := public.shift_invoice_id(_shift_id);
  if v_existing is not null then
    return jsonb_build_object('billed', true, 'invoice_id', v_existing, 'existing', true,
      'invoice_number', (select invoice_number from public.invoices where id = v_existing));
  end if;

  -- A visit to a mirror client (a legacy own-tenant subcontractor's copy of a PRTCAS participant) is billed only
  -- through PRTCAS's claim review (review_subcontractor_claim), never here.
  if exists (select 1 from public.clients mc where mc.id = s.client_id and mc.source_participant_id is not null) then
    return jsonb_build_object('billed', false, 'reason', 'billed_through_prtcas_claim');
  end if;

  if s.status <> 'completed' then
    return jsonb_build_object('billed', false, 'reason', 'not_completed');
  end if;
  -- Staff removed this shift from an invoice (a dispute correction): automatic billing leaves it alone.
  -- A staff member can still bill it deliberately (an actor is passed).
  if _actor is null
     and coalesce((select max(l.created_at) from public.invoice_shift_links l
                     where l.shift_id = _shift_id and l.released_reason = 'removed_by_staff'), '-infinity')
       > coalesce((select max(l.created_at) from public.invoice_shift_links l
                     where l.shift_id = _shift_id and l.released_reason is distinct from 'removed_by_staff'), '-infinity') then
    return jsonb_build_object('billed', false, 'reason', 'removed_by_staff');
  end if;
  if coalesce(s.segment, 'ndis') not in ('ndis', 'aged_care') then
    return jsonb_build_object('billed', false, 'reason', 'segment_not_billable');
  end if;

  -- ---- Round 5 (D11): THE AMOUNT CHECK AT THE MONEY POINT ----
  -- A shift that holds a sign-off (or is authorised) is billed only for what its sign-offs covered. This is the check
  -- the attendance, price-guide and invoice-release triggers run (_shift_legs_check_amount), here for every caller of
  -- billing (the sweeper, bill_selected_shifts, the worker's clock-out, authorize_shift, the claim review), so a change
  -- of the amount that no trigger saw can't bill more either. Would it bill more than they covered, or by another unit
  -- (or is there no record of what they covered), both legs are cleared here, before any money row
  -- (shift_authorization_reset, changed [amount_at_billing]), and the shift is read again. What follows then decides as
  -- for any shift whose legs were cleared: an authorised subcontractor delivery is awaiting re-authorisation and bills
  -- nothing (awaiting_reauthorisation below; a staged space visit: awaiting_claim_review, re-signed from the claims
  -- list), a shift that held one leg only was never authorised (an unauthorised delivery, as before), and an in-house
  -- shift bills as before (its billing never needed the legs).
  if public._shift_legs_check_amount(_shift_id, 'amount_at_billing') then
    select cs.*, c.name as client_name
      into s
    from public.client_shifts cs
    join public.clients c on c.id = cs.client_id
    where cs.id = _shift_id;
  end if;

  -- ---- A STAGED SUBCONTRACTOR CLAIM (BR-1 space visit) ----
  -- The shift's two legs are the only gate and this function the only money path for the visit; the claim says
  -- whether the subcontractor has submitted it and whether PRTCAS turned it down.
  select sc.id, sc.status into v_claim_id, v_claim_status
    from public.subcontractor_shift_claims sc where sc.shift_id = _shift_id;
  if v_claim_id is not null then
    if v_claim_status = 'rejected' then
      return jsonb_build_object('billed', false, 'reason', 'claim_rejected');
    end if;
    -- authorised by the claim review before 20261029120000, which raised its own invoice, debit and remittance
    if v_claim_status = 'authorized' and exists (
         select 1 from public.invoices ui
          where ui.source_type = 'subcontractor_claim' and ui.source_id = v_claim_id and ui.deleted_at is null) then
      return jsonb_build_object('billed', false, 'reason', 'billed_through_prtcas_claim');
    end if;
    -- a staged visit waiting for its sign-offs is not an unauthorised delivery: no liability, fault or alert
    if coalesce(s.authorization_status, 'pending') <> 'authorized' and v_claim_status in ('draft', 'pending_review') then
      return jsonb_build_object('billed', false, 'reason', 'awaiting_claim_review');
    end if;
    -- authorising the shift does not skip the subcontractor's geofence-verified submit step
    if v_claim_status = 'draft' then
      return jsonb_build_object('billed', false, 'reason', 'claim_not_submitted');
    end if;
  end if;

  -- ---- ENGAGEMENT + CLASSIFICATION GATE ----
  v_eng := public.resolve_shift_engagement(_shift_id);
  if not coalesce((v_eng->>'resolved')::boolean, false) then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'engagement_unresolved', 'high',
      'Shift not billed: engagement could not be determined',
      format('%s — %s: %s. Bind the shift to the correct plan/package before billing.',
             s.client_name, s.shift_date, v_eng->>'reason'));
    return jsonb_build_object('billed', false, 'reason', v_eng->>'reason');
  end if;
  v_plan := (v_eng->>'care_plan_id')::uuid;

  -- Classification AS AT THE SERVICE DATE governs — not the client's current state.
  v_cfg := public.resolve_engagement_config(v_plan, s.shift_date);
  if not coalesce((v_cfg->>'claimable')::boolean, false) then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'classification_not_claimable', 'high',
      'Shift not billed: engagement classification is not confirmed',
      format('%s — %s: %s. Confirm the programme and management type on the plan, then billing will retry.',
             s.client_name, s.shift_date, coalesce(v_cfg->>'reason','not claimable')));
    return jsonb_build_object('billed', false, 'reason', coalesce(v_cfg->>'reason','classification_not_claimable'));
  end if;
  v_class_id := nullif(v_cfg->>'classification_id','')::uuid;
  v_route    := v_cfg->>'claim_route';
  v_prefix   := coalesce(v_cfg->>'invoice_prefix', 'NDIS');

  -- The worker's provider, else the delivering entity's, else the BR-1 space's; a shift a subcontractor
  -- delivered stays theirs even if the worker or entity on it is changed afterwards (delivered_provider_id).
  v_provider := coalesce(public._shift_live_provider(s.employee_id, s.delivered_by_entity_id, s.subcontractor_entity_id),
                         s.delivered_provider_id);

  if v_provider is not null and coalesce(s.authorization_status, 'pending') <> 'authorized' then
    -- Round 4 (D8): its two sign-offs were cleared because what it bills changed (_reset_shift_legs; round 5, D13: or
    -- an edit of the shift, tg_client_shift_authorization_scope), and nobody has authorised or rejected it since: it
    -- waits for two fresh sign-offs (Subcontractor Claims → Shift authorisations), which bill it. That is not an
    -- unauthorised delivery. (Server-only marker; a never-authorised delivery falls through to the liability.)
    if coalesce(s.authorization_status, 'pending') = 'pending'
       and exists (select 1 from public.shift_awaiting_reauthorisation m where m.shift_id = _shift_id) then
      return jsonb_build_object('billed', false, 'reason', 'awaiting_reauthorisation');
    end if;

    update public.client_shifts
    set subcontractor_liability = true, updated_at = now()
    where id = _shift_id and coalesce(subcontractor_liability, false) = false;

    begin
      perform public.record_contractor_fault(
        s.tenant_id, v_provider, 'unauthorized_delivery',
        format('Shift on %s delivered without SC+PRTCAS authorization', s.shift_date),
        _shift_id, s.employee_id);
    exception when others then null;
    end;

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'subcontractor_liability_unauthorized', 'client_shift', _shift_id,
            jsonb_build_object('client', s.client_name, 'authorization_status', s.authorization_status));

    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'unauthorized_subcontractor', 'high',
      'Shift not billed: subcontractor not authorized',
      format('%s — %s. The subcontractor bears the cost until the support coordinator and PRTCAS authorize the shift.',
             s.client_name, s.shift_date));

    return jsonb_build_object('billed', false, 'reason', 'unauthorized_subcontractor');
  end if;

  if coalesce(s.unit_price, 0) <= 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'invoice_skipped_no_rate', 'client_shift', _shift_id,
            jsonb_build_object('reason', 'no_ndis_unit_price', 'client', s.client_name));
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billing_blocked_no_rate', 'medium',
      'Shift not billed: no price set',
      format('%s — %s. Set the support-item price (NDIS price guide), then billing will retry automatically.',
             s.client_name, s.shift_date));
    return jsonb_build_object('billed', false, 'reason', 'no_unit_price');
  end if;

  -- Hours (attendance, else the rostered span), unit of measure (phase A2: 'H' bills worked hours, anything else one
  -- occurrence) and total: one helper, so the claims list shows the signers exactly this amount.
  -- Round 7 (D23): and the item, read by the one whitespace rule (_support_item_code): the item the signers were shown
  -- and their covers hold is the one written on the line (and that the GST, budget bucket and fee tier are found by).
  select b.hours, b.quantity, b.unit, b.total, b.item into v_hours, v_qty, v_unit, v_total, v_item
    from public._shift_billable_amount(_shift_id) b;
  if v_hours is null or v_hours <= 0 then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billing_blocked_no_hours', 'medium',
      'Shift not billed: no worked hours',
      format('%s — %s has no attendance hours and no usable rostered span.', s.client_name, s.shift_date));
    return jsonb_build_object('billed', false, 'reason', 'no_hours');
  end if;

  if v_item is not null then
    select g.gst_treatment
      into v_gst
      from public.ndis_price_guide g
     where g.tenant_id = s.tenant_id and public._support_item_code(g.support_item_number) = v_item
     order by g.effective_from desc nulls last
     limit 1;
  end if;
  if v_total <= 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'invoice_skipped_zero_total', 'client_shift', _shift_id,
            jsonb_build_object('hours', v_hours, 'unit_price', s.unit_price));
    return jsonb_build_object('billed', false, 'reason', 'zero_total');
  end if;

  -- ---- PAYER: plan manager / support coordinator named on the plan ----
  select coalesce(nullif(trim(cp.plan_manager), ''), nullif(trim(cp.support_coordinator), ''))
    into v_billing_name
  from public.care_plans cp
  where cp.id = v_plan;

  if v_billing_name is not null then
    select id into v_partner from public.partners
    where tenant_id = s.tenant_id and name = v_billing_name and deleted_at is null limit 1;
    if v_partner is null then
      insert into public.partners (tenant_id, name, is_customer, is_vendor, notes, created_by)
      values (s.tenant_id, v_billing_name, true, false,
              'Auto-created from care plan billing contact (server-side billing)', _actor)
      returning id into v_partner;
    end if;
  end if;

  -- ---- THE PARTICIPANT-WEEK-PAYER DRAFT ----
  v_week  := public.billing_week_start(s.shift_date);
  v_payer := concat_ws(':', coalesce(v_cfg->>'config_key', v_route), v_plan::text, coalesce(v_partner::text, 'none'));
  perform pg_advisory_xact_lock(hashtextextended(
    'weekly_invoice:' || s.tenant_id::text || ':' || s.client_id::text || ':' || v_week::text || ':' || v_payer, 0));

  select i.id, i.invoice_number into v_invoice_id, v_invoice_number
    from public.invoices i
   where i.tenant_id = s.tenant_id and i.source_type = 'participant_week'
     and i.billing_client_id = s.client_id and i.billing_week_start = v_week
     and i.billing_payer_key = v_payer and i.status = 'draft' and i.deleted_at is null
     and i.reopened_at is null
   for update;

  if v_invoice_id is null then
    v_invoice_id := gen_random_uuid();
    -- The real number (next_invoice_number) is assigned when the week is issued.
    v_invoice_number := 'DRAFT-' || v_invoice_id::text;
    insert into public.invoices
      (id, tenant_id, invoice_number, status, subtotal, tax_amount, total, due_date, created_by,
       source_type, source_id, partner_id, reference, notes, engagement_classification_id,
       billing_client_id, billing_week_start, billing_payer_key, billing_config_key, billing_care_plan_id)
    values
      (v_invoice_id, s.tenant_id, v_invoice_number, 'draft', 0, 0, 0, null, _actor,
       'participant_week', v_invoice_id, v_partner, s.client_name,
       format('%s weekly invoice: %s, services %s to %s. (server-billed, route %s)',
              case when v_cfg->>'program' = 'aged_care' then 'Aged-care' else 'NDIS' end,
              s.client_name, to_char(v_week, 'FMDD Mon YYYY'), to_char(v_week + 6, 'FMDD Mon YYYY'), v_route),
       v_class_id, s.client_id, v_week, v_payer, v_cfg->>'config_key', v_plan);
    v_new_invoice := true;
  end if;

  v_desc := case when v_item is not null
                 then format('NDIS %s: %s (%sh)', v_item, s.client_name, v_hours)
                 else format('Care shift: %s (%sh)', s.client_name, v_hours) end;
  select coalesce(max(li.sort_order), 0) + 1 into v_sort
    from public.invoice_line_items li where li.invoice_id = v_invoice_id;

  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order,
     support_item_number, unit, gst_treatment, shift_id)
  values
    (s.tenant_id, v_invoice_id,
     format('%s — %s %s–%s', v_desc, to_char(s.shift_date, 'Dy DD Mon'),
            left(s.start_time::text, 5), left(s.end_time::text, 5)),
     v_qty, s.unit_price, 0, s.shift_date, v_sort,
     v_item, coalesce(v_unit, 'H'), v_gst, _shift_id)
  returning id into v_line;

  -- The unique index on live links makes a second bill of this shift impossible (it raises).
  insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id, line_item_id, created_by)
  values (s.tenant_id, _shift_id, v_invoice_id, v_line, _actor);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, _actor, case when v_new_invoice then 'created' else 'shift_added' end, 'invoice', v_invoice_id,
          jsonb_build_object('source', 'participant_week', 'week_start', v_week, 'payer_key', v_payer,
                             'shift_id', _shift_id, 'line_item_id', v_line, 'line_total', v_total,
                             'ndis_support_item', v_item,
                             'rate_source', 'ndis_price_guide', 'claim_route', v_route,
                             'config_key', v_cfg->>'config_key', 'classification_id', v_class_id,
                             'classification_version', v_cfg->>'classification_version',
                             'care_plan_id', v_plan, 'billed_by', 'server'));

  -- ---- BUDGET DEBIT: per shift (was per invoice; a weekly invoice debits once per line) ----
  v_code := public.ndis_item_bucket_code(v_item);
  select b.id into v_bucket from public.funding_buckets b
  where b.client_id = s.client_id and b.segment = coalesce(s.segment, 'ndis')
    and coalesce(b.is_active, true)
    and (v_code is null or b.category_code = v_code)
  order by b.created_at limit 1;

  if v_bucket is not null then
    begin
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, shift_id, invoice_id, idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, v_bucket, 'debit', v_total,
         'shift', _shift_id, _shift_id, v_invoice_id, 'debit:shift:' || _shift_id::text,
         format('Invoice debit (week of %s)', v_week), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
      v_debited := true;
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'budget_debit_failed', 'medium',
        'Shift billed but the budget was not debited',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  -- ---- SUBCONTRACTOR REMITTANCE: per shift ----
  if v_provider is not null
     and not exists (select 1 from public.provider_remittances pr where pr.shift_id = _shift_id and pr.entry_kind = 'original') then
    begin
      v_fee_tier := public.classify_umbrella_fee_tier(v_item, s.notes, s.service_type);
      v_fee_frac := public.umbrella_fee_fraction();
      v_fee := round(v_total * v_fee_frac, 2);
      v_remit_amt := round(v_total - v_fee, 2);

      begin
        select public.contractor_on_hold(v_provider) into v_on_hold;
      exception when others then v_on_hold := false;
      end;

      insert into public.provider_remittances
        (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount,
         platform_fee_pct, platform_fee_amount, remittance_amount, fee_tier, status, created_by)
      values
        (s.tenant_id, v_provider, s.client_id, _shift_id, v_invoice_id, v_total,
         round(v_fee_frac * 100, 2), v_fee, v_remit_amt, v_fee_tier,
         case when v_on_hold then 'held' else 'pending' end, _actor);
      v_remit := true;

      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (s.tenant_id, _actor, 'provider_remittance_created', 'provider_remittances', v_invoice_id,
              jsonb_build_object('provider_id', v_provider, 'shift_id', _shift_id, 'gross', v_total,
                                 'fee_pct', round(v_fee_frac * 100, 2), 'fee', v_fee,
                                 'remittance', v_remit_amt, 'fee_tier', v_fee_tier,
                                 'fee_model', 'flat'));
    exception when others then
      -- R1-C3: a staged visit's claim is authorised with the remittance created here; billed without one, the visit
      -- would sit on the invoice with nothing to pay and its claim stuck. Roll the whole billing back instead: the
      -- caller reports billing_failed (authorize_shift and the claim review raise the billing_failed alert with this
      -- message), and a retry bills it cleanly.
      if v_claim_id is not null then
        raise exception 'The subcontractor''s remittance could not be recorded, so the visit was not billed: %', sqlerrm
          using errcode = sqlstate;
      end if;
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'remittance_failed', 'high',
        'Shift billed but the subcontractor remittance was not recorded',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  -- ---- THE STAGED CLAIM FOLLOWS THE SHIFT: its remittance is the delivery's payable row ----
  -- (the space accounting push needs claim.status = 'authorized' and its remittance_id): the original just created,
  -- or, when the visit is billed again after it left its invoice (R1-3), the rebill the reconcile posted when the new
  -- line was linked. The claim records the shift's two signers; the later one authorised it. Whoever ran this billing
  -- (a retry, the sweeper: null) is billed_by.
  if v_claim_id is not null and v_claim_status = 'pending_review'
     and public._claim_payable_remittance(v_claim_id) is not null then
    v_signer := public._later_leg_signer(s.coordinator_authorized_by, s.coordinator_authorized_at,
                                         s.provider_authorized_by, s.provider_authorized_at, _actor);
    update public.subcontractor_shift_claims sc
       set status = 'authorized',
           remittance_id = public._claim_payable_remittance(v_claim_id),
           reviewed_by = v_signer, reviewed_at = now(),
           coordinator_reviewed_by = s.coordinator_authorized_by, coordinator_reviewed_at = s.coordinator_authorized_at,
           prtcas_reviewed_by = s.provider_authorized_by, prtcas_reviewed_at = s.provider_authorized_at,
           updated_at = now()
     where sc.id = v_claim_id and sc.status = 'pending_review';
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_signer, 'subcontractor_claim_authorized', 'subcontractor_shift_claims', v_claim_id,
            jsonb_build_object('model', 'space', 'shift_id', _shift_id, 'invoice_id', v_invoice_id,
                               'gross', v_total, 'via', 'shift_authorisation',
                               'coordinator_by', s.coordinator_authorized_by, 'prtcas_by', s.provider_authorized_by,
                               'billed_by', _actor));
  end if;

  perform public._reconcile_shift_charges(_shift_id, 'shift billed', _actor);

  update public.client_shifts set is_locked = true, locked_at = now() where id = _shift_id;

  return jsonb_build_object(
    'billed', true, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
    'invoice_status', 'draft', 'new_invoice', v_new_invoice,
    'week_start', v_week, 'week_closed', public.billing_week_closed(s.tenant_id, v_week),
    'line_item_id', v_line,
    'total', v_total, 'hours', v_hours, 'quantity', v_qty, 'unit', coalesce(v_unit, 'H'),
    'claim_route', v_route, 'config_key', v_cfg->>'config_key',
    'classification_version', v_cfg->>'classification_version',
    'ndis_claim_created', false, 'claim_on_issue', (v_route = 'ndia_proda' and v_item is not null),
    'budget_debited', v_debited, 'remittance_created', v_remit,
    'fee_pct', round(v_fee_frac * 100, 2));
end; $function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. The hourly sweeper skips what bill_completed_shift now refuses without recording a liability (otherwise those
--    shifts would be rescanned every run, oldest first, and crowd billable shifts out of its batch). Round 2: when it
--    fails to bill a staged visit (a remittance failure now rolls that billing back, R1-C3) it raises the billing_failed
--    alert, as authorize_shift does; other failures stay a warning as before. Round 4 (D8): a subcontractor's shift
--    awaiting re-authorisation (bill_completed_shift's awaiting_reauthorisation) is skipped too.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bill_unbilled_completed_shifts(_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  r record; res jsonb;
  v_billed int := 0; v_skipped int := 0; v_scanned int := 0;
begin
  for r in
    select cs.id
    from public.client_shifts cs
    where cs.status = 'completed'
      and coalesce(cs.segment, 'ndis') in ('ndis', 'aged_care')
      and coalesce(cs.subcontractor_liability, false) = false
      and coalesce(cs.completed_at, cs.updated_at, now()) > now() - interval '60 days'
      and not exists (select 1 from public.invoice_shift_links l
                       where l.shift_id = cs.id and l.released_at is null)
      and coalesce((select max(l.created_at) from public.invoice_shift_links l
                      where l.shift_id = cs.id and l.released_reason = 'removed_by_staff'), '-infinity')
          <= coalesce((select max(l.created_at) from public.invoice_shift_links l
                      where l.shift_id = cs.id and l.released_reason is distinct from 'removed_by_staff'), '-infinity')
      and not exists (
        select 1 from public.invoices i
        where i.tenant_id = cs.tenant_id and i.source_type in ('client_shift', 'shift')
          and i.source_id = cs.id and i.deleted_at is null)
      -- bill_completed_shift refuses these without recording a liability, so they would be rescanned every run and
      -- crowd out billable shifts: a mirror-client visit (billed through PRTCAS's claim), and a staged visit that
      -- isn't ready (claim not submitted, awaiting sign-off, rejected, or billed by the pre-20261029120000 review)
      and not exists (select 1 from public.clients mc where mc.id = cs.client_id and mc.source_participant_id is not null)
      and not exists (
        select 1 from public.subcontractor_shift_claims sc
        where sc.shift_id = cs.id
          and not ((sc.status = 'pending_review' and coalesce(cs.authorization_status, 'pending') = 'authorized')
                   or (sc.status = 'authorized'
                       and not exists (select 1 from public.invoices ui
                                        where ui.source_type = 'subcontractor_claim' and ui.source_id = sc.id
                                          and ui.deleted_at is null))))
      -- round 4 (D8): nor a subcontractor's shift awaiting re-authorisation (its sign-offs were cleared by a reset);
      -- the two fresh sign-offs bill it (authorize_shift). An in-house shift with that marker bills as before.
      and not exists (
        select 1 from public.shift_awaiting_reauthorisation m
        where m.shift_id = cs.id and coalesce(cs.authorization_status, 'pending') = 'pending'
          and coalesce(public._shift_live_provider(cs.employee_id, cs.delivered_by_entity_id, cs.subcontractor_entity_id),
                       cs.delivered_provider_id) is not null)
    order by cs.completed_at nulls last
    limit greatest(_limit, 1)
  loop
    v_scanned := v_scanned + 1;
    begin
      res := public.bill_completed_shift(r.id, null);
      if coalesce((res->>'billed')::boolean, false) then v_billed := v_billed + 1;
      else v_skipped := v_skipped + 1; end if;
    exception when others then
      v_skipped := v_skipped + 1;
      raise warning '[bill_unbilled_completed_shifts] shift % failed: %', r.id, sqlerrm;
      -- A staged visit's billing now rolls back whole when its remittance fails (R1-C3), and this run may be its first
      -- attempt: raise the alert authorize_shift raises, where staff look (de-duplicated while open).
      if exists (select 1 from public.subcontractor_shift_claims sc where sc.shift_id = r.id) then
        begin
          perform public._raise_shift_alert(cs.tenant_id, cs.id, cs.client_id, cs.employee_id,
                    'billing_failed', 'high', 'Shift authorized but billing failed', sqlerrm)
             from public.client_shifts cs where cs.id = r.id;
        exception when others then null;
        end;
      end if;
    end;
  end loop;

  return jsonb_build_object('scanned', v_scanned, 'billed', v_billed, 'skipped', v_skipped);
end; $function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 6b. Round 3 (D3): bill_selected_shifts (Invoicing: the staff-picked batch) bills each visit inside its own block, so
--     one whose billing raises (a staged visit's remittance failure rolls its whole billing back since R1-C3) is rolled
--     back alone: its entry is {shift_id, billed:false, reason:'billing_failed', error:<the error>}, the billing_failed
--     alert is raised for it (outside the rolled-back block, so it stays), it counts as not billed, and every other visit
--     bills as before. The batch-level refusals (unauthenticated, not staff, not found, UNPRICED_SHIFTS) are unchanged,
--     and so is every other key. Main's text otherwise.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bill_selected_shifts(_shift_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_ids uuid[];
  v_found int;
  v_unpriced text;
  v_id uuid;
  v_res jsonb;
  v_blocker text;
  v_results jsonb := '[]'::jsonb;
  v_billed int := 0;
  v_skipped int := 0;
  v_err text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can invoice shifts' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select array_agg(distinct x) into v_ids from unnest(_shift_ids) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'Select at least one shift'; end if;

  select count(*) into v_found from public.client_shifts where id = any(v_ids) and tenant_id = v_tenant;
  if v_found <> array_length(v_ids, 1) then
    raise exception 'Some selected shifts were not found in your organisation' using errcode = 'P0002';
  end if;

  -- Never bill at an invented rate: refuse the whole batch while any selected shift has no price.
  select string_agg(format('%s on %s', coalesce(c.name, 'participant'), cs.shift_date), '; ' order by cs.shift_date)
    into v_unpriced
  from public.client_shifts cs left join public.clients c on c.id = cs.client_id
  where cs.id = any(v_ids) and coalesce(cs.unit_price, 0) <= 0;
  if v_unpriced is not null then
    raise exception 'UNPRICED_SHIFTS: these shifts have no price set, so nothing was invoiced: %', v_unpriced
      using errcode = 'P0001', hint = 'Set the support item / price on each shift (NDIS price guide), then invoice again.';
  end if;

  foreach v_id in array v_ids loop
    -- D3: one visit's failure rolls back that visit only (this block), never the rest of the batch
    begin
      v_res := public.bill_completed_shift(v_id, v_uid);
    exception when others then
      v_err := sqlerrm;
      v_res := jsonb_build_object('billed', false, 'reason', 'billing_failed', 'error', v_err);
      -- outside the rolled-back block, so it stays; an alert that can't be written doesn't fail the batch
      begin
        perform public._raise_shift_alert(cs.tenant_id, cs.id, cs.client_id, cs.employee_id,
                  'billing_failed', 'high', 'Shift not invoiced: billing failed', v_err)
           from public.client_shifts cs where cs.id = v_id;
      exception when others then null;
      end;
    end;
    if coalesce((v_res->>'billed')::boolean, false) and not coalesce((v_res->>'existing')::boolean, false) then
      v_billed := v_billed + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
    if not coalesce((v_res->>'billed')::boolean, false) and v_res->>'reason' is distinct from 'billing_failed' then
      v_blocker := public._shift_billing_blocker(v_id, v_res->>'reason');
      if v_blocker is not null then
        v_res := v_res || jsonb_build_object(
          'blocker', v_blocker,
          'care_plan_id', public.resolve_shift_engagement(v_id)->>'care_plan_id');
      end if;
    end if;
    v_results := v_results || (jsonb_build_object('shift_id', v_id) || v_res);
  end loop;

  return jsonb_build_object('billed', v_billed, 'not_billed', v_skipped, 'results', v_results);
end;
$function$;

comment on function public.bill_selected_shifts(uuid[]) is
  'Staff (is_tenant_staff) bill the selected completed shifts of their tenant through bill_completed_shift. Refuses the whole batch when a shift is not the tenant''s or has no price (UNPRICED_SHIFTS). Each visit is billed on its own: one whose billing raises is rolled back alone and reported as {shift_id, billed:false, reason:billing_failed, error} with a billing_failed alert, and the others bill. A subcontractor''s shift whose sign-offs were cleared by a reset is {shift_id, billed:false, reason:awaiting_reauthorisation} (bill_completed_shift). Returns {billed, not_billed, results:[{shift_id, ...bill_completed_shift result, blocker?, care_plan_id?}]}.';

-- ---------------------------------------------------------------------------------------------------------------
-- 7. _reconcile_shift_charges never reverses or supersedes a remittance raised by PRTCAS's review of a mirror claim.
--    Mechanism: the remittance part acts only on the shift's own tenant's rows. The target it reconciles to comes from
--    the shift's invoice links in that tenant; a mirror claim's remittance is in the umbrella (claim) tenant while its
--    shift is in the legacy subcontractor's own tenant, so it is the only kind of row with another tenant, and it was
--    never charged against those links. The adjustment-row generation still counts every row, so idempotency keys
--    never collide. A space visit's remittance (billed by bill_completed_shift, same tenant) is reconciled as before.
--    MP-5: when the reconcile supersedes the shift's rows (nothing paid yet) and re-posts a rebill, an authorised claim
--    that pointed at one of them now points at that rebill, the one live payable row, which the subcontractor
--    accounting push reads through claim.remittance_id. Once money has moved, rows stay payable (the claim keeps its
--    paid row, and the adjustment rows are flagged 'adjusted' for manual posting, as before).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._reconcile_shift_charges(_shift_id uuid, _reason text DEFAULT NULL::text, _actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  s record; t jsonb; v_target numeric; v_invoice uuid;
  v_budget_net numeric; v_budget_rows int; v_bucket uuid; v_gen int; b record;
  v_rem_net_gross numeric; v_rem_net_fee numeric; v_rem_net numeric; v_rem_rows int; v_rem_last record;
  v_fee numeric; v_posted jsonb := '[]'::jsonb; v_reason text := coalesce(nullif(btrim(_reason), ''), 'reconciled');
  v_client_name text; v_superseded boolean := false; v_rebill uuid;
begin
  if _shift_id is null then return null; end if;
  -- Cheap exit: nothing was ever charged for this shift.
  if not exists (select 1 from public.budget_ledger bl where bl.shift_id = _shift_id and bl.entry_type = 'debit'
                   and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill'))
     and not exists (select 1 from public.provider_remittances pr where pr.shift_id = _shift_id) then
    return jsonb_build_object('shift_id', _shift_id, 'changed', false, 'reason', 'nothing_charged');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('shift_charges:' || _shift_id::text, 0));
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.shift_date into s from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null then return null; end if;

  t := public._shift_charge_target(_shift_id);
  v_target := (t->>'target')::numeric;
  v_invoice := nullif(t->>'invoice_id', '')::uuid;

  -- ---- budget ledger ----
  select coalesce(sum(bl.amount), 0), count(*) into v_budget_net, v_budget_rows
    from public.budget_ledger bl
   where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill');
  if v_budget_rows > 0 and v_budget_net <> v_target then
    -- generation: one more than every adjustment row so far, so each posting gets fresh keys
    select count(*) + 1 into v_gen from public.budget_ledger bl
     where bl.shift_id = _shift_id and bl.source_type in ('shift_reversal', 'shift_rebill');
    -- reverse the net, per bucket it was charged to
    for b in
      select bl.funding_bucket_id, bl.client_id, sum(bl.amount) as net
        from public.budget_ledger bl
       where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')
       group by bl.funding_bucket_id, bl.client_id
      having sum(bl.amount) <> 0
    loop
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, shift_id, invoice_id,
         idempotency_key, description, created_by)
      values
        (s.tenant_id, b.client_id, b.funding_bucket_id, 'debit', -b.net, 'shift_reversal', _shift_id, _shift_id, v_invoice,
         format('debit:shift:%s:rev%s:%s', _shift_id, v_gen, coalesce(b.funding_bucket_id::text, 'none')),
         format('Reversal of shift debit (%s)', v_reason), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end loop;
    if v_target > 0 then
      select bl.funding_bucket_id into v_bucket from public.budget_ledger bl
       where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.amount > 0
         and bl.source_type in ('shift', 'shift_rebill')
       order by bl.created_at desc, bl.id desc limit 1;
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, shift_id, invoice_id,
         idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, v_bucket, 'debit', v_target, 'shift_rebill', _shift_id, _shift_id, v_invoice,
         format('debit:shift:%s:re%s', _shift_id, v_gen),
         format('Shift debit re-posted from approved attendance (%s)', v_reason), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
    v_posted := v_posted || jsonb_build_object('ledger', 'budget', 'before', v_budget_net, 'after', v_target);
  end if;

  -- ---- subcontractor remittance ----
  -- Only the shift's own tenant's remittances follow its invoice links. A row in another tenant was raised by
  -- PRTCAS's review of a mirror claim (the shift lives in the legacy subcontractor's own tenant): it was never
  -- charged against these links, and an edit of that shift must not reverse or supersede it.
  select coalesce(sum(pr.gross_amount), 0), coalesce(sum(pr.platform_fee_amount), 0), coalesce(sum(pr.remittance_amount), 0), count(*)
    into v_rem_net_gross, v_rem_net_fee, v_rem_net, v_rem_rows
    from public.provider_remittances pr where pr.shift_id = _shift_id and pr.tenant_id = s.tenant_id;
  if v_rem_rows > 0 and v_rem_net_gross <> v_target then
    select pr.* into v_rem_last from public.provider_remittances pr
     where pr.shift_id = _shift_id and pr.tenant_id = s.tenant_id and pr.entry_kind in ('original', 'rebill')
     order by pr.created_at desc, pr.id desc limit 1;
    select count(*) + 1 into v_gen from public.provider_remittances pr
     where pr.shift_id = _shift_id and pr.entry_kind in ('reversal', 'rebill');
    if v_rem_net_gross <> 0 or v_rem_net_fee <> 0 or v_rem_net <> 0 then
      insert into public.provider_remittances
        (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount, platform_fee_pct, platform_fee_amount,
         remittance_amount, fee_tier, status, created_by, entry_kind, adjustment_reason, idempotency_key)
      values
        (v_rem_last.tenant_id, v_rem_last.provider_id, v_rem_last.client_id, _shift_id, v_invoice,
         -v_rem_net_gross, v_rem_last.platform_fee_pct, -v_rem_net_fee, -v_rem_net, v_rem_last.fee_tier,
         'pending', _actor, 'reversal', v_reason, format('remit:shift:%s:rev%s', _shift_id, v_gen))
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
    -- Nothing paid or recovered on this shift yet: the earlier rows (and this reversal) are superseded,
    -- so only the re-post below is payable. Once money has moved, rows stay payable and
    -- mark_remittance_paid settles the shift's net.
    if not exists (select 1 from public.provider_remittances pr
                    where pr.shift_id = _shift_id and pr.tenant_id = s.tenant_id and pr.status = 'paid') then
      update public.provider_remittances pr
         set status = 'superseded', updated_at = now()
       where pr.shift_id = _shift_id and pr.tenant_id = s.tenant_id and pr.status in ('pending', 'approved', 'held');
      v_superseded := true;
    end if;
    if v_target > 0 then
      v_fee := round(v_target * coalesce(v_rem_last.platform_fee_pct, 0) / 100.0, 2);
      insert into public.provider_remittances
        (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount, platform_fee_pct, platform_fee_amount,
         remittance_amount, fee_tier, status, created_by, entry_kind, adjustment_reason, idempotency_key)
      values
        (v_rem_last.tenant_id, v_rem_last.provider_id, v_rem_last.client_id, _shift_id, v_invoice,
         v_target, v_rem_last.platform_fee_pct, v_fee, round(v_target - v_fee, 2), v_rem_last.fee_tier,
         'pending', _actor, 'rebill', v_reason, format('remit:shift:%s:re%s', _shift_id, v_gen))
      on conflict (idempotency_key) where idempotency_key is not null do nothing
      returning id into v_rebill;
      -- MP-5: the authorised claim follows its delivery's one live payable row
      if v_superseded and v_rebill is not null then
        update public.subcontractor_shift_claims sc
           set remittance_id = v_rebill, updated_at = now()
         where sc.shift_id = _shift_id and sc.status = 'authorized'
           and sc.remittance_id in (select pr.id from public.provider_remittances pr
                                     where pr.shift_id = _shift_id and pr.tenant_id = s.tenant_id);
      end if;
    end if;
    v_posted := v_posted || jsonb_build_object('ledger', 'remittance', 'before', v_rem_net_gross, 'after', v_target);
  end if;

  if (t->>'billed')::numeric > v_target then
    select c.name into v_client_name from public.clients c where c.id = s.client_id;
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billed_exceeds_attendance', 'medium', 'Billed more than approved attendance supports',
      format('%s — %s: invoiced %s, approved attendance supports %s (%s h). The budget and remittance follow attendance; correct the invoice (dispute, revert to draft, correct, re-issue).',
             coalesce(v_client_name, 'Participant'), s.shift_date, t->>'billed', v_target, t->>'supported_hours'));
  end if;

  if jsonb_array_length(v_posted) > 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'shift_charges_reconciled', 'client_shift', _shift_id,
            jsonb_build_object('reason', v_reason, 'target', v_target, 'billed', t->'billed',
                               'supported_hours', t->'supported_hours', 'invoice_id', v_invoice, 'posted', v_posted));
  end if;
  return jsonb_build_object('shift_id', _shift_id, 'changed', jsonb_array_length(v_posted) > 0, 'target', v_target,
                            'billed', t->'billed', 'supported_hours', t->'supported_hours', 'posted', v_posted);
end $function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 8. RSC-7: the plan-manager review was never created for PRTCAS's claim invoice because
--    resolve_invoice_participant did not know source_type 'subcontractor_claim', so ensure_pm_invoice_review returned
--    NULL (and the old caller swallowed any error). It now resolves the claim's participant.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_invoice_participant(_invoice_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select coalesce(
    -- a weekly participant invoice
    (select i.billing_client_id from public.invoices i
      where i.id = _invoice_id and i.source_type = 'participant_week'),
    -- a legacy per-shift invoice
    (select cs.client_id from public.invoices i
       join public.client_shifts cs on cs.id = i.source_id
      where i.id = _invoice_id and i.source_type = 'client_shift'),
    -- PRTCAS's invoice for a subcontractor's delivery (review_subcontractor_claim): the claim's participant
    (select c.participant_id from public.invoices i
       join public.subcontractor_shift_claims c on c.id = i.source_id
      where i.id = _invoice_id and i.source_type = 'subcontractor_claim'),
    -- received from a third party, or keyed by hand, through PM intake
    (select pi.participant_id from public.pm_invoice_intake pi where pi.invoice_id = _invoice_id)
  );
$function$;

comment on function public.resolve_invoice_participant(uuid) is
  'The participant an invoice relates to: the weekly invoice''s participant, the shift that produced a legacy per-shift invoice, the claim behind PRTCAS''s subcontractor_claim invoice, or its PM intake record. There is no participant column on invoices - contact_id is a CRM contact, not a client. Server-side only: its callers are SECURITY DEFINER (ensure_pm_invoice_review, get_participant_plan_statement).';

-- AUTHZ-5: it has no caller check and answers for any invoice id, so the app can't execute it (nothing in src/ or
-- supabase/functions calls it; its two callers above are SECURITY DEFINER).
revoke execute on function public.resolve_invoice_participant(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 9. review_subcontractor_claim: same signature, two legs, money once (see the header).
--    Round 1: an auditor login signs nothing (AUTHZ-1); the visit re-check is shared with the claims list and refuses
--    a mirror visit already billed in the subcontractor's own workspace (MP-2); the mirror support item is validated
--    and snapshotted at the first sign-off, and a different item at a later sign-off clears the other leg (MP-3,
--    AUTHZ-2); a space visit whose shift already has both legs is billed again and reported as 'billing_retried', and
--    the authorised claim records the shift's two signers (AUTHZ-3); a billing failure is 'billing_failed' (C1).
--    Round 2: a mirror claim whose visit's item changed since the first sign-off is reset with no leg recorded
--    ('item_changed', AZ1-F2); the caller-independent engagement gates refuse every mirror sign-off, the first too
--    (AZ1-F3, shared with the list); money needs both signer columns, not only the times (R1-C1); a link to an
--    existing billing takes the payable row, never a superseded one.
--    Round 3 (D4): a trailing _seen_item, the support item the caller's claims-list row showed ('' when it showed no
--    item; null when the caller doesn't say). On a mirror claim whose visit's item changed since the first sign-off, a
--    caller who was shown the new item and states the amount gets one call: both sign-offs are cleared, the new item
--    snapshotted and the caller's leg recorded (leg_recorded, item_reset true). Otherwise the call still records no
--    leg (item_changed). The six-argument signature is dropped so there is one function; the grants are as before.
--    Round 5 (D12): its calls of authorize_shift (a space leg, a space reject) pass the shift's billable total now as
--    _seen_total - the amount its list shows - since authorize_shift requires one in a client session.
-- ---------------------------------------------------------------------------------------------------------------
drop function if exists public.review_subcontractor_claim(uuid, text, numeric, numeric, text, text);

CREATE OR REPLACE FUNCTION public.review_subcontractor_claim(_claim_id uuid, _decision text, _gross numeric DEFAULT NULL::numeric, _fee_pct numeric DEFAULT NULL::numeric, _fee_tier text DEFAULT NULL::text, _note text DEFAULT NULL::text, _seen_item text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid(); r public.subcontractor_shift_claims; s public.client_shifts;
  v_shift_id uuid; v_model text; v_is_op boolean; v_is_staff boolean; v_valid boolean := true; v_problem text;
  v_coord_by uuid; v_prtcas_by uuid; v_coord_done boolean; v_prtcas_done boolean;
  v_leg text; v_amount numeric; v_reset boolean := false; v_old_amount numeric; v_old_coord uuid; v_old_prtcas uuid;
  v_live_item text; v_old_item text; v_item_reset boolean := false;
  v_auth jsonb; v_bill jsonb; v_billing_reason text; v_status text; v_retried boolean := false; v_signer uuid;
  v_remit_id uuid; v_invoice_id uuid; v_invoice_no text;
  -- mirror money
  v_gross numeric; v_tier text; v_frac numeric; v_fee_pct numeric; v_fee numeric; v_remit numeric;
  v_seg text; v_eng jsonb; v_plan uuid; v_cfg jsonb; v_route text; v_prefix text; v_class_id uuid;
  v_item text; v_uom text; v_hours numeric; v_qty numeric; v_unit numeric; v_pname text;
  v_code text; v_bucket uuid; v_debited boolean := false; v_pm uuid; v_ndis uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  -- An auditor login signs (or rejects) nothing: whoever controls it could give the other leg.
  if public._is_auditor_login(v_uid) then
    raise exception 'auditor_login_cannot_sign' using errcode = '42501';
  end if;
  -- NULL is refused too: '<>' would let it fall through to authorise.
  if _decision is null or _decision not in ('authorize', 'reject') then
    raise exception 'invalid decision' using errcode = '22023', hint = 'The decision is authorize or reject.';
  end if;

  -- Lock order shift -> claim, the same order billing takes (bill_completed_shift locks the shift, then updates
  -- the claim).
  select c.shift_id into v_shift_id from public.subcontractor_shift_claims c where c.id = _claim_id;
  if not found then raise exception 'claim_not_found'; end if;
  select * into s from public.client_shifts where id = v_shift_id for update;
  select * into r from public.subcontractor_shift_claims where id = _claim_id for update;

  -- is distinct from: a caller with no tenant (NULL) is refused too, not let through by a NULL comparison.
  if public.get_user_tenant_id(v_uid) is distinct from r.tenant_id then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  v_is_staff := public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
                or public.has_role(v_uid, 'platform_admin'::app_role);
  if not v_is_staff then raise exception 'not_authorised' using errcode = '42501'; end if;
  if r.status <> 'pending_review' then raise exception 'already_reviewed'; end if;
  v_is_op := public.is_prtcas_operator(v_uid);

  -- BR-1 space: the visit is a PRTCAS-tenant shift in the subcontractor's partition (staged with no
  -- subcontractor_tenant_id). Mirror: a legacy own-tenant subcontractor's shift on its copy of the participant.
  v_model := case when r.subcontractor_tenant_id is null then 'space' else 'mirror' end;

  -- The claim is a snapshot taken when the visit completed: check the visit is still that visit (the same check the
  -- claims list shows as blocked_reason).
  v_problem := public._subcontractor_claim_visit_problem(v_model, r.tenant_id, r.entity_id, r.participant_id, r.shift_id);
  v_valid := v_problem is null;

  -- ===================================================== REJECT
  if _decision = 'reject' then
    if v_model = 'space' and v_valid then
      if public.shift_invoice_id(s.id) is not null then
        raise exception 'The visit is already billed on invoice %: correct it through the invoice, not the claim.',
          (select i.invoice_number from public.invoices i where i.id = public.shift_invoice_id(s.id))
          using errcode = 'check_violation';
      end if;
      -- the shift is rejected too, so its own billing refuses it (bill_completed_shift also refuses a rejected claim).
      -- Round 5 (D12): the amount is the shift's billable total now, what the claims list shows (shift_amount); round
      -- 6 (D17): the item is the one it bills on now ('' for none).
      perform public.authorize_shift(s.id, case when v_is_op then 'provider' else 'coordinator' end, false, _note,
                                     coalesce((select b.total from public._shift_billable_amount(s.id) b), 0),
                                     coalesce((select b.item from public._shift_billable_amount(s.id) b), ''));
    end if;
    update public.subcontractor_shift_claims
       set status = 'rejected', review_note = _note, reviewed_by = v_uid, reviewed_at = now(), updated_at = now()
     where id = _claim_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, v_uid, 'subcontractor_claim_rejected', 'subcontractor_shift_claims', _claim_id,
            jsonb_build_object('model', v_model, 'shift_id', r.shift_id, 'note', _note, 'visit_problem', v_problem));
    if v_model = 'space' then
      select cs.coordinator_authorized_at is not null, cs.provider_authorized_at is not null
        into v_coord_done, v_prtcas_done from public.client_shifts cs where cs.id = r.shift_id;
    else
      v_coord_done := r.coordinator_reviewed_at is not null; v_prtcas_done := r.prtcas_reviewed_at is not null;
    end if;
    return jsonb_build_object('status', 'rejected', 'model', v_model, 'leg', null,
      'coordinator_done', coalesce(v_coord_done, false), 'prtcas_done', coalesce(v_prtcas_done, false),
      'approved_gross', r.approved_gross, 'approved_item', r.approved_item, 'amount_reset', false, 'item_reset', false,
      'remittance_id', null, 'invoice_id', null, 'invoice_number', null, 'billing', null, 'billing_reason', null);
  end if;

  -- ===================================================== AUTHORISE
  if not v_valid then
    raise exception '%: this claim can''t be authorised. Reject it, or correct the visit first.', v_problem
      using errcode = 'check_violation';
  end if;

  if v_model = 'space' then
    -- ---------------------------------------------- SPACE: the shift's two legs are the gate
    if _gross is not null then
      raise exception 'the amount for a space visit comes from the shift''s price' using errcode = '22023';
    end if;
    v_coord_by  := case when s.coordinator_authorized_at is not null then s.coordinator_authorized_by end;
    v_prtcas_by := case when s.provider_authorized_at is not null then s.provider_authorized_by end;

    if coalesce(s.authorization_status, 'pending') = 'authorized' then
      -- Both legs are in already (e.g. given before the subcontractor submitted the visit, or billing failed when the
      -- second leg was given): bill it again. No leg is recorded.
      v_retried := true;
      begin
        v_bill := public.bill_completed_shift(s.id, v_uid);
      exception when others then
        perform public._raise_shift_alert(s.tenant_id, s.id, s.client_id, s.employee_id,
          'billing_failed', 'high', 'Shift authorized but billing failed', sqlerrm);
        v_bill := jsonb_build_object('billed', false, 'reason', 'billing_failed');
      end;
    else
      v_leg := public._subcontractor_claim_next_leg(v_uid, v_is_op, v_is_staff, v_coord_by, v_prtcas_by);
      if v_leg is null then
        raise exception '%', public._subcontractor_claim_leg_refusal(v_uid, v_coord_by, v_prtcas_by) using errcode = '42501';
      end if;
      -- authorize_shift holds every check (roles, tenant, two people, audit) and bills when both legs are in. Round 5
      -- (D12): the amount the leg is recorded for is the shift's billable total now, what the claims list shows
      -- (shift_amount; the R1-4 limit of the header is unchanged for a space claim); round 6 (D17): the item is the one
      -- it bills on now ('' for none; the claims list shows no item for a space claim, the same limit).
      v_auth := public.authorize_shift(s.id, case when v_leg = 'prtcas' then 'provider' else 'coordinator' end, true, _note,
                                       coalesce((select b.total from public._shift_billable_amount(s.id) b), 0),
                                       coalesce((select b.item from public._shift_billable_amount(s.id) b), ''));
      v_bill := nullif(v_auth->'billing', 'null'::jsonb);
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (r.tenant_id, v_uid, 'subcontractor_claim_leg_recorded', 'subcontractor_shift_claims', _claim_id,
              jsonb_build_object('model', 'space', 'leg', v_leg, 'shift_id', s.id,
                                 'coordinator_done', v_auth->'coordinator_done', 'prtcas_done', v_auth->'provider_done',
                                 'note', _note));
    end if;

    select * into s from public.client_shifts where id = r.shift_id;
    select * into r from public.subcontractor_shift_claims where id = _claim_id;
    -- Billed before this claim was submitted for review (a claim from before 20261029120000, or one whose
    -- remittance billing created), or its deleted invoice was restored after both legs were signed again: the claim
    -- takes that billing's payable remittance (never a superseded row), and the shift's two signers.
    if r.status = 'pending_review' and coalesce(s.authorization_status, 'pending') = 'authorized'
       and public.shift_invoice_id(s.id) is not null then
      v_remit_id := public._claim_payable_remittance(_claim_id);
      if v_remit_id is not null then
        v_signer := coalesce(public._later_leg_signer(s.coordinator_authorized_by, s.coordinator_authorized_at,
                                                      s.provider_authorized_by, s.provider_authorized_at, v_uid), v_uid);
        update public.subcontractor_shift_claims
           set status = 'authorized', remittance_id = v_remit_id, reviewed_by = v_signer, reviewed_at = now(),
               coordinator_reviewed_by = s.coordinator_authorized_by, coordinator_reviewed_at = s.coordinator_authorized_at,
               prtcas_reviewed_by = s.provider_authorized_by, prtcas_reviewed_at = s.provider_authorized_at,
               updated_at = now()
         where id = _claim_id;
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (r.tenant_id, v_signer, 'subcontractor_claim_authorized', 'subcontractor_shift_claims', _claim_id,
                jsonb_build_object('model', 'space', 'shift_id', s.id, 'remittance_id', v_remit_id,
                                   'via', 'existing_shift_billing', 'coordinator_by', s.coordinator_authorized_by,
                                   'prtcas_by', s.provider_authorized_by, 'billed_by', v_uid));
        select * into r from public.subcontractor_shift_claims where id = _claim_id;
      end if;
    end if;
    if r.status = 'authorized' and _note is not null then
      update public.subcontractor_shift_claims set review_note = _note where id = _claim_id;
    end if;

    v_status := case when r.status = 'authorized' then 'authorized'
                     when v_retried then 'billing_retried' else 'leg_recorded' end;
    if r.status <> 'authorized' and coalesce(s.authorization_status, 'pending') = 'authorized' then
      v_billing_reason := coalesce(v_bill->>'reason',
                                   case when v_bill is null then 'billing_failed' else 'remittance_not_created' end);
    end if;
    if r.status = 'authorized' then
      v_invoice_id := public.shift_invoice_id(s.id);
      select i.invoice_number into v_invoice_no from public.invoices i where i.id = v_invoice_id;
    end if;
    return jsonb_build_object('status', v_status, 'model', 'space', 'leg', v_leg,
      'coordinator_done', s.coordinator_authorized_at is not null, 'prtcas_done', s.provider_authorized_at is not null,
      'approved_gross', null, 'approved_item', null, 'amount_reset', false, 'item_reset', false,
      'remittance_id', r.remittance_id, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_no,
      'billing', v_bill, 'billing_reason', v_billing_reason);
  end if;

  -- ---------------------------------------------- MIRROR: the claim carries the two legs
  v_coord_by  := case when r.coordinator_reviewed_at is not null then r.coordinator_reviewed_by end;
  v_prtcas_by := case when r.prtcas_reviewed_at is not null then r.prtcas_reviewed_by end;
  v_old_coord := v_coord_by; v_old_prtcas := v_prtcas_by; v_old_amount := r.approved_gross; v_old_item := r.approved_item;
  -- The support item the sign-offs agree on: the visit's item, else the claim's service type, only when it is a PAPL
  -- item current at the visit date (free text is no item).
  v_live_item := coalesce(public._papl_item_at(s.ndis_support_item_number, r.shift_date),
                          public._papl_item_at(r.service_type, r.shift_date));
  -- AZ1-F3: a claim that can't be billed as it stands is not signed at all, first sign-off included (the claims list
  -- shows the same reason): one active plan covering the date, a claimable classification, a claim route, and an item
  -- on the NDIA route.
  v_eng := public._subcontractor_claim_engagement(r.participant_id, r.shift_date, v_live_item);
  if v_eng->>'problem' is not null then
    raise exception '%', v_eng->>'problem' using errcode = 'check_violation';
  end if;
  v_amount := round(_gross, 2);
  -- checked after rounding, so 0.004 is not a positive amount
  if _gross is not null and not (v_amount > 0) then
    raise exception 'a positive gross claim amount is required' using errcode = '22023';
  end if;
  if v_coord_by is null and v_prtcas_by is null then
    if v_amount is null then raise exception 'a positive gross claim amount is required' using errcode = '22023'; end if;
  else
    -- AZ1-F2: the visit's item changed since the first sign-off (the subcontractor can edit its own shift). The
    -- earlier sign-off was for another item, so it no longer counts: both sign-offs are cleared and the new item is
    -- snapshotted. D4: a caller whose claims-list row showed the new item (_seen_item, '' for no item) and who states
    -- the amount gives a first sign-off on it in this same call (recorded below, item_reset). Anyone else was shown
    -- another item (or doesn't say), so NO leg is recorded (status item_changed); the next sign-off is a first one.
    -- (round 7, D23: _seen_item is read by the one whitespace rule, as v_live_item is by _papl_item_at)
    if v_live_item is distinct from r.approved_item
       and _seen_item is not null and public._support_item_code(_seen_item) is not distinct from v_live_item
       and v_amount is not null then
      v_item_reset := true;
      v_coord_by := null; v_prtcas_by := null;
    elsif v_live_item is distinct from r.approved_item then
      update public.subcontractor_shift_claims
         set approved_item = v_live_item,
             coordinator_reviewed_by = null, coordinator_reviewed_at = null,
             prtcas_reviewed_by = null, prtcas_reviewed_at = null,
             updated_at = now()
       where id = _claim_id;
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
      values (r.tenant_id, v_uid, 'subcontractor_claim_item_reset', 'subcontractor_shift_claims', _claim_id,
              jsonb_build_object('approved_item', v_old_item, 'coordinator_by', v_old_coord, 'prtcas_by', v_old_prtcas),
              jsonb_build_object('approved_item', v_live_item, 'leg', null, 'note', _note));
      return jsonb_build_object('status', 'item_changed', 'model', 'mirror', 'leg', null,
        'coordinator_done', false, 'prtcas_done', false,
        'approved_gross', r.approved_gross, 'approved_item', v_live_item, 'amount_reset', false, 'item_reset', true,
        'remittance_id', null, 'invoice_id', null, 'invoice_number', null, 'billing', null, 'billing_reason', null);
    elsif v_amount is null then
      v_amount := r.approved_gross;
    elsif v_amount is distinct from r.approved_gross then
      -- A different amount: the earlier sign-off was for another amount, so it no longer counts. Two people always
      -- agree on the same amount.
      v_reset := true;
      v_coord_by := null; v_prtcas_by := null;
    end if;
  end if;

  v_leg := public._subcontractor_claim_next_leg(v_uid, v_is_op, v_is_staff, v_coord_by, v_prtcas_by);
  if v_leg is null then
    raise exception '%', public._subcontractor_claim_leg_refusal(v_uid, v_coord_by, v_prtcas_by) using errcode = '42501';
  end if;

  update public.subcontractor_shift_claims
     set approved_gross = v_amount,
         approved_item = v_live_item,
         coordinator_reviewed_by = case when v_leg = 'coordinator' then v_uid else v_coord_by end,
         coordinator_reviewed_at = case when v_leg = 'coordinator' then now()
                                        when v_coord_by is null then null else coordinator_reviewed_at end,
         prtcas_reviewed_by = case when v_leg = 'prtcas' then v_uid else v_prtcas_by end,
         prtcas_reviewed_at = case when v_leg = 'prtcas' then now()
                                   when v_prtcas_by is null then null else prtcas_reviewed_at end,
         updated_at = now()
   where id = _claim_id
  returning * into r;
  if v_reset then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (r.tenant_id, v_uid, 'subcontractor_claim_amount_reset', 'subcontractor_shift_claims', _claim_id,
            jsonb_build_object('approved_gross', v_old_amount, 'coordinator_by', v_old_coord, 'prtcas_by', v_old_prtcas),
            jsonb_build_object('approved_gross', v_amount, 'leg', v_leg));
  end if;
  if v_item_reset then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (r.tenant_id, v_uid, 'subcontractor_claim_item_reset', 'subcontractor_shift_claims', _claim_id,
            jsonb_build_object('approved_item', v_old_item, 'coordinator_by', v_old_coord, 'prtcas_by', v_old_prtcas),
            jsonb_build_object('approved_item', v_live_item, 'leg', v_leg, 'note', _note));
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'subcontractor_claim_leg_recorded', 'subcontractor_shift_claims', _claim_id,
          jsonb_build_object('model', 'mirror', 'leg', v_leg, 'approved_gross', v_amount, 'amount_reset', v_reset,
                             'item_reset', v_item_reset, 'approved_item', v_live_item,
                             'coordinator_done', r.coordinator_reviewed_at is not null,
                             'prtcas_done', r.prtcas_reviewed_at is not null, 'note', _note));

  -- Both legs, by two recorded people (R1-C1: the signer columns too, not only the times).
  if r.coordinator_reviewed_at is null or r.prtcas_reviewed_at is null
     or r.coordinator_reviewed_by is null or r.prtcas_reviewed_by is null then
    return jsonb_build_object('status', 'leg_recorded', 'model', 'mirror', 'leg', v_leg,
      'coordinator_done', r.coordinator_reviewed_at is not null, 'prtcas_done', r.prtcas_reviewed_at is not null,
      'approved_gross', v_amount, 'approved_item', r.approved_item, 'amount_reset', v_reset, 'item_reset', v_item_reset,
      'remittance_id', null, 'invoice_id', null, 'invoice_number', null, 'billing', null, 'billing_reason', null);
  end if;

  -- ---------------------------------------------- MIRROR: both legs in -> the money, all or nothing
  -- Nothing below swallows an error: any failure refuses the whole authorisation and nothing persists (this
  -- replaces the earlier "the payout stands" behaviour — success is never reported when part of it failed).
  v_gross := v_amount;

  -- Engagement as at the service date (checked above, before the leg, by _subcontractor_claim_engagement): the one
  -- active plan of the participant's programme covering the date, its claimable classification and its claim route.
  v_seg := v_eng->>'segment';
  v_pname := v_eng->>'participant_name';
  v_plan := (v_eng->>'care_plan_id')::uuid;
  v_cfg := v_eng->'config';
  v_route := v_cfg->>'claim_route';
  v_prefix := coalesce(v_cfg->>'invoice_prefix', 'NDIS');
  v_class_id := nullif(v_cfg->>'classification_id', '')::uuid;

  -- Support item: only the one both sign-offs agreed (validated against the PAPL when it was snapshotted; the NDIA
  -- route's need for one was checked with it above).
  v_item := r.approved_item;
  if v_item is not null then
    select pc.unit into v_uom from ndis.papl_catalogue pc
     where pc.item_number = v_item and pc.effective_from <= r.shift_date
       and (pc.effective_to is null or pc.effective_to >= r.shift_date)
     order by pc.effective_from desc limit 1;
  end if;

  -- One line whose total is exactly the agreed amount: hours x a whole-cent rate when it divides, else one unit.
  v_hours := coalesce(r.hours, 0);
  if v_hours > 0 and coalesce(v_uom, 'H') in ('H', 'Hour') and round(v_gross / v_hours, 2) * v_hours = v_gross then
    v_qty := v_hours; v_unit := round(v_gross / v_hours, 2);
  else
    v_qty := 1; v_unit := v_gross;
  end if;

  v_invoice_no := public.next_invoice_number(r.tenant_id, v_prefix);
  insert into public.invoices
    (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, created_by,
     source_type, source_id, reference, notes, engagement_classification_id)
  values
    (r.tenant_id, v_invoice_no, v_gross, 0, v_gross, (current_date + 14), v_uid,
     'subcontractor_claim', _claim_id, coalesce(v_pname, 'Participant'),
     format('Subcontractor delivery on %s, authorised via claim review. Route %s.', r.shift_date, v_route),
     v_class_id)
  on conflict (tenant_id, source_type, source_id) where (deleted_at is null and source_type is not null and source_id is not null)
  do nothing
  returning id into v_invoice_id;
  if v_invoice_id is null then
    raise exception 'An invoice already exists for this claim' using errcode = 'unique_violation';
  end if;
  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, support_item_number, sort_order)
  values
    (r.tenant_id, v_invoice_id,
     format('Subcontracted support %s(%sh)', coalesce('[' || v_item || '] ', ''), r.hours),
     v_qty, v_unit, 0, r.shift_date, v_item, 1);

  -- The payout: flat umbrella fee; the recorded tier is descriptive only (_fee_pct is ignored).
  v_tier := lower(coalesce(_fee_tier, 'direct'));
  if v_tier not in ('direct', 'sil', 'sleepover', 'group', 'coordination') then v_tier := 'direct'; end if;
  v_frac := public.umbrella_fee_fraction();
  v_fee_pct := round(v_frac * 100, 2);
  v_fee := round(v_gross * v_frac, 2);
  v_remit := round(v_gross - v_fee, 2);
  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount,
    platform_fee_pct, platform_fee_amount, remittance_amount, status, created_by, fee_tier)
  values (r.tenant_id, r.provider_id, r.participant_id, r.shift_id, v_invoice_id, v_gross,
    v_fee_pct, v_fee, v_remit, 'pending', v_uid, v_tier)
  returning id into v_remit_id;

  if v_route = 'plan_manager_invoice' then
    v_pm := public.ensure_pm_invoice_review(v_invoice_id);
    if v_pm is null then
      -- the plan manager isn't on the platform: the invoice stands and is sent outside it
      perform public._notify_tenant_managers(r.tenant_id,
        'Subcontractor claim invoice not queued for plan-manager review',
        format('%s (%s, %s) was raised but could not be queued for plan-manager review: no active plan-manager engagement for this participant.',
               v_invoice_no, coalesce(v_pname, 'Participant'), to_char(r.shift_date, 'FMDD Mon')),
        'warning', '/finance');
    end if;
  end if;

  -- One NDIA claim per delivery, ever.
  if v_route = 'ndia_proda' and not exists (
    select 1 from public.ndis_claims where tenant_id = r.tenant_id and shift_id = r.shift_id
  ) then
    insert into public.ndis_claims
      (tenant_id, client_id, support_item_number, quantity, unit_price, total,
       claim_date, status, invoice_id, shift_id, notes, engagement_classification_id)
    values
      (r.tenant_id, r.participant_id, v_item, v_qty, v_unit, v_gross,
       r.shift_date, 'draft', v_invoice_id, r.shift_id,
       format('Auto-drafted from authorised subcontractor claim %s', _claim_id), v_class_id)
    returning id into v_ndis;
  end if;

  v_code := public.ndis_item_bucket_code(v_item);
  select b.id into v_bucket from public.funding_buckets b
   where b.client_id = r.participant_id and b.segment = v_seg and coalesce(b.is_active, true)
     and (v_code is null or b.category_code = v_code)
   order by b.created_at limit 1;
  if v_bucket is not null then
    insert into public.budget_ledger
      (tenant_id, client_id, funding_bucket_id, entry_type, amount,
       source_type, source_id, invoice_id, idempotency_key, description, created_by)
    values
      (r.tenant_id, r.participant_id, v_bucket, 'debit', v_gross,
       'subcontractor_claim', _claim_id, v_invoice_id, 'debit:claim:' || _claim_id::text,
       'Participant budget debit (subcontractor claim)', v_uid)
    on conflict (idempotency_key) where idempotency_key is not null do nothing;
    v_debited := found;
  end if;

  update public.subcontractor_shift_claims
     set status = 'authorized', review_note = _note, reviewed_by = v_uid, reviewed_at = now(),
         remittance_id = v_remit_id, updated_at = now()
   where id = _claim_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'subcontractor_claim_authorized', 'subcontractor_shift_claims', _claim_id,
          jsonb_build_object('model', 'mirror', 'participant_id', r.participant_id, 'shift_id', r.shift_id,
                             'gross', v_gross, 'fee_pct', v_fee_pct, 'fee_model', 'flat', 'fee_tier', v_tier,
                             'remittance_id', v_remit_id, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_no,
                             'item', v_item, 'claim_route', v_route, 'care_plan_id', v_plan,
                             'ndis_claim_id', v_ndis, 'pm_review_id', v_pm, 'budget_debited', v_debited,
                             'coordinator_by', r.coordinator_reviewed_by, 'prtcas_by', r.prtcas_reviewed_by));

  return jsonb_build_object('status', 'authorized', 'model', 'mirror', 'leg', v_leg,
    'coordinator_done', true, 'prtcas_done', true, 'approved_gross', v_gross, 'approved_item', v_item,
    'amount_reset', v_reset, 'item_reset', false,
    'remittance_id', v_remit_id, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_no,
    'billing', null, 'billing_reason', null);
end; $function$;

comment on function public.review_subcontractor_claim(uuid, text, numeric, numeric, text, text, text) is
  'Sign or reject a subcontractor delivery claim; two different people sign (coordinator: manager/company_admin/platform_admin of the tenant; PRTCAS: a PRTCAS operator), never an auditor login. Space claim: records the caller''s leg on the shift through authorize_shift; bill_completed_shift bills it once both legs are in and the claim becomes authorized with that remittance and the shift''s two signers (_gross must be null); when the shift already has both legs the call bills it again (billing_retried). Mirror claim: the legs, the agreed amount and the agreed PAPL support item are on the claim (a different amount clears the other leg; a different item clears both: with _seen_item equal to the new item, '''' for none, and a stated _gross the caller''s leg is recorded on the new item in the same call, leg_recorded with item_reset true, otherwise no leg is recorded, item_changed); a claim whose engagement can''t be billed (no or two active plans covering the date, unclaimable classification, no claim route, no item on the NDIA route) is refused at every sign-off; with both legs the invoice, remittance, NDIA draft or plan-manager review and budget debit are created all or nothing. Returns {status leg_recorded|authorized|rejected|billing_retried|item_changed, model, leg, coordinator_done, prtcas_done, approved_gross, approved_item, amount_reset, item_reset, remittance_id, invoice_id, invoice_number, billing, billing_reason}.';

revoke all on function public.review_subcontractor_claim(uuid, text, numeric, numeric, text, text, text) from public, anon;
grant execute on function public.review_subcontractor_claim(uuid, text, numeric, numeric, text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 10. get_subcontractor_review_claims: the return type gains the model, the amounts, the legs, the agreed item and why
--     the caller can't sign, so it is dropped and re-created (unavoidable: CREATE OR REPLACE can't change a function's
--     result columns). EXECUTE as before: authenticated (and service_role), not anon.
--     shift_amount is exactly what billing will bill (_shift_billable_amount); next_leg_for_me is what
--     review_subcontractor_claim would record for the caller now, and blocked_reason is why not when it is null.
--     Round 2: blocked_reason includes the mirror engagement gates (AZ1-F3); a mirror claim whose visit's item changed
--     since the first sign-off is listed as the next call leaves it (no sign-off counts, the new item, AZ1-F2).
--     Round 3 (D4): item_changed (true for a mirror claim with a sign-off whose visit's item is no longer the agreed
--     one), so the screen says so before the click; the review records the caller's leg on the new item in one call
--     when the caller passes the item the row showed (_seen_item).
-- ---------------------------------------------------------------------------------------------------------------
drop function if exists public.get_subcontractor_review_claims();

CREATE FUNCTION public.get_subcontractor_review_claims()
 RETURNS TABLE(id uuid, participant_id uuid, entity_id uuid, shift_date date, hours numeric, service_type text, status text, created_at timestamp with time zone, participant_name text, is_complex boolean, entity_legal_name text, entity_trading_name text, delivery_model text, est_amount numeric, shift_amount numeric, approved_gross numeric, coordinator_done boolean, prtcas_done boolean, signed_by_me text, next_leg_for_me text, approved_item text, blocked_reason text, item_changed boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_staff boolean; v_op boolean;
        v_auditor boolean;
BEGIN
  v_staff := v_uid IS NOT NULL AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role));
  IF v_uid IS NULL OR v_tenant IS NULL OR NOT v_staff
  THEN RETURN; END IF;
  v_op := public.is_prtcas_operator(v_uid);
  v_auditor := public._is_auditor_login(v_uid);
  RETURN QUERY
  SELECT c.id, c.participant_id, c.entity_id, c.shift_date, c.hours, c.service_type, c.status, c.created_at,
         cl.name, cl.is_complex, b.legal_name, b.trading_name,
         lg.model,
         c.est_amount,
         CASE WHEN lg.model = 'space' THEN ba.total END,
         CASE WHEN lg.model = 'mirror' THEN c.approved_gross END,
         lg.coord_by IS NOT NULL,
         lg.prtcas_by IS NOT NULL,
         CASE WHEN lg.coord_by = v_uid THEN 'coordinator' WHEN lg.prtcas_by = v_uid THEN 'prtcas' END,
         -- what review_subcontractor_claim would record for the caller now (the same rule and checks it applies)
         CASE WHEN st.blocked IS NULL THEN st.leg END,
         -- mirror: the item the sign-offs agreed (snapshot), or with no sign-off counting the item the next one binds
         CASE WHEN lg.model = 'mirror' THEN
           CASE WHEN lg.coord_by IS NOT NULL OR lg.prtcas_by IS NOT NULL THEN c.approved_item ELSE lr.live_item END
         END,
         st.blocked,
         -- D4: a mirror sign-off exists and the visit's item is no longer the one it agreed (what the review checks)
         coalesce(lr.model = 'mirror' AND (lr.coord_by IS NOT NULL OR lr.prtcas_by IS NOT NULL)
                  AND lr.live_item IS DISTINCT FROM c.approved_item, false)
  FROM public.subcontractor_shift_claims c
  LEFT JOIN public.clients cl ON cl.id = c.participant_id
  LEFT JOIN public.business_entities b ON b.id = c.entity_id
  LEFT JOIN public.client_shifts cs ON cs.id = c.shift_id
  -- space: the shift's two legs (authorize_shift); mirror: the claim's own two legs, and the PAPL item the visit has now
  CROSS JOIN LATERAL (
    SELECT CASE WHEN c.subcontractor_tenant_id IS NULL THEN 'space' ELSE 'mirror' END AS model,
           CASE WHEN c.subcontractor_tenant_id IS NULL
                THEN CASE WHEN cs.coordinator_authorized_at IS NOT NULL THEN cs.coordinator_authorized_by END
                ELSE CASE WHEN c.coordinator_reviewed_at IS NOT NULL THEN c.coordinator_reviewed_by END END AS coord_by,
           CASE WHEN c.subcontractor_tenant_id IS NULL
                THEN CASE WHEN cs.provider_authorized_at IS NOT NULL THEN cs.provider_authorized_by END
                ELSE CASE WHEN c.prtcas_reviewed_at IS NOT NULL THEN c.prtcas_reviewed_by END END AS prtcas_by,
           CASE WHEN c.subcontractor_tenant_id IS NOT NULL
                THEN coalesce(public._papl_item_at(cs.ndis_support_item_number, c.shift_date),
                              public._papl_item_at(c.service_type, c.shift_date)) END AS live_item
  ) lr
  -- AZ1-F2: a mirror visit whose item changed since the first sign-off is reset by the next call, which records no
  -- leg (item_changed): the list shows it as that call leaves it (no sign-off counts, the new item)
  CROSS JOIN LATERAL (
    SELECT lr.model,
           CASE WHEN lr.model = 'mirror' AND lr.live_item IS DISTINCT FROM c.approved_item THEN NULL ELSE lr.coord_by END AS coord_by,
           CASE WHEN lr.model = 'mirror' AND lr.live_item IS DISTINCT FROM c.approved_item THEN NULL ELSE lr.prtcas_by END AS prtcas_by
  ) lg
  -- space: exactly what billing will bill
  LEFT JOIN LATERAL (SELECT x.total FROM public._shift_billable_amount(c.shift_id) x
                      WHERE c.subcontractor_tenant_id IS NULL) ba ON true
  CROSS JOIN LATERAL (
    SELECT public._subcontractor_claim_visit_problem(lg.model, c.tenant_id, c.entity_id, c.participant_id, c.shift_id) AS problem,
           -- AZ1-F3: the mirror engagement gates the review applies before any sign-off
           CASE WHEN lg.model = 'mirror'
                THEN public._subcontractor_claim_engagement(c.participant_id, c.shift_date, lr.live_item)->>'problem' END AS money,
           public._subcontractor_claim_next_leg(v_uid, v_op, v_staff, lg.coord_by, lg.prtcas_by) AS leg
  ) vp
  -- why the caller can't sign now: the refusal review_subcontractor_claim would give
  CROSS JOIN LATERAL (
    SELECT vp.leg AS leg,
           CASE WHEN v_auditor THEN 'auditor_login_cannot_sign'
                WHEN vp.problem IS NOT NULL
                  THEN vp.problem || ': this claim can''t be authorised. Reject it, or correct the visit first.'
                WHEN vp.money IS NOT NULL THEN vp.money
                WHEN lg.model = 'space' AND coalesce(cs.authorization_status, 'pending') = 'authorized'
                  THEN 'Both sign-offs are in: the visit is waiting to be billed'
                WHEN vp.leg IS NULL THEN public._subcontractor_claim_leg_refusal(v_uid, lg.coord_by, lg.prtcas_by)
           END AS blocked
  ) st
  WHERE c.tenant_id = v_tenant AND c.status = 'pending_review'
  ORDER BY c.created_at;
END; $function$;

comment on function public.get_subcontractor_review_claims() is
  'The caller tenant''s subcontractor claims awaiting review (manager, company_admin, platform_admin). Per claim: delivery_model space|mirror, est_amount, shift_amount (space: exactly what billing will bill, _shift_billable_amount), approved_gross and approved_item (mirror: what the sign-offs agreed, or with no sign-off counting the PAPL item the next one records), coordinator_done / prtcas_done (space: the shift''s legs; mirror: the claim''s), signed_by_me, next_leg_for_me (what review_subcontractor_claim would record for the caller now) and blocked_reason (why not, when next_leg_for_me is null: the message the review would raise, including a mirror engagement that can''t be billed, or that both sign-offs are in and billing is pending). A mirror claim whose visit''s item changed since the first sign-off is listed with no sign-off counting and the new item: the next review call clears the sign-offs and records no leg (status item_changed) unless it passes the item shown (_seen_item) and the amount, when it records next_leg_for_me on the new item; item_changed is true for such a claim. An auditor login is never offered a leg.';

revoke all on function public.get_subcontractor_review_claims() from public, anon;
grant execute on function public.get_subcontractor_review_claims() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 11. record_funder_payment: the tenant check refuses a caller with no tenant, a future date is refused, and every
--     recording is audited (RSC-11).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_funder_payment(_remittance_id uuid, _paid_at timestamp with time zone DEFAULT now())
 RETURNS date
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_after date; v_before timestamptz;
begin
  if not (public.has_role(auth.uid(),'manager') or public.has_role(auth.uid(),'company_admin')
          or public.has_role(auth.uid(),'platform_admin')) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select tenant_id, funder_paid_at into v_tenant, v_before from public.provider_remittances where id = _remittance_id;
  if v_tenant is null then raise exception 'remittance not found' using errcode='42704'; end if;
  -- is distinct from: a caller with no tenant (NULL) is refused too, not let through by a NULL comparison.
  if v_tenant is distinct from public.get_user_tenant_id(auth.uid())
     and not public.has_role(auth.uid(),'platform_admin') then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if _paid_at > now() then
    raise exception 'The funder payment date can''t be in the future' using errcode = '22023';
  end if;

  update public.provider_remittances
     set funder_paid_at = _paid_at, payable_after = null, updated_at = now()
   where id = _remittance_id
  returning payable_after into v_after;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), 'funder_payment_recorded', 'provider_remittances', _remittance_id,
          jsonb_build_object('funder_paid_at', v_before),
          jsonb_build_object('funder_paid_at', _paid_at, 'payable_after', v_after));

  return v_after;
end $function$;

comment on function public.record_funder_payment(uuid, timestamp with time zone) is
  'Record when the funder paid for a remittance''s delivery (sets funder_paid_at; payable_after follows). Manager, company_admin or platform_admin of the remittance''s tenant (platform_admin of any tenant). Not in the future; audited (funder_payment_recorded).';

-- ---------------------------------------------------------------------------------------------------------------
-- 12. MP-2: tg_stage_subcontractor_claim does not stage a mirror-client visit that is already on a live invoice in the
--     legacy subcontractor's own tenant (it was billed there before it was re-pointed to the mirror client). The
--     review re-check refuses to authorise such a claim if one exists already (_subcontractor_claim_visit_problem).
--     Everything else is main's text.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_stage_subcontractor_claim()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_mirror record; v_entity record; v_umbrella uuid; v_claim uuid; v_hours numeric; v_est numeric;
begin
  if new.client_id is null or new.status <> 'completed' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'completed' then return new; end if;

  -- BR-1 space: the visit is a PRTCAS-tenant shift in the subcontractor's partition, for the PRTCAS client itself.
  if new.subcontractor_entity_id is not null then
    select b.id as entity_id, b.provider_id into v_entity from public.business_entities b where b.id = new.subcontractor_entity_id;
    if v_entity.entity_id is null or v_entity.provider_id is null then return new; end if;
    v_hours := case when new.start_time is not null and new.end_time is not null
                    then round((extract(epoch from (new.end_time - new.start_time)) / 3600.0
                                + case when new.end_time < new.start_time then 24 else 0 end)::numeric, 2) end;
    select sce.est_revenue into v_est from public.shift_cost_estimates sce where sce.shift_id = new.id;
    if v_est is null and new.unit_price is not null and v_hours is not null then v_est := round(new.unit_price * v_hours, 2); end if;
    insert into public.subcontractor_shift_claims (
      tenant_id, participant_id, entity_id, provider_id, shift_id, subcontractor_tenant_id,
      mirror_client_id, shift_date, hours, service_type, notes, status, est_amount)
    values (new.tenant_id, new.client_id, v_entity.entity_id, v_entity.provider_id, new.id, null,
      new.client_id, new.shift_date, v_hours, coalesce(new.service_type, new.ndis_support_item_number), new.notes, 'draft', v_est)
    on conflict (shift_id) do nothing
    returning id into v_claim;
    if v_claim is not null then
      update public.subcontractor_shift_claims
         set sub_invoice_id = public._sub_draft_invoice(v_entity.entity_id, coalesce(new.shift_date, current_date))
       where id = v_claim;
    end if;
    return new;
  end if;

  select source_participant_id into v_mirror from public.clients
    where id = new.client_id and source_participant_id is not null;
  if v_mirror.source_participant_id is null then return new; end if;
  -- MP-2: a visit already on a live invoice in the subcontractor's own tenant (billed before it was re-pointed to the
  -- mirror client) is not staged: PRTCAS would bill and pay the same delivery a second time.
  if public.shift_invoice_id(new.id) is not null then return new; end if;

  select b.id as entity_id, b.provider_id into v_entity
    from public.business_entities b where b.own_tenant_id = new.tenant_id limit 1;
  if v_entity.entity_id is null or v_entity.provider_id is null then return new; end if;

  select tenant_id into v_umbrella from public.clients where id = v_mirror.source_participant_id;
  if v_umbrella is null then return new; end if;

  v_hours := case when new.start_time is not null and new.end_time is not null
                  then round((extract(epoch from (new.end_time - new.start_time)) / 3600.0
                              + case when new.end_time < new.start_time then 24 else 0 end)::numeric, 2) end;
  select sce.est_revenue into v_est from public.shift_cost_estimates sce where sce.shift_id = new.id;
  if v_est is null and new.unit_price is not null and v_hours is not null then v_est := round(new.unit_price * v_hours, 2); end if;

  insert into public.subcontractor_shift_claims (
    tenant_id, participant_id, entity_id, provider_id, shift_id, subcontractor_tenant_id,
    mirror_client_id, shift_date, hours, service_type, notes, status, est_amount)
  values (v_umbrella, v_mirror.source_participant_id, v_entity.entity_id, v_entity.provider_id, new.id, new.tenant_id,
    new.client_id, new.shift_date, v_hours, coalesce(new.service_type, new.ndis_support_item_number), new.notes,
    'draft', v_est)
  on conflict (shift_id) do nothing
  returning id into v_claim;

  if v_claim is not null then
    update public.subcontractor_shift_claims
       set sub_invoice_id = public._sub_draft_invoice(v_entity.entity_id, coalesce(new.shift_date, current_date))
     where id = v_claim;
  end if;
  return new;
end; $function$;

comment on function public.tg_stage_subcontractor_claim() is
  'On completion, stages the subcontractor''s claim: a BR-1 space visit (claim in the PRTCAS tenant, no subcontractor_tenant_id) or a legacy own-tenant subcontractor''s mirror-client visit (claim in the umbrella tenant). A mirror visit already on a live invoice in the subcontractor''s own tenant is not staged.';

-- ---------------------------------------------------------------------------------------------------------------
-- 13. The one way a shift's sign-offs are cleared when what they agreed changes (attendance, an overrun approval, the
--     price guide, the visit leaving its invoice): both shift legs and the authorised status go, as tg_client_shift_
--     authorization_scope clears them for a price, time, item or provider change, audited the same way
--     (shift_authorization_reset, changed [<what>]). Only a shift that holds a leg (or is authorised) is touched. True
--     when it cleared something.
--     Round 4 (D8): a shift that was authorised when its legs were cleared here is then awaiting re-authorisation
--     (shift_awaiting_reauthorisation, below), so billing waits for two fresh sign-offs instead of recording an
--     unauthorised delivery against the subcontractor. A shift that held only one leg was never authorised: its
--     delivery stays what it was (an unauthorised delivery if it is billed so), as it would have been without the reset.
-- ---------------------------------------------------------------------------------------------------------------

-- Round 4 (D8): which shifts are awaiting re-authorisation. One row per shift whose authorisation _reset_shift_legs
-- cleared, from that reset until the shift is authorised again or rejected (tg_client_shift_leg_amount removes it).
-- Round 5 (D13): the shift-edit resets of tg_client_shift_authorization_scope write it too, and a change of the
-- subcontractor billing would hold the shift against removes it (section 13e).
-- Server-only on purpose: it decides whether billing records a subcontractor liability and a contractor fault, so no
-- client may write it. The reset's audit row can't be the marker: any login with a tenant can insert audit_logs rows
-- for its tenant ("System can insert audit logs"), and a forged one would let a never-authorised delivery escape the
-- liability.
create table if not exists public.shift_awaiting_reauthorisation (
  shift_id uuid primary key references public.client_shifts(id) on delete cascade,
  reset_at timestamptz not null default now(),
  changed text not null,
  reset_by uuid
);

alter table public.shift_awaiting_reauthorisation enable row level security;
revoke all on table public.shift_awaiting_reauthorisation from public, anon, authenticated;
-- an auditor login writes nothing, as on every table (the CI gate _tables_missing_auditor_block)
drop trigger if exists trg_auditor_read_only on public.shift_awaiting_reauthorisation;
create trigger trg_auditor_read_only
  before insert or update or delete or truncate on public.shift_awaiting_reauthorisation
  for each statement execute function public.tg_block_auditor_writes();

comment on table public.shift_awaiting_reauthorisation is
  'Shifts whose authorisation was cleared by a reset (_reset_shift_legs: what they bill changed after both sign-offs; tg_client_shift_authorization_scope: an edit of the shift''s price, times, support item or client) and that nobody has authorised or rejected since: billing reports a subcontractor''s such shift as awaiting_reauthorisation instead of an unauthorised delivery (no liability, fault or alert). Written by those two, removed when the shift is authorised or rejected (tg_client_shift_leg_amount) or when the subcontractor billing would hold it against changes (tg_client_shift_authorization_scope: that delivery was never authorised). Server-only (RLS on, no policies, no client grants).';

CREATE OR REPLACE FUNCTION public._reset_shift_legs(_shift_id uuid, _changed text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare cs record;
begin
  -- round 6 (D18): a no-key-update lock, as the amount check and billing take (see _shift_legs_check_amount)
  select c.id, c.tenant_id, c.authorization_status, c.coordinator_authorized_by, c.provider_authorized_by
    into cs
  from public.client_shifts c
  where c.id = _shift_id
    and (c.authorization_status = 'authorized' or c.coordinator_authorized_at is not null
         or c.provider_authorized_at is not null)
  for no key update;
  if cs.id is null then return false; end if;

  update public.client_shifts
     set authorization_status = 'pending',
         coordinator_authorized_by = null, coordinator_authorized_at = null,
         provider_authorized_by = null, provider_authorized_at = null,
         updated_at = now()
   where id = _shift_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (cs.tenant_id, auth.uid(), 'shift_authorization_reset', 'client_shift', _shift_id,
          jsonb_build_object('authorization_status', cs.authorization_status,
                             'coordinator_authorized_by', cs.coordinator_authorized_by,
                             'provider_authorized_by', cs.provider_authorized_by),
          jsonb_build_object('changed', to_jsonb(array[_changed]::text[])));
  -- D8: an authorised shift is now awaiting re-authorisation (after the update above, whose trigger keeps it)
  if cs.authorization_status = 'authorized' then
    insert into public.shift_awaiting_reauthorisation (shift_id, reset_at, changed, reset_by)
    values (_shift_id, now(), _changed, auth.uid())
    on conflict (shift_id) do update
       set reset_at = excluded.reset_at, changed = excluded.changed, reset_by = excluded.reset_by;
  end if;
  return true;
end $function$;

comment on function public._reset_shift_legs(uuid, text) is
  'Clear both authorisation legs of a shift that holds one (authorization_status pending), audited as shift_authorization_reset {changed:[_changed]}; an authorised shift is then awaiting re-authorisation (shift_awaiting_reauthorisation). Used when what a shift''s signers agreed changes (attendance, overrun, price guide, the visit leaving its invoice, a billing above its sign-offs: amount_at_billing, a second sign-off above the first: amount_at_sign_off). Server-side only.';

revoke all on function public._reset_shift_legs(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 13e. Round 5 (D13, verifier F3 / O1): what a reset by an edit of the shift itself means. Main's
--      tg_client_shift_authorization_scope (20261028160000) clears the legs inline when an authorised (or
--      part-authorised) shift's client, date or times, price, support item or delivering subcontractor changes. Its
--      text is main's, unchanged, with two additions, both on UPDATE, after the delivering provider is recorded:
--      * a reset of an AUTHORISED shift marks it awaiting re-authorisation (shift_awaiting_reauthorisation, changed =
--        what changed, e.g. 'price' or 'time, price'; by the caller), as _reset_shift_legs marks one: the delivery
--        was authorised, so billing it waits for two fresh sign-offs instead of recording an unauthorised delivery;
--      * a change of the subcontractor billing holds the shift against - the worker's, delivering entity's or space's
--        provider, else the one recorded when it was delivered (delivered_provider_id), before vs after this update -
--        removes the marker, whether this update resets the legs or they were cleared earlier: that provider's
--        delivery was never authorised and keeps the unauthorised-delivery handling. (Moving a delivered visit to an
--        in-house worker keeps its recorded subcontractor, so its wait stands.)
--      Part-authorised shifts get no marker (never authorised), and nothing changes on INSERT.
--      Round 7 (D23): a support item change is judged by the one whitespace rule (_support_item_code), as billing reads
--      the item: an edit that only adds or removes padding is not another item (and still bills, and is shown, as the
--      item it names); a change of letter case is.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_client_shift_authorization_scope()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_live uuid;
  v_provider_changed boolean := false;
  v_held boolean;
  v_changed text[] := '{}';
  v_was_authorised boolean := false;
begin
  v_live := public._shift_live_provider(new.employee_id, new.delivered_by_entity_id, new.subcontractor_entity_id);

  if tg_op = 'UPDATE' then
    v_held := old.authorization_status = 'authorized' or old.coordinator_authorized_at is not null or old.provider_authorized_at is not null;
    if new.employee_id is distinct from old.employee_id or new.delivered_by_entity_id is distinct from old.delivered_by_entity_id
       or new.subcontractor_entity_id is distinct from old.subcontractor_entity_id then
      v_provider_changed := v_live is distinct from public._shift_live_provider(old.employee_id, old.delivered_by_entity_id, old.subcontractor_entity_id);
    end if;
    -- A billed shift's money follows its invoice (dispute, correct, re-issue), not the authorisation queue, and who
    -- delivered it stays as billed: take it off the invoice first to change that.
    if (v_provider_changed or v_held) and public.shift_invoice_id(new.id) is not null then
      if v_provider_changed then
        raise exception 'this shift is on an invoice — take it off the invoice before changing which subcontractor delivered it'
          using errcode = 'check_violation';
      end if;
      v_held := false;
    end if;
    if v_held and new.authorization_status is not distinct from old.authorization_status then
      if new.client_id is distinct from old.client_id then v_changed := v_changed || 'client'::text; end if;
      if new.shift_date is distinct from old.shift_date or new.start_time is distinct from old.start_time
         or new.end_time is distinct from old.end_time then v_changed := v_changed || 'time'::text; end if;
      if new.unit_price is distinct from old.unit_price then v_changed := v_changed || 'price'::text; end if;
      -- round 7 (D23): the item as billing reads it (_support_item_code): padding alone is not another item
      if public._support_item_code(new.ndis_support_item_number) is distinct from public._support_item_code(old.ndis_support_item_number) then
        v_changed := v_changed || 'support item'::text;
      end if;
      if v_provider_changed then v_changed := v_changed || 'subcontractor'::text; end if;
      if cardinality(v_changed) > 0 then
        new.authorization_status := 'pending';
        new.coordinator_authorized_by := null; new.coordinator_authorized_at := null;
        new.provider_authorized_by := null; new.provider_authorized_at := null;
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
        values (new.tenant_id, auth.uid(), 'shift_authorization_reset', 'client_shift', new.id,
                jsonb_build_object('authorization_status', old.authorization_status,
                                   'coordinator_authorized_by', old.coordinator_authorized_by,
                                   'provider_authorized_by', old.provider_authorized_by),
                jsonb_build_object('changed', to_jsonb(v_changed)));
        -- round 5 (D13): an authorised shift reset here awaits re-authorisation (marked below)
        v_was_authorised := old.authorization_status = 'authorized';
      end if;
    end if;
  end if;

  -- Recorded when the visit starts or completes ('approved' is still before delivery) and kept, so a later change of
  -- worker or entity doesn't make a subcontractor's delivery in-house. A value server code sets (the attendance trigger
  -- below) is kept too; a caller can't set one (the guard above refuses it).
  if new.status in ('in_progress', 'completed') then
    new.delivered_provider_id := coalesce(v_live, case when tg_op = 'UPDATE' then old.delivered_provider_id end, new.delivered_provider_id);
  elsif tg_op = 'UPDATE' then
    new.delivered_provider_id := coalesce(old.delivered_provider_id, new.delivered_provider_id);
  end if;

  -- Round 5 (D13): the wait for re-authorisation. Another subcontractor to bill against (as billing works it out: the
  -- live provider, else the recorded one) never had its delivery authorised: no wait. Otherwise an authorised shift
  -- this update reset waits for two fresh sign-offs.
  if tg_op = 'UPDATE' then
    if (new.employee_id is distinct from old.employee_id or new.delivered_by_entity_id is distinct from old.delivered_by_entity_id
        or new.subcontractor_entity_id is distinct from old.subcontractor_entity_id
        or new.delivered_provider_id is distinct from old.delivered_provider_id)
       and coalesce(v_live, new.delivered_provider_id) is distinct from
           coalesce(public._shift_live_provider(old.employee_id, old.delivered_by_entity_id, old.subcontractor_entity_id),
                    old.delivered_provider_id) then
      delete from public.shift_awaiting_reauthorisation where shift_id = new.id;
    elsif v_was_authorised then
      insert into public.shift_awaiting_reauthorisation (shift_id, reset_at, changed, reset_by)
      values (new.id, now(), array_to_string(v_changed, ', '), auth.uid())
      on conflict (shift_id) do update
         set reset_at = excluded.reset_at, changed = excluded.changed, reset_by = excluded.reset_by;
    end if;
  end if;
  return new;
end $$;

comment on function public.tg_client_shift_authorization_scope() is
  'An authorised (or part-authorised) shift whose client, date/times, price, support item or delivering subcontractor changes goes back to pending with both legs cleared (audited as shift_authorization_reset) — unless it is on an invoice, where the delivering subcontractor can''t change and other changes leave the authorisation alone. Records delivered_provider_id once the shift is in progress or completed and keeps it. Round 5 (20261029120000, D13): an authorised shift it resets is awaiting re-authorisation (shift_awaiting_reauthorisation); a change of the subcontractor billing would hold the shift against (live provider, else the recorded one) ends that wait.';

revoke all on function public.tg_client_shift_authorization_scope() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 13'. Round 3 (D2, F-B), round 4 (D7, F1): what a shift's sign-offs cover, recorded when each leg is given, so a
--      change made later - before the subcontractor's claim exists too, and on a shift with no claim at all - can be
--      held against it: total / unit, what the shift would bill when the leg was given (_shift_billable_amount). Each
--      leg records it again, so from the second leg on it is what the shift billed when both people had signed.
--      Round 4 (D7): there is no check-out allowance. A sign-off covers exactly that amount, before or after the visit
--      is delivered; a late check-out that bills more clears it like any other raise.
--      One row per shift that holds a leg (or is authorised), kept by a trigger on client_shifts whatever writes the
--      legs (authorize_shift, a reset, the scope trigger, server code). Server-only: no client role can read or write
--      it, so nobody can raise what a sign-off covered.
--      Round 6 (D17, D18): it holds the support item too (item, as _shift_billable_amount names it; null for none), and
--      a sign-off given through authorize_shift records exactly the amount and item its caller sent (the trigger's own
--      record is replaced in the same call). A later change of the item clears the legs wherever the amount check runs
--      (_shift_legs_check_amount), as a change of unit does.
--      Round 7 (D21, matrix F1): one row per LEG (leg = 'coordinator' | 'provider', primary key (shift_id, leg)): what
--      that leg's signer was shown. A row is written by its own leg only - authorize_shift for its caller's leg, the
--      trigger below when server code gives a leg directly - and removed when that leg goes; the other leg never
--      overwrites it. A leg counts as held when its timestamp is set or the shift is authorised. What a visit may bill
--      is then at or under EVERY held leg's cover, on the same unit and item (_shift_legs_cover).
--      Round 8 (D25): a leg held by the authorised status alone (no timestamp: nobody's sign-off recorded) still gets
--      a row here, but covers nothing (_shift_legs_cover).
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.shift_authorized_amounts (
  shift_id uuid not null references public.client_shifts(id) on delete cascade,
  total numeric,
  unit text,
  recorded_at timestamptz not null default now(),
  item text,
  leg text not null,
  constraint shift_authorized_amounts_leg_check check (leg in ('coordinator', 'provider')),
  constraint shift_authorized_amounts_pkey primary key (shift_id, leg)
);

-- Round 6 (D17): a database that applied an earlier draft of this migration has the table without the item. Its rows
-- get the item the shift bills on now, once, when the column is added (a shift whose item changed after its sign-off
-- has had its legs cleared already, so the item now is the one signed); applying this again changes nothing.
do $round6_item$
begin
  if not exists (select 1 from pg_attribute
                  where attrelid = 'public.shift_authorized_amounts'::regclass and attname = 'item' and not attisdropped) then
    alter table public.shift_authorized_amounts add column item text;
    update public.shift_authorized_amounts x
       set item = (select b.item from public._shift_billable_amount(x.shift_id) b);
  end if;
end $round6_item$;

-- Round 7 (D21): a database that applied an earlier draft of this migration has one row per shift (no leg). That
-- row was the one cover of the shift's legs: it becomes the cover of EACH leg the shift holds (a leg whose shift no
-- longer holds it gets none), the new column is added last (so the table has the same columns, in the same order, as
-- one created above), and the key becomes (shift_id, leg). Applying this again changes nothing.
do $round7_leg$
begin
  if not exists (select 1 from pg_attribute
                  where attrelid = 'public.shift_authorized_amounts'::regclass and attname = 'leg' and not attisdropped) then
    alter table public.shift_authorized_amounts add column leg text;
    alter table public.shift_authorized_amounts drop constraint if exists shift_authorized_amounts_pkey;
    insert into public.shift_authorized_amounts (shift_id, total, unit, recorded_at, item, leg)
    select x.shift_id, x.total, x.unit, x.recorded_at, x.item, l.leg
      from public.shift_authorized_amounts x
      join public.client_shifts cs on cs.id = x.shift_id
     cross join lateral (values
             ('coordinator', cs.coordinator_authorized_at is not null or coalesce(cs.authorization_status = 'authorized', false)),
             ('provider', cs.provider_authorized_at is not null or coalesce(cs.authorization_status = 'authorized', false))) l(leg, held)
     where x.leg is null and l.held;
    delete from public.shift_authorized_amounts where leg is null;
    alter table public.shift_authorized_amounts alter column leg set not null;
    alter table public.shift_authorized_amounts
      add constraint shift_authorized_amounts_leg_check check (leg in ('coordinator', 'provider'));
    alter table public.shift_authorized_amounts add constraint shift_authorized_amounts_pkey primary key (shift_id, leg);
  end if;
end $round7_leg$;

comment on column public.shift_authorized_amounts.item is
  'The NDIS support item this leg covers (_shift_billable_amount.item: the shift''s item read by _support_item_code, as billing writes it on the line; null for none). Recorded with the leg (authorize_shift: the item its caller was shown, by the same rule). Billing on another item clears the legs (_shift_legs_cover).';

comment on column public.shift_authorized_amounts.leg is
  'Whose cover this is: the coordinator leg or the provider (PRTCAS) leg of the shift. Written by that leg only (authorize_shift, or tg_client_shift_leg_amount when server code gives the leg directly), never by the other leg; removed when the leg goes.';

-- Round 4 (D7): the round-3 check-out allowance is removed. Nothing outside a database that applied an earlier draft
-- of this migration ever had these, so on any other database each line is a no-op; on such a draft database they go
-- (their round-3 callers, tg_client_shift_leg_amount and tg_attendance_claim_legs_reset, are replaced below).
alter table public.shift_authorized_amounts drop column if exists checkout_total;
drop function if exists public._shift_leg_amount(uuid);
drop function if exists public._shift_legs_check_amount(uuid, text, boolean);

alter table public.shift_authorized_amounts enable row level security;
revoke all on table public.shift_authorized_amounts from public, anon, authenticated;
-- an auditor login writes nothing, as on every table (the CI gate _tables_missing_auditor_block)
drop trigger if exists trg_auditor_read_only on public.shift_authorized_amounts;
create trigger trg_auditor_read_only
  before insert or update or delete or truncate on public.shift_authorized_amounts
  for each statement execute function public.tg_block_auditor_writes();

comment on table public.shift_authorized_amounts is
  'What each authorisation leg of a shift covers, one row per leg (leg: coordinator | provider), recorded when that leg is given: total, unit and support item - for a sign-off through authorize_shift exactly the amount and item its caller was shown, for a leg server code gives directly what the shift would bill then (_shift_billable_amount). Written by that leg only, never overwritten by the other leg (round 7, D21); a second sign-off whose caller records anything different clears the other leg first. The visit bills only at or under every held leg''s cover, on the same unit and item (_shift_legs_cover): an attendance, overrun or price-guide change, a release from its invoice or a billing above that clears both legs; there is no check-out allowance. A row per held leg; server-only (RLS on, no policies, no client grants).';

-- Keeps one row per held LEG (round 7, D21): a leg's row is recorded when that leg is given or given again (its
-- timestamp changes, or the shift becomes authorised with no row for it), and removed when that leg goes; a change of
-- the other leg never touches it. A full AFTER UPDATE trigger, not UPDATE OF: the legs are also cleared by BEFORE
-- triggers (tg_client_shift_authorization_scope), which a column list would not see. Round 4 (D8): a shift authorised
-- again, or rejected, is no longer awaiting re-authorisation.
CREATE OR REPLACE FUNCTION public.tg_client_shift_leg_amount()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_leg text; v_at_new timestamptz; v_at_old timestamptz; v_holds boolean; v_held boolean;
begin
  if tg_op = 'UPDATE' and new.authorization_status in ('authorized', 'rejected')
     and new.authorization_status is distinct from old.authorization_status then
    delete from public.shift_awaiting_reauthorisation where shift_id = new.id;
  end if;
  foreach v_leg in array array['coordinator', 'provider'] loop
    v_at_new := case v_leg when 'coordinator' then new.coordinator_authorized_at else new.provider_authorized_at end;
    v_holds := v_at_new is not null or coalesce(new.authorization_status = 'authorized', false);
    v_at_old := null; v_held := false;
    if tg_op = 'UPDATE' then
      v_at_old := case v_leg when 'coordinator' then old.coordinator_authorized_at else old.provider_authorized_at end;
      v_held := v_at_old is not null or coalesce(old.authorization_status = 'authorized', false);
    end if;
    if not v_holds then
      -- this leg went: so does its cover
      if v_held then delete from public.shift_authorized_amounts where shift_id = new.id and leg = v_leg; end if;
    elsif not v_held or v_at_new is distinct from v_at_old then
      -- this leg was given (again): it covers what the shift bills now; authorize_shift then replaces this row with
      -- exactly what its caller was shown (round 6, D18). The other leg's row is left alone (round 7, D21).
      insert into public.shift_authorized_amounts (shift_id, leg, total, unit, item, recorded_at)
      select new.id, v_leg, b.total, b.unit, b.item, now() from public._shift_billable_amount(new.id) b
      on conflict (shift_id, leg) do update
         set total = excluded.total, unit = excluded.unit, item = excluded.item, recorded_at = excluded.recorded_at;
    end if;
  end loop;
  return null;
end $function$;

comment on function public.tg_client_shift_leg_amount() is
  'After a shift is inserted or updated, per leg (coordinator, provider; held when its timestamp is set or the shift is authorised): when that leg is given or given again, record what it covers (its own row of shift_authorized_amounts: total, unit and item, what _shift_billable_amount bills then; authorize_shift then records exactly what its caller was shown); when that leg goes, remove its row. The other leg''s row is never touched (round 7, D21). A shift authorised or rejected is no longer awaiting re-authorisation (shift_awaiting_reauthorisation).';

revoke all on function public.tg_client_shift_leg_amount() from public, anon, authenticated;

-- Legs already held when this is applied: each covers what its shift would bill now. Re-applying keeps the rows
-- already recorded.
insert into public.shift_authorized_amounts (shift_id, leg, total, unit, item)
select cs.id, l.leg, b.total, b.unit, b.item
  from public.client_shifts cs
 cross join lateral (values
         ('coordinator', cs.coordinator_authorized_at is not null or coalesce(cs.authorization_status = 'authorized', false)),
         ('provider', cs.provider_authorized_at is not null or coalesce(cs.authorization_status = 'authorized', false))) l(leg, held)
 cross join lateral public._shift_billable_amount(cs.id) b
 where l.held
   and (cs.authorization_status = 'authorized' or cs.coordinator_authorized_at is not null
        or cs.provider_authorized_at is not null)
on conflict (shift_id, leg) do nothing;

drop trigger if exists client_shift_leg_amount on public.client_shifts;
create trigger client_shift_leg_amount
  after insert or update on public.client_shifts
  for each row execute function public.tg_client_shift_leg_amount();

-- The D2/D7 rule, shared by the attendance and price-guide triggers: a shift that holds a leg and is not on a live
-- invoice (_shift_on_live_invoice) has both legs cleared (_reset_shift_legs, changed [_changed]) when it would now bill
-- more than its sign-offs covered (shift_authorized_amounts.total), or by another unit. A decrease, or an amount equal
-- to the cover, clears nothing and leaves the cover as it is. A shift holding a leg with no recorded cover (none is
-- expected: the trigger above keeps them) is cleared, failing closed. True when it cleared the legs.
-- Round 6 (D17): or on another support item than the one they covered. (D18): the shift row is locked first, before
-- anything is read: a check that runs while a sign-off of the shift is being recorded (authorize_shift holds the row
-- for update) waits for it, and then sees the legs and the cover it recorded - so an attendance change made during a
-- sign-off clears the legs once the sign-off is in, instead of slipping past both. A no-key-update lock: concurrent
-- attendance writers of one shift queue here, and it does not conflict with the key-share lock an attendance or
-- invoice-link insert takes on the shift, so no writer waits on another that waits on it.
-- Round 7 (D21, matrix F1): "what they covered" is each held leg's own cover: the visit may bill only at or under
-- EVERY held leg's amount, on that leg's unit and item (_shift_legs_cover, the one predicate the money point, the
-- release of an invoice link, the attendance and price-guide resets and the restore of a deleted invoice share).
-- A held leg with no cover row fails it (cleared, failing closed).
-- Round 8 (D25, verifier F1): a leg the shift holds by its status alone - authorised, with no timestamp for that leg
-- (the status written by server code, service_role or a legacy row; nobody's sign-off recorded) - fails it too, whatever
-- cover row it has: a status is not a sign-off. Such a visit is never covered, so the money point and the release
-- clear it and it bills nothing under two-person control (an in-house visit still bills under BR-1).
CREATE OR REPLACE FUNCTION public._shift_legs_cover(_shift_id uuid, _total numeric, _unit text, _item text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select coalesce(bool_and(l.at_set
                           and x.shift_id is not null
                           and coalesce(_total, 0) <= coalesce(x.total, 0)
                           and x.unit is not distinct from _unit
                           and x.item is not distinct from public._support_item_code(_item)), true)
    from public.client_shifts cs
   cross join lateral (values ('coordinator', cs.coordinator_authorized_at is not null),
                              ('provider', cs.provider_authorized_at is not null)) l(leg, at_set)
    left join public.shift_authorized_amounts x on x.shift_id = cs.id and x.leg = l.leg
   where cs.id = _shift_id
     and (l.at_set or coalesce(cs.authorization_status = 'authorized', false));
$function$;

comment on function public._shift_legs_cover(uuid, numeric, text, text) is
  'Round 7 (D21): true when billing the shift at _total, on _unit and _item (read by _support_item_code), is covered by every leg it holds (a leg is held when its timestamp is set or the shift is authorised): each held leg was signed (its timestamp is set: round 8, D25 - a leg held by an authorised status alone, with nobody''s sign-off recorded, covers nothing) and has a cover row (shift_authorized_amounts) with total >= _total (null counts as 0), the same unit and the same item (null-safe; case-sensitive). True when it holds no leg. Used by _shift_legs_check_amount (the money point, the release of an invoice link, the attendance and price-guide resets) and by the restore of a deleted invoice (tg_invoices_release_shift_links). Server-side only.';

revoke all on function public._shift_legs_cover(uuid, numeric, text, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public._shift_legs_check_amount(_shift_id uuid, _changed text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare n record; v_holds boolean;
begin
  select coalesce(cs.authorization_status = 'authorized', false) or cs.coordinator_authorized_at is not null
         or cs.provider_authorized_at is not null
    into v_holds
    from public.client_shifts cs
   where cs.id = _shift_id
     for no key update;
  if not coalesce(v_holds, false) then
    return false;
  end if;
  -- an invoiced visit's money follows its invoice and the reconcile, not its sign-offs
  if public._shift_on_live_invoice(_shift_id) then return false; end if;

  -- round 7 (D21): at or under every held leg's own cover, on its unit and item
  select b.total, b.unit, b.item into n from public._shift_billable_amount(_shift_id) b;
  if not public._shift_legs_cover(_shift_id, n.total, n.unit, n.item) then
    return public._reset_shift_legs(_shift_id, _changed);
  end if;
  return false;
end $function$;

comment on function public._shift_legs_check_amount(uuid, text) is
  'D2/D7: clear both legs of a shift that holds one and is not on a live invoice when what it would bill now is not covered by every leg it holds (_shift_legs_cover, round 7 D21: each held leg''s own cover in shift_authorized_amounts - more than its total, another unit, or another support item; round 8 D25: or a leg held by the authorised status alone, signed by nobody) (shift_authorization_reset, changed [_changed]). A decrease clears nothing; there is no check-out allowance. Locks the shift row (no key update) before it reads anything, so it waits for a sign-off being recorded (round 6, D18). True when it cleared them. Server-side only.';

revoke all on function public._shift_legs_check_amount(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 13a. MP-1 / R1-1 / round 3 D2 / round 4 D7: an attendance change that makes a shift bill more than its sign-offs
--     covered clears both legs (_shift_legs_check_amount), on any shift that holds a leg and is not on a live invoice: a
--     staged space visit (claim draft or pending_review), a space visit signed on its shift card before its claim
--     exists, a subcontractor's shift with no claim, an in-house shift - whoever writes it (the worker's app, the mobile
--     clock-out, staff, server code). Audited shift_authorization_reset, changed ['overrun'] when the change approves an
--     overrun (approve_hours_overrun, or a direct write of overrun_approved_at / _by), else ['attendance'] (a row added,
--     edited, moved or removed).
--     Not cleared: what can't raise the amount - a check-in (an open row has no hours yet), a check-out at or before
--     the rostered end, one the roster guard holds at the roster (more than 30 minutes over, until an overrun is
--     approved), a shorter visit or an hour taken off, a change that bills the same (check-in or check-out times only,
--     an overrun approval that changes no hours, a note). A check-out up to 30 minutes late, which the roster guard
--     accepts as recorded, bills more than both people were shown, so it clears them (round 4, D7: no allowance); so
--     does a second check-in's check-out that takes the visit past the cover, however small each part is.
--     What billing reads (_shift_billable_amount): worked_hours, and shift_id (moving a row moves its hours; a visit
--     left with none bills its roster); a row added or removed counts too. Other columns are not looked at.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_attendance_claim_legs_reset()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_shifts uuid[] := '{}'; v_shift uuid; v_changed text := 'attendance';
begin
  if tg_op = 'UPDATE' then
    -- billing reads only the hours (worked_hours) and which shift they are on: nothing else here changes what it bills
    if new.worked_hours is not distinct from old.worked_hours and new.shift_id is not distinct from old.shift_id then
      return null;
    end if;
    v_shifts := array[old.shift_id, new.shift_id];
    if new.overrun_approved_at is distinct from old.overrun_approved_at
       or new.overrun_approved_by is distinct from old.overrun_approved_by then
      v_changed := 'overrun';
    end if;
  elsif tg_op = 'INSERT' then
    v_shifts := array[new.shift_id];
  else
    v_shifts := array[old.shift_id];
  end if;

  for v_shift in select distinct x from unnest(v_shifts) x where x is not null loop
    perform public._shift_legs_check_amount(v_shift, v_changed);
  end loop;
  return null;
end $function$;

comment on function public.tg_attendance_claim_legs_reset() is
  'After an attendance change that can change what a shift bills (worked_hours, shift_id, a row added or removed): on a shift that holds a leg and is not on a live invoice, with or without a subcontractor claim, clear both legs when it would now bill more than its sign-offs covered or by another unit (_shift_legs_check_amount; shift_authorization_reset, changed [overrun] for an overrun approval, else [attendance]), whoever writes it, the worker''s own check-out included. A decrease, or a change that bills the same, clears nothing.';

revoke all on function public.tg_attendance_claim_legs_reset() from public, anon, authenticated;

drop trigger if exists client_attendance_claim_legs_reset on public.client_attendance;
create trigger client_attendance_claim_legs_reset
  after insert or update or delete on public.client_attendance
  for each row execute function public.tg_attendance_claim_legs_reset();

-- ---------------------------------------------------------------------------------------------------------------
-- 13b. R1-2: a tenant price-guide change of an item's unit (or the item number, or its effective date, which pick the
--      unit) changes what a visit of that item bills when the PAPL has no current row for it (_shift_billable_amount
--      falls back to the tenant's price guide). Tenant staff can write the price guide.
--      * A staged space visit of the item (claim draft or pending_review, not on a live invoice): any insert, update
--        or delete of those columns clears its legs, as before (changed ['price_guide']). Driven from the staged
--        claims (indexed by tenant and status).
--      * Round 3 (D2): every other shift of the item that holds a leg and is not on a live invoice (signed before its
--        claim exists, or with no claim): its legs are cleared when it would now bill more than they covered or by
--        another unit (_shift_legs_check_amount), so a price-guide import that bills nothing differently doesn't wipe
--        pre-authorisations. Driven from client_shifts_signed_item_idx (signed shifts by tenant and item).
--      Round 7 (D23): "of the item" compares both item numbers by the one whitespace rule (_support_item_code), as
--      _shift_billable_amount now looks the unit up: a price-guide row 'X ' sets the unit of a visit on 'X'. (The
--      index then narrows by tenant; signed shifts of a tenant are few.)
-- ---------------------------------------------------------------------------------------------------------------
create index if not exists client_shifts_signed_item_idx on public.client_shifts (tenant_id, ndis_support_item_number)
  where authorization_status = 'authorized' or coordinator_authorized_at is not null or provider_authorized_at is not null;

CREATE OR REPLACE FUNCTION public.tg_price_guide_claim_legs_reset()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_keys text[][] := '{}'; k int; v_shift uuid;
begin
  if tg_op = 'UPDATE' then
    if new.unit is not distinct from old.unit and new.support_item_number is not distinct from old.support_item_number
       and new.effective_from is not distinct from old.effective_from and new.tenant_id is not distinct from old.tenant_id then
      return null;
    end if;
    v_keys := array[[old.tenant_id::text, old.support_item_number], [new.tenant_id::text, new.support_item_number]];
  elsif tg_op = 'INSERT' then
    v_keys := array[[new.tenant_id::text, new.support_item_number]];
  else
    v_keys := array[[old.tenant_id::text, old.support_item_number]];
  end if;

  for k in 1 .. array_length(v_keys, 1) loop
    for v_shift in
      select cs.id
        from public.subcontractor_shift_claims sc
        join public.client_shifts cs on cs.id = sc.shift_id
       where sc.tenant_id = v_keys[k][1]::uuid and sc.status in ('draft', 'pending_review')
         and cs.tenant_id = v_keys[k][1]::uuid
         and public._support_item_code(cs.ndis_support_item_number) = public._support_item_code(v_keys[k][2])
    loop
      continue when public._shift_on_live_invoice(v_shift);
      perform public._reset_shift_legs(v_shift, 'price_guide');
    end loop;
    for v_shift in
      select cs.id
        from public.client_shifts cs
       where cs.tenant_id = v_keys[k][1]::uuid
         and public._support_item_code(cs.ndis_support_item_number) = public._support_item_code(v_keys[k][2])
         and (cs.authorization_status = 'authorized' or cs.coordinator_authorized_at is not null
              or cs.provider_authorized_at is not null)
         and not exists (select 1 from public.subcontractor_shift_claims sc
                          where sc.shift_id = cs.id and sc.status in ('draft', 'pending_review'))
    loop
      perform public._shift_legs_check_amount(v_shift, 'price_guide');
    end loop;
  end loop;
  return null;
end $function$;

comment on function public.tg_price_guide_claim_legs_reset() is
  'After a tenant price-guide row''s unit, item number, effective date or tenant changes (or a row is added or removed): clear both shift legs of that tenant''s staged visits of the item (claim draft or pending_review, not invoiced), and of its other signed, uninvoiced shifts of the item when they would now bill more than their sign-offs covered or by another unit (shift_authorization_reset, changed [price_guide]).';

revoke all on function public.tg_price_guide_claim_legs_reset() from public, anon, authenticated;

drop trigger if exists ndis_price_guide_claim_legs_reset on public.ndis_price_guide;
create trigger ndis_price_guide_claim_legs_reset
  after insert or update of tenant_id, support_item_number, unit, effective_from or delete on public.ndis_price_guide
  for each row execute function public.tg_price_guide_claim_legs_reset();

-- ---------------------------------------------------------------------------------------------------------------
-- 13c. R1-3: a space visit that leaves its invoice is billed again only with two fresh sign-offs. When a live invoice
--      link of a shift with a (not rejected) space claim is released or deleted - Remove line
--      (remove_weekly_invoice_line, 'removed_by_staff'), the invoice deleted (tg_invoices_release_shift_links,
--      'invoice_deleted'), or a link row deleted (a cascade; the app can only read links): its legs are cleared
--      (shift_authorization_reset, changed ['invoice_removed']), and an authorised claim goes back to pending_review
--      (subcontractor_claim_reopened), losing the signers it copied from the shift. Billing it again then waits for
--      both legs (awaiting_claim_review, never an unauthorised delivery); the claim keeps remittance_id until then (a
--      paid row stays the one the accounting post reads; an unpaid one is superseded by the reconcile, and re-billing
--      points the claim at the new payable row). While a claim of the subcontractor's invoice is pending_review that
--      invoice is not pushed to accounting.
--      Round 3 (D1, F-A): there is no "still billed elsewhere" exit any more. It asked shift_invoice_id, so a per-shift
--      invoice row naming the visit (which tenant staff could add) kept the legs and the authorised claim through the
--      release; and a second live link can't exist (invoice_shift_links_live_uq allows one per shift, and this is it).
--      Not a release: cancelling (voiding) an invoice keeps its links, so the visit can't be billed again (its money is
--      reversed, and un-cancelling restores the agreed line). Correcting a line (correct_weekly_invoice_line) re-prices
--      it in place (task #11). Restoring a deleted invoice (Data Recycle) re-links its lines only when every visit on
--      it would be billed right now at its line's amount, unit and item (round 7, D22: section 13d below): a space
--      visit's legs were cleared here when it left, so restoring its invoice is refused until two fresh sign-offs
--      cover that line - and those sign-offs bill the visit again on a new line themselves.
--      A mirror claim's money is PRTCAS's claim invoice, never a shift link, so it is not affected.
--      Round 5 (D11, verifier F1): every other shift that holds a sign-off - a subcontractor's shift with no claim, an
--      in-house shift - gets the amount check billing runs (_shift_legs_check_amount, changed [invoice_removed]) when
--      its live link is released or deleted. A visit is not reset while it is invoiced (its money follows the invoice),
--      so hours raised then, or an overrun approved after billing, would otherwise be billed again on the old
--      sign-offs once it left the invoice. Billing more than they covered, or by another unit, clears them here, and an
--      authorised subcontractor's shift is then awaiting re-authorisation; a visit billed at or under its sign-offs
--      keeps them and bills again as before.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_shift_link_release_claim_reset()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare c record; v_released text;
begin
  if tg_op = 'UPDATE' then
    if not (old.released_at is null and new.released_at is not null) then return null; end if;
    v_released := coalesce(new.released_reason, 'released');
  else
    if old.released_at is not null then return null; end if;
    v_released := 'link_deleted';
  end if;

  select sc.id, sc.tenant_id, sc.status, sc.remittance_id, sc.coordinator_reviewed_by, sc.prtcas_reviewed_by, sc.reviewed_by
    into c
  from public.subcontractor_shift_claims sc
  where sc.shift_id = old.shift_id and sc.subcontractor_tenant_id is null and sc.status <> 'rejected'
  for update;
  if c.id is null then
    -- round 5 (D11): no space claim - the amount check, as billing runs it
    perform public._shift_legs_check_amount(old.shift_id, 'invoice_removed');
    return null;
  end if;

  perform public._reset_shift_legs(old.shift_id, 'invoice_removed');
  if c.status = 'authorized' then
    update public.subcontractor_shift_claims
       set status = 'pending_review', reviewed_by = null, reviewed_at = null,
           coordinator_reviewed_by = null, coordinator_reviewed_at = null,
           prtcas_reviewed_by = null, prtcas_reviewed_at = null,
           updated_at = now()
     where id = c.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (c.tenant_id, auth.uid(), 'subcontractor_claim_reopened', 'subcontractor_shift_claims', c.id,
            jsonb_build_object('status', c.status, 'reviewed_by', c.reviewed_by,
                               'coordinator_by', c.coordinator_reviewed_by, 'prtcas_by', c.prtcas_reviewed_by,
                               'remittance_id', c.remittance_id),
            jsonb_build_object('status', 'pending_review', 'reason', 'invoice_removed', 'released', v_released,
                               'shift_id', old.shift_id, 'invoice_id', old.invoice_id));
  end if;
  return null;
end $function$;

comment on function public.tg_shift_link_release_claim_reset() is
  'When a live invoice link of a shift with a space subcontractor claim (not rejected) is released or deleted: clear the shift''s legs (shift_authorization_reset, changed [invoice_removed]) and put an authorised claim back to pending_review (subcontractor_claim_reopened), so billing it again needs two fresh sign-offs. A per-shift invoice row naming the visit does not stop it. Any other shift that holds a sign-off gets the billing amount check (_shift_legs_check_amount, changed [invoice_removed]): it loses its legs when it would now bill more than they covered, or by another unit (an authorised one is then awaiting re-authorisation).';

revoke all on function public.tg_shift_link_release_claim_reset() from public, anon, authenticated;

drop trigger if exists invoice_shift_links_claim_release on public.invoice_shift_links;
create trigger invoice_shift_links_claim_release
  after update of released_at or delete on public.invoice_shift_links
  for each row execute function public.tg_shift_link_release_claim_reset();

-- ---------------------------------------------------------------------------------------------------------------
-- 13d. Round 7 (D22, scenario matrix F2): restoring a deleted invoice never bills an unsigned visit. Main's
--      tg_invoices_release_shift_links (20260929040000) frees an invoice's shifts when it is soft-deleted and, when it
--      is restored (Data Recycle sets deleted_at back to null), re-links every line the delete released - with no look
--      at the sign-offs. A visit whose sign-offs were cleared after the delete (a price or item edit, an attendance
--      raise, the release itself for a space visit) was billed again that way: its line live again, a new pending
--      remittance, a budget debit, and on issue an NDIA claim. #4 now owns the restore arm (the delete arm is main's
--      text, unchanged): before anything is re-linked, every visit it would re-link is checked against the rule the
--      money point bills by, at THAT LINE's amount (quantity x unit price, to the cent), unit and item (read by
--      _support_item_code; a link with no line: what the visit bills now):
--      * a visit under two-person control - a subcontractor's (its worker's, delivering entity's or space's provider,
--        else the one recorded when it was delivered) or one with a staged claim - needs both current sign-offs
--        (authorised, both legs held) covering that line (_shift_legs_cover, the predicate bill_completed_shift's
--        amount check uses), and a staged claim must be submitted and not rejected (pending_review or authorised, and
--        not one billed through its own claim invoice before 20261029120000), as bill_completed_shift requires;
--      * a mirror-client visit is billed only through PRTCAS's claim, never on a weekly line;
--      * an in-house visit is billed without sign-offs (BR-1): a sign-off it holds that doesn't cover the line is
--        cleared (shift_authorization_reset, changed [invoice_restored]), as billing clears it at the money point.
--      If any visit fails, the restore is refused and nothing changes (the whole update rolls back): 23514, "Re-sign
--      these visits first, then bill them again: <participant> on <date> <start>-<end>; ...". The visit's two fresh
--      sign-offs then bill it on a new line themselves (and the deleted invoice can't be restored after that: one of
--      its shifts is billed on another invoice, 23505, as before). A visit already billed on another invoice is left to
--      that existing refusal. The visits' shift rows are locked (no key update) while they are checked, so a
--      concurrent edit or sign-off of one waits for the restore and then sees it invoiced.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_invoices_release_shift_links()
returns trigger
language plpgsql security definer
set search_path = public, pg_catalog
as $$
declare
  r record; v_claim record; v_blocked text[] := '{}'; v_total numeric; v_unit text; v_item text; v_two boolean;
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update public.invoice_shift_links set released_at = now(), released_reason = 'invoice_deleted'
     where invoice_id = new.id and released_at is null;
  elsif old.deleted_at is not null and new.deleted_at is null then
    -- round 7 (D22): would each visit be billed right now at its line's amount, unit and item?
    for r in
      select l.shift_id, li.id as line_id, li.quantity, li.unit_price, li.unit as line_unit,
             li.support_item_number as line_item,
             cs.authorization_status, cs.coordinator_authorized_at, cs.provider_authorized_at, cs.employee_id,
             cs.delivered_by_entity_id, cs.subcontractor_entity_id, cs.delivered_provider_id,
             cs.shift_date, cs.start_time, cs.end_time, c.name as client_name, c.source_participant_id
        from public.invoice_shift_links l
        join public.client_shifts cs on cs.id = l.shift_id
        join public.clients c on c.id = cs.client_id
        left join public.invoice_line_items li on li.id = l.line_item_id
       where l.invoice_id = new.id and l.released_reason = 'invoice_deleted'
         -- billed on another invoice since: the re-link below refuses that (23505)
         and not exists (select 1 from public.invoice_shift_links o where o.shift_id = l.shift_id and o.released_at is null)
       order by cs.shift_date, cs.start_time, l.shift_id
         for no key update of cs
    loop
      if r.line_id is not null then
        v_total := round(r.quantity * r.unit_price, 2);
        v_unit := coalesce(r.line_unit, 'H');
        v_item := public._support_item_code(r.line_item);
      else
        select b.total, b.unit, b.item into v_total, v_unit, v_item from public._shift_billable_amount(r.shift_id) b;
      end if;
      select sc.id, sc.status into v_claim from public.subcontractor_shift_claims sc where sc.shift_id = r.shift_id;
      v_two := v_claim.id is not null
               or coalesce(public._shift_live_provider(r.employee_id, r.delivered_by_entity_id, r.subcontractor_entity_id),
                           r.delivered_provider_id) is not null;
      if r.source_participant_id is not null
         or (v_two and not (coalesce(r.authorization_status = 'authorized', false)
                            and r.coordinator_authorized_at is not null and r.provider_authorized_at is not null
                            and public._shift_legs_cover(r.shift_id, v_total, v_unit, v_item)
                            and (v_claim.id is null
                                 or (v_claim.status in ('pending_review', 'authorized')
                                     and not exists (select 1 from public.invoices ui
                                                      where ui.source_type = 'subcontractor_claim' and ui.source_id = v_claim.id
                                                        and ui.deleted_at is null))))) then
        v_blocked := v_blocked || format('%s on %s %s–%s', r.client_name, to_char(r.shift_date, 'FMDD Mon YYYY'),
                                         left(r.start_time::text, 5), left(r.end_time::text, 5));
      elsif not v_two and not public._shift_legs_cover(r.shift_id, v_total, v_unit, v_item) then
        -- in-house (BR-1): billed without sign-offs; one that doesn't cover this line goes, as billing clears it
        perform public._reset_shift_legs(r.shift_id, 'invoice_restored');
      end if;
    end loop;
    if cardinality(v_blocked) > 0 then
      raise exception 'Re-sign these visits first, then bill them again: %.', array_to_string(v_blocked, '; ')
        using errcode = 'check_violation',
              hint = 'Their sign-offs were cleared, or don''t cover the amount and support item on this invoice. Both sign-offs given again (Subcontractor Claims) bill each visit on a new invoice line.';
    end if;
    begin
      update public.invoice_shift_links set released_at = null, released_reason = null
       where invoice_id = new.id and released_reason = 'invoice_deleted';
    exception when unique_violation then
      raise exception 'This invoice can''t be restored: one of its shifts has been billed on another invoice since it was deleted'
        using errcode = '23505';
    end;
  end if;
  return new;
end $$;

comment on function public.tg_invoices_release_shift_links() is
  'Soft-deleting an invoice releases its live shift links (invoice_deleted), freeing its visits for billing again. Restoring it re-links them - round 7 (20261029120000, D22): only when every visit would be billed right now at its line''s amount, unit and item (a subcontractor or staged visit: authorised, both legs covering the line, _shift_legs_cover, and a submitted, not rejected claim; never a mirror-client visit; an in-house visit bills under BR-1, and a sign-off of it that doesn''t cover the line is cleared, invoice_restored). Otherwise the restore is refused with nothing changed: 23514 "Re-sign these visits first, then bill them again: <visits>." A visit billed on another invoice since refuses it too (23505).';

revoke all on function public.tg_invoices_release_shift_links() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 14. MP-5: the subcontractor accounting push follows the claim's live payable row (reconcile re-points the claim to
--     its rebill, section 7). Narrowest change, main's text otherwise:
--     * accounting_subcontractor_invoices_to_push: a claim whose row is superseded with nothing re-posted (reconciled
--       to zero) has no line; the amount is the pointed row's (the rebill's after a correction).
--     * accounting_subcontractor_remittances_to_post: a re-pointed rebill posts once paid (entry_kind original or
--       rebill), and 'adjusted' (needs manual posting) means another live row exists on the delivery; a superseded
--       row was never paid, so a correction made before payment posts normally - unless the correction came after
--       the subcontractor's invoice was pushed (a rebill created at or after sync_attempted_at, which is frozen once
--       external_id is set): the pushed line carries the earlier amount, so it is adjusted too (R1-5).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accounting_subcontractor_invoices_to_push(_tenant_id uuid, _limit integer DEFAULT 25)
 RETURNS TABLE(id uuid, invoice_number text, contact_name text, issued_date date, due_date date, lines jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  return query
  select si.id, si.invoice_number, ut.name, si.submitted_at::date, (si.submitted_at::date + 14),
         jsonb_agg(
           case when round(pr.gross_amount / coalesce(nullif(c.hours, 0), 1), 2) * coalesce(nullif(c.hours, 0), 1) = pr.gross_amount
                then jsonb_build_object(
                  'description', format('%s · %s · %s', coalesce(c.service_type, 'Service'), coalesce(mc.name, 'Client'), to_char(c.shift_date, 'DD Mon YYYY')),
                  'quantity', coalesce(nullif(c.hours, 0), 1),
                  'unit_price', round(pr.gross_amount / coalesce(nullif(c.hours, 0), 1), 2),
                  'gst_treatment', null)
                else jsonb_build_object(
                  'description', format('%s · %s · %s · %s h', coalesce(c.service_type, 'Service'), coalesce(mc.name, 'Client'), to_char(c.shift_date, 'DD Mon YYYY'), c.hours),
                  'quantity', 1,
                  'unit_price', pr.gross_amount,
                  'gst_treatment', null)
           end order by c.shift_date, c.created_at)
    from public.subcontractor_invoices si
    join public.tenants ut on ut.id = si.tenant_id
    join public.subcontractor_shift_claims c on c.sub_invoice_id = si.id and c.status = 'authorized'
    -- the claim's live payable row (a reconcile re-points it to the rebill); a delivery reconciled to nothing payable
    -- (its row superseded, no rebill) has no line
    join public.provider_remittances pr on pr.id = c.remittance_id and pr.status <> 'superseded'
    left join public.clients mc on mc.id = c.mirror_client_id
   where (si.subcontractor_tenant_id = _tenant_id or (si.subcontractor_tenant_id is null and si.entity_id = _tenant_id)) and si.status = 'submitted' and si.external_id is null
     and not exists (select 1 from public.subcontractor_shift_claims x where x.sub_invoice_id = si.id and x.status = 'pending_review')
   group by si.id, si.invoice_number, ut.name, si.submitted_at
   order by si.submitted_at
   limit greatest(1, least(coalesce(_limit, 25), 100));
end; $function$;

CREATE OR REPLACE FUNCTION public.accounting_subcontractor_remittances_to_post(_tenant_id uuid, _provider text, _limit integer DEFAULT 25)
 RETURNS TABLE(remittance_id uuid, idempotency_key text, invoice_number text, invoice_external_id text, contact_name text, paid_on date, gross_amount numeric, paid_amount numeric, retention_amount numeric, payment_external_id text, retention_external_id text, retention_applied boolean, adjusted boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  return query
  select pr.id, public._sub_remittance_key(pr.id, _provider), si.invoice_number, si.external_id, ut.name,
         coalesce(pr.paid_at, pr.updated_at)::date, pr.gross_amount, pr.remittance_amount, pr.platform_fee_amount,
         s.payment_external_id, s.retention_external_id, coalesce(s.retention_applied, false),
         -- adjusted (posted by hand): another live row on the delivery (a superseded row was never paid), or the row is
         -- a rebill created once the subcontractor's invoice was pushed, whose pushed line has the earlier amount (R1-5;
         -- a pushed invoice with no push time counts as pushed before it)
         (exists (select 1 from public.provider_remittances x
                   where x.shift_id = pr.shift_id and x.id <> pr.id and x.status <> 'superseded')
          or (pr.entry_kind = 'rebill' and coalesce(pr.created_at >= si.sync_attempted_at, true)))
    from public.subcontractor_shift_claims c
    join public.subcontractor_invoices si on si.id = c.sub_invoice_id
    join public.tenants ut on ut.id = si.tenant_id
    join public.provider_remittances pr on pr.id = c.remittance_id
    left join public.subcontractor_remittance_syncs s on s.remittance_id = pr.id and s.provider = _provider
   where (si.subcontractor_tenant_id = _tenant_id or (si.subcontractor_tenant_id is null and si.entity_id = _tenant_id))
     and si.external_id is not null and si.external_provider = _provider
     and pr.status = 'paid' and pr.entry_kind in ('original', 'rebill')
     and coalesce(s.status, 'pending') in ('pending', 'failed', 'needs_mapping')
   order by coalesce(pr.paid_at, pr.updated_at), pr.id
   limit greatest(1, least(coalesce(_limit, 25), 100));
end; $function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 15. Round 3 (D1, F-A): per-shift invoices are retired for clients. An invoice whose source is a shift
--     (source_type 'client_shift' or 'shift', source_id = the shift) is how visits were billed before weekly invoices;
--     nothing in the app creates one now, and tenant staff could add one through RLS to make a visit look invoiced
--     (shift_invoice_id), which hid it from the sign-off resets. A client role (authenticated or anon: the RLS path)
--     can no longer insert one, or point an invoice at a shift by changing its source_type / source_id (42501).
--     SECURITY DEFINER server code and service_role (the demo seed in supabase/functions) are not affected: current_user
--     is their owner there, which is why this is a SECURITY INVOKER trigger function. enforce_invoice_source_integrity
--     (SECURITY DEFINER, BEFORE INSERT only) can't tell the two apart, so this is its own trigger.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_invoices_no_client_shift_source()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.source_type in ('client_shift', 'shift')
     and (tg_op = 'INSERT' or new.source_type is distinct from old.source_type
          or new.source_id is distinct from old.source_id) then
    raise exception 'Per-shift invoices are retired: a visit is invoiced on its participant''s weekly invoice (Invoicing), not on an invoice of its own'
      using errcode = '42501';
  end if;
  return new;
end $function$;

comment on function public.tg_invoices_no_client_shift_source() is
  'Refuses (42501) a client role (authenticated, anon) inserting an invoice with source_type client_shift / shift, or changing an invoice''s source_type / source_id to one: per-shift invoices are retired, and such a row made a visit look invoiced. Server code (SECURITY DEFINER) and service_role are not affected.';

revoke all on function public.tg_invoices_no_client_shift_source() from public, anon, authenticated;

drop trigger if exists invoices_no_client_shift_source on public.invoices;
create trigger invoices_no_client_shift_source
  before insert or update of source_type, source_id on public.invoices
  for each row execute function public.tg_invoices_no_client_shift_source();
