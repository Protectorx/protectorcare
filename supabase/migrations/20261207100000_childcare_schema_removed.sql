-- The childcare (early learning) segment's database objects are removed.
--
-- The segment left the application in 20261207090000 (job unscheduled, capability switched off). This removes
-- what was only ever for it:
--   * its 20 tables (childcare_* and tenant_ccss_credentials) with their data, policies, triggers and indexes;
--   * the 14 functions that served only those tables, the rostering block on client_shifts and its override;
--   * the columns on shared tables that pointed into it: invoices.guardian_id, family_portal_users.guardian_id,
--     client_shifts.regulatory_override;
--   * its settings rows: the care.childcare capability, the CCS rate subscription, its two regulator rules, its
--     qualification-type mappings, and the events its daily job raised;
--   * its branch in each shared function, which is otherwise left exactly as it was.
--
-- THIS CANNOT BE UNDONE ONCE APPLIED: the childcare data is deleted with the tables. Take a backup first if any
-- of it is wanted. Deploy the application without childcare before applying this (the previous version of the
-- schedule screen selects client_shifts.regulatory_override).
--
-- Production ran 20261212110311_childcare_schema_drop and 20261212115939_childcare_guardian_columns_pinned before
-- this migration, so the childcare tables are already gone there. Every drop of a table, column, policy or
-- constraint here therefore says "if exists": on production it removes what is left, and on a database built from
-- these migrations it does exactly what it did before.
--
-- Left as they are, on purpose: the value 'childcare' stays allowed in incidents.program and
-- regulatory_notifications.program (and 'acecqa' as a regulator), because those are records of what happened;
-- and the childcare values of qualification_type_enum stay, because an enum's values cannot be dropped.

-- 1. The rostering block on shifts, and its override.
drop trigger if exists trg_client_shifts_regulatory_check on public.client_shifts;
-- 2. Shared functions, each as it stood less its childcare branch.
CREATE OR REPLACE FUNCTION public.route_incident_to_regulator()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_program text; v_priority smallint; v_due timestamptz;
  v_rule public.regulator_rules; v_cat public.incident_categories;
  v_programs text[]; v_plan uuid; v_class uuid; v_reason text;
  v_reportable boolean := false; v_caps int;
begin
  v_program := nullif(new.program, '');

  if v_program is null then
    select array_agg(distinct ec.program) into v_programs
    from public.engagement_classifications ec
    where ec.client_id = new.client_id
      and ec.effective_from <= coalesce(new.occurred_at, new.reported_at, now())::date
      and (ec.effective_to is null or ec.effective_to >= coalesce(new.occurred_at, new.reported_at, now())::date);
    if v_programs is not null and array_length(v_programs,1) = 1 then
      v_program := v_programs[1];
      select ec.care_plan_id, ec.id into v_plan, v_class
      from public.engagement_classifications ec
      where ec.client_id = new.client_id and ec.program = v_program
        and ec.effective_to is null
      order by ec.version desc limit 1;
    elsif v_programs is not null and array_length(v_programs,1) > 1 then
      v_reason := format('client holds concurrent engagements across programmes (%s) — incident cannot be tied to one',
                         array_to_string(v_programs, ' + '));
    end if;
  end if;

  if v_program is null and v_reason is null then
    select count(*) into v_caps from public.tenant_capabilities tc
      where tc.tenant_id = new.tenant_id and tc.enabled = true
        and tc.capability in ('care.ndis','care.aged_care');
    if v_caps = 1 then
      select case tc.capability when 'care.ndis' then 'ndis'
                                when 'care.aged_care' then 'aged_care' end
        into v_program
      from public.tenant_capabilities tc
      where tc.tenant_id = new.tenant_id and tc.enabled = true
        and tc.capability in ('care.ndis','care.aged_care');
    else
      v_reason := 'programme could not be inferred (no engagement classification, and the tenant has no single enabled care programme)';
    end if;
  end if;

  if v_program is not null then
    select * into v_cat from public.incident_categories
     where program = v_program and code = new.incident_type and is_active;
    if v_cat.id is not null then
      v_reportable := v_cat.is_reportable;
      v_priority := coalesce(v_cat.priority, 2);
    else
      v_reportable := new.severity in ('critical','high','serious');
      v_priority := case when new.severity in ('critical','serious') then 1 else 2 end;
    end if;
  else
    v_reportable := new.severity in ('critical','high','serious')
                    or exists (select 1 from public.incident_categories
                               where code = new.incident_type and is_reportable and is_active);
  end if;

  if not v_reportable then
    new.triage_status := 'not_required';
    return new;
  end if;

  if v_program is null then
    new.triage_status := 'needs_triage';
    new.triage_reason := coalesce(v_reason, 'programme unresolved');
    return new;
  end if;

  select * into v_rule from public.regulator_rules
   where program = v_program and priority = v_priority and is_active limit 1;
  if v_rule.id is null then
    new.triage_status := 'needs_triage';
    new.triage_reason := format('no regulator rule configured for %s priority %s', v_program, v_priority);
    return new;
  end if;

  -- THE CLOCK ANCHOR: key-personnel awareness, never record creation.
  v_due := public.incident_notification_due(
             coalesce(new.became_aware_at, new.reported_at, now()),
             new.tenant_id, v_program, v_priority);

  new.program      := v_program;
  new.care_plan_id := coalesce(new.care_plan_id, v_plan);
  new.engagement_classification_id := coalesce(new.engagement_classification_id, v_class);
  new.category_code := coalesce(new.category_code, v_cat.code);
  -- Legacy NDIS-only enum: populate ONLY when the code is genuinely one of its labels.
  if new.reportable_category is null and v_cat.code is not null
     and exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                 where t.typname = 'ndis_reportable_incident_category' and e.enumlabel = v_cat.code) then
    new.reportable_category := v_cat.code::public.ndis_reportable_incident_category;
  end if;
  -- Correcting the awareness time is a correction of the CLOCK — recompute.
  if tg_op = 'UPDATE' and new.became_aware_at is distinct from old.became_aware_at then
    new.notification_due_at := v_due;
  else
    new.notification_due_at := coalesce(new.notification_due_at, v_due);
  end if;
  new.triage_status := 'routed';
  new.triage_reason := null;
  return new;
