-- Help assistant: unanswered-question log (20261028170000_help_guide_misses). Runs in CI against a database
-- built from migrations; everything is rolled back.
--
-- Pins:
--   M1 a signed-in user records a miss; the question is redacted again on the server (e-mail, phone)
--   M2 only the two reasons are accepted; a too-short question is refused; foreign ids are dropped, max 5 kept
--   M3 nobody reads or writes the table directly (no grants), auditors are refused
--   M4 the summary is PRTCAS-only; a platform admin gets the grouped questions back
--   M5 anon cannot execute the RPCs; the table carries the auditor write block

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_u uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid(); v_padmin uuid := gen_random_uuid();
  v_n int; v_q text; v_ids text[]; v_j jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('HGM', 'hgm-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'hgm-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_u, v_aud, v_padmin]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_u, v_t, 'HGM User'), (v_aud, v_t, 'HGM Auditor'), (v_padmin, v_t, 'HGM PAdmin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_u, 'manager'), (v_aud, 'auditor'), (v_padmin, 'platform_admin') on conflict do nothing;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_u, 'role', 'authenticated')::text, true);

  -- M1
  perform public.submit_help_guide_miss('no_answer', 'how do I email jane@example.com on 0412 345 678', array['fleet'], 2, 'desktop');
  -- M2
  perform public.submit_help_guide_miss('not_answered', 'how do I add a vehicle',
                                        array['fleet', 'Bad Id!', 'a', 'b-1', 'c-2', 'd-3', 'e-4', 'f-5'], 2, 'desktop');
  begin
    perform public.submit_help_guide_miss('something_else', 'how do I add a vehicle', '{}', 2, 'desktop');
    fails := fails || coalesce('[M2 an unknown reason was accepted] ', '[help_guide_misses_regression.sql:39 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_reason' then fails := fails || coalesce('[M2 unexpected: ' || sqlerrm || '] ', '[help_guide_misses_regression.sql:40 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.submit_help_guide_miss('no_answer', ' ', '{}', 2, 'desktop');
    fails := fails || coalesce('[M2 an empty question was accepted] ', '[help_guide_misses_regression.sql:43 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_question' then fails := fails || coalesce('[M2b unexpected: ' || sqlerrm || '] ', '[help_guide_misses_regression.sql:44 failure (message had a NULL part)]'); end if; end;

  -- M3
  begin
    perform count(*) from public.help_guide_misses;
    fails := fails || coalesce('[M3 a user read the table directly] ', '[help_guide_misses_regression.sql:49 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.help_guide_misses (user_id, reason, query, library_version) values (v_u, 'no_answer', 'xx', 1);
    fails := fails || coalesce('[M3 a user wrote the table directly] ', '[help_guide_misses_regression.sql:53 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    perform public.help_guide_misses_summary();
    fails := fails || coalesce('[M4 a manager read the PRTCAS summary] ', '[help_guide_misses_regression.sql:57 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'prtcas_only' then fails := fails || coalesce('[M4 unexpected: ' || sqlerrm || '] ', '[help_guide_misses_regression.sql:58 failure (message had a NULL part)]'); end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.submit_help_guide_miss('no_answer', 'how do I add a vehicle', '{}', 2, 'desktop');
    fails := fails || coalesce('[M3 an auditor recorded a miss] ', '[help_guide_misses_regression.sql:63 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'auditor_read_only%' then fails := fails || coalesce('[M3b unexpected: ' || sqlerrm || '] ', '[help_guide_misses_regression.sql:64 failure (message had a NULL part)]'); end if; end;

  -- M4
  perform set_config('request.jwt.claims', json_build_object('sub', v_padmin, 'role', 'authenticated')::text, true);
  v_j := public.help_guide_misses_summary(30);
  if jsonb_array_length(v_j) is distinct from 2 then fails := fails || coalesce('[M4 summary rows: ' || jsonb_array_length(v_j) || '] ', '[help_guide_misses_regression.sql:69 failure (message had a NULL part)]'); end if;

  reset role;

  select count(*) into v_n from public.help_guide_misses where user_id = v_u;
  if v_n <> 2 then fails := fails || coalesce('[M1 recorded ' || v_n || ' misses, want 2] ', '[help_guide_misses_regression.sql:74 failure (message had a NULL part)]'); end if;
  select query into v_q from public.help_guide_misses where user_id = v_u and reason = 'no_answer';
  if v_q ~ 'jane@example\.com|0412' then fails := fails || coalesce('[M1 not redacted: ' || v_q || '] ', '[help_guide_misses_regression.sql:76 failure (message had a NULL part)]'); end if;
  select guide_ids into v_ids from public.help_guide_misses where user_id = v_u and reason = 'not_answered';
  if 'Bad Id!' = any(v_ids) or 'a' = any(v_ids) or cardinality(v_ids) > 5 then
    fails := fails || coalesce('[M2 ids not cleaned: ' || array_to_string(v_ids, ',') || '] ', '[help_guide_misses_regression.sql:79 failure (message had a NULL part)]');
  end if;

  -- M5
  if has_function_privilege('anon', 'public.submit_help_guide_miss(text,text,text[],int,text)', 'execute')
     or has_function_privilege('anon', 'public.help_guide_misses_summary(int)', 'execute') then
    fails := fails || coalesce('[M5 anon can execute a help miss RPC] ', '[help_guide_misses_regression.sql:85 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.help_guide_misses'::regclass and tgname = 'trg_auditor_read_only')
     and not exists (select 1 from pg_policies where tablename = 'help_guide_misses' and policyname like 'auditor_no_%') then
    fails := fails || coalesce('[M5 no auditor write block on help_guide_misses] ', '[help_guide_misses_regression.sql:89 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'help guide misses regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'help guide misses regression: PASS (M1-M5)';
end $$;

rollback;
