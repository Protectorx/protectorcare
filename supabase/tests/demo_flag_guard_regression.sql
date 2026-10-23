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
    fails := fails || '[G1 trg_demo_flag_fixed missing on: ' || v_missing || '] ';
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'public' and column_name = 'is_demo_data') < 20 then
    fails := fails || '[G1 setup: expected the demo-flagged tables to exist] ';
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
  exception when others then fails := fails || '[U2a the seed could not create a demo client: ' || sqlerrm || '] ';
  end;
  begin
    update public.clients set is_demo_data = false where id = v_cd;
    fails := fails || '[U2b a demo client was turned into a real one] ';
  exception when insufficient_privilege then
    if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || '[U2b wrong refusal: ' || sqlerrm || '] '; end if;
  end;

  -- ── U1: a signed-in admin cannot make a real record deletable ───────────────────────────────────
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    if not exists (select 1 from public.clients where id = v_cr) then
      fails := fails || '[U1 setup: the admin cannot see the real client] ';
    end if;
    begin
      update public.clients set is_demo_data = true where id = v_cr;
      fails := fails || '[U1a a real client was flagged as demo] ';
    exception when insufficient_privilege then
      if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || '[U1a wrong refusal: ' || sqlerrm || '] '; end if;
    end;
    begin
      update public.care_plans set is_demo_data = true where id = v_pr;
      fails := fails || '[U1b a real care plan was flagged as demo] ';
    exception when insufficient_privilege then
      if sqlerrm not like '%is_demo_data is fixed%' then fails := fails || '[U1b wrong refusal: ' || sqlerrm || '] '; end if;
    end;
    begin
      insert into public.clients (tenant_id, name, segment, is_demo_data) values (v_t, 'DFG Fake Demo', 'ndis', true);
      fails := fails || '[U1c a signed-in user created a demo-flagged client] ';
    exception when insufficient_privilege then
      if sqlerrm not like '%demo workspace seed%' then fails := fails || '[U1c wrong refusal: ' || sqlerrm || '] '; end if;
    end;
    begin
      update public.clients set name = 'DFG Real Participant (renamed)' where id = v_cr;
      get diagnostics v_n = row_count;
      if v_n <> 1 then fails := fails || '[U1d ordinary edit changed ' || v_n || ' rows] '; end if;
    exception when others then fails := fails || '[U1d ordinary edit refused: ' || sqlerrm || '] ';
    end;
    begin
      insert into public.clients (tenant_id, name, segment) values (v_t, 'DFG New Real', 'ndis');
      raise exception 'undo' using errcode = 'P0002';
    exception
      when sqlstate 'P0002' then null;
      when others then fails := fails || '[U1e a real client could not be created: ' || sqlerrm || '] ';
    end;
    execute 'reset role';
  exception when others then
    execute 'reset role';
    fails := fails || '[U1 setup: ' || sqlerrm || '] ';
  end;

  -- ── C1: the clear removes only what the seed created ────────────────────────────────────────────
  v_res := public.clear_demo_data(v_t, v_admin, array[]::text[]);
  if not coalesce((v_res->>'success')::boolean, false) then
    fails := fails || '[C1 clear refused: ' || v_res::text || '] ';
  end if;
  if exists (select 1 from public.clients where id = v_cd) then fails := fails || '[C1 demo client left] '; end if;
  if not exists (select 1 from public.clients where id = v_cr and not is_demo_data) then fails := fails || '[C1 real client removed] '; end if;
  if not exists (select 1 from public.care_plans where id = v_pr and not is_demo_data) then fails := fails || '[C1 real care plan removed] '; end if;

  if fails <> '' then
    raise exception 'demo flag guard regression FAILED: %', fails;
  end if;
  raise notice 'demo flag guard regression: all checks passed';
end $$;

rollback;
