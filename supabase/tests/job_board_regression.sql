-- Job board (cross-servicing) regression. Runs in CI against a database built from migrations.
--
-- The rules under test are refusals: nothing is offered without the participant's support
-- coordinator AND confirmed consent; a subcontractor never sees who the participant is until it has
-- accepted; one accept wins; and nobody can write the tables around the functions.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t1 uuid; v_t2 uuid; v_p uuid;
  v_sc uuid; v_u1 uuid; v_u2 uuid; v_x uuid;
  v_pr1 uuid; v_pr2 uuid; v_e1 uuid; v_e2 uuid;
  v_l uuid; v_l2 uuid; v_o1 uuid; v_o2 uuid; v_res jsonb; v_n int; v_txt text;
  fails text := '';
begin
  -- ---- fixtures (as the migration owner) ---------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('JB Umbrella', 'jb-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
  insert into public.tenants (name, slug, plan) values ('JB Sub One', 'jb1-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t1;
  insert into public.tenants (name, slug, plan) values ('JB Sub Two', 'jb2-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t2;

  v_sc := gen_random_uuid(); v_u1 := gen_random_uuid(); v_u2 := gen_random_uuid(); v_x := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'jb-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_sc, v_u1, v_u2, v_x]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_sc, v_t, 'JB Coordinator'), (v_u1, v_t1, 'JB Owner One'), (v_u2, v_t2, 'JB Owner Two'), (v_x, v_t1, 'JB Outsider')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;

  insert into public.clients (tenant_id, name, segment, status, city)
  values (v_t, 'JB Participant', 'ndis', 'active', 'Northmead') returning id into v_p;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_t, v_sc, v_p, true);

  insert into ndis.providers (entity_name) values ('JB Sub One') returning id into v_pr1;
  insert into ndis.providers (entity_name) values ('JB Sub Two') returning id into v_pr2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'JB Sub One Pty Ltd', 'active', v_pr1, v_t1) returning id into v_e1;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'JB Sub Two Pty Ltd', 'active', v_pr2, v_t2) returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e1, v_u1, 'owner', true), (v_e2, v_u2, 'owner', true);

  perform set_config('role', 'authenticated', true);

  -- ---- J1: an unrelated user cannot raise a listing ------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.raise_job_listing(v_p, 'Garden maintenance');
    fails := fails || '[J1 an unrelated user raised a listing] ';
  exception when others then
    if sqlerrm <> 'not_authorised' then fails := fails || '[J1 unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ---- J2: the coordinator raises; nothing is offered yet -----------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  v_l := public.raise_job_listing(v_p, 'Garden maintenance · fortnightly', 'fortnightly', 2, null, null, 'HCP via PRTCAS');
  select count(*) into v_n from public.get_job_board_approvals() a where a.id = v_l and a.status = 'pending_approval' and a.suburb = 'Northmead';
  if v_n <> 1 then fails := fails || '[J2a raised listing missing from the coordinator queue] '; end if;

  -- ---- J3: a pending listing reaches no subcontractor ---------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_u1, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_job_offers();
  if v_n <> 0 then fails := fails || '[J3 a subcontractor saw an unapproved listing] '; end if;

  -- ---- J4: only the participant's coordinator decides ---------------------------------------------
  begin
    perform public.decide_job_listing(v_l, true, true);
    fails := fails || '[J4 a subcontractor approved a listing] ';
  exception when others then
    if sqlerrm <> 'not_coordinator' then fails := fails || '[J4 unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ---- J5: approval without confirmed consent is refused ------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  begin
    perform public.decide_job_listing(v_l, true, false);
    fails := fails || '[J5 approved without consent] ';
  exception when others then
    if sqlerrm <> 'consent_required' then fails := fails || '[J5 unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ---- J6: approval with consent offers every eligible subcontractor -------------------------------
  v_res := public.decide_job_listing(v_l, true, true, 'Client consented at review');
  if v_res->>'status' <> 'open' or (v_res->>'offers')::int <> 2 then
    fails := fails || '[J6 approval did not open the listing to both subcontractors: ' || v_res::text || '] '; end if;

  -- ---- J7: offers carry no participant identity before acceptance ---------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_u1, 'role', 'authenticated')::text, true);
  select offer_id, participant_name, others_notified into v_o1, v_txt, v_n from public.get_my_job_offers();
  if v_o1 is null then fails := fails || '[J7a no offer for subcontractor one] '; end if;
  if v_txt is not null then fails := fails || '[J7b participant identity leaked before acceptance] '; end if;
  if v_n is distinct from 1 then fails := fails || '[J7c others_notified wrong] '; end if;

  -- ---- J8: a subcontractor cannot answer another's offer ------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_u2, 'role', 'authenticated')::text, true);
  select offer_id into v_o2 from public.get_my_job_offers();
  begin
    perform public.respond_job_offer(v_o1, true);
    fails := fails || '[J8 answered another subcontractor''s offer] ';
  exception when others then
    if sqlerrm <> 'not_authorised' then fails := fails || '[J8 unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ---- J9: first accept wins and allocates the participant ----------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_u1, 'role', 'authenticated')::text, true);
  v_res := public.respond_job_offer(v_o1, true);
  if v_res->>'status' <> 'accepted' then fails := fails || '[J9a accept failed] '; end if;
  select participant_name into v_txt from public.get_my_job_offers() where offer_id = v_o1;
  if v_txt is distinct from 'JB Participant' then fails := fails || '[J9b participant not revealed to the accepting subcontractor] '; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_u2, 'role', 'authenticated')::text, true);
  begin
    perform public.respond_job_offer(v_o2, true);
    fails := fails || '[J10 a second subcontractor accepted a filled listing] ';
  exception when others then
    if sqlerrm <> 'offer_closed' then fails := fails || '[J10 unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ---- J11: nobody writes the tables around the functions -----------------------------------------
  begin
    insert into public.job_board_listings (tenant_id, participant_id, source, service_summary, raised_by, status)
    values (v_t, v_p, 'staff', 'sneaky listing', v_u2, 'pending_approval');
    fails := fails || '[J11 direct insert into listings accepted] ';
  exception when insufficient_privilege then null; when others then null; end;

  -- ---- J12: rejecting needs a reason ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  v_l2 := public.raise_job_listing(v_p, 'One-off yard clear', 'one_off', 4);
  begin
    perform public.decide_job_listing(v_l2, false, false, '  ');
    fails := fails || '[J12 rejected without a reason] ';
  exception when others then
    if sqlerrm <> 'reason_required' then fails := fails || '[J12 unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ---- J13: a serving subcontractor can raise what it can't deliver, and isn't offered it back ------
  perform set_config('request.jwt.claims', json_build_object('sub', v_u1, 'role', 'authenticated')::text, true);
  v_l2 := public.raise_job_listing(v_p, 'Gutter clearing', 'one_off', 2, null, null, null, null, 'staff');
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  select source into v_txt from public.get_job_board_approvals() where id = v_l2;
  if v_txt is distinct from 'provider_cannot_deliver' then fails := fails || '[J13a subcontractor-raised source not forced: ' || coalesce(v_txt,'null') || '] '; end if;
  v_res := public.decide_job_listing(v_l2, true, true);
  if (v_res->>'offers')::int <> 1 then fails := fails || '[J13b raising subcontractor was offered its own listing] '; end if;

  -- ---- J14: the accepted participant is now allocated and mirrored into the subcontractor tenant ----
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from ndis.provider_allocations where provider_id = v_pr1 and participant_id = v_p and status = 'active';
  if v_n <> 1 then fails := fails || '[J14a no provider allocation after accept] '; end if;
  select count(*) into v_n from public.clients where tenant_id = v_t1 and source_participant_id = v_p;
  if v_n <> 1 then fails := fails || '[J14b no mirror client in the subcontractor tenant] '; end if;
  select count(*) into v_n from public.job_board_offers where id = v_o2 and status = 'withdrawn';
  if v_n <> 1 then fails := fails || '[J14c losing offer not withdrawn] '; end if;

  reset role;
  if fails <> '' then
    raise exception 'JOB BOARD REGRESSION FAILED: %', fails;
  end if;
  raise notice 'job board regression: all checks passed';
end $$;

rollback;
