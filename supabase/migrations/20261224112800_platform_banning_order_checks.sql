-- C18: from 1 January 2027 the platform must check, and display, whether a banning order is in force against each
-- person providing supports through it, under three Acts; and a worker with a banning order in force is not offered
-- or rostered.
--
-- Source (read 24 December 2026): NDIS (Provider Registration and Practice Standards) Rules 2018, compilation of
-- 1 July 2026 (F2018L00631), s 13D(5)-(6): the platform provider must check, and display on the platform, for each
-- person who represents via the platform that they can provide supports and each person they employ or engage,
-- whether a banning order is in force against them under (a) the NDIS Act 2013, (b) the Aged Care Act 2024, and
-- (c) the Aged Care Quality and Safety Commission Act 2018 as in force before the Aged Care Act 2024 commenced;
-- s 32(5): from 1 January 2027.
-- Where to check:
--   * NDIS Act: the NDIS Commission's compliance and enforcement actions (NDIS Provider Register Part 2), as for the
--     register checks of 20261223191700 (https://www.ndiscommission.gov.au/about-us/compliance-and-enforcement/compliance-actions).
--   * Aged Care Act 2024: the Aged Care Quality and Safety Commissioner's Register of banning orders, which lists
--     current and former orders (https://www.agedcarequality.gov.au/providers/compliance-enforcement/banning-orders,
--     read 24 December 2026; the register itself is a PDF and a CSV there).
--   * ACQSC Act 2018: orders made before the 2024 Act commenced. The Commission's page does not say whether they are on
--     the same register; recorded as a separate result so staff record what they searched (an owner question).
--
-- WHAT.
--   register_checks gains register (which of the three) and banning_order_in_force (when a banning order was found:
--     is it in force). Existing rows are NDIS Act checks. A found banning order is taken as in force unless staff
--     record otherwise. Checks of the two aged care Acts record only banning orders.
--   record_register_check takes the register and banning_order_in_force; a check that records a banning order in
--     force withdraws the worker's pending shift offers at once.
--   _register_checks_current: the latest uncorrected check per worker or provider and register (reminders per register).
--   _banning_order_gap(worker, day): the reason when, for any register, the latest check on or before the day records
--     a banning order in force ("today" is the organisation's day); worker_compliance_gap puts it first, so rostering,
--     the client portal's re-offer, roster suggestions, swaps, mobile check-in, readiness, alerts and the roster flags
--     all refuse or show it. Shifts rostered before the order cannot be started (shift_start_banning_order) or checked
--     in to (attendance_banning_order); the office is told how many are rostered, to reassign them.
--   shift_offers: no pending offer to such a worker (guard), and broadcast_shift_offer skips them ('held_back_banned').
--   worker_banning_order_checks(shift): the three results for display (status and dates only), to office staff and
--     to the participant, family and coordinator of the visit (section 6).
-- A banning order in force blocks every support, NDIS or aged care: an owner question (an order may be restricted to
-- some activities or services).

-- ── 1. the register and the in-force flag ─────────────────────────────────────────────────────────────────────────
alter table public.register_checks add column if not exists register text not null default 'ndis_act';
alter table public.register_checks add column if not exists banning_order_in_force boolean;
-- Rows written before this migration: a found banning order was, as far as anyone recorded, in force. Filled before the
-- constraints below check every row; the append-only trigger is set aside for this one backfill (in the migration's
-- own transaction, which holds the table's lock).
alter table public.register_checks disable trigger rc_append_only;
update public.register_checks set banning_order_in_force = true
 where 'banning_order' = any(action_types) and banning_order_in_force is null;
alter table public.register_checks enable trigger rc_append_only;
alter table public.register_checks drop constraint if exists rc_register;
alter table public.register_checks add constraint rc_register
  check (register in ('ndis_act', 'aged_care_act_2024', 'acqsc_act_2018'));
-- The aged care registers list banning orders only; infringement notices are an NDIS Commission list.
alter table public.register_checks drop constraint if exists rc_register_shape;
alter table public.register_checks add constraint rc_register_shape check (
  register = 'ndis_act'
  or (action_types <@ array['banning_order']::text[] and not infringements_checked));
-- In force is said exactly when a banning order was found.
alter table public.register_checks drop constraint if exists rc_in_force_shape;
alter table public.register_checks add constraint rc_in_force_shape check (
  (banning_order_in_force is not null) = ('banning_order' = any(action_types)));

-- The append-only guard (20261223191700), now covering the two new columns.
create or replace function public.tg_rc_append_only() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  if tg_op = 'DELETE' then
    -- A demo check goes with its demo worker ("Clear demo data"), and an organisation's own removal reaches a row only
    -- once the organisation is gone. Anything else, a real worker's hard delete included, is refused.
    if old.is_demo_data or not exists (select 1 from public.tenants t where t.id = old.tenant_id) then return old; end if;
    raise exception 'register_checks is append-only: a worker with register checks cannot be deleted (archive them instead), and a check is corrected by a new one that supersedes it';
  end if;
  -- The supersedes foreign key's ON DELETE SET NULL may clear the link once that row is gone; nothing else moves.
  if new.id is not distinct from old.id and new.tenant_id is not distinct from old.tenant_id
     and new.subject_kind is not distinct from old.subject_kind and new.employee_id is not distinct from old.employee_id
     and new.business_entity_id is not distinct from old.business_entity_id
     and new.searched_name is not distinct from old.searched_name and new.checked_on is not distinct from old.checked_on
     and new.result is not distinct from old.result and new.action_types is not distinct from old.action_types
     and new.infringements_checked is not distinct from old.infringements_checked
     and new.details is not distinct from old.details and new.next_check_due is not distinct from old.next_check_due
     and new.recorded_by is not distinct from old.recorded_by and new.recorded_at is not distinct from old.recorded_at
     and new.is_demo_data is not distinct from old.is_demo_data
     and new.register is not distinct from old.register
     and new.banning_order_in_force is not distinct from old.banning_order_in_force
     and (new.supersedes is not distinct from old.supersedes
          or (new.supersedes is null and not exists (select 1 from public.register_checks r where r.id = old.supersedes))) then
    return new;
  end if;
  raise exception 'register_checks is append-only: record a correction that supersedes this check';
end; $$;
revoke all on function public.tg_rc_append_only() from public, anon, authenticated;

create index if not exists register_checks_worker_register_idx
  on public.register_checks (employee_id, register, checked_on desc) where employee_id is not null;

-- ── 2. the write path ─────────────────────────────────────────────────────────────────────────────────────────────
drop function if exists public.record_register_check(text, uuid, text, date, text, date, text[], boolean, text, uuid);
create or replace function public.record_register_check(
  _subject_kind           text,
  _subject_id             uuid,
  _searched_name          text,
  _checked_on             date,
  _result                 text,
  _next_check_due         date,
  _action_types           text[] default '{}'::text[],
  _infringements_checked  boolean default false,
  _details                text default null,
  _supersedes             uuid default null,
  _register               text default 'ndis_act',
  _banning_order_in_force boolean default null
) returns uuid
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_name text; v_today date; v_id uuid; s record; v_types text[];
  v_demo boolean := false; v_self uuid; v_prev_result text; v_prev_next date; v_in_force boolean;
  v_gap_before text; v_gap_after text; v_upcoming int := 0;
  v_register text := coalesce(_register, 'ndis_act');
  v_searched text := regexp_replace(btrim(coalesce(_searched_name, '')), '\s+', ' ', 'g');
  v_label text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised: office staff record register checks' using errcode = '42501';
  end if;
  if v_register not in ('ndis_act', 'aged_care_act_2024', 'acqsc_act_2018') then
    raise exception 'unknown register' using errcode = '22023';
  end if;
  v_label := public._register_label(v_register);
  if _subject_kind = 'worker' then
    select e.tenant_id, e.full_name, coalesce(e.is_demo_data, false), e.user_id into v_tenant, v_name, v_demo, v_self
      from public.employees e where e.id = _subject_id and e.deleted_at is null;
  elsif _subject_kind = 'provider' then
    select b.tenant_id, coalesce(nullif(btrim(b.trading_name), ''), b.legal_name) into v_tenant, v_name
      from public.business_entities b where b.id = _subject_id;
  else
    raise exception 'a check is of a worker or a provider' using errcode = '22023';
  end if;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not found in your organisation' using errcode = '42704';
  end if;
  -- Nobody checks themselves.
  if v_self is not distinct from v_uid then
    raise exception 'another staff member must check you against the register' using errcode = '42501';
  end if;

  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;
  if _checked_on is null or _checked_on > v_today or _checked_on < date '2018-07-01' then
    raise exception 'the date of the check must be today or earlier, and not before the register began (July 2018)' using errcode = '22023';
  end if;
  -- A check entered late (from paper) may already be due again: the reminder then goes out at once.
  if _next_check_due is null or _next_check_due <= _checked_on or _next_check_due > _checked_on + 366 then
    raise exception 'the next check must be after the check, and within a year of it' using errcode = '22023';
  end if;
  if _result is null or _result not in ('no_record', 'record_found') then
    raise exception 'the result is no_record or record_found' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(coalesce(_action_types, '{}'::text[])) t
              where t is null or t not in ('banning_order', 'compliance_notice', 'enforceable_undertaking',
                                           'suspension_or_revocation', 'infringement_notice')) then
    raise exception 'unknown action type' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct t order by t), '{}'::text[]) into v_types from unnest(coalesce(_action_types, '{}'::text[])) t;
  if v_register <> 'ndis_act' and (v_types <> '{}'::text[] and v_types <> array['banning_order']::text[]
                                   or coalesce(_infringements_checked, false)) then
    raise exception 'the aged care Register of banning orders lists banning orders only' using errcode = '22023';
  end if;
  -- A found banning order is in force unless staff record otherwise; nothing else says in force.
  v_in_force := case when 'banning_order' = any(v_types) then coalesce(_banning_order_in_force, true) end;
  if _banning_order_in_force is not null and not ('banning_order' = any(v_types)) then
    raise exception 'say whether a banning order is in force only when one was found' using errcode = '22023';
  end if;

  if _supersedes is not null then
    select r.id, r.tenant_id, r.employee_id, r.business_entity_id, r.result, r.next_check_due, r.register into s
      from public.register_checks r where r.id = _supersedes;
    if s.id is null or s.tenant_id is distinct from v_tenant
       or (case when _subject_kind = 'worker' then s.employee_id else s.business_entity_id end) is distinct from _subject_id then
      raise exception 'the check being corrected is not of this worker or provider' using errcode = '22023';
    end if;
    if s.register is distinct from v_register then
      raise exception 'a correction is of a check against the same register' using errcode = '22023';
    end if;
    if exists (select 1 from public.register_checks r where r.supersedes = _supersedes) then
      raise exception 'that check has already been corrected' using errcode = '22023';
    end if;
    v_prev_result := s.result; v_prev_next := s.next_check_due;
  end if;

  -- Whether the worker is blocked today, before and after this check (a backdated check may change nothing).
  if _subject_kind = 'worker' then v_gap_before := public._banning_order_gap(_subject_id, v_today); end if;

  insert into public.register_checks (tenant_id, subject_kind, employee_id, business_entity_id, searched_name, checked_on,
                                      result, action_types, infringements_checked, details, next_check_due, supersedes, recorded_by,
                                      is_demo_data, register, banning_order_in_force)
  values (v_tenant, _subject_kind, case when _subject_kind = 'worker' then _subject_id end,
          case when _subject_kind = 'provider' then _subject_id end, v_searched, _checked_on, _result, v_types,
          coalesce(_infringements_checked, false), nullif(btrim(_details), ''), _next_check_due, _supersedes, v_uid, v_demo,
          v_register, v_in_force)
  returning id into v_id;

  -- A correction that keeps the next date was already reminded if the check it replaces was.
  if _supersedes is not null and v_prev_next = _next_check_due
     and exists (select 1 from public.register_check_reminders m where m.check_id = _supersedes) then
    insert into public.register_check_reminders (check_id, tenant_id) values (v_id, v_tenant) on conflict do nothing;
  end if;

  if _subject_kind = 'worker' then v_gap_after := public._banning_order_gap(_subject_id, v_today); end if;

  if v_gap_before is null and v_gap_after is not null then
    -- Blocked from now: pending offers are withdrawn (the offer guard refuses new ones), and the office is told how
    -- many shifts are already rostered to them, to reassign (they cannot be started or checked in to).
    update public.shift_offers set status = 'expired', responded_at = now()
     where offered_to_employee_id = _subject_id and status = 'pending';
    select count(*) into v_upcoming from public.client_shifts cs
     where cs.employee_id = _subject_id and cs.shift_date >= v_today and coalesce(cs.status, '') not in ('cancelled', 'completed');
    perform public._mportal_notify_managers(v_tenant,
      v_label || ': a banning order is in force against ' || coalesce(v_name, v_searched),
      'A check on ' || to_char(_checked_on, 'DD Mon YYYY') || ' against the ' || v_label || ' found a banning order in '
        || 'force. They cannot be offered, rostered, start a shift or check in.'
        || case when v_upcoming > 0 then ' ' || v_upcoming || ' upcoming shift' || case when v_upcoming = 1 then ' is' else 's are' end
                || ' rostered to them: reassign ' || case when v_upcoming = 1 then 'it' else 'them' end || '.' else '' end,
      'warning', '/client-management?tab=doc_compliance');
  elsif v_gap_before is not null and v_gap_after is null then
    perform public._mportal_notify_managers(v_tenant,
      v_label || ': no banning order now recorded as in force for ' || coalesce(v_name, v_searched),
      'A check on ' || to_char(_checked_on, 'DD Mon YYYY') || ' against the ' || v_label || ' no longer records a banning '
        || 'order in force, so they can be offered and rostered again. Make sure that is right.',
      'warning', '/client-management?tab=doc_compliance');
  elsif _result = 'record_found' and v_prev_result is distinct from 'record_found' then
    -- Tell the managers when a record is found, but not again for a correction of a check that had already found one.
    perform public._mportal_notify_managers(v_tenant,
      v_label || ': a record was found for ' || coalesce(v_name, v_searched),
      'A check on ' || to_char(_checked_on, 'DD Mon YYYY') || ' against the ' || v_label || ' found an entry. '
        || 'Review it before they work with participants.',
      'warning', '/client-management?tab=doc_compliance');
  end if;
  return v_id;
