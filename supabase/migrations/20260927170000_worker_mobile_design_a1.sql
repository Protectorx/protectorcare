-- WORKER APP to the Worker design, part A1: the data behind Today, check-in, on-shift, the
-- completion wizard and the checkout summary.
--
-- * worker_mobile_get_today_shifts: today in the organisation's timezone (was the UTC date, so
--   Australian workers saw yesterday's shifts until 10–11 am), plus what the Today cards show —
--   service, funding tag ("NDIS · Core", "Aged Care · HCP L4"), the geofence point, check-in /
--   check-out times and the timesheet reference.
-- * worker_mobile_get_shift: one shift for the check-in, on-shift and wizard screens — the client
--   "About" card, the rostered supports from the care plan, scheduled medication, the km rate and
--   the coordinator who is told on completion.
-- * worker_mobile_complete_shift: records which rostered supports were delivered (a reason is
--   required for any not delivered), the medication outcome and whether the client was
--   transported; tells the client's coordinator; returns what happened for the checkout screen.

create or replace function public._shift_ref(_shift_id uuid)
returns text language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select 'TS-' || upper(substr(replace(_shift_id::text, '-', ''), 1, 4));
$$;

-- "NDIS · Core" / "NDIS · Capacity Building" / "Aged Care · HCP L4" / segment name.
create or replace function public._shift_funding_tag(_segment text, _item text, _support_level text)
returns text language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select case
    when coalesce(_segment, 'ndis') = 'ndis' then 'NDIS' || coalesce(' · ' || case
         when _item ~ '^0[1-4]_' then 'Core'
         when _item ~ '^0[56]_' then 'Capital'
         when _item ~ '^(0[7-9]|1[0-5])_' then 'Capacity Building' end, '')
    when _segment = 'aged_care' then 'Aged Care' || coalesce(' · ' || nullif(btrim(_support_level), ''), '')
    when _segment = 'childcare' then 'Early Learning'
    else initcap(replace(_segment, '_', ' ')) end;
$$;

