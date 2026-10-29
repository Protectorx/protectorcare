-- Incident clocks (Phase C2). Runs in CI against a database built from migrations.
--
-- The law anchors the notification clock to KEY-PERSONNEL AWARENESS, not
-- record creation (NDIS Rules 2018). These assertions fail if the anchor ever
-- silently reverts to reported_at, if the s20 content gate stops blocking an
-- incomplete submission, or if the 60-business-day final-report clock drifts.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_p uuid; v_e uuid; v_admin uuid;
  v_i uuid; v_due timestamptz; v_aware timestamptz; v_ndue timestamptz;
  v_nid uuid; v_fid uuid; v_expected timestamptz;
  fails text := '';
begin
  -- ---- fixtures (mirrors incident_routing_regression) --------------------
  insert into public.tenants (name, slug)
    values ('REGTEST clocks', 'regtest-clk-'||substr(md5(clock_timestamp()::text),1,8))
    returning id into v_t;
  insert into public.employees (tenant_id, full_name, is_active)
    values (v_t, 'REGTEST worker', true) returning id into v_e;
  insert into public.clients (tenant_id, name, segment)
    values (v_t, 'NDIS only', 'ndis') returning id into v_c;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
    values (v_t, v_c, 'ndis', 'ndis', 'active', current_date-60, current_date+300, 1000) returning id into v_p;
  -- Routing needs the ENGAGEMENT CLASSIFICATION (verification-pass finding:
  -- this fixture claimed to mirror incident_routing_regression but omitted
  -- the one row the router actually keys on — the whole suite failed at A1c
  -- with "no notification row" and every later assert cascaded from it).
  insert into public.engagement_classifications
      (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from)
    values (v_t, v_p, v_c, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', current_date-60);

  v_admin := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_admin, 'clk-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_t, 'CLK Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin') on conflict do nothing;

  -- ---- A1: the clock anchors to AWARENESS, not record creation -----------
  v_aware := now() - interval '30 hours';
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description,
                                reported_at, became_aware_at, assigned_to)
    values (v_t, v_c, 'death', 'critical', 'REGTEST awareness anchor', now(), v_aware, v_e)
    returning id, notification_due_at into v_i, v_due;
  if v_due is null or abs(extract(epoch from (v_due - (v_aware + interval '24 hours')))) > 60 then
    fails := fails || coalesce(format(' [A1 due should be awareness+24h, got %s for awareness %s]', v_due, v_aware), '[incident_clocks_regression.sql:52 failure (message had a NULL part)]');
  end if;
  if v_due is null or v_due >= now() then
    fails := fails || coalesce(' [A1b an incident known for 30h must already be OVERDUE]', '[incident_clocks_regression.sql:55 failure (message had a NULL part)]');
  end if;
  select id, due_at into v_nid, v_ndue from public.regulatory_notifications where incident_id = v_i;
  if v_nid is null then
    fails := fails || coalesce(' [A1c no notification row was created]', '[incident_clocks_regression.sql:59 failure (message had a NULL part)]');
  elsif coalesce(abs(extract(epoch from (v_ndue - v_due))) > 60, true) then
    fails := fails || coalesce(format(' [A1d notification due %s diverges from incident due %s]', v_ndue, v_due), '[incident_clocks_regression.sql:61 failure (message had a NULL part)]');
  end if;

  -- ---- A2: correcting awareness RECOMPUTES both clocks -------------------
  v_aware := now() - interval '2 hours';
  update public.incidents set became_aware_at = v_aware where id = v_i;
  select notification_due_at into v_due from public.incidents where id = v_i;
  if coalesce(abs(extract(epoch from (v_due - (v_aware + interval '24 hours')))) > 60, true) then
    fails := fails || coalesce(format(' [A2 corrected awareness did not move the incident clock: %s]', v_due), '[incident_clocks_regression.sql:69 failure (message had a NULL part)]');
  end if;
  select due_at into v_ndue from public.regulatory_notifications where id = v_nid;
  if coalesce(abs(extract(epoch from (v_ndue - v_due))) > 60, true) then
    fails := fails || coalesce(format(' [A2b the pending notification clock did not follow: %s vs %s]', v_ndue, v_due), '[incident_clocks_regression.sql:73 failure (message had a NULL part)]');
  end if;

  -- ---- S1: the s20 content gate blocks an incomplete SUBMISSION ----------
  begin
    update public.regulatory_notifications set status = 'submitted', submitted_at = now()
     where id = v_nid;
    fails := fails || coalesce(' [S1 an s20 with no content was marked submitted]', '[incident_clocks_regression.sql:80 failure (message had a NULL part)]');
  exception when others then null; end;

  -- Partial drafts save freely…
  update public.regulatory_notifications
     set payload = coalesce(payload, '{}'::jsonb)
                   || jsonb_build_object('s20', jsonb_build_object('description', 'partial draft'))
   where id = v_nid;
  -- …but partial content still cannot submit.
  begin
    update public.regulatory_notifications set status = 'submitted', submitted_at = now()
     where id = v_nid;
    fails := fails || coalesce(' [S1b a partial s20 was marked submitted]', '[incident_clocks_regression.sql:92 failure (message had a NULL part)]');
  exception when others then null; end;

  update public.regulatory_notifications
     set payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('s20', jsonb_build_object(
           'provider_details', 'REGTEST Provider Pty Ltd',
           'description', 'what happened',
           'impact_harm', 'impact on the person',
           'immediate_actions', 'actions taken',
           'notifier_contact', 'N. Otifier, 0400 000 000',
           'when_where', 'yesterday, at the home',
           'persons_involved', 'participant; worker'))
   where id = v_nid;
  begin
    update public.regulatory_notifications
       set status = 'submitted', submitted_at = now(), reference_number = 'REG-TEST-1'
     where id = v_nid;
  exception when others then
    fails := fails || coalesce(' [S1c a COMPLETE s20 was refused: '||sqlerrm||']', '[incident_clocks_regression.sql:110 failure (message had a NULL part)]'); end;

  -- ---- F1: the 60-business-day final report ------------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    v_fid := public.require_final_report(v_nid);
  exception when others then
    fails := fails || coalesce(' [F1 require_final_report failed: '||sqlerrm||']', '[incident_clocks_regression.sql:117 failure (message had a NULL part)]'); end;
  perform set_config('request.jwt.claims', null, true);

  if v_fid is not null then
    v_expected := public.add_business_days(now(), 60, public.tenant_jurisdiction(v_t));
    select due_at into v_ndue from public.regulatory_notifications where id = v_fid;
    if coalesce(abs(extract(epoch from (v_ndue - v_expected))) > 120, true) then
      fails := fails || coalesce(format(' [F1b final due %s should be 60 business days out (%s)]', v_ndue, v_expected), '[incident_clocks_regression.sql:124 failure (message had a NULL part)]');
    end if;
    if (select kind from public.regulatory_notifications where id = v_fid) is distinct from 'final' then
      fails := fails || coalesce(' [F1c final row is not kind=final]', '[incident_clocks_regression.sql:127 failure (message had a NULL part)]');
    end if;
    -- Idempotent: asking again returns the same row.
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    if public.require_final_report(v_nid) is distinct from v_fid then
      fails := fails || coalesce(' [F1d a second final-report row was created]', '[incident_clocks_regression.sql:132 failure (message had a NULL part)]');
    end if;
    perform set_config('request.jwt.claims', null, true);
  end if;

  if fails is distinct from '' then
    raise exception 'INCIDENT CLOCKS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'incident clocks regression: all checks passed';
end $$;

rollback;
