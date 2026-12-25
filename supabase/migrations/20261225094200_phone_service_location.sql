-- Q32: the worker's phone follows a shift's service location (#182).
--
-- WHY. #182 (20261223232400_shift_service_location.sql) lets the office record that an NDIS shift happens
-- somewhere other than the participant's address (client_shifts.service_postcode / service_locality) and
-- prices claims there. The phone app ignored it: Today and the shift screen showed the participant's home
-- address as where to go, and check-in measured the geofence from the participant's own pin, so a worker
-- checking in at the recorded place was refused (and a geofence violation recorded against a correct
-- visit), or the check-in button never unlocked.
--
-- WHAT
-- 1. worker_mobile_get_shift returns service_place (suburb and postcode) when the shift has a service
--    location, and then no home pin (client.lat / client.lng null).
-- 2. worker_mobile_get_today_shifts gains a service_place column, with the home pin null the same way. A
--    function returning a table can't change its columns in place, so it is dropped and made again with
--    the same grants.
-- 3. worker_mobile_check_in does not fence on the participant's pin for a shift with a service location:
--    there is no pin for the recorded place (it is a postcode and suburb), so no geofence violation is
--    recorded against a visit there. The worker's position is still required and stored with the
--    check-in. A worker cannot set or change a shift's service location (tg_client_shift_worker_pay_guard,
--    #182), so a worker cannot use this to get round the fence. It is patched in place (see below).
-- 4. The phone's week list (worker_mobile_get_upcoming), offers (worker_mobile_get_offers, _offers_detail)
--    and board (worker_mobile_get_board) name the place, and the offer detail sends no home pin for it.
-- 5. _sub_visit_geofence (a subcontractor visit's location check) does not measure such a visit from the home
--    pin: like a client with no pin it reports 'no_location', not 'outside' (it is still not invoiced on its
--    location; that needs a pinned service location or the office's confirmation).
-- The service location's reason (service_location_reason) is not sent to the phone.
-- worker_mobile_get_shift, _get_today_shifts and the functions in 4-5 are written in full from their live
-- definitions; no other change to them is pending.

begin;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_shift(_session_token text, _shift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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
    -- Where the support happens when it is not the participant's address (#182): suburb and postcode.
    'service_place', case when s.service_postcode is not null then nullif(concat_ws(' ', nullif(btrim(s.service_locality), ''), s.service_postcode), '') end,
    'client', jsonb_build_object(
      'name', c.name,
      'first', coalesce(nullif(btrim(c.preferred_name), ''), split_part(btrim(coalesce(c.name, '')), ' ', 1)),
      'address', nullif(concat_ws(', ', nullif(btrim(c.address), ''), nullif(btrim(c.city), '')), ''),
      'address_short', nullif(btrim(c.address), ''),
      -- No home pin when the support happens elsewhere: the phone neither fences on it nor shows a distance to it.
      'lat', case when s.service_postcode is null then c.latitude end,
      'lng', case when s.service_postcode is null then c.longitude end,
      'radius_m', coalesce(c.geofence_radius_meters, 100),
      'about', nullif(concat_ws(' · ',
                 case when c.date_of_birth is not null then extract(year from age(s.shift_date, c.date_of_birth))::int::text end,
                 nullif(btrim(c.primary_disability), ''),
                 case when coalesce(c.segment, 'ndis') = 'ndis' and c.ndis_number_mask is not null then 'NDIS ' || c.ndis_number_mask end,
                 case when c.segment = 'aged_care' and nullif(btrim(c.support_level), '') is not null then btrim(c.support_level) end), ''),
      'about_detail', nullif(concat_ws(' ',
                 case when nullif(btrim(c.primary_language), '') is not null and lower(btrim(c.primary_language)) <> 'english'
                      then 'Speaks ' || btrim(c.primary_language) || ' first' || case when c.requires_interpreter then ' — interpreter required.' else '.' end end,
                 nullif(btrim(c.cultural_considerations), ''),
                 nullif(btrim(c.notes), '')), ''),
      'contact_preference', c.contact_channel_preference,
      'contact_preference_note', nullif(btrim(c.contact_preference_note), '')),
    'alerts', case when c.id is null or c.tenant_id is distinct from s.tenant_id
                     or not public._client_alert_worker_for(_session.employee_id, c.id) then '[]'::jsonb
                   else public._client_alert_items(c.id, s.shift_date, true) end,
    'tasks', v_tasks,
    'medications', v_meds,
    'km_rate', public.ato_km_rate(s.shift_date),
    'schads_level', coalesce(s.schads_level, (select schads_level from public.employees where id = _session.employee_id)),
    'coordinator', v_coord
  );
end; $function$;
comment on function public.worker_mobile_get_shift(text, uuid) is
  'Worker phone: one of the worker''s shifts. service_place is where the support happens when it is not the '
  'participant''s address (#182); then the home pin is not sent.';

drop function if exists public.worker_mobile_get_today_shifts(text);
CREATE FUNCTION public.worker_mobile_get_today_shifts(_session_token text)
 RETURNS TABLE(id uuid, shift_date date, start_time time without time zone, end_time time without time zone, notes text, status text, client_id uuid, client_name text, client_address text, service text, funding_tag text, client_lat double precision, client_lng double precision, radius_m integer, checked_in_at timestamp with time zone, checked_out_at timestamp with time zone, worked_hours numeric, mileage_km numeric, ref text, service_place text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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
         case when cs.service_postcode is null then c.latitude end, case when cs.service_postcode is null then c.longitude end,
         coalesce(c.geofence_radius_meters, 100),
         a.check_in, a.check_out, a.worked_hours, cs.mileage_km, public._shift_ref(cs.id),
         case when cs.service_postcode is not null then nullif(concat_ws(' ', nullif(btrim(cs.service_locality), ''), cs.service_postcode), '') end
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
end; $function$;
revoke all on function public.worker_mobile_get_today_shifts(text) from public;
grant execute on function public.worker_mobile_get_today_shifts(text) to anon, authenticated, service_role;
comment on function public.worker_mobile_get_today_shifts(text) is
  'Worker phone: today''s shifts. service_place is where the support happens when it is not the '
  'participant''s address (#182); then the home pin is not sent.';

-- worker_mobile_check_in is patched in place (two anchors, after line-ending normalisation), so it composes with
-- other in-place changes to it in either order (SEC7A2's one-open-record refusal, 20261225014700); re-running
-- it is a no-op.
do $q32$
declare
  v_fn regprocedure := 'public.worker_mobile_check_in(text,uuid,double precision,double precision)'::regprocedure;
  v_def text := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  a1 text := E'  select id, client_id, tenant_id, employee_id, shift_date, status into _shift\n';
  r1 text := E'  select id, client_id, tenant_id, employee_id, shift_date, status, service_postcode into _shift\n';
  a2 text := E'  if _c.latitude is not null and _c.longitude is not null then\n';
  r2 text := E'  -- 20261225094200 (Q32): a shift the office records as happening away from the participant\'s address (#182:\n'
          || E'  -- a service postcode) has no pin there, so it is not fenced on the home pin; the worker\'s position is\n'
          || E'  -- still required, and stored with the check-in.\n'
          || E'  if _shift.service_postcode is not null and (_lat is null or _lng is null) then raise exception \'location_required\'; end if;\n'
          || E'  if _c.latitude is not null and _c.longitude is not null and _shift.service_postcode is null then\n';
begin
  if position('20261225094200 (Q32)' in v_def) > 0 then
    return;
  end if;
  -- Each anchor exactly once, so the change goes where it is meant to.
  if (length(v_def) - length(replace(v_def, a1, ''))) <> length(a1)
     or (length(v_def) - length(replace(v_def, a2, ''))) <> length(a2) then
    raise exception 'worker_mobile_check_in: an anchor for 20261225094200 was not found exactly once; check the live definition';
  end if;
  execute replace(replace(v_def, a1, r1), a2, r2);
  -- Read back: the function now carries the change.
  if position('20261225094200 (Q32)' in replace(pg_get_functiondef(v_fn), E'\r\n', E'\n')) = 0 then
    raise exception 'worker_mobile_check_in: 20261225094200 did not take';
  end if;
end $q32$;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_upcoming(_session_token text, _days integer DEFAULT 14)
 RETURNS TABLE(id uuid, shift_date date, start_time time without time zone, end_time time without time zone, status text, client_id uuid, client_name text, suburb text, title text, checked_in boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select s.id, s.shift_date, s.start_time, s.end_time, s.status, s.client_id, c.name, coalesce(case when s.service_postcode is not null then nullif(concat_ws(' ', nullif(btrim(s.service_locality), ''), s.service_postcode), '') end, c.city), s.title,
         exists (select 1 from public.client_attendance a where a.shift_id = s.id and a.employee_id = _session.employee_id and a.check_out is null)
    from public.client_shifts s
    left join public.clients c on c.id = s.client_id
   where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id
     and s.shift_date between current_date and current_date + least(greatest(coalesce(_days, 14), 1), 60)
     and coalesce(s.status, '') not in ('cancelled')
   order by s.shift_date, s.start_time
   limit 200;
end; $function$;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_offers(_session_token text)
 RETURNS TABLE(id uuid, shift_id uuid, shift_date date, start_time time without time zone, end_time time without time zone, suburb text, title text, note text, expires_at timestamp with time zone, offered_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select o.id, o.shift_id, s.shift_date, s.start_time, s.end_time, coalesce(case when s.service_postcode is not null then nullif(concat_ws(' ', nullif(btrim(s.service_locality), ''), s.service_postcode), '') end, c.city), s.title, o.note, o.expires_at, o.offered_at
    from public.shift_offers o
    join public.client_shifts s on s.id = o.shift_id
    left join public.clients c on c.id = s.client_id
   where o.offered_to_employee_id = _session.employee_id and o.tenant_id = _session.tenant_id
     and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())
   order by s.shift_date, s.start_time;
end; $function$;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_offers_detail(_session_token text)
 RETURNS TABLE(id uuid, shift_id uuid, shift_date date, start_time time without time zone, end_time time without time zone, client_name text, service text, funding_tag text, rate numeric, client_lat double precision, client_lng double precision, suburb text, note text, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select o.id, o.shift_id, s.shift_date, s.start_time, s.end_time, c.name,
         coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')),
         public._shift_funding_tag(coalesce(s.segment, c.segment), s.ndis_support_item_number, c.support_level),
         public._worker_day_rate(_session.employee_id, s.shift_date),
         case when s.service_postcode is null then c.latitude end, case when s.service_postcode is null then c.longitude end,
         coalesce(case when s.service_postcode is not null then nullif(concat_ws(' ', nullif(btrim(s.service_locality), ''), s.service_postcode), '') end, nullif(btrim(c.city), '')), o.note, o.expires_at
    from public.shift_offers o
    join public.client_shifts s on s.id = o.shift_id
    left join public.clients c on c.id = s.client_id
   where o.offered_to_employee_id = _session.employee_id and o.tenant_id = _session.tenant_id
     and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())
   order by s.shift_date, s.start_time;
end; $function$;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_board(_session_token text)
 RETURNS TABLE(stage text, ref_id uuid, shift_date date, start_time time without time zone, end_time time without time zone, label text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select 'offered'::text, o.id, s.shift_date, s.start_time, s.end_time, coalesce(s.title, case when s.service_postcode is not null then nullif(concat_ws(' ', nullif(btrim(s.service_locality), ''), s.service_postcode), '') end, c.city, 'Shift offer')
    from public.shift_offers o join public.client_shifts s on s.id = o.shift_id left join public.clients c on c.id = s.client_id
   where o.offered_to_employee_id = _session.employee_id and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())
  union all
  select case when s.status = 'in_progress' then 'in_progress'
              when s.status = 'completed' and exists (
                select 1 from public.payslips p where p.employee_id = _session.employee_id
                  and s.shift_date between p.period_start and p.period_end
                  and (p.status = 'paid' or p.paid_at is not null)) then 'paid'
              when s.status = 'completed' then 'submitted'
              else 'accepted' end,
         s.id, s.shift_date, s.start_time, s.end_time, coalesce(c.name, s.title, 'Shift')
    from public.client_shifts s left join public.clients c on c.id = s.client_id
   where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id
     and coalesce(s.status, '') not in ('cancelled')
     and s.shift_date between current_date - 28 and current_date + 14
  order by 3, 4
  limit 300;
end; $function$;

CREATE OR REPLACE FUNCTION public._sub_visit_geofence(_shift_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare a record; c record; v_dist double precision;
begin
  select att.check_in, att.check_in_lat, att.check_in_lng into a
    from public.client_attendance att
   where att.shift_id = _shift_id and att.check_in is not null
   order by att.check_in desc limit 1;
  if a.check_in is null then return 'no_check_in'; end if;
  -- Always measured from the recorded coordinates: is_within_geofence is writable by the
  -- subcontractor's own staff, so it is never trusted for billing.
  select cl.latitude, cl.longitude, coalesce(cl.geofence_radius_meters, 100) as radius, s.service_postcode into c
    from public.client_shifts s join public.clients cl on cl.id = s.client_id where s.id = _shift_id;
  -- A visit the office records as happening away from the participant's address (#182) has no pin to measure
  -- from: like a client with no pin, it is not verified by location (20261225094200).
  if c.latitude is null or c.longitude is null or c.service_postcode is not null
     or a.check_in_lat is null or a.check_in_lng is null then
    return 'no_location';
  end if;
  v_dist := 6371000 * 2 * asin(sqrt(
              power(sin(radians(a.check_in_lat - c.latitude) / 2), 2)
              + cos(radians(c.latitude)) * cos(radians(a.check_in_lat)) * power(sin(radians(a.check_in_lng - c.longitude) / 2), 2)));
  return case when v_dist <= c.radius then 'verified' else 'outside' end;
end; $function$;

commit;