drop function if exists public.worker_mobile_get_today_shifts(text);
create function public.worker_mobile_get_today_shifts(_session_token text)
returns table(id uuid, shift_date date, start_time time, end_time time, notes text, status text,
              client_id uuid, client_name text, client_address text, service text, funding_tag text,
              client_lat double precision, client_lng double precision, radius_m integer,
              checked_in_at timestamptz, checked_out_at timestamptz, worked_hours numeric,
              mileage_km numeric, ref text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_today date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  return query
  select cs.id, cs.shift_date, cs.start_time, cs.end_time, cs.notes, cs.status,
         c.id, c.name, nullif(concat_ws(', ', nullif(btrim(c.address), ''), nullif(btrim(c.city), '')), ''),
         coalesce(nullif(btrim(cs.service_type), ''), nullif(btrim(cs.title), '')),
         public._shift_funding_tag(coalesce(cs.segment, c.segment), cs.ndis_support_item_number, c.support_level),
         c.latitude, c.longitude, coalesce(c.geofence_radius_meters, 100),
         a.check_in, a.check_out, a.worked_hours, cs.mileage_km, public._shift_ref(cs.id)
    from public.client_shifts cs
    left join public.clients c on c.id = cs.client_id
    left join lateral (
      select x.check_in, x.check_out, x.worked_hours from public.client_attendance x
       where x.shift_id = cs.id and x.employee_id = _session.employee_id
       order by x.check_in desc limit 1) a on true
   where cs.tenant_id = _session.tenant_id
     and cs.employee_id = _session.employee_id
     and cs.shift_date = v_today
   order by cs.start_time asc;
end; $$;
revoke all on function public.worker_mobile_get_today_shifts(text) from public;
grant execute on function public.worker_mobile_get_today_shifts(text) to anon, authenticated;

create or replace function public.worker_mobile_get_shift(_session_token text, _shift_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; s record; c record; v_plan uuid; v_tasks jsonb; v_meds jsonb; v_coord text; v_att record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;

  select * into s from public.client_shifts
   where id = _shift_id and tenant_id = _session.tenant_id and employee_id = _session.employee_id;
  if s.id is null then raise exception 'Shift not found for this worker'; end if;
  select * into c from public.clients where id = s.client_id;

  -- Rostered supports: the shift's care plan, else the client's current active plan.
  v_plan := coalesce(s.care_plan_id, (
    select cp.id from public.care_plans cp
     where cp.client_id = s.client_id and coalesce(cp.review_status, 'active') = 'active' and coalesce(cp.status, 'active') = 'active'
       and (cp.plan_end_date is null or cp.plan_end_date >= s.shift_date)
     order by cp.plan_start_date desc nulls last limit 1));
  select coalesce(jsonb_agg(label order by ord), '[]'::jsonb) into v_tasks from (
    select distinct on (lower(label)) label, ord from (
      select coalesce(nullif(btrim(sp.description), ''), sp.support_category) as label, sp.created_at as ord
        from public.care_plan_supports sp
       where sp.care_plan_id = v_plan and coalesce(sp.review_status, 'active') = 'active'
    ) x where label is not null order by lower(label), ord
  ) t;
  if jsonb_array_length(v_tasks) = 0 and coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')) is not null then
    v_tasks := jsonb_build_array(coalesce(nullif(btrim(s.service_type), ''), btrim(s.title)));
  end if;

  select coalesce(jsonb_agg(concat_ws(' ', m.medication_name, nullif(btrim(m.dosage), '')) || coalesce(' (' || nullif(btrim(m.frequency), '') || ')', '')
                            order by m.medication_name), '[]'::jsonb) into v_meds
    from public.medications m
   where m.client_id = s.client_id and coalesce(m.is_active, true) and not coalesce(m.is_prn, false)
     and (m.end_date is null or m.end_date >= s.shift_date) and (m.start_date is null or m.start_date <= s.shift_date);

  select p.full_name into v_coord
    from public.coordinator_assignments ca join public.profiles p on p.id = ca.user_id
   where ca.client_id = s.client_id and ca.is_active order by ca.created_at limit 1;

  select check_in, check_out into v_att from public.client_attendance
   where shift_id = s.id and employee_id = _session.employee_id order by check_in desc limit 1;

  return jsonb_build_object(
    'id', s.id, 'shift_date', s.shift_date, 'start_time', s.start_time, 'end_time', s.end_time, 'status', s.status,
    'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')),
    'funding_tag', public._shift_funding_tag(coalesce(s.segment, c.segment), s.ndis_support_item_number, c.support_level),
    'ref', public._shift_ref(s.id),
    'checked_in_at', v_att.check_in, 'checked_out_at', v_att.check_out,
    'client', jsonb_build_object(
      'name', c.name,
      'first', coalesce(nullif(btrim(c.preferred_name), ''), split_part(btrim(coalesce(c.name, '')), ' ', 1)),
      'address', nullif(concat_ws(', ', nullif(btrim(c.address), ''), nullif(btrim(c.city), '')), ''),
      'address_short', nullif(btrim(c.address), ''),
      'lat', c.latitude, 'lng', c.longitude, 'radius_m', coalesce(c.geofence_radius_meters, 100),
      'about', nullif(concat_ws(' · ',
                 case when c.date_of_birth is not null then extract(year from age(s.shift_date, c.date_of_birth))::int::text end,
                 nullif(btrim(c.primary_disability), ''),
                 case when coalesce(c.segment, 'ndis') = 'ndis' and c.ndis_number_mask is not null then 'NDIS ' || c.ndis_number_mask end,
                 case when c.segment = 'aged_care' and nullif(btrim(c.support_level), '') is not null then btrim(c.support_level) end), ''),
      'about_detail', nullif(concat_ws(' ',
                 case when nullif(btrim(c.primary_language), '') is not null and lower(btrim(c.primary_language)) <> 'english'
                      then 'Speaks ' || btrim(c.primary_language) || ' first' || case when c.requires_interpreter then ' — interpreter required.' else '.' end end,
                 nullif(btrim(c.cultural_considerations), ''),
                 nullif(btrim(c.notes), '')), '')),
    'tasks', v_tasks,
    'medications', v_meds,
    'km_rate', public.ato_km_rate(s.shift_date),
    'schads_level', coalesce(s.schads_level, (select schads_level from public.employees where id = _session.employee_id)),
    'coordinator', v_coord
  );
end; $$;
revoke all on function public.worker_mobile_get_shift(text, uuid) from public;
grant execute on function public.worker_mobile_get_shift(text, uuid) to anon, authenticated;