end; $function$;
CREATE OR REPLACE FUNCTION public.seed_default_rates(_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  BEGIN
    INSERT INTO public.schads_pay_rates (
      tenant_id, classification_level, pay_point, description, base_hourly_rate,
      saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
      overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
      broken_shift_allowance_2br,
      is_active, effective_from, effective_to, stream, employment_type, source, verified_at, verified_source
    )
    SELECT
      _tenant_id, s.classification_level, s.pay_point, s.description, s.base_hourly_rate,
      s.saturday_multiplier, s.sunday_multiplier, s.public_holiday_multiplier, s.evening_loading, s.night_loading,
      s.overtime_first_2h_multiplier, s.overtime_after_2h_multiplier, s.sleepover_allowance, s.broken_shift_allowance,
      s.broken_shift_allowance_2br,
      true, s.effective_from, s.effective_to, s.stream, s.employment_type, s.source, s.verified_at, s.verified_source
    FROM (
      SELECT DISTINCT ON (stream, employment_type, classification_level, pay_point, effective_from) *
      FROM public.schads_pay_rates WHERE source = 'award_default'
      ORDER BY stream, employment_type, classification_level, pay_point, effective_from, tenant_id
    ) s
    ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'seed_default_rates: award provisioning skipped for %: %', _tenant_id, SQLERRM;
  END;

  BEGIN
    INSERT INTO public.ndis_price_guide
      (tenant_id, support_item_number, support_item_name, registration_group, unit,
       price_national, price_remote, price_very_remote, effective_from, effective_to,
       source, review_status)
    SELECT DISTINCT ON (pc.item_number)
      _tenant_id, pc.item_number, pc.item_name, pc.registration_group,
      CASE pc.unit WHEN 'H' THEN 'Hour' WHEN 'E' THEN 'Each' WHEN 'D' THEN 'Day'
                   WHEN 'WK' THEN 'Week' WHEN 'MON' THEN 'Month' WHEN 'YR' THEN 'Year'
                   ELSE pc.unit END,
      pc.price_national, pc.price_remote, pc.price_very_remote,
      pc.effective_from, pc.effective_to, 'papl_catalogue', 'active'
    FROM ndis.papl_catalogue pc
    WHERE pc.effective_from <= current_date
      AND (pc.effective_to IS NULL OR pc.effective_to >= current_date)
    ORDER BY pc.item_number, pc.effective_from DESC
    ON CONFLICT (tenant_id, support_item_number) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'seed_default_rates: price-guide provisioning skipped for %: %', _tenant_id, SQLERRM;
  END;
END;
$function$;
CREATE OR REPLACE FUNCTION public.tg_auto_subscribe_rate_sources()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF NEW.enabled IS NOT TRUE THEN RETURN NEW; END IF;
  IF NEW.capability = 'care.ndis' THEN
    INSERT INTO public.rate_update_subscriptions (tenant_id, source)
    VALUES (NEW.tenant_id, 'ndis_papl')
    ON CONFLICT (tenant_id, source) DO NOTHING;
  ELSIF NEW.capability = 'care.aged_care' THEN
    INSERT INTO public.rate_update_subscriptions (tenant_id, source)
    VALUES (NEW.tenant_id, 'hcp_subsidy')
    ON CONFLICT (tenant_id, source) DO NOTHING;
  END IF;
  IF NEW.capability IN ('care.ndis','care.aged_care') THEN
    INSERT INTO public.rate_update_subscriptions (tenant_id, source)
    VALUES (NEW.tenant_id, 'schads_award')
    ON CONFLICT (tenant_id, source) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public._shift_funding_tag(_segment text, _item text, _support_level text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select case
    when coalesce(_segment, 'ndis') = 'ndis' then 'NDIS' || coalesce(' · ' || case
         when _item ~ '^0[1-4]_' then 'Core'
         when _item ~ '^0[56]_' then 'Capital'
         when _item ~ '^(0[7-9]|1[0-5])_' then 'Capacity Building' end, '')
    when _segment = 'aged_care' then 'Aged Care' || coalesce(' · ' || nullif(btrim(_support_level), ''), '')
    else initcap(replace(_segment, '_', ' ')) end;
$function$;
CREATE OR REPLACE FUNCTION public.worker_mobile_complete_shift(_session_token text, _shift_id uuid, _lat double precision, _lng double precision, _note text, _wellbeing jsonb DEFAULT '{}'::jsonb, _km numeric DEFAULT NULL::numeric, _declared boolean DEFAULT false, _incident jsonb DEFAULT NULL::jsonb, _supports jsonb DEFAULT NULL::jsonb, _missed_reason text DEFAULT NULL::text, _medication text DEFAULT NULL::text, _transported boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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
    v_program := case _shift.segment when 'aged_care' then 'aged_care' else 'ndis' end;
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
end; $function$;
CREATE OR REPLACE FUNCTION public.worker_mobile_get_profile(_session_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; e record; m record; v_today date; v_super numeric; v_programs jsonb; v_quals jsonb; v_docs jsonb;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  select * into e from public.employees where id = _session.employee_id;
  select classification_level, pay_point, employment_type into m from public.schads_worker_mapping
   where employee_id = e.id and status = 'confirmed' order by updated_at desc limit 1;

  select coalesce(jsonb_agg(distinct case c.segment when 'aged_care' then 'Aged Care' else 'NDIS' end), '[]'::jsonb)
    into v_programs
    from public.client_shifts s join public.clients c on c.id = s.client_id
   where s.employee_id = e.id and s.shift_date >= v_today - 183;

  select coalesce((pe.breakdown_json->>'superRate')::numeric, 0.12) into v_super
    from public.payroll_entries pe join public.payroll_runs pr on pr.id = pe.payroll_run_id
   where pe.employee_id = e.id and pr.approved_at is not null order by pr.period_end desc limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', q.id, 'type', q.qualification_type::text, 'number', q.qualification_number,
           'issue_date', q.issue_date, 'expiry_date', q.expiry_date, 'has_file', q.document_url is not null,
           'days', case when q.expiry_date is not null then q.expiry_date - v_today end,
           'ai_read', q.ai_read, 'verified', q.verified_at is not null)
         order by q.expiry_date nulls last), '[]'::jsonb)
    into v_quals
    from public.employee_qualifications q where q.employee_id = e.id and q.deleted_at is null;

  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.document_name, 'type', d.document_type, 'expiry_date', d.expiry_date,
           'issued_date', d.issued_date, 'status', d.status, 'verified', d.verified_at is not null,
           'has_file', d.file_path is not null, 'source', d.source, 'uploaded_at', d.created_at,
           'scan', (select s.scan_status from public.upload_scans s where s.bucket = d.file_bucket and s.path = d.file_path))
         order by d.created_at desc, d.document_name), '[]'::jsonb)
    into v_docs
    from public.document_compliance d where d.employee_id = e.id;

  return jsonb_build_object(
    'full_name', e.full_name, 'job_position', e.position, 'address', e.address,
    'date_of_birth', e.date_of_birth, 'phone', e.phone, 'email', e.email,
    'employment_type', coalesce(m.employment_type, e.schads_employment_type),
    'schads', case when m.classification_level is not null then 'SCHADS L' || m.classification_level || coalesce('.' || m.pay_point, '') end,
    'programs', v_programs,
    'bank_bsb', e.bank_bsb, 'bank_mask', e.bank_account_number_mask, 'bank_name', e.bank_account_name,
    'super_fund', e.super_fund_name, 'super_usi_mask', e.super_usi_mask, 'super_member_mask', e.super_member_number_mask,
    'employer_super', coalesce(v_super, 0.12), 'voluntary_super_pct', coalesce(e.voluntary_super_pct, 0),
    'emergency', jsonb_strip_nulls(jsonb_build_object('name', e.emergency_contact_name, 'phone', e.emergency_contact_phone,
                   'relationship', e.emergency_contact_relationship)),
    'qualifications', v_quals, 'documents', v_docs, 'today', v_today);
