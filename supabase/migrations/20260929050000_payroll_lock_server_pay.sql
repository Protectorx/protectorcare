-- Payroll lock after approval, manager/admin corrections, server-side worker pay.
--
-- A. Worker pay (shift_pay) is calculated on the SERVER. The browser used to price a completed shift
--    with the TypeScript SCHADS engine and INSERT shift_pay itself (falling back to $30/h when no award
--    rate resolved). Now:
--      * the SCHADS rules of src/lib/schads-engine.ts are ported to SQL (_schads_* functions below;
--        parity-tested against fixtures generated from the TS engine — supabase/tests/
--        schads_pay_parity_regression.sql and src/test/schads-parity.test.ts),
--      * _compute_shift_pay (SECURITY DEFINER) prices a shift from the award data in the database and
--        upserts shift_pay; an AFTER INSERT OR UPDATE OF status trigger on client_shifts runs it when a
--        shift becomes 'completed' (worker mobile clock-out, web completion wizard, staff status change,
--        a shift recorded as already completed),
--      * when no rate can be determined the row is written with pay_status = 'needs_review', zero pay
--        and the reason, and managers are notified — a rate is never invented,
--      * workers can no longer INSERT/UPDATE/DELETE shift_pay (staff_write_* restrictive policies,
--        the #36 model); workers keep SELECT of their own rows.
--    Deliberate differences from the browser path (documented in the release notes):
--      * the rate is resolved as at the SHIFT DATE (the TS used "today"),
--      * the worker with no SCHADS level anywhere is flagged for review (the TS assumed Level 2),
--      * a tenant still on provisional legacy_placeholder rates is flagged for review,
--      * sleepover active periods are banded in the TENANT timezone (the TS used the browser's),
--      * worked hours sum every closed attendance record linked to the shift (the TS took the latest),
--        and a rostered overnight span is measured across midnight (the TS returned 0.5h).
-- B. Payroll entries and run totals are immutable once the run is approved/processed/paid. Only
--    correct_payroll_entry (manager, company_admin, platform_admin) may change them, and every change is
--    recorded in payroll_entry_corrections (who, when, reason, before/after). An approved-but-unpaid run
--    is corrected in place; a PAID run is never edited — the correction becomes a pending adjustment
--    that apply_payroll_adjustments folds into the next draft pay run. The triggers accept a change
--    only while the transaction-local flag protectorcare.payroll_correction is on, which only the
--    correction RPC sets (same pattern as auditor_begin_session's protectorcare.auditor_self_service).
-- C. Anyone who notices a mismatch (staff, or the worker on their own entry) can flag a payroll entry;
--    flags are visible to managers on the run and are resolved by a correction or dismissed.

-- =====================================================================================================
-- A1. shift_pay: server-calculation columns, one row per shift, staff-only writes
-- =====================================================================================================
alter table public.shift_pay
  add column if not exists pay_status text not null default 'calculated',
  add column if not exists review_reason text,
  add column if not exists paid_hours numeric,
  add column if not exists min_engagement_topup_hours numeric not null default 0,
  add column if not exists min_engagement_topup_amount numeric not null default 0,
  add column if not exists hours_source text,
  add column if not exists calc_breakdown text,
  add column if not exists calc_detail jsonb not null default '{}'::jsonb,
  add column if not exists calc_version text,
  add column if not exists calculated_at timestamptz,
  add column if not exists calculated_by uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'shift_pay_pay_status_check' and conrelid = 'public.shift_pay'::regclass) then
    alter table public.shift_pay add constraint shift_pay_pay_status_check check (pay_status in ('calculated', 'needs_review'));
  end if;
  if exists (select 1 from public.shift_pay group by shift_id having count(*) > 1) then
    raise exception 'shift_pay has more than one row for a shift — resolve the duplicates before applying this migration';
  end if;
end $$;

create unique index if not exists shift_pay_shift_id_key on public.shift_pay (shift_id);
create index if not exists shift_pay_needs_review_idx on public.shift_pay (tenant_id) where pay_status = 'needs_review';

drop policy if exists staff_write_insert on public.shift_pay;
drop policy if exists staff_write_update on public.shift_pay;
drop policy if exists staff_write_delete on public.shift_pay;
create policy staff_write_insert on public.shift_pay as restrictive for insert to authenticated
  with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_update on public.shift_pay as restrictive for update to authenticated
  using (public.is_tenant_staff(auth.uid())) with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_delete on public.shift_pay as restrictive for delete to authenticated
  using (public.is_tenant_staff(auth.uid()));

-- =====================================================================================================
-- A2. SCHADS engine, ported from src/lib/schads-engine.ts (pure functions)
-- =====================================================================================================

-- "HH:MM[:SS]" -> minutes from midnight. TS: t.split(":").map(Number); (h ?? 0) * 60 + (m ?? 0).
create or replace function public._schads_hm_minutes(_t text)
returns integer language sql immutable
set search_path = public, pg_catalog
as $$
  select coalesce(nullif(split_part(coalesce(_t, ''), ':', 1), '')::int, 0) * 60
       + coalesce(nullif(split_part(coalesce(_t, ''), ':', 2), '')::int, 0)
$$;

-- computeLoadingMinutes: night [00:00,06:00), day [06:00,18:00), evening [18:00,24:00).
-- end <= start is an overnight span: [start, 24:00) + [00:00, end).
create or replace function public._schads_band_minutes(_start_min integer, _end_min integer,
  out night_minutes integer, out evening_minutes integer, out normal_minutes integer)
language plpgsql immutable
set search_path = public, pg_catalog
as $$
declare a int[]; b int[]; i int;
begin
  night_minutes := 0; evening_minutes := 0; normal_minutes := 0;
  if _end_min > _start_min then a := array[_start_min]; b := array[_end_min];
  else a := array[_start_min, 0]; b := array[1440, _end_min]; end if;
  for i in 1 .. array_length(a, 1) loop
    night_minutes   := night_minutes   + greatest(0, least(b[i], 360)  - greatest(a[i], 0));
    normal_minutes  := normal_minutes  + greatest(0, least(b[i], 1080) - greatest(a[i], 360));
    evening_minutes := evening_minutes + greatest(0, least(b[i], 1440) - greatest(a[i], 1080));
  end loop;
end $$;

-- getDayType: a listed public holiday wins, then Saturday / Sunday, else weekday.
create or replace function public._schads_day_type(_d date, _holidays date[])
returns text language sql immutable
set search_path = public, pg_catalog
as $$
  select case when _d = any(coalesce(_holidays, '{}'::date[])) then 'public_holiday'
              when extract(isodow from _d) = 6 then 'saturday'
              when extract(isodow from _d) = 7 then 'sunday'
              else 'weekday' end
$$;

create or replace function public._schads_money_text(_n numeric)
returns text language sql immutable
set search_path = public, pg_catalog
as $$ select to_char(round(coalesce(_n, 0), 2), 'FM999999990.00') $$;

-- calculateSchadsPay. _rate is a schads_pay_rates row as jsonb (to_jsonb(row)). Returns the
-- SchadsPayResult shape (camelCase keys) so the TS fixtures compare key-for-key.
create or replace function public._schads_calc_pay(
  _rate jsonb, _worked_hours numeric, _day_type text,
  _start_time text default '09:00', _end_time text default '17:00',
  _standard_day_hours numeric default 7.6,
  _is_sleepover boolean default false, _is_broken_shift boolean default false,
  _is_casual boolean default false, _casual_loading numeric default 0.25,
  _min_engagement_hours numeric default 2)
returns jsonb language plpgsql immutable
set search_path = public, pg_catalog
as $$
declare
  v_base numeric := (_rate->>'base_hourly_rate')::numeric;
  v_mult numeric := 1.0;
  v_casual_embedded boolean := coalesce(_rate->>'employment_type', '') = 'casual';
  v_casual numeric;
  v_night_min int; v_even_min int; v_norm_min int;
  v_span numeric; v_ratio numeric; v_night_h numeric; v_even_h numeric;
  v_normal numeric; v_ot numeric; v_eff numeric; v_base_pay numeric; v_nratio numeric;
  v_loading numeric; v_ot_amt numeric := 0; v_allow numeric := 0;
  v_top_h numeric := 0; v_top_amt numeric := 0; v_total numeric; v_paid numeric;
  v_sh int; v_eh int; v_timeband text; v_parts text[] := '{}';
  v_level int := coalesce((_rate->>'classification_level')::int, 0);
  v_pp int := coalesce((_rate->>'pay_point')::int, 1);
begin
  if v_base is null then raise exception 'schads rate has no base_hourly_rate'; end if;
  _worked_hours := coalesce(_worked_hours, 0);
  v_mult := case _day_type
              when 'saturday' then (_rate->>'saturday_multiplier')::numeric
              when 'sunday' then (_rate->>'sunday_multiplier')::numeric
              when 'public_holiday' then (_rate->>'public_holiday_multiplier')::numeric
              else 1.0 end;
  v_casual := case when _is_casual and not v_casual_embedded then _casual_loading else 0 end;

  select b.night_minutes, b.evening_minutes, b.normal_minutes into v_night_min, v_even_min, v_norm_min
    from public._schads_band_minutes(public._schads_hm_minutes(_start_time), public._schads_hm_minutes(_end_time)) b;
  v_span := v_night_min + v_even_min + v_norm_min;
  v_ratio := case when v_span > 0 then (_worked_hours * 60) / v_span else 0 end;
  v_night_h := (v_night_min * v_ratio) / 60;
  v_even_h := (v_even_min * v_ratio) / 60;

  v_normal := least(_worked_hours, _standard_day_hours);
  v_ot := greatest(0, _worked_hours - _standard_day_hours);
  v_eff := v_base * (v_mult + v_casual);
  v_base_pay := v_normal * v_eff;

  v_nratio := case when v_normal > 0 then v_normal / _worked_hours else 0 end;
  v_loading := (v_night_h * v_nratio) * v_base * (_rate->>'night_loading')::numeric
             + (v_even_h * v_nratio) * v_base * (_rate->>'evening_loading')::numeric;

  if v_ot > 0 then
    v_ot_amt := least(v_ot, 2) * v_base * (_rate->>'overtime_first_2h_multiplier')::numeric
              + greatest(0, v_ot - 2) * v_base * (_rate->>'overtime_after_2h_multiplier')::numeric;
  end if;

  if _is_sleepover then v_allow := v_allow + coalesce((_rate->>'sleepover_allowance')::numeric, 0); end if;
  if _is_broken_shift then v_allow := v_allow + coalesce((_rate->>'broken_shift_allowance')::numeric, 0); end if;

  if not _is_sleepover and _min_engagement_hours > 0 and _worked_hours > 0 and _worked_hours < _min_engagement_hours then
    v_top_h := _min_engagement_hours - _worked_hours;
    v_top_amt := v_top_h * v_eff;
  end if;
  v_paid := _worked_hours + v_top_h;
  v_total := v_base_pay + v_loading + v_ot_amt + v_allow + v_top_amt;

  -- breakdown text (informational; getTimeband is only used for this label)
  v_sh := coalesce(nullif(split_part(coalesce(_start_time, ''), ':', 1), '')::int, 0);
  v_eh := coalesce(nullif(split_part(coalesce(_end_time, ''), ':', 1), '')::int, 0);
  v_timeband := case when v_sh < 6 or v_eh <= 6 then 'night' when v_sh >= 18 or v_eh > 20 then 'evening' else 'normal' end;
  v_parts := v_parts || ('L' || v_level || '.' || v_pp || ': ' || to_char(round(v_normal, 1), 'FM999990.0') || 'h × $' || public._schads_money_text(v_eff));
  if _day_type <> 'weekday' then v_parts := v_parts || (_day_type || ' penalty ×' || trim_scale(v_mult)::text); end if;
  if _is_casual and not v_casual_embedded then v_parts := v_parts || ('casual +' || round(_casual_loading * 100)::text || '%');
  elsif v_casual_embedded then v_parts := v_parts || 'casual (award rate)'::text; end if;
  if v_loading > 0 then v_parts := v_parts || (v_timeband || ' loading +$' || public._schads_money_text(v_loading)); end if;
  if v_ot > 0 then v_parts := v_parts || ('OT ' || to_char(round(v_ot, 1), 'FM999990.0') || 'h +$' || public._schads_money_text(v_ot_amt)); end if;
  if v_allow > 0 then v_parts := v_parts || ('Allowances +$' || public._schads_money_text(v_allow)); end if;
  if v_top_h > 0 then
    v_parts := v_parts || ('min engagement ' || trim_scale(_min_engagement_hours)::text || 'h (+' || public._schads_money_text(v_top_h) || 'h $' || public._schads_money_text(v_top_amt) || ')');
  end if;

  return jsonb_build_object(
    'baseRate', v_base,
    'effectiveRate', round(v_eff, 6),
    'penaltyMultiplier', v_mult,
    'penaltyType', _day_type,
    'normalHours', round(v_normal, 6),
    'overtimeHours', round(v_ot, 6),
    'loadingAmount', round(v_loading, 6),
    'overtimeAmount', round(v_ot_amt, 6),
    'allowanceAmount', v_allow,
    'basePay', round(v_base_pay, 6),
    'totalPay', round(v_total, 2),
    'schadsLevel', v_level,
    'breakdown', array_to_string(v_parts, ' · '),
    'paidHours', round(v_paid, 2),
    'minEngagementTopUpHours', round(v_top_h, 2),
    'minEngagementTopUpAmount', round(v_top_amt, 2));
end $$;

-- computeSleepoverActiveBandsByDate: closed periods split at LOCAL midnight (in _tz), each piece
-- banded on whole clock minutes, per calendar date. Output {date: {nightHours, eveningHours,
-- normalHours, totalHours}}, each rounded to 2dp from minutes exactly like the TS.
create or replace function public._schads_sleepover_bands_by_date(_periods jsonb, _tz text)
returns jsonb language plpgsql stable
set search_path = public, pg_catalog
as $$
declare
  p jsonb; s timestamp; e timestamp; v_mid timestamp; pe timestamp; sm int; em int;
  v_n int; v_ev int; v_no int; k text; cur jsonb; acc jsonb := '{}'::jsonb; out_j jsonb := '{}'::jsonb;
begin
  for p in select x from jsonb_array_elements(coalesce(_periods, '[]'::jsonb)) x loop
    if p->>'end_ts' is null or p->>'start_ts' is null then continue; end if;
    if not ((p->>'end_ts')::timestamptz > (p->>'start_ts')::timestamptz) then continue; end if;
    s := (p->>'start_ts')::timestamptz at time zone _tz;
    e := (p->>'end_ts')::timestamptz at time zone _tz;
    while s < e loop
      v_mid := date_trunc('day', s) + interval '1 day';
      pe := least(v_mid, e);
      sm := extract(hour from s)::int * 60 + extract(minute from s)::int;
      if pe = v_mid then em := 1440;
      else em := extract(hour from pe)::int * 60 + extract(minute from pe)::int; end if;
      if pe = v_mid or sm <> em then
        select b.night_minutes, b.evening_minutes, b.normal_minutes into v_n, v_ev, v_no
          from public._schads_band_minutes(sm, em) b;
        k := to_char(s::date, 'YYYY-MM-DD');
        cur := coalesce(acc->k, '{"n":0,"e":0,"o":0}'::jsonb);
        acc := acc || jsonb_build_object(k, jsonb_build_object(
          'n', (cur->>'n')::int + v_n, 'e', (cur->>'e')::int + v_ev, 'o', (cur->>'o')::int + v_no));
      end if;
      s := pe;
    end loop;
  end loop;
  for k, cur in select key, value from jsonb_each(acc) loop
    out_j := out_j || jsonb_build_object(k, jsonb_build_object(
      'nightHours', round((cur->>'n')::numeric / 60, 2),
      'eveningHours', round((cur->>'e')::numeric / 60, 2),
      'normalHours', round((cur->>'o')::numeric / 60, 2),
      'totalHours', round(((cur->>'n')::numeric + (cur->>'e')::numeric + (cur->>'o')::numeric) / 60, 2)));
  end loop;
  return out_j;
end $$;

-- calculateSleepoverPayByDate: allowance once + each date's active hours at that date's day type.
create or replace function public._schads_calc_sleepover_by_date(
  _rate jsonb, _bands jsonb, _holidays date[], _is_casual boolean default false, _casual_loading numeric default 0.25)
returns jsonb language plpgsql immutable
set search_path = public, pg_catalog
as $$
declare
  v_base numeric := (_rate->>'base_hourly_rate')::numeric;
  v_casual_embedded boolean := coalesce(_rate->>'employment_type', '') = 'casual';
  v_casual numeric;
  v_base_pay numeric := 0; v_loading numeric := 0; v_total_h numeric := 0;
  v_anchor_type text := 'weekday'; v_anchor_mult numeric := 1.0; v_first boolean := true;
  v_allow numeric := coalesce((_rate->>'sleepover_allowance')::numeric, 0);
  r record; v_th numeric; v_dt text; v_mult numeric; v_eff numeric; v_blended numeric; v_total numeric;
  v_parts text[];
begin
  if v_base is null then raise exception 'schads rate has no base_hourly_rate'; end if;
  v_casual := case when _is_casual and not v_casual_embedded then _casual_loading else 0 end;
  v_parts := array['sleepover allowance $' || public._schads_money_text(v_allow)];
  for r in select key as d, value as v from jsonb_each(coalesce(_bands, '{}'::jsonb)) order by key loop
    v_th := coalesce((r.v->>'totalHours')::numeric, 0);
    if v_th <= 0 then continue; end if;
    v_dt := public._schads_day_type(r.d::date, _holidays);
    v_mult := case v_dt
                when 'saturday' then (_rate->>'saturday_multiplier')::numeric
                when 'sunday' then (_rate->>'sunday_multiplier')::numeric
                when 'public_holiday' then (_rate->>'public_holiday_multiplier')::numeric
                else 1.0 end;
    if v_first then v_anchor_type := v_dt; v_anchor_mult := v_mult; v_first := false; end if;
    v_eff := v_base * (v_mult + v_casual);
    v_base_pay := v_base_pay + v_th * v_eff;
    v_loading := v_loading
      + coalesce((r.v->>'nightHours')::numeric, 0) * v_base * (_rate->>'night_loading')::numeric
      + coalesce((r.v->>'eveningHours')::numeric, 0) * v_base * (_rate->>'evening_loading')::numeric;
    v_total_h := v_total_h + v_th;
    v_parts := v_parts || (r.d || ' (' || v_dt || '): ' || public._schads_money_text(v_th) || 'h × $' || public._schads_money_text(v_eff));
  end loop;
  if v_total_h = 0 then v_parts := v_parts || 'no active periods logged'::text; end if;
  v_total_h := round(v_total_h, 2);
  v_total := v_base_pay + v_loading + v_allow;
  v_blended := case when v_total_h > 0 then round(v_base_pay / v_total_h, 2)
                    else v_base * (v_anchor_mult + v_casual) end;
  return jsonb_build_object(
    'baseRate', v_base,
    'effectiveRate', v_blended,
    'penaltyMultiplier', v_anchor_mult,
    'penaltyType', v_anchor_type,
    'normalHours', v_total_h,
    'overtimeHours', 0,
    'loadingAmount', round(v_loading, 2),
    'overtimeAmount', 0,
    'allowanceAmount', v_allow,
    'basePay', round(v_base_pay, 2),
    'totalPay', round(v_total, 2),
    'schadsLevel', coalesce((_rate->>'classification_level')::int, 0),
    'breakdown', array_to_string(v_parts, ' · '),
    'paidHours', v_total_h,
    'minEngagementTopUpHours', 0,
    'minEngagementTopUpAmount', 0);
end $$;

-- jurisdictionFromTimezone (src/lib/holidays.ts).
create or replace function public._schads_jurisdiction(_tz text)
returns text language sql immutable
set search_path = public, pg_catalog
as $$
  select case _tz
    when 'Australia/Sydney' then 'NSW' when 'Australia/Melbourne' then 'VIC'
    when 'Australia/Brisbane' then 'QLD' when 'Australia/Adelaide' then 'SA'
    when 'Australia/Perth' then 'WA' when 'Australia/Hobart' then 'TAS'
    when 'Australia/Darwin' then 'NT' when 'Australia/Canberra' then 'ACT'
    else 'NATIONAL' end
$$;

-- fetchHolidayDates: NATIONAL + the jurisdiction, within [_from, _to].
create or replace function public._schads_holidays(_tz text, _from date, _to date)
returns date[] language sql stable
set search_path = public, pg_catalog
as $$
  select coalesce(array_agg(distinct h.holiday_date), '{}'::date[])
    from public.public_holidays h
   where h.jurisdiction = any(case when public._schads_jurisdiction(_tz) = 'NATIONAL' then array['NATIONAL']
                                   else array['NATIONAL', public._schads_jurisdiction(_tz)] end)
     and h.holiday_date between _from and _to
$$;

-- getSchadsRate lookup. A null _stream / _employment_type does not filter on that column.
create or replace function public._schads_find_rate(_tenant uuid, _level int, _pay_point int, _stream text, _employment_type text, _as_of date)
returns jsonb language sql stable
set search_path = public, pg_catalog
as $$
  select to_jsonb(r) from public.schads_pay_rates r
   where r.tenant_id = _tenant and r.classification_level = _level and r.pay_point = _pay_point
     and r.is_active and r.effective_from <= _as_of
     and (_stream is null or r.stream = _stream)
     and (_employment_type is null or r.employment_type = _employment_type)
   order by r.effective_from desc, r.created_at desc, r.id
   limit 1
$$;

-- getSchadsRate: a confirmed stream resolves exactly that stream; no stream prefers 'sacs', then any.
create or replace function public._schads_get_rate(_tenant uuid, _level int, _pay_point int, _stream text, _employment_type text, _as_of date)
returns jsonb language sql stable
set search_path = public, pg_catalog
as $$
  select case when _stream is not null
              then public._schads_find_rate(_tenant, _level, _pay_point, _stream, _employment_type, _as_of)
              else coalesce(public._schads_find_rate(_tenant, _level, _pay_point, 'sacs', _employment_type, _as_of),
                            public._schads_find_rate(_tenant, _level, _pay_point, null, _employment_type, _as_of)) end
$$;

-- =====================================================================================================
-- A3. Shift pay calculation (server) + completion trigger + staff recalculation
-- =====================================================================================================
create or replace function public._notify_payroll_managers(_tenant uuid, _title text, _msg text, _type text, _link text)
returns integer language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare n int;
begin
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select distinct _tenant, ur.user_id, _title, _msg, coalesce(_type, 'info'), _link
    from public.user_roles ur join public.profiles p on p.id = ur.user_id
   where p.tenant_id = _tenant and ur.role in ('manager'::public.app_role, 'company_admin'::public.app_role);
  get diagnostics n = row_count;
  return n;
end $$;

-- Record a shift whose pay cannot be determined: zero pay, the reason, and a manager notification
-- (once per reason — a recalculation that fails the same way does not re-notify).
create or replace function public._shift_pay_mark_review(
  _shift_id uuid, _reason text, _detail jsonb default '{}'::jsonb,
  _hours numeric default null, _hours_source text default null, _actor uuid default null)
returns jsonb language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare s record; v_prev record; v_billable_rate numeric; v_billable numeric; v_label text;
begin
  select cs.id, cs.tenant_id, cs.employee_id, cs.shift_date, cs.unit_price, e.full_name
    into s from public.client_shifts cs left join public.employees e on e.id = cs.employee_id
   where cs.id = _shift_id;
  if s.id is null or s.employee_id is null then return jsonb_build_object('status', 'skipped', 'reason', 'no_worker'); end if;
  select pay_status, review_reason, is_locked into v_prev from public.shift_pay where shift_id = _shift_id;
  if coalesce(v_prev.is_locked, false) then return jsonb_build_object('status', 'locked'); end if;

  v_billable_rate := coalesce(s.unit_price, 0);
  v_billable := round(coalesce(_hours, 0) * v_billable_rate, 2);
  insert into public.shift_pay as sp (
    tenant_id, shift_id, employee_id, hours_worked, hourly_rate, billable_rate, pay_amount, billable_amount,
    cost_amount, margin_amount, pay_type, schads_level, base_rate, penalty_multiplier, penalty_type,
    loading_amount, allowance_amount, overtime_hours, overtime_amount, pay_status, review_reason, paid_hours,
    min_engagement_topup_hours, min_engagement_topup_amount, hours_source, calc_breakdown, calc_detail,
    calc_version, calculated_at, calculated_by)
  values (
    s.tenant_id, _shift_id, s.employee_id, coalesce(_hours, 0), 0, v_billable_rate, 0, v_billable,
    0, v_billable, 'needs_review', null, null, null, null,
    0, 0, 0, 0, 'needs_review', _reason, null,
    0, 0, _hours_source, null, coalesce(_detail, '{}'::jsonb),
    'server_schads_v1', now(), _actor)
  on conflict (shift_id) do update set
    employee_id = excluded.employee_id, hours_worked = excluded.hours_worked, hourly_rate = 0,
    billable_rate = excluded.billable_rate, pay_amount = 0, billable_amount = excluded.billable_amount,
    cost_amount = 0, margin_amount = excluded.margin_amount, pay_type = 'needs_review', schads_level = null,
    base_rate = null, penalty_multiplier = null, penalty_type = null, loading_amount = 0, allowance_amount = 0,
    overtime_hours = 0, overtime_amount = 0, pay_status = 'needs_review', review_reason = excluded.review_reason,
    paid_hours = null, min_engagement_topup_hours = 0, min_engagement_topup_amount = 0,
    hours_source = excluded.hours_source, calc_breakdown = null, calc_detail = excluded.calc_detail,
    calc_version = excluded.calc_version, calculated_at = now(), calculated_by = excluded.calculated_by;

  if v_prev.pay_status is distinct from 'needs_review' or v_prev.review_reason is distinct from _reason then
    v_label := case _reason
      when 'no_schads_level' then 'the worker has no SCHADS classification (no confirmed award mapping, no level on the employee record or the shift)'
      when 'no_award_rate' then 'no active SCHADS award rate matches the worker''s classification on the shift date'
      when 'provisional_legacy_rate' then 'the only matching rate is a provisional legacy placeholder, not the award rate'
      when 'no_hours_recorded' then 'no attendance was recorded and the shift has no rostered times'
      when 'calculation_error' then 'the pay calculation failed'
      else replace(_reason, '_', ' ') end;
    perform public._notify_payroll_managers(s.tenant_id, 'Shift pay needs review',
      coalesce(s.full_name, 'A worker') || ' — shift on ' || to_char(s.shift_date, 'DD Mon YYYY')
        || ': pay was not calculated because ' || v_label || '. Fix it, then recalculate on Payroll → Shift Pay.',
      'warning', '/payroll?tab=shift-pay');
  end if;
  return jsonb_build_object('status', 'needs_review', 'reason', _reason, 'detail', coalesce(_detail, '{}'::jsonb));
end $$;

create or replace function public._compute_shift_pay(_shift_id uuid, _actor uuid default null)
returns jsonb language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare
  s record; v_locked boolean; v_tz text; v_hours numeric; v_hours_source text; v_n int;
  v_ci timestamptz; v_co timestamptz; v_wh numeric; v_start text; v_end text; v_span int;
  m record; e record; v_level int := 0; v_pp int := 1; v_stream text; v_emp_type text := 'full_time_part_time';
  v_source text := 'none'; v_level_source text; v_casual boolean;
  v_hol date[]; v_rate jsonb; v_day text; v_res jsonb; v_periods jsonb; v_bands jsonb;
  v_billable_rate numeric; v_billable numeric; v_pay numeric; v_detail jsonb;
  v_unapproved numeric; v_approved numeric; v_rostered numeric; v_capped_from numeric;
begin
  select cs.* into s from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null then raise exception 'shift not found'; end if;
  if s.employee_id is null then return jsonb_build_object('status', 'skipped', 'reason', 'no_worker'); end if;
  select sp.is_locked into v_locked from public.shift_pay sp where sp.shift_id = _shift_id;
  if coalesce(v_locked, false) then return jsonb_build_object('status', 'locked'); end if;
  v_tz := public.tenant_tz(s.tenant_id);

  -- Worked hours: every closed attendance record of THIS shift's worker linked to the shift
  -- (worked_hours, else the clocked span with the TS 0.5h floor); else the latest closed record for
  -- the same worker + client on the shift's local date that is not linked to any shift (the web
  -- completion wizard's fallback match); else the rostered span.
  --   * Only the shift's own worker's records count: a worker can insert attendance for their own
  --     employee_id against any shift id, and must not be able to add hours to someone else's shift.
  --   * attendance_roster_guard caps each record at the roster (+0.5h) unless a manager approved the
  --     overrun, but a worker can insert several records for one shift. Records WITHOUT an approved
  --     overrun are therefore capped together the same way (over roster + 0.5h -> the rostered hours,
  --     and a 'hours_over_roster' alert for a manager); manager-approved records (approve_hours_overrun,
  --     review_manual_timesheet) count in full.
  select count(*),
         sum(case when a.worked_hours > 0 then a.worked_hours
                  else greatest(0.5, round((extract(epoch from (a.check_out - a.check_in)) / 3600.0)::numeric, 2)) end)
           filter (where a.overrun_approved_at is null),
         sum(case when a.worked_hours > 0 then a.worked_hours
                  else greatest(0.5, round((extract(epoch from (a.check_out - a.check_in)) / 3600.0)::numeric, 2)) end)
           filter (where a.overrun_approved_at is not null),
         min(a.check_in), max(a.check_out)
    into v_n, v_unapproved, v_approved, v_ci, v_co
    from public.client_attendance a
   where a.shift_id = _shift_id and a.tenant_id = s.tenant_id and a.employee_id = s.employee_id
     and a.check_out is not null;
  if v_n > 0 then
    v_hours_source := 'attendance';
    select b.rostered_hours into v_rostered from public._shift_bounds(_shift_id) b;
    if coalesce(v_rostered, 0) > 0 and coalesce(v_unapproved, 0) > v_rostered + 0.5 then
      v_capped_from := v_unapproved;
      v_unapproved := v_rostered;
      v_hours_source := 'attendance_capped_at_roster';
      begin
        perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
          'hours_over_roster', 'medium', 'Hours over the roster — approval needed',
          format('Attendance records for this shift add up to %s h against a %s h roster. Pay uses %s h until a manager approves the extra time.',
                 v_capped_from, v_rostered, v_rostered));
      exception when others then null;
      end;
    end if;
    v_hours := coalesce(v_unapproved, 0) + coalesce(v_approved, 0);
  else
    select a.worked_hours, a.check_in, a.check_out into v_wh, v_ci, v_co
      from public.client_attendance a
     where a.tenant_id = s.tenant_id and a.employee_id = s.employee_id and a.client_id = s.client_id
       and a.shift_id is null
       and a.check_out is not null and (a.check_in at time zone v_tz)::date = s.shift_date
     order by a.check_in desc limit 1;
    if v_ci is not null then
      v_hours := case when v_wh > 0 then v_wh
                      else greatest(0.5, round((extract(epoch from (v_co - v_ci)) / 3600.0)::numeric, 2)) end;
      v_hours_source := 'attendance_match';
    elsif s.start_time is not null and s.end_time is not null then
      v_span := public._schads_hm_minutes(s.end_time::text) - public._schads_hm_minutes(s.start_time::text);
      if v_span <= 0 then v_span := v_span + 1440; end if;
      v_hours := greatest(0.5, round(v_span::numeric / 60, 4));
      v_hours_source := 'roster';
    else
      return public._shift_pay_mark_review(_shift_id, 'no_hours_recorded', '{}'::jsonb, null, null, _actor);
    end if;
  end if;

  -- Loading bands price the rostered times (as the TS did); without roster times, the clocked times.
  if s.start_time is not null and s.end_time is not null then
    v_start := s.start_time::text; v_end := s.end_time::text;
  elsif v_ci is not null and v_co is not null then
    v_start := to_char(v_ci at time zone v_tz, 'HH24:MI');
    v_end := to_char(v_co at time zone v_tz, 'HH24:MI');
  else
    return public._shift_pay_mark_review(_shift_id, 'no_hours_recorded', '{}'::jsonb, v_hours, v_hours_source, _actor);
  end if;

  -- Award coordinates: confirmed mapping, else the employee record (resolveEmployeeAwardProfile).
  select swm.stream, swm.classification_level, swm.pay_point, swm.employment_type into m
    from public.schads_worker_mapping swm
   where swm.tenant_id = s.tenant_id and swm.employee_id = s.employee_id and swm.status = 'confirmed'
   order by swm.confirmed_at desc nulls last, swm.updated_at desc limit 1;
  if found then
    v_level := coalesce(m.classification_level, 0); v_pp := coalesce(m.pay_point, 1);
    v_stream := m.stream; v_emp_type := coalesce(m.employment_type, 'full_time_part_time'); v_source := 'mapping';
  else
    select em.schads_level, em.schads_pay_point, em.schads_employment_type into e
      from public.employees em where em.id = s.employee_id and em.tenant_id = s.tenant_id;
    if found then
      v_level := coalesce(e.schads_level, 0); v_pp := coalesce(e.schads_pay_point, 1);
      v_emp_type := case when lower(coalesce(e.schads_employment_type, '')) = 'casual' then 'casual' else 'full_time_part_time' end;
      v_source := 'employee_record';
    end if;
  end if;
  v_casual := v_emp_type = 'casual';
  if v_level > 0 then
    v_level_source := v_source;
  elsif coalesce(s.schads_level, 0) > 0 then
    v_level := s.schads_level; v_pp := 1; v_level_source := 'shift';
  else
    return public._shift_pay_mark_review(_shift_id, 'no_schads_level',
      jsonb_build_object('profile_source', v_source), v_hours, v_hours_source, _actor);
  end if;

  -- Rate as at the shift date: qualified first, then unqualified (legacy single-row tenants).
  v_rate := public._schads_get_rate(s.tenant_id, v_level, v_pp, v_stream,
              case when v_source = 'none' then null else v_emp_type end, s.shift_date);
  v_detail := jsonb_build_object('level', v_level, 'pay_point', v_pp, 'stream', v_stream,
    'employment_type', v_emp_type, 'profile_source', v_source, 'level_source', v_level_source);
  if v_capped_from is not null then
    v_detail := v_detail || jsonb_build_object('recorded_attendance_hours', v_capped_from, 'rostered_hours', v_rostered);
  end if;
  if v_rate is null then
    -- The TS retried unqualified (any stream / employment type). That only ever resolves the single
    -- legacy row of a not-yet-cut-over tenant (flagged below) — or, on a cut-over tenant, an award
    -- cell for a DIFFERENT stream or employment type (e.g. a casual cell, with its 25% loading, for a
    -- part-time worker). The latter would be a guessed rate, so it is review, not pay.
    v_rate := public._schads_get_rate(s.tenant_id, v_level, v_pp, null, null, s.shift_date);
    if v_rate is not null and v_rate->>'source' is distinct from 'legacy' then
      return public._shift_pay_mark_review(_shift_id, 'no_award_rate',
        v_detail || jsonb_build_object('nearest_other_rate_id', v_rate->>'id', 'nearest_other_stream', v_rate->>'stream',
                                       'nearest_other_employment_type', v_rate->>'employment_type'),
        v_hours, v_hours_source, _actor);
    end if;
  end if;
  if v_rate is null then
    return public._shift_pay_mark_review(_shift_id, 'no_award_rate', v_detail, v_hours, v_hours_source, _actor);
  end if;
  if v_rate->>'source' = 'legacy' then
    return public._shift_pay_mark_review(_shift_id, 'provisional_legacy_rate',
      v_detail || jsonb_build_object('rate_id', v_rate->>'id'), v_hours, v_hours_source, _actor);
  end if;

  v_hol := public._schads_holidays(v_tz, s.shift_date, s.shift_date + 1);
  v_day := public._schads_day_type(s.shift_date, v_hol);

  if coalesce(s.is_sleepover, false) then
    select coalesce(jsonb_agg(jsonb_build_object('start_ts', sp.start_ts, 'end_ts', sp.end_ts)), '[]'::jsonb)
      into v_periods from public.sleepover_periods sp where sp.shift_id = _shift_id and sp.end_ts is not null;
    v_bands := public._schads_sleepover_bands_by_date(v_periods, v_tz);
    v_res := public._schads_calc_sleepover_by_date(v_rate, v_bands, v_hol, v_casual);
    v_detail := v_detail || jsonb_build_object('sleepover_bands', v_bands);
  else
    v_res := public._schads_calc_pay(v_rate, v_hours, v_day, v_start, v_end, 7.6,
               false, coalesce(s.is_broken_shift, false), v_casual, 0.25, 2);
  end if;

  v_pay := (v_res->>'totalPay')::numeric;
  v_billable_rate := coalesce(s.unit_price, 0);
  v_billable := round(v_hours * v_billable_rate, 2);
  v_detail := v_detail || jsonb_build_object('day_type', v_day, 'rate_id', v_rate->>'id',
    'rate_effective_from', v_rate->>'effective_from', 'bands_from', v_start || '-' || v_end, 'result', v_res);

  insert into public.shift_pay as sp (
    tenant_id, shift_id, employee_id, hours_worked, hourly_rate, billable_rate, pay_amount, billable_amount,
    cost_amount, margin_amount, pay_type, schads_level, base_rate, penalty_multiplier, penalty_type,
    loading_amount, allowance_amount, overtime_hours, overtime_amount, pay_status, review_reason, paid_hours,
    min_engagement_topup_hours, min_engagement_topup_amount, hours_source, calc_breakdown, calc_detail,
    calc_version, calculated_at, calculated_by)
  values (
    s.tenant_id, _shift_id, s.employee_id, v_hours, round((v_res->>'effectiveRate')::numeric, 4), v_billable_rate,
    v_pay, v_billable, v_pay, round(v_billable - v_pay, 2), v_res->>'penaltyType', v_level,
    (v_res->>'baseRate')::numeric, (v_res->>'penaltyMultiplier')::numeric, v_res->>'penaltyType',
    round((v_res->>'loadingAmount')::numeric, 4), round((v_res->>'allowanceAmount')::numeric, 4),
    round((v_res->>'overtimeHours')::numeric, 4), round((v_res->>'overtimeAmount')::numeric, 4),
    'calculated', null, (v_res->>'paidHours')::numeric,
    (v_res->>'minEngagementTopUpHours')::numeric, (v_res->>'minEngagementTopUpAmount')::numeric,
    v_hours_source, v_res->>'breakdown', v_detail, 'server_schads_v1', now(), _actor)
  on conflict (shift_id) do update set
    employee_id = excluded.employee_id, hours_worked = excluded.hours_worked, hourly_rate = excluded.hourly_rate,
    billable_rate = excluded.billable_rate, pay_amount = excluded.pay_amount, billable_amount = excluded.billable_amount,
    cost_amount = excluded.cost_amount, margin_amount = excluded.margin_amount, pay_type = excluded.pay_type,
    schads_level = excluded.schads_level, base_rate = excluded.base_rate, penalty_multiplier = excluded.penalty_multiplier,
    penalty_type = excluded.penalty_type, loading_amount = excluded.loading_amount,
    allowance_amount = excluded.allowance_amount, overtime_hours = excluded.overtime_hours,
    overtime_amount = excluded.overtime_amount, pay_status = 'calculated', review_reason = null,
    paid_hours = excluded.paid_hours, min_engagement_topup_hours = excluded.min_engagement_topup_hours,
    min_engagement_topup_amount = excluded.min_engagement_topup_amount, hours_source = excluded.hours_source,
    calc_breakdown = excluded.calc_breakdown, calc_detail = excluded.calc_detail,
    calc_version = excluded.calc_version, calculated_at = now(), calculated_by = excluded.calculated_by;

  return jsonb_build_object('status', 'calculated', 'pay_amount', v_pay, 'hours', v_hours,
    'hours_source', v_hours_source, 'day_type', v_day, 'breakdown', v_res->>'breakdown');
end $$;

-- Completion trigger. Pay bookkeeping never blocks a completion: an unexpected error is recorded as a
-- needs_review row (and, if even that fails, raised as a shift alert) — never silently dropped.
create or replace function public.tg_client_shift_compute_pay()
returns trigger language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
begin
  if new.status = 'completed' and new.employee_id is not null
     and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    begin
      perform public._compute_shift_pay(new.id, null);
    exception when others then
      begin
        perform public._shift_pay_mark_review(new.id, 'calculation_error',
          jsonb_build_object('error', sqlerrm, 'sqlstate', sqlstate), null, null, null);
      exception when others then
        begin
          perform public._raise_shift_alert(new.tenant_id, new.id, new.client_id, new.employee_id,
            'pay_calculation_failed', 'high', 'Shift pay could not be calculated', sqlerrm);
        exception when others then
          raise warning 'shift pay for % could not be calculated or flagged: %', new.id, sqlerrm;
        end;
      end;
    end;
  end if;
  return null;
end $$;

drop trigger if exists trg_client_shift_compute_pay on public.client_shifts;
create trigger trg_client_shift_compute_pay
  after insert or update of status on public.client_shifts
  for each row execute function public.tg_client_shift_compute_pay();

-- Staff: recalculate after fixing the worker's classification / the award rates.
create or replace function public.recalculate_shift_pay(_shift_id uuid)
returns jsonb language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); s record; v_res jsonb;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'forbidden: only a manager, company admin or platform admin can recalculate pay' using errcode = '42501';
  end if;
  select id, tenant_id, status, employee_id into s from public.client_shifts where id = _shift_id;
  if s.id is null then raise exception 'shift not found'; end if;
  if not public.has_role(v_uid, 'platform_admin'::public.app_role) and s.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if s.status not in ('completed', 'approved') then
    raise exception 'shift_not_completed: pay is calculated once a shift is completed (this one is %)', s.status;
  end if;
  v_res := public._compute_shift_pay(_shift_id, v_uid);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, v_uid, 'shift_pay_recalculated', 'client_shift', _shift_id, v_res);
  return v_res;
