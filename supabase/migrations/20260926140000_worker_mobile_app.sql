-- WORKER MOBILE APP — Worker design (the /m shell). The mobile app signs in with a PIN-backed
-- session token, not a Supabase login, so every read and write is a SECURITY DEFINER function
-- keyed on worker_mobile_validate_session(). This adds what the design's Today / Work / completion
-- screens need, and closes two gaps where mobile was weaker than the /worker web portal:
--
--   * check-in now applies the SAME screening/compliance gate the roster uses
--     (worker_compliance_gap on the day of work — a clearance that lapsed after rostering blocks
--     check-in) and the client's geofence (location required when one is set; a check-in outside
--     it is refused, logged to geofence_violations and raised as a shift alert).
--   * accept/decline of shift offers runs the same rules as respond_shift_offer.

-- ── 1. check-in with the compliance gate and geofence ───────────────────────────────────────────
-- Returns {ok, attendance_id} or, for a check-in outside the geofence, {ok:false, reason, distance,
-- radius} — returned rather than raised so the violation log and the manager's alert are kept.
create or replace function public.worker_mobile_check_in(_session_token text, _shift_id uuid,
  _lat double precision default null, _lng double precision default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; _shift record; _att_id uuid; _gap text; _c record; _dist double precision; _radius integer;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;

  select id, client_id, tenant_id, employee_id, shift_date, status into _shift
  from public.client_shifts
  where id = _shift_id and tenant_id = _session.tenant_id and employee_id = _session.employee_id;
  if _shift.id is null then raise exception 'Shift not found for this worker'; end if;
  if _shift.status in ('cancelled', 'completed') then raise exception 'shift_closed'; end if;

  -- Idempotent: reuse an already-open attendance for this shift.
  select id into _att_id from public.client_attendance
   where shift_id = _shift_id and employee_id = _session.employee_id and check_out is null
   order by check_in desc limit 1;
  if _att_id is not null then return jsonb_build_object('ok', true, 'attendance_id', _att_id); end if;

  _gap := public.worker_compliance_gap(_session.employee_id, current_date);
  if _gap is not null then raise exception 'compliance_blocked:%', _gap; end if;

  select latitude, longitude, coalesce(geofence_radius_meters, 100) as radius into _c
    from public.clients where id = _shift.client_id;
  if _c.latitude is not null and _c.longitude is not null then
    if _lat is null or _lng is null then raise exception 'location_required'; end if;
    _dist := 6371000 * 2 * asin(sqrt(
               power(sin(radians(_lat - _c.latitude) / 2), 2)
               + cos(radians(_c.latitude)) * cos(radians(_lat)) * power(sin(radians(_lng - _c.longitude) / 2), 2)));
    _radius := _c.radius;
    if _dist > _radius then
      insert into public.geofence_violations (tenant_id, shift_id, employee_id, client_id, worker_lat, worker_lng,
                                              client_lat, client_lng, distance_meters, allowed_radius_meters, action_taken)
      values (_shift.tenant_id, _shift_id, _session.employee_id, _shift.client_id, _lat, _lng,
              _c.latitude, _c.longitude, round(_dist::numeric), _radius, 'blocked');
      begin
        perform public._raise_shift_alert(_shift.tenant_id, _shift_id, _shift.client_id, _session.employee_id,
          'geofence_violation', 'high', 'Geofence Violation — Check-in Blocked',
          format('Worker attempted check-in %sm from client (allowed: %sm) from the mobile app.', round(_dist::numeric), _radius));
      exception when others then null;
      end;
      return jsonb_build_object('ok', false, 'reason', 'outside_geofence', 'distance', round(_dist::numeric), 'radius', _radius);
    end if;
  end if;

  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  values (_shift.tenant_id, _shift.client_id, _session.employee_id, _shift_id, now(), _lat, _lng)
  returning id into _att_id;

  update public.client_shifts set status = 'in_progress', updated_at = now() where id = _shift_id;
  return jsonb_build_object('ok', true, 'attendance_id', _att_id);
end; $$;
revoke all on function public.worker_mobile_check_in(text, uuid, double precision, double precision) from public;
grant execute on function public.worker_mobile_check_in(text, uuid, double precision, double precision) to anon, authenticated;

-- The original entry point (installed apps still call it) now applies the same gates.
create or replace function public.worker_mobile_clock_in(_session_token text, _shift_id uuid,
  _lat double precision default null, _lng double precision default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare r jsonb;
begin
  r := public.worker_mobile_check_in(_session_token, _shift_id, _lat, _lng);
  if not (r->>'ok')::boolean then raise exception 'outside_geofence:%:%', r->>'distance', r->>'radius'; end if;
  return (r->>'attendance_id')::uuid;
end; $$;
revoke all on function public.worker_mobile_clock_in(text, uuid, double precision, double precision) from public;
grant execute on function public.worker_mobile_clock_in(text, uuid, double precision, double precision) to anon, authenticated;

-- ── 2. roster (upcoming shifts) ─────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_upcoming(_session_token text, _days integer default 14)
returns table(id uuid, shift_date date, start_time time, end_time time, status text, client_id uuid, client_name text,
              suburb text, title text, checked_in boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select s.id, s.shift_date, s.start_time, s.end_time, s.status, s.client_id, c.name, c.city, s.title,
         exists (select 1 from public.client_attendance a where a.shift_id = s.id and a.employee_id = _session.employee_id and a.check_out is null)
    from public.client_shifts s
    left join public.clients c on c.id = s.client_id
   where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id
     and s.shift_date between current_date and current_date + least(greatest(coalesce(_days, 14), 1), 60)
     and coalesce(s.status, '') not in ('cancelled')
   order by s.shift_date, s.start_time
   limit 200;
end; $$;
revoke all on function public.worker_mobile_get_upcoming(text, integer) from public;
grant execute on function public.worker_mobile_get_upcoming(text, integer) to anon, authenticated;

-- ── 3. shift offers ─────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_offers(_session_token text)
returns table(id uuid, shift_id uuid, shift_date date, start_time time, end_time time, suburb text, title text,
              note text, expires_at timestamptz, offered_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select o.id, o.shift_id, s.shift_date, s.start_time, s.end_time, c.city, s.title, o.note, o.expires_at, o.offered_at
    from public.shift_offers o
    join public.client_shifts s on s.id = o.shift_id
    left join public.clients c on c.id = s.client_id
   where o.offered_to_employee_id = _session.employee_id and o.tenant_id = _session.tenant_id
     and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())
   order by s.shift_date, s.start_time;
end; $$;
revoke all on function public.worker_mobile_get_offers(text) from public;
grant execute on function public.worker_mobile_get_offers(text) to anon, authenticated;

-- The web portal's respond_shift_offer identifies the worker from auth.uid(); the mobile app from
-- its session. Both now run the same rules.
create or replace function public._respond_shift_offer_as(v_emp uuid, v_uid uuid, p_offer_id uuid, p_accept boolean)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare o public.shift_offers; s public.client_shifts;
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
end; $$;
revoke all on function public._respond_shift_offer_as(uuid, uuid, uuid, boolean) from public, anon, authenticated;

create or replace function public.respond_shift_offer(p_offer_id uuid, p_accept boolean)
returns jsonb language sql security definer set search_path to 'public', 'pg_catalog' as $$
  select public._respond_shift_offer_as(public.my_employee_id(), auth.uid(), p_offer_id, p_accept);
$$;
revoke all on function public.respond_shift_offer(uuid, boolean) from public, anon;
grant execute on function public.respond_shift_offer(uuid, boolean) to authenticated;

create or replace function public.worker_mobile_respond_offer(_session_token text, _offer_id uuid, _accept boolean)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_uid uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;
  return public._respond_shift_offer_as(_session.employee_id, v_uid, _offer_id, _accept);
end; $$;
revoke all on function public.worker_mobile_respond_offer(text, uuid, boolean) from public;
grant execute on function public.worker_mobile_respond_offer(text, uuid, boolean) to anon, authenticated;

-- ── 4. alerts for Today: expiring documents and cancellation pay ─────────────────────────────────
create or replace function public.worker_mobile_get_alerts(_session_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_docs jsonb; v_cancel jsonb; v_gap text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_gap := public.worker_compliance_gap(_session.employee_id, current_date);
  select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'expiry_date', d.expiry_date,
                                               'days', d.expiry_date - current_date) order by d.expiry_date), '[]'::jsonb)
    into v_docs
    from (select coalesce(nullif(replace(q.qualification_type::text, '_', ' '), ''), 'Document') as name, q.expiry_date
            from public.employee_qualifications q
           where q.employee_id = _session.employee_id and q.expiry_date is not null
             and q.deleted_at is null and q.expiry_date <= current_date + 30) d;
  -- Cancellation pay owed to this worker (SCHADS short-notice cancellation), newest first.
  select coalesce(jsonb_agg(jsonb_build_object('shift_date', p.shift_date, 'client', c.name, 'hours', p.hours,
                                               'amount_estimate', p.amount_estimate, 'status', p.status) order by p.shift_date desc), '[]'::jsonb)
    into v_cancel
    from public.cancellation_pay_items p
    left join public.client_shifts s on s.id = p.shift_id
    left join public.clients c on c.id = s.client_id
   where p.employee_id = _session.employee_id and p.tenant_id = _session.tenant_id
     and p.shift_date >= current_date - 30
     and coalesce(p.status, '') not in ('superseded', 'void', 'cancelled');
  return jsonb_build_object('compliance_gap', v_gap, 'documents', v_docs, 'cancellations', v_cancel);
end; $$;
revoke all on function public.worker_mobile_get_alerts(text) from public;
grant execute on function public.worker_mobile_get_alerts(text) to anon, authenticated;

-- ── 5. completion: note, wellbeing, travel, declaration, optional incident ──────────────────────
-- Wraps worker_mobile_clock_out (hours, billing) and records the structured parts of the design's
-- completion wizard. An incident goes into the incident register as needing triage, so the
-- existing routing (reportable clocks, regulator notification) applies unchanged.
create or replace function public.worker_mobile_complete_shift(
  _session_token text, _shift_id uuid, _lat double precision, _lng double precision,
  _note text, _wellbeing jsonb default '{}'::jsonb, _km numeric default null, _declared boolean default false,
  _incident jsonb default null
) returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; _shift record; v_hours numeric; v_wb text; v_note_id uuid; v_inc_id uuid; v_sev text; v_program text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not coalesce(_declared, false) then raise exception 'declaration_required'; end if;
  if length(btrim(coalesce(_note, ''))) < 20 then raise exception 'note_too_short'; end if;
  if _km is not null and (_km < 0 or _km > 1000) then raise exception 'invalid_km'; end if;
  if _incident is not null and length(btrim(coalesce(_incident->>'description', ''))) < 20 then raise exception 'incident_description_too_short'; end if;

  select s.id, s.client_id, s.tenant_id, c.segment into _shift
    from public.client_shifts s left join public.clients c on c.id = s.client_id
   where s.id = _shift_id and s.tenant_id = _session.tenant_id and s.employee_id = _session.employee_id;
  if _shift.id is null then raise exception 'Shift not found for this worker'; end if;

  v_hours := public.worker_mobile_clock_out(_session_token, _shift_id, _lat, _lng, _note);

  if _km is not null then
    update public.client_shifts set mileage_km = _km, updated_at = now() where id = _shift_id;
  end if;

  v_wb := nullif(concat_ws(' · ',
            case when _wellbeing ? 'mood' then 'mood ' || (_wellbeing->>'mood') end,
            case when _wellbeing ? 'meals' then 'meals ' || (_wellbeing->>'meals') end,
            case when _wellbeing ? 'mobility' then 'mobility ' || (_wellbeing->>'mobility') end), '');
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, shift_id)
  values (_shift.tenant_id, _shift.client_id, _session.employee_id::text, 'progress',
          btrim(_note) || coalesce(e'\n\nWellbeing: ' || v_wb, ''), _shift_id)
  returning id into v_note_id;

  if _incident is not null then
    v_sev := case lower(coalesce(_incident->>'severity', 'minor'))
               when 'reportable' then 'critical' when 'moderate' then 'medium' else 'low' end;
    v_program := case _shift.segment when 'aged_care' then 'aged_care' when 'childcare' then 'childcare' else 'ndis' end;
    insert into public.incidents (tenant_id, client_id, shift_id, employee_id, incident_type, severity, description,
                                  status, reported_at, occurred_at, became_aware_at, program, triage_status, source)
    values (_shift.tenant_id, _shift.client_id, _shift_id, _session.employee_id,
            coalesce(nullif(_incident->>'type', ''), 'other'), v_sev, btrim(_incident->>'description'),
            'open', now(), coalesce((_incident->>'occurred_at')::timestamptz, now()), now(), v_program, 'needs_triage', 'worker_mobile')
    returning id into v_inc_id;
  end if;

  return jsonb_build_object('hours', v_hours, 'note_id', v_note_id, 'incident_id', v_inc_id);
end; $$;
revoke all on function public.worker_mobile_complete_shift(text, uuid, double precision, double precision, text, jsonb, numeric, boolean, jsonb) from public;
grant execute on function public.worker_mobile_complete_shift(text, uuid, double precision, double precision, text, jsonb, numeric, boolean, jsonb) to anon, authenticated;