end; $$;
revoke all on function public.record_register_check(text, uuid, text, date, text, date, text[], boolean, text, uuid, text, boolean) from public, anon;
grant execute on function public.record_register_check(text, uuid, text, date, text, date, text[], boolean, text, uuid, text, boolean) to authenticated;
comment on function public.record_register_check(text, uuid, text, date, text, date, text[], boolean, text, uuid, text, boolean) is
  'Office staff record a dated manual check of a worker or provider of their organisation against one register: the '
  'NDIS Commission compliance and enforcement actions (ndis_act), or the aged care Register of banning orders under the '
  'Aged Care Act 2024 or the ACQSC Act 2018; and the next check date. Append-only; _supersedes corrects one earlier '
  'check of the same worker or provider and register, once.';

-- The register's name in messages.
create or replace function public._register_label(_register text)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case _register
    when 'ndis_act' then 'NDIS Commission register'
    when 'aged_care_act_2024' then 'Aged care Register of banning orders (Aged Care Act 2024)'
    when 'acqsc_act_2018' then 'Aged care banning orders under the ACQSC Act 2018'
  end;
$$;
revoke all on function public._register_label(text) from public, anon;
grant execute on function public._register_label(text) to authenticated, service_role;

-- ── 3. current checks and reminders, per register ─────────────────────────────────────────────────────────────────
create or replace function public._register_checks_current()
returns setof public.register_checks
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select distinct on (r.subject_kind, coalesce(r.employee_id, r.business_entity_id), r.register) r.*
    from public.register_checks r
   where not exists (select 1 from public.register_checks s where s.supersedes = r.id)
   order by r.subject_kind, coalesce(r.employee_id, r.business_entity_id), r.register, r.checked_on desc, r.recorded_at desc;
