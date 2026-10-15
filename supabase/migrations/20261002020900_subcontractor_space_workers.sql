-- BR-1 space rework, step 2: a space's workers (invitations) and the worker phone app.
--
-- Invitations: _provision_entity_worker gains a space branch — the worker becomes a PRTCAS-held employee with
-- employees.subcontractor_entity_id (and provider_id), the login stays tenant-less with the portal-only 'provider'
-- role, and membership role 'provider_worker'. invite-entity-worker and worker-mobile-issue-invite accept a space
-- owner/admin (edge-function changes in the same commit).
--
-- Worker phone app: the PIN/session app already works per employee (sessions carry the PRTCAS tenant and the
-- employee), so today / roster / shift / check-in / complete / notes / profile / alerts work unchanged for a space
-- worker. What would reach PRTCAS-wide or PRTCAS-payroll surfaces is refused for space workers: team chat, the
-- knowledge base, leave / expense / timesheet / super / profile-change requests and PRTCAS pay views. Their pay
-- is the subcontractor's own; manager messages are routed to the subcontractor in step 5.
CREATE OR REPLACE FUNCTION public._provision_entity_worker(_entity_id uuid, _user_id uuid, _full_name text, _email text, _worker_role text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_ent public.business_entities; v_ws uuid; v_kind text; v_role text; v_emp uuid; v_dept text;
BEGIN
  SELECT * INTO v_ent FROM public.business_entities WHERE id=_entity_id;
  IF v_ent.id IS NULL THEN RAISE EXCEPTION 'entity_not_found'; END IF;
  v_ws := v_ent.own_tenant_id;
  -- BR-1 space (owner decision 2): no own tenant. The worker is a PRTCAS-held employee partitioned to this
  -- subcontractor; their login stays tenant-less (no PRTCAS membership) with the portal-only 'provider' role,
  -- and they work through the worker phone app.
  IF v_ws IS NULL AND v_ent.entity_type = 'provider' AND v_ent.space_activated_at IS NOT NULL AND v_ent.exited_at IS NULL THEN
    IF v_ent.provider_id IS NULL THEN RAISE EXCEPTION 'provider_not_linked'; END IF;
    SELECT id INTO v_emp FROM public.employees
     WHERE tenant_id = v_ent.tenant_id AND subcontractor_entity_id = _entity_id AND lower(email) = lower(_email) AND deleted_at IS NULL LIMIT 1;
    IF v_emp IS NOT NULL THEN
      UPDATE public.employees SET provider_id = v_ent.provider_id, user_id = _user_id, is_active = true, updated_at = now() WHERE id = v_emp;
    ELSE
      INSERT INTO public.employees (tenant_id, provider_id, user_id, full_name, email, department, is_active, subcontractor_entity_id)
      VALUES (v_ent.tenant_id, v_ent.provider_id, _user_id, COALESCE(NULLIF(_full_name,''), _email), _email, 'Support worker', true, _entity_id);
    END IF;
    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'provider') ON CONFLICT (user_id, role) DO NOTHING;
    INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
    VALUES (_entity_id, _user_id, 'provider_worker', true)
    ON CONFLICT (entity_id, user_id) DO UPDATE SET active = true, role = EXCLUDED.role;
    IF _full_name IS NOT NULL AND _full_name <> '' THEN
      UPDATE public.profiles SET full_name = _full_name, updated_at = now() WHERE id = _user_id;
    END IF;
    RETURN 'space_worker';
  END IF;
  IF v_ws IS NULL THEN RAISE EXCEPTION 'workspace_not_ready'; END IF;

  IF v_ent.entity_type = 'provider' THEN
    IF v_ent.provider_id IS NULL THEN RAISE EXCEPTION 'provider_not_linked'; END IF;
    v_kind := 'employee';
    SELECT id INTO v_emp FROM public.employees WHERE tenant_id=v_ws AND lower(email)=lower(_email) AND deleted_at IS NULL LIMIT 1;
    IF v_emp IS NOT NULL THEN
      UPDATE public.employees SET provider_id=v_ent.provider_id, user_id=_user_id, is_active=true, updated_at=now() WHERE id=v_emp;
    ELSE
      INSERT INTO public.employees (tenant_id, provider_id, user_id, full_name, email, department, is_active)
      VALUES (v_ws, v_ent.provider_id, _user_id, COALESCE(NULLIF(_full_name,''),_email), _email, 'Support worker', true);
    END IF;
    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee') ON CONFLICT (user_id, role) DO NOTHING;
    UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;
    INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
    VALUES (_entity_id, _user_id, 'provider_worker', true)
    ON CONFLICT (entity_id, user_id) DO UPDATE SET active=true, role=EXCLUDED.role;
  ELSE
    v_kind := 'member';
    v_role := COALESCE(NULLIF(_worker_role,''), CASE WHEN v_ent.entity_type='plan_management' THEN 'pm_worker' ELSE 'sc_worker' END);
    v_dept := CASE WHEN v_ent.entity_type='plan_management' THEN 'Plan management' ELSE 'Support coordination' END;
    INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
    VALUES (_entity_id, _user_id, v_role, true)
    ON CONFLICT (entity_id, user_id) DO UPDATE SET active=true, role=EXCLUDED.role;
    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'partner') ON CONFLICT (user_id, role) DO NOTHING;
    SELECT id INTO v_emp FROM public.employees WHERE tenant_id=v_ws AND lower(email)=lower(_email) AND deleted_at IS NULL LIMIT 1;
    IF v_emp IS NOT NULL THEN
      UPDATE public.employees SET user_id=_user_id, is_active=true, updated_at=now() WHERE id=v_emp;
    ELSE
      INSERT INTO public.employees (tenant_id, user_id, full_name, email, department, is_active)
      VALUES (v_ws, _user_id, COALESCE(NULLIF(_full_name,''),_email), _email, v_dept, true);
    END IF;
    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee') ON CONFLICT (user_id, role) DO NOTHING;
    UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;
  END IF;

  IF _full_name IS NOT NULL AND _full_name <> '' THEN
    UPDATE public.profiles SET full_name=_full_name, updated_at=now() WHERE id=_user_id;
  END IF;
  RETURN v_kind;
