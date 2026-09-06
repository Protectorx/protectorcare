-- Phase C1 — the worker screening/compliance gate becomes a DATABASE property.
--
-- The gap analysis found the hard block enforced on exactly ONE of four
-- assignment paths (worker-initiated offer acceptance). Manual rostering, the
-- matching engine, sick-leave rebidding and the roster-gap suggester all
-- happily assigned or suggested workers with expired screening — and the one
-- enforced copy of the predicate was duplicated verbatim in three migrations,
-- the exact drift pattern the incident-routing work already paid for.
--
-- RBAC hard gate 1 (handoff specs): "no role can assign/offer a shift to a
-- worker whose screening state is not clear. DB-enforced." So:
--
--   worker_compliance_gap()   the ONE predicate (was: three inline copies)
--   trg_shift_screening_gate  BEFORE INSERT OR UPDATE OF employee_id on
--                             client_shifts — binds EVERY path, including raw
--                             SQL and the offline replay, with app checks
--                             removed (NFR-SPEC §7 gate 6)
--   respond_shift_offer       inline copy replaced with the shared predicate
--   suggest_roster_fills      no longer suggests non-compliant workers
--
-- Semantics preserved from the existing gate: a worker with NO blocking
-- documents on file passes (absence is an onboarding problem, not a roster
-- block — the full screening_record state machine with NDISWSD verification
-- is the next slice and will make presence mandatory). The gate binds on
-- ASSIGNMENT: editing an already-assigned shift's notes/status stays possible
-- even if the worker's clearance has since lapsed — reassignment does not.

create or replace function public.worker_compliance_gap(_employee uuid, _on date default current_date)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case when exists (
    select 1 from public.document_compliance d
     where d.employee_id = _employee
       and d.blocks_shifts = true
       and (d.status is null
            or d.status not in ('valid', 'verified', 'approved')
            or (d.expiry_date is not null and d.expiry_date < _on))
  ) then 'a required screening/compliance document is missing, invalid or expired' end;
$$;
revoke all on function public.worker_compliance_gap(uuid, date) from public, anon;
grant execute on function public.worker_compliance_gap(uuid, date) to authenticated, service_role;
comment on function public.worker_compliance_gap(uuid, date) is
  'THE screening/compliance gate predicate (null = clear to roster on that date). Every assignment '
  'path — trigger, offer acceptance, gap suggester, matching — must use this, never an inline copy.';

create or replace function public.tg_shift_screening_gate()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_reason text;
begin
  if new.employee_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.employee_id is not distinct from old.employee_id then return new; end if;
  -- Historical/administrative edits of dead shifts are not assignments.
  if coalesce(new.status, '') in ('cancelled', 'completed') then return new; end if;

  v_reason := public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date));
  if v_reason is not null then
    raise exception 'Cannot roster this worker: % (screening gate — no role may override; renew the document or choose another worker)',
      v_reason using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists trg_shift_screening_gate on public.client_shifts;
create trigger trg_shift_screening_gate
  before insert or update of employee_id on public.client_shifts
  for each row execute function public.tg_shift_screening_gate();