$$;
revoke all on function public._register_checks_current() from public, anon, authenticated;

create or replace function public.remind_register_rechecks()
returns integer
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r record; n int := 0;
begin
  for r in
    select c.id, c.tenant_id, c.searched_name, c.next_check_due, c.subject_kind, c.register,
           coalesce(e.full_name, coalesce(nullif(btrim(b.trading_name), ''), b.legal_name), c.searched_name) as who
      from public._register_checks_current() c
      left join public.employees e on e.id = c.employee_id
      left join public.business_entities b on b.id = c.business_entity_id
     where c.next_check_due <= (now() at time zone public.tenant_tz(c.tenant_id))::date + 7
       -- a worker who has left, or a provider no longer engaged, is not rechecked
       and (c.employee_id is null or (e.deleted_at is null and e.is_active is true))
       and (c.business_entity_id is null or b.status not in ('exited', 'declined', 'removed'))
       and not exists (select 1 from public.register_check_reminders m where m.check_id = c.id)
  loop
    insert into public.register_check_reminders (check_id, tenant_id) values (r.id, r.tenant_id) on conflict do nothing;
    if found then
      perform public._mportal_notify_managers(r.tenant_id,
        public._register_label(r.register) || ' recheck due: ' || r.who,
        'The next check of ' || r.who || ' against the ' || public._register_label(r.register) || ' is due '
          || to_char(r.next_check_due, 'DD Mon YYYY') || '.',
        'info', '/client-management?tab=doc_compliance');
      n := n + 1;
    end if;
  end loop;
  return n;
