-- Help assistant conversation history (20261028180000_help_conversations). Runs in CI against a database
-- built from migrations; everything is rolled back.
--
-- Pins:
--   H1 a user starts a conversation and adds turns; seq counts up; status follows the latest outcome;
--      questions are redacted (e-mail, phone) and ids cleaned
--   H2 another user can't read, extend or rate someone else's conversation (not_found), and "mine" is own-only
--   H3 nobody touches the tables directly; auditors can't write
--   H4 an answer payload is only for a written turn, and has a size cap
--   H5 retention deletes conversations untouched for 180 days, keeps the rest
--   H6 anon can't execute the RPCs; both tables carry the auditor write block

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid();
  v_conv uuid; v_old uuid; v_turn jsonb; v_turn2 jsonb; v_j jsonb; v_status text; v_n int; v_title text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('HCV', 'hcv-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_t;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'hcv-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_a, v_b, v_aud]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_a, v_t, 'HCV A'), (v_b, v_t, 'HCV B'), (v_aud, v_t, 'HCV Aud')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_a, 'manager'), (v_b, 'manager'), (v_aud, 'auditor') on conflict do nothing;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);

  -- H1
  v_conv := public.help_conversation_start('staff_admin', 'how do I email jane@example.com about 0412 345 678');
  perform public.help_conversation_add_turn(v_conv, 'question', 'how do I email jane@example.com about 0412 345 678');
  v_turn := public.help_conversation_add_turn(v_conv, 'written', null, '{}', array['fleet', 'Bad Id!', 'fleet'],
                                              '{"intro": null, "steps": [{"text": "Click Add Vehicle.", "screenId": "fleet", "label": "Add Vehicle"}], "note": null}'::jsonb);
  if (v_turn->>'seq')::int <> 2 then fails := fails || '[H1 seq ' || (v_turn->>'seq') || ', want 2] '; end if;
  v_turn2 := public.help_conversation_add_turn(v_conv, 'none', null);
  perform public.help_conversation_verdict((v_turn->>'id')::uuid, false);
  v_j := public.help_conversation_get(v_conv);
  if jsonb_array_length(v_j->'turns') <> 3 then fails := fails || '[H1 turns ' || jsonb_array_length(v_j->'turns') || '] '; end if;
  if v_j->>'status' <> 'unanswered' then fails := fails || '[H1 status ' || (v_j->>'status') || ', want unanswered] '; end if;
  if v_j->>'title' ~ 'jane@example\.com|0412' or (v_j->'turns'->0->>'text') ~ 'jane@example\.com|0412' then
    fails := fails || '[H1 not redacted] ';
  end if;
  if (v_j->'turns'->1->'screen_ids') <> '["fleet"]'::jsonb then fails := fails || '[H1 ids not cleaned: ' || (v_j->'turns'->1->>'screen_ids') || '] '; end if;
  if (v_j->'turns'->1->>'verdict') <> 'false' then fails := fails || '[H1 verdict not stored] '; end if;
  begin
    perform public.help_conversation_verdict((v_turn2->>'id')::uuid, true); -- a 'none' turn has nothing to rate
    fails := fails || '[H1 rated a none turn] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[H1b unexpected: ' || sqlerrm || '] '; end if; end;

  -- H4
  begin
    perform public.help_conversation_add_turn(v_conv, 'guides', null, array['add-prices'], '{}', '{"intro": "x"}'::jsonb);
    fails := fails || '[H4 an answer payload on a guides turn] ';
  exception when others then if sqlerrm <> 'invalid_answer' then fails := fails || '[H4 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.help_conversation_add_turn(v_conv, 'written', null, '{}', array['fleet'],
                                              jsonb_build_object('intro', repeat('x', 13000)));
    fails := fails || '[H4 an oversized answer was stored] ';
  exception when others then if sqlerrm <> 'answer_too_large' then fails := fails || '[H4b unexpected: ' || sqlerrm || '] '; end if; end;

  -- H2
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  begin
    perform public.help_conversation_get(v_conv);
    fails := fails || '[H2 B read A''s conversation] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[H2 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.help_conversation_add_turn(v_conv, 'question', 'sneaky');
    fails := fails || '[H2 B added to A''s conversation] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[H2b unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.help_conversation_verdict((v_turn->>'id')::uuid, true);
    fails := fails || '[H2 B rated A''s answer] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[H2c unexpected: ' || sqlerrm || '] '; end if; end;
  if jsonb_array_length(public.help_conversations_mine(30)) <> 0 then fails := fails || '[H2 B sees conversations that aren''t theirs] '; end if;

  -- H3
  begin
    perform count(*) from public.help_conversations;
    fails := fails || '[H3 direct read of help_conversations] ';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.help_conversation_turns;
    fails := fails || '[H3 direct read of help_conversation_turns] ';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.help_conversation_start('staff_admin', 'how do I add a vehicle');
    fails := fails || '[H3 an auditor started a conversation] ';
  exception when others then if sqlerrm not like 'auditor_read_only%' then fails := fails || '[H3b unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  v_old := public.help_conversation_start('staff_admin', 'an old question');
  if jsonb_array_length(public.help_conversations_mine(30)) <> 2 then fails := fails || '[H2 A should see 2 conversations] '; end if;

  reset role;

  -- H5
  update public.help_conversations set updated_at = now() - interval '181 days' where id = v_old;
  v_n := public.help_conversations_retention();
  if v_n <> 1 or exists (select 1 from public.help_conversations where id = v_old)
     or not exists (select 1 from public.help_conversations where id = v_conv) then
    fails := fails || '[H5 retention deleted ' || v_n || '] ';
  end if;

  -- H6
  if has_function_privilege('anon', 'public.help_conversation_start(text,text)', 'execute')
     or has_function_privilege('anon', 'public.help_conversation_get(uuid)', 'execute')
     or has_function_privilege('anon', 'public.help_conversations_mine(int)', 'execute')
     or has_function_privilege('authenticated', 'public.help_conversations_retention()', 'execute') then
    fails := fails || '[H6 a help conversation RPC is executable by the wrong role] ';
  end if;
  foreach v_title in array array['help_conversations', 'help_conversation_turns'] loop
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || v_title)::regclass and tgname = 'trg_auditor_read_only')
       and not exists (select 1 from pg_policies where tablename = v_title and policyname like 'auditor_no_%') then
      fails := fails || '[H6 no auditor write block on ' || v_title || '] ';
    end if;
  end loop;

  if fails <> '' then raise exception 'help conversations regression FAILED: %', fails; end if;
  raise notice 'help conversations regression: PASS (H1-H6)';
end $$;

rollback;