end $$;

-- lock_shift_pay_trigger referenced client_shifts.assigned_worker_id, a column that does not exist, so
-- any update of a pay-locked shift failed with "record new has no field". The worker is employee_id.
create or replace function public.lock_shift_pay_trigger()
returns trigger language plpgsql security definer
set search_path = public
as $$
BEGIN
  IF OLD.shift_pay_locked = true THEN
    IF NEW.start_time IS DISTINCT FROM OLD.start_time
       OR NEW.end_time IS DISTINCT FROM OLD.end_time
       OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
       OR NEW.client_id IS DISTINCT FROM OLD.client_id
       OR NEW.shift_pay_locked IS DISTINCT FROM OLD.shift_pay_locked THEN
      RAISE EXCEPTION 'SHIFT_PAY_LOCKED: Cannot modify pay-affecting fields on a locked shift (id=%)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.shift_pay_locked = true AND COALESCE(OLD.shift_pay_locked, false) = false THEN
    NEW.shift_pay_locked_at := now();
  END IF;
  RETURN NEW;
END;
$$;

-- Workers must not be able to steer the server's pay inputs. RLS lets a worker UPDATE their own
-- client_shifts rows and INSERT/UPDATE their own client_attendance rows (needed for check-in/out and
-- completion), so without these guards a worker could re-roster their own shift (times/date — which
-- also moves the attendance cap), set the shift's SCHADS level, sleepover/broken-shift flags or unit
-- price, record a shift as already completed (priced from the roster with no attendance at all), or
-- stamp their own attendance as "overrun approved" (which lifts the roster cap). Staff, and the
-- worker-mobile SECURITY DEFINER RPCs (no JWT, so my_employee_id() is null), are unaffected.
create or replace function public.tg_client_shift_worker_pay_guard()
returns trigger language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare v_emp uuid := public.my_employee_id();
begin
  if v_emp is null or public.is_tenant_staff(auth.uid()) then return new; end if;
  if tg_op = 'INSERT' then
    if new.status in ('completed', 'approved') then
      raise exception 'workers cannot record a shift as already completed — complete it from the shift itself'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if old.employee_id is distinct from v_emp then return new; end if;
  if new.shift_date is distinct from old.shift_date or new.start_time is distinct from old.start_time
     or new.end_time is distinct from old.end_time or new.schads_level is distinct from old.schads_level
     or new.is_sleepover is distinct from old.is_sleepover or new.is_broken_shift is distinct from old.is_broken_shift
     or new.unit_price is distinct from old.unit_price or new.client_id is distinct from old.client_id then
    raise exception 'workers cannot change the date, times, client, classification, sleepover/broken-shift flags or price of their shift — ask the office to change the roster'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_client_shift_worker_pay_guard on public.client_shifts;