end; $$;
revoke all on function public.remind_register_rechecks() from public, anon, authenticated;
grant execute on function public.remind_register_rechecks() to service_role;

-- ── 4. a banning order in force blocks the worker ─────────────────────────────────────────────────────────────────
-- The reason when, for any of the three registers, the latest uncorrected check of the worker made on or before the
-- day records a banning order in force. A day of today or later (callers pass current_date, which is UTC) is judged
-- as at least today in the organisation's time zone, so a check recorded this morning counts at once.
create or replace function public._banning_order_gap(_employee uuid, _on date default null)
returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  with d as (
    select case when _on is null or _on >= current_date
                then greatest(coalesce(_on, current_date), (now() at time zone public.tenant_tz(e.tenant_id))::date)
                else _on end as day
      from public.employees e where e.id = _employee),
  latest as (
    select distinct on (r.register) r.register, r.checked_on, r.banning_order_in_force
      from public.register_checks r, d
     where r.employee_id = _employee and r.checked_on <= d.day
       and not exists (select 1 from public.register_checks x where x.supersedes = r.id)
     order by r.register, r.checked_on desc, r.recorded_at desc)
  select 'a banning order is in force against the worker (' || public._register_label(l.register) || ', checked '
         || to_char(l.checked_on, 'DD Mon YYYY') || ')'
    from latest l
   where l.banning_order_in_force is true
   order by l.checked_on desc
   limit 1;
