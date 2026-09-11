-- Ops inbox (Phase F1). CI, rolled back.
--
-- The invariants: emitters are idempotent (one OPEN card per tenant+type+
-- source); cause-level resolution clears a group atomically; the HARD FLOOR
-- refuses bulk resolution when statutory items are in the group; policy rules
-- version on every change so auto-approvals stay traceable; the sweep runs.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_staff uuid;
  v_e1 uuid; v_e2 uuid; v_e3 uuid; v_stat uuid;
  v_res jsonb;
  v_ver int;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Ops Co', 'ops-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  v_staff := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_staff, 'ops-'||substr(md5(random()::text),1,8)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_staff, v_t, 'Ops Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_staff, 'company_admin') on conflict do nothing;

  -- ---- F1a: idempotent emit — same source refreshes, never duplicates ----
  v_e1 := public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'first cause',
                                    'ndis_claims', 'claim-1', '[]'::jsonb,
                                    '{"net": -100}'::jsonb, null, 'grp-A');
  v_e2 := public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'refreshed cause',
                                    'ndis_claims', 'claim-1', '[]'::jsonb,
                                    '{"net": -150}'::jsonb, null, 'grp-A');
  if v_e1 is distinct from v_e2 then
    fails := fails || '[F1a re-emitting the same source must refresh, not duplicate] ';
  end if;
  if (select count(*) from public.ops_exceptions
       where tenant_id = v_t and source_id = 'claim-1' and status = 'open') <> 1 then
    fails := fails || '[F1a duplicate open exceptions for one source] ';
  end if;
  if (select cause from public.ops_exceptions where id = v_e1) <> 'refreshed cause' then
    fails := fails || '[F1a the re-emit did not refresh the cause] ';
  end if;

  -- ---- F1b: cause-level group resolution is atomic -----------------------
  v_e3 := public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'second in group',
                                    'ndis_claims', 'claim-2', '[]'::jsonb,
                                    '{"net": -50}'::jsonb, null, 'grp-A');
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  v_res := public.resolve_ops_exception_group('grp-A', 'resubmit', 'repriced and resubmitted');
  perform set_config('request.jwt.claims', null, true);
  if (v_res->>'resolved')::int <> 2 then
    fails := fails || format('[F1b expected the whole group (2) resolved, got %s] ', v_res->>'resolved');
  end if;
  if exists (select 1 from public.ops_exceptions
              where tenant_id = v_t and group_key = 'grp-A' and status = 'open') then
    fails := fails || '[F1b group members left open] ';
  end if;

  -- ---- F1c: THE HARD FLOOR — statutory never resolves in bulk ------------
  v_stat := public.emit_ops_exception(v_t, 'screening_block', 'statutory', 'worker suspended',
                                      'screening_records', 'sr-1', '[]'::jsonb,
                                      '{}'::jsonb, now() + interval '1 day', 'grp-B');
  perform public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'money item sharing the key',
                                    'ndis_claims', 'claim-3', '[]'::jsonb,
                                    '{"net": -10}'::jsonb, null, 'grp-B');
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  begin
    v_res := public.resolve_ops_exception_group('grp-B', 'resubmit', null);
    fails := fails || '[F1c a group containing a STATUTORY item resolved in bulk] ';
  exception when others then null; end;
  -- The statutory item still resolves INDIVIDUALLY (a human commit).
  v_res := public.resolve_ops_exception(v_stat, 'stage_reassignment', 'reassigned the roster');
  if (v_res->>'resolved')::int <> 1 then
    fails := fails || '[F1c individual statutory resolution must work] ';
  end if;
  perform set_config('request.jwt.claims', null, true);

  -- ---- F1d: policy rules version on every change -------------------------
  insert into public.ops_policy_rules (tenant_id, rule_id, enabled, params)
  values (v_t, 'TS-01', true, '{"tolerance_minutes": 15}'::jsonb);
  update public.ops_policy_rules set params = '{"tolerance_minutes": 20}'::jsonb
   where tenant_id = v_t and rule_id = 'TS-01';
  select version into v_ver from public.ops_policy_rules where tenant_id = v_t and rule_id = 'TS-01';
  if v_ver <> 2 then
    fails := fails || format('[F1d a params change must bump the version (got v%s)] ', v_ver);
  end if;
  -- A no-op update must NOT bump.
  update public.ops_policy_rules set updated_by = null
   where tenant_id = v_t and rule_id = 'TS-01';
  select version into v_ver from public.ops_policy_rules where tenant_id = v_t and rule_id = 'TS-01';
  if v_ver <> 2 then
    fails := fails || '[F1d a no-op update bumped the version] ';
  end if;

  -- ---- F1e: the sweep runs without error (service context) ---------------
  v_res := public.sweep_ops_exceptions();
  if v_res->>'run_at' is null then
    fails := fails || '[F1e the sweep did not report a run] ';
  end if;

  if fails <> '' then
    raise exception 'OPS INBOX REGRESSION FAILED: %', fails;
  end if;
  raise notice 'ops inbox regression: all checks passed';