-- ---------------------------------------------------------------------------
-- respond_shift_offer: inline predicate → the shared gate (behaviour identical)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_shift_offer(p_offer_id uuid, p_accept boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_emp uuid := public.my_employee_id(); o public.shift_offers; s public.client_shifts;
        v_bucket uuid; v_code text; v_est numeric; v_hours numeric;
begin
  select * into o from public.shift_offers where id = p_offer_id for update;
  if not found then raise exception 'offer not found'; end if;
  if v_emp is null or o.offered_to_employee_id <> v_emp then raise exception 'this offer is not addressed to you'; end if;
  if o.status <> 'pending' then raise exception 'this offer is no longer open (%).', o.status; end if;
  if o.expires_at is not null and o.expires_at <= now() then
    update public.shift_offers set status='expired', responded_at=now() where id=p_offer_id;
    raise exception 'this offer has expired';
  end if;

  if not p_accept then
    update public.shift_offers set status='declined', responded_at=now() where id=p_offer_id;
    perform public._so_notify(o.tenant_id, o.offered_by, 'Shift offer declined',
      'A worker declined a shift offer.', 'info', '/client-management');

    select * into s from public.client_shifts where id = o.shift_id;
    if s.id is not null and s.employee_id is null and s.status not in ('cancelled','completed')
       and not exists (select 1 from public.shift_offers p
                       where p.shift_id = o.shift_id and p.status = 'pending') then
      perform public._so_notify(o.tenant_id, o.offered_by, 'Shift still unfilled — all offers declined',
        format('Every offered worker declined the shift on %s. Broadcast to more workers or arrange cover.',
               to_char(s.shift_date, 'FMDay DD Mon')),
        'error', '/client-management');
      perform public._raise_shift_alert(o.tenant_id, s.id, s.client_id, null,
        'offers_all_declined', 'high', 'All shift offers declined',
        format('Shift on %s: every offered worker declined and no offers remain pending.', s.shift_date));
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (o.tenant_id, v_uid, 'shift_offers_all_declined', 'client_shift', s.id, '{}'::jsonb);
    end if;
    return jsonb_build_object('status','declined');
  end if;

  select * into s from public.client_shifts where id = o.shift_id for update;
  if not found then raise exception 'shift not found'; end if;

  if s.employee_id is not null or s.status in ('cancelled','completed') or coalesce(s.is_locked,false) then
    update public.shift_offers set status='expired', responded_at=now() where id=p_offer_id;
    raise exception 'this shift has already been filled';
  end if;
  if exists (select 1 from public.leave_requests l where l.employee_id=v_emp and l.status='approved'
              and s.shift_date between l.start_date and l.end_date) then
    raise exception 'you are on approved leave for this date';
  end if;
  if exists (select 1 from public.client_shifts c where c.employee_id=v_emp and c.shift_date=s.shift_date
              and c.id<>s.id and c.status not in ('cancelled','sick')
              and c.start_time < s.end_time and c.end_time > s.start_time) then
    raise exception 'you already have a shift booked at that time';
  end if;
  if public.worker_compliance_gap(v_emp, s.shift_date) is not null then
    raise exception 'a required compliance document is missing or expired — contact your coordinator';
  end if;

  update public.client_shifts set employee_id=v_emp, status='scheduled', updated_at=now() where id=s.id;
  update public.shift_offers set status='accepted', responded_at=now() where id=p_offer_id;
  update public.shift_offers set status='expired', responded_at=now()
    where shift_id=s.id and status='pending' and id<>p_offer_id;

  if coalesce(s.unit_price, 0) > 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
      - (s.shift_date + s.start_time))) / 3600.0)::numeric, 2);
    v_est := round(coalesce(v_hours, 0) * s.unit_price, 2);
    v_code := public.ndis_item_bucket_code(s.ndis_support_item_number);
    select b.id into v_bucket from public.funding_buckets b
    where b.client_id = s.client_id and b.segment = coalesce(s.segment, 'ndis')
      and coalesce(b.is_active, true)
      and (v_code is null or b.category_code = v_code)
    order by b.created_at limit 1;
    if v_bucket is not null and v_est > 0 then
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, shift_id, idempotency_key, description, created_by)
      values
        (o.tenant_id, s.client_id, v_bucket, 'commit', v_est,
         'shift', s.id, s.id, 'commit:shift:' || s.id::text, 'Roster commit (shift)', v_uid)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (o.tenant_id, v_uid, 'shift_offer_accepted', 'client_shift', s.id, jsonb_build_object('offer_id', p_offer_id, 'employee_id', v_emp));
  perform public._so_notify(o.tenant_id, o.offered_by, 'Shift offer accepted',
    format('%s accepted a shift on %s.', (select full_name from public.employees where id=v_emp), to_char(s.shift_date,'FMDay DD Mon')), 'success', '/client-management');
  return jsonb_build_object('status','accepted');
end; $function$;

