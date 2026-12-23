-- P14 (1 of 4, the part the award settles): no evening or night loading on a Saturday, Sunday or public holiday.
--
-- SCHADS (MA000100, consolidated to 1 Dec 2026, PR814259): cl. 26.2 makes the Saturday and Sunday rates "in
-- substitution for and not cumulative upon" the shift premiums of cl. 29, and cl. 34.2 pays public holidays at
-- 250% instead of any shift or weekend rate. The engine added the evening (12.5%) and night (15%) loadings on
-- every day type, so weekend and public holiday evening and night work was overpaid. A Saturday or Sunday
-- shift that crosses midnight keeps its loadings: it is priced at its start day's rate, so its later day's
-- hours are already below that day's rate (cl. 26.1), and removing the loadings would pay it less still. A
-- public holiday shift never needs them: 250% is the highest rate.
--
-- This is the SQL port of src/lib/schads-engine.ts (calculateSchadsPay, calculateSleepoverPayByDate), kept in
-- step by supabase/tests/schads_pay_parity_regression.sql and src/test/schads-parity.test.ts. Only the loading
-- lines change; both functions are otherwise exactly 20260929050000's.
--
-- Not changed here (sent to the owner, see the P14 PR): whether a weekday loading belongs to the WHOLE shift by
-- its finish or start time (cl. 29.2/29.3) rather than to the hours inside 18:00-24:00 / 00:00-06:00, which turns
-- on who is a shiftworker (cl. 29.1) and how the casual loading combines; and how time worked during a sleepover
-- is paid (cl. 25.7(e): at the overtime rate, minimum one hour).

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
  -- Saturday, Sunday and public holiday rates replace the shift loadings (SCHADS cl. 26.2, cl. 34.2), except
  -- on a Saturday or Sunday shift that crosses midnight: it is priced at its start day's rate, so its later
  -- day's hours are already below that day's rate (cl. 26.1), and it keeps the loadings (calculateSchadsPay).
  -- A public holiday shift never needs them: 250% is the highest rate.
  v_loading := case when _day_type = 'weekday'
                      or (_day_type in ('saturday', 'sunday')
                          and public._schads_hm_minutes(_end_time) > 0
                          and public._schads_hm_minutes(_end_time) <= public._schads_hm_minutes(_start_time)) then
                 (v_night_h * v_nratio) * v_base * (_rate->>'night_loading')::numeric
               + (v_even_h * v_nratio) * v_base * (_rate->>'evening_loading')::numeric
               else 0 end;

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
    -- A weekend or public holiday date takes its own rate instead of the shift loadings (cl. 26.2, 34.2).
    if v_dt = 'weekday' then
      v_loading := v_loading
        + coalesce((r.v->>'nightHours')::numeric, 0) * v_base * (_rate->>'night_loading')::numeric
        + coalesce((r.v->>'eveningHours')::numeric, 0) * v_base * (_rate->>'evening_loading')::numeric;
    end if;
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