create trigger trg_client_shift_worker_pay_guard
  before insert or update on public.client_shifts
  for each row execute function public.tg_client_shift_worker_pay_guard();

create or replace function public.tg_attendance_worker_guard()
returns trigger language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare v_emp uuid := public.my_employee_id(); v_shift_emp uuid;
begin
  if v_emp is null or public.is_tenant_staff(auth.uid()) then return new; end if;
  if (tg_op = 'INSERT' and (new.overrun_approved_at is not null or new.overrun_approved_by is not null))
     or (tg_op = 'UPDATE' and (new.overrun_approved_at is distinct from old.overrun_approved_at
                               or new.overrun_approved_by is distinct from old.overrun_approved_by)) then
    raise exception 'only a manager can approve hours over the roster' using errcode = '42501';
  end if;
  -- A worker's attendance can only be linked to a shift rostered to them (otherwise a worker could
  -- attach hours to a colleague's shift, which the pay run would then pay them for).
  if new.shift_id is not null and (tg_op = 'INSERT' or new.shift_id is distinct from old.shift_id) then
    select cs.employee_id into v_shift_emp from public.client_shifts cs where cs.id = new.shift_id;
    if v_shift_emp is distinct from v_emp then
      raise exception 'this shift is not rostered to you' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_attendance_worker_guard on public.client_attendance;
