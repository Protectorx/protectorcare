-- Audit fix #6: there was effectively NO "shift not taken" path.
--
-- What the audit found, all fixed here:
--   * Offers never expired — the UI hardcodes p_expires_at NULL and nothing swept pending rows,
--     so an unanswered offer sat open forever. Offers now default to a 72-hour window and an
--     hourly sweeper expires the stragglers.
--   * All-declined was undetected — the last decline just flipped a row; the shift silently sat
--     unassigned. The decline path now detects "no pending offers remain + shift still open" and
--     tells the manager who broadcast, with a shift_alert as the durable record.
--   * The manager was never told about ANY response: both notify calls looked up
--     employees.user_id WHERE id = offered_by, but offered_by holds auth.uid() of the MANAGER —
--     a user id fed into an employee-id lookup, always NULL, notification always dropped. The
--     deep-link was also '/clients', a route that does not exist ('/client-management' does).
--   * Accepting an offer assigned the shift with NO commit-at-roster — a broadcast-then-accepted
--     shift never reserved budget. The accept path now writes the same 'commit:shift:<id>'
--     ledger entry the roster paths write (idempotent, same key as funding-engine.ts).
--   * Nothing detected a shift past its end time never checked out — production had four,
--     weeks old, invisible. An hourly sweeper now raises a shift_alert and notifies managers.
--   * The daily gap suggester ignored care-plan-generated gaps (status 'draft').