drop function if exists public.worker_mobile_complete_shift(text, uuid, double precision, double precision, text, jsonb, numeric, boolean, jsonb);
create function public.worker_mobile_complete_shift(
  _session_token text, _shift_id uuid, _lat double precision, _lng double precision,
  _note text, _wellbeing jsonb default '{}'::jsonb, _km numeric default null, _declared boolean default false,
  _incident jsonb default null, _supports jsonb default null, _missed_reason text default null,
  _medication text default null, _transported boolean default null
) returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; _shift record; v_hours numeric; v_wb text; v_note_id uuid; v_inc_id uuid; v_sev text; v_program text; v_rate numeric;
        v_done int := 0; v_total int := 0; v_missed text; v_extra text; v_coords int := 0; r record; v_first_coord text; v_level int;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not coalesce(_declared, false) then raise exception 'declaration_required'; end if;
  if length(btrim(coalesce(_note, ''))) < 20 then raise exception 'note_too_short'; end if;
  if _km is not null and (_km < 0 or _km > 1000) then raise exception 'invalid_km'; end if;
  if _incident is not null and length(btrim(coalesce(_incident->>'description', ''))) < 20 then raise exception 'incident_description_too_short'; end if;
  if _supports is not null and jsonb_typeof(_supports) <> 'array' then raise exception 'invalid_supports'; end if;

  if _supports is not null then
    select count(*), count(*) filter (where coalesce((x->>'done')::boolean, false)),
           string_agg(x->>'label', ', ') filter (where not coalesce((x->>'done')::boolean, false))
      into v_total, v_done, v_missed
      from jsonb_array_elements(_supports) x;
    if v_done < v_total and length(btrim(coalesce(_missed_reason, ''))) = 0 then raise exception 'missed_reason_required'; end if;
  end if;

  select s.id, s.client_id, s.tenant_id, s.shift_date, s.schads_level, c.segment, c.name as client_name into _shift
    from public.client_shifts s left join public.clients c on c.id = s.client_id
   where s.id = _shift_id and s.tenant_id = _session.tenant_id and s.employee_id = _session.employee_id;
  if _shift.id is null then raise exception 'Shift not found for this worker'; end if;

  v_hours := public.worker_mobile_clock_out(_session_token, _shift_id, _lat, _lng, _note);

  v_rate := public.ato_km_rate(_shift.shift_date);
  if _km is not null then
    update public.client_shifts set mileage_km = _km, updated_at = now() where id = _shift_id;
    if _km > 0 then
      insert into public.km_reimbursements (tenant_id, employee_id, shift_id, client_id, distance_km, rate_per_km, total_amount, idempotency_key)
      values (_shift.tenant_id, _session.employee_id, _shift_id, _shift.client_id, _km, v_rate, round(_km * v_rate, 2), 'km_' || _shift_id::text)
      on conflict (idempotency_key) do nothing;
    end if;
  end if;
  if _transported is not null then
    update public.client_shifts set allowances_json = coalesce(allowances_json, '{}'::jsonb) || jsonb_build_object('client_transported', _transported)
     where id = _shift_id;
  end if;

  v_wb := nullif(concat_ws(' · ',
            case when _wellbeing ? 'mood' then 'mood ' || (_wellbeing->>'mood') end,
            case when _wellbeing ? 'meals' then 'meals ' || (_wellbeing->>'meals') end,
            case when _wellbeing ? 'mobility' then 'mobility ' || (_wellbeing->>'mobility') end), '');
  v_extra := nullif(concat_ws(e'\n',
            case when v_total > 0 then 'Supports: ' || v_done || ' of ' || v_total || ' delivered'
                 || coalesce('. Not delivered: ' || v_missed || ' — ' || btrim(_missed_reason), '') || '.' end,
            case when nullif(btrim(_medication), '') is not null then 'Medication: ' || btrim(_medication) || '.' end,
            case when _transported then 'Client transported.' end), '');
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, shift_id)
  values (_shift.tenant_id, _shift.client_id, _session.employee_id::text, 'progress',
          btrim(_note) || coalesce(e'\n\nWellbeing: ' || v_wb, '') || coalesce(e'\n' || v_extra, ''), _shift_id)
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

  -- Tell the client's coordinator(s) the shift is done (and anything not delivered).
  for r in
    select ca.user_id, p.full_name from public.coordinator_assignments ca left join public.profiles p on p.id = ca.user_id
     where ca.client_id = _shift.client_id and ca.is_active and ca.tenant_id = _shift.tenant_id
  loop
    perform public._notify_user(_shift.tenant_id, r.user_id,
      'Shift completed — ' || coalesce(_shift.client_name, 'client'),
      coalesce(v_done || ' of ' || nullif(v_total, 0) || ' supports delivered', 'Progress note filed')
        || case when v_done < v_total then ' · reason: ' || btrim(_missed_reason) else '' end
        || case when v_inc_id is not null then ' · incident reported' else '' end,
      case when v_inc_id is not null or v_done < v_total then 'warning' else 'info' end,
      '/client-management?tab=notes');
    v_coords := v_coords + 1;
    v_first_coord := coalesce(v_first_coord, r.full_name);
  end loop;

  v_level := coalesce(_shift.schads_level, (select schads_level from public.employees where id = _session.employee_id));
  return jsonb_build_object('hours', v_hours, 'note_id', v_note_id, 'incident_id', v_inc_id,
    'ref', public._shift_ref(_shift_id), 'schads_level', v_level,
    'km', _km, 'km_amount', case when _km > 0 then round(_km * v_rate, 2) end,
    'supports_done', v_done, 'supports_total', v_total,
    'coordinator', v_first_coord, 'coordinators_notified', v_coords);