$$;
revoke all on function public._banning_order_gap(uuid, date) from public, anon, authenticated;
grant execute on function public._banning_order_gap(uuid, date) to service_role;

-- worker_compliance_gap: the 20260907120000 body, with the banning order first.
create or replace function public.worker_compliance_gap(_employee uuid, _on date default current_date)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(public._banning_order_gap(_employee, _on), case
    -- A blocking STATE bites immediately — a mid-term suspension must never
    -- wait for a recorded expiry date to pass.
    when exists (
      select 1 from public.screening_records s
       where s.employee_id = _employee
         and (s.state in ('interim_bar', 'suspended', 'excluded', 'expired')
              or (s.state = 'cleared' and s.expiry_date is not null and s.expiry_date < _on))
    ) then 'the worker''s NDIS screening clearance is barred, suspended, excluded or expired'
    when exists (
      select 1 from public.document_compliance d
       where d.employee_id = _employee
         and d.blocks_shifts = true
         and (d.status is null
              or d.status not in ('valid', 'verified', 'approved')
              or (d.expiry_date is not null and d.expiry_date < _on))
    ) then 'a required screening/compliance document is missing, invalid or expired'
    -- Presence becomes mandatory per tenant, when the tenant is ready.
    when exists (
      select 1 from public.employees e
       join public.tenant_settings ts on ts.tenant_id = e.tenant_id
       where e.id = _employee
         and coalesce(ts.settings->>'screening_record_required', '') in ('true', 'on', '1')
         and not exists (select 1 from public.screening_records s2 where s2.employee_id = _employee)
    ) then 'no verified NDIS worker-screening record on file (this organisation requires one before rostering)'
  end);
