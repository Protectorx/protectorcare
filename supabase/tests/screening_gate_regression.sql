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
  insert into public.document_compliance (tenant_id, employee_id, document_type, status, expiry_date, blocks_shifts)
  values (v_tenant, v_bad_emp, 'worker_screening', 'valid', current_date - 1, true);
  -- A clear (future-dated) one for the other worker.
  insert into public.document_compliance (tenant_id, employee_id, document_type, status, expiry_date, blocks_shifts)
  values (v_tenant, v_ok_emp, 'worker_screening', 'valid', current_date + 365, true);

  -- ---- P1: INSERT with an expired-screening worker is refused ------------
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_tenant, v_client, v_bad_emp, current_date + 1, '09:00', '17:00', 'scheduled');
    fails := fails || '[P1 an expired-screening worker was rostered by direct INSERT] ';
  exception when others then null; end;

  -- ---- P2: a clear worker rosters normally -------------------------------
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_tenant, v_client, v_ok_emp, current_date + 1, '09:00', '17:00', 'scheduled')
    returning id into v_shift;
  exception when others then
    fails := fails || '[P2 a compliant worker was refused: '||sqlerrm||'] '; end;

  -- ---- P3: REASSIGNMENT to the expired worker is refused -----------------
  if v_shift is not null then
    begin
      update public.client_shifts set employee_id = v_bad_emp where id = v_shift;
      fails := fails || '[P3 reassignment to an expired-screening worker succeeded] ';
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
      fails := fails || '[P4 an unrelated edit was blocked by the assignment gate: '||sqlerrm||'] '; end;
  end if;

  -- ---- P5: the shared predicate answers date-aware -----------------------
  if public.worker_compliance_gap(v_bad_emp, current_date) is null then
    fails := fails || '[P5 worker_compliance_gap cleared an expired worker] ';
  end if;
  -- The expiry was yesterday; the day BEFORE the expiry the worker was clear.
  if public.worker_compliance_gap(v_bad_emp, current_date - 2) is not null then
    fails := fails || '[P5b worker_compliance_gap refused a date the clearance was valid] ';
  end if;

  if fails <> '' then
    raise exception 'SCREENING GATE REGRESSION FAILED: %', fails;
  end if;
  raise notice 'screening gate regression: all checks passed';
end $$;

rollback;