end; $function$;
CREATE OR REPLACE FUNCTION public.tg_client_shift_worker_pay_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_emp uuid;
begin
  if current_user not in ('authenticated', 'anon') or pg_trigger_depth() > 1 then return new; end if;
  v_emp := public.my_employee_id();
  if v_emp is null or public.is_tenant_staff(auth.uid()) then return new; end if;
  if tg_op = 'INSERT' then
    if new.status in ('completed', 'approved') then
      raise exception 'workers cannot record a shift as already completed — complete it from the shift itself'
        using errcode = '42501';
    end if;
    if coalesce(new.unit_price, 0) <> 0 or new.ndis_support_item_number is not null or new.approved_by is not null
       or coalesce(new.is_locked, false) or coalesce(new.shift_pay_locked, false)
       or new.coordinator_authorized_by is not null or new.provider_authorized_by is not null
       or coalesce(new.subcontractor_liability, false) or new.delivered_by_entity_id is not null
       or coalesce(new.mileage_verified, false)
       or new.authorization_status is distinct from 'pending' and new.authorization_status is not null
       or new.service_type is not null or new.care_plan_id is not null
       or coalesce(new.day_type, 'weekday') <> 'weekday'
       or coalesce(new.allowances_json, '{}'::jsonb) not in ('{}'::jsonb, '[]'::jsonb) then
      raise exception 'workers cannot set the price, support item, approval, authorisation or lock of a shift — the office sets these'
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
  if new.ndis_support_item_number is distinct from old.ndis_support_item_number
     or new.service_type is distinct from old.service_type
     or new.segment is distinct from old.segment
     or new.care_plan_id is distinct from old.care_plan_id
     or new.delivered_by_entity_id is distinct from old.delivered_by_entity_id
     or new.subcontractor_liability is distinct from old.subcontractor_liability
     or new.day_type is distinct from old.day_type
     or new.allowances_json is distinct from old.allowances_json
     or new.mileage_verified is distinct from old.mileage_verified then
    raise exception 'workers cannot change the support item, service type, funding, provider or allowances of their shift — ask the office'
      using errcode = '42501';
  end if;
  if new.approved_by is distinct from old.approved_by
     or (new.status = 'approved') is distinct from (old.status = 'approved')
     or new.is_locked is distinct from old.is_locked or new.locked_at is distinct from old.locked_at
     or new.shift_pay_locked is distinct from old.shift_pay_locked or new.shift_pay_locked_at is distinct from old.shift_pay_locked_at
     or new.authorization_status is distinct from old.authorization_status
     or new.coordinator_authorized_by is distinct from old.coordinator_authorized_by
     or new.coordinator_authorized_at is distinct from old.coordinator_authorized_at
     or new.provider_authorized_by is distinct from old.provider_authorized_by
     or new.provider_authorized_at is distinct from old.provider_authorized_at then
    raise exception 'workers cannot approve, authorise or lock their own shift'
      using errcode = '42501';
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION public._tie_parent_ok(p_parent regclass)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  select p_parent::text = any ('{public.aged_care_claims,public.agent_plans,public.agent_sessions,public.agents,public.appointment_types,public.approval_instances,public.bank_accounts,public.bank_transactions,public.basiq_connections,public.behaviour_support_plans,public.bill_of_materials,public.business_entities,public.cancellation_pay_items,public.care_plan_goals,public.care_plans,public.carts,public.chat_sessions,public.client_consents,public.client_contacts,public.client_documents,public.client_shifts,public.clients,public.compliance_checklist_items,public.compliance_checklists,public.coordinator_billing_entries,public.coordinator_sessions,public.courses,public.crm_contacts,public.crm_deals,public.data_breach_assessments,public.departments,public.dex_reports,public.document_folders,public.email_campaigns,public.employees,public.engagement_classifications,public.equipment,public.events,public.expenses,public.family_portal_feedback,public.family_portal_users,public.file_attachments,public.form_submissions,public.forum_topics,public.funding_buckets,public.incidents,public.invoices,public.job_positions,public.leads,public.locations,public.manufacturing_orders,public.medications,public.message_threads,public.ndis_claims,public.partners,public.payments,public.payroll_bank_sessions,public.payroll_entries,public.payroll_runs,public.pos_orders,public.pos_sessions,public.privacy_complaints,public.products,public.projects,public.purchase_orders,public.qfr_reports,public.report_definitions,public.restrictive_practice_authorisations,public.roster_templates,public.sales_orders,public.service_records,public.shift_compliance_records,public.sil_coverage_shifts,public.sil_houses,public.sil_reconciliations,public.sil_roc_versions,public.super_batches,public.surveys,public.tasks,public.usign_envelopes,public.usign_recipients,public.vehicles,public.warehouses,public.workflows}'::text[]);
$function$;
CREATE OR REPLACE FUNCTION public._tie_reference_map()
 RETURNS TABLE(tbl text, col text, kind text, parent text, type_col text, type_value text, update_mode text, reason text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  select * from (values
    ('public.accounting_connections', 'access_token', 'external', null, null, null, null, 'accounting provider OAuth access token: accounting/sync.ts and _shared/accounting/{xero,myob,quickbooks}.ts call the provider with it; written only by accounting-callback and the token refresh in _shared/accounting/core.ts (service role)'),
    ('public.accounting_connections', 'connected_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.accounting_connections', 'external_org_id', 'external', null, null, null, null, 'the Xero tenant / QuickBooks realm / MYOB company file accounting/sync.ts pushes invoices into and pulls statuses from; written only by accounting-callback (service role)'),
    ('public.accounting_connections', 'refresh_token', 'external', null, null, null, null, 'accounting provider OAuth refresh token (_shared/accounting/core.ts refreshes with the platform client secret); written only by accounting-callback (service role)'),
    ('public.accounting_oauth_states', 'code_verifier', 'external', null, null, null, null, 'PKCE verifier accounting-callback sends to the provider''s token endpoint; written by the accounting connect step (service role)'),
    ('public.accounting_oauth_states', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.accounting_oauth_states', 'state', 'external', null, null, null, null, 'OAuth state: accounting-callback routes the provider''s authorisation code to this row''s tenant and owner'),
    ('public.accounting_oauth_states', 'subcontractor_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.activities', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.activities', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/ActivityTimeline.tsx:44, lib/automations/smsmarketing-crm.ts:47, lib/automations/timeoff-attendance.ts:16, lib/automations/plm-manufacturing.ts:50, lib/automations/elearning-hr.ts:18, lib/automations/incident-lifecycle.ts:47, lib/automations/appraisals-hr.ts:16'),
    ('public.activities', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = care_plan]'),
    ('public.activities', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = client]'),
    ('public.activities', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = employee]'),
    ('public.activities', 'entity_id', 'tenant', 'public.family_portal_feedback', 'entity_type', 'family_feedback', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = family_feedback]'),
    ('public.activities', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = incident]'),
    ('public.activities', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = invoice]'),
    ('public.activities', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = lead]'),
    ('public.activities', 'entity_id', 'tenant', 'public.manufacturing_orders', 'entity_type', 'manufacturing_order', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = manufacturing_order]'),
    ('public.activities', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = partner]'),
    ('public.activities', 'entity_id', 'tenant', 'public.purchase_orders', 'entity_type', 'purchase_order', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = purchase_order]'),
    ('public.activities', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = shift]'),
    ('public.adm_register', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.aged_care_claim_events', 'claim_id', 'tenant', 'public.aged_care_claims', null, null, 'static', 'names a row of public.aged_care_claims (column name, the writers and the definer readers)'),
    ('public.aged_care_claim_events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/AgedCareClaimsTab.tsx:210'),
    ('public.aged_care_claims', 'claim_batch_id', 'not_ref', null, null, null, null, 'groups the claims of one exported batch (a generated batch key; no batch table exists)'),
    ('public.aged_care_claims', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/AgedCareClaimsTab.tsx:247'),
    ('public.aged_care_claims', 'service_record_id', 'tenant', 'public.service_records', null, null, 'static', 'names a row of public.service_records (column name, the writers and the definer readers)'),
    ('public.agent_actions', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.agent_approvals', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.agent_plans', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.agent_sessions', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.agent_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.agents', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/agent-engine.ts:191'),
    ('public.ai_conversations', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ai_extraction_feedback', 'care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.ai_extraction_feedback', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.api_clients', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.app_installations', 'installed_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.applicants', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/automations/referrals-recruitment.ts:39, pages/Recruitment.tsx:103'),
    ('public.appraisals', 'reviewer_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_instances', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'approval subject (approval engine) [entity_type = care_plan]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'approval subject (approval engine) [entity_type = client]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'approval subject (approval engine) [entity_type = employee]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'approval subject (approval engine: start_approval_workflow, pages/Expenses.tsx:167, components/worker/WorkerExpensesTab.tsx:104) [entity_type = expense]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.family_portal_feedback', 'entity_type', 'feedback_submission', 'static', 'approval subject (approval engine) [entity_type = feedback_submission]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'approval subject (approval engine) [entity_type = incident]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'approval subject (approval engine) [entity_type = invoice]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.leave_requests', 'entity_type', 'leave', 'static', 'approval subject (approval engine: start_approval_workflow, pages/TimeOff.tsx:84) [entity_type = leave]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'plan_management', 'static', 'approval subject (approval engine) [entity_type = plan_management]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.restrictive_practice_authorisations', 'entity_type', 'restrictive_practice', 'static', 'approval subject (approval engine: start_approval_workflow, components/client-management/RestrictivePracticeTab.tsx:80) [entity_type = restrictive_practice]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.service_change_requests', 'entity_type', 'service_change_request', 'static', 'approval subject (approval engine: start_approval_workflow, request_service_change (definer)) [entity_type = service_change_request]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'approval subject (approval engine) [entity_type = shift]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'worker', 'static', 'approval subject (approval engine) [entity_type = worker]'),
    ('public.approval_instances', 'workflow_id', 'tenant', 'public.approval_workflows', null, null, 'static', 'names a row of public.approval_workflows (column name, the writers and the definer readers)'),
    ('public.approval_requests', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = care_plan]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = client]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = employee]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = incident]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = invoice]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = shift]'),
    ('public.approval_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Approvals.tsx:48, pages/WorkerPortal.tsx:129'),
    ('public.approval_workflows', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/approvals/ApprovalWorkflowsAdmin.tsx:63'),
    ('public.audit_logs', 'entity_id', 'exempt', null, null, null, null, 'free-form audit subject; the readers display it and the definer writers stamp it (audit_logs ties: 20261029152000 audit_logs_client_own_row)'),
    ('public.audit_logs', 'user_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/audit-log.ts:14 (logAudit / logAuditAction), components/client-management/RosteringTab.tsx:179, and the offline replay (lib/offline/sync-engine.ts) only for the signed-in user''s own queued rows (round 3, G4 part 1); RESTRICTIVE audit_logs_client_own_row (20261029152000)'),
    ('public.audit_notes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.audit_notes', 'provider_response_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.employees', 'target_type', 'employee', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = employee]'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.incidents', 'target_type', 'incident', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = incident]'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.client_shifts', 'target_type', 'shift', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = shift]'),
    ('public.audit_results', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.audit_section_reviews', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: components/auditor/AuditorShiftReview.tsx:167'),
    ('public.auditor_assignments', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.auditor_assignments', 'assigned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'confirmed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.auditor_assignments', 'result_submitted_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.automation_rules', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.bank_accounts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/BankAccountsManager.tsx:58'),
    ('public.bank_import_logs', 'imported_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.bank_transactions', 'external_id', 'exempt', null, null, null, null, 'the Basiq transaction id basiq-sync dedupes by within one bank account; a client value affects only its own tenant''s account (bank_account_id is tied)'),
    ('public.bank_transactions', 'reconciled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.basiq_connections', 'basiq_user_id', 'external', null, null, null, null, 'the Basiq user basiq-sync reads transactions of with the platform''s SERVER_ACCESS token and imports into the connection''s tenant; basiq-sync also requires it to be recorded on a profile of that tenant (profiles.basiq_user_id); no server code creates connections yet'),
    ('public.basiq_connections', 'connection_id', 'external', null, null, null, null, 'the Basiq connection basiq-sync filters that user''s transactions by (platform SERVER_ACCESS token); no server code creates connections yet'),
    ('public.behaviour_support_plans', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RpComplianceSection.tsx:112'),
    ('public.bill_of_materials', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.blog_posts', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.budget_ledger', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/funding-engine.ts:89, lib/funding-engine.ts:123'),
    ('public.budget_ledger', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.budget_ledger', 'funding_bucket_id', 'tenant', 'public.funding_buckets', null, null, 'static', 'names a row of public.funding_buckets (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'invoice_id', 'tenant', 'public.invoices', null, null, 'static', 'names a row of public.invoices (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'client_shift', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = client_shift]'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.invoices', 'source_type', 'invoice', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = invoice]'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'shift', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = shift]'),
    ('public.business_entities', 'invited_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entities', 'own_tenant_id', 'pinned', 'public.tenants', null, null, 'trigger', 'the entity''s own workspace tenant, set only by provision_subcontractor_workspace (definer); ensure_mirror_client copies participants into it (FK to tenants)'),
    ('public.business_entities', 'referred_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entities', 'referred_by_tenant_id', 'tenant_col', 'public.tenants', null, null, 'trigger', 'the referring tenant, stamped by tg_business_entities_prtcas_only as the adder''s tenant; person_in_tenant_scope trusts it as a link, so it may only be the row''s or the caller''s tenant (FK to tenants)'),
    ('public.business_entities', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entity_documents', 'uploaded_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/entities/OnboardingForm.tsx:199 omits uploaded_by (NULL)'),
    ('public.business_entity_documents', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entity_members', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a member login of a business entity; FK to auth.users; no client writer (entity invite functions) (tenant: public.business_entities via entity_id)'),
    ('public.call_logs', 'caller_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.call_logs', 'receiver_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.cancellation_pay_items', 'payroll_run_id', 'tenant', 'public.payroll_runs', null, null, 'static', 'names a row of public.payroll_runs (column name, the writers and the definer readers)'),
    ('public.care_alert_log', 'care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.care_minute_entries', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.care_plans', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/onboarding/GuidedOnboardingWizard.tsx:194 omits created_by (NULL)'),
    ('public.catalog_items', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/CatalogItemsManager.tsx:57'),
    ('public.chat_sessions', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.chat_sessions', 'family_user_id', 'tenant', 'public.family_portal_users', null, null, 'static', 'names a row of public.family_portal_users (column name, the writers and the definer readers)'),
    ('public.claim_gate_config', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_allergies', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_allergies', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_allergies', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_attendance', 'overrun_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_clinical_conflicts', 'proposed_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_clinical_conflicts', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_clinical_profile', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_clinical_profile', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_conditions', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_conditions', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_consents', 'revoked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_consents', 'share_with_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_documents', 'file_path', 'storage_path', 'files', null, null, 'files', 'files object of a client document: participant-reports (sign), print-document (client_document) and mportal-document-url (path from mportal_document_access) sign it with the service role. Writers: DocumentsTab (client-docs/{tenant}/{client}/..., '''' for a requested document), record_service_agreement_signed and mportal_coord_file_document (definer, client-docs/{tenant}/{client}/...), participant-reports (service role, {tenant}/participant-reports/{client}/...). Rule files: in the files namespace of the row''s tenant'),
    ('public.client_documents', 'shared_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_intake_progress', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.client_intake_progress', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_notes', 'delivered_by_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_notes', 'quality_reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_shifts', 'coordinator_authorized_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_shifts', 'delivered_by_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_shifts', 'delivered_provider_id', 'exempt', null, null, null, null, 'ndis.providers id (platform directory, no tenant); task #4''s tg_client_shift_authorization_guard refuses a caller-set value and tg_client_shift_authorization_scope / tg_attendance_delivering_provider stamp it'),
    ('public.client_shifts', 'provider_authorized_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.clients', 'firewall_mode_set_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.clients', 'source_participant_id', 'pinned', null, null, null, 'trigger', 'a mirror client''s source participant in the umbrella tenant (cross-tenant by design), set only by ensure_mirror_client (definer); tg_sync_mirror_location and the portal message functions follow it'),
    ('public.clients', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.clinical_appointments', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/ClinicalBookingsTab.tsx:101 omits created_by (NULL)'),
    ('public.communications', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/communication-service.ts:161 omits created_by (NULL)'),
    ('public.communications', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'communication log subject (lib/communications) [entity_type = client]'),
    ('public.communications', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'communication log subject (lib/communications) [entity_type = employee]'),
    ('public.communications', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'communication log subject (lib/communications) [entity_type = invoice]'),
    ('public.communications', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'communication log subject (lib/communications) [entity_type = lead]'),
    ('public.communications', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'communication log subject (lib/communications) [entity_type = partner]'),
    ('public.compliance_business_profiles', 'logo_path', 'storage_path', 'compliance-logos', null, null, null, 'logo compliance-doc-download embeds and compliance-business-profile signs (service role). Written only by compliance-business-profile attach-logo (service role), which requires the caller''s own {email}/ folder; no client write policy, client INSERT / UPDATE revoked (20261029153000)'),
    ('public.compliance_checklists', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/compliance/ComplianceChecklistManager.tsx:59, lib/automations/client-onboard.ts:58'),
    ('public.compliance_doc_entitlements', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_doc_purchases', 'purchased_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_documents', 'file_path', 'storage_path', 'compliance-docs', null, null, 'platform', 'paid template compliance-doc-download signs or downloads (service role) for an entitled buyer. Platform table, written by platform admins only (policy). Rule platform: never inside a tenant''s {tenant}/ folder of the bucket (bulk-upload-compliance stores tenant files there)'),
    ('public.compliance_escalations', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_overrides', 'overridden_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_overrides', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.conflict_disclosures', 'context_ref', 'exempt', null, null, null, null, 'free context handle recorded by record_conflict_disclosure (definer) for display only'),
    ('public.conflict_disclosures', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.conflict_disclosures', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.conflict_disclosures', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant): naming any provider is by design'),
    ('public.conflict_disclosures', 'witnessed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.contractor_compliance_faults', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.contractor_compliance_faults', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant); faults are recorded by record_contractor_fault (definer)'),
    ('public.contractor_compliance_faults', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.contractor_compliance_faults', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.coordinator_assignments', 'assigned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_assignments', 'ended_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_assignments', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.coordinator_billing_entries', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.courses', 'instructor_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.crm_activities', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/automations/socialmarketing-crm.ts:73, lib/automations/bookings-crm.ts:67, lib/automations/smsmarketing-crm.ts:36, lib/automations/subscriptions-crm.ts:39, lib/automations/emailmarketing-crm.ts:63'),
    ('public.crm_contacts', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.crm_deals', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.data_breach_assessments', 'assessed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.data_breach_assessments', 'discovered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.demo_requests', 'lead_id', 'exempt', null, null, null, null, 'demo_requests has no client write policy (prtcas enquiry functions only)'),
    ('public.departments', 'manager_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.dex_report_events', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/DexReportTab.tsx:65 omits created_by (NULL)'),
    ('public.dex_report_events', 'report_id', 'tenant', 'public.dex_reports', null, null, 'static', 'names a row of public.dex_reports (column name, the writers and the definer readers)'),
    ('public.document_compliance', 'file_path', 'storage_path', 'compliance-docs', 'file_bucket', null, 'tenant', 'worker document print-document signs (service role) from file_bucket (compliance-docs or worker-documents). Writers: worker_mobile_add_document (definer, service role only: {tenant}/{employee}/worker-uploads/...) and bulk-upload-compliance''s {tenant}/... files. Rule tenant: the first folder is the row''s tenant'),
    ('public.document_compliance', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.document_folders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Documents.tsx:60'),
    ('public.email_campaigns', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/SmsMarketing.tsx:59 omits created_by (NULL)'),
    ('public.email_campaigns', 'scheduled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.email_campaigns', 'sent_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.email_send_log', 'provider_message_id', 'external', null, null, null, null, 'SES MessageId: ses-sns-events -> record_email_feedback routes a bounce or complaint to this row''s tenant (and its sending reputation); written by process-email-queue (service role)'),
    ('public.emar_records', 'administered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.employee_qualifications', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.employee_qualifications', 'document_url', 'storage_path', 'qualification-documents', null, null, 'qualification', 'qualification-signed-url and worker-mobile-qualification-signed-url sign it, worker-mobile-qualification-upload removes it (service role). Writers: set_qualification_document_url (definer, QualificationDialog) and worker_mobile_set_qualification_document_url (worker-mobile-qualification-upload, service role), both {tenant}/{employee}/{qualification}/... Rule qualification: {row tenant}/{row employee}/...'),
    ('public.employee_qualifications', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.employees', 'onboarding_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.employees', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory; trg_employees_provider_link_guard already restricts changes'),
    ('public.employees', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.engineering_changes', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.engineering_changes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.enrollments', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.entity_worker_invitations', 'invited_by', 'person', 'public.profiles', null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.entity_worker_invitations', 'invitee_user_id', 'person', 'public.profiles', null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.entity_worker_invitations', 'workspace_tenant_id', 'tenant_col', null, null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.equipment', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.error_logs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.expenses', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.expenses', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/worker/WorkerExpensesTab.tsx:98, lib/automations/fleet-finance.ts:24, pages/Expenses.tsx:162'),
    ('public.fairness_alerts', 'acknowledged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.fairness_alerts', 'metric_id', 'tenant', 'public.fairness_metrics', null, null, 'static', 'names a row of public.fairness_metrics (column name, the writers and the definer readers)'),
    ('public.family_portal_feedback', 'portal_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_feedback', 'portal_user_id', 'tenant', 'public.family_portal_users', null, null, 'static', 'names a row of public.family_portal_users (column name, the writers and the definer readers)'),
    ('public.family_portal_users', 'access_scope_set_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'nominated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.field_tasks', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.field_tasks', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/FieldService.tsx:32'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = care_plan]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = client]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.document_folders', 'entity_type', 'document', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = document]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = employee]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = expense]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = incident]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = invoice]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = shift]'),
    ('public.file_attachments', 'uploaded_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/FileUpload.tsx:63, pages/Documents.tsx:75'),
    ('public.form_submissions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.form_submissions', 'payload', 'storage_path', 'intake-uploads', null, 'claim_file', null, 'payload->>''claim_file'': the claim document check-claim downloads (service role). Set only by submit-form (service role: claims/{submission}/{uuid}.{ext}; it drops a client-sent claim_file / plan_file); no client write policy, client INSERT / UPDATE revoked (20261029153000)'),
    ('public.forum_replies', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.forum_topics', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.funding_periods', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.idempotency_keys', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.incidents', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.integration_status', 'updated_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.invoice_adjustments', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/InvoiceAdjustmentLog.tsx:53'),
    ('public.invoices', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.invoices', 'billing_care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.invoices', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: pages/DataMigration.tsx:324 writes an unresolved payload (dynamic: ''DataMigration CSV import: record.tenant_'')'),
    ('public.invoices', 'external_id', 'exempt', null, null, null, null, 'the invoice in the tenant''s own accounting system: accounting/sync.ts pulls its status with the tenant''s own OAuth token (accounting_connections, server-only), so a client value reaches only the tenant''s own books'),
    ('public.invoices', 'external_provider', 'exempt', null, null, null, null, 'which accounting provider external_id belongs to (accounting/sync.ts filter); the tenant''s own books only'),
    ('public.invoices', 'pm_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.invoices', 'reopened_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.invoices', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'client_shift', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = client_shift]'),
    ('public.invoices', 'source_id', 'tenant', 'public.expenses', 'source_type', 'expense', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = expense]'),
    ('public.invoices', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'shift', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = shift]'),
    ('public.ip_allowlists', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.km_reimbursements', 'payroll_run_id', 'tenant', 'public.payroll_runs', null, null, 'static', 'names a row of public.payroll_runs (column name, the writers and the definer readers)'),
    ('public.knowledge_articles', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.leads', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.leads', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/CRM.tsx:394'),
    ('public.leads', 'demo_request_id', 'exempt', null, null, null, null, 'demo_requests is the platform enquiry inbox (no tenant_id); leads.demo_request_id is set only by the prtcas enquiry functions (definer) and read for display; no definer acts on a tenant lead through it'),
    ('public.leads', 'status_changed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.leave_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.legal_holds', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.data_breach_assessments', 'entity_type', 'data_breach_assessment', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = data_breach_assessment]'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = incident]'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.privacy_complaints', 'entity_type', 'privacy_complaint', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = privacy_complaint]'),
    ('public.legal_holds', 'released_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.locations', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Locations.tsx:51 omits created_by (NULL)'),
    ('public.maintenance_requests', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.maintenance_requests', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/automations/fleet-maintenance.ts:17, lib/automations/iot-maintenance.ts:43, pages/Maintenance.tsx:47'),
    ('public.manufacturing_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.mentions', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'mention subject [entity_type = care_plan]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'mention subject [entity_type = client]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'mention subject [entity_type = employee]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'mention subject [entity_type = incident]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'mention subject [entity_type = invoice]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'mention subject [entity_type = shift]'),
    ('public.mentions', 'mentioned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.mentions', 'mentioned_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.message_threads', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: hooks/use-secure-messaging.ts:245'),
    ('public.module_sessions', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.module_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ndis_claim_events', 'claim_id', 'tenant', 'public.ndis_claims', null, null, 'static', 'names a row of public.ndis_claims (column name, the writers and the definer readers)'),
    ('public.ndis_claim_events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/ndis-claim-repo.ts:66'),
    ('public.notes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.notes', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'note subject [entity_type = client]'),
    ('public.notes', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'note subject [entity_type = employee]'),
    ('public.notes', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'note subject [entity_type = expense]'),
    ('public.notes', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'note subject [entity_type = lead]'),
    ('public.notes', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'note subject [entity_type = partner]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'plan_management', 'static', 'note subject [entity_type = plan_management]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'provider', 'static', 'note subject [entity_type = provider]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'support_coordination', 'static', 'note subject [entity_type = support_coordination]'),
    ('public.notification_preferences', 'user_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/NotificationPreferences.tsx:56'),
    ('public.notifications', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ops_exceptions', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ops_policy_rules', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.org_deletion_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/admin/DeleteOrganisationWizard.tsx:113'),
    ('public.participant_engagements', 'chosen_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.participant_engagements', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.partners', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.payroll_bank_sessions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/payroll/PayrollBankPayments.tsx:119'),
    ('public.payroll_payment_batches', 'processed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.payroll_runs', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.payroll_runs', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/payroll-engine.ts:681'),
    ('public.platform_inbound_email', 'domain', 'external', null, null, null, null, 'the inbound mail domain pm-invoice-email-inbound routes PM invoices by (pm_email_intake_mailbox); set by definer RPCs (PmInboundEmailCard)'),
    ('public.pm_intake_mailboxes', 'local_part', 'external', null, null, null, null, 'inbound PM mailbox: pm-invoice-email-inbound routes an inbound email to the firm through pm_email_intake_mailbox; set by definer RPCs'),
    ('public.pm_invoice_intake', 'file_path', 'storage_path', 'pm-invoices', 'file_bucket', null, 'pm_entity', 'invoice extract-provider-invoice downloads (service role) once the caller is an admin of entity_id. Writers: create_pm_invoice_intake / attach_pm_intake_file (definer RPCs PmInvoiceIntakePanel calls: {entity}/{intake}/{file}) and pm-invoice-email-inbound (service role); no client privilege. Rule pm_entity: the first folder is the row''s entity (the trigger also judges a definer RPC a client calls)'),
    ('public.portal_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: defaults to auth.uid(); every client insert leaves the default'),
    ('public.portal_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.pos_sessions', 'closed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.pos_sessions', 'opened_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.print_jobs', 'document_id', 'exempt', null, null, null, null, 'free document handle of the print audit log (no parent table; print-service writes it); nothing dereferences it'),
    ('public.print_jobs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.privacy_complaints', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.privacy_config', 'privacy_officer_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.proda_audit_log', 'acted_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.proda_claim_queue', 'invoice_id', 'tenant', 'public.invoices', null, null, 'static', 'names a row of public.invoices (column name, the writers and the definer readers)'),
    ('public.proda_token_cache', 'access_token', 'external', null, null, null, null, 'PRODA bearer token submit-proda-claims sends claims with; written only by the PRODA edge functions (service role)'),
    ('public.profile_change_requests', 'cancelled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profile_change_requests', 'first_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profile_change_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/WorkerPortal.tsx:249'),
    ('public.profile_change_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profiles', 'basiq_user_id', 'external', null, null, null, null, 'the Basiq user basiq-connect mints a CLIENT_ACCESS consent token for (platform credentials); written only by basiq-connect (service role); the server-recorded Basiq identity basiq-sync checks a connection against'),
    ('public.projects', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.purchase_orders', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.qfr_report_events', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/QfrReportTab.tsx:75 omits created_by (NULL)'),
    ('public.qfr_report_events', 'report_id', 'tenant', 'public.qfr_reports', null, null, 'static', 'names a row of public.qfr_reports (column name, the writers and the definer readers)'),
    ('public.qfr_reports', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/QfrReportTab.tsx:87 omits created_by (NULL)'),
    ('public.quality_alerts', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.quality_alerts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.quality_checks', 'checked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.reconciliations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/reconciliation-engine.ts:204'),
    ('public.record_messages', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/ChatterBox.tsx:59'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'record thread subject [entity_type = care_plan]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'record thread subject [entity_type = client]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'record thread subject [entity_type = employee]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'record thread subject [entity_type = incident]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'record thread subject [entity_type = invoice]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'record thread subject [entity_type = shift]'),
    ('public.referrals', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.regulatory_escalation_log', 'notification_id', 'tenant', 'public.regulatory_notifications', null, null, 'static', 'names a row of public.regulatory_notifications (column name, the writers and the definer readers)'),
    ('public.regulatory_notifications', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.reimbursements', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.rental_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.repair_orders', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.repair_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.report_definitions', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/ReportBuilder.tsx:167 omits created_by (NULL)'),
    ('public.report_schedules', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Reporting.tsx:402 omits created_by (NULL)'),
    ('public.report_schedules', 'report_definition_id', 'tenant', 'public.report_definitions', null, null, 'static', 'names a row of public.report_definitions (column name, the writers and the definer readers)'),
    ('public.restrictive_practice_authorisations', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.restrictive_practice_authorisations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RestrictivePracticeTab.tsx:67'),
    ('public.restrictive_practice_uses', 'logged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.rn_coverage_exemptions', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.roster_fill_log', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.roster_templates', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RosteringTab.tsx:114'),
    ('public.rp_monthly_reports', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sales_orders', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.saved_dashboards', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sc_recommendations', 'audit_reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sc_recommendations', 'coordinator_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sc_recommendations', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.sc_recommendations', 'participant_selected_provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant); a participant may choose any provider'),
    ('public.schads_worker_mapping', 'confirmed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.screening_record_events', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.screening_record_events', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.screening_record_events', 'screening_record_id', 'tenant', 'public.screening_records', null, null, 'static', 'names a row of public.screening_records (column name, the writers and the definer readers)'),
    ('public.screening_records', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.secure_messages', 'sender_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: hooks/use-secure-messaging.ts:144'),
    ('public.security_logs', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.security_logs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.service_change_requests', 'decided_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.service_change_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.service_records', 'locked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_alerts', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_cancellations', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/CancellationDialog.tsx:189 omits created_by (NULL)'),
    ('public.shift_cancellations', 'pay_item_id', 'tenant', 'public.cancellation_pay_items', null, null, 'static', 'names a row of public.cancellation_pay_items (column name, the writers and the definer readers)'),
    ('public.shift_change_notifications', 'recipient_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_completion_steps', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_completion_steps', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.shift_compliance_records', 'completed_by_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_compliance_responses', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_cost_estimates', 'computed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_offers', 'offered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_pay', 'calculated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sign_requests', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_absences', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/sil/SilReconcilePanel.tsx:130'),
    ('public.sil_coverage_shifts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_handovers', 'acknowledged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_handovers', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_houses', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:120'),
    ('public.sil_reconciliations', 'claimed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_reconciliations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/sil-claims.ts:179'),
    ('public.sil_residencies', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:146'),
    ('public.sil_roc_versions', 'activated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_roc_versions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:168'),
    ('public.sleepover_periods', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/worker/SleepoverActiveLog.tsx:60 sets created_by = None'),
    ('public.sms_logs', 'provider_sid', 'external', null, null, null, null, 'Twilio message SID: twilio-sms-webhook routes delivery receipts to the log row; written by send-sms (service role)'),
    ('public.social_posts', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/SocialMarketing.tsx:65 omits created_by (NULL)'),
    ('public.stock_movements', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/automations/pos-inventory.ts:17, lib/automations/rental-inventory.ts:16, lib/automations/rental-inventory.ts:41'),
    ('public.subscription_plans', 'stripe_price_annual_id', 'external', null, null, null, null, 'Stripe price stripe-checkout and billing/change-plan charge a tenant with (platform table; no client write policy)'),
    ('public.subscription_plans', 'stripe_price_monthly_id', 'external', null, null, null, null, 'Stripe price stripe-checkout and billing/change-plan charge a tenant with (platform table; no client write policy)'),
    ('public.subscriptions', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Subscriptions.tsx:42 omits created_by (NULL)'),
    ('public.subscriptions', 'stripe_customer_id', 'external', null, null, null, 'guard:public.tg_subscriptions_guard_billing()', 'Stripe customer billing/portal opens a billing-portal session for and billing/invoices lists; a client write of any row carrying it is refused by subscriptions_guard_billing (billing_row_forbidden; platform admins correct billing by hand by design), which billing_row_guard_regression B1/B2 pins'),
    ('public.subscriptions', 'stripe_subscription_id', 'external', null, null, null, 'guard:public.tg_subscriptions_guard_billing()', 'Stripe subscription billing/change-plan, billing/resync and _shared/billing-seats act on and payments-webhook routes events by; client writes refused by subscriptions_guard_billing as for stripe_customer_id'),
    ('public.super_batches', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.supplier_invoices', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.surveys', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/FormBuilder.tsx:78 omits created_by (NULL)'),
    ('public.surveys', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_escalations', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_events', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.system_events', 'source_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_events_archive', 'source_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.task_comments', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.tasks', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.tasks', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/task-orchestrator.ts:24 omits created_by (NULL)'),
    ('public.tenant_capabilities', 'disabled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenant_capabilities', 'enabled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenant_email_domains', 'configuration_set', 'external', null, null, null, null, 'SES configuration set process-email-queue sends a tenant''s mail through; written only by definer RPCs (tenant-email-domain)'),
    ('public.tenant_email_domains', 'domain', 'external', null, null, null, null, 'SES identity a tenant''s mail is sent from; tenant-email-domain verifies it in the platform''s AWS account; written only by definer RPCs'),
    ('public.tenant_email_domains', 'mail_from_domain', 'external', null, null, null, null, 'SES custom MAIL FROM domain of the tenant''s identity; written only by definer RPCs'),
    ('public.tenant_printer_settings', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: no client insert writer'),
    ('public.tenant_proda_credentials', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.tenant_proda_credentials', 'device_name', 'exempt', null, null, null, null, 'the tenant''s PRODA B2B device, entered by its company admin (ProdaSetupPanel); PRODA authenticates the device by its private key, which only proda-activate-device / proda-refresh-key store (private_key_secret_id is pinned), so another organisation''s device name reaches nothing'),
    ('public.tenant_proda_credentials', 'org_id', 'exempt', null, null, null, null, 'the tenant''s PRODA organisation (RA), entered by its company admin; bound to the server-held device key as for device_name'),
    ('public.tenant_proda_credentials', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'a vault.secrets id, set only by proda_set_private_key (definer); a client must not point it at another secret'),
    ('public.tenant_registrations', 'umbrella_tenant_id', 'pinned', 'public.tenants', null, null, 'trigger', 'set only by the registration functions (definer) (FK to tenants)'),
    ('public.tenant_registrations', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenants', 'deletion_requested_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.thread_participants', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a participant login of a message thread (use-secure-messaging adds team members and portal logins) (tenant: public.message_threads via thread_id)'),
    ('public.tickets', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tickets', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.timesheet_automation_log', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.timesheets', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Timesheets.tsx:88'),
    ('public.upload_scans', 'path', 'storage_path', null, 'bucket', null, null, 'object scan-upload downloads (internal, service role) and tg_remove_infected_public_object deletes. Writers: submit-form (service role), tg_storage_object_quarantine (the stored object''s own name), create_pm_invoice_intake / attach_pm_intake_file (definer: the path pm_invoice_intake.file_path holds, checked first), release_quarantined_upload (status only); no client write policy, client INSERT / UPDATE revoked (20261029153000)'),
    ('public.upload_scans', 'submission_id', 'tenant', 'public.form_submissions', null, null, 'static', 'names a row of public.form_submissions (column name, the writers and the definer readers)'),
    ('public.user_presence', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.user_roles', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.usign_audit_events', 'envelope_id', 'tenant', 'public.usign_envelopes', null, null, 'static', 'names a row of public.usign_envelopes (column name, the writers and the definer readers)'),
    ('public.usign_audit_events', 'recipient_id', 'tenant', 'public.usign_recipients', null, null, 'static', 'names a row of public.usign_recipients (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'business_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'certificate_path', 'storage_path', 'files', null, null, 'server', 'completion certificate usign/verify signs (service role); produced only by usign/seal ({tenant}/usign/{envelope}/certificate.pdf). Rule server: no client sets or changes it'),
    ('public.usign_envelopes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/esign/EsignPrepare.tsx:56'),
    ('public.usign_envelopes', 'sealed_document_path', 'storage_path', 'files', null, null, 'server', 'sealed PDF usign/verify downloads and signs (service role); produced only by usign/seal ({tenant}/usign/{envelope}/sealed.pdf), with document_hash, seal_signature, seal_key_fingerprint and sealed_at (the same trigger keeps those server-only). Rule server: no client sets or changes it'),
    ('public.usign_envelopes', 'source_document_path', 'storage_path', 'files', null, null, 'usign', 'PDF usign/seal downloads and usign-public/session signs (service role). Writers: EsignPrepare (update: {tenant}/usign/{envelope}/source.pdf) and start-agreement-esign (service role: agreements/{entity}-{ts}.pdf). Rule usign: {row tenant}/usign/{row id}/...'),
    ('public.usign_signing_authority', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'no client write policy (vault id set by definer)'),
    ('public.vehicle_costs', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Fleet.tsx:75'),
    ('public.voice_notes', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.voip_calls', 'caller_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.voip_calls', 'receiver_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.web_pages', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.webhook_endpoints', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/ApiIntegrations.tsx:141'),
    ('public.webhook_endpoints', 'url', 'exempt', null, null, null, null, 'destination of the tenant''s own events (deliver-webhooks, SSRF-guarded by _shared/url-safety); no other tenant''s data is sent there'),
    ('public.worker_exclusions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_mobile_invites', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_mobile_pin_ip_attempts', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'no client write policy (worker-mobile edge functions only)'),
    ('public.worker_referrals', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/WorkerPortal.tsx:644'),
    ('public.worker_support_tickets', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.worker_support_tickets', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_timesheets', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.workflows', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: no client insert writer'),
    ('storage.objects', 'owner', 'exempt', null, null, null, null, 'stamped by the Storage API from the uploader''s JWT; storage paths are reviewed per bucket (20261029151000)')
  ) m(tbl, col, kind, parent, type_col, type_value, update_mode, reason)
$function$;
-- Its result loses guardian_id, so it is dropped and created again. The new function gets back exactly the
-- EXECUTE grants the old one had: on a database built from these migrations that is anon, authenticated and
-- service_role; on production, where 20261212121420_close_unused_definer_grants ran before this migration, it is
-- service_role only, and re-granting anon there would undo that change.
create temp table _fput_execute_grantees as
  select case when a.grantee = 0 then 'public' else quote_ident(r.rolname) end as grantee
  from pg_proc p
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  left join pg_roles r on r.oid = a.grantee
  where p.oid = 'public.family_portal_user_from_token(text)'::regprocedure
    and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner;
drop function public.family_portal_user_from_token(text);
CREATE OR REPLACE FUNCTION public.family_portal_user_from_token(_token text)
 RETURNS TABLE(user_id uuid, tenant_id uuid, client_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  select fpu.id, fpu.tenant_id, fpu.client_id
  from public.family_portal_users fpu
  where fpu.is_active = true
    and fpu.revoked_at is null
    and coalesce(fpu.approval_status, 'approved') = 'approved'
    and (fpu.expires_at is null or fpu.expires_at > now())
    and (
      fpu.access_token_hash = encode(digest(_token, 'sha256'), 'hex')
      or (fpu.access_token_hash is null and fpu.access_token = _token)
    )
  limit 1;
$function$;
do $g$
declare v_grantee text;
begin
  -- Drop what CREATE gave it (PUBLIC and the default privileges), then grant back the old function's grantees.
  for v_grantee in
    select case when a.grantee = 0 then 'public' else quote_ident(r.rolname) end
    from pg_proc p
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    left join pg_roles r on r.oid = a.grantee
    where p.oid = 'public.family_portal_user_from_token(text)'::regprocedure and a.grantee <> p.proowner
  loop
    execute format('revoke all on function public.family_portal_user_from_token(text) from %s', v_grantee);
  end loop;
  for v_grantee in select grantee from _fput_execute_grantees loop
    execute format('grant execute on function public.family_portal_user_from_token(text) to %s', v_grantee);
  end loop;
end $g$;
drop table _fput_execute_grantees;

-- 3. The columns on shared tables that pointed into childcare, and the policies that named them.
drop policy if exists same_tenant_refs_insert on public.invoices;
create policy same_tenant_refs_insert on public.invoices as restrictive for insert to authenticated
  with check ((person_in_tenant_scope(approved_by, tenant_id) AND ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id) AND ref_in_tenant('clients'::regclass, billing_client_id, tenant_id) AND ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id) AND person_in_tenant_scope(created_by, tenant_id) AND ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id) AND ref_in_tenant('sales_orders'::regclass, order_id, tenant_id) AND ref_in_tenant('partners'::regclass, partner_id, tenant_id) AND ref_in_tenant('business_entities'::regclass, pm_entity_id, tenant_id) AND person_in_tenant_scope(reopened_by, tenant_id) AND
CASE source_type
    WHEN 'client_shift'::text THEN ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
    WHEN 'expense'::text THEN ref_in_tenant('expenses'::regclass, source_id, tenant_id)
    WHEN 'shift'::text THEN ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
    ELSE true
END));
drop policy if exists same_tenant_refs_update on public.invoices;
create policy same_tenant_refs_update on public.invoices as restrictive for update to authenticated
  with check ((ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id) AND ref_in_tenant('clients'::regclass, billing_client_id, tenant_id) AND ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id) AND ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id) AND ref_in_tenant('sales_orders'::regclass, order_id, tenant_id) AND ref_in_tenant('partners'::regclass, partner_id, tenant_id) AND
CASE source_type
    WHEN 'client_shift'::text THEN ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
    WHEN 'expense'::text THEN ref_in_tenant('expenses'::regclass, source_id, tenant_id)
    WHEN 'shift'::text THEN ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
    ELSE true
END));
drop policy if exists same_tenant_refs_insert on public.family_portal_users;
create policy same_tenant_refs_insert on public.family_portal_users as restrictive for insert to authenticated
  with check ((person_in_tenant_scope(access_scope_set_by, tenant_id) AND person_in_tenant_scope(approved_by, tenant_id) AND ref_in_tenant('clients'::regclass, client_id, tenant_id) AND person_in_tenant_scope(nominated_by, tenant_id) AND person_in_tenant_scope(user_id, tenant_id)));
drop policy if exists same_tenant_refs_update on public.family_portal_users;
create policy same_tenant_refs_update on public.family_portal_users as restrictive for update to authenticated
  with check ((ref_in_tenant('clients'::regclass, client_id, tenant_id)));

alter table public.invoices drop column if exists guardian_id;
alter table public.family_portal_users drop column if exists guardian_id;
alter table public.client_shifts drop column if exists regulatory_override;

-- 4. The tables, with everything that hangs from them.
drop table if exists public.childcare_acecqa_assessments cascade;
drop table if exists public.childcare_attendance cascade;
drop table if exists public.childcare_bookings cascade;
drop table if exists public.childcare_ccs_activity_bands cascade;
drop table if exists public.childcare_ccs_claim_queue cascade;
drop table if exists public.childcare_ccs_rate_table cascade;
drop table if exists public.childcare_centres cascade;
drop table if exists public.childcare_child_health_records cascade;
drop table if exists public.childcare_daily_reports cascade;
drop table if exists public.childcare_educator_qualifications cascade;
drop table if exists public.childcare_enrolments cascade;
drop table if exists public.childcare_family_ccs_profiles cascade;
drop table if exists public.childcare_guardians cascade;
drop table if exists public.childcare_kiosk_devices cascade;
drop table if exists public.childcare_nqf_quality_areas cascade;
drop table if exists public.childcare_parent_dd_authorisations cascade;
drop table if exists public.childcare_qip_actions cascade;
drop table if exists public.childcare_rooms cascade;
drop table if exists public.childcare_rostering_overrides cascade;
drop table if exists public.tenant_ccss_credentials cascade;

-- 5. The functions that served only those tables.
drop function if exists public.client_shifts_regulatory_check();
drop function if exists public.create_shift_with_override(jsonb,text,jsonb);
drop function if exists public.can_roster_educator(uuid,timestamp with time zone);
drop function if exists public.auto_expire_educator_qualification();
drop function if exists public.seed_nqf_areas_for_centre();
drop function if exists public.process_childcare_attendance_billing();
drop function if exists public.ccss_get_decrypted_private_key(uuid);
drop function if exists public.ccss_set_private_key(uuid,text,jsonb,text);
drop function if exists public.ccs_profile_set_band();
drop function if exists public.compute_ccs_activity_band(numeric);
drop function if exists public.childcare_room_ratio_status(uuid,date);
drop function if exists public.is_childcare_manager(uuid);
drop function if exists public.enforce_childcare_capability();
drop function if exists public.family_portal_update_health_record(text,uuid,jsonb);

-- 6. Settings rows, and the values that existed only for the segment.
delete from public.tenant_capabilities where capability = 'care.childcare';
alter table public.tenant_capabilities drop constraint if exists tenant_capabilities_capability_check;
alter table public.tenant_capabilities add constraint tenant_capabilities_capability_check
  check (capability = any (array['care.ndis'::text, 'care.aged_care'::text, 'care.aged_care_residential'::text]));

delete from public.rate_update_subscriptions where source = 'ccs_caps';
alter table public.rate_update_subscriptions drop constraint if exists rate_update_subscriptions_source_check;
alter table public.rate_update_subscriptions add constraint rate_update_subscriptions_source_check
  check (source = any (array['ndis_papl'::text, 'schads_award'::text, 'hcp_subsidy'::text]));

delete from public.regulator_rules where program = 'childcare';
alter table public.regulator_rules drop constraint if exists regulator_rules_program_check;
alter table public.regulator_rules add constraint regulator_rules_program_check
  check (program = any (array['ndis'::text, 'aged_care'::text]));

delete from public.incident_categories where program = 'childcare';
alter table public.incident_categories drop constraint if exists incident_categories_program_check;
alter table public.incident_categories add constraint incident_categories_program_check
  check (program = any (array['ndis'::text, 'aged_care'::text]));

delete from public.qualification_type_segments where segment = 'childcare';
alter table public.qualification_type_segments drop constraint if exists qualification_type_segments_segment_check;
alter table public.qualification_type_segments add constraint qualification_type_segments_segment_check
  check (segment = any (array['ndis'::text, 'aged_care'::text, 'all'::text]));

delete from public.system_events where source_module in ('childcare', 'childcare_compliance');

-- 7. Audit action names only the removed functions wrote are no longer reserved for the server: nothing
--    writes them now.
CREATE OR REPLACE FUNCTION public.audit_server_only_actions()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  select array[
    'ai_auto_act_mistake', 'ai_connection_unreadable', 'api_client_created', 'applicant_hired', 'approve',
    'audit_export',
    'audit_export_approved', 'audit_export_declined', 'audit_export_requested', 'auditor_consent_bypass',
    'auditor_document_opened', 'auditor_export', 'auditor_session_started', 'auto_linked', 'billing_resync',
    'billing_resync_dry_run', 'billing_run_created', 'billing_run_status', 'br1_subcontractor_referred',
    'br1_transition_cancelled', 'br1_transition_completed', 'br1_transition_declared',
    'br1_transition_notice_started', 'br1_transition_rejected', 'br1_transition_verified', 'branding_updated',
    'cancellation_pay_superseded', 'care_plan_approved', 'care_plan_ndis_decrypt', 'care_plan_rejected',
    'chat_channel_archived', 'claim_ndis_decrypt', 'claim_ndis_draft_failed',
    'claim_outside_funding_periods', 'claim_priced_above_recommended_max', 'cleared',
    'client_document_opened_in_app', 'client_document_shared', 'client_document_unshared', 'client_ndis_lookup',
    'client_pii_decrypt', 'client_pii_match', 'compliance_chase', 'compliance_escalate', 'coordinator_assigned',
    'coordinator_assignment_updated', 'coordinator_designated', 'coordinator_designation_revoked',
    'coordinator_unassigned', 'demo_data_cleared', 'document_request_fulfilled', 'document_verified',
    'dual_factor_disabled', 'dual_factor_enabled', 'email_campaign_failed', 'email_campaign_scheduled',
    'email_campaign_sent', 'email_campaign_unscheduled', 'employee_bank_decrypt', 'employee_details_updated',
    'engagement_classification_set', 'entity_bank_decrypt', 'entity_contact_updated', 'fairness_alert_actioned',
    'family_access_revoked', 'family_contact_nominated', 'family_request_approved', 'family_request_denied',
    'final_report_required', 'firewall_mode_changed', 'funder_payment_recorded', 'funding_period_rolled_over',
    'funding_periods_generated',
    'hcp_prices_approved', 'hcp_prices_rejected',
    'helpdesk_ticket_logged', 'helpdesk_ticket_updated', 'hours_overrun_approved', 'infected_public_object_removed',
    'intake_stage_moved', 'integration_status_updated', 'invoice_skipped_no_rate', 'invoice_skipped_zero_total',
    'job_position_created', 'job_position_deleted', 'job_position_updated', 'kb_article_archived',
    'kb_article_created', 'kb_article_draft', 'kb_article_published', 'kb_article_updated', 'laya_decision_flagged',
    'laya_decision_reviewed', 'laya_settings_updated', 'leave_approved', 'leave_rejected', 'leave_requested',
    'legal_nominee_ended', 'legal_nominee_marked', 'manual_timesheet_approved', 'manual_timesheet_declined',
    'mportal_caseload_imported', 'mportal_client_onboarded', 'mportal_invoice_approve', 'mportal_invoice_query',
    'mportal_invoice_resolved', 'mportal_note_dismissed', 'mportal_note_satisfied', 'ndis_claim_ndis_decrypt',
    'ndis_claims_invoiced', 'ndis_claims_submitted', 'ops_exception_group_resolved', 'ops_exception_resolved',
    'participant_provider_choice', 'payment_release_requested', 'payment_restricted', 'payment_restriction_cleared',
    'payroll_adjustments_applied', 'payroll_entry_corrected', 'payroll_entry_flag_dismissed',
    'payroll_entry_flagged', 'payroll_run_discarded', 'payslip_generated', 'plan_review_evidence_built',
    'plan_review_status', 'platform_inbound_email_changed', 'platform_operator_claimed', 'platform_support_status',
    'pm_ndia_claim_export', 'pm_ndia_claim_reexport', 'pm_risk_cleared', 'pm_risk_held', 'portal_request_actioned',
    'portal_request_rejected', 'profile_change_applied', 'profile_change_approved', 'profile_change_cancelled',
    'profile_change_first_approval', 'profile_change_rejected', 'provider_remittance_created',
    'qualification_added', 'qualification_verified', 'regulatory_notice_acknowledged', 'remittance_paid',
    'remittance_payment_request_cancelled', 'remittance_payment_requested', 'remittance_shift_netted',
    'remittance_shift_paid', 'remittance_shift_recovered', 'reportable_incident_recorded', 'retention_destruction',
    'roc_version_activated', 'roster_published', 'sah_carryover', 'sah_quarter_provisioned', 'sales_enquiry_status',
    'sc_audit_finding_recorded', 'schads_award_cutover', 'schads_award_rates_provisioned',
    'schads_mapping_confirmed', 'schads_mapping_unconfirmed', 'schads_mappings_created',
    'screening_verification_recorded', 'service_agreement_accepted_in_app', 'service_agreement_amounts_repaired',
    'service_agreement_cancelled', 'service_agreement_edited', 'service_agreement_sent', 'service_agreement_signed',
    'service_agreement_variation_started', 'shift_added', 'shift_authorization_leg', 'shift_authorization_rejected',
    'shift_authorization_reset', 'shift_authorized', 'shift_charges_reconciled', 'shift_invoices_approved',
    'shift_offer_accepted', 'shift_offer_broadcast', 'shift_offers_all_declined', 'shift_pay_recalculated',
    'shift_swap_approved', 'shift_swap_cancelled', 'shift_swap_colleague_accepted', 'shift_swap_colleague_declined',
    'shift_swap_declined', 'shift_swap_requested', 'space_coordinator_goal_added', 'space_coordinator_goal_amended',
    'space_coordinator_plan_added', 'space_coordinator_plan_amended', 'space_coordinator_support_added',
    'space_coordinator_support_amended', 'sub_space_coordinator_assigned', 'sub_space_coordinator_unassigned',
    'sub_space_shift_booked', 'sub_space_shift_cancelled', 'sub_space_shift_changed',
    'sub_worker_screening_submitted', 'subcontractor_care_note', 'subcontractor_claim_amount_reset',
    'subcontractor_claim_authorized', 'subcontractor_claim_item_reset', 'subcontractor_claim_leg_recorded',
    'subcontractor_claim_rejected', 'subcontractor_claim_reopened', 'subcontractor_disengaged',
    'subcontractor_liability_unauthorized', 'subcontractor_participant_report', 'submission_converted_to_incident',
    'submission_marked_paid', 'tax_declaration_recorded', 'tenant_holiday_override_deleted',
    'tenant_holiday_override_set', 'tenant_mfa_policy_changed', 'timesheet_approved', 'timesheet_rejected',
    'timesheet_submitted', 'umbrella_invoice_from_claim', 'umbrella_invoice_from_claim_failed',
    'upload_quarantine_manual_release', 'user_mfa_disabled', 'user_mfa_enabled', 'user_role_granted',
    'user_role_revoked', 'voluntary_super_changed', 'weekly_invoice_disputed', 'weekly_invoice_issued',
    'weekly_invoice_line_corrected', 'weekly_invoice_line_removed', 'weekly_invoice_reissued',
    'weekly_invoice_reopened', 'weekly_invoice_withdrawn_empty', 'worker_capacity_set',
    'worker_date_of_birth_added', 'worker_document_uploaded', 'worker_mobile_pin_set',
    'worker_mobile_setup_completed', 'worker_onboarding_approved', 'worker_onboarding_changes_requested',
    'worker_onboarding_details', 'worker_onboarding_submitted', 'worker_qualification_added'
  ]::text[]
$function$;