END; $$;

revoke all on function public._provision_entity_worker(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public._provision_entity_worker(uuid, uuid, text, text, text) to service_role;

-- The space owner hands a worker's NDIS Worker Screening check to PRTCAS, which records the verification
-- (record_screening_verification stays PRTCAS-staff only: screening is umbrella compliance).
create or replace function public.sub_submit_worker_screening(_employee_id uuid, _check_number text, _expiry date)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); w public.employees; v_name text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into w from public.employees where id = _employee_id and subcontractor_entity_id = v_entity and deleted_at is null;
  if v_entity is null or w.id is null then raise exception 'not_authorised'; end if;
  if coalesce(btrim(_check_number), '') = '' or _expiry is null then raise exception 'check_number_and_expiry_required'; end if;
  select coalesce(trading_name, legal_name) into v_name from public.business_entities where id = v_entity;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (w.tenant_id, v_uid, 'sub_worker_screening_submitted', 'employees', w.id,
          jsonb_build_object('entity_id', v_entity, 'check_number', btrim(_check_number), 'expiry', _expiry));
  perform public._notify_tenant_managers(w.tenant_id, 'Worker screening to verify',
    coalesce(v_name, 'A subcontractor') || ' submitted NDIS Worker Screening check ' || btrim(_check_number) || ' (expires '
      || to_char(_expiry, 'DD Mon YYYY') || ') for ' || w.full_name || '. Verify it in the NDISWSD and record it.', 'info', '/hr');
end; $$;
revoke all on function public.sub_submit_worker_screening(uuid, text, date) from public, anon;
grant execute on function public.sub_submit_worker_screening(uuid, text, date) to authenticated;

