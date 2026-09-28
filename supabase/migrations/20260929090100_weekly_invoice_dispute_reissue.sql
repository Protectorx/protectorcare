-- Weekly invoices: dispute → revert to draft → correct → re-issue with a revision suffix.
--
-- Owner decision (2026-09-27): an issued weekly invoice is "approved". A DISPUTED weekly invoice goes
-- back to DRAFT. While it is back in draft it can be corrected. Once the dispute is resolved it is
-- RE-ISSUED under its original number with a revision suffix: INV-0101 -> INV-0101-01, then -02 for a
-- second revision. A re-issue never takes a fresh next_invoice_number.
--
-- This replaces the rule from 20260929040000 that refused issued -> draft (WEEKLY_INVOICE_ISSUED) and made
-- Finance offer "Revert to Approved".
--
-- Design decisions (documented in the release notes):
--   * A reopened ("correction") draft is NOT the week's collecting draft. invoices.reopened_at marks it.
--     bill_completed_shift only adds shifts to the open draft with reopened_at IS NULL, and the unique
--     "one open draft per participant/week/payer" index covers only collecting drafts. A shift of the
--     same participant/week/payer completed while the invoice is in dispute therefore goes on the normal
--     supplementary draft for that week. It is never silently absorbed into the disputed invoice.
--   * The weekly finaliser, "Issue now" and approve_shift_invoices never issue a reopened draft.
--     It is only re-issued through reissue_weekly_invoice.
--   * Corrections go through correct_weekly_invoice_line / remove_weekly_invoice_line (staff only, draft
--     only, with a reason). A line removed by staff is released with reason 'removed_by_staff'. The hourly
--     sweeper does NOT bill that shift again. A staff member can still bill it deliberately with "Add to
--     weekly invoices" (bill_completed_shift with an actor).
--   * History: public.invoice_revisions is append-only. It records every dispute, reopen and re-issue,
--     with who, when, reason, the number before/after and the total before/after.
--   * Downstream at re-issue:
--       - NDIS (route ndia_proda): a DRAFT claim for a line follows the corrected line (quantity, rate,
--         total, invoice). A missing claim is drafted. A draft claim whose line was removed is deleted
--         (a draft claim has no submission evidence, so the retention trigger allows it). A submitted,
--         paid or rejected claim is NEVER changed. If it no longer matches the corrected line, the result
--         lists it and managers are notified.
--       - Plan manager (route plan_manager_invoice): the existing review goes back to 'pending' with the
--         re-issue noted, and the entity's members are notified. If there is no review, one is queued.
--       - Accounting sync: an invoice already pushed (external_id set) is not pushed again. The result
--         and a manager notification say that the accounting system still holds the earlier version.
--   * Reopening an invoice that has submitted/paid NDIS claims is allowed (the dispute has to be
--     corrected somewhere), but the response and a notification say clearly that those claims will not
--     change.

