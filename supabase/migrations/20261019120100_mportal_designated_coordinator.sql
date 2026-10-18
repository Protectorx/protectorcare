-- E2E #18: the designated (employee) coordinator could not use the coordinator phone portal (/m/c).
--
-- Cause: _mportal_viewer() only recognised a coordinator who was ALSO tenant staff
-- (is_tenant_staff = manager / company_admin / platform_admin). Since 20260929100000 an employee
-- becomes a coordinator when a manager designates them (coordinator_designations) and assigns them
-- participants (coordinator_assignments) — that person got role = null from mportal_context, the
-- phone signed them out, and every mportal_coord_* call answered "not_a_coordinator". Their
-- participants' extra-service requests could then only be decided by a manager.
--
-- Fix: the coordinator branch of _mportal_viewer() admits anyone the coordination model itself calls
-- eligible (_coordinator_eligible_core: managers / company admins, or an employee with a live
-- designation; never auditor / client / family / viewer identities) — still only while they hold at
-- least one ACTIVE assignment in their own tenant. Staff keep exactly the access they had.
--
-- What a designated coordinator can do is their caseload and nothing else. Every mportal_coord_*
-- read and write was already gated on _mportal_caseload() / _mportal_is_my_client() (their active
-- assignments) or on threads they take part in, so case records, notes, documents, visit sign-off,
-- visit cancellation, invoice queries and extra-service decisions stay limited to their assigned
-- participants. Three staff-only things are kept staff-only here:
--   * leave approvals and worker document expiries (HR matters; review_leave() already refuses
--     non-staff, so a designated coordinator is no longer shown leave they could not approve);
--   * onboarding / importing participants from the phone, which creates client records AND assigns
--     them to the caller — an assignment is a manager's decision (coordinator_assignments write policy,
--     assign_coordinator), so a designated coordinator cannot hand themselves new participants.

-- ── who is signed in to the portal ────────────────────────────────────────────────────────────────
-- Latest definition: 20260928150000 + the suspended-participant patch in 20261002020400. Only the
-- coordinator branch changes.
create or replace function public._mportal_viewer(
  out vrole text, out vtenant uuid, out vclient uuid, out vfamily uuid, out vscope text, out vname text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); c record; f record; v_tenant uuid;
begin
  if v_uid is null then return; end if;
  select cl.id, cl.tenant_id, cl.name into c
    from public.clients cl
   where cl.user_id = v_uid and cl.deleted_at is null and not public._client_portal_suspended(v_uid)
   order by cl.created_at limit 1;
  if c.id is not null then
    vrole := 'participant'; vtenant := c.tenant_id; vclient := c.id; vscope := 'full'; vname := c.name;
    return;
  end if;
  select fu.id, fu.tenant_id, fu.client_id, fu.access_scope, fu.name into f
    from public.family_portal_users fu
   where fu.user_id = v_uid and coalesce(fu.is_active, true) and fu.revoked_at is null
     and fu.client_id is not null and coalesce(fu.approval_status, 'approved') = 'approved'
     and (fu.expires_at is null or fu.expires_at > now())
   order by fu.created_at desc limit 1;
  if f.id is not null then
    vrole := 'family'; vtenant := f.tenant_id; vclient := f.client_id; vfamily := f.id; vscope := f.access_scope; vname := f.name;
    return;
  end if;
  -- A coordinator: tenant staff, or an employee a manager has designated as a coordinator — and in
  -- either case holding at least one active assignment in their own organisation.
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is not null
     and (public.is_tenant_staff(v_uid) or public._coordinator_eligible_core(v_tenant, v_uid))
     and exists (select 1 from public.coordinator_assignments ca
                  where ca.user_id = v_uid and ca.is_active and ca.tenant_id = v_tenant) then
    vrole := 'coordinator'; vtenant := v_tenant; vscope := 'full';
    select p.full_name into vname from public.profiles p where p.id = v_uid;
  end if;
end; $$;
revoke all on function public._mportal_viewer() from public, anon, authenticated;