end $$;

-- ===========================================================================
-- Phase L — inbox actions ACT, healed cards close themselves
-- ===========================================================================
do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_wt uuid; v_a1 uuid; v_a2 uuid;
  v_ex uuid; v_status text; v_state text; v_priv boolean; v_escort uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan)
  values ('Ops L Co', 'opl-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'L client', 'ndis') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_t, 'L Worker', true) returning id into v_emp;

  -- ---- L1: 'approve' on a timesheet card approves the timesheet ----------
  insert into public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, submitted_at)
  values (v_t, v_emp, date_trunc('week', current_date)::date, 'submitted', 30, now()) returning id into v_wt;
  perform public.emit_ops_exception(v_t, 'timesheet_delta', 'money', 'L variance',
    'worker_timesheets', v_wt::text, '[]'::jsonb, '{}'::jsonb, null, null,
    '[{"key":"approve","label":"Approve"}]'::jsonb, 'TS-01', 1);
  select id into v_ex from public.ops_exceptions
   where tenant_id = v_t and source_id = v_wt::text and status = 'open';
  perform public.resolve_ops_exception(v_ex, 'approve', null);
  select status into v_status from public.worker_timesheets where id = v_wt;
  if v_status is distinct from 'approved' then
    fails := fails || '[L1 the approve action left the timesheet '||coalesce(v_status,'?')||'] ';
  end if;

  -- ---- L2: 'mark_booked' confirms the handoff AND creates the escort -----
  insert into public.clinical_appointments
      (tenant_id, client_id, clinic_name, appointment_start, appointment_end,
       state, handed_off_at, escort_requested, travel_lead_minutes, return_travel_minutes)
  values (v_t, v_c, 'L Clinic', now() + interval '3 days', now() + interval '3 days 1 hour',
          'handed_off', now() - interval '25 hours', true, 30, 30)
  returning id into v_a1;
  perform public.emit_ops_exception(v_t, 'handoff_expiring', 'operational', 'L handoff',
    'clinical_appointments', v_a1::text, '[]'::jsonb, '{}'::jsonb, null, null,
    '[{"key":"mark_booked","label":"Mark as booked"}]'::jsonb, 'SWEEP-HO', 1);
  select id into v_ex from public.ops_exceptions
   where tenant_id = v_t and source_id = v_a1::text and status = 'open';
  perform public.resolve_ops_exception(v_ex, 'mark_booked', null);
  select state, escort_shift_id into v_state, v_escort from public.clinical_appointments where id = v_a1;
  if v_state is distinct from 'confirmed' then
    fails := fails || '[L2 mark_booked left the appointment '||coalesce(v_state,'?')||'] ';
  end if;
  if v_escort is null then
    fails := fails || '[L2b mark_booked confirmed an escorted appointment without the escort shift] ';
  end if;

  -- ---- L3: 'confirm_private' records the answer and the emitter skips it -
  insert into public.clinical_appointments
      (tenant_id, client_id, clinic_name, appointment_start, appointment_end,
       state, confirmed_at, funded, escort_requested)
  values (v_t, v_c, 'L Clinic 2', now() + interval '10 days', now() + interval '10 days 1 hour',
          'confirmed', now(), false, false)
  returning id into v_a2;
  perform public.emit_ops_exception(v_t, 'unfunded_booking', 'operational', 'L unfunded',
    'clinical_appointments', v_a2::text, '[]'::jsonb, '{}'::jsonb, null, null,
    '[{"key":"confirm_private","label":"Confirm private"}]'::jsonb, 'SWEEP-UB', 1);
  select id into v_ex from public.ops_exceptions
   where tenant_id = v_t and source_id = v_a2::text and status = 'open';
  perform public.resolve_ops_exception(v_ex, 'confirm_private', null);
  select privately_funded into v_priv from public.clinical_appointments where id = v_a2;
  if not v_priv then
    fails := fails || '[L3 confirm_private did not record privately_funded] ';
  end if;
  -- The sweep must NOT re-emit for a privately-funded booking.
  perform public.sweep_ops_exceptions();
  if exists (select 1 from public.ops_exceptions
              where tenant_id = v_t and type = 'unfunded_booking'
                and source_id = v_a2::text and status = 'open') then
    fails := fails || '[L3b the sweep re-nagged a privately-funded booking] ';
  end if;

  -- ---- L4: a healed statutory card closes itself -------------------------
  perform public.emit_ops_exception(v_t, 'incident_clock', 'statutory', 'L healed clock',
    'regulatory_notifications', gen_random_uuid()::text, '[]'::jsonb, '{}'::jsonb, now(), null,
    '[{"key":"open_notification","label":"Open"}]'::jsonb, 'SWEEP-IC', 1);
  perform public.close_healed_ops_exceptions();
  if not exists (select 1 from public.ops_exceptions
                  where tenant_id = v_t and type = 'incident_clock' and status = 'superseded') then
    fails := fails || '[L4 close_healed left a healed statutory card open] ';
  end if;

  if fails <> '' then
    raise exception 'OPS ACTIONS (PHASE L) REGRESSION FAILED: %', fails;
  end if;
  raise notice 'ops actions (phase L) regression: all checks passed';