-- ─────────────────────────────── 0. patch helper (this session only) ───────────────────────────────
create or replace function pg_temp._wr_patch(_sig text, _old text, _new text)
returns void language plpgsql as $$
declare d text; pat text; n int;
begin
  d := pg_get_functiondef(_sig::regprocedure);
  pat := regexp_replace(btrim(_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
  pat := regexp_replace(pat, '\s+', '\\s+', 'g');
  select count(*) into n from regexp_matches(d, pat, 'g');
  if n <> 1 then
    raise exception 'weekly invoice revisions: patch of % expected exactly 1 match, found %', _sig, n;
  end if;
  execute regexp_replace(d, pat, replace(btrim(_new), '\', '\\'));
end $$;

-- ─────────────────────────────── 1. schema ───────────────────────────────
alter table public.invoices
  add column if not exists base_invoice_number text,
  add column if not exists revision integer not null default 0,
  add column if not exists reopened_at timestamptz,
  add column if not exists reopened_by uuid,
  add column if not exists reopen_reason text;

comment on column public.invoices.base_invoice_number is 'Weekly invoices: the number first issued. Re-issues are numbered <base>-NN.';
comment on column public.invoices.revision is 'Weekly invoices: 0 = original issue; n = the n-th re-issue (<base>-0n).';
comment on column public.invoices.reopened_at is 'Weekly invoices: set while a disputed invoice is back in draft for correction. It does not collect new shifts. It is cleared when the invoice is re-issued.';

alter table public.invoices drop constraint if exists invoices_revision_chk;
alter table public.invoices add constraint invoices_revision_chk check (
  revision >= 0
  and (reopened_at is null or (source_type = 'participant_week' and status = 'draft'))
  and (revision = 0 or base_invoice_number is not null));

-- Only the COLLECTING draft is unique per participant/week/payer; a reopened correction draft is not.
drop index if exists public.invoices_open_week_draft_uq;
create unique index invoices_open_week_draft_uq
  on public.invoices (tenant_id, billing_client_id, billing_week_start, billing_payer_key)
  where source_type = 'participant_week' and status = 'draft' and deleted_at is null and reopened_at is null;

create table if not exists public.invoice_revisions (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  invoice_id       uuid not null references public.invoices(id) on delete cascade,
  event            text not null check (event in ('disputed', 'reopened', 'line_corrected', 'line_removed', 'reissued')),
  revision         integer not null,
  number_before    text,
  number_after     text,
  total_before     numeric(12,2),
  total_after      numeric(12,2),
  reason           text,
  details          jsonb not null default '{}'::jsonb,
  actor            uuid,
  created_at       timestamptz not null default now()
);
comment on table public.invoice_revisions is
  'Append-only history of weekly invoice disputes, corrections and re-issues (who, when, why, number and total before/after). Written only by SECURITY DEFINER functions.';
create index if not exists idx_invoice_revisions_invoice on public.invoice_revisions (invoice_id, created_at);
create index if not exists idx_invoice_revisions_tenant on public.invoice_revisions (tenant_id, created_at desc);

alter table public.invoice_revisions enable row level security;
drop policy if exists "Tenant isolation read" on public.invoice_revisions;
create policy "Tenant isolation read" on public.invoice_revisions
  for select to authenticated using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists staff_write_insert on public.invoice_revisions;
drop policy if exists staff_write_update on public.invoice_revisions;
drop policy if exists staff_write_delete on public.invoice_revisions;
create policy staff_write_insert on public.invoice_revisions as restrictive for insert to authenticated with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_update on public.invoice_revisions as restrictive for update to authenticated using (public.is_tenant_staff(auth.uid())) with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_delete on public.invoice_revisions as restrictive for delete to authenticated using (public.is_tenant_staff(auth.uid()));
revoke all on public.invoice_revisions from anon;
revoke insert, update, delete, truncate on public.invoice_revisions from authenticated;
grant select on public.invoice_revisions to authenticated;
grant all on public.invoice_revisions to service_role;

-- History is never edited, not even by definer code paths.
create or replace function public.tg_invoice_revisions_append_only()
returns trigger language plpgsql set search_path = public, pg_catalog as $$
begin
  raise exception 'invoice_revisions is append-only' using errcode = '42501';
end $$;
revoke all on function public.tg_invoice_revisions_append_only() from public, anon, authenticated;
drop trigger if exists invoice_revisions_append_only on public.invoice_revisions;
create trigger invoice_revisions_append_only before update on public.invoice_revisions
  for each row execute function public.tg_invoice_revisions_append_only();

-- ─────────────────────────────── 2. guard ───────────────────────────────
create or replace function public.tg_invoices_weekly_guard()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
declare v_app boolean := current_user in ('authenticated', 'anon');
begin
  if tg_op = 'INSERT' then
    if new.source_type = 'participant_week' and v_app then
      raise exception 'Weekly participant invoices are created by billing, not by hand' using errcode = '42501';
    end if;
    return new;
  end if;

  -- An existing invoice can't be turned into a weekly invoice from the app (billing would start adding
  -- shifts to it).
  if new.source_type = 'participant_week' and old.source_type is distinct from 'participant_week' and v_app then
    raise exception 'Weekly participant invoices are created by billing, not by hand' using errcode = '42501';
  end if;

  if old.source_type = 'participant_week' then
    if new.source_type is distinct from old.source_type or new.source_id is distinct from old.source_id
       or new.billing_client_id is distinct from old.billing_client_id
       or new.billing_week_start is distinct from old.billing_week_start
       or new.billing_payer_key is distinct from old.billing_payer_key then
      raise exception 'A weekly invoice''s participant, week and payer can''t be changed' using errcode = 'P0001';
    end if;
    -- Revision bookkeeping is owned by the dispute/re-issue functions.
    if v_app and (new.base_invoice_number is distinct from old.base_invoice_number
                  or new.revision is distinct from old.revision
                  or new.reopened_at is distinct from old.reopened_at
                  or new.reopened_by is distinct from old.reopened_by
                  or new.reopen_reason is distinct from old.reopen_reason) then
      raise exception 'A weekly invoice''s revision details are set by Revert to draft / Re-issue only' using errcode = '42501';
    end if;
    -- A weekly invoice's number is assigned by issue / re-issue only.
    if v_app and new.invoice_number is distinct from old.invoice_number then
      raise exception 'A weekly invoice''s number is assigned when it is issued or re-issued' using errcode = '42501';
    end if;
    if old.status = 'draft'
       and (new.status is distinct from old.status or new.invoice_number is distinct from old.invoice_number)
       and coalesce(current_setting('protectorcare.weekly_invoice_issue', true), '') is distinct from old.id::text then
      if old.reopened_at is not null then
        raise exception 'WEEKLY_INVOICE_REOPENED: invoice % is back in draft after a dispute. Correct it, then use Re-issue (it becomes %-NN).',
          old.invoice_number, coalesce(old.base_invoice_number, old.invoice_number)
          using errcode = 'P0001';
      end if;
      raise exception 'WEEKLY_INVOICE_OPEN: this weekly invoice is still collecting shifts for the week of %. It is issued automatically after the week closes, or with "Issue now" once the week has closed.', old.billing_week_start
        using errcode = 'P0001';
    end if;
    -- An issued weekly invoice goes back to draft only through "Revert to draft" on a DISPUTED invoice
    -- (reopen_weekly_invoice), which keeps its number and shifts and stops it collecting new shifts.
    if old.status <> 'draft' and new.status = 'draft'
       and coalesce(current_setting('protectorcare.weekly_invoice_reopen', true), '') is distinct from old.id::text then
      raise exception 'WEEKLY_INVOICE_ISSUED: invoice % has been issued. Only a disputed weekly invoice can go back to draft, with Revert to draft.', old.invoice_number
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists invoices_weekly_guard on public.invoices;
create trigger invoices_weekly_guard before insert or update on public.invoices
  for each row execute function public.tg_invoices_weekly_guard();

-- Every dispute of a weekly invoice is recorded, whatever path set it (Finance, the mobile portal's
-- "query", a status update). The reason comes from dispute_weekly_invoice when that was used.
create or replace function public.tg_invoices_weekly_dispute_log()
returns trigger
language plpgsql security definer
set search_path = public, pg_catalog
as $$
begin
  if new.source_type = 'participant_week' and new.status = 'disputed' and old.status is distinct from 'disputed' then
    insert into public.invoice_revisions
      (tenant_id, invoice_id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor)
    values
      (new.tenant_id, new.id, 'disputed', new.revision, old.invoice_number, new.invoice_number, old.total, new.total,
       nullif(current_setting('protectorcare.weekly_invoice_dispute_reason', true), ''),
       jsonb_build_object('status_before', old.status), auth.uid());
  end if;
  return null;
end $$;
revoke all on function public.tg_invoices_weekly_dispute_log() from public, anon, authenticated;
drop trigger if exists invoices_weekly_dispute_log on public.invoices;
create trigger invoices_weekly_dispute_log after update of status on public.invoices
  for each row execute function public.tg_invoices_weekly_dispute_log();

-- ─────────────────────────────── 3. collectors skip reopened drafts ───────────────────────────────
-- bill_completed_shift: only the collecting draft takes new shifts, and the automatic sweeper (no actor)
-- never re-bills a shift that staff removed from an invoice.
select pg_temp._wr_patch('public.bill_completed_shift(uuid, uuid)',
  $o$and i.billing_payer_key = v_payer and i.status = 'draft' and i.deleted_at is null
   for update;$o$,
  $n$and i.billing_payer_key = v_payer and i.status = 'draft' and i.deleted_at is null
     and i.reopened_at is null
   for update;$n$);

select pg_temp._wr_patch('public.bill_completed_shift(uuid, uuid)',
  $o$if s.status <> 'completed' then
    return jsonb_build_object('billed', false, 'reason', 'not_completed');
  end if;$o$,
  $n$if s.status <> 'completed' then
    return jsonb_build_object('billed', false, 'reason', 'not_completed');
  end if;
  -- Staff removed this shift from an invoice (a dispute correction): automatic billing leaves it alone.
  -- A staff member can still bill it deliberately (an actor is passed).
  if _actor is null and exists (select 1 from public.invoice_shift_links l
                                 where l.shift_id = _shift_id and l.released_reason = 'removed_by_staff') then
    return jsonb_build_object('billed', false, 'reason', 'removed_by_staff');
  end if;$n$);

select pg_temp._wr_patch('public.bill_unbilled_completed_shifts(integer)',
  $o$and not exists (select 1 from public.invoice_shift_links l
                       where l.shift_id = cs.id and l.released_at is null)$o$,
  $n$and not exists (select 1 from public.invoice_shift_links l
                       where l.shift_id = cs.id and (l.released_at is null or l.released_reason = 'removed_by_staff'))$n$);

select pg_temp._wr_patch('public.finalize_weekly_invoices(integer)',
  $o$where i.source_type = 'participant_week' and i.status = 'draft' and i.deleted_at is null$o$,
  $n$where i.source_type = 'participant_week' and i.status = 'draft' and i.deleted_at is null
       and i.reopened_at is null$n$);

select pg_temp._wr_patch('public.approve_shift_invoices(uuid[])',
  $o$and i.source_type = 'participant_week' and i.status = 'draft'
  loop$o$,
  $n$and i.source_type = 'participant_week' and i.status = 'draft' and i.reopened_at is null
  loop$n$);

select pg_temp._wr_patch('public._issue_weekly_invoice(uuid, uuid)',
  $o$if inv.status <> 'draft' then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'already_issued',
                              'invoice_number', inv.invoice_number);
  end if;$o$,
  $n$if inv.status <> 'draft' then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'already_issued',
                              'invoice_number', inv.invoice_number);
  end if;
  if inv.reopened_at is not null then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'reopened_use_reissue',
                              'invoice_number', inv.invoice_number);
  end if;$n$);