-- ── HR items stay with staff ──────────────────────────────────────────────────────────────────────
-- mportal_coord_home / mportal_coord_approvals (latest: 20260928150000) list pending leave of workers
-- who visit the caseload, and the home screen lists those workers' expiring compliance documents.
-- Only staff can act on either, so only staff are shown them. Patched in place so the rest of each
-- function stays exactly as defined; each replacement asserts how many places it changed.
do $$
declare d text; n int;
begin
  d := pg_get_functiondef('public.mportal_coord_home()'::regprocedure);
  select count(*) into n from regexp_matches(d, 'where l\.tenant_id = v\.vtenant and l\.status = ''pending''', 'g');
  if n <> 2 then raise exception 'E2E #18: mportal_coord_home leave patch expected 2 matches, found %', n; end if;
  d := replace(d, 'where l.tenant_id = v.vtenant and l.status = ''pending''',
                  'where public.is_tenant_staff(v_uid) and l.tenant_id = v.vtenant and l.status = ''pending''');
  select count(*) into n from regexp_matches(d, 'where d\.tenant_id = v\.vtenant and d\.expiry_date between', 'g');
  if n <> 1 then raise exception 'E2E #18: mportal_coord_home document patch expected 1 match, found %', n; end if;
  d := replace(d, 'where d.tenant_id = v.vtenant and d.expiry_date between',
                  'where public.is_tenant_staff(v_uid) and d.tenant_id = v.vtenant and d.expiry_date between');
  execute d;

  d := pg_get_functiondef('public.mportal_coord_approvals()'::regprocedure);
  select count(*) into n from regexp_matches(d, 'where l\.tenant_id = v\.vtenant and l\.status = ''pending''', 'g');
  if n <> 1 then raise exception 'E2E #18: mportal_coord_approvals leave patch expected 1 match, found %', n; end if;
  d := replace(d, 'where l.tenant_id = v.vtenant and l.status = ''pending''',
                  'where public.is_tenant_staff(v_uid) and l.tenant_id = v.vtenant and l.status = ''pending''');
  execute d;
end $$;

-- ── onboarding / importing participants stays with staff ─────────────────────────────────────────
-- Latest definitions: 20260928150000. Only the staff check is new.
create or replace function public.mportal_coord_onboard(_name text, _funding text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  -- Creating a participant also assigns them to the caller; assignments are a manager's decision.
  if not public.is_tenant_staff(auth.uid()) then raise exception 'onboarding_staff_only'; end if;
  if _funding not in ('NDIS', 'Support at Home', 'CHSP') then raise exception 'invalid_funding'; end if;
  if length(btrim(coalesce(_name, ''))) < 2 then raise exception 'name_required'; end if;
  insert into public.clients (tenant_id, name, segment, status, created_by, metadata)
  values (v.vtenant, btrim(_name), case _funding when 'NDIS' then 'ndis' else 'aged_care' end, 'active', auth.uid()::text,
          jsonb_build_object('program', _funding, 'onboarded_via', 'coordinator_mobile'))
  returning id into v_id;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v.vtenant, auth.uid(), v_id, true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'mportal_client_onboarded', 'client', v_id, jsonb_build_object('funding', _funding));
  return v_id;
end; $$;
revoke all on function public.mportal_coord_onboard(text, text) from public, anon;
grant execute on function public.mportal_coord_onboard(text, text) to authenticated;

create or replace function public.mportal_coord_import(_rows jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; r jsonb; v_name text; v_funding text; v_id uuid; v_added int := 0; v_skipped jsonb := '[]'::jsonb;
begin
  select * into v from public._mportal_coordinator() as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  -- Importing creates participants AND assigns them to the caller; assignments are a manager's decision.
  if not public.is_tenant_staff(auth.uid()) then raise exception 'onboarding_staff_only'; end if;
  if _rows is null or jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) = 0 then raise exception 'nothing_to_import'; end if;
  if jsonb_array_length(_rows) > 200 then raise exception 'too_many_rows'; end if;
  for r in select * from jsonb_array_elements(_rows) loop
    v_name := btrim(coalesce(r->>'name', ''));
    v_funding := coalesce(nullif(btrim(r->>'funding'), ''), 'NDIS');
    if length(v_name) < 2 then
      v_skipped := v_skipped || jsonb_build_object('name', v_name, 'reason', 'name_required'); continue;
    end if;
    if v_funding not in ('NDIS', 'Support at Home', 'CHSP') then
      v_skipped := v_skipped || jsonb_build_object('name', v_name, 'reason', 'invalid_funding'); continue;
    end if;
    if exists (select 1 from public.clients cl where cl.tenant_id = v.vtenant and cl.deleted_at is null
                and lower(btrim(cl.name)) = lower(v_name)) then
      v_skipped := v_skipped || jsonb_build_object('name', v_name, 'reason', 'already_exists'); continue;
    end if;
    insert into public.clients (tenant_id, name, segment, status, created_by, metadata)
    values (v.vtenant, v_name, case v_funding when 'NDIS' then 'ndis' else 'aged_care' end, 'active', auth.uid()::text,
            jsonb_build_object('program', v_funding, 'onboarded_via', 'coordinator_mobile_import'))
    returning id into v_id;
    insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v.vtenant, auth.uid(), v_id, true);
    v_added := v_added + 1;
  end loop;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'mportal_caseload_imported', 'client', null,
          jsonb_build_object('added', v_added, 'skipped', jsonb_array_length(v_skipped)));
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end; $$;
revoke all on function public.mportal_coord_import(jsonb) from public, anon;
grant execute on function public.mportal_coord_import(jsonb) to authenticated;