end; $$;
revoke all on function public.worker_mobile_complete_shift(text, uuid, double precision, double precision, text, jsonb, numeric, boolean, jsonb, jsonb, text, text, boolean) from public;
grant execute on function public.worker_mobile_complete_shift(text, uuid, double precision, double precision, text, jsonb, numeric, boolean, jsonb, jsonb, text, text, boolean) to anon, authenticated;

-- Brand for the app shell. The design: the provider's name, logo and colour apply once the
-- provider is fully onboarded and verified; until then the app shows ProtectorCare. The name and
-- logo come from the organisation / its invoice settings; the colour only when a registration is
-- verified.
create or replace function public.worker_mobile_get_brand(_session_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_name text; v_logo text; v_color text; v_verified boolean; v_first text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select coalesce(nullif(btrim(t.name), ''), 'ProtectorCare') into v_name from public.tenants t where t.id = _session.tenant_id;
  select nullif(btrim(logo_url), ''), nullif(btrim(brand_color), '') into v_logo, v_color
    from public.invoice_settings where tenant_id = _session.tenant_id;
  v_verified := exists (select 1 from public.tenant_registrations r
                         where r.tenant_id = _session.tenant_id and r.status = 'registered' and r.verified_at is not null);
  select split_part(btrim(coalesce(e.full_name, '')), ' ', 1) into v_first
    from public.employees e where e.id = _session.employee_id;
  return jsonb_build_object(
    'provider_name', case when v_verified then v_name else 'ProtectorCare' end,
    'logo_url', case when v_verified then v_logo end,
    'brand_color', case when v_verified and v_color ~ '^#[0-9a-fA-F]{6}$' then v_color end,
    'first_name', nullif(v_first, ''));
end; $$;
revoke all on function public.worker_mobile_get_brand(text) from public;
grant execute on function public.worker_mobile_get_brand(text) to anon, authenticated;

-- Today → "Later today": shifts the worker accepted from offers in the last 48 hours that are still
-- ahead ("Thu 14 Aug · 9:00 – 11:30 · New").
create or replace function public.worker_mobile_get_recent_accepts(_session_token text)
returns table(shift_id uuid, shift_date date, start_time time, end_time time, client_name text, service text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_today date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  return query
  select s.id, s.shift_date, s.start_time, s.end_time, c.name, coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''))
    from public.shift_offers o
    join public.client_shifts s on s.id = o.shift_id
    left join public.clients c on c.id = s.client_id
   where o.offered_to_employee_id = _session.employee_id and o.tenant_id = _session.tenant_id
     and o.status = 'accepted' and o.responded_at > now() - interval '48 hours'
     and s.shift_date > v_today and s.employee_id = _session.employee_id
   order by s.shift_date, s.start_time
   limit 5;
end; $$;
revoke all on function public.worker_mobile_get_recent_accepts(text) from public;
grant execute on function public.worker_mobile_get_recent_accepts(text) to anon, authenticated;