-- The staff drafts panel lists collecting drafts only (reopened ones are handled in the invoice list).
create or replace function public.weekly_invoice_drafts()
returns table (invoice_id uuid, participant_id uuid, participant text, week_start date, week_end date,
               week_closed boolean, auto_issue_at timestamptz, payer_key text, payer_name text,
               lines integer, total numeric, created_at timestamptz)
language sql
stable
set search_path = public, pg_catalog
as $$
  select i.id, i.billing_client_id, c.name, i.billing_week_start, i.billing_week_start + 6,
         public.billing_week_closed(i.tenant_id, i.billing_week_start),
         ((i.billing_week_start + 7)::timestamp + public.weekly_invoice_close_grace()) at time zone public.tenant_tz(i.tenant_id),
         i.billing_payer_key, p.name,
         (select count(*)::integer from public.invoice_line_items li where li.invoice_id = i.id),
         i.total, i.created_at
    from public.invoices i
    left join public.clients c on c.id = i.billing_client_id
    left join public.partners p on p.id = i.partner_id
   where i.tenant_id = public.get_user_tenant_id(auth.uid())
     and i.source_type = 'participant_week' and i.status = 'draft' and i.deleted_at is null
     and i.reopened_at is null
   order by i.billing_week_start, c.name;
$$;
revoke all on function public.weekly_invoice_drafts() from public, anon;
grant execute on function public.weekly_invoice_drafts() to authenticated, service_role;

