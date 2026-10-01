-- Owner decisions, 1 Oct 2026 (20261001010000_owner_decisions_careers_chat_support).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   R  recruitment / careers: only a tenant's admins and managers create, edit, publish and delete its
--      positions (workers, viewers, auditors, other tenants refused; no direct writes); applicants are
--      admins/managers only; the public careers RPCs list only published, open, unexpired, undeleted
--      positions of an active organisation (platform by default, any organisation by slug); applying
--      lands an applicant on the position in the position's organisation and notifies its managers;
--      a closed position takes no applications; anon can read only through the public RPCs
--   C  team chat: any team member (employee, manager, admin) can DM and start a group with any other
--      team member of the SAME tenant; viewers are not on the team; never across tenants
--   S  worker support without the Helpdesk module: the request is stored, routed to the admins and
--      managers, each is notified, they see it at support_requests, reply and resolve; the worker
--      sees the reply and can answer; no admin/manager → refused (no_support_contacts), nothing stored;
--      participants still need the module; workers and other tenants can't read the inbox
--   V  hygiene: new SECURITY DEFINER functions pin search_path; writers VOLATILE; grants

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_c uuid; v_plat uuid;
  v_mgr uuid; v_adm uuid; v_w1 uuid; v_w2 uuid; v_viewer uuid; v_aud uuid; v_part uuid; v_mgr_b uuid; v_w_b uuid; v_w_c uuid;
  v_e1 uuid; v_e2 uuid; v_cl uuid;
  v_p1 uuid; v_p2 uuid; v_p3 uuid; v_p4 uuid; v_pb uuid; v_pp uuid; v_t uuid;
  v_j jsonb; v_n int; v_s text; v_slug_a text;
  fails text := '';
