-- Support at Home claim lines are priced and moved through their statuses on the server (SEC12).
--
-- WHAT WAS WRONG (SEC2 inventory). The SaH Claims tab worked out each line's unit price, total, contribution and
-- subsidy, and set every status (validated, submitted, paid, rejected) with plain table writes; the only server
-- check was the registration gate on insert. A modified browser (or any API call by a manager) could write any
-- amount, claim more hours than were delivered, move a draft straight to paid, or change a claim after it was sent to
-- Services Australia. And the table's policy lets any member of the organisation delete claims.
--
-- WHAT THIS DOES. A trigger on aged_care_claims decides; the browser only previews.
--   * Building. A new claim is built from one of the organisation's approved or invoiced service records, starts as a
--     draft with no export batch, and is named by the server (SAH- and the first 8 characters of its service record,
--     as the claims tab names it, numbered on if the organisation already has that name). A claim's id, organisation,
--     service record, reference and creation time never change.
--   * Pricing. A claim saved as a draft, or validated, is priced by the server at its service date with C02's
--     _sah_line_quote, the same way sah_reprice_draft_claims does: from its service record (that record's client,
--     service, date, hours and rate; whatever figures the request carries are ignored). An older claim with no service
--     record, or whose record is gone, is priced from what it already says (its client, service, dates, quantity and
--     unit price, capped at the price cap), never from the request. The service type, category, unit, unit price,
--     total, contribution percent, contribution and subsidy are the quote's.
--   * Statuses. Only these moves are allowed (a claim can also be saved in its own status):
--       draft     -> validated, cancelled
--       validated -> draft, exported, cancelled
--       exported  -> submitted, paid, rejected (a claim in a claim file is not cancelled: it keeps its service record)
--       submitted -> paid, rejected
--       rejected  -> draft (to correct and claim again), cancelled
--       paid, cancelled: final.
--     Validating needs the rules to price it on its service date (a price cap, a contribution, a real quantity and
--     total) from a service record that is still approved or invoiced. Exporting happens only in
--     sah_export_validated_claims, in that call's batch, and only while the claim still passes C02's claim check and
--     still matches its service record (approved or invoiced, the same client, day, hours and rate). That function now
--     applies the same test, so a claim that fails it goes back to draft instead of stopping the export.
--   * Locks. Once a claim is past draft its client, service, dates, quantity, unit, prices, total, contribution and
--     subsidy cannot change, and its batch changes only at export. A validated claim missing its service type or
--     rate may have them filled in with the quote's (sah_reprice_draft_claims does).
--   * Payment details (status, amount, reject code and reason) are only for a claim that has been exported, and are
--     fixed once it is paid or rejected. The payment status says paid or rejected only with the claim's status. The
--     amount paid is between nil and the claim's total; a paid claim has one; a rejected claim has none. The times a
--     claim was submitted and reconciled are the server's, stamped on those moves. A rejected claim taken back to
--     draft starts again without them (its status event keeps the rejection).
--   * Deletes. Only a draft that was never exported can be deleted, and only by a manager or administrator.
--   * A server-written event (aged_care_claim_events, event_type 'status') for every status change; signed-in users
--     cannot write events of that type themselves.
-- Who: the rules apply to managers and administrators writing their own organisation's claims: the browser, the API,
-- and the server functions they call, which keep the caller's identity. Anyone else is refused by the table's policy
-- (aged_care_claims_rw), which the trigger leaves to answer, so it tells them nothing about the organisation's service
-- records. Owner-run work (migrations, maintenance, the service role) is trusted as before, and so are the
-- foreign-key actions: deleting a client clears its claims' client (figures kept), and removing an organisation
-- removes its claims.
-- What is trusted: a claim is priced from its service record and the organisation's price guide, contribution rates
-- and the client's means-test class. Who may write those, and how, is outside this change (service records can still be
-- edited by members of the organisation: a follow-up).
-- The SaH Claims tab keeps working: it previews with sah_quote_service_records and writes; the server writes the
-- figures. Its payment outcome import now reports lines the server refused, and marking claims submitted moves and
-- logs only those still exported.
--
-- PRODUCTION. No data is changed, and sah_export_validated_claims is patched in place (its claim test gains the
-- service-record check, and it marks the export as its own). Existing claims keep their figures and statuses; the
-- rules apply to the next write of each one (a draft is re-priced when it is next saved or validated, and a validated
-- claim is checked again when it is exported). A claim left in a status outside the seven can no longer be changed
-- or deleted by users; owner-run work can still correct it.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. The export test shared by the trigger and sah_export_validated_claims
-- ---------------------------------------------------------------------------------------------
create or replace function public._sah_claim_export_problem(_claim_id uuid)
returns text
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  c  public.aged_care_claims%rowtype;
  sr record;
  q  record;