create trigger trg_attendance_worker_guard
  before insert or update on public.client_attendance
  for each row execute function public.tg_attendance_worker_guard();

-- =====================================================================================================
-- B. Payroll lock: approved / processed / paid runs and their entries are immutable
-- =====================================================================================================
create or replace function public._payroll_status_rank(_s text)
returns integer language sql immutable
set search_path = public, pg_catalog
as $$ select case _s when 'draft' then 0 when 'approved' then 1 when 'processed' then 2 when 'paid' then 3 end $$;

create or replace function public._payroll_correction_active()
returns boolean language sql stable
set search_path = public, pg_catalog
as $$ select coalesce(current_setting('protectorcare.payroll_correction', true), '') = 'on' $$;

create or replace function public.tg_payroll_run_lock()
returns trigger language plpgsql
set search_path = public, pg_catalog
as $$
begin
  if public._payroll_correction_active() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(new.status, 'draft') <> 'draft' then
      raise exception 'PAYROLL_LOCKED: a payroll run is created as a draft and approved afterwards (got %)', new.status
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'PAYROLL_LOCKED: payroll run % is % and cannot be deleted', old.run_number, old.status
        using errcode = 'check_violation';
    end if;
    return old;
  end if;
  -- UPDATE
  if old.status = 'draft' then
    if new.status is distinct from 'draft' then
      if new.status <> 'approved' then
        raise exception 'PAYROLL_LOCKED: a draft payroll run must be approved before it is % ', new.status
          using errcode = 'check_violation';
      end if;
      if exists (select 1 from public.payroll_entries pe
                  where pe.payroll_run_id = new.id
                    and jsonb_typeof(pe.breakdown_json->'pay_needs_review') = 'array'
                    and jsonb_array_length(pe.breakdown_json->'pay_needs_review') > 0) then
        raise exception 'PAYROLL_NEEDS_REVIEW: run % has worked hours that could not be priced (no SCHADS rate) — fix the workers'' classifications and regenerate the run before approving', new.run_number
          using errcode = 'check_violation';
      end if;
    end if;
    return new;
  end if;
  if (to_jsonb(new) - array['status', 'updated_at', 'notes']) is distinct from (to_jsonb(old) - array['status', 'updated_at', 'notes']) then
    raise exception 'PAYROLL_LOCKED: payroll run % is %; its totals, period and approval are locked — a manager or admin corrects entries with correct_payroll_entry', old.run_number, old.status
      using errcode = 'check_violation';
  end if;
  if public._payroll_status_rank(new.status) is null or public._payroll_status_rank(new.status) < public._payroll_status_rank(old.status) then
    raise exception 'PAYROLL_LOCKED: payroll run % cannot move from % to %', old.run_number, old.status, new.status
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists trg_payroll_run_lock on public.payroll_runs;
create trigger trg_payroll_run_lock
  before insert or update or delete on public.payroll_runs
  for each row execute function public.tg_payroll_run_lock();