-- ---------------------------------------------------------------------------
-- _raise_shift_alert now reports whether it created a row, so sweepers can
-- notify exactly once per alert instead of every hour.
-- ---------------------------------------------------------------------------
drop function if exists public._raise_shift_alert(uuid,uuid,uuid,uuid,text,text,text,text);
create function public._raise_shift_alert(
  _tenant uuid, _shift uuid, _client uuid, _employee uuid,
  _type text, _severity text, _title text, _description text
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if exists (
    select 1 from public.shift_alerts
    where shift_id = _shift and alert_type = _type and status = 'open'
  ) then return false; end if;

  insert into public.shift_alerts
    (tenant_id, shift_id, client_id, employee_id, alert_type, severity, status, title, description)
  values (_tenant, _shift, _client, _employee, _type, _severity, 'open', _title, _description);
  return true;
end; $$;

revoke all on function public._raise_shift_alert(uuid,uuid,uuid,uuid,text,text,text,text) from public, anon, authenticated;

-- Managers of a tenant, for sweeper notifications.
create or replace function public._notify_tenant_managers(_tenant uuid, _title text, _msg text, _type text, _link text)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare mgr record; n int := 0;
begin
  for mgr in
    select distinct ur.user_id
    from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
    where pr.tenant_id = _tenant
      and ur.role in ('manager'::app_role, 'company_admin'::app_role, 'platform_admin'::app_role)
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (_tenant, mgr.user_id, _title, _msg, coalesce(_type, 'warning'), _link);
    n := n + 1;
  end loop;
  return n;
end; $$;

revoke all on function public._notify_tenant_managers(uuid,text,text,text,text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Broadcast: offers default to a 72-hour window.
-- ---------------------------------------------------------------------------
create or replace function public.broadcast_shift_offer(p_shift_id uuid, p_employee_ids uuid[], p_note text default null, p_expires_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path to 'public','pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; s public.client_shifts; e uuid; v_user uuid; v_n int := 0; v_when text;
        v_expires timestamptz;
begin
  select * into s from public.client_shifts where id = p_shift_id for update;
  if not found then raise exception 'shift not found'; end if;
  v_tenant := s.tenant_id;
  if not (public.is_tenant_staff(v_uid) and v_tenant = public.get_user_tenant_id(v_uid)) then
    raise exception 'only tenant staff may broadcast shift offers';
  end if;
  if s.employee_id is not null or s.status in ('cancelled','completed') or coalesce(s.is_locked,false) then
    raise exception 'this shift is not open for offers';
  end if;

  -- An offer with no deadline sits open forever (the audit found the UI always passed NULL).
  -- Default 72h, clamped so an offer never outlives the shift itself.
  v_expires := coalesce(p_expires_at, now() + interval '72 hours');
  v_expires := least(v_expires, (s.shift_date + s.start_time)::timestamptz);
  if v_expires <= now() then v_expires := (s.shift_date + s.start_time)::timestamptz; end if;

  v_when := to_char(s.shift_date, 'FMDay DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI') || '–' || to_char(s.end_time, 'HH24:MI');
  foreach e in array p_employee_ids loop
    continue when not exists (select 1 from public.employees emp where emp.id = e and emp.tenant_id = v_tenant);
    continue when exists (select 1 from public.shift_offers o where o.shift_id = p_shift_id and o.offered_to_employee_id = e and o.status = 'pending');
    insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at, offered_by, note, expires_at)
      values (v_tenant, p_shift_id, e, 'pending', now(), v_uid, p_note, v_expires);
    select user_id into v_user from public.employees where id = e;
    perform public._so_notify(v_tenant, v_user, 'New shift offer',
      format('You''ve been offered a shift: %s. Open the Shift offers tab to accept.', v_when), 'info', '/worker');
    v_n := v_n + 1;
  end loop;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'shift_offer_broadcast', 'client_shift', p_shift_id,
            jsonb_build_object('offered', v_n, 'expires_at', v_expires));
  return jsonb_build_object('offered', v_n, 'expires_at', v_expires);
end; $$;

-- ---------------------------------------------------------------------------
-- Respond: manager notifications actually reach the manager; all-declined is
-- detected; accepting commits budget at roster time.
-- ---------------------------------------------------------------------------
create or replace function public.respond_shift_offer(p_offer_id uuid, p_accept boolean)
returns jsonb language plpgsql security definer set search_path to 'public','pg_catalog' as $$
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
    -- offered_by IS the manager's user id (auth.uid() at broadcast). The old code looked it up
    -- as an employee id, which always resolved NULL — the manager was never told anything.
    perform public._so_notify(o.tenant_id, o.offered_by, 'Shift offer declined',
      'A worker declined a shift offer.', 'info', '/client-management');

    -- All-declined detection: the last decline on a still-open shift is an event someone must
    -- own, not a row update.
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

  -- HARD GATE 1: first-accept-wins
  if s.employee_id is not null or s.status in ('cancelled','completed') or coalesce(s.is_locked,false) then
    update public.shift_offers set status='expired', responded_at=now() where id=p_offer_id;
    raise exception 'this shift has already been filled';
  end if;
  -- HARD GATE 2: approved leave
  if exists (select 1 from public.leave_requests l where l.employee_id=v_emp and l.status='approved'
              and s.shift_date between l.start_date and l.end_date) then
    raise exception 'you are on approved leave for this date';
  end if;
  -- HARD GATE 3: double-booking (overlapping assigned shift)
  if exists (select 1 from public.client_shifts c where c.employee_id=v_emp and c.shift_date=s.shift_date
              and c.id<>s.id and c.status not in ('cancelled','sick')
              and c.start_time < s.end_time and c.end_time > s.start_time) then
    raise exception 'you already have a shift booked at that time';
  end if;
  -- HARD GATE 4: compliance — a shift-blocking document missing/expired for the shift date
  if exists (select 1 from public.document_compliance d where d.employee_id=v_emp and d.blocks_shifts=true
              and ( d.status is null or d.status not in ('valid','verified','approved')
                    or (d.expiry_date is not null and d.expiry_date < s.shift_date) )) then
    raise exception 'a required compliance document is missing or expired — contact your coordinator';
  end if;

  -- Assign the shift and close the offers.
  update public.client_shifts set employee_id=v_emp, status='scheduled', updated_at=now() where id=s.id;
  update public.shift_offers set status='accepted', responded_at=now() where id=p_offer_id;
  update public.shift_offers set status='expired', responded_at=now()
    where shift_id=s.id and status='pending' and id<>p_offer_id;

  -- Commit-at-roster (audit 2.3): an accepted offer is a rostering event and must ring-fence
  -- budget like every other assignment path. Same idempotency key as funding-engine.ts
  -- commitFunding, so a re-run or a parallel path can never double-commit. Best-effort: a
  -- missing bucket must not block the worker picking up the shift.
  if coalesce(s.unit_price, 0) > 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '24 hours' else interval '0' end)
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
end; $$;

-- ---------------------------------------------------------------------------
-- Hourly: expire stale offers; escalate shifts left with no live offers.
-- ---------------------------------------------------------------------------
create or replace function public.expire_stale_shift_offers()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_expired int := 0; v_escalated int := 0;
  r record; s record;