begin
  select * into c from public.aged_care_claims a where a.id = _claim_id;
  if c.id is null then
    return 'not_found';
  end if;
  if not coalesce(c.quantity > 0 and c.quantity < 'Infinity', false) then
    return 'no_quantity';
  end if;
  if not coalesce(c.total >= 0 and c.total < 'Infinity' and c.unit_price >= 0 and c.unit_price < 'Infinity', false) then
    return 'not_a_price';
  end if;
  if c.service_record_id is not null then
    select s.id, s.tenant_id, s.client_id, s.service_type, s.service_date, s.hours, s.rate, s.status into sr
      from public.service_records s
     where s.id = c.service_record_id and s.tenant_id = c.tenant_id;
    if sr.id is null then
      return 'service_record_missing';
    end if;
    if sr.status is null or sr.status not in ('approved', 'invoiced') then
      return 'service_record_not_approved';
    end if;
    select * into q from public._sah_line_quote(sr.tenant_id, sr.client_id, sr.service_type, sr.service_date, sr.hours, sr.rate);
    if (c.client_id, c.service_date_from, c.quantity, c.unit_price, c.total, c.participant_contribution, c.subsidy_amount)
       is distinct from (sr.client_id, sr.service_date, q.quantity, q.unit_price, q.total, q.participant_contribution, q.subsidy_amount) then
      return 'service_record_changed';
    end if;
  end if;
  return null;
end;
$$;
comment on function public._sah_claim_export_problem(uuid) is
  'Internal (SEC12). Why a Support at Home claim cannot be exported beyond C02''s claim check, or null: no real '
  'quantity or price, or its service record is missing, no longer approved or invoiced, or no longer gives its figures.';
revoke all on function public._sah_claim_export_problem(uuid) from public, anon, authenticated;

-- sah_export_validated_claims (C02) applies the same test, so a claim that fails it goes back to draft; and it marks
-- the export as its own for the trigger, for the length of the call. Patched in place: the text is CRLF-normalised and
-- each anchor must match once.
do $$
declare
  v_def text := replace(pg_get_functiondef('public.sah_export_validated_claims(uuid[])'::regprocedure), E'\r\n', E'\n');
  v_new text;
  a1 text := '  v_tenant := public.get_user_tenant_id(v_uid);';
  a2 text := 'then ''no_contribution'' end);';
  a3 text := E'  end loop;\nend;';