$$;

-- ── 5. offers ─────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.tg_shift_offers_banning_order()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_reason text; v_day date;
begin
  if new.status is distinct from 'pending' then return new; end if;
  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;
  v_reason := public._banning_order_gap(new.offered_to_employee_id, coalesce(v_day, current_date));
  if v_reason is not null then
    raise exception 'Cannot offer this shift: % (no role may override)', v_reason using errcode = '23514';
  end if;
  return new;
end; $$;
revoke all on function public.tg_shift_offers_banning_order() from public, anon, authenticated;
drop trigger if exists shift_offers_banning_order on public.shift_offers;
create trigger shift_offers_banning_order
  before insert or update of status on public.shift_offers
  for each row execute function public.tg_shift_offers_banning_order();

-- Shifts already rostered when the order was recorded: they cannot be started, or recorded as delivered without being
-- started, by that worker; nor can a shift be written as started or delivered for them, or handed to them once it is.
create or replace function public.tg_shift_start_banning_order()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_reason text;
begin
  if new.employee_id is null then return new; end if;
  if coalesce(new.status, '') in ('in_progress', 'completed')
     and (tg_op = 'INSERT'
          or new.employee_id is distinct from old.employee_id
          or (new.status = 'in_progress' and old.status is distinct from 'in_progress')
          or (new.status = 'completed' and coalesce(old.status, '') not in ('in_progress', 'completed'))) then
    v_reason := public._banning_order_gap(new.employee_id, coalesce(new.shift_date, current_date));
    if v_reason is not null then
      raise exception 'Cannot start this shift: % (no role may override)', v_reason using errcode = '23514';
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.tg_shift_start_banning_order() from public, anon, authenticated;
drop trigger if exists shift_start_banning_order on public.client_shifts;
create trigger shift_start_banning_order
  before insert or update of status, employee_id on public.client_shifts
  for each row execute function public.tg_shift_start_banning_order();

-- client_attendance: web and office check-ins insert here directly. The day is the shift's, or the check-in's in the
-- organisation's time zone; also when a row is given another worker or shift.
create or replace function public.tg_attendance_banning_order()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_day date; v_reason text;
begin
  if new.employee_id is null then return new; end if;
  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;
  v_day := coalesce(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);
  v_reason := public._banning_order_gap(new.employee_id, v_day);
  if v_reason is not null then
    raise exception 'Cannot check in: % (no role may override)', v_reason using errcode = '23514';
  end if;
  return new;
end; $$;
revoke all on function public.tg_attendance_banning_order() from public, anon, authenticated;
drop trigger if exists attendance_banning_order on public.client_attendance;
create trigger attendance_banning_order
  before insert or update of employee_id, shift_id on public.client_attendance
  for each row execute function public.tg_attendance_banning_order();

