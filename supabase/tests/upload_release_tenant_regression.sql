-- E2E #17 (20261019120200): "Release (manual review)" of a public reimbursement receipt failed with
-- 23502 (audit_logs.tenant_id NULL) because the receipt's upload_scans row had no tenant. Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Pins:
--   Q1 the storage trigger records a public intake upload without a tenant (the race's first writer),
--      and submit-form's attribution upsert fills tenant + submission without touching scan_status
--   Q2 a platform admin releases an UNATTRIBUTED intake receipt: clean, row re-attributed from its
--      submission, audit row written against the submission's (PRTCAS) tenant
--   Q3 a PRTCAS company_admin may release an unattributed intake receipt (derived tenant = theirs)
--   Q4 another organisation's company_admin is refused; nothing changes
--   Q5 an infected file is never released
--   Q6 an unattributable object outside intake-uploads, released by a platform admin, is audited
--      against the platform tenant and keeps tenant_id NULL (no false attribution)
--   Q7 the helpers are not callable by anon / authenticated

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_plat uuid; v_other uuid; v_sub uuid; v_sub2 uuid;
  v_padmin uuid := gen_random_uuid(); v_cadmin uuid := gen_random_uuid(); v_oadmin uuid := gen_random_uuid();
  v_p1 text; v_p2 text; v_p3 text; v_p4 text; v_files text;
  r record; n int;
  fails text := '';
begin
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform)
    values ('PRTCAS', 'prtcas-' || substr(md5(random()::text), 1, 8), 'enterprise', true) returning id into v_plat;
  end if;
  insert into public.tenants (name, slug) values ('UQ Other', 'uq-' || substr(md5(random()::text), 1, 8)) returning id into v_other;

  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'uq-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_padmin, v_cadmin, v_oadmin]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_padmin, v_plat, 'UQ Platform Admin'), (v_cadmin, v_plat, 'UQ PRTCAS Admin'), (v_oadmin, v_other, 'UQ Other Admin')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_padmin, 'platform_admin'), (v_cadmin, 'company_admin'), (v_oadmin, 'company_admin') on conflict do nothing;

  -- Two public reimbursement claims (submit-form files them under the platform tenant).
  insert into public.form_submissions (tenant_id, form_type, submitted_by_email, payload)
  values (v_plat, 'reimbursement', 'uq-claimant@example.test', '{}'::jsonb) returning id into v_sub;
  insert into public.form_submissions (tenant_id, form_type, submitted_by_email, payload)
  values (v_plat, 'reimbursement', 'uq-claimant2@example.test', '{}'::jsonb) returning id into v_sub2;
  v_p1 := 'claims/' || v_sub || '/' || gen_random_uuid() || '.png';
  v_p2 := 'claims/' || v_sub2 || '/' || gen_random_uuid() || '.png';
  v_p3 := 'claims/' || v_sub2 || '/' || gen_random_uuid() || '.pdf';
  v_p4 := 'claims/' || v_sub2 || '/' || gen_random_uuid() || '.jpg';
  v_files := 'unprefixed/' || gen_random_uuid() || '.pdf';

  -- ---- Q1 the race: the storage trigger writes first, without attribution ------------------------
  insert into storage.objects (bucket_id, name, owner) values ('intake-uploads', v_p1, null);
  select * into r from public.upload_scans where bucket = 'intake-uploads' and path = v_p1;
  if r.path is null then
    fails := fails || coalesce('[Q1 storage trigger recorded no scan row] ', '[upload_release_tenant_regression.sql:60 failure (message had a NULL part)]');
  elsif r.tenant_id is not null or r.submission_id is not null then
    fails := fails || coalesce('[Q1 trigger row already attributed — the race this pins has changed] ', '[upload_release_tenant_regression.sql:62 failure (message had a NULL part)]');
  end if;
  -- submit-form now upserts the attribution (the old plain insert hit the primary key here).
  update public.upload_scans set scan_status = 'error', scan_detail = 'no AV provider' where bucket = 'intake-uploads' and path = v_p1;
  insert into public.upload_scans (bucket, path, tenant_id, submission_id, sha256, declared_type, size_bytes)
  values ('intake-uploads', v_p1, v_plat, v_sub, repeat('a', 64), 'png', 68)
  on conflict (bucket, path) do update
    set tenant_id = excluded.tenant_id, submission_id = excluded.submission_id, sha256 = excluded.sha256,
        declared_type = excluded.declared_type, size_bytes = excluded.size_bytes;
  select * into r from public.upload_scans where bucket = 'intake-uploads' and path = v_p1;
  if r.tenant_id is distinct from v_plat or r.submission_id is distinct from v_sub or r.scan_status::text is distinct from 'error' then
    fails := fails || coalesce('[Q1 upsert: tenant=' || coalesce(r.tenant_id::text, 'null') || ' sub=' || coalesce(r.submission_id::text, 'null')
             || ' status=' || r.scan_status || '] ', '[upload_release_tenant_regression.sql:73 failure (message had a NULL part)]');
  end if;

  -- Unattributed rows, exactly as production holds them after the race (scanner unavailable).
  insert into public.upload_scans (bucket, path, declared_type, scan_status) values
    ('intake-uploads', v_p2, 'png', 'error'), ('intake-uploads', v_p3, 'pdf', 'pending'),
    ('intake-uploads', v_p4, 'jpg', 'infected'), ('files', v_files, 'pdf', 'error');

  perform set_config('role', 'authenticated', true);

  -- ---- Q4 another organisation's admin is refused -------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_oadmin, 'role', 'authenticated')::text, true);
  begin
    perform public.release_quarantined_upload('intake-uploads', v_p2);
    fails := fails || coalesce('[Q4 another organisation''s admin released a PRTCAS receipt] ', '[upload_release_tenant_regression.sql:88 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm <> 'forbidden' then fails := fails || coalesce('[Q4 ' || sqlstate || ' ' || sqlerrm || '] ', '[upload_release_tenant_regression.sql:90 failure (message had a NULL part)]'); end if;
  end;

  -- ---- Q2 platform admin releases an unattributed receipt ------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);
  begin
    perform public.release_quarantined_upload('intake-uploads', v_p2);
  exception when others then
    fails := fails || coalesce('[Q2 release failed: ' || sqlstate || ' ' || sqlerrm || '] ', '[upload_release_tenant_regression.sql:98 failure (message had a NULL part)]');
  end;

  -- ---- Q3 PRTCAS company admin releases one too ------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_cadmin, 'role', 'authenticated')::text, true);
  begin
    perform public.release_quarantined_upload('intake-uploads', v_p3);
  exception when others then
    fails := fails || coalesce('[Q3 PRTCAS admin release failed: ' || sqlstate || ' ' || sqlerrm || '] ', '[upload_release_tenant_regression.sql:106 failure (message had a NULL part)]');
  end;

  -- ---- Q5 infected is never released ------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);
  begin
    perform public.release_quarantined_upload('intake-uploads', v_p4);
    fails := fails || coalesce('[Q5 an infected file was released] ', '[upload_release_tenant_regression.sql:113 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm <> 'cannot release an infected file' then fails := fails || coalesce('[Q5 ' || sqlerrm || '] ', '[upload_release_tenant_regression.sql:115 failure (message had a NULL part)]'); end if;
  end;

  -- ---- Q6 unattributable object elsewhere -------------------------------------------------------------
  begin
    perform public.release_quarantined_upload('files', v_files);
  exception when others then
    fails := fails || coalesce('[Q6 release failed: ' || sqlstate || ' ' || sqlerrm || '] ', '[upload_release_tenant_regression.sql:122 failure (message had a NULL part)]');
  end;

  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true); reset role;

  -- ---- outcomes ---------------------------------------------------------------------------------------
  select * into r from public.upload_scans where bucket = 'intake-uploads' and path = v_p2;
  if r.scan_status::text is distinct from 'clean' or r.tenant_id is distinct from v_plat or r.submission_id is distinct from v_sub2 then
    fails := fails || coalesce('[Q2 row status=' || r.scan_status || ' tenant=' || coalesce(r.tenant_id::text, 'null') || ' sub=' || coalesce(r.submission_id::text, 'null') || '] ', '[upload_release_tenant_regression.sql:131 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.audit_logs
   where action = 'upload_quarantine_manual_release' and tenant_id = v_plat and user_id = v_padmin
     and entity_id = v_sub2 and new_data->>'path' = v_p2 and new_data->>'prev_status' = 'error';
  if n <> 1 then fails := fails || coalesce('[Q2 audit rows against the PRTCAS tenant: ' || n || '] ', '[upload_release_tenant_regression.sql:136 failure (message had a NULL part)]'); end if;

  select * into r from public.upload_scans where bucket = 'intake-uploads' and path = v_p3;
  if r.scan_status::text is distinct from 'clean' or r.tenant_id is distinct from v_plat then
    fails := fails || coalesce('[Q3 row status=' || r.scan_status || ' tenant=' || coalesce(r.tenant_id::text, 'null') || '] ', '[upload_release_tenant_regression.sql:140 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.audit_logs where action = 'upload_quarantine_manual_release' and user_id = v_cadmin and tenant_id = v_plat;
  if n <> 1 then fails := fails || coalesce('[Q3 audit rows: ' || n || '] ', '[upload_release_tenant_regression.sql:143 failure (message had a NULL part)]'); end if;

  select count(*) into n from public.audit_logs where action = 'upload_quarantine_manual_release' and user_id = v_oadmin;
  if n <> 0 then fails := fails || coalesce('[Q4 refused release left an audit row] ', '[upload_release_tenant_regression.sql:146 failure (message had a NULL part)]'); end if;

  select * into r from public.upload_scans where bucket = 'intake-uploads' and path = v_p4;
  if r.scan_status::text is distinct from 'infected' then fails := fails || coalesce('[Q5 infected row became ' || r.scan_status || '] ', '[upload_release_tenant_regression.sql:149 failure (message had a NULL part)]'); end if;

  select * into r from public.upload_scans where bucket = 'files' and path = v_files;
  if r.scan_status::text is distinct from 'clean' or r.tenant_id is not null then
    fails := fails || coalesce('[Q6 row status=' || r.scan_status || ' tenant=' || coalesce(r.tenant_id::text, 'null') || '] ', '[upload_release_tenant_regression.sql:153 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.audit_logs
   where action = 'upload_quarantine_manual_release' and tenant_id = v_plat and new_data->>'path' = v_files
     and new_data->'attributed_tenant' = 'null'::jsonb;
  if n <> 1 then fails := fails || coalesce('[Q6 audit rows against the platform tenant: ' || n || '] ', '[upload_release_tenant_regression.sql:158 failure (message had a NULL part)]'); end if;

  -- ---- Q7 grants --------------------------------------------------------------------------------------
  if has_function_privilege('anon', 'public._upload_scan_tenant(text, text, uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._upload_scan_tenant(text, text, uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public._upload_scan_submission(text, text, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._upload_scan_submission(text, text, uuid)', 'execute')
     or has_function_privilege('anon', 'public.release_quarantined_upload(text, text)', 'execute') then
    fails := fails || coalesce('[Q7 a quarantine helper / the release is executable by anon or authenticated] ', '[upload_release_tenant_regression.sql:166 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'upload release tenant regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'upload release tenant regression: PASS (Q1-Q7)';
end $$;

rollback;