-- SECURITY DEFINER so the run row can be read and share-locked whatever the caller's RLS: the
-- FOR SHARE makes an entry write wait for (and then see) a concurrent draft -> approved update of its
-- run, so an entry can never slip into a run after its approval check has passed.
create or replace function public.tg_payroll_entry_lock()
returns trigger language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare v_old text; v_new text;
begin
  if public._payroll_correction_active() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    select r.status into v_old from public.payroll_runs r where r.id = old.payroll_run_id for share;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    select r.status into v_new from public.payroll_runs r where r.id = new.payroll_run_id for share;
  end if;
  if coalesce(v_old, 'draft') <> 'draft' or coalesce(v_new, 'draft') <> 'draft' then
    raise exception 'PAYROLL_LOCKED: entries of a % payroll run are locked — a manager or admin corrects them with correct_payroll_entry', coalesce(nullif(v_old, 'draft'), v_new)
      using errcode = 'check_violation';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists trg_payroll_entry_lock on public.payroll_entries;
create trigger trg_payroll_entry_lock
  before insert or update or delete on public.payroll_entries
  for each row execute function public.tg_payroll_entry_lock();

-- =====================================================================================================
-- C. Corrections (audit trail) and mismatch flags
-- =====================================================================================================
create table if not exists public.payroll_entry_corrections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  payroll_run_id uuid not null references public.payroll_runs(id),
  payroll_entry_id uuid not null references public.payroll_entries(id),
  employee_id uuid not null references public.employees(id),
  kind text not null check (kind in ('in_place', 'next_run_adjustment')),
  run_status_at_correction text not null,
  reason text not null check (length(btrim(reason)) >= 10),
  before_values jsonb not null,
  after_values jsonb not null,
  delta_gross numeric not null default 0,
  delta_tax numeric not null default 0,
  delta_super numeric not null default 0,
  delta_net numeric not null default 0,
  delta_hours numeric not null default 0,
  delta_overtime_hours numeric not null default 0,
  corrected_by uuid not null,
  corrected_at timestamptz not null default now(),
  adjustment_status text check (adjustment_status in ('pending', 'applied')),
  applied_run_id uuid references public.payroll_runs(id) on delete set null,
  applied_entry_id uuid references public.payroll_entries(id) on delete set null,
  applied_at timestamptz,
  bill_warnings jsonb not null default '[]'::jsonb,
  constraint payroll_entry_corrections_kind_status check ((kind = 'in_place') = (adjustment_status is null))
);
create index if not exists payroll_entry_corrections_entry_idx on public.payroll_entry_corrections (payroll_entry_id);
create index if not exists payroll_entry_corrections_run_idx on public.payroll_entry_corrections (payroll_run_id);
create index if not exists payroll_entry_corrections_pending_idx on public.payroll_entry_corrections (tenant_id, adjustment_status)
  where kind = 'next_run_adjustment';
