-- Security review of "Clear demo data" in production (2026-10-23): is_demo_data is fixed at creation on
-- EVERY table that has it (20261023100000_demo_flag_fixed_everywhere.sql), so a real record can never be
-- made deletable by clear_demo_data. Runs in CI against a database built from migrations.
--
--   G1  every public table with an is_demo_data column has trg_demo_flag_fixed (a table that gets the
--       column later without the guard fails here)
--   U1  a signed-in company admin cannot flag a real client or care plan as demo, and cannot create a
--       demo-flagged client; ordinary edits and real inserts still work
--   U2  the seed (service role / owner) creates demo rows; nobody changes the flag afterwards
--   C1  after the refused attempts, clear_demo_data removes the demo client and leaves the real client and
--       care plan in place

\set ON_ERROR_STOP on
begin;
set constraints all immediate;

do $$
declare
  v_t uuid; v_admin uuid; v_cr uuid; v_cd uuid; v_pr uuid; v_res jsonb; v_missing text; v_n bigint;
  fails text := '';
begin
  -- ── G1: the guard is everywhere ─────────────────────────────────────────────────────────────────
  select string_agg(c.table_name, ', ' order by c.table_name) into v_missing
    from information_schema.columns c
    join information_schema.tables tb
      on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
   where c.table_schema = 'public' and c.column_name = 'is_demo_data'
     and not exists (select 1 from pg_trigger tr
                      where tr.tgname = 'trg_demo_flag_fixed' and tr.tgrelid = format('public.%I', c.table_name)::regclass
                        and tr.tgfoid = 'public.tg_demo_flag_fixed()'::regprocedure and tr.tgenabled <> 'D');
  if v_missing is not null then
    fails := fails || coalesce('[G1 trg_demo_flag_fixed missing on: ' || v_missing || '] ', '[demo_flag_guard_regression.sql:32 failure (message had a NULL part)]');
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'public' and column_name = 'is_demo_data') < 20 then
    fails := fails || coalesce('[G1 setup: expected the demo-flagged tables to exist] ', '[demo_flag_guard_regression.sql:35 failure (message had a NULL part)]');
  end if;

  -- ── fixtures ───────────────────────────────────────────────────────────────────────────────────
  insert into public.tenants (name, slug, timezone) values ('DFG', 'dfg-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_t;
  v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_admin, 'dfg-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_t, 'DFG Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment) values (v_t, 'DFG Real Participant', 'ndis') returning id into v_cr;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, management_type)
  values (v_t, v_cr, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 'self_managed') returning id into v_pr;

  -- ── U2: the seed creates demo rows (here as the owner, like the service-role seed) ────────────────
  begin
    insert into public.clients (tenant_id, name, segment, is_demo_data) values (v_t, 'DFG Demo Participant', 'ndis', true)
    returning id into v_cd;
  exception when others then fails := fails || coalesce('[U2a the seed could not create a demo client: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:55 failure (message had a NULL part)]');
  end;
  begin
    update public.clients set is_demo_data = false where id = v_cd;
    fails := fails || coalesce('[U2b a demo client was turned into a real one] ', '[demo_flag_guard_regression.sql:59 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || coalesce('[U2b wrong refusal: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:61 failure (message had a NULL part)]'); end if;
  end;

  -- ── U1: a signed-in admin cannot make a real record deletable ───────────────────────────────────
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    if not exists (select 1 from public.clients where id = v_cr) then
      fails := fails || coalesce('[U1 setup: the admin cannot see the real client] ', '[demo_flag_guard_regression.sql:69 failure (message had a NULL part)]');
    end if;
    begin
      update public.clients set is_demo_data = true where id = v_cr;
      fails := fails || coalesce('[U1a a real client was flagged as demo] ', '[demo_flag_guard_regression.sql:73 failure (message had a NULL part)]');
    exception when insufficient_privilege then
      if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || coalesce('[U1a wrong refusal: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:75 failure (message had a NULL part)]'); end if;
    end;
    begin
      update public.care_plans set is_demo_data = true where id = v_pr;
      fails := fails || coalesce('[U1b a real care plan was flagged as demo] ', '[demo_flag_guard_regression.sql:79 failure (message had a NULL part)]');
    exception when insufficient_privilege then
      if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || coalesce('[U1b wrong refusal: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:81 failure (message had a NULL part)]'); end if;
    end;
    begin
      insert into public.clients (tenant_id, name, segment, is_demo_data) values (v_t, 'DFG Fake Demo', 'ndis', true);
      fails := fails || coalesce('[U1c a signed-in user created a demo-flagged client] ', '[demo_flag_guard_regression.sql:85 failure (message had a NULL part)]');
    exception when insufficient_privilege then
      if sqlerrm not like '%demo workspace seed%' then fails := fails || coalesce('[U1c wrong refusal: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:87 failure (message had a NULL part)]'); end if;
    end;
    begin
      update public.clients set name = 'DFG Real Participant (renamed)' where id = v_cr;
      get diagnostics v_n = row_count;
      if v_n <> 1 then fails := fails || coalesce('[U1d ordinary edit changed ' || v_n || ' rows] ', '[demo_flag_guard_regression.sql:92 failure (message had a NULL part)]'); end if;
    exception when others then fails := fails || coalesce('[U1d ordinary edit refused: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:93 failure (message had a NULL part)]');
    end;
    begin
      insert into public.clients (tenant_id, name, segment) values (v_t, 'DFG New Real', 'ndis');
      raise exception 'undo' using errcode = 'P0002';
    exception
      when sqlstate 'P0002' then null;
      when others then fails := fails || coalesce('[U1e a real client could not be created: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:100 failure (message had a NULL part)]');
    end;
    execute 'reset role';
  exception when others then
    execute 'reset role';
    fails := fails || coalesce('[U1 setup: ' || sqlerrm || '] ', '[demo_flag_guard_regression.sql:105 failure (message had a NULL part)]');
  end;

  -- ── C1: the clear removes only what the seed created ────────────────────────────────────────────
  v_res := public.clear_demo_data(v_t, v_admin, array[]::text[]);
  if not coalesce((v_res->>'success')::boolean, false) then
    fails := fails || coalesce('[C1 clear refused: ' || v_res::text || '] ', '[demo_flag_guard_regression.sql:111 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.clients where id = v_cd) then fails := fails || coalesce('[C1 demo client left] ', '[demo_flag_guard_regression.sql:113 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.clients where id = v_cr and not is_demo_data) then fails := fails || coalesce('[C1 real client removed] ', '[demo_flag_guard_regression.sql:114 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.care_plans where id = v_pr and not is_demo_data) then fails := fails || coalesce('[C1 real care plan removed] ', '[demo_flag_guard_regression.sql:115 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'demo flag guard regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'demo flag guard regression: all checks passed';
end $$;

rollback;