-- broadcast_shift_offer (its live body: 20261029130000, with 20261223235300's own in-place patch): skip such a worker and say how many ('held_back_banned'). Patched in place on
-- the live definition, normalised to LF first (production stores many functions with CRLF); each replacement must
-- apply exactly as often as stated.
do $$
declare r record; d text; n int;
begin
  for r in
    select * from (values
      (1, 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
          'v_expires timestamptz;',
          'v_expires timestamptz; v_banned int := 0;', 1),
      (2, 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
          E'    continue when not exists (select 1 from public.employees emp where emp.id = e and emp.tenant_id = v_tenant);\n',
          E'    continue when not exists (select 1 from public.employees emp where emp.id = e and emp.tenant_id = v_tenant);\n'
          || E'    -- a banning order in force (20261224112800): not offered\n'
          || E'    if public._banning_order_gap(e, s.shift_date) is not null then v_banned := v_banned + 1; continue; end if;\n', 1),
      (3, 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
          'jsonb_build_object(''offered'', v_n, ',
          'jsonb_build_object(''held_back_banned'', v_banned, ''offered'', v_n, ', 2)
    ) as t(ord, sig, old, new, want)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if n <> r.want then
      raise exception 'C18: patch % of % expected % match(es), found %', r.ord, r.sig, r.want, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- ── 6. display ────────────────────────────────────────────────────────────────────────────────────────────────────
-- s 13D(5)-(6): the result for each Act is shown where a participant, their family or their coordinator sees the
-- worker on a visit, and to office staff. Only the status and the dates are shown, never the check's details.
-- The worker is the one rostered on the shift, or, while it is being offered, the one it is offered to.
create or replace function public.worker_banning_order_checks(_shift uuid)
returns table (register text, label text, status text, checked_on date, next_check_due date)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); s record; v record; v_ok boolean := false; v_emp uuid; v_today date;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id into s from public.client_shifts cs where cs.id = _shift;
  if s.id is null then raise exception 'not found' using errcode = '42704'; end if;
  if public.is_tenant_staff(v_uid) and not public.current_user_is_auditor()
     and public.get_user_tenant_id(v_uid) is not distinct from s.tenant_id then
    v_ok := true;
  else
    select * into v from public._mportal_viewer();
    if v.vrole in ('participant', 'family') and v.vclient is not distinct from s.client_id then
      v_ok := true;
    elsif v.vrole = 'coordinator' and v.vtenant is not distinct from s.tenant_id
          and exists (select 1 from public.coordinator_assignments ca
                       where ca.user_id = v_uid and ca.client_id = s.client_id and ca.is_active) then
      v_ok := true;
    end if;
  end if;
  if not v_ok then raise exception 'not authorised' using errcode = '42501'; end if;
  v_emp := coalesce(s.employee_id,
                    (select o.offered_to_employee_id from public.shift_offers o
                      where o.shift_id = s.id and o.status = 'pending' order by o.offered_at desc limit 1));
  if v_emp is null then return; end if;
  v_today := (now() at time zone public.tenant_tz(s.tenant_id))::date;
  return query
    select r.reg, public._register_label(r.reg),
           case when c.id is null then 'not_checked'
                when c.banning_order_in_force then 'in_force'
                when c.next_check_due < v_today then 'check_overdue'
                else 'no_order_in_force' end,
           c.checked_on, c.next_check_due
      from unnest(array['ndis_act', 'aged_care_act_2024', 'acqsc_act_2018']) with ordinality as r(reg, ord)
      left join lateral (
        select x.id, x.checked_on, x.next_check_due, x.banning_order_in_force
          from public.register_checks x
         where x.employee_id = v_emp and x.register = r.reg
           and not exists (select 1 from public.register_checks y where y.supersedes = x.id)
         order by x.checked_on desc, x.recorded_at desc
         limit 1) c on true
     order by r.ord;
end; $$;
revoke all on function public.worker_banning_order_checks(uuid) from public, anon;
grant execute on function public.worker_banning_order_checks(uuid) to authenticated;
comment on function public.worker_banning_order_checks(uuid) is
  'Whether a banning order is in force against the worker on a shift, under each of the NDIS Act, the Aged Care Act '
  '2024 and the ACQSC Act 2018 (status and dates only). Office staff of the organisation, the participant or family '
  'of the shift''s client, and a coordinator assigned to the client.';