begin
  if (length(v_def) - length(replace(v_def, a1, ''))) / length(a1) <> 1
     or (length(v_def) - length(replace(v_def, a2, ''))) / length(a2) <> 1
     or (length(v_def) - length(replace(v_def, a3, ''))) / length(a3) <> 1 then
    raise exception 'SEC12: sah_export_validated_claims anchors not found exactly once';
  end if;
  v_new := replace(v_def, a1, a1 || E'\n  -- SEC12: the claims trigger lets a claim be exported only here, in this call''s batch.\n'
                              || E'  perform set_config(''app.sah_claim_export_batch'', v_batch::text, true);');
  v_new := replace(v_new, a2, E'then ''no_contribution'' end,\n                         public._sah_claim_export_problem(c.id));');
  v_new := replace(v_new, a3, E'  end loop;\n  perform set_config(''app.sah_claim_export_batch'', '''', true);\nend;');
  execute v_new;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The trigger
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_aged_care_claim_server()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  q record;
  qt record;
  qf record;
  k record;
  sr record;
  v_old_status text;
  v_new_status text;
  v_ok boolean;
  v_price boolean;
  v_reason text;
  v_ref text;
  v_n int;
  v_fill_type text;
  v_fill_pct numeric;
begin
  -- The rules are for signed-in users (the browser and the API, and the server functions they call, which keep the
  -- caller's identity). Owner-run work (migrations, maintenance, the service role) is trusted as before.
  if auth.uid() is null then
    return new;
  end if;
  -- A write by anyone but a manager or administrator of the claim's own organisation is refused by the table's policy
  -- (aged_care_claims_rw); it is left to that refusal, so this trigger, which runs first, says nothing to them about
  -- the organisation's service records.
  if new.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) or not public.is_tenant_staff(auth.uid()) then
    return new;
  end if;
  -- A deleted client's claims lose the client by a foreign-key action, a write nested in another trigger; that is the
  -- only change it makes, so only that change passes here (worker_shift_billing_guard treats nested writes the same).
  if pg_trigger_depth() > 1 and tg_op = 'UPDATE' and new.client_id is null and old.client_id is not null
     and (to_jsonb(new) - 'client_id' - 'updated_at') = (to_jsonb(old) - 'client_id' - 'updated_at') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.status := coalesce(nullif(btrim(new.status), ''), 'draft');
    if new.status <> 'draft' then
      raise exception 'claim_status_invalid: a new Support at Home claim starts as a draft' using errcode = '23514';
    end if;
    if new.service_record_id is null then
      raise exception 'claim_service_record: a Support at Home claim is built from a delivered service record' using errcode = '23514';
    end if;
    if new.claim_batch_id is not null then
      raise exception 'claim_locked: a claim''s export batch is set only when it is exported' using errcode = '23514';
    end if;
    -- The server names the claim, as the claims tab always has, numbered on if the name is taken in the organisation.
    v_ref := 'SAH-' || upper(substr(replace(new.service_record_id::text, '-', ''), 1, 8));
    select count(*) into v_n from public.aged_care_claims a
     where a.tenant_id = new.tenant_id and (a.claim_reference = v_ref or a.claim_reference like v_ref || '-%');
    new.claim_reference := case when v_n = 0 then v_ref else v_ref || '-' || (v_n + 1)::text end;
    v_old_status := null;
  else
    v_old_status := old.status;
    new.status := coalesce(nullif(btrim(new.status), ''), old.status);
    if (new.id, new.tenant_id, new.service_record_id, new.claim_reference, new.created_at)
       is distinct from (old.id, old.tenant_id, old.service_record_id, old.claim_reference, old.created_at) then
      raise exception 'claim_locked: a Support at Home claim''s id, organisation, service record and reference do not change'
        using errcode = '23514';
    end if;
  end if;
  v_new_status := new.status;

  -- ---- the status move --------------------------------------------------------------------------------
  if v_old_status is not null and v_new_status is distinct from v_old_status then
    v_ok := case v_old_status
      when 'draft'     then v_new_status in ('validated', 'cancelled')
      when 'validated' then v_new_status in ('draft', 'exported', 'cancelled')
      when 'exported'  then v_new_status in ('submitted', 'paid', 'rejected')
      when 'submitted' then v_new_status in ('paid', 'rejected')
      when 'rejected'  then v_new_status in ('draft', 'cancelled')
      else false
    end;
    if not v_ok then
      raise exception 'claim_status_move: a Support at Home claim cannot go from % to %', v_old_status, v_new_status
        using errcode = '23514';
    end if;
  end if;
  if v_new_status not in ('draft', 'validated', 'exported', 'submitted', 'paid', 'rejected', 'cancelled') then
    raise exception 'claim_status_invalid: % is not a Support at Home claim status', v_new_status using errcode = '23514';
  end if;

  -- ---- a draft, and a claim being validated, is priced by the server ------------------------------------
  v_price := v_new_status = 'draft' or (v_old_status = 'draft' and v_new_status = 'validated');
  if v_price then
    select s.id, s.tenant_id, s.client_id, s.service_type, s.service_date, s.hours, s.rate, s.status into sr
      from public.service_records s
     where s.id = new.service_record_id and s.tenant_id = new.tenant_id;
    if tg_op = 'INSERT' and (sr.id is null or sr.status is null or sr.status not in ('approved', 'invoiced')) then
      raise exception 'claim_service_record: the service record is not an approved or invoiced one of this organisation''s'
        using errcode = '23514';
    end if;
    if sr.id is not null then
      select * into q from public._sah_line_quote(sr.tenant_id, sr.client_id, sr.service_type, sr.service_date, sr.hours, sr.rate);
      new.client_id := sr.client_id;
      new.service_date_from := sr.service_date;
      new.service_date_to := sr.service_date;
    else
      -- An older claim with no service record (or whose record is gone): priced from what it already says.
      new.client_id := old.client_id;
      new.service_code := old.service_code;
      new.sah_service_type := old.sah_service_type;
      new.service_date_from := old.service_date_from;
      new.service_date_to := old.service_date_to;
      select * into q from public._sah_line_quote(old.tenant_id, old.client_id,
                                                  coalesce(nullif(btrim(old.service_code), ''), old.sah_service_type),
                                                  old.service_date_from, old.quantity, old.unit_price);
    end if;
    new.service_code := coalesce(q.service_code, new.service_code);
    new.service_category := q.contribution_category;
    new.sah_service_type := q.service_type;
    new.unit := coalesce(q.unit, new.unit);
    new.quantity := q.quantity;
    new.unit_price := q.unit_price;
    new.total := coalesce(q.total, 0);
    new.contribution_percent := q.contribution_percent;
    new.participant_contribution := q.participant_contribution;
    new.subsidy_amount := q.subsidy_amount;
  end if;

  -- ---- validating: the rules must price it on its service date, from a record still approved ----------------
  if v_old_status = 'draft' and v_new_status = 'validated' then
    v_reason := q.problem;
    if v_reason is null and new.service_record_id is not null and sr.id is null then
      v_reason := 'service_record_missing';
    end if;
    if v_reason is null and sr.id is not null and (sr.status is null or sr.status not in ('approved', 'invoiced')) then
      v_reason := 'service_record_not_approved';
    end if;
    if v_reason is null and new.participant_contribution is null then
      v_reason := 'no_contribution';
    end if;
    if v_reason is null and not coalesce(new.quantity > 0 and new.quantity < 'Infinity', false) then
      v_reason := 'no_quantity';
    end if;
    if v_reason is null
       and not coalesce(new.total >= 0 and new.total < 'Infinity' and new.unit_price >= 0 and new.unit_price < 'Infinity', false) then
      v_reason := 'not_a_price';
    end if;
    if v_reason is null and new.service_date_to is distinct from new.service_date_from then
      select * into qt from public._sah_line_quote(new.tenant_id, new.client_id,
                                                   coalesce(nullif(btrim(new.service_code), ''), new.sah_service_type),
                                                   coalesce(new.service_date_to, new.service_date_from), new.quantity, new.unit_price);
      if (qt.contribution_category, qt.contribution_percent, qt.price_cap)
         is distinct from (q.contribution_category, q.contribution_percent, q.price_cap) then
        v_reason := 'category_changes_within_dates';
      end if;
    end if;
    if v_reason is not null then
      raise exception 'claim_not_valid: claim % cannot be validated (%)', coalesce(new.claim_reference, new.id::text), v_reason
        using errcode = '23514';
    end if;
  end if;

  -- ---- past draft: the claim's figures are fixed -----------------------------------------------------------
  if tg_op = 'UPDATE' and not v_price then
    v_fill_type := old.sah_service_type;
    v_fill_pct := old.contribution_percent;
    -- A validated claim missing its service type or rate may have them filled in, with the quote's only.
    if v_old_status = 'validated' and v_new_status = 'validated'
       and ((old.sah_service_type is null and new.sah_service_type is not null)
            or (old.contribution_percent is null and new.contribution_percent is not null)) then
      select s.id, s.tenant_id, s.client_id, s.service_type, s.service_date, s.hours, s.rate into sr
        from public.service_records s
       where s.id = old.service_record_id and s.tenant_id = old.tenant_id;
      if sr.id is not null then
        select * into qf from public._sah_line_quote(sr.tenant_id, sr.client_id, sr.service_type, sr.service_date, sr.hours, sr.rate);
      else
        select * into qf from public._sah_line_quote(old.tenant_id, old.client_id,
                                                     coalesce(nullif(btrim(old.service_code), ''), old.sah_service_type),
                                                     old.service_date_from, old.quantity, old.unit_price);
      end if;
      v_fill_type := coalesce(old.sah_service_type, qf.service_type);
      v_fill_pct := coalesce(old.contribution_percent, qf.contribution_percent);
    end if;
    if (new.client_id, new.service_code, new.service_category, new.sah_service_type, new.service_date_from,
        new.service_date_to, new.quantity, new.unit, new.unit_price, new.total, new.contribution_percent,
        new.participant_contribution, new.subsidy_amount)
       is distinct from
       (old.client_id, old.service_code, old.service_category, v_fill_type, old.service_date_from, old.service_date_to,
        old.quantity, old.unit, old.unit_price, old.total, v_fill_pct, old.participant_contribution, old.subsidy_amount) then
      raise exception 'claim_locked: a Support at Home claim''s figures can only change while it is a draft (it is %)', v_new_status
        using errcode = '23514';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.claim_batch_id is distinct from old.claim_batch_id
     and not (v_old_status = 'validated' and v_new_status = 'exported') then
    raise exception 'claim_locked: a claim''s export batch is set only when it is exported' using errcode = '23514';
  end if;

  -- ---- exporting: only by sah_export_validated_claims, in its batch, while the claim still passes -----------
  if v_old_status = 'validated' and v_new_status = 'exported' then
    if new.claim_batch_id is null
       or new.claim_batch_id::text is distinct from nullif(current_setting('app.sah_claim_export_batch', true), '') then
      raise exception 'claim_not_exported: a claim is exported only by sah_export_validated_claims, in its batch' using errcode = '23514';
    end if;
    select * into k from public._sah_claim_check(old.id);
    v_reason := case when not found then 'not_found' end;
    v_reason := coalesce(v_reason, k.problem,
                         case when k.contribution_mismatch is not false then 'contribution_mismatch' end,
                         case when k.category_mismatch is not false then 'category_mismatch' end,
                         case when old.participant_contribution is null then 'no_contribution' end,
                         public._sah_claim_export_problem(old.id));
    if v_reason is not null then
      raise exception 'claim_not_valid: claim % cannot be exported (%); return it to draft to price it again',
        coalesce(new.claim_reference, new.id::text), v_reason using errcode = '23514';
    end if;
  end if;

  -- ---- payment details: only once exported, fixed once paid or rejected; the amount paid is real ------------
  -- The times a claim was submitted and reconciled are the server's.
  if tg_op = 'INSERT' then
    new.submitted_at := null;
    new.reconciled_at := null;
  else
    new.submitted_at := old.submitted_at;
    new.reconciled_at := old.reconciled_at;
  end if;
  if v_old_status = 'rejected' and v_new_status = 'draft' then
    -- A rejected claim taken back to correct starts again (its status event keeps the rejection).
    new.payment_status := null;
    new.payment_amount := null;
    new.reject_code := null;
    new.reject_reason := null;
    new.submitted_at := null;
    new.reconciled_at := null;
  elsif tg_op = 'INSERT' then
    if (new.payment_status, new.payment_amount, new.reject_code, new.reject_reason)
       is distinct from (null::text, null::numeric, null::text, null::text) then
      raise exception 'claim_payment_early: a claim not yet exported has no payment details' using errcode = '23514';
    end if;
  elsif (new.payment_status, new.payment_amount, new.reject_code, new.reject_reason)
        is distinct from (old.payment_status, old.payment_amount, old.reject_code, old.reject_reason) then
    if v_new_status in ('draft', 'validated', 'cancelled') then
      raise exception 'claim_payment_early: a claim not yet exported has no payment details' using errcode = '23514';
    end if;
    if v_old_status in ('paid', 'rejected') then
      raise exception 'claim_locked: a paid or rejected claim''s payment details are fixed' using errcode = '23514';
    end if;
  end if;
  if v_new_status in ('paid', 'rejected') and v_old_status is distinct from v_new_status then
    new.payment_status := v_new_status;
  elsif v_new_status in ('exported', 'submitted') and lower(btrim(coalesce(new.payment_status, ''))) in ('paid', 'rejected') then
    raise exception 'claim_payment_status: a payment status of % needs the claim itself to be %', new.payment_status, new.payment_status
      using errcode = '23514';
  end if;
  if new.payment_amount is not null
     and not coalesce(new.payment_amount >= 0 and new.payment_amount <= coalesce(new.total, 0), false) then
    raise exception 'claim_payment_amount: the amount paid (%) is between nil and the claim''s total (%)', new.payment_amount, new.total
      using errcode = '23514';
  end if;
  if v_new_status = 'paid' and v_old_status is distinct from 'paid' and new.payment_amount is null then
    raise exception 'claim_payment_amount: a paid claim says how much was paid' using errcode = '23514';
  end if;
  if v_new_status = 'rejected' and v_old_status is distinct from 'rejected' and coalesce(new.payment_amount, 0) <> 0 then
    raise exception 'claim_payment_amount: a rejected claim has no amount paid' using errcode = '23514';
  end if;
  if v_new_status = 'submitted' and v_old_status is distinct from 'submitted' then
    new.submitted_at := now();
  end if;
  if v_new_status in ('paid', 'rejected') and v_old_status is distinct from v_new_status then
    new.reconciled_at := now();
  end if;
  return new;
end;
$$;
comment on function public.tg_aged_care_claim_server() is
  'Support at Home claims (SEC12), for managers and administrators of the claim''s organisation (anyone else is left to '
  'the table''s policy): a claim is built from an approved or invoiced service record and named by the server; a draft, '
  'and a claim being validated, is priced by the server at its service date (_sah_line_quote); statuses move only along '
  'draft > validated > exported > submitted > paid or rejected (back to draft from validated or rejected; cancelled '
  'from draft, validated or rejected); figures are fixed past draft; export only by sah_export_validated_claims in its '
  'batch, while the claim passes; payment details only once exported and fixed once paid or rejected.';
revoke all on function public.tg_aged_care_claim_server() from public, anon, authenticated;
drop trigger if exists trg_aged_care_claims_server on public.aged_care_claims;
create trigger trg_aged_care_claims_server before insert or update on public.aged_care_claims
  for each row execute function public.tg_aged_care_claim_server();

-- ---------------------------------------------------------------------------------------------
-- 3. A server-written record of every status move (the tab also logs its own events)
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_aged_care_claim_status_event()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.aged_care_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, detail, created_by)
    values (new.tenant_id, new.id, new.claim_reference, case when tg_op = 'UPDATE' then old.status end, new.status, 'status',
            jsonb_build_object('total', new.total, 'participant_contribution', new.participant_contribution,
                               'subsidy_amount', new.subsidy_amount, 'payment_status', new.payment_status,
                               'payment_amount', new.payment_amount, 'reject_code', new.reject_code, 'by', 'server')
            || case when tg_op = 'UPDATE' and old.status = 'rejected'
                    then jsonb_build_object('rejection', jsonb_build_object('reject_code', old.reject_code,
                           'reject_reason', old.reject_reason, 'payment_amount', old.payment_amount,
                           'submitted_at', old.submitted_at, 'reconciled_at', old.reconciled_at))
                    else '{}'::jsonb end,
            auth.uid());
  end if;
  return null;
end;
$$;
revoke all on function public.tg_aged_care_claim_status_event() from public, anon, authenticated;
drop trigger if exists trg_aged_care_claims_status_event on public.aged_care_claims;
create trigger trg_aged_care_claims_status_event after insert or update of status on public.aged_care_claims
  for each row execute function public.tg_aged_care_claim_status_event();

-- Only the server writes 'status' events (the trigger above runs as the table's owner, which its policies do not bind).
drop policy if exists aged_care_claim_events_server_status on public.aged_care_claim_events;
create policy aged_care_claim_events_server_status on public.aged_care_claim_events
  as restrictive for insert to authenticated
  with check (event_type is distinct from 'status');
comment on policy aged_care_claim_events_server_status on public.aged_care_claim_events is
  'SEC12: status events are written only by tg_aged_care_claim_status_event; a signed-in user cannot write one.';

-- ---------------------------------------------------------------------------------------------
-- 4. Only a draft never exported can be deleted, and only by a manager or administrator
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_aged_care_claim_delete_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  -- Owner-run work, and a delete nested in another trigger (an organisation removed: its claims go with it, by the
  -- foreign-key action), are trusted.
  if auth.uid() is null or pg_trigger_depth() > 1 then
    return old;
  end if;
  if not public.is_tenant_staff(auth.uid()) then
    raise exception 'not authorised: only managers and administrators can delete a claim' using errcode = '42501';
  end if;
  if old.status <> 'draft' or old.claim_batch_id is not null then
    raise exception 'claim_not_deletable: only a draft never exported can be deleted (this one is %); cancel it instead', old.status
      using errcode = '23514';
  end if;
  return old;
end;
$$;
revoke all on function public.tg_aged_care_claim_delete_guard() from public, anon, authenticated;
drop trigger if exists trg_aged_care_claims_delete_guard on public.aged_care_claims;
create trigger trg_aged_care_claims_delete_guard before delete on public.aged_care_claims
  for each row execute function public.tg_aged_care_claim_delete_guard();

commit;