-- ---------------------------------------------------------------------------
-- suggest_roster_fills: never suggest a worker the gate would refuse
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.suggest_roster_fills()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  rec record; mgr record;
  v_all text[]; v_count int; v_names text;
  v_gaps int := 0; v_suggested int := 0;
begin
  for rec in
    select cs.id, cs.tenant_id, cs.shift_date, cs.start_time, cs.end_time, c.name as client_name
    from public.client_shifts cs
    left join public.clients c on c.id = cs.client_id
    where cs.status in ('scheduled', 'draft') and cs.employee_id is null
      and cs.shift_date >= current_date and cs.shift_date < current_date + 14
  loop
    v_gaps := v_gaps + 1;
    if exists (select 1 from public.roster_fill_log where shift_id=rec.id and suggested_on=current_date) then
      continue;
    end if;

    select array_agg(e.full_name order by e.full_name) into v_all
    from public.employees e
    where e.tenant_id = rec.tenant_id and e.is_active = true and e.onboarding_status = 'approved'
      and public.worker_compliance_gap(e.id, rec.shift_date) is null
      and not exists (
        select 1 from public.worker_unavailability wu
        where wu.employee_id = e.id
          and (
            (wu.is_recurring and wu.day_of_week = extract(dow from rec.shift_date)::int)
            or (not wu.is_recurring and rec.shift_date between wu.start_date and coalesce(wu.end_date, wu.start_date))
          )
          and (
            wu.start_time is null or wu.end_time is null or rec.start_time is null or rec.end_time is null
            or (wu.start_time < rec.end_time and wu.end_time > rec.start_time)
          )
      )
      and not exists (
        select 1 from public.client_shifts cs2
        where cs2.employee_id = e.id and cs2.shift_date = rec.shift_date and cs2.id <> rec.id
          and cs2.status in ('scheduled','completed')
          and (rec.start_time is null or rec.end_time is null
               or (cs2.start_time < rec.end_time and cs2.end_time > rec.start_time))
      );

    v_count := coalesce(array_length(v_all, 1), 0);
    v_names := array_to_string(v_all[1:5], ', ');
    if v_count > 5 then v_names := v_names || ' and ' || (v_count - 5) || ' more'; end if;

    for mgr in
      select distinct ur.user_id from public.user_roles ur join public.profiles pr on pr.id=ur.user_id
      where pr.tenant_id=rec.tenant_id and ur.role in ('manager'::app_role,'company_admin'::app_role)
    loop
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (rec.tenant_id, mgr.user_id,
        case when v_count > 0 then 'Unfilled shift — workers available' else 'Unfilled shift — no cover found' end,
        'Shift'||coalesce(' for '||rec.client_name,'')||' on '||to_char(rec.shift_date,'DD Mon')||
          coalesce(' at '||to_char(rec.start_time,'HH24:MI'),'')||' has no worker assigned. '||
          case when v_count > 0 then v_count||' available to cover: '||v_names||'.'
               else 'No available compliant workers found — please arrange cover.' end,
        case when v_count > 0 then 'warning' else 'error' end,
        false, '/planning');
    end loop;

    insert into public.roster_fill_log (tenant_id, shift_id, suggested_on)
      values (rec.tenant_id, rec.id, current_date) on conflict do nothing;
    v_suggested := v_suggested + 1;
  end loop;

  return jsonb_build_object('gaps', v_gaps, 'suggested', v_suggested, 'run_at', now());
end; $function$;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'client_shifts' and t.tgname = 'trg_shift_screening_gate') then
    raise exception 'the shift screening gate trigger is missing';
  end if;
  if position('worker_compliance_gap' in
       lower(pg_get_functiondef('public.respond_shift_offer(uuid,boolean)'::regprocedure))) = 0 then
    raise exception 'respond_shift_offer still carries an inline compliance predicate';
  end if;
  if position('worker_compliance_gap' in
       lower(pg_get_functiondef('public.suggest_roster_fills()'::regprocedure))) = 0 then
    raise exception 'suggest_roster_fills does not apply the compliance gate';
  end if;
end $$;
