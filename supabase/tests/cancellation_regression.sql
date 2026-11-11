-- Cancellation two-rule-set + clinical bookings (Phase G). CI, rolled back.
--
-- The invariants: a pending pay item is superseded ATOMICALLY when a fill
-- shift covers the freed window (no double-pay, on every shift-creation path);
-- a superseded item never returns to pending; CANC-01 policy defaults hold;
-- the appointment state machine refuses illegal transitions; the sweep nags
-- stale handoffs and expires them at 7 days — never silently assumed booked.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_c2 uuid; v_emp uuid; v_shift uuid; v_fill uuid;
  v_canc uuid; v_item uuid; v_appt uuid;
  v_status text; v_res jsonb;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Canc Co', 'cx-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status)
  values (v_t, 'Cancel Participant', 'ndis', 'active') returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status)
  values (v_t, 'Second Participant', 'ndis', 'active') returning id into v_c2;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_t, 'Cancelled Worker', true) returning id into v_emp;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, current_date + 1, '09:00', '12:00', 'scheduled') returning id into v_shift;

  -- ---- G1a: the cancellation record + pay item ---------------------------
  insert into public.shift_cancellations
    (tenant_id, shift_id, cancelled_by_kind, notice_hours, clear_days, clear_business_days,
     worker_pay_outcome, worker_pay_window_hours, claim_rule, claim_outcome,
     could_not_refill, worker_had_to_be_paid, term_in_service_agreement, created_by)
  values
    (v_t, v_shift, 'participant', 20, 0, 0, 'payable', 48, '7_clear_days', 'claimable',
     true, true, true, null)
  returning id into v_canc;

  insert into public.cancellation_pay_items
    (tenant_id, employee_id, shift_id, shift_date, window_start, window_end, hours, amount_estimate)
  values (v_t, v_emp, v_shift, current_date + 1, '09:00', '12:00', 3, 135.83)
  returning id into v_item;
  update public.shift_cancellations set pay_item_id = v_item where id = v_canc;
  update public.client_shifts set status = 'cancelled' where id = v_shift;

  perform public.emit_ops_exception(v_t, 'cancellation_payable', 'money', 'pay item queued',
                                    'cancellation_pay_items', v_item::text, '[]'::jsonb,
                                    '{"cost": 135.83, "net": -135.83}'::jsonb);

  -- ---- G1b: a fill shift covering the window supersedes ATOMICALLY -------
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, current_date + 1, '10:00', '13:00', 'scheduled') returning id into v_fill;

  select status into v_status from public.cancellation_pay_items where id = v_item;
  if v_status is distinct from 'superseded' then
    fails := fails || coalesce(format('[G1b the fill shift did not supersede the pay item (status %s)] ', v_status), '[cancellation_regression.sql:61 failure (message had a NULL part)]');
  end if;
  if (select fill_shift_id from public.cancellation_pay_items where id = v_item) is distinct from v_fill then
    fails := fails || coalesce('[G1b the pay item does not reference its fill shift] ', '[cancellation_regression.sql:64 failure (message had a NULL part)]');
  end if;
  if (select fill_shift_id from public.shift_cancellations where id = v_canc) is distinct from v_fill then
    fails := fails || coalesce('[G1b the cancellation chain does not record the fill shift] ', '[cancellation_regression.sql:67 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ops_exceptions
              where tenant_id = v_t and type = 'cancellation_payable'
                and source_id = v_item::text and status = 'open') then
    fails := fails || coalesce('[G1b the ops-inbox card did not self-resolve on fill] ', '[cancellation_regression.sql:72 failure (message had a NULL part)]');
  end if;

  -- A SECOND shift overlapping the ORIGINAL pay-item window [09:00,12:00)
  -- (different participant, and clear of the fill so the one-shift-at-a-time
  -- gate stays quiet) must not touch the already-superseded item.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c2, v_emp, current_date + 1, '09:00', '10:00', 'scheduled');
  if (select fill_shift_id from public.cancellation_pay_items where id = v_item) is distinct from v_fill
     or (select status from public.cancellation_pay_items where id = v_item) is distinct from 'superseded' then
    fails := fails || coalesce('[G1c a second shift disturbed a settled pay item] ', '[cancellation_regression.sql:82 failure (message had a NULL part)]');
  end if;

  -- ---- G1c2: OVERNIGHT windows supersede too (verification-pass finding:
  -- raw time-column comparison could never match a 22:00→06:00 freed window,
  -- so every cancelled sleepover was double-paid) -------------------------
  declare v_night_shift uuid; v_night_item uuid; v_night_fill uuid;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_emp, current_date + 3, '22:00', '06:00', 'scheduled') returning id into v_night_shift;
    insert into public.cancellation_pay_items
      (tenant_id, employee_id, shift_id, shift_date, window_start, window_end, hours, amount_estimate)
    values (v_t, v_emp, v_night_shift, current_date + 3, '22:00', '06:00', 8, 100.00)
    returning id into v_night_item;
    update public.client_shifts set status = 'cancelled' where id = v_night_shift;
    -- An evening fill inside the freed overnight window:
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_emp, current_date + 3, '23:00', '03:00', 'scheduled') returning id into v_night_fill;
    if (select status from public.cancellation_pay_items where id = v_night_item) is distinct from 'superseded' then
      fails := fails || coalesce('[G1c2 an overnight freed window was NOT superseded by an overnight fill — double-pay] ', '[cancellation_regression.sql:101 failure (message had a NULL part)]');
    end if;
  end;

  -- ---- G1d: CANC-01 defaults ---------------------------------------------
  if (public.ops_policy_rule_for(v_t, 'CANC-01')).params->>'worker_pay_window_hours' is distinct from '48' then
    fails := fails || coalesce('[G1d CANC-01 default window is not 48h] ', '[cancellation_regression.sql:107 failure (message had a NULL part)]');
  end if;

  -- ---- G2a: the appointment state machine --------------------------------
  insert into public.clinical_appointments
    (tenant_id, client_id, clinic_name, appointment_start, appointment_end, state)
  values (v_t, v_c, 'Test Physio', now() + interval '3 days', now() + interval '3 days 1 hour', 'draft')
  returning id into v_appt;

  update public.clinical_appointments set state = 'handed_off' where id = v_appt;
  update public.clinical_appointments set state = 'confirmed' where id = v_appt;
  begin
    update public.clinical_appointments set state = 'draft' where id = v_appt;
    fails := fails || coalesce('[G2a confirmed regressed to draft] ', '[cancellation_regression.sql:120 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    update public.clinical_appointments set state = 'expired' where id = v_appt;
    fails := fails || coalesce('[G2a a confirmed appointment expired] ', '[cancellation_regression.sql:124 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- G2b: stale handoffs nag, week-old handoffs expire -----------------
  insert into public.clinical_appointments
    (tenant_id, client_id, clinic_name, appointment_start, appointment_end, state, handed_off_at)
  values (v_t, v_c, 'Stale Clinic', now() + interval '10 days', now() + interval '10 days 1 hour',
          'handed_off', now() - interval '2 days')
  returning id into v_appt;
  insert into public.clinical_appointments
    (tenant_id, client_id, clinic_name, appointment_start, appointment_end, state, handed_off_at)
  values (v_t, v_c, 'Dead Clinic', now() + interval '10 days', now() + interval '10 days 1 hour',
          'handed_off', now() - interval '8 days');

  v_res := public.sweep_ops_exceptions();
  if not exists (select 1 from public.ops_exceptions
                  where tenant_id = v_t and type = 'handoff_expiring'
                    and source_id = v_appt::text and status = 'open') then
    fails := fails || coalesce('[G2b a 2-day-old handoff did not raise a nag] ', '[cancellation_regression.sql:142 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.clinical_appointments
                  where tenant_id = v_t and clinic_name = 'Dead Clinic' and state = 'expired') then
    fails := fails || coalesce('[G2b an 8-day-old handoff was not expired] ', '[cancellation_regression.sql:146 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'CANCELLATION REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'cancellation regression: all checks passed';
end $$;

rollback;
