-- Screening hard gate (Phase C1). Runs in CI against a database built from migrations.
--
-- NFR-SPEC §7 gate 6: "assignment attempt with expired clearance fails at the
-- database even with app checks removed." Every write here is raw SQL — no app
-- layer exists in this test, so a pass proves the trigger binds every path
-- (manual rostering, matching, offers, offline replay, direct API writes).

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_tenant uuid; v_client uuid; v_ok_emp uuid; v_bad_emp uuid; v_shift uuid;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Screen Gate Co', 'sg-'||substr(md5(random()::text),1,8), 'starter') returning id into v_tenant;

  insert into public.clients (tenant_id, name, segment, status)
  values (v_tenant, 'SG Participant', 'ndis', 'active') returning id into v_client;

  insert into public.employees (tenant_id, full_name, is_active)
  values (v_tenant, 'Clear Worker', true) returning id into v_ok_emp;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_tenant, 'Expired Worker', true) returning id into v_bad_emp;

  -- The expired NDIS worker-screening document that must hard-block.
  -- (document_name is NOT NULL in prod — verification-pass fixture fix.)
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_tenant, v_bad_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date - 1, true);
  -- A clear (future-dated) one for the other worker.
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_tenant, v_ok_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  -- ---- P1: INSERT with an expired-screening worker is refused ------------
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_tenant, v_client, v_bad_emp, current_date + 1, '09:00', '17:00', 'scheduled');
    fails := fails || coalesce('[P1 an expired-screening worker was rostered by direct INSERT] ', '[screening_gate_regression.sql:40 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- P2: a clear worker rosters normally -------------------------------
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_tenant, v_client, v_ok_emp, current_date + 1, '09:00', '17:00', 'scheduled')
    returning id into v_shift;
  exception when others then
    fails := fails || coalesce('[P2 a compliant worker was refused: '||sqlerrm||'] ', '[screening_gate_regression.sql:49 failure (message had a NULL part)]'); end;

  -- ---- P3: REASSIGNMENT to the expired worker is refused -----------------
  if v_shift is not null then
    begin
      update public.client_shifts set employee_id = v_bad_emp where id = v_shift;
      fails := fails || coalesce('[P3 reassignment to an expired-screening worker succeeded] ', '[screening_gate_regression.sql:55 failure (message had a NULL part)]');
    exception when others then null; end;
  end if;

  -- ---- P4: the gate binds on ASSIGNMENT, not on unrelated edits ----------
  -- Expire the clear worker's document AFTER they hold the shift; editing the
  -- shift's notes must still be possible (the assignment is history, and
  -- blocking every edit would freeze incident/completion workflows).
  update public.document_compliance set expiry_date = current_date - 1 where employee_id = v_ok_emp;
  if v_shift is not null then
    begin
      update public.client_shifts set notes = 'note edit while clearance lapsed' where id = v_shift;
    exception when others then
      fails := fails || coalesce('[P4 an unrelated edit was blocked by the assignment gate: '||sqlerrm||'] ', '[screening_gate_regression.sql:68 failure (message had a NULL part)]'); end;
  end if;

  -- ---- P5: the shared predicate answers date-aware -----------------------
  if public.worker_compliance_gap(v_bad_emp, current_date) is null then
    fails := fails || coalesce('[P5 worker_compliance_gap cleared an expired worker] ', '[screening_gate_regression.sql:73 failure (message had a NULL part)]');
  end if;
  -- The expiry was yesterday; the day BEFORE the expiry the worker was clear.
  if public.worker_compliance_gap(v_bad_emp, current_date - 2) is not null then
    fails := fails || coalesce('[P5b worker_compliance_gap refused a date the clearance was valid] ', '[screening_gate_regression.sql:77 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SCREENING GATE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'screening gate regression: all checks passed';
end $$;

-- ===========================================================================
-- Phase C4 — the screening STATE MACHINE
-- ===========================================================================
do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_emp2 uuid; v_staff uuid; v_shift uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan)
  values ('Screen SM Co', 'ssm-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status)
  values (v_t, 'SM Participant', 'ndis', 'active') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_t, 'State Machine Worker', true) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_t, 'No Record Worker', true) returning id into v_emp2;

  -- The worker's generic documents are all VALID — only the STATE blocks.
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  v_staff := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_staff, 'ssm-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_staff, v_t, 'SM Staff')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_staff, 'company_admin') on conflict do nothing;

  -- ---- S1: a SUSPENDED state blocks immediately, despite the valid doc ---
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform public.record_screening_verification(v_emp, 'suspended', null, null, null, null, null, 'NDISWSD shows suspension');
  perform set_config('request.jwt.claims', null, true);
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_emp, current_date + 1, '09:00', '17:00', 'scheduled');
    fails := fails || coalesce('[S1 a SUSPENDED worker was rostered — mid-term states must bite immediately] ', '[screening_gate_regression.sql:123 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- S2: a recorded CLEARED verification (with evidence) rosters -------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform public.record_screening_verification(v_emp, 'cleared', 'WSC-123456', null, current_date + 365);
  perform set_config('request.jwt.claims', null, true);
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_emp, current_date + 1, '09:00', '17:00', 'scheduled')
    returning id into v_shift;
  exception when others then
    fails := fails || coalesce('[S2 a cleared worker was refused: '||sqlerrm||'] ', '[screening_gate_regression.sql:135 failure (message had a NULL part)]'); end;

  -- ---- S3: no manual override — direct state writes are refused ----------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  begin
    update public.screening_records set state = 'cleared' where employee_id = v_emp;
    fails := fails || coalesce('[S3 a direct state write succeeded — the RPC must be the only path] ', '[screening_gate_regression.sql:141 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', null, true);

  -- ---- S4: CLEARED demands registry evidence -----------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  begin
    perform public.record_screening_verification(v_emp, 'cleared');
    fails := fails || coalesce('[S4 cleared was recorded without a check number/expiry] ', '[screening_gate_regression.sql:149 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', null, true);

  -- ---- S5: presence becomes mandatory per tenant flag --------------------
  insert into public.tenant_settings (tenant_id, settings)
  values (v_t, jsonb_build_object('screening_record_required', 'true'))
  on conflict (tenant_id) do update
    set settings = public.tenant_settings.settings || jsonb_build_object('screening_record_required', 'true');
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_emp2, current_date + 1, '09:00', '17:00', 'scheduled');
    fails := fails || coalesce('[S5 a worker with NO screening record was rostered under the presence flag] ', '[screening_gate_regression.sql:161 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- S6: every transition landed in the append-only history ------------
  if (select count(*) from public.screening_record_events where employee_id = v_emp) < 2 then
    fails := fails || coalesce('[S6 the screening history is missing transitions] ', '[screening_gate_regression.sql:166 failure (message had a NULL part)]');
  end if;
  begin
    delete from public.screening_record_events where employee_id = v_emp;
    fails := fails || coalesce('[S6b screening history was deletable] ', '[screening_gate_regression.sql:170 failure (message had a NULL part)]');
  exception when others then null; end;

  if fails is distinct from '' then
    raise exception 'SCREENING STATE MACHINE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'screening state machine regression: all checks passed';
end $$;

rollback;