create index if not exists payroll_entry_corrections_applied_run_idx on public.payroll_entry_corrections (applied_run_id);

create table if not exists public.payroll_entry_flags (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  payroll_run_id uuid not null references public.payroll_runs(id) on delete cascade,
  payroll_entry_id uuid not null references public.payroll_entries(id) on delete cascade,
  employee_id uuid not null references public.employees(id),
  source text not null check (source in ('staff', 'worker')),
  note text not null check (length(btrim(note)) >= 10),
  raised_by uuid not null,
  raised_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  resolved_by uuid,
  resolved_at timestamptz,
  resolution_note text,
  correction_id uuid references public.payroll_entry_corrections(id)
);
create index if not exists payroll_entry_flags_run_idx on public.payroll_entry_flags (payroll_run_id, status);
create index if not exists payroll_entry_flags_open_idx on public.payroll_entry_flags (tenant_id) where status = 'open';

alter table public.payroll_entry_corrections enable row level security;
alter table public.payroll_entry_flags enable row level security;

-- Read: same audience as payroll_entries (staff; non-worker tenant users; a worker sees their own).
-- Write: none — only the SECURITY DEFINER RPCs below write these audit tables.
drop policy if exists payroll_entry_corrections_select on public.payroll_entry_corrections;
create policy payroll_entry_corrections_select on public.payroll_entry_corrections
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or public.my_employee_id() is null or employee_id = public.my_employee_id()));
drop policy if exists payroll_entry_flags_select on public.payroll_entry_flags;
create policy payroll_entry_flags_select on public.payroll_entry_flags
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or public.my_employee_id() is null or employee_id = public.my_employee_id()));

revoke all on public.payroll_entry_corrections from anon, authenticated;
revoke all on public.payroll_entry_flags from anon, authenticated;
grant select on public.payroll_entry_corrections to authenticated;
grant select on public.payroll_entry_flags to authenticated;

create or replace function public._payroll_recompute_run_totals(_run_id uuid)
returns void language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
begin
  update public.payroll_runs r
     set total_gross = t.g, total_tax = t.t, total_super = t.s, total_net = t.n, updated_at = now()
    from (select coalesce(round(sum(gross_pay), 2), 0) g, coalesce(round(sum(tax_amount), 2), 0) t,
                 coalesce(round(sum(super_amount), 2), 0) s, coalesce(round(sum(net_pay), 2), 0) n
            from public.payroll_entries where payroll_run_id = _run_id) t
   where r.id = _run_id;
end $$;

create or replace function public.correct_payroll_entry(
  _entry_id uuid, _reason text,
  _gross_pay numeric, _tax_amount numeric, _super_amount numeric, _net_pay numeric,
  _total_hours numeric default null, _overtime_hours numeric default null,
  _flag_id uuid default null)
returns jsonb language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_entry public.payroll_entries; v_run public.payroll_runs; v_flag public.payroll_entry_flags;
  v_prev record; v_before jsonb; v_after jsonb; v_kind text; v_corr_id uuid := gen_random_uuid();
  v_sr record; v_warn jsonb := '[]'::jsonb; v_bill record; v_totals record; v_expected numeric;
  v_type text; v_worker_user uuid; v_reason text := btrim(coalesce(_reason, ''));
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'forbidden: only a manager, company admin or platform admin can correct payroll' using errcode = '42501';
  end if;
  select * into v_entry from public.payroll_entries where id = _entry_id for update;
  if v_entry.id is null then raise exception 'payroll entry not found'; end if;
  if not public.has_role(v_uid, 'platform_admin'::public.app_role) and v_entry.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Separation of duties (as review_manual_timesheet): a manager/admin who is also on the payroll
  -- cannot correct their own pay — another manager or admin has to.
  if v_entry.employee_id = public.my_employee_id() then
    raise exception 'forbidden: you cannot correct your own pay — ask another manager or admin' using errcode = '42501';
  end if;
  select * into v_run from public.payroll_runs where id = v_entry.payroll_run_id for update;
  if length(v_reason) < 10 then
    raise exception 'reason_required: say what was wrong and why (at least 10 characters)';
  end if;
  if _gross_pay is null or _tax_amount is null or _super_amount is null or _net_pay is null
     or _gross_pay < 0 or _tax_amount < 0 or _super_amount < 0 or _net_pay < 0
     or coalesce(_total_hours, 0) < 0 or coalesce(_overtime_hours, 0) < 0 then
    raise exception 'invalid_amounts: gross, tax, super and net are required and cannot be negative';
  end if;
  if _tax_amount > _gross_pay then raise exception 'invalid_amounts: tax cannot exceed gross pay'; end if;
  if v_run.status = 'draft' then
    raise exception 'run_is_draft: run % is still a draft and not locked — regenerate it instead of correcting entries', v_run.run_number;
  end if;
  if v_run.status not in ('approved', 'processed', 'paid') then
    raise exception 'unsupported run status %', v_run.status;
  end if;
  if _flag_id is not null then
    select * into v_flag from public.payroll_entry_flags where id = _flag_id for update;
    if v_flag.id is null or v_flag.payroll_entry_id <> _entry_id then raise exception 'flag does not belong to this entry'; end if;
    if v_flag.status <> 'open' then raise exception 'flag is already %', v_flag.status; end if;
  end if;

  -- Effective current values = the entry plus every earlier next-run adjustment against it.
  select coalesce(sum(delta_gross), 0) g, coalesce(sum(delta_tax), 0) t, coalesce(sum(delta_super), 0) s,
         coalesce(sum(delta_net), 0) n, coalesce(sum(delta_hours), 0) h, coalesce(sum(delta_overtime_hours), 0) o
    into v_prev from public.payroll_entry_corrections
   where payroll_entry_id = _entry_id and kind = 'next_run_adjustment';
  v_before := jsonb_build_object(
    'gross_pay', round(v_entry.gross_pay + v_prev.g, 2), 'tax_amount', round(v_entry.tax_amount + v_prev.t, 2),
    'super_amount', round(v_entry.super_amount + v_prev.s, 2), 'net_pay', round(v_entry.net_pay + v_prev.n, 2),
    'total_hours', round(v_entry.total_hours + v_prev.h, 2), 'overtime_hours', round(v_entry.overtime_hours + v_prev.o, 2));
  v_after := jsonb_build_object(
    'gross_pay', round(_gross_pay, 2), 'tax_amount', round(_tax_amount, 2),
    'super_amount', round(_super_amount, 2), 'net_pay', round(_net_pay, 2),
    'total_hours', round(coalesce(_total_hours, (v_before->>'total_hours')::numeric), 2),
    'overtime_hours', round(coalesce(_overtime_hours, (v_before->>'overtime_hours')::numeric), 2));
  if v_after = v_before then raise exception 'no_change: the corrected values are the same as the current ones'; end if;

  if v_run.status in ('approved', 'processed') then
    v_kind := 'in_place';
    select * into v_sr from public.super_records where payroll_entry_id = _entry_id order by created_at limit 1;
    if (v_after->>'super_amount')::numeric <> (v_before->>'super_amount')::numeric
       and v_sr.id is not null and (v_sr.batch_id is not null or v_sr.status = 'paid') then
      raise exception 'super_already_lodged: this worker''s super for run % is already batched or paid — correct gross/tax/net only and handle the super difference in the clearing house', v_run.run_number;
    end if;

    perform set_config('protectorcare.payroll_correction', 'on', true);
    update public.payroll_entries set
      gross_pay = (v_after->>'gross_pay')::numeric, tax_amount = (v_after->>'tax_amount')::numeric,
      super_amount = (v_after->>'super_amount')::numeric, net_pay = (v_after->>'net_pay')::numeric,
      total_hours = (v_after->>'total_hours')::numeric, overtime_hours = (v_after->>'overtime_hours')::numeric,
      breakdown_json = coalesce(breakdown_json, '{}'::jsonb) || jsonb_build_object('corrections',
        coalesce(breakdown_json->'corrections', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
          'correction_id', v_corr_id, 'at', now(), 'by', v_uid, 'reason', v_reason, 'before', v_before, 'after', v_after)))
     where id = _entry_id;
    perform public._payroll_recompute_run_totals(v_run.id);
    if (v_after->>'super_amount')::numeric <> (v_before->>'super_amount')::numeric then
      if v_sr.id is not null then
        update public.super_records set super_amount = (v_after->>'super_amount')::numeric,
               sg_amount = round((v_after->>'super_amount')::numeric - coalesce(salary_sacrifice_amount, 0), 2)
         where id = v_sr.id;
      elsif (v_after->>'super_amount')::numeric > 0 then
        insert into public.super_records (tenant_id, employee_id, payroll_entry_id, payroll_run_id, super_amount, sg_amount, salary_sacrifice_amount, due_date)
        values (v_entry.tenant_id, v_entry.employee_id, _entry_id, v_run.id, (v_after->>'super_amount')::numeric,
                (v_after->>'super_amount')::numeric, 0, v_run.period_end);
      end if;
    end if;
    perform set_config('protectorcare.payroll_correction', 'off', true);

    -- Finance bills booked at approval follow the corrected totals while they are still drafts; a bill
    -- already sent/approved/paid is NOT changed and is reported back so a person adjusts it.
    select total_gross, total_tax, total_super into v_totals from public.payroll_runs where id = v_run.id;
    foreach v_type in array array['payroll', 'payroll_tax', 'payroll_super'] loop
      v_expected := case v_type when 'payroll' then v_totals.total_gross when 'payroll_tax' then v_totals.total_tax else v_totals.total_super end;
      select id, invoice_number, status::text as st, total, coalesce(is_locked, false) as locked into v_bill
        from public.invoices
       where tenant_id = v_run.tenant_id and source_id = v_run.id and source_type = v_type and deleted_at is null
       order by created_at limit 1;
      if v_bill.id is null then
        if v_expected > 0 then
          v_warn := v_warn || jsonb_build_array(jsonb_build_object('bill_type', v_type, 'problem', 'missing', 'expected_total', v_expected));
        end if;
      elsif v_bill.total is distinct from v_expected then
        if v_bill.st = 'draft' and not v_bill.locked then
          update public.invoices set subtotal = v_expected, total = round(v_expected + coalesce(tax_amount, 0), 2), updated_at = now()
           where id = v_bill.id;
        else
          v_warn := v_warn || jsonb_build_array(jsonb_build_object('bill_type', v_type, 'problem', 'not_draft',
            'invoice_id', v_bill.id, 'invoice_number', v_bill.invoice_number, 'status', v_bill.st,
            'recorded_total', v_bill.total, 'expected_total', v_expected));
        end if;
      end if;
    end loop;
  else
    v_kind := 'next_run_adjustment';   -- paid history is never edited
  end if;

  insert into public.payroll_entry_corrections (
    id, tenant_id, payroll_run_id, payroll_entry_id, employee_id, kind, run_status_at_correction, reason,
    before_values, after_values, delta_gross, delta_tax, delta_super, delta_net, delta_hours, delta_overtime_hours,
    corrected_by, adjustment_status, bill_warnings)
  values (
    v_corr_id, v_entry.tenant_id, v_run.id, _entry_id, v_entry.employee_id, v_kind, v_run.status, v_reason,
    v_before, v_after,
    (v_after->>'gross_pay')::numeric - (v_before->>'gross_pay')::numeric,
    (v_after->>'tax_amount')::numeric - (v_before->>'tax_amount')::numeric,
    (v_after->>'super_amount')::numeric - (v_before->>'super_amount')::numeric,
    (v_after->>'net_pay')::numeric - (v_before->>'net_pay')::numeric,
    (v_after->>'total_hours')::numeric - (v_before->>'total_hours')::numeric,
    (v_after->>'overtime_hours')::numeric - (v_before->>'overtime_hours')::numeric,
    v_uid, case when v_kind = 'next_run_adjustment' then 'pending' end, v_warn);

  if _flag_id is not null then
    update public.payroll_entry_flags set status = 'resolved', resolved_by = v_uid, resolved_at = now(),
           resolution_note = v_reason, correction_id = v_corr_id
     where id = _flag_id;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_entry.tenant_id, v_uid, 'payroll_entry_corrected', 'payroll_entry', _entry_id, v_before,
          v_after || jsonb_build_object('kind', v_kind, 'reason', v_reason, 'correction_id', v_corr_id,
                                        'run_id', v_run.id, 'run_status', v_run.status));

  select user_id into v_worker_user from public.employees where id = v_entry.employee_id;
  perform public._notify_user(v_entry.tenant_id, v_worker_user, 'Your pay was corrected',
    'Pay run ' || v_run.run_number || ': ' || case when v_kind = 'in_place'
      then 'your payslip was corrected before payment.'
      else 'a correction of $' || public._schads_money_text((v_after->>'net_pay')::numeric - (v_before->>'net_pay')::numeric)
           || ' net will be included in your next pay.' end,
    'info', null);

  return jsonb_build_object('correction_id', v_corr_id, 'kind', v_kind, 'before', v_before, 'after', v_after,
                            'bill_warnings', v_warn);