-- ── worker phone app guard ───────────────────────────────────────────────────────────────────────
create or replace function public._worker_mobile_space_guard(_session_token text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid;
begin
  select s.employee_id into v_emp from public.worker_mobile_validate_session(_session_token) s limit 1;
  if v_emp is null then return; end if;   -- the wrapped function raises its usual session error
  if exists (select 1 from public.employees e where e.id = v_emp and e.subcontractor_entity_id is not null) then
    raise exception 'not_available_in_subcontractor_space' using
      hint = 'This part of the app is for PRTCAS staff. As a subcontractor''s worker, ask your employer.';
  end if;
end; $$;
revoke all on function public._worker_mobile_space_guard(text) from public, anon, authenticated;

-- Wrap each PRTCAS-wide / PRTCAS-payroll worker-app function: the original moves to <name>__pre_br1 (no client
-- grants) and a same-signature wrapper runs the guard first, then calls it. Grants are carried over exactly.
do $$
declare r record; v_base text; v_args text; v_call text; v_body text; v_anon boolean; v_auth boolean; v_srv boolean; i int;
begin
  for r in
    select p.oid, p.proname, p.pronargs, p.proretset,
           pg_get_function_arguments(p.oid) as args, pg_get_function_identity_arguments(p.oid) as ident,
           pg_get_function_result(p.oid) as res
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = any (array[
         'worker_mobile_chat_dm_mark_read', 'worker_mobile_chat_dm_send', 'worker_mobile_chat_dm_thread', 'worker_mobile_chat_join',
         'worker_mobile_chat_mark_read', 'worker_mobile_chat_messages', 'worker_mobile_chat_overview', 'worker_mobile_chat_post',
         'worker_mobile_kb_library', 'worker_mobile_kb_acknowledge',
         'worker_mobile_add_expense', 'worker_mobile_add_manual_timesheet', 'worker_mobile_request_leave', 'worker_mobile_set_voluntary_super',
         'worker_mobile_request_profile_change', 'worker_mobile_get_leave', 'worker_mobile_get_leave_basis', 'worker_mobile_get_expenses',
         'worker_mobile_get_payslips', 'worker_mobile_get_payslip_detail', 'worker_mobile_get_payment_summaries',
         'worker_mobile_get_pay_context', 'worker_mobile_get_pay_settings'])
       and (p.proargnames)[1] = '_session_token'
  loop
    v_base := r.proname || '__pre_br1';
    if exists (select 1 from pg_proc p2 join pg_namespace n2 on n2.oid = p2.pronamespace where n2.nspname = 'public' and p2.proname = v_base) then
      continue;
    end if;
    v_anon := has_function_privilege('anon', r.oid, 'execute');
    v_auth := has_function_privilege('authenticated', r.oid, 'execute');
    v_srv  := has_function_privilege('service_role', r.oid, 'execute');
    execute format('alter function public.%I(%s) rename to %I', r.proname, r.ident, v_base);
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', v_base, r.ident);
    v_call := '';
    for i in 1..r.pronargs loop v_call := v_call || case when i > 1 then ', ' else '' end || '$' || i; end loop;
    v_call := format('public.%I(%s)', v_base, v_call);
    v_body := 'select public._worker_mobile_space_guard($1); '
           || case when r.proretset then 'select * from ' || v_call when r.res = 'void' then 'select ' || v_call else 'select ' || v_call end || ';';
    execute format('create function public.%I(%s) returns %s language sql volatile security definer set search_path to public, pg_catalog as %L',
                   r.proname, r.args, r.res, v_body);
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', r.proname, r.ident);
    if v_anon then execute format('grant execute on function public.%I(%s) to anon', r.proname, r.ident); end if;
    if v_auth then execute format('grant execute on function public.%I(%s) to authenticated', r.proname, r.ident); end if;
    if v_srv  then execute format('grant execute on function public.%I(%s) to service_role', r.proname, r.ident); end if;
    execute format('comment on function public.%I(%s) is %L', r.proname, r.ident,
                   'BR-1: refuses PRTCAS subcontractor-space workers (_worker_mobile_space_guard), then calls ' || v_base || '.');
  end loop;
end $$;