begin
  -- Expire past-deadline offers, and legacy no-deadline offers after 7 days.
  with expired as (
    update public.shift_offers
    set status = 'expired', responded_at = now()
    where status = 'pending'
      and (expires_at <= now() or (expires_at is null and offered_at < now() - interval '7 days'))
    returning shift_id, tenant_id, offered_by
  )
  select count(*) into v_expired from expired;

  -- Any still-open shift now left with zero pending offers gets escalated once.
  for r in
    select distinct o.shift_id, o.tenant_id,
           (select o2.offered_by from public.shift_offers o2
             where o2.shift_id = o.shift_id order by o2.offered_at desc limit 1) as offered_by
    from public.shift_offers o
    where o.status = 'expired' and o.responded_at > now() - interval '2 hours'
      and not exists (select 1 from public.shift_offers p
                      where p.shift_id = o.shift_id and p.status = 'pending')
  loop
    select * into s from public.client_shifts where id = r.shift_id;
    continue when s.id is null or s.employee_id is not null or s.status in ('cancelled','completed');
    if public._raise_shift_alert(r.tenant_id, s.id, s.client_id, null,
         'offers_expired_unfilled', 'high', 'Shift offers expired — still unfilled',
         format('All offers for the shift on %s expired unanswered. Broadcast again or arrange cover.', s.shift_date)) then
      perform public._so_notify(r.tenant_id, r.offered_by, 'Shift offers expired — still unfilled',
        format('All offers for the shift on %s expired unanswered.', to_char(s.shift_date, 'FMDay DD Mon')),
        'error', '/client-management');
      v_escalated := v_escalated + 1;
    end if;
  end loop;

  return jsonb_build_object('expired', v_expired, 'escalated', v_escalated);
end; $$;

revoke all on function public.expire_stale_shift_offers() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Hourly: a shift past its end time that was never completed is somebody's problem.
-- Production had four of these, weeks old, invisible to every surface.
-- ---------------------------------------------------------------------------
create or replace function public.sweep_overdue_shifts()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare r record; v_alerted int := 0; v_scanned int := 0;
begin
  for r in
    select cs.*, c.name as client_name, e.full_name as employee_name
    from public.client_shifts cs
    join public.clients c on c.id = cs.client_id
    left join public.employees e on e.id = cs.employee_id
    where cs.status in ('scheduled', 'in_progress')
      and (cs.shift_date + cs.end_time
           + case when cs.end_time <= cs.start_time then interval '24 hours' else interval '0' end)
          < now()::timestamp - interval '2 hours'
      and cs.shift_date > current_date - 90
  loop
    v_scanned := v_scanned + 1;
    if public._raise_shift_alert(r.tenant_id, r.id, r.client_id, r.employee_id,
         'shift_overdue_incomplete', 'high',
         case when r.employee_id is null then 'Rostered shift passed with no worker assigned'
              else 'Shift ended but was never completed' end,
         format('%s — %s %s–%s%s. No check-out or completion was recorded. Confirm the participant received care, then complete or cancel the shift.',
                r.client_name, r.shift_date, r.start_time, r.end_time,
                coalesce(' (' || r.employee_name || ')', ''))) then
      perform public._notify_tenant_managers(r.tenant_id,
        'Shift needs attention: never completed',
        format('%s — %s. The shift ended but nobody checked out or completed it.',
               r.client_name, to_char(r.shift_date, 'FMDay DD Mon')),
        'error', '/client-management');
      v_alerted := v_alerted + 1;
    end if;
  end loop;

  return jsonb_build_object('scanned', v_scanned, 'newly_alerted', v_alerted);
end; $$;

revoke all on function public.sweep_overdue_shifts() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'expire-stale-shift-offers') then
    perform cron.schedule('expire-stale-shift-offers', '5 * * * *',
      'select public.expire_stale_shift_offers();');
  end if;
  if not exists (select 1 from cron.job where jobname = 'sweep-overdue-shifts') then
    perform cron.schedule('sweep-overdue-shifts', '40 * * * *',
      'select public.sweep_overdue_shifts();');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Gap suggester: care-plan-generated gaps are status 'draft' and were invisible to it.
-- ---------------------------------------------------------------------------
create or replace function public.suggest_roster_fills()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  rec record; mgr record;
  v_all text[]; v_count int; v_names text;
  v_gaps int := 0; v_suggested int := 0;
begin
  for rec in
    select cs.id, cs.tenant_id, cs.shift_date, cs.start_time, cs.end_time, c.name as client_name
    from public.client_shifts cs
    left join public.clients c on c.id = cs.client_id
    -- 'draft' included: care-plan generation creates unassigned shifts as drafts, which the
    -- original predicate silently excluded (audit 2.8).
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
end; $$;

-- Offer-notification deep-links that 404'd ('/clients') are fixed inside the functions above;
-- fix any already-written notification rows too so old links stop dead-ending.
update public.notifications set link = '/client-management' where link = '/clients';
