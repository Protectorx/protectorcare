-- Restrictive practice authorisation needs a completed approval (20261224100100_restrictive_practice_needs_approval,
-- board task SEC2 fix F5). Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins (every refusal is checked by its message):
--   R1  a manager cannot set a practice 'authorised' with no approval, nor insert one as authorised (even when an
--       approved approval exists for the id)
--   R2  not enough: a pending approval (also one with its first of two steps approved), one marked approved with a
--       step not approved or a step closed by close_approval_for_entity, a rejected one, another
--       practice's, another organisation's, an approval of
--       another kind of record, one set to approved by close_approval_for_entity (no workflow step), or an older
--       approval once a newer one was started and rejected
--   R3  the practice's latest approval, approved through the workflow steps, authorises it; other status changes and
--       other edits of an authorised practice are unaffected
--   R3b an owner-run call (an import or server job, no signed-in user) is not limited
--   R3c once out of draft, its participant, practice type and description cannot change
--   R3d an approval authorises a practice once (set back to pending, it needs a new one); one started before the
--       practice's content last changed does not count; the kept columns cannot be written
--   R4  hygiene: the triggers are in place; the function is not callable by clients

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_tb uuid; v_mgr uuid; v_p uuid; v_p2 uuid; v_wf uuid; v_wfb uuid; v_wf2 uuid;
  rp1 uuid; rp2 uuid; ai1 uuid;
  c_step constant jsonb := '[{"event": "approve", "step": 0}]'::jsonb;
  c_entity constant jsonb := '[{"event": "approved", "via": "entity_action"}]'::jsonb;
  c_refused constant text := 'A restrictive practice can only be authorised through its approval%';
  r record; v_err text;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('RPA', 'rpa-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('RPA Other', 'rpo-' || substr(md5(random()::text), 1, 8)) returning id into v_tb;
  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'rpa-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'RPA Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'RPA Pat', 'ndis') returning id into v_p;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'RPA Sam', 'ndis') returning id into v_p2;
  insert into public.approval_workflows (tenant_id, entity_type, name) values (v_t, 'restrictive_practice', 'RP authorisation') returning id into v_wf;
  insert into public.approval_workflows (tenant_id, entity_type, name) values (v_tb, 'restrictive_practice', 'RP authorisation') returning id into v_wfb;
  insert into public.approval_workflows (tenant_id, entity_type, name, steps)
  values (v_t, 'restrictive_practice', 'RP authorisation, two steps', '[{"approver_role": "manager"}, {"approver_role": "company_admin"}]'::jsonb)
  returning id into v_wf2;
  insert into public.restrictive_practice_authorisations (tenant_id, client_id, practice_type, description, status, created_by)
  values (v_t, v_p, 'physical', 'Hold to prevent injury during a seizure.', 'pending', v_mgr) returning id into rp1;
  insert into public.restrictive_practice_authorisations (tenant_id, client_id, practice_type, description, status, created_by)
  values (v_t, v_p, 'environmental', 'Locked kitchen cupboard.', 'pending', v_mgr) returning id into rp2;
  -- (the practices were recorded a day ago, before any approval below; the trigger keeps content_changed_at, so it is
  -- back-dated with triggers off)
  perform set_config('session_replication_role', 'replica', true);
  update public.restrictive_practice_authorisations set content_changed_at = now() - interval '1 day', created_at = now() - interval '1 day'
   where id in (rp1, rp2);
  perform set_config('session_replication_role', 'origin', true);

  -- ---- R3c (pending) a practice submitted for authorisation keeps what was submitted ----------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin update public.restrictive_practice_authorisations set description = 'Locked cupboards.' where id = rp2; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like 'A restrictive practice submitted for authorisation cannot change%' then
    fails := fails || coalesce('[R3c a pending practice''s description changed: ' || coalesce(v_err, 'accepted') || '] ', '[R3c failure (message had a NULL part)]');
  end if;

  -- ---- R1 / R2 not without the practice's latest approval, approved through its steps ---------------------------
  -- each case: the approval instances present (tenant, workflow, record type, record, status, history, minutes ago);
  -- the manager then tries to authorise rp1
  for r in
    select * from (values
      ('no approval at all', '[]'::jsonb),
      ('a pending approval', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp1, 's', 'pending', 'h', '[]'::jsonb, 'age', 1))),
      ('a two-step approval with only its first step approved', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp1, 's', 'pending', 'h', c_step, 'age', 1))),
      ('approved with one of its two steps', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf2, 'type', 'restrictive_practice', 'e', rp1, 's', 'approved', 'h', c_step, 'age', 1))),
      ('approved, its second step closed with no check', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf2, 'type', 'restrictive_practice', 'e', rp1, 's', 'approved',
          'h', '[{"event": "approve", "step": 0}, {"event": "approved", "via": "entity_action"}]'::jsonb, 'age', 1))),
      ('an approval with no steps on record, closed with no check', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp1, 's', 'approved',
          'h', '[{"event": "approve", "step": 0}, {"event": "approved", "via": "entity_action"}]'::jsonb, 'age', 1))),
      ('a rejected approval', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp1, 's', 'rejected', 'h', '[{"event": "reject", "step": 0}]'::jsonb, 'age', 1))),
      ('another practice''s approval', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp2, 's', 'approved', 'h', c_step, 'age', 1))),
      ('an approval in another organisation', jsonb_build_array(jsonb_build_object('t', v_tb, 'wf', v_wfb, 'type', 'restrictive_practice', 'e', rp1, 's', 'approved', 'h', c_step, 'age', 1))),
      ('an approval of another kind of record', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'expense', 'e', rp1, 's', 'approved', 'h', c_step, 'age', 1))),
      ('an approval closed with no workflow step', jsonb_build_array(jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp1, 's', 'approved', 'h', c_entity, 'age', 1))),
      ('an older approval, a newer one rejected', jsonb_build_array(
          jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp1, 's', 'approved', 'h', c_step, 'age', 10),
          jsonb_build_object('t', v_t, 'wf', v_wf, 'type', 'restrictive_practice', 'e', rp1, 's', 'rejected', 'h', '[{"event": "reject", "step": 0}]'::jsonb, 'age', 1)))
    ) as t(what, instances)
  loop
    perform set_config('role', 'postgres', true); reset role;
    delete from public.approval_instances where entity_id in (rp1, rp2);
    insert into public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, status, current_step, history, created_at)
    select (i->>'t')::uuid, (i->>'wf')::uuid, i->>'type', (i->>'e')::uuid, i->>'s', 0, i->'h', now() - make_interval(mins => (i->>'age')::int)
      from jsonb_array_elements(r.instances) i;
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    v_err := null;
    begin
      update public.restrictive_practice_authorisations set status = 'authorised' where id = rp1;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or v_err not like c_refused then
      fails := fails || coalesce('[R1/R2 authorised with ' || r.what || ': ' || coalesce(v_err, 'accepted') || '] ', '[R1/R2 failure (message had a NULL part)]');
    end if;
  end loop;
  -- inserted as authorised: refused even with an approved approval already recorded for the id it would take
  perform set_config('role', 'postgres', true); reset role;
  delete from public.approval_instances where entity_id in (rp1, rp2);
  declare v_new uuid := gen_random_uuid();
  begin
    insert into public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, status, current_step, history)
    values (v_t, v_wf, 'restrictive_practice', v_new, 'approved', 1, c_step);
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    v_err := null;
    begin
      insert into public.restrictive_practice_authorisations (id, tenant_id, client_id, practice_type, description, status, created_by)
      values (v_new, v_t, v_p, 'chemical', 'PRN sedation.', 'authorised', v_mgr);
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or v_err not like c_refused then
      fails := fails || coalesce('[R1b a practice was inserted as authorised: ' || coalesce(v_err, 'accepted') || '] ', '[R1b failure (message had a NULL part)]');
    end if;
  end;

  -- ---- R3 the latest approval, approved through its steps, authorises it; other changes are unaffected ----------
  perform set_config('role', 'postgres', true); reset role;
  delete from public.approval_instances where entity_id in (rp1, rp2);
  insert into public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, status, current_step, history, created_at)
  values (v_t, v_wf, 'restrictive_practice', rp1, 'rejected', 0, '[{"event": "reject", "step": 0}]'::jsonb, now() - interval '2 hours'),
         (v_t, v_wf, 'restrictive_practice', rp1, 'approved', 1, c_step, now() - interval '1 hour');
  select id into ai1 from public.approval_instances where entity_id = rp1 and status = 'approved';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    update public.restrictive_practice_authorisations set status = 'authorised' where id = rp1;
    update public.restrictive_practice_authorisations set review_date = current_date + 90, bsp_reference = 'BSP-7' where id = rp1;  -- other edits
    update public.restrictive_practice_authorisations set status = 'rejected' where id = rp2;                -- other status changes
    update public.restrictive_practice_authorisations set status = 'draft' where id = rp2;
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is not null
     or (select status from public.restrictive_practice_authorisations where id = rp1) is distinct from 'authorised'
     or (select status from public.restrictive_practice_authorisations where id = rp2) is distinct from 'draft'
     or (select approval_started_at from public.restrictive_practice_authorisations where id = rp1)
        is distinct from (select created_at from public.approval_instances where id = ai1) then
    fails := fails || coalesce('[R3 the approved practice or the other changes did not go through: ' || coalesce(v_err, 'not applied') || '] ', '[R3 failure (message had a NULL part)]');
  end if;

  -- ---- R3c while authorised, what was approved cannot change ----------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  for r in
    select * from (values
      ('participant', 'update public.restrictive_practice_authorisations set client_id = $2 where id = $1'),
      ('practice type', 'update public.restrictive_practice_authorisations set practice_type = ''seclusion'' where id = $1'),
      ('description', 'update public.restrictive_practice_authorisations set description = ''Hold at any time.'' where id = $1'),
      ('participant, while moving it back to pending', 'update public.restrictive_practice_authorisations set client_id = $2, status = ''pending'' where id = $1')
    ) as t(what, stmt)
  loop
    v_err := null;
    begin execute r.stmt using rp1, v_p2; exception when others then v_err := sqlerrm; end;
    if v_err is null or v_err not like 'A restrictive practice submitted for authorisation cannot change%' then
      fails := fails || coalesce('[R3c the ' || r.what || ' of an authorised practice changed: ' || coalesce(v_err, 'accepted') || '] ', '[R3c failure (message had a NULL part)]');
    end if;
  end loop;
  -- ---- R3d an approval authorises once; one older than the content does not count; kept columns -------------------
  v_err := null;
  begin
    update public.restrictive_practice_authorisations set approval_started_at = now() + interval '1 year',
           content_changed_at = now() - interval '10 years' where id = rp1;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is not null or (select (approval_started_at, content_changed_at) from public.restrictive_practice_authorisations where id = rp1)
     is distinct from ((select created_at from public.approval_instances where id = ai1), now() - interval '1 day') then
    fails := fails || coalesce('[R3d the kept columns were written: ' || coalesce(v_err, 'changed') || '] ', '[R3d failure (message had a NULL part)]');
  end if;
  update public.restrictive_practice_authorisations set status = 'pending' where id = rp1;
  v_err := null;
  begin update public.restrictive_practice_authorisations set status = 'authorised' where id = rp1; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like c_refused then
    fails := fails || coalesce('[R3d re-authorised with the approval already used: ' || coalesce(v_err, 'accepted') || '] ', '[R3d failure (message had a NULL part)]');
  end if;
  update public.restrictive_practice_authorisations set status = 'draft' where id = rp1;
  update public.restrictive_practice_authorisations set description = 'Hold to prevent injury during a seizure, at most two minutes.' where id = rp1;
  update public.restrictive_practice_authorisations set status = 'pending' where id = rp1;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, status, current_step, history, created_at)
  values (v_t, v_wf, 'restrictive_practice', rp1, 'approved', 1, c_step, now() - interval '1 minute');
  perform set_config('role', 'authenticated', true);
  v_err := null;
  begin update public.restrictive_practice_authorisations set status = 'authorised' where id = rp1; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like c_refused then
    fails := fails || coalesce('[R3d authorised by an approval started before its description changed: ' || coalesce(v_err, 'accepted') || '] ', '[R3d failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ---- R3b owner-run calls are not limited ----------------------------------------------------------------------
  delete from public.approval_instances where entity_id in (rp1, rp2);
  v_err := null;
  begin
    insert into public.restrictive_practice_authorisations (tenant_id, client_id, practice_type, description, status)
    values (v_t, v_p, 'mechanical', 'Imported, authorised before this system.', 'authorised');
    update public.restrictive_practice_authorisations set status = 'authorised' where id = rp2;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is not null or (select status from public.restrictive_practice_authorisations where id = rp2) is distinct from 'authorised' then
    fails := fails || coalesce('[R3b an owner-run authorisation was refused: ' || coalesce(v_err, 'not applied') || '] ', '[R3b failure (message had a NULL part)]');
  end if;

  -- ---- R4 hygiene --------------------------------------------------------------------------------------------
  if (select count(*) from pg_trigger t where t.tgrelid = 'public.restrictive_practice_authorisations'::regclass
        and not t.tgisinternal and t.tgenabled <> 'D'
        and t.tgname in ('trg_rpa_authorised_needs_approval', 'trg_rpa_authorised_needs_approval_insert')) <> 2 then
    fails := fails || coalesce('[R4a a trigger is missing or disabled] ', '[R4a failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.tg_rpa_authorised_needs_approval()', 'execute')
     or has_function_privilege('anon', 'public.tg_rpa_authorised_needs_approval()', 'execute') then
    fails := fails || coalesce('[R4b the function is callable by clients] ', '[R4b failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'restrictive_practice_approval_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'restrictive_practice_approval_regression PASS';
end $$;

rollback;
