-- Incident closure (20261224095800_incident_closure_checks, board task SEC2 fix F4). Runs in CI against a database
-- built from migrations; everything is rolled back.
--
-- Pins:
--   I1  open to closed directly is checked like resolving: unassigned, short notes, awaiting triage and an outstanding
--       regulator notification each refuse it
--   I2  resolved to closed is checked again (a notification raised after resolving blocks the close; so do notes
--       cleared after resolving)
--   I3  inserting an incident as resolved or closed is checked too, for a signed-in user; an owner-run insert (an
--       import or server job, no signed-in user) is not
--   I4  only staff can close: the reporting or assigned worker cannot, even with everything in order
--   I5  a complete incident can be resolved and then closed by staff; editing a closed incident's notes is not
--       re-checked
--   I6  hygiene: the triggers are in place; the new functions are not callable by clients
--   I7  the outstanding-notification check sees a notification raised by the same write (made reportable and closed
--       in one update, or inserted closed and reportable) and one a worker cannot read (a worker resolving)

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_w uuid; v_e uuid; v_em uuid; v_p uuid;
  i1 uuid; i2 uuid; i3 uuid; i4 uuid; v_n uuid;
  c_notes constant text := 'Followed up with the family and the support plan was updated.';
  r record; v_err text;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('ICL', 'icl-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  v_mgr := gen_random_uuid(); v_w := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'icl-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_w]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'ICL Manager'), (v_w, v_t, 'ICL Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_w, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_w, 'ICL Worker', true) returning id into v_e;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_mgr, 'ICL Manager', true) returning id into v_em;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'ICL Pat', 'ndis') returning id into v_p;

  -- a minor incident (not reportable), raised by the worker
  insert into public.incidents (tenant_id, client_id, employee_id, description, severity, status, triage_status)
  values (v_t, v_p, v_e, 'Pat tripped on the step, no injury.', 'low', 'open', 'triaged') returning id into i1;

  -- ---- I1 open to closed is checked ----------------------------------------------------------------------------
  for r in
    select * from (values
      ('unassigned', 'update public.incidents set status = ''closed'', resolution_notes = $2 where id = $1', 'Incident must be assigned before resolving'),
      ('short notes', 'update public.incidents set status = ''closed'', assigned_to = $3, resolution_notes = ''done'' where id = $1', 'Resolution notes must be at least 20 characters'),
      ('awaiting triage', 'update public.incidents set status = ''closed'', assigned_to = $3, resolution_notes = $2, triage_status = ''needs_triage'' where id = $1', 'This incident is awaiting triage')
    ) as t(what, stmt, expect)
  loop
    v_err := null;
    begin execute r.stmt using i1, c_notes, v_em; exception when others then v_err := sqlerrm; end;
    if v_err is null or v_err not like r.expect || '%' then
      fails := fails || coalesce('[I1 closed while ' || r.what || ': ' || coalesce(v_err, 'accepted') || '] ', '[I1 failure (message had a NULL part)]');
    end if;
  end loop;
  insert into public.regulatory_notifications (tenant_id, incident_id, client_id, regulator, program, priority, status, due_at)
  values (v_t, i1, v_p, 'ndis_commission', 'ndis', 1, 'pending', now() + interval '1 day') returning id into v_n;
  v_err := null;
  begin
    update public.incidents set status = 'closed', assigned_to = v_em, resolution_notes = c_notes where id = i1;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or v_err not like 'A regulator notification for this incident is still outstanding%' then
    fails := fails || coalesce('[I1d closed with a notification outstanding: ' || coalesce(v_err, 'accepted') || '] ', '[I1d failure (message had a NULL part)]');
  end if;
  update public.regulatory_notifications set status = 'withdrawn' where id = v_n;

  -- ---- I4 a worker cannot close, even when everything is in order --------------------------------------------
  update public.incidents set assigned_to = v_em, resolution_notes = c_notes where id = i1;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_err := null;
  begin update public.incidents set status = 'closed' where id = i1; exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  if (select status from public.incidents where id = i1) = 'closed' then
    fails := fails || coalesce('[I4 the worker closed the incident] ', '[I4 failure (message had a NULL part)]');
  end if;

  -- ---- I5 staff resolve, then close; later edits are not re-checked --------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.incidents set status = 'resolved' where id = i1;
  -- ---- I2 a notification raised after resolving blocks the close ------------------------------------------------
  perform set_config('role', 'postgres', true); reset role;
  insert into public.regulatory_notifications (tenant_id, incident_id, client_id, regulator, program, priority, status, due_at)
  values (v_t, i1, v_p, 'ndis_commission', 'ndis', 2, 'pending', now() + interval '5 days') returning id into v_n;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin update public.incidents set status = 'closed' where id = i1; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like 'A regulator notification for this incident is still outstanding%' then
    fails := fails || coalesce('[I2 resolved to closed with a new notification outstanding: ' || coalesce(v_err, 'accepted') || '] ', '[I2 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.regulatory_notifications set status = 'withdrawn' where id = v_n;
  update public.incidents set resolution_notes = 'done' where id = i1;   -- an edit of a resolved incident (allowed)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin update public.incidents set status = 'closed' where id = i1; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like 'Resolution notes must be at least 20 characters%' then
    fails := fails || coalesce('[I2b closed after its notes were cleared: ' || coalesce(v_err, 'accepted') || '] ', '[I2b failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.incidents set resolution_notes = c_notes where id = i1;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.incidents set status = 'closed' where id = i1;
  perform set_config('role', 'postgres', true); reset role;
  -- a closed incident's notes can still be edited, even if something is now outstanding again
  insert into public.regulatory_notifications (tenant_id, incident_id, client_id, regulator, program, priority, status, due_at)
  values (v_t, i1, v_p, 'ndis_commission', 'ndis', 2, 'pending', now() + interval '5 days');
  update public.incidents set investigation_notes = 'Reviewed at the team meeting.' where id = i1;
  if (select status from public.incidents where id = i1) is distinct from 'closed' then
    fails := fails || coalesce('[I5 the complete incident did not end closed] ', '[I5 failure (message had a NULL part)]');
  end if;

  -- ---- I3 inserting as resolved or closed is checked -------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  for r in select * from (values ('resolved'), ('closed')) as t(st) loop
    v_err := null;
    begin
      insert into public.incidents (tenant_id, client_id, description, severity, status, triage_status)
      values (v_t, v_p, 'Inserted already finished.', 'low', r.st, 'triaged');
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null then fails := fails || coalesce('[I3 an unassigned incident was inserted as ' || r.st || '] ', '[I3 failure (message had a NULL part)]'); end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    insert into public.incidents (tenant_id, client_id, employee_id, description, severity, status, triage_status, assigned_to, resolution_notes)
    values (v_t, v_p, v_e, 'Inserted closed by the worker.', 'low', 'closed', 'triaged', v_em, c_notes);
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is null or v_err not like 'Only a manager or admin can close an incident%' then
    fails := fails || coalesce('[I3b a worker inserted a closed incident: ' || coalesce(v_err, 'accepted') || '] ', '[I3b failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);
  v_err := null;
  begin
    insert into public.incidents (tenant_id, client_id, description, severity, status, triage_status)
    values (v_t, v_p, 'Imported, already closed.', 'low', 'closed', 'triaged');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is not null then fails := fails || coalesce('[I3c an owner-run insert of a closed incident was refused: ' || v_err || '] ', '[I3c failure (message had a NULL part)]'); end if;

  -- ---- I7 the notification check sees what the caller or the write itself cannot ---------------------------------
  insert into public.incidents (tenant_id, client_id, employee_id, description, severity, status, triage_status, assigned_to, resolution_notes)
  values (v_t, v_p, v_e, 'Pat was upset at dinner and settled after a walk.', 'low', 'open', 'triaged', v_em, c_notes) returning id into i3;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    update public.incidents set severity = 'critical', program = 'ndis', triage_status = 'routed', status = 'closed' where id = i3;
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is null or v_err not like 'A regulator notification for this incident is still outstanding%' then
    fails := fails || coalesce('[I7a made reportable and closed in one update: ' || coalesce(v_err, 'accepted') || '] ', '[I7a failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    insert into public.incidents (tenant_id, client_id, employee_id, description, severity, program, status, triage_status, assigned_to, resolution_notes)
    values (v_t, v_p, v_e, 'Pat was hurt in a fall and taken to hospital.', 'critical', 'ndis', 'closed', 'routed', v_em, c_notes);
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is null or v_err not like 'A regulator notification for this incident is still outstanding%' then
    fails := fails || coalesce('[I7c inserted closed and reportable: ' || coalesce(v_err, 'accepted') || '] ', '[I7c failure (message had a NULL part)]');
  end if;
  insert into public.incidents (tenant_id, client_id, employee_id, description, severity, status, triage_status, assigned_to, resolution_notes)
  values (v_t, v_p, v_e, 'Pat had a small cut from the kitchen drawer.', 'low', 'open', 'triaged', v_em, c_notes) returning id into i4;
  insert into public.regulatory_notifications (tenant_id, incident_id, client_id, regulator, program, priority, status, due_at)
  values (v_t, i4, v_p, 'ndis_commission', 'ndis', 2, 'pending', now() + interval '5 days');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  v_err := null;
  begin update public.incidents set status = 'resolved' where id = i4; exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is null or v_err not like 'A regulator notification for this incident is still outstanding%' then
    fails := fails || coalesce('[I7b a worker resolved with a notification outstanding: ' || coalesce(v_err, 'accepted') || '] ', '[I7b failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);

  -- ---- I6 hygiene ------------------------------------------------------------------------------------------------
  if (select count(*) from pg_trigger t where t.tgrelid = 'public.incidents'::regclass and not t.tgisinternal and t.tgenabled <> 'D'
        and t.tgname in ('trg_validate_incident_resolution', 'trg_validate_incident_resolution_insert',
                         'trg_incident_close_staff_only', 'trg_incident_close_staff_only_insert',
                         'trg_incident_resolution_notice_check', 'trg_incident_resolution_notice_check_insert')) <> 6
     or (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
          where t.tgrelid = 'public.incidents'::regclass and not t.tgisinternal
            and t.tgname in ('trg_incident_regulatory_notification', 'trg_incident_resolution_notice_check',
                             'trg_incident_resolution_notice_check_insert'))
        is distinct from 'trg_incident_regulatory_notification,trg_incident_resolution_notice_check,trg_incident_resolution_notice_check_insert' then
    fails := fails || coalesce('[I6a a closure trigger is missing or disabled] ', '[I6a failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.tg_incident_close_staff_only()', 'execute')
     or has_function_privilege('anon', 'public.tg_incident_close_staff_only()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_incident_resolution_notice_check()', 'execute')
     or has_function_privilege('anon', 'public.tg_incident_resolution_notice_check()', 'execute') then
    fails := fails || coalesce('[I6b the staff-only function is callable by clients] ', '[I6b failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'incident_closure_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'incident_closure_regression PASS';
end $$;

rollback;
