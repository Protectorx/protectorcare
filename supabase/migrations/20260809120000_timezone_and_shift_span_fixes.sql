-- Audit #4 (timezone skew) + #5 (zero-length shift bills 24x).
--
-- #4  Shift date+time values are stored NAIVE (a `date` + a `time`, no zone). Several functions
--     turned them into absolute instants by leaning on the DB session zone (UTC): `now()::timestamp`,
--     or `(shift_date + start_time)::timestamptz`. For an AEST/AEDT tenant that is ~10-11h off, so the
--     overdue-shift sweep and the shift-offer expiry clamp fired at the wrong wall-clock time, and the
--     timesheet auto-approve week window locked the wrong attendance rows at week edges.
--     Fix: store an IANA timezone per tenant and interpret every naive shift instant in THAT zone via
--     `(naive) AT TIME ZONE tenant_tz` (DST-aware), comparing against `now()` (timestamptz) directly.
--
-- #5  The rostered-span fallback used `case when end_time <= start_time then +24h`. Overnight shifts
--     (end < start) legitimately need +24h, but a zero-length data-entry slip (end = start) fell into
--     the SAME branch and became a 24-hour shift — billing, committing and remitting 24x the rate.
--     Fix: only add 24h for a STRICT overnight (end < start). end = start now yields 0h, which routes
--     to the existing "no usable hours" guard instead of silently inventing a full day.
--
-- Not touched here: create_shift_with_override writes naive-cast instants only into the childcare
-- rostering-override AUDIT table (childcare is deferred; the real client_shifts row uses date/time
-- columns); run_timesheet_automation's rostered-hours sum already uses `end >= start` (equal -> 0h).

-- ---------------------------------------------------------------------------
-- Tenant timezone + resolver
-- ---------------------------------------------------------------------------
alter table public.tenants add column if not exists timezone text;
-- The column pre-existed defaulting to 'UTC' for every (Australian) tenant, which made the
-- naive->instant conversions below inert (UTC == the buggy behaviour). 'UTC' was never a real
-- operating zone here, so migrate the old default (and any null/empty) to Australia/Sydney; the
-- comment tells operators in other states to set their own. This also flips jurisdictionFromTimezone
-- (payroll/leave public-holiday calc) from NATIONAL-only to NSW+NATIONAL for the default tenant.
update public.tenants set timezone = 'Australia/Sydney'
  where timezone is null or btrim(timezone) = '' or timezone = 'UTC';
alter table public.tenants alter column timezone set default 'Australia/Sydney';
alter table public.tenants alter column timezone set not null;
comment on column public.tenants.timezone is
  'IANA timezone used to interpret naive shift date+time as absolute instants (overdue sweep, offer-expiry clamp, timesheet week window). DST-aware. Defaults to Australia/Sydney; operators in other states (e.g. Australia/Brisbane, Australia/Perth, Australia/Adelaide) should set their own.';