end $$;

-- ===========================================================================
-- Phase M — a settled cancellation pay item heals its card; pending survives
-- ===========================================================================
do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_s1 uuid; v_s2 uuid;
  v_paid uuid; v_pending uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan)
  values ('Ops M Co', 'opm-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'M client', 'ndis') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_t, 'M Worker', true) returning id into v_emp;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, current_date + 7, '09:00', '17:00', 'scheduled') returning id into v_s1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, current_date + 7, '18:00', '20:00', 'scheduled') returning id into v_s2;
  insert into public.cancellation_pay_items
      (tenant_id, shift_id, employee_id, shift_date, window_start, window_end, hours, amount_estimate, status)
  values (v_t, v_s1, v_emp, current_date + 7, '09:00', '17:00', 8, 244.64, 'paid') returning id into v_paid;
  insert into public.cancellation_pay_items
      (tenant_id, shift_id, employee_id, shift_date, window_start, window_end, hours, amount_estimate, status)
  values (v_t, v_s2, v_emp, current_date + 7, '18:00', '20:00', 2, 61.16, 'pending') returning id into v_pending;

  perform public.emit_ops_exception(v_t, 'cancellation_payable', 'money', 'M paid',
    'cancellation_pay_items', v_paid::text, '[]'::jsonb, '{}'::jsonb, null, null, '[]'::jsonb, null, null);
  perform public.emit_ops_exception(v_t, 'cancellation_payable', 'money', 'M pending',
    'cancellation_pay_items', v_pending::text, '[]'::jsonb, '{}'::jsonb, null, null, '[]'::jsonb, null, null);

  perform public.close_healed_ops_exceptions();

  if not exists (select 1 from public.ops_exceptions
                  where tenant_id = v_t and source_id = v_paid::text and status = 'superseded') then
    fails := fails || '[M1 the paid item''s card did not heal] ';
  end if;
  if not exists (select 1 from public.ops_exceptions
                  where tenant_id = v_t and source_id = v_pending::text and status = 'open') then
    fails := fails || '[M2 the pending item''s card must stay open] ';
  end if;

  if fails <> '' then
    raise exception 'CANCELLATION CARD HEAL (PHASE M) REGRESSION FAILED: %', fails;
  end if;
  raise notice 'cancellation card heal (phase M) regression: all checks passed';
end $$;

rollback;