begin
  v_slug_a := 'od-a-' || substr(md5(random()::text),1,8);
  insert into public.tenants (name, slug, plan) values ('OD A', v_slug_a, 'business') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('OD B', 'od-b-' || substr(md5(random()::text),1,8), 'business') returning id into v_b;
  insert into public.tenants (name, slug, plan) values ('OD C', 'od-c-' || substr(md5(random()::text),1,8), 'business') returning id into v_c;
  select id into v_plat from public.tenants where is_platform;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('OD Platform', 'od-p-' || substr(md5(random()::text),1,8), 'business', true)
    returning id into v_plat;
  end if;
  delete from public.tenant_modules where tenant_id in (v_a, v_b, v_c) and module_id in ('helpdesk','discuss');
  -- careers list only organisations that run Recruitment (+ HR, its dependency)
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select t, m, true from unnest(array[v_a, v_b, v_plat]) t, unnest(array['recruitment','hr']) m
  on conflict (tenant_id, module_id) do update set is_enabled = true;

  v_mgr := gen_random_uuid(); v_adm := gen_random_uuid(); v_w1 := gen_random_uuid(); v_w2 := gen_random_uuid();
  v_viewer := gen_random_uuid(); v_aud := gen_random_uuid(); v_part := gen_random_uuid(); v_mgr_b := gen_random_uuid();
  v_w_b := gen_random_uuid(); v_w_c := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'od-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_adm, v_w1, v_w2, v_viewer, v_aud, v_part, v_mgr_b, v_w_b, v_w_c]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_a, 'OD Manager'), (v_adm, v_a, 'OD Admin'), (v_w1, v_a, 'OD Worker One'), (v_w2, v_a, 'OD Worker Two'),
         (v_viewer, v_a, 'OD Viewer'), (v_aud, v_a, 'OD Auditor'), (v_part, v_a, 'OD Participant'), (v_mgr_b, v_b, 'OD Manager B'),
         (v_w_b, v_b, 'OD Worker B'), (v_w_c, v_c, 'OD Worker C')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_adm, 'company_admin'), (v_w1, 'employee'), (v_w2, 'employee'), (v_viewer, 'viewer'),
         (v_aud, 'auditor'), (v_part, 'client'), (v_mgr_b, 'manager'), (v_w_b, 'employee'), (v_w_c, 'employee')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_w1, 'OD Worker One', true) returning id into v_e1;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_w2, 'OD Worker Two', true) returning id into v_e2;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_c, v_w_c, 'OD Worker C', true);
  insert into public.clients (tenant_id, name, segment, status, user_id) values (v_a, 'OD Client', 'ndis', 'active', v_part) returning id into v_cl;

  -- ============================================================================================
  -- R: recruitment / careers
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  -- R1 workers, viewers, auditors and participants can't create positions
  foreach v_s in array array[v_w1::text, v_viewer::text, v_aud::text, v_part::text] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_s, 'role', 'authenticated')::text, true);
    begin
      perform public.recruitment_save_position(null, 'Support Worker', null, null, null, 'casual', null, null, false, 'open');
      fails := fails || '[R1 ' || v_s || ' created a position] ';
    exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[R1 unexpected: ' || sqlerrm || '] '; end if; end;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  begin
    insert into public.job_positions (tenant_id, title) values (v_a, 'Direct insert');
    fails := fails || '[R1b worker direct insert allowed] ';
  exception when insufficient_privilege then null; end;

  -- R2 manager creates; publishing needs a description
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.recruitment_save_position(null, 'Support Worker', 'Care', 'short', null, 'casual', 'Parramatta', null, true, 'open');
    fails := fails || '[R2 published without a description] ';
  exception when others then if sqlerrm <> 'description_required_to_publish' then fails := fails || '[R2 unexpected: ' || sqlerrm || '] '; end if; end;
  v_j := public.recruitment_save_position(null, 'Support Worker', 'Care', 'Support participants with daily living in their homes.', 'First aid',
                                          'casual', 'Parramatta', null, true, 'open');
  v_p1 := (v_j->>'id')::uuid;
  if not (v_j->>'is_published')::boolean or v_j->>'published_at' is null then fails := fails || '[R2b not published] '; end if;
  v_p2 := (public.recruitment_save_position(null, 'Draft role', null, null, null, 'part_time', null, null, false, 'open')->>'id')::uuid;
  v_p3 := (public.recruitment_save_position(null, 'Closed role', null, 'A role that has already been filled by someone.', null, 'full_time', null, null, true, 'closed')->>'id')::uuid;
  v_p4 := (public.recruitment_save_position(null, 'Expired role', null, 'A role whose closing date has already passed.', null, 'full_time', null,
                                            current_date - 3, true, 'open')->>'id')::uuid;
  -- the company admin edits the manager's position
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  v_j := public.recruitment_save_position(v_p1, 'Senior Support Worker', 'Care', 'Support participants with daily living in their homes.', 'First aid',
                                          'casual', 'Parramatta', null, true, 'open');
  if v_j->>'title' <> 'Senior Support Worker' then fails := fails || '[R2c admin edit lost] '; end if;

  -- R3 tenant B's manager can't edit or delete A's position; B publishes its own
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.recruitment_save_position(v_p1, 'Hijacked', null, null, null, 'casual', null, null, false, 'open');
    fails := fails || '[R3 other tenant edited] ';
  exception when others then if sqlerrm <> 'position_not_found' then fails := fails || '[R3 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.recruitment_delete_position(v_p1);
    fails := fails || '[R3b other tenant deleted] ';
  exception when others then if sqlerrm <> 'position_not_found' then fails := fails || '[R3b unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.job_positions where tenant_id = v_a;
  if v_n <> 0 then fails := fails || '[R3c other tenant reads A positions] '; end if;
  v_pb := (public.recruitment_save_position(null, 'B Coordinator', null, 'Coordinate supports for participants of B.', null, 'full_time', null, null, true, 'open')->>'id')::uuid;

  -- R4 a worker reads only A's advertised positions (published + open; never drafts / closed), not
  --    applicants, and can't edit. Viewers likewise; portal logins see none; auditors read all live ones.
  perform set_config('request.jwt.claims', json_build_object('sub', v_viewer, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.job_positions where tenant_id = v_a;
  if v_n <> 1 then fails := fails || '[R4v viewer sees ' || v_n || ' positions, expected 1 (published, open, unexpired)] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.job_positions;
  if v_n <> 0 then fails := fails || '[R4p participant login sees ' || v_n || ' positions] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.job_positions where tenant_id = v_a;
  if v_n <> 4 then fails := fails || '[R4a auditor sees ' || v_n || ' positions, expected 4] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.job_positions where tenant_id = v_a;
  if v_n <> 1 then fails := fails || '[R4 worker sees ' || v_n || ' positions, expected 1 (published, open, unexpired)] '; end if;
  if exists (select 1 from public.job_positions where id in (v_p2, v_p3, v_p4)) then fails := fails || '[R4w worker sees a draft, closed or expired position] '; end if;
  begin
    update public.job_positions set title = 'Worker edit' where id = v_p1;
    fails := fails || '[R4b worker direct update allowed] ';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.job_positions where id = v_p1;
    fails := fails || '[R4b2 worker direct delete allowed] ';
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.job_positions where id = v_p1 and title = 'Worker edit') then fails := fails || '[R4c worker edit stuck] '; end if;
  insert into public.applicants (tenant_id, job_position_id, name) values (v_a, v_p1, 'Seeded applicant');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.applicants;
  if v_n <> 0 then fails := fails || '[R4d worker reads applicants] '; end if;
  begin
    insert into public.applicants (tenant_id, name) values (v_a, 'Worker added');
    fails := fails || '[R4e worker inserted an applicant] ';
  exception when insufficient_privilege then null; when others then if sqlstate <> '42501' then fails := fails || '[R4e unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.applicants;
  if v_n <> 1 then fails := fails || '[R4f manager sees ' || v_n || ' applicants] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.applicants where tenant_id = v_a;
  if v_n <> 0 then fails := fails || '[R4g other tenant reads applicants] '; end if;

  -- R5 public careers (anon): only published, open, unexpired positions, by organisation
  perform set_config('role', 'postgres', true); reset role;
  insert into public.job_positions (tenant_id, title, description, is_published, status, published_at)
  values (v_plat, 'Platform role', 'A role advertised by the platform organisation.', true, 'open', now()) returning id into v_pp;
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  v_j := public.public_careers(v_slug_a);
  if v_j->'org'->>'name' <> 'OD A' then fails := fails || '[R5 wrong org] '; end if;
  if jsonb_array_length(v_j->'positions') <> 1 or v_j->'positions'->0->>'id' <> v_p1::text then
    fails := fails || '[R5b listing not exactly the open published role: ' || (v_j->'positions')::text || '] ';
  end if;
  if v_j->'positions'->0 ? 'created_by' then fails := fails || '[R5c internal fields exposed] '; end if;
  v_j := public.public_careers(null);
  if not (v_j->'org'->>'is_platform')::boolean or not exists (select 1 from jsonb_array_elements(v_j->'positions') x where x->>'id' = v_pp::text) then
    fails := fails || '[R5d default listing is not the platform organisation] ';
  end if;
  if exists (select 1 from jsonb_array_elements(v_j->'positions') x where x->>'id' in (v_p1::text, v_pb::text)) then
    fails := fails || '[R5e platform listing shows other tenants'' roles] ';
  end if;
  begin
    perform public.public_careers('no-such-org-' || md5(random()::text));
    fails := fails || '[R5f unknown org listed] ';
  exception when others then if sqlerrm <> 'org_not_found' then fails := fails || '[R5f unexpected: ' || sqlerrm || '] '; end if; end;
  if public.public_career_position(v_p1) is null then fails := fails || '[R5g open role detail missing] '; end if;
  if public.public_career_position(v_p2) is not null or public.public_career_position(v_p3) is not null or public.public_career_position(v_p4) is not null then
    fails := fails || '[R5h draft / closed / expired role detail served] ';
  end if;
  begin
    select count(*) into v_n from public.job_positions;
    if v_n <> 0 then fails := fails || '[R5i anon direct-reads positions] '; end if;
  exception when insufficient_privilege then null; end;
  begin
    perform public.svc_careers_apply(v_p1, 'Anon', 'anon@example.test', null, 'hi', null, null);
    fails := fails || '[R5j anon called svc_careers_apply] ';
  exception when insufficient_privilege then null; end;
  begin
    perform public.recruitment_save_position(null, 'Anon role', null, null, null, 'casual', null, null, false, 'open');
    fails := fails || '[R5k anon saved a position] ';
  exception when insufficient_privilege then null; end;

  -- R6 an inactive organisation lists nothing
  perform set_config('role', 'postgres', true); reset role;
  update public.tenants set is_active = false where id = v_b;
  perform set_config('role', 'anon', true);
  if public.public_career_position(v_pb) is not null then fails := fails || '[R6 inactive org role served] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.tenants set is_active = true where id = v_b;

  -- R6b an organisation that switched Recruitment off advertises nothing and takes no applications
  update public.tenant_modules set is_enabled = false where tenant_id = v_b and module_id = 'recruitment';
  perform set_config('role', 'anon', true);
  if public.public_career_position(v_pb) is not null then fails := fails || '[R6b role served with Recruitment off] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  if public.svc_careers_position_tenant(v_pb) is not null then fails := fails || '[R6c apply target with Recruitment off] '; end if;
  update public.tenant_modules set is_enabled = true where tenant_id = v_b and module_id = 'recruitment';

  -- R7 applying (service role, as submit-form does): applicant lands on the position in A; A's managers notified
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  if public.svc_careers_position_tenant(v_p1) <> v_a then fails := fails || '[R7 wrong tenant for position] '; end if;
  if public.svc_careers_position_tenant(v_p3) is not null then fails := fails || '[R7b closed position has a tenant to apply to] '; end if;
  -- submit-form records the application under the position's organisation first
  insert into public.form_submissions (tenant_id, form_type, payload, status)
  values (v_a, 'job_application', jsonb_build_object('position_id', v_p1, 'name', 'Casey Applicant'), 'received');
  v_j := public.svc_careers_apply(v_p1, 'Casey Applicant', 'Casey@Example.test', '0400 000 000', 'Five years in disability support.', 'https://example.test/cv', null);
  if (v_j->>'notified')::int <> 2 then fails := fails || '[R7c managers notified: ' || coalesce(v_j->>'notified','null') || '] '; end if;
  begin
    perform public.svc_careers_apply(v_p3, 'Late Applicant', 'late@example.test', null, 'hi', null, null);
    fails := fails || '[R7d applied to a closed position] ';
  exception when others then if sqlerrm <> 'position_closed' then fails := fails || '[R7d unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.svc_careers_apply(v_p1, 'Bad Email', 'not-an-email', null, 'hi', null, null);
    fails := fails || '[R7e bad email accepted] ';
  exception when others then if sqlerrm <> 'invalid_email' then fails := fails || '[R7e unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.applicants where id = (v_j->>'applicant_id')::uuid and tenant_id = v_a and job_position_id = v_p1
                   and email = 'casey@example.test' and source = 'Careers page' and stage = 'new' and notes like '%example.test/cv%') then
    fails := fails || '[R7f applicant not recorded on the position] ';
  end if;
  select count(*) into v_n from public.notifications where user_id in (v_mgr, v_adm) and link = '/recruitment' and title like 'New application:%';
  if v_n <> 2 then fails := fails || '[R7g application notifications: ' || v_n || '] '; end if;
  select count(*) into v_n from public.notifications where user_id in (v_w1, v_w2, v_viewer, v_mgr_b) and title like 'New application:%';
  if v_n <> 0 then fails := fails || '[R7h application notified the wrong people] '; end if;

  -- R8 delete: worker refused; manager soft-deletes; applicants kept; gone from public and from workers
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  begin
    perform public.recruitment_delete_position(v_p1);
    fails := fails || '[R8 worker deleted] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[R8 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.recruitment_delete_position(v_p1);
  if (v_j->>'applicants_kept')::int <> 2 then fails := fails || '[R8b applicants_kept ' || coalesce(v_j->>'applicants_kept','null') || '] '; end if;
  begin
    perform public.recruitment_save_position(v_p1, 'Revived', null, null, null, 'casual', null, null, false, 'open');
    fails := fails || '[R8c deleted position edited] ';
  exception when others then if sqlerrm <> 'position_not_found' then fails := fails || '[R8c unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.applicants a join public.job_positions p on p.id = a.job_position_id where p.id = v_p1;
  if v_n <> 2 then fails := fails || '[R8d manager lost the applicants'' role: ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.job_positions where id = v_p1;
  if v_n <> 0 then fails := fails || '[R8e worker still sees deleted position] '; end if;
  perform set_config('role', 'anon', true);
  if public.public_career_position(v_p1) is not null then fails := fails || '[R8f deleted position still public] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: team chat — any team member to any team member, same tenant only; viewers out
  -- ============================================================================================
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'discuss', true), (v_b, 'discuss', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.chat_overview();
  if exists (select 1 from jsonb_array_elements(v_j->'people') x where x->>'user_id' in (v_viewer::text, v_aud::text, v_part::text, v_mgr_b::text, v_w_b::text)) then
    fails := fails || '[C1 people list has viewers / auditors / portal users / other tenants] ';
  end if;
  select count(*) into v_n from jsonb_array_elements(v_j->'people') x where x->>'user_id' in (v_w2::text, v_mgr::text, v_adm::text);
  if v_n <> 3 then fails := fails || '[C1b worker can''t see the whole team: ' || v_n || '] '; end if;
  perform public.chat_dm_send(v_w2, 'Can you swap Tuesday?');      -- worker → worker
  perform public.chat_dm_send(v_adm, 'Question about my roster');  -- worker → admin
  begin
    perform public.chat_dm_send(v_viewer, 'hello viewer');
    fails := fails || '[C2 DM to a viewer] ';
  exception when others then if sqlerrm <> 'person_not_found' then fails := fails || '[C2 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.chat_dm_send(v_w_b, 'hello other tenant');
    fails := fails || '[C2b DM across tenants] ';
  exception when others then if sqlerrm <> 'person_not_found' then fails := fails || '[C2b unexpected: ' || sqlerrm || '] '; end if; end;
  -- worker starts a group with chosen people; the other-tenant id and the viewer are not added
  v_j := public.chat_create_channel('od roster swap', 'Swap chat', true, array[v_w2, v_mgr, v_w_b, v_viewer]);
  if (v_j->>'added')::int <> 2 then fails := fails || '[C3 group added ' || (v_j->>'added') || ', expected 2] '; end if;
  perform public.chat_post((v_j->>'id')::uuid, 'Hi both');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.channel_members where channel_id = (v_j->>'id')::uuid;
  if v_n <> 3 then fails := fails || '[C3b group has ' || v_n || ' members] '; end if;
  perform set_config('role', 'authenticated', true);
  -- manager replies to the worker; group member reads
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if jsonb_array_length(public.chat_messages((v_j->>'id')::uuid)) <> 1 then fails := fails || '[C4 group member can''t read] '; end if;
  perform public.chat_dm_send(v_w1, 'Sure, see you then');
  -- viewer and other tenant
  perform set_config('request.jwt.claims', json_build_object('sub', v_viewer, 'role', 'authenticated')::text, true);
  begin
    perform public.chat_overview();
    fails := fails || '[C5 viewer opened chat] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[C5 unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.direct_messages;
  if v_n <> 0 then fails := fails || '[C5b viewer reads DMs] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.chat_dm_send(v_w1, 'cross-tenant');
    fails := fails || '[C6 other tenant DMed A] ';
  exception when others then if sqlerrm <> 'person_not_found' then fails := fails || '[C6 unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.channel_messages;
  if v_n <> 0 then fails := fails || '[C6b other tenant reads A messages] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- S: worker support without the Helpdesk module
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_my_tickets();
  if (v_j->>'enabled')::boolean or v_j->>'route' <> 'managers' or not (v_j->>'can_raise')::boolean or (v_j->>'support_contacts')::int <> 2 then
    fails := fails || '[S1 worker my_tickets wrong without Helpdesk: ' || (v_j - 'tickets')::text || '] ';
  end if;
  v_j := public.helpdesk_raise('Payslip missing', 'Last week''s payslip isn''t in the app.', 'pay', 'high');
  v_t := (v_j->>'id')::uuid;
  if v_j->>'routed_to' <> 'managers' or (v_j->>'notified')::int <> 2 then fails := fails || '[S2 raise result ' || v_j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t and routed_to = 'managers' and requester_kind = 'worker' and employee_id = v_e1) then
    fails := fails || '[S2b ticket not stored as routed to managers] ';
  end if;
  select count(*) into v_n from public.notifications where user_id in (v_mgr, v_adm) and link = '/support-requests?ticket=' || v_t::text;
  if v_n <> 2 then fails := fails || '[S2c admin/manager notifications: ' || v_n || '] '; end if;
  select count(*) into v_n from public.notifications where user_id in (v_w2, v_viewer, v_mgr_b) and link like '/support-requests%';
  if v_n <> 0 then fails := fails || '[S2d support notified the wrong people] '; end if;

  -- S3 who reads the inbox
  perform set_config('role', 'authenticated', true);
  foreach v_s in array array[v_w1::text, v_w2::text, v_viewer::text, v_aud::text, v_part::text] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_s, 'role', 'authenticated')::text, true);
    begin
      perform public.support_requests('active');
      fails := fails || '[S3 ' || v_s || ' read the support inbox] ';
    exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[S3 unexpected: ' || sqlerrm || '] '; end if; end;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  if exists (select 1 from jsonb_array_elements(public.support_requests('all')->'requests') x where x->>'id' = v_t::text) then
    fails := fails || '[S3b other tenant sees A''s request] ';
  end if;
  begin
    perform public.support_request_respond(v_t, 'not yours', false);
    fails := fails || '[S3c other tenant answered] ';
  exception when others then if sqlerrm <> 'ticket_not_found' then fails := fails || '[S3c unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.support_requests('active');
  if (v_j->>'helpdesk_enabled')::boolean or not exists (select 1 from jsonb_array_elements(v_j->'requests') x where x->>'id' = v_t::text and x->>'routed_to' = 'managers') then
    fails := fails || '[S3d manager can''t see the request] ';
  end if;
  begin
    perform public.helpdesk_queue('active', false);
    fails := fails || '[S3e helpdesk queue open without the module] ';
  exception when others then if sqlerrm <> 'helpdesk_not_enabled' then fails := fails || '[S3e unexpected: ' || sqlerrm || '] '; end if; end;

  -- S4 reply → worker sees it and answers → manager resolves
  v_j := public.support_request_respond(v_t, 'Payroll re-sent it — check now.', false);
  if not (v_j->>'worker_notified')::boolean then fails := fails || '[S4 worker not notified of reply] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w1, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_my_tickets();
  if not exists (select 1 from jsonb_array_elements(v_j->'tickets') x, jsonb_array_elements(x->'messages') m
                  where x->>'id' = v_t::text and m->>'body' like 'Payroll re-sent%') then
    fails := fails || '[S4b worker can''t see the reply] ';
  end if;
  perform public.helpdesk_reply(v_t, 'Got it, thanks');
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  v_j := public.support_request_respond(v_t, null, true);
  if not (v_j->>'resolved')::boolean then fails := fails || '[S4c not resolved] '; end if;
  begin
    perform public.support_request_respond(v_t, null, true);
    fails := fails || '[S4d resolved twice] ';
  exception when others then if sqlerrm <> 'already_resolved' then fails := fails || '[S4d unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.helpdesk_tickets where id = v_t and status = 'resolved' and resolved_at is not null and first_response_at is not null) then
    fails := fails || '[S4e ticket state wrong] ';
  end if;
  select count(*) into v_n from public.notifications where user_id = v_w1 and title like '%' || 'was resolved';
  if v_n <> 1 then fails := fails || '[S4f worker resolved notifications: ' || v_n || '] '; end if;
  select count(*) into v_n from public.notifications where user_id in (v_mgr, v_adm) and title like 'Reply on %' and link = '/support-requests?ticket=' || v_t::text;
  if v_n < 1 then fails := fails || '[S4g worker reply did not notify] '; end if;

  -- S5 no admin/manager to notify → refused, nothing stored
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w_c, 'role', 'authenticated')::text, true);
  if (public.helpdesk_my_tickets()->>'support_contacts')::int <> 0 then fails := fails || '[S5 support_contacts not 0] '; end if;
  begin
    perform public.helpdesk_raise('Nobody home', null, 'general', 'medium');
    fails := fails || '[S5b raised with nobody to notify] ';
  exception when others then if sqlerrm <> 'no_support_contacts' then fails := fails || '[S5b unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.helpdesk_tickets where tenant_id = v_c) then fails := fails || '[S5c ticket stored for nobody] '; end if;

  -- S6 participants still need the module
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin
    perform public.helpdesk_raise('Invoice question', null, 'billing', 'medium');
    fails := fails || '[S6 participant raised without the module] ';
  exception when others then if sqlerrm <> 'helpdesk_not_enabled' then fails := fails || '[S6 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- S7 with the module on, a worker's request goes to the desk
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_a, 'helpdesk', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w2, 'role', 'authenticated')::text, true);
  v_j := public.helpdesk_raise('Leave balance', null, 'leave', 'medium');
  if v_j->>'routed_to' <> 'helpdesk' then fails := fails || '[S7 module-on request not routed to the desk] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- V: hygiene
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and p.proname in ('_recruit_can_manage','recruitment_save_position','recruitment_delete_position','_careers_listed','public_careers',
                       'public_career_position','svc_careers_position_tenant','svc_careers_apply','_support_contacts','_support_staff_tenant',
                       'support_requests','support_request_respond','helpdesk_raise','helpdesk_reply','helpdesk_my_tickets','_chat_is_team','_job_position_staff_reader')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_s is not null then fails := fails || '[V1 search_path not pinned: ' || v_s || '] '; end if;
  select string_agg(p.proname, ', ') into v_s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('recruitment_save_position','recruitment_delete_position','svc_careers_apply','support_request_respond','helpdesk_raise','helpdesk_reply');
  if v_s is not null then fails := fails || '[V2 writers not VOLATILE: ' || v_s || '] '; end if;
  if has_function_privilege('anon', 'public.recruitment_save_position(uuid, text, text, text, text, text, text, date, boolean, text)', 'execute')
     or has_function_privilege('anon', 'public.support_requests(text)', 'execute')
     or has_function_privilege('authenticated', 'public.svc_careers_apply(uuid, text, text, text, text, text, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.svc_careers_position_tenant(uuid)', 'execute') then
    fails := fails || '[V3 grants too wide] ';
  end if;
  if not has_function_privilege('anon', 'public.public_careers(text)', 'execute') or not has_function_privilege('anon', 'public.public_career_position(uuid)', 'execute') then
    fails := fails || '[V4 anon cannot read the public careers RPCs] ';
  end if;

  if fails <> '' then raise exception 'FAIL owner_decisions: %', fails; end if;
  raise notice 'PASS owner_decisions_regression';
end $$;

rollback;