-- Always returns a VALID zone: the tenant's if set and recognised, else Australia/Sydney.
-- (Guards against a mistyped zone string, which would otherwise make AT TIME ZONE throw.)
create or replace function public.tenant_tz(_tenant uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(
    (select t.timezone from public.tenants t
      where t.id = _tenant
        and t.timezone is not null
        and exists (select 1 from pg_catalog.pg_timezone_names z where z.name = t.timezone)),
    'Australia/Sydney');
$$;

-- ---------------------------------------------------------------------------
-- #4 + #5  sweep_overdue_shifts: tenant-tz overdue window; strict-overnight +24h
-- ---------------------------------------------------------------------------
create or replace function public.sweep_overdue_shifts()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare r record; v_alerted int := 0; v_scanned int := 0;
begin
  for r in
    select cs.*, c.name as client_name, e.full_name as employee_name
    from public.client_shifts cs
    join public.clients c on c.id = cs.client_id
    left join public.employees e on e.id = cs.employee_id
    where cs.status in ('scheduled', 'in_progress')
      and ((cs.shift_date + cs.end_time
           + case when cs.end_time < cs.start_time then interval '24 hours' else interval '0' end)
           at time zone public.tenant_tz(cs.tenant_id))
          < now() - interval '2 hours'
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
end; $function$;

-- ---------------------------------------------------------------------------
-- #4  broadcast_shift_offer: clamp offer expiry to the shift START in tenant tz
-- ---------------------------------------------------------------------------
create or replace function public.broadcast_shift_offer(p_shift_id uuid, p_employee_ids uuid[], p_note text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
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

  v_expires := least(coalesce(p_expires_at, now() + interval '72 hours'),
                     greatest((s.shift_date + s.start_time) at time zone public.tenant_tz(v_tenant),
                              now() + interval '2 hours'));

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
end; $function$;

-- ---------------------------------------------------------------------------
-- #5  respond_shift_offer: strict-overnight +24h in the roster-commit estimate
-- ---------------------------------------------------------------------------
create or replace function public.respond_shift_offer(p_offer_id uuid, p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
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
  if exists (select 1 from public.document_compliance d where d.employee_id=v_emp and d.blocks_shifts=true
              and ( d.status is null or d.status not in ('valid','verified','approved')
                    or (d.expiry_date is not null and d.expiry_date < s.shift_date) )) then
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
-- #5  tg_shift_funding_commit: strict-overnight +24h in the roster-commit estimate
-- ---------------------------------------------------------------------------
create or replace function public.tg_shift_funding_commit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_bucket uuid; v_code text; v_hours numeric; v_est numeric;
begin
  if new.status in ('scheduled', 'in_progress')
     and new.employee_id is not null
     and coalesce(new.unit_price, 0) > 0
     and coalesce(new.is_demo_data, false) = false
     and (tg_op = 'INSERT'
          or old.employee_id is distinct from new.employee_id
          or old.status is distinct from new.status
          or old.unit_price is distinct from new.unit_price)
  then
    v_hours := round((extract(epoch from (
      (new.shift_date + new.end_time
        + case when new.end_time < new.start_time then interval '24 hours' else interval '0' end)
      - (new.shift_date + new.start_time))) / 3600.0)::numeric, 2);
    v_est := round(coalesce(v_hours, 0) * new.unit_price, 2);
    if v_est > 0 then
      v_code := public.ndis_item_bucket_code(new.ndis_support_item_number);
      select b.id into v_bucket from public.funding_buckets b
      where b.client_id = new.client_id and b.segment = coalesce(new.segment, 'ndis')
        and coalesce(b.is_active, true)
        and (v_code is null or b.category_code = v_code)
      order by b.created_at limit 1;
      if v_bucket is not null then
        insert into public.budget_ledger
          (tenant_id, client_id, funding_bucket_id, entry_type, amount,
           source_type, source_id, shift_id, idempotency_key, description, created_by)
        values
          (new.tenant_id, new.client_id, v_bucket, 'commit', v_est,
           'shift', new.id, new.id, 'commit:shift:' || new.id::text, 'Roster commit (shift)',
           nullif(new.created_by, '')::uuid)
        on conflict (idempotency_key) where idempotency_key is not null do nothing;
      end if;
    end if;
  end if;

  if tg_op = 'UPDATE' and new.status = 'cancelled' and old.status is distinct from new.status then
    if not exists (
      select 1 from public.invoices
      where tenant_id = new.tenant_id and source_type = 'client_shift'
        and source_id = new.id and deleted_at is null
    ) then
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, shift_id, idempotency_key, description)
      select bl.tenant_id, bl.client_id, bl.funding_bucket_id, 'commit', -bl.amount,
             'shift', new.id, new.id, 'release:shift:' || new.id::text,
             'Released — shift cancelled'
      from public.budget_ledger bl
      where bl.idempotency_key = 'commit:shift:' || new.id::text
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
  end if;

  return new;
exception when others then
  raise warning '[tg_shift_funding_commit] shift %: %', new.id, sqlerrm;
  return new;
end; $function$;

-- ---------------------------------------------------------------------------
-- #4  run_timesheet_automation: lock the attendance week window in tenant tz
-- ---------------------------------------------------------------------------
create or replace function public.run_timesheet_automation()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  v_week date := (date_trunc('week', current_date) - interval '7 days')::date;
  v_chased int := 0; v_approved int := 0; v_flagged int := 0;
  rec record; mgr record;
  v_rostered numeric; v_tol numeric; v_auto boolean;
BEGIN
  FOR rec IN
    SELECT DISTINCT cs.tenant_id, cs.employee_id, e.user_id, e.full_name
    FROM public.client_shifts cs
    JOIN public.employees e ON e.id = cs.employee_id
    WHERE cs.status = 'completed'
      AND cs.shift_date >= v_week AND cs.shift_date < v_week + 7
      AND NOT EXISTS (
        SELECT 1 FROM public.worker_timesheets wt
        WHERE wt.employee_id = cs.employee_id AND wt.week_start = v_week
          AND wt.status IN ('submitted','approved')
      )
  LOOP
    IF EXISTS (SELECT 1 FROM public.timesheet_automation_log
               WHERE employee_id=rec.employee_id AND week_start=v_week AND kind='chase') THEN
      CONTINUE;
    END IF;
    IF rec.user_id IS NOT NULL THEN
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (rec.tenant_id, rec.user_id, 'Timesheet due',
        'Your timesheet for the week of '||to_char(v_week,'DD Mon')||' hasn''t been submitted yet. Please review your shifts and submit it for approval.',
        'timesheet', false, '/worker');
      v_chased := v_chased + 1;
    END IF;
    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id=rec.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (rec.tenant_id, mgr.user_id, 'Timesheet outstanding',
        COALESCE(rec.full_name,'A worker')||' hasn''t submitted their timesheet for the week of '||to_char(v_week,'DD Mon')||'.',
        'timesheet', false, '/timesheets');
    END LOOP;
    INSERT INTO public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
      VALUES (rec.tenant_id, rec.employee_id, v_week, 'chase');
  END LOOP;

  FOR rec IN
    SELECT wt.id, wt.tenant_id, wt.employee_id, wt.week_start, wt.total_hours, e.full_name
    FROM public.worker_timesheets wt
    JOIN public.employees e ON e.id = wt.employee_id
    WHERE wt.status = 'submitted'
  LOOP
    SELECT COALESCE((ts.settings->>'timesheet_auto_approve')::boolean, false),
           COALESCE(NULLIF(ts.settings->>'timesheet_tolerance_hours','')::numeric, 0.5)
      INTO v_auto, v_tol
      FROM public.tenant_settings ts WHERE ts.tenant_id = rec.tenant_id;
    IF NOT COALESCE(v_auto, false) THEN CONTINUE; END IF;
    IF v_tol IS NULL THEN v_tol := 0.5; END IF;

    SELECT COALESCE(SUM(
      CASE WHEN cs.end_time >= cs.start_time
           THEN EXTRACT(epoch FROM (cs.end_time - cs.start_time))/3600.0
           ELSE EXTRACT(epoch FROM (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 END
    ),0) INTO v_rostered
      FROM public.client_shifts cs
      WHERE cs.tenant_id=rec.tenant_id AND cs.employee_id=rec.employee_id AND cs.status='completed'
        AND cs.shift_date >= rec.week_start AND cs.shift_date < rec.week_start + 7;

    IF v_rostered > 0 AND abs(COALESCE(rec.total_hours,0) - v_rostered) <= GREATEST(v_tol, v_rostered*0.02) THEN
      UPDATE public.worker_timesheets
        SET status='approved', reviewed_at=now(),
            review_note='Auto-approved: attendance matched roster within tolerance', updated_at=now()
        WHERE id=rec.id AND status='submitted';
      UPDATE public.client_attendance
        SET is_locked=true, locked_at=now()
        WHERE tenant_id=rec.tenant_id AND employee_id=rec.employee_id
          AND check_in >= (rec.week_start::timestamp at time zone public.tenant_tz(rec.tenant_id))
          AND check_in <  ((rec.week_start + 7)::timestamp at time zone public.tenant_tz(rec.tenant_id))
          AND is_locked=false;
      INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        VALUES (rec.tenant_id, NULL, 'timesheet_approved', 'worker_timesheet', rec.id,
          jsonb_build_object('auto',true,'employee_id',rec.employee_id,'week_start',rec.week_start,
                             'submitted_hours',rec.total_hours,'rostered_hours',v_rostered));
      INSERT INTO public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
        VALUES (rec.tenant_id, rec.employee_id, rec.week_start, 'auto_approved') ON CONFLICT DO NOTHING;
      v_approved := v_approved + 1;
    ELSE
      IF NOT EXISTS (SELECT 1 FROM public.timesheet_automation_log
                     WHERE employee_id=rec.employee_id AND week_start=rec.week_start AND kind='variance_flag') THEN
        FOR mgr IN
          SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
          WHERE pr.tenant_id=rec.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
        LOOP
          INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
          VALUES (rec.tenant_id, mgr.user_id, 'Timesheet needs review',
            COALESCE(rec.full_name,'A worker')||'''s timesheet for the week of '||to_char(rec.week_start,'DD Mon')||
              ' ('||round(COALESCE(rec.total_hours,0),2)||'h worked vs '||round(v_rostered,2)||'h rostered) needs manual review.',
            'timesheet', false, '/timesheets');
        END LOOP;
        INSERT INTO public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
          VALUES (rec.tenant_id, rec.employee_id, rec.week_start, 'variance_flag') ON CONFLICT DO NOTHING;
        v_flagged := v_flagged + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('chased',v_chased,'auto_approved',v_approved,'flagged',v_flagged,
                            'week',v_week,'run_at',now());
END; $function$;

-- ---------------------------------------------------------------------------
-- #5  bill_completed_shift: strict-overnight +24h in the rostered-hours fallback
-- ---------------------------------------------------------------------------
create or replace function public.bill_completed_shift(_shift_id uuid, _actor uuid DEFAULT NULL::uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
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
  v_claim_created boolean := false;
  v_claim_error text := null;
  v_bucket uuid;
  v_code text;
  v_debited boolean := false;
  v_remit boolean := false;
  v_fee_tier text; v_fee_frac numeric; v_fee numeric; v_remit_amt numeric;
  v_is_complex boolean := false;
  v_on_hold boolean := false;
  v_desc text;
begin
  select cs.*, c.name as client_name, c.plan_management_type::text as mgmt
    into s
  from public.client_shifts cs
  join public.clients c on c.id = cs.client_id
  where cs.id = _shift_id;
  if not found then return jsonb_build_object('billed', false, 'reason', 'shift_not_found'); end if;
  if s.status <> 'completed' then
    return jsonb_build_object('billed', false, 'reason', 'not_completed');
  end if;
  if coalesce(s.segment, 'ndis') not in ('ndis', 'aged_care') then
    return jsonb_build_object('billed', false, 'reason', 'segment_not_billable');
  end if;

  v_provider := null;
  if s.employee_id is not null then
    select e.provider_id into v_provider from public.employees e where e.id = s.employee_id;
  end if;
  if v_provider is null and s.delivered_by_entity_id is not null then
    select be.provider_id into v_provider
    from public.business_entities be where be.id = s.delivered_by_entity_id;
  end if;

  if v_provider is not null and coalesce(s.authorization_status, 'pending') <> 'authorized' then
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

  select round(sum(a.worked_hours)::numeric, 2) into v_hours
  from public.client_attendance a
  where a.shift_id = _shift_id and a.worked_hours is not null;
  if v_hours is null or v_hours <= 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
      - (s.shift_date + s.start_time)
    )) / 3600.0)::numeric, 2);
  end if;
  if v_hours is null or v_hours <= 0 then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billing_blocked_no_hours', 'medium',
      'Shift not billed: no worked hours',
      format('%s — %s has no attendance hours and no usable rostered span.', s.client_name, s.shift_date));
    return jsonb_build_object('billed', false, 'reason', 'no_hours');
  end if;

  v_total := round(v_hours * s.unit_price, 2);
  if v_total <= 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'invoice_skipped_zero_total', 'client_shift', _shift_id,
            jsonb_build_object('hours', v_hours, 'unit_price', s.unit_price));
    return jsonb_build_object('billed', false, 'reason', 'zero_total');
  end if;

  select id into v_invoice_id from public.invoices
  where tenant_id = s.tenant_id and source_type = 'client_shift' and source_id = _shift_id
    and deleted_at is null;
  if v_invoice_id is not null then
    return jsonb_build_object('billed', true, 'invoice_id', v_invoice_id, 'existing', true);
  end if;

  select coalesce(nullif(trim(cp.plan_manager), ''), nullif(trim(cp.support_coordinator), ''))
    into v_billing_name
  from public.care_plans cp
  where cp.client_id = s.client_id and cp.status = 'active'
  order by cp.plan_start_date desc nulls last limit 1;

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

  v_prefix := case when s.segment = 'aged_care' then 'SAH' else 'NDIS' end;
  v_invoice_number := public.next_invoice_number(s.tenant_id, v_prefix);
  v_desc := case when s.ndis_support_item_number is not null
                 then format('NDIS %s: %s (%sh)', s.ndis_support_item_number, s.client_name, v_hours)
                 else format('Care shift: %s (%sh)', s.client_name, v_hours) end;

  insert into public.invoices
    (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, created_by,
     source_type, source_id, partner_id, reference, notes)
  values
    (s.tenant_id, v_invoice_number, v_total, 0, v_total,
     (current_date + 14), _actor, 'client_shift', _shift_id, v_partner, s.client_name,
     format('%s care shift%s: %s on %s. %sh x $%s/h = $%s. (server-billed)',
            case when s.segment = 'aged_care' then 'Aged-care' else 'NDIS' end,
            case when s.ndis_support_item_number is not null then ' [' || s.ndis_support_item_number || ']' else '' end,
            s.client_name, s.shift_date, v_hours, s.unit_price, v_total))
  on conflict (tenant_id, source_type, source_id) where (deleted_at is null and source_type is not null and source_id is not null)
  do nothing
  returning id into v_invoice_id;

  if v_invoice_id is null then
    select id into v_invoice_id from public.invoices
    where tenant_id = s.tenant_id and source_type = 'client_shift' and source_id = _shift_id
      and deleted_at is null;
    return jsonb_build_object('billed', true, 'invoice_id', v_invoice_id, 'existing', true);
  end if;

  begin
    perform public.ensure_pm_invoice_review(v_invoice_id);
  exception when others then null;
  end;

  insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)
  values (v_invoice_id, v_desc || ' — ' || s.shift_date, v_hours, s.unit_price, v_total);

  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order)
  values (s.tenant_id, v_invoice_id, v_desc, v_hours, s.unit_price, 0, s.shift_date, 1);

  if s.ndis_support_item_number is not null and s.segment = 'ndis' and s.mgmt = 'ndia_managed' then
    if exists (select 1 from public.ndis_claims where tenant_id = s.tenant_id and shift_id = _shift_id) then
      v_claim_created := true;
    else
      begin
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, status, invoice_id, shift_id, notes)
        values
          (s.tenant_id, s.client_id, s.ndis_support_item_number, v_hours, s.unit_price, v_total,
           s.shift_date, 'draft', v_invoice_id, _shift_id,
           format('Auto-generated from completed shift on %s (server-billed)', s.shift_date));
        v_claim_created := true;
      exception when others then
        v_claim_error := sqlerrm;
        perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
          'claim_draft_failed', 'medium',
          'Invoice created but NDIS claim was refused',
          format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
      end;
    end if;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, _actor, 'created', 'invoice', v_invoice_id,
          jsonb_build_object('invoice_number', v_invoice_number, 'source', 'client_shift',
                             'shift_id', _shift_id, 'ndis_support_item', s.ndis_support_item_number,
                             'rate_source', 'ndis_price_guide', 'ndis_claim_created', v_claim_created,
                             'management', s.mgmt, 'billed_by', 'server'));

  v_code := public.ndis_item_bucket_code(s.ndis_support_item_number);
  select b.id into v_bucket from public.funding_buckets b
  where b.client_id = s.client_id and b.segment = coalesce(s.segment, 'ndis')
    and coalesce(b.is_active, true)
    and (v_code is null or b.category_code = v_code)
  order by b.created_at limit 1;

  if v_bucket is not null then
    begin
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, invoice_id, idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, v_bucket, 'debit', v_total,
         'invoice', v_invoice_id, v_invoice_id, 'debit:invoice:' || v_invoice_id::text,
         'Invoice debit (invoice)', _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
      v_debited := true;
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'budget_debit_failed', 'medium',
        'Invoice created but the budget was not debited',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  if v_provider is not null
     and not exists (select 1 from public.provider_remittances pr
                     where pr.shift_id = _shift_id
                        or (pr.invoice_id is not null and pr.invoice_id = v_invoice_id)) then
    declare
      v_schedule jsonb; v_flat numeric; v_base numeric;
    begin
      select t.umbrella_fee_schedule, t.umbrella_fee_percent into v_schedule, v_flat
      from public.tenants t where t.id = s.tenant_id;
      select coalesce(c2.is_complex, false) into v_is_complex from public.clients c2 where c2.id = s.client_id;

      v_fee_tier := public.classify_umbrella_fee_tier(s.ndis_support_item_number, s.notes, s.service_type);
      v_base := case v_fee_tier
        when 'direct' then coalesce(nullif((v_schedule->>'direct')::numeric, 0),
                                    case when v_flat > 0 and v_flat < 1 then v_flat end, 0.17)
        when 'sil' then coalesce(nullif((v_schedule->>'sil')::numeric, 0), 0.20)
        when 'sleepover' then coalesce(nullif((v_schedule->>'sleepover')::numeric, 0), 0.20)
        when 'group' then coalesce(nullif((v_schedule->>'group')::numeric, 0), 0.20)
        when 'coordination' then coalesce(nullif((v_schedule->>'coordination')::numeric, 0), 0.15)
        else 0.17 end;
      if v_base <= 0 or v_base >= 1 then v_base := 0.17; end if;
      v_fee_frac := least(v_base + case when v_is_complex then 0.02 else 0 end, 0.99);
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
              jsonb_build_object('provider_id', v_provider, 'gross', v_total,
                                 'fee_pct', round(v_fee_frac * 100, 2), 'fee', v_fee,
                                 'remittance', v_remit_amt, 'fee_tier', v_fee_tier));
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'remittance_failed', 'high',
        'Invoice created but the subcontractor remittance was not recorded',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  update public.client_shifts set is_locked = true, locked_at = now() where id = _shift_id;
  update public.invoices set is_locked = true, locked_at = now() where id = v_invoice_id;

  return jsonb_build_object(
    'billed', true, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
    'total', v_total, 'hours', v_hours,
    'ndis_claim_created', v_claim_created, 'claim_error', v_claim_error,
    'budget_debited', v_debited, 'remittance_created', v_remit);
end; $function$;