end $$;

-- Fold every pending next-run adjustment of the tenant into a DRAFT run (called when a run is created).
-- Adjustments held by another still-draft (or deleted) run are taken back from it first, so an abandoned
-- draft can never strand them; an adjustment in an approved run is settled and never moves.
create or replace function public.apply_payroll_adjustments(_run_id uuid)
returns jsonb language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid(); v_run public.payroll_runs; a record; v_eid uuid; v_other uuid;
  v_applied int := 0; v_reclaimed int := 0; v_neg jsonb; v_touched uuid[] := '{}';
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v_run from public.payroll_runs where id = _run_id for update;
  if v_run.id is null then raise exception 'payroll run not found'; end if;
  if not public.has_role(v_uid, 'platform_admin'::public.app_role) and v_run.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_run.status <> 'draft' then raise exception 'run % is % — adjustments are only folded into a draft run', v_run.run_number, v_run.status; end if;

  -- 1. reclaim from other draft (or deleted) runs
  for a in
    select c.* from public.payroll_entry_corrections c
      left join public.payroll_runs r on r.id = c.applied_run_id
     where c.tenant_id = v_run.tenant_id and c.kind = 'next_run_adjustment' and c.adjustment_status = 'applied'
       and c.applied_run_id is distinct from _run_id and (c.applied_run_id is null or r.status = 'draft')
     for update of c
  loop
    if a.applied_entry_id is not null then
      update public.payroll_entries set
        gross_pay = gross_pay - a.delta_gross, tax_amount = tax_amount - a.delta_tax,
        super_amount = super_amount - a.delta_super, net_pay = net_pay - a.delta_net,
        breakdown_json = jsonb_set(coalesce(breakdown_json, '{}'::jsonb), '{adjustments}',
          coalesce((select jsonb_agg(x) from jsonb_array_elements(coalesce(breakdown_json->'adjustments', '[]'::jsonb)) x
                     where x->>'correction_id' <> a.id::text), '[]'::jsonb))
       where id = a.applied_entry_id;
      update public.super_records set super_amount = super_amount - a.delta_super,
             sg_amount = coalesce(sg_amount, super_amount) - a.delta_super
       where payroll_entry_id = a.applied_entry_id and batch_id is null and status <> 'paid';
      if exists (select 1 from public.payroll_entries pe where pe.id = a.applied_entry_id
                  and coalesce((pe.breakdown_json->>'adjustment_only')::boolean, false)
                  and jsonb_array_length(coalesce(pe.breakdown_json->'adjustments', '[]'::jsonb)) = 0) then
        delete from public.super_records where payroll_entry_id = a.applied_entry_id and batch_id is null and status <> 'paid';
        delete from public.payroll_entries where id = a.applied_entry_id;
      end if;
    end if;
    if a.applied_run_id is not null then v_touched := v_touched || a.applied_run_id; end if;
    update public.payroll_entry_corrections set adjustment_status = 'pending', applied_run_id = null,
           applied_entry_id = null, applied_at = null where id = a.id;
    v_reclaimed := v_reclaimed + 1;
  end loop;
  foreach v_other in array v_touched loop perform public._payroll_recompute_run_totals(v_other); end loop;

  -- 2. apply every pending adjustment to this run
  for a in
    select c.*, r.run_number as source_run_number from public.payroll_entry_corrections c
      join public.payroll_runs r on r.id = c.payroll_run_id
     where c.tenant_id = v_run.tenant_id and c.kind = 'next_run_adjustment' and c.adjustment_status = 'pending'
     order by c.corrected_at
     for update of c
  loop
    select id into v_eid from public.payroll_entries where payroll_run_id = _run_id and employee_id = a.employee_id
     order by created_at limit 1;
    if v_eid is null then
      insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, total_hours, shifts, hourly_rate,
                                          gross_pay, tax_amount, super_amount, net_pay, breakdown_json)
      values (v_run.tenant_id, _run_id, a.employee_id, 0, 0, 0, 0, 0, 0, 0, jsonb_build_object('adjustment_only', true))
      returning id into v_eid;
    end if;
    update public.payroll_entries set
      gross_pay = gross_pay + a.delta_gross, tax_amount = tax_amount + a.delta_tax,
      super_amount = super_amount + a.delta_super, net_pay = net_pay + a.delta_net,
      breakdown_json = coalesce(breakdown_json, '{}'::jsonb) || jsonb_build_object('adjustments',
        coalesce(breakdown_json->'adjustments', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
          'correction_id', a.id, 'source_run_id', a.payroll_run_id, 'source_run_number', a.source_run_number,
          'reason', a.reason, 'corrected_at', a.corrected_at,
          'delta_gross', a.delta_gross, 'delta_tax', a.delta_tax, 'delta_super', a.delta_super, 'delta_net', a.delta_net,
          'delta_hours', a.delta_hours)))
     where id = v_eid;
    if a.delta_super <> 0 then
      update public.super_records set super_amount = super_amount + a.delta_super,
             sg_amount = coalesce(sg_amount, super_amount) + a.delta_super
       where payroll_entry_id = v_eid and batch_id is null and status <> 'paid';
      if not found then
        insert into public.super_records (tenant_id, employee_id, payroll_entry_id, payroll_run_id, super_amount, sg_amount, salary_sacrifice_amount, due_date)
        values (v_run.tenant_id, a.employee_id, v_eid, _run_id, a.delta_super, a.delta_super, 0, v_run.period_end);
      end if;
    end if;
    update public.payroll_entry_corrections set adjustment_status = 'applied', applied_run_id = _run_id,
           applied_entry_id = v_eid, applied_at = now() where id = a.id;
    v_applied := v_applied + 1;
  end loop;
  perform public._payroll_recompute_run_totals(_run_id);

  select coalesce(jsonb_agg(jsonb_build_object('entry_id', pe.id, 'employee_id', pe.employee_id, 'net_pay', pe.net_pay)), '[]'::jsonb)
    into v_neg from public.payroll_entries pe where pe.payroll_run_id = _run_id and (pe.net_pay < 0 or pe.gross_pay < 0);

  if v_applied > 0 or v_reclaimed > 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_run.tenant_id, v_uid, 'payroll_adjustments_applied', 'payroll_run', _run_id,
            jsonb_build_object('applied', v_applied, 'reclaimed', v_reclaimed));
  end if;
  return jsonb_build_object('applied', v_applied, 'reclaimed', v_reclaimed, 'negative_entries', v_neg);
