-- SIL domain (Phase D1). CI, rolled back.
--
-- The invariants that make the RoC the claiming source of truth: immutability
-- once active, clean supersession by service date, share validation against
-- real residents, four-eyes activation, capacity limits, and the same
-- screening gate on house coverage as on every other assignment path.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_house uuid; v_c1 uuid; v_c2 uuid; v_c3 uuid;
  v_author uuid; v_activator uuid; v_emp uuid;
  v_v1 uuid; v_v2 uuid; v_cov uuid;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('SIL Co', 'sil-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Resident A', 'ndis', 'active') returning id into v_c1;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Resident B', 'ndis', 'active') returning id into v_c2;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Not A Resident', 'ndis', 'active') returning id into v_c3;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'House Worker', true) returning id into v_emp;

  v_author := gen_random_uuid(); v_activator := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_author, 'sila-'||substr(md5(random()::text),1,8)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
         (v_activator, 'silb-'||substr(md5(random()::text),1,8)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_author, v_t, 'RoC Author'), (v_activator, v_t, 'RoC Activator')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_author, 'company_admin'), (v_activator, 'company_admin') on conflict do nothing;

  insert into public.sil_houses (tenant_id, name, capacity) values (v_t, '12 Example St', 2) returning id into v_house;
  insert into public.sil_residencies (tenant_id, house_id, client_id, move_in_date)
  values (v_t, v_house, v_c1, current_date - 120), (v_t, v_house, v_c2, current_date - 120);

  -- ---- D1: capacity blocks a third current resident ----------------------
  begin
    insert into public.sil_residencies (tenant_id, house_id, client_id) values (v_t, v_house, v_c3);
    fails := fails || coalesce('[D1 a house over capacity accepted a resident] ', '[sil_domain_regression.sql:41 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- D2/D5: draft + shares validation + four-eyes ----------------------
  insert into public.sil_roc_versions (tenant_id, house_id, version_no, effective_from, created_by)
  values (v_t, v_house, 1, current_date - 90, v_author) returning id into v_v1;
  insert into public.sil_roc_blocks (tenant_id, roc_version_id, day_of_week, start_time, end_time, coverage_type, ratio_label, shares)
  values (v_t, v_v1, 1, '07:00', '15:00', 'active_day', '1:2',
          jsonb_build_object(v_c1::text, 0.5, v_c2::text, 0.5));

  -- Bad shares refused at activation: sum ≠ 1…
  insert into public.sil_roc_blocks (tenant_id, roc_version_id, day_of_week, start_time, end_time, shares)
  values (v_t, v_v1, 2, '07:00', '15:00', jsonb_build_object(v_c1::text, 0.9));
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_activator, 'role', 'authenticated')::text, true);
  begin
    perform public.activate_roc_version(v_v1);
    fails := fails || coalesce('[D5 activation accepted shares summing to 0.9] ', '[sil_domain_regression.sql:57 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', null, true);
  delete from public.sil_roc_blocks where roc_version_id = v_v1 and day_of_week = 2;

  -- …and a non-resident in the shares.
  insert into public.sil_roc_blocks (tenant_id, roc_version_id, day_of_week, start_time, end_time, shares)
  values (v_t, v_v1, 3, '07:00', '15:00', jsonb_build_object(v_c3::text, 1.0));
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_activator, 'role', 'authenticated')::text, true);
  begin
    perform public.activate_roc_version(v_v1);
    fails := fails || coalesce('[D5b activation accepted a non-resident share] ', '[sil_domain_regression.sql:68 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', null, true);
  delete from public.sil_roc_blocks where roc_version_id = v_v1 and day_of_week = 3;

  -- Four-eyes: the author cannot activate their own version.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_author, 'role', 'authenticated')::text, true);
  begin
    perform public.activate_roc_version(v_v1);
    fails := fails || coalesce('[D2 the author activated their own RoC version] ', '[sil_domain_regression.sql:77 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', null, true);

  -- A second staff member can.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_activator, 'role', 'authenticated')::text, true);
  begin
    perform public.activate_roc_version(v_v1);
  exception when others then
    fails := fails || coalesce('[D2b a second staff member could not activate: '||sqlerrm||'] ', '[sil_domain_regression.sql:86 failure (message had a NULL part)]'); end;
  perform set_config('request.jwt.claims', null, true);

  -- ---- D3: active content is frozen --------------------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_activator, 'role', 'authenticated')::text, true);
  begin
    update public.sil_roc_versions set effective_from = current_date - 80 where id = v_v1;
    fails := fails || coalesce('[D3 an ACTIVE version''s content was edited] ', '[sil_domain_regression.sql:93 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    insert into public.sil_roc_blocks (tenant_id, roc_version_id, day_of_week, start_time, end_time, shares)
    values (v_t, v_v1, 4, '07:00', '15:00', jsonb_build_object(v_c1::text, 1.0));
    fails := fails || coalesce('[D3b a block was added to an ACTIVE version] ', '[sil_domain_regression.sql:98 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', null, true);

  -- ---- D4: supersession + the service-date resolver ----------------------
  insert into public.sil_roc_versions (tenant_id, house_id, version_no, effective_from, created_by)
  values (v_t, v_house, 2, current_date - 30, v_author) returning id into v_v2;
  insert into public.sil_roc_blocks (tenant_id, roc_version_id, day_of_week, start_time, end_time, shares)
  values (v_t, v_v2, 1, '07:00', '19:00', jsonb_build_object(v_c1::text, 0.5, v_c2::text, 0.5));
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_activator, 'role', 'authenticated')::text, true);
  perform public.activate_roc_version(v_v2);
  perform set_config('request.jwt.claims', null, true);

  if (select status from public.sil_roc_versions where id = v_v1) is distinct from 'superseded'
     or (select effective_to from public.sil_roc_versions where id = v_v1) is distinct from current_date - 31 then
    fails := fails || coalesce('[D4 supersession did not close the incumbent''s effective range] ', '[sil_domain_regression.sql:113 failure (message had a NULL part)]');
  end if;
  if public.roc_version_for(v_house, current_date - 60) is distinct from v_v1 then
    fails := fails || coalesce('[D4b an old service date must resolve to the version effective THEN] ', '[sil_domain_regression.sql:116 failure (message had a NULL part)]');
  end if;
  if public.roc_version_for(v_house, current_date) is distinct from v_v2 then
    fails := fails || coalesce('[D4c a current service date must resolve to the active version] ', '[sil_domain_regression.sql:119 failure (message had a NULL part)]');
  end if;

  -- ---- D6: house coverage passes the screening gate ----------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_activator, 'role', 'authenticated')::text, true);
  perform public.record_screening_verification(v_emp, 'suspended', null, null, null, null, null, 'register shows suspension');
  perform set_config('request.jwt.claims', null, true);
  begin
    insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time)
    values (v_t, v_house, v_emp, current_date + 1, '07:00', '15:00');
    fails := fails || coalesce('[D6 a suspended worker was rostered onto the house] ', '[sil_domain_regression.sql:129 failure (message had a NULL part)]');
  exception when others then null; end;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_activator, 'role', 'authenticated')::text, true);
  perform public.record_screening_verification(v_emp, 'cleared', 'WSC-77', null, current_date + 365);
  perform set_config('request.jwt.claims', null, true);
  begin
    insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time, coverage_type)
    values (v_t, v_house, v_emp, current_date + 1, '22:00', '06:00', 'sleepover')
    returning id into v_cov;
  exception when others then
    fails := fails || coalesce('[D6b a cleared worker was refused: '||sqlerrm||'] ', '[sil_domain_regression.sql:140 failure (message had a NULL part)]'); end;

  -- ---- D7: sleepover periods attach to coverage shifts -------------------
  if v_cov is not null then
    begin
      insert into public.sleepover_periods (tenant_id, coverage_shift_id, employee_id, start_ts, end_ts)
      values (v_t, v_cov, v_emp, now() - interval '3 hours', now() - interval '2 hours');
    exception when others then
      fails := fails || coalesce('[D7 a sleepover period could not attach to house coverage: '||sqlerrm||'] ', '[sil_domain_regression.sql:148 failure (message had a NULL part)]'); end;
    begin
      insert into public.sleepover_periods (tenant_id, start_ts)
      values (v_t, now());
      fails := fails || coalesce('[D7b an ownerless sleepover period was accepted] ', '[sil_domain_regression.sql:152 failure (message had a NULL part)]');
    exception when others then null; end;
  end if;

  -- ---- D8 (phase D3): claimed reconciliations freeze their lines ---------
  declare
    v_recon uuid; v_line uuid;
  begin
    insert into public.sil_reconciliations (tenant_id, house_id, period_start, period_end, status)
    values (v_t, v_house, current_date - 7, current_date - 1, 'review') returning id into v_recon;
    insert into public.sil_reconciliation_lines (tenant_id, reconciliation_id, service_date, client_id, kind, unit, minutes, quantity, unit_price, amount)
    values (v_t, v_recon, current_date - 7, v_c1, 'delivered', 'H', 480, 8, 73.58, 588.64) returning id into v_line;

    -- Editable while under review…
    update public.sil_reconciliation_lines set note = 'reviewed' where id = v_line;

    -- …frozen once claimed (except the claim_id back-fill).
    update public.sil_reconciliations set status = 'claimed', claimed_at = now() where id = v_recon;
    begin
      update public.sil_reconciliation_lines set amount = 1.00 where id = v_line;
      fails := fails || coalesce('[D8 a claimed reconciliation line accepted an amount edit] ', '[sil_domain_regression.sql:172 failure (message had a NULL part)]');
    exception when others then null; end;
    begin
      delete from public.sil_reconciliation_lines where id = v_line;
      fails := fails || coalesce('[D8b a claimed reconciliation line was deleted] ', '[sil_domain_regression.sql:176 failure (message had a NULL part)]');
    exception when others then null; end;
    begin
      update public.sil_reconciliation_lines set note = 'x' where id = v_line;
      fails := fails || coalesce('[D8c a claimed line accepted a note edit] ', '[sil_domain_regression.sql:180 failure (message had a NULL part)]');
    exception when others then null; end;
  end;

  if fails is distinct from '' then
    raise exception 'SIL DOMAIN REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sil domain regression: all checks passed';
end $$;

rollback;