-- ─────────────────────────────── 4. staff actions ───────────────────────────────
-- Shared caller check: signed-in tenant staff (manager / company admin), not an auditor; returns tenant.
create or replace function public._weekly_invoice_staff_tenant()
returns uuid
language plpgsql stable security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can change issued invoices' using errcode = '42501';
  end if;
  return public.get_user_tenant_id(v_uid);
end $$;
revoke all on function public._weekly_invoice_staff_tenant() from public, anon, authenticated;

-- Dispute an issued weekly invoice (approved / sent / overdue, or one the payer rejected) with a reason.
create or replace function public.dispute_weekly_invoice(_invoice_id uuid, _reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._weekly_invoice_staff_tenant(); inv record;
begin
  if coalesce(length(btrim(_reason)), 0) < 5 then
    raise exception 'Give a reason for the dispute (at least 5 characters)' using errcode = '22023';
  end if;
  select * into inv from public.invoices where id = _invoice_id for update;
  if not found or inv.tenant_id is distinct from v_tenant or inv.deleted_at is not null then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  if inv.source_type is distinct from 'participant_week' then
    raise exception 'Only weekly invoices use this dispute flow' using errcode = '22023';
  end if;
  if inv.status::text not in ('approved', 'sent', 'overdue', 'rejected') then
    raise exception 'Only an issued, unpaid weekly invoice can be disputed (this one is %)', inv.status using errcode = '22023';
  end if;
  perform set_config('protectorcare.weekly_invoice_dispute_reason', btrim(_reason), true);
  update public.invoices
     set status = 'disputed', updated_at = now(),
         notes = concat_ws(e'\n', notes, format('Disputed %s: %s', to_char(now() at time zone public.tenant_tz(inv.tenant_id), 'DD Mon YYYY'), btrim(_reason)))
   where id = inv.id;
  perform set_config('protectorcare.weekly_invoice_dispute_reason', '', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, auth.uid(), 'weekly_invoice_disputed', 'invoice', inv.id,
          jsonb_build_object('invoice_number', inv.invoice_number, 'reason', btrim(_reason), 'status_before', inv.status));
  return jsonb_build_object('disputed', true, 'invoice_id', inv.id, 'invoice_number', inv.invoice_number);
end $$;
revoke all on function public.dispute_weekly_invoice(uuid, text) from public, anon;
grant execute on function public.dispute_weekly_invoice(uuid, text) to authenticated, service_role;

-- NDIS claims on this invoice that have left draft (and therefore will never be changed here).
create or replace function public._weekly_invoice_locked_claims(_invoice_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_catalog
as $$
  select coalesce(jsonb_agg(jsonb_build_object('claim_id', c.id, 'shift_id', c.shift_id, 'status', c.status,
                                               'claim_reference', c.claim_reference, 'total', c.total)
                            order by c.created_at), '[]'::jsonb)
    from public.ndis_claims c
   where c.invoice_id = _invoice_id
     and (coalesce(c.status, 'draft') <> 'draft' or c.claim_reference is not null
          or c.submitted_at is not null or c.payment_status is not null);
$$;
revoke all on function public._weekly_invoice_locked_claims(uuid) from public, anon, authenticated;

-- Revert a DISPUTED weekly invoice to draft for correction. It keeps its number, lines and shifts, and
-- does not collect new shifts.
create or replace function public.reopen_weekly_invoice(_invoice_id uuid, _reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_tenant uuid := public._weekly_invoice_staff_tenant();
  inv record; v_locked jsonb; v_n int; v_msg text;
begin
  if coalesce(length(btrim(_reason)), 0) < 5 then
    raise exception 'Give a reason for reverting to draft (at least 5 characters)' using errcode = '22023';
  end if;
  select * into inv from public.invoices where id = _invoice_id for update;
  if not found or inv.tenant_id is distinct from v_tenant or inv.deleted_at is not null then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  if inv.source_type is distinct from 'participant_week' then
    raise exception 'Only weekly invoices use Revert to draft here' using errcode = '22023';
  end if;
  if inv.status::text <> 'disputed' then
    raise exception 'Only a disputed weekly invoice can go back to draft (this one is %)', inv.status using errcode = '22023';
  end if;

  v_locked := public._weekly_invoice_locked_claims(inv.id);
  v_n := jsonb_array_length(v_locked);
  if v_n > 0 then
    v_msg := format('%s NDIS claim(s) on %s have already been submitted or paid. They will NOT be changed by this correction; adjust or cancel them with the NDIA separately.',
                    v_n, inv.invoice_number);
  end if;

  perform set_config('protectorcare.weekly_invoice_reopen', inv.id::text, true);
  update public.invoices
     set status = 'draft',
         base_invoice_number = coalesce(base_invoice_number, invoice_number),
         reopened_at = now(), reopened_by = auth.uid(), reopen_reason = btrim(_reason),
         is_locked = false, locked_at = null, updated_at = now()
   where id = inv.id;
  perform set_config('protectorcare.weekly_invoice_reopen', '', true);

  insert into public.invoice_revisions
    (tenant_id, invoice_id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor)
  values
    (inv.tenant_id, inv.id, 'reopened', inv.revision, inv.invoice_number, inv.invoice_number, inv.total, inv.total,
     btrim(_reason), jsonb_build_object('locked_claims', v_locked), auth.uid());
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, auth.uid(), 'weekly_invoice_reopened', 'invoice', inv.id,
          jsonb_build_object('invoice_number', inv.invoice_number, 'reason', btrim(_reason), 'total', inv.total,
                             'locked_claims', v_n));
  if v_n > 0 then
    perform public._notify_tenant_managers(inv.tenant_id, 'Disputed invoice has submitted NDIS claims', v_msg, 'warning', '/finance');
  end if;

  return jsonb_build_object('reopened', true, 'invoice_id', inv.id, 'invoice_number', inv.invoice_number,
    'next_number', coalesce(inv.base_invoice_number, inv.invoice_number) || '-' || lpad((inv.revision + 1)::text, 2, '0'),
    'locked_claims', v_n, 'message', v_msg);
end $$;
revoke all on function public.reopen_weekly_invoice(uuid, text) from public, anon;
grant execute on function public.reopen_weekly_invoice(uuid, text) to authenticated, service_role;

-- Correct a shift line's quantity and/or rate on a weekly DRAFT (collecting or reopened).
create or replace function public.correct_weekly_invoice_line(_line_id uuid, _quantity numeric, _unit_price numeric, _reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_tenant uuid := public._weekly_invoice_staff_tenant();
  li record; inv record; v_before numeric; v_after numeric; v_total_before numeric; v_total_after numeric;
begin
  if coalesce(length(btrim(_reason)), 0) < 5 then
    raise exception 'Give a reason for the correction (at least 5 characters)' using errcode = '22023';
  end if;
  if _quantity is null or _quantity <= 0 or _unit_price is null or _unit_price <= 0 then
    raise exception 'Quantity and rate must be greater than zero. To take the shift off the invoice, remove the line.' using errcode = '22023';
  end if;
  select * into li from public.invoice_line_items where id = _line_id for update;
  if not found then raise exception 'Line not found' using errcode = 'P0002'; end if;
  select * into inv from public.invoices where id = li.invoice_id for update;
  if inv.tenant_id is distinct from v_tenant or inv.deleted_at is not null then
    raise exception 'Line not found' using errcode = 'P0002';
  end if;
  if inv.source_type is distinct from 'participant_week' or inv.status <> 'draft' then
    raise exception 'Only a weekly invoice in draft can be corrected. Dispute it and use Revert to draft first.' using errcode = '22023';
  end if;
  v_before := round(li.quantity * li.unit_price, 2);
  v_total_before := inv.total;
  update public.invoice_line_items
     set quantity = round(_quantity, 4), unit_price = round(_unit_price, 2)
   where id = li.id;
  v_after := round(round(_quantity, 4) * round(_unit_price, 2), 2);
  select total into v_total_after from public.invoices where id = inv.id;

  insert into public.invoice_revisions
    (tenant_id, invoice_id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor)
  values
    (inv.tenant_id, inv.id, 'line_corrected', inv.revision, inv.invoice_number, inv.invoice_number, v_total_before, v_total_after,
     btrim(_reason),
     jsonb_build_object('line_id', li.id, 'shift_id', li.shift_id,
                        'quantity_before', li.quantity, 'quantity_after', round(_quantity, 4),
                        'unit_price_before', li.unit_price, 'unit_price_after', round(_unit_price, 2),
                        'line_total_before', v_before, 'line_total_after', v_after),
     auth.uid());
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, auth.uid(), 'weekly_invoice_line_corrected', 'invoice', inv.id,
          jsonb_build_object('line_id', li.id, 'shift_id', li.shift_id, 'reason', btrim(_reason),
                             'line_total_before', v_before, 'line_total_after', v_after));
  return jsonb_build_object('corrected', true, 'invoice_id', inv.id, 'line_id', li.id,
                            'line_total_before', v_before, 'line_total_after', v_after, 'invoice_total', v_total_after);
end $$;
revoke all on function public.correct_weekly_invoice_line(uuid, numeric, numeric, text) from public, anon;
grant execute on function public.correct_weekly_invoice_line(uuid, numeric, numeric, text) to authenticated, service_role;

-- Remove a shift line from a weekly DRAFT. The shift is released with reason 'removed_by_staff', so the
-- hourly sweeper does not put it back; staff can bill it again deliberately.
create or replace function public.remove_weekly_invoice_line(_line_id uuid, _reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_tenant uuid := public._weekly_invoice_staff_tenant();
  li record; inv record; v_total_after numeric;
begin
  if coalesce(length(btrim(_reason)), 0) < 5 then
    raise exception 'Give a reason for removing the line (at least 5 characters)' using errcode = '22023';
  end if;
  select * into li from public.invoice_line_items where id = _line_id for update;
  if not found then raise exception 'Line not found' using errcode = 'P0002'; end if;
  select * into inv from public.invoices where id = li.invoice_id for update;
  if inv.tenant_id is distinct from v_tenant or inv.deleted_at is not null then
    raise exception 'Line not found' using errcode = 'P0002';
  end if;
  if inv.source_type is distinct from 'participant_week' or inv.status <> 'draft' then
    raise exception 'Only a weekly invoice in draft can be corrected. Dispute it and use Revert to draft first.' using errcode = '22023';
  end if;
  if li.shift_id is not null then
    -- Keep the link row as history (released), detached from the line so it survives the line's delete.
    update public.invoice_shift_links
       set released_at = now(), released_reason = 'removed_by_staff', line_item_id = null
     where line_item_id = li.id and released_at is null;
  end if;
  delete from public.invoice_line_items where id = li.id;
  select total into v_total_after from public.invoices where id = inv.id;

  insert into public.invoice_revisions
    (tenant_id, invoice_id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor)
  values
    (inv.tenant_id, inv.id, 'line_removed', inv.revision, inv.invoice_number, inv.invoice_number, inv.total, v_total_after,
     btrim(_reason),
     jsonb_build_object('line_id', li.id, 'shift_id', li.shift_id, 'description', li.description,
                        'quantity', li.quantity, 'unit_price', li.unit_price,
                        'line_total', round(li.quantity * li.unit_price, 2)),
     auth.uid());
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, auth.uid(), 'weekly_invoice_line_removed', 'invoice', inv.id,
          jsonb_build_object('line_id', li.id, 'shift_id', li.shift_id, 'reason', btrim(_reason)));
  return jsonb_build_object('removed', true, 'invoice_id', inv.id, 'line_id', li.id, 'invoice_total', v_total_after);
end $$;
revoke all on function public.remove_weekly_invoice_line(uuid, text) from public, anon;
grant execute on function public.remove_weekly_invoice_line(uuid, text) to authenticated, service_role;

-- Re-issue a corrected weekly invoice as <base>-NN, and bring NDIS draft claims and the plan-manager
-- review into line with it.
create or replace function public.reissue_weekly_invoice(_invoice_id uuid, _reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_tenant uuid := public._weekly_invoice_staff_tenant();
  inv record; l record; c record;
  v_route text; v_rev int; v_number text; v_total numeric; v_lines int; v_today date; v_prev_total numeric;
  v_claims_created int := 0; v_claims_updated int := 0; v_claims_removed int := 0; v_claim_errors int := 0;
  v_mismatch jsonb := '[]'::jsonb; v_pm uuid; v_pm_status text; v_pm_error text; v_warnings text[] := '{}';
begin
  if coalesce(length(btrim(_reason)), 0) < 5 then
    raise exception 'Say how the dispute was resolved (at least 5 characters)' using errcode = '22023';
  end if;
  select * into inv from public.invoices where id = _invoice_id for update;
  if not found or inv.tenant_id is distinct from v_tenant or inv.deleted_at is not null then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  if inv.source_type is distinct from 'participant_week' or inv.status <> 'draft' or inv.reopened_at is null then
    raise exception 'Only a disputed weekly invoice that was reverted to draft can be re-issued' using errcode = '22023';
  end if;

  select count(*), coalesce(round(sum(li.subtotal), 2), 0) into v_lines, v_total
    from public.invoice_line_items li where li.invoice_id = inv.id;
  if v_lines = 0 or v_total <= 0 then
    raise exception 'This invoice has no billable lines left. Cancel or delete it instead of re-issuing it.' using errcode = '22023';
  end if;

  -- The total the participant/payer last saw: the one recorded when it was reverted to draft.
  select r.total_before into v_prev_total from public.invoice_revisions r
   where r.invoice_id = inv.id and r.event = 'reopened' order by r.created_at desc limit 1;

  v_rev := inv.revision + 1;
  v_number := coalesce(inv.base_invoice_number, inv.invoice_number) || '-' || lpad(v_rev::text, 2, '0');
  v_today := (now() at time zone public.tenant_tz(inv.tenant_id))::date;
  select cc.claim_route into v_route from public.classification_configs cc where cc.key = inv.billing_config_key;

  perform set_config('protectorcare.weekly_invoice_issue', inv.id::text, true);
  update public.invoices
     set invoice_number = v_number, status = 'approved', revision = v_rev,
         base_invoice_number = coalesce(base_invoice_number, invoice_number),
         subtotal = v_total, tax_amount = 0, total = v_total,
         issued_date = v_today, due_date = v_today + 14,
         approved_at = now(), approved_by = auth.uid(),
         is_locked = true, locked_at = now(),
         reopened_at = null, reopened_by = null, reopen_reason = null,
         updated_at = now()
   where id = inv.id;
  perform set_config('protectorcare.weekly_invoice_issue', '', true);

  -- NDIS: draft claims follow the corrected lines; submitted/paid claims are never touched.
  if v_route = 'ndia_proda' then
    for l in
      select li.id, li.shift_id, li.support_item_number, li.quantity, li.unit_price, li.subtotal,
             li.service_date, li.unit, li.gst_treatment, cs.client_id, cs.employee_id, cl.name as client_name
        from public.invoice_line_items li
        join public.client_shifts cs on cs.id = li.shift_id
        join public.clients cl on cl.id = cs.client_id
       where li.invoice_id = inv.id and li.shift_id is not null and li.support_item_number is not null
       order by li.sort_order
    loop
      select cl2.* into c from public.ndis_claims cl2
       where cl2.tenant_id = inv.tenant_id and cl2.shift_id = l.shift_id
       order by cl2.created_at desc limit 1;
      if found then
        if coalesce(c.status, 'draft') = 'draft' and c.claim_reference is null and c.submitted_at is null
           and c.payment_status is null then
          begin
            update public.ndis_claims
               set invoice_id = inv.id, support_item_number = l.support_item_number,
                   quantity = l.quantity, unit_price = l.unit_price, total = round(l.subtotal, 2),
                   hours = case when coalesce(l.unit, 'H') in ('H', 'Hour') then l.quantity end,
                   notes = concat_ws(e'\n', c.notes, format('Updated from re-issued invoice %s', v_number)),
                   updated_at = now()
             where id = c.id;
            v_claims_updated := v_claims_updated + 1;
          exception when others then
            v_claim_errors := v_claim_errors + 1;
            perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
              'claim_draft_failed', 'medium', 'Invoice re-issued but its NDIS draft claim could not be updated',
              format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
          end;
        elsif c.quantity is distinct from l.quantity or c.unit_price is distinct from l.unit_price
              or c.total is distinct from round(l.subtotal, 2) then
          v_mismatch := v_mismatch || jsonb_build_object('claim_id', c.id, 'shift_id', l.shift_id, 'status', c.status,
            'claim_reference', c.claim_reference, 'claim_total', c.total, 'line_total', round(l.subtotal, 2));
        end if;
        continue;
      end if;
      begin
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code,
           status, invoice_id, shift_id, notes, engagement_classification_id)
        values
          (inv.tenant_id, l.client_id, l.support_item_number, l.quantity, l.unit_price, round(l.subtotal, 2),
           l.service_date, l.service_date, l.service_date,
           case when coalesce(l.unit, 'H') in ('H', 'Hour') then l.quantity end,
           case l.gst_treatment::text when 'taxable' then 'P1' when 'out_of_scope' then 'P5' else 'P2' end,
           'draft', inv.id, l.shift_id,
           format('Auto-generated from re-issued weekly invoice %s (service %s)', v_number, l.service_date),
           inv.engagement_classification_id);
        v_claims_created := v_claims_created + 1;
      exception when others then
        v_claim_errors := v_claim_errors + 1;
        perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
          'claim_draft_failed', 'medium', 'Invoice re-issued but NDIS claim was refused',
          format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
      end;
    end loop;

    -- Claims on this invoice whose shift is no longer billed on it.
    for c in
      select cl3.* from public.ndis_claims cl3
       where cl3.invoice_id = inv.id
         and not exists (select 1 from public.invoice_line_items li
                          where li.invoice_id = inv.id and li.shift_id = cl3.shift_id)
    loop
      if coalesce(c.status, 'draft') = 'draft' and c.claim_reference is null and c.submitted_at is null
         and c.payment_status is null then
        delete from public.ndis_claims where id = c.id;
        v_claims_removed := v_claims_removed + 1;
      else
        v_mismatch := v_mismatch || jsonb_build_object('claim_id', c.id, 'shift_id', c.shift_id, 'status', c.status,
          'claim_reference', c.claim_reference, 'claim_total', c.total, 'line_total', 0);
      end if;
    end loop;
  end if;

  if jsonb_array_length(v_mismatch) > 0 then
    v_warnings := v_warnings || format('%s NDIS claim(s) were already submitted or paid and were NOT changed; they no longer match %s. Adjust or cancel them with the NDIA.',
                                       jsonb_array_length(v_mismatch), v_number);
  end if;

  -- Plan manager: the review follows the re-issued invoice.
  if v_route = 'plan_manager_invoice' then
    begin
      select pr.id, pr.decision into v_pm, v_pm_status from public.pm_invoice_reviews pr where pr.invoice_id = inv.id;
      if v_pm is not null then
        update public.pm_invoice_reviews
           set decision = 'pending', reviewer_id = null, decided_at = null,
               reasoning = concat_ws(e'\n', reasoning,
                 format('Re-issued as %s (previous decision: %s): %s', v_number, v_pm_status, btrim(_reason)))
         where id = v_pm;
        perform public._notify_entity_members(pr.entity_id, 'Re-issued invoice to review',
                  format('Invoice %s replaces %s and is waiting for your decision.', v_number, inv.invoice_number),
                  'info', '/entity?s=claims', true)
          from public.pm_invoice_reviews pr where pr.id = v_pm and pr.entity_id is not null;
      else
        v_pm := public.ensure_pm_invoice_review(inv.id);
        if v_pm is null then v_pm_error := 'no active plan-manager engagement for this participant'; end if;
      end if;
    exception when others then
      v_pm_error := sqlerrm;
    end;
    if v_pm_error is not null then
      v_warnings := v_warnings || format('Not queued for plan-manager review: %s', v_pm_error);
    end if;
  end if;

  if inv.external_id is not null then
    v_warnings := v_warnings || format('This invoice was already sent to %s as %s. The accounting system still holds that version; update or credit it there.',
                                       coalesce(inv.external_provider, 'the accounting system'), inv.invoice_number);
  end if;

  insert into public.invoice_revisions
    (tenant_id, invoice_id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor)
  values
    (inv.tenant_id, inv.id, 'reissued', v_rev, inv.invoice_number, v_number, coalesce(v_prev_total, inv.total), v_total,
     btrim(_reason),
     jsonb_build_object('lines', v_lines, 'claim_route', v_route,
                        'ndis_claims_updated', v_claims_updated, 'ndis_claims_created', v_claims_created,
                        'ndis_claims_removed', v_claims_removed, 'ndis_claim_errors', v_claim_errors,
                        'claims_not_changed', v_mismatch, 'pm_review_id', v_pm, 'pm_review_error', v_pm_error,
                        'warnings', to_jsonb(v_warnings)),
     auth.uid());
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, auth.uid(), 'weekly_invoice_reissued', 'invoice', inv.id,
          jsonb_build_object('number_before', inv.invoice_number, 'number_after', v_number, 'revision', v_rev,
                             'total_before', coalesce(v_prev_total, inv.total), 'total_after', v_total,
                             'reason', btrim(_reason), 'warnings', to_jsonb(v_warnings)));
  if array_length(v_warnings, 1) > 0 then
    perform public._notify_tenant_managers(inv.tenant_id, format('Re-issued invoice %s needs attention', v_number),
      array_to_string(v_warnings, ' '), 'warning', '/finance');
  end if;

  return jsonb_build_object('reissued', true, 'invoice_id', inv.id, 'invoice_number', v_number,
    'number_before', inv.invoice_number, 'revision', v_rev,
    'total_before', coalesce(v_prev_total, inv.total), 'total', v_total, 'lines', v_lines, 'claim_route', v_route,
    'ndis_claims_updated', v_claims_updated, 'ndis_claims_created', v_claims_created,
    'ndis_claims_removed', v_claims_removed, 'ndis_claim_errors', v_claim_errors,
    'claims_not_changed', v_mismatch, 'pm_review_id', v_pm, 'pm_review_error', v_pm_error,
    'warnings', to_jsonb(v_warnings));
end $$;
revoke all on function public.reissue_weekly_invoice(uuid, text) from public, anon;
grant execute on function public.reissue_weekly_invoice(uuid, text) to authenticated, service_role;

select public._attach_auditor_write_block();