end $$;

-- Flag a mismatch: staff on any entry of their tenant, or a worker on their own entry.
create or replace function public.flag_payroll_entry(_entry_id uuid, _note text)
returns uuid language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid(); v_entry record; v_staff boolean; v_source text; v_id uuid; v_note text := btrim(coalesce(_note, ''));
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  select pe.id, pe.tenant_id, pe.employee_id, pe.payroll_run_id, r.run_number, e.full_name
    into v_entry from public.payroll_entries pe
    join public.payroll_runs r on r.id = pe.payroll_run_id
    left join public.employees e on e.id = pe.employee_id
   where pe.id = _entry_id;
  if v_entry.id is null then raise exception 'payroll entry not found'; end if;
  v_staff := public.is_tenant_staff(v_uid)
             and (public.has_role(v_uid, 'platform_admin'::public.app_role) or v_entry.tenant_id = public.get_user_tenant_id(v_uid));
  if v_staff then v_source := 'staff';
  elsif v_entry.tenant_id = public.get_user_tenant_id(v_uid) and v_entry.employee_id = public.my_employee_id() then v_source := 'worker';
  else raise exception 'forbidden' using errcode = '42501'; end if;
  if length(v_note) < 10 then raise exception 'note_required: describe the mismatch (at least 10 characters)'; end if;

  insert into public.payroll_entry_flags (tenant_id, payroll_run_id, payroll_entry_id, employee_id, source, note, raised_by)
  values (v_entry.tenant_id, v_entry.payroll_run_id, _entry_id, v_entry.employee_id, v_source, v_note, v_uid)
  returning id into v_id;
  perform public._notify_payroll_managers(v_entry.tenant_id, 'Pay mismatch flagged',
    'Run ' || v_entry.run_number || ' — ' || coalesce(v_entry.full_name, 'a worker') || ': ' || left(v_note, 200),
    'warning', '/payroll');
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_entry.tenant_id, v_uid, 'payroll_entry_flagged', 'payroll_entry', _entry_id,
          jsonb_build_object('flag_id', v_id, 'source', v_source, 'note', v_note));
  return v_id;
end $$;

create or replace function public.dismiss_payroll_entry_flag(_flag_id uuid, _note text)
returns void language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); f public.payroll_entry_flags; v_note text := btrim(coalesce(_note, ''));
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into f from public.payroll_entry_flags where id = _flag_id for update;
  if f.id is null then raise exception 'flag not found'; end if;
  if not public.has_role(v_uid, 'platform_admin'::public.app_role) and f.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if f.status <> 'open' then raise exception 'flag is already %', f.status; end if;
  if f.employee_id = public.my_employee_id() then
    raise exception 'forbidden: a flag on your own pay is closed by another manager or admin' using errcode = '42501';
  end if;
  if length(v_note) < 10 then raise exception 'note_required: say why no correction is needed (at least 10 characters)'; end if;
  update public.payroll_entry_flags set status = 'dismissed', resolved_by = v_uid, resolved_at = now(), resolution_note = v_note
   where id = _flag_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (f.tenant_id, v_uid, 'payroll_entry_flag_dismissed', 'payroll_entry', f.payroll_entry_id,
          jsonb_build_object('flag_id', _flag_id, 'note', v_note));
end $$;

-- Discard a DRAFT run (e.g. it has hours that could not be priced and the classification has since been
-- fixed). Everything the draft consumed goes back to pending so the replacement run picks it up:
-- next-run adjustments, cancellation pay items and km reimbursements. Approved/processed/paid runs can
-- never be discarded (the lock trigger refuses the delete too).
create or replace function public.discard_payroll_run_draft(_run_id uuid, _reason text)
returns jsonb language plpgsql volatile security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid(); v_run public.payroll_runs; v_reason text := btrim(coalesce(_reason, ''));
  v_adj int; v_cancel int; v_km int; v_entries int;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'forbidden: only a manager, company admin or platform admin can discard a pay run' using errcode = '42501';
  end if;
  select * into v_run from public.payroll_runs where id = _run_id for update;
  if v_run.id is null then raise exception 'payroll run not found'; end if;
  if not public.has_role(v_uid, 'platform_admin'::public.app_role) and v_run.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_run.status <> 'draft' then
    raise exception 'PAYROLL_LOCKED: run % is % and cannot be discarded — correct its entries instead', v_run.run_number, v_run.status;
  end if;
  if length(v_reason) < 10 then raise exception 'reason_required: say why the draft is discarded (at least 10 characters)'; end if;
  if exists (select 1 from public.super_batches where payroll_run_id = _run_id)
     or exists (select 1 from public.super_records where payroll_run_id = _run_id and (batch_id is not null or status = 'paid')) then
    raise exception 'super_already_batched: super from run % is already in a clearing-house batch', v_run.run_number;
  end if;

  update public.payroll_entry_corrections set adjustment_status = 'pending', applied_run_id = null,
         applied_entry_id = null, applied_at = null
   where applied_run_id = _run_id and adjustment_status = 'applied';
  get diagnostics v_adj = row_count;
  update public.cancellation_pay_items set status = 'pending', payroll_run_id = null, updated_at = now()
   where payroll_run_id = _run_id and status = 'paid';
  get diagnostics v_cancel = row_count;
  update public.km_reimbursements set added_to_payroll = false, payroll_run_id = null
   where payroll_run_id = _run_id;
  get diagnostics v_km = row_count;
  delete from public.super_records where payroll_run_id = _run_id;
  delete from public.payroll_entries where payroll_run_id = _run_id;
  get diagnostics v_entries = row_count;
  delete from public.payroll_runs where id = _run_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_run.tenant_id, v_uid, 'payroll_run_discarded', 'payroll_run', _run_id, to_jsonb(v_run),
          jsonb_build_object('reason', v_reason, 'entries', v_entries, 'adjustments_released', v_adj,
                             'cancellation_items_released', v_cancel, 'km_released', v_km));
  return jsonb_build_object('run_number', v_run.run_number, 'entries', v_entries, 'adjustments_released', v_adj,
                            'cancellation_items_released', v_cancel, 'km_released', v_km);
end $$;

-- =====================================================================================================
-- Grants: internal helpers are not client-callable; the RPCs are.
-- =====================================================================================================
revoke execute on function public._schads_hm_minutes(text) from public, anon, authenticated;
revoke execute on function public._schads_band_minutes(integer, integer) from public, anon, authenticated;
revoke execute on function public._schads_day_type(date, date[]) from public, anon, authenticated;
revoke execute on function public._schads_money_text(numeric) from public, anon, authenticated;
revoke execute on function public._schads_calc_pay(jsonb, numeric, text, text, text, numeric, boolean, boolean, boolean, numeric, numeric) from public, anon, authenticated;
revoke execute on function public._schads_sleepover_bands_by_date(jsonb, text) from public, anon, authenticated;
revoke execute on function public._schads_calc_sleepover_by_date(jsonb, jsonb, date[], boolean, numeric) from public, anon, authenticated;
revoke execute on function public._schads_jurisdiction(text) from public, anon, authenticated;
revoke execute on function public._schads_holidays(text, date, date) from public, anon, authenticated;
revoke execute on function public._schads_find_rate(uuid, integer, integer, text, text, date) from public, anon, authenticated;
revoke execute on function public._schads_get_rate(uuid, integer, integer, text, text, date) from public, anon, authenticated;
revoke execute on function public._notify_payroll_managers(uuid, text, text, text, text) from public, anon, authenticated;
revoke execute on function public._shift_pay_mark_review(uuid, text, jsonb, numeric, text, uuid) from public, anon, authenticated;
revoke execute on function public._compute_shift_pay(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.tg_client_shift_compute_pay() from public, anon, authenticated;
revoke execute on function public._payroll_recompute_run_totals(uuid) from public, anon, authenticated;
revoke execute on function public.tg_payroll_run_lock() from public, anon, authenticated;
revoke execute on function public.tg_payroll_entry_lock() from public, anon, authenticated;
revoke execute on function public.tg_client_shift_worker_pay_guard() from public, anon, authenticated;
revoke execute on function public.tg_attendance_worker_guard() from public, anon, authenticated;

revoke execute on function public.recalculate_shift_pay(uuid) from public, anon;
revoke execute on function public.correct_payroll_entry(uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, uuid) from public, anon;
revoke execute on function public.apply_payroll_adjustments(uuid) from public, anon;
revoke execute on function public.flag_payroll_entry(uuid, text) from public, anon;
revoke execute on function public.dismiss_payroll_entry_flag(uuid, text) from public, anon;
grant execute on function public.recalculate_shift_pay(uuid) to authenticated;
grant execute on function public.correct_payroll_entry(uuid, text, numeric, numeric, numeric, numeric, numeric, numeric, uuid) to authenticated;
grant execute on function public.apply_payroll_adjustments(uuid) to authenticated;
grant execute on function public.flag_payroll_entry(uuid, text) to authenticated;
grant execute on function public.dismiss_payroll_entry_flag(uuid, text) to authenticated;
revoke execute on function public.discard_payroll_run_draft(uuid, text) from public, anon;
grant execute on function public.discard_payroll_run_draft(uuid, text) to authenticated;

select public._attach_auditor_write_block();
