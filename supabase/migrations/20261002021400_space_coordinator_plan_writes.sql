-- BR-1 space: a space's in-house coordinator amends care plans, goals and funded supports for that space's own
-- clients (owner, answered: "Yes" — the same powers tenant coordinators already have under the earlier decision
-- "Coordinators can amend or update care plans").
--
-- Tenant coordinators write these tables through RLS (can_write_client_plan); a space coordinator is a tenant-less
-- login, so the same powers are given through SECURITY DEFINER functions with an explicit gate:
--   * only the coordinator's OWN active assignment, for a client allocated to the coordinator's own space (never a
--     PRTCAS client outside the space, never another space's client); the space must not have left PRTCAS;
--   * auditors refused; the "below 5 onboarded clients" rule still only blocks NEW assignments, so an existing
--     assignment keeps its write access;
--   * the same approval chain: the existing review gate (tg_clinical_plan_review_gate) runs for these writes too —
--     a coordinator never changes review_status, and items added under a plan awaiting approval stay pending;
--   * amend, never delete (deletes stay staff-only, as for tenant coordinators); every write is audit-logged.

create or replace function public._space_coordinator_can_write(_client_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
  select auth.uid() is not null and _client_id is not null and not public.current_user_is_auditor()
     and exists (
       select 1
         from public.coordinator_assignments ca
         join public.employees w on w.user_id = ca.user_id and w.tenant_id = ca.tenant_id and w.subcontractor_entity_id is not null
                                 and w.is_active and w.deleted_at is null
         join public.business_entities b on b.id = w.subcontractor_entity_id and b.exited_at is null and b.status = 'active'
         join ndis.provider_allocations pa on pa.provider_id = b.provider_id and pa.participant_id = ca.client_id and pa.status = 'active'
         join public.clients c on c.id = ca.client_id and c.tenant_id = ca.tenant_id and c.deleted_at is null
        where ca.client_id = _client_id and ca.user_id = auth.uid() and ca.is_active and ca.ended_at is null);
$$;
revoke all on function public._space_coordinator_can_write(uuid) from public, anon, authenticated;

create or replace function public._space_coordinator_gate(_client_id uuid)
returns uuid language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._space_coordinator_can_write(_client_id) then
    raise exception 'not_your_participant' using hint = 'Only the participant''s assigned coordinator in your space can amend their plan.';
  end if;
  select c.tenant_id into v_tenant from public.clients c where c.id = _client_id;
  return v_tenant;
end; $$;
revoke all on function public._space_coordinator_gate(uuid) from public, anon, authenticated;

-- Read: the client's plans with goals and supports (only for the gate-passing coordinator).
create or replace function public.space_coord_get_plans(_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform public._space_coordinator_gate(_client_id);
  return jsonb_build_object(
    'client', (select jsonb_build_object('id', c.id, 'name', c.name, 'segment', c.segment) from public.clients c where c.id = _client_id),
    'plans', coalesce((select jsonb_agg(jsonb_build_object(
        'id', cp.id, 'plan_type', cp.plan_type, 'status', cp.status, 'review_status', cp.review_status,
        'plan_start_date', cp.plan_start_date, 'plan_end_date', cp.plan_end_date, 'total_budget', cp.total_budget, 'notes', cp.notes,
        'goals', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'category', g.category, 'goal_text', g.goal_text, 'status', g.status,
                                   'target_date', g.target_date, 'progress_notes', g.progress_notes, 'review_status', g.review_status) order by g.created_at)
                             from public.care_plan_goals g where g.care_plan_id = cp.id), '[]'::jsonb),
        'supports', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'support_category', s.support_category, 'description', s.description,
                                   'item_code', s.item_code, 'allocated_amount', s.allocated_amount, 'allocated_hours', s.allocated_hours,
                                   'unit_price', s.unit_price, 'review_status', s.review_status) order by s.created_at)
                                from public.care_plan_supports s where s.care_plan_id = cp.id), '[]'::jsonb))
        order by cp.plan_start_date desc)
       from public.care_plans cp where cp.client_id = _client_id), '[]'::jsonb));
end; $$;
revoke all on function public.space_coord_get_plans(uuid) from public, anon;
grant execute on function public.space_coord_get_plans(uuid) to authenticated;

-- Amend (or add) a plan header. review_status is never written here.
create or replace function public.space_coord_save_plan(_client_id uuid, _plan_id uuid, _fields jsonb)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public._space_coordinator_gate(_client_id); v_id uuid; v_seg text; old_row jsonb;
begin
  if _fields ? 'review_status' then raise exception 'care_plan_review_requires_manager'; end if;
  if _plan_id is null then
    select c.segment::text into v_seg from public.clients c where c.id = _client_id;
    insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, notes, created_by)
    values (v_tenant, _client_id, coalesce(nullif(_fields->>'plan_type', ''), case when v_seg = 'aged_care' then 'hcp' else 'ndis' end),
            coalesce(v_seg, 'ndis'), coalesce(nullif(_fields->>'status', ''), 'active'),
            coalesce((_fields->>'plan_start_date')::date, current_date), coalesce((_fields->>'plan_end_date')::date, current_date + 365),
            coalesce((_fields->>'total_budget')::numeric, 0), nullif(_fields->>'notes', ''), auth.uid())
    returning id into v_id;
  else
    select to_jsonb(cp) into old_row from public.care_plans cp where cp.id = _plan_id and cp.client_id = _client_id;
    if old_row is null then raise exception 'plan_not_found'; end if;
    update public.care_plans set
      plan_type       = coalesce(nullif(_fields->>'plan_type', ''), plan_type),
      status          = coalesce(nullif(_fields->>'status', ''), status),
      plan_start_date = coalesce((_fields->>'plan_start_date')::date, plan_start_date),
      plan_end_date   = coalesce((_fields->>'plan_end_date')::date, plan_end_date),
      total_budget    = coalesce((_fields->>'total_budget')::numeric, total_budget),
      notes           = case when _fields ? 'notes' then nullif(_fields->>'notes', '') else notes end,
      updated_at      = now()
    where id = _plan_id
    returning id into v_id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), case when _plan_id is null then 'space_coordinator_plan_added' else 'space_coordinator_plan_amended' end,
          'care_plans', v_id, old_row, _fields);
  return v_id;
end; $$;
revoke all on function public.space_coord_save_plan(uuid, uuid, jsonb) from public, anon;
grant execute on function public.space_coord_save_plan(uuid, uuid, jsonb) to authenticated;

create or replace function public.space_coord_save_goal(_care_plan_id uuid, _goal_id uuid, _fields jsonb)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_client uuid; v_tenant uuid; v_id uuid; old_row jsonb;
begin
  select cp.client_id into v_client from public.care_plans cp where cp.id = _care_plan_id;
  v_tenant := public._space_coordinator_gate(v_client);
  if _fields ? 'review_status' then raise exception 'care_plan_review_requires_manager'; end if;
  if _goal_id is null then
    if coalesce(btrim(_fields->>'goal_text'), '') = '' then raise exception 'goal_text_required'; end if;
    insert into public.care_plan_goals (tenant_id, care_plan_id, category, goal_text, status, target_date, progress_notes, review_status)
    values (v_tenant, _care_plan_id, coalesce(nullif(_fields->>'category', ''), 'general'), btrim(_fields->>'goal_text'),
            coalesce(nullif(_fields->>'status', ''), 'in_progress'), (_fields->>'target_date')::date, nullif(_fields->>'progress_notes', ''),
            -- same approval chain: under a plan awaiting approval the goal waits too (the review gate enforces it)
            case when (select cp.review_status from public.care_plans cp where cp.id = _care_plan_id) = 'pending_review' then 'pending_review' else 'active' end)
    returning id into v_id;
  else
    select to_jsonb(g) into old_row from public.care_plan_goals g where g.id = _goal_id and g.care_plan_id = _care_plan_id;
    if old_row is null then raise exception 'goal_not_found'; end if;
    update public.care_plan_goals set
      category       = coalesce(nullif(_fields->>'category', ''), category),
      goal_text      = coalesce(nullif(btrim(_fields->>'goal_text'), ''), goal_text),
      status         = coalesce(nullif(_fields->>'status', ''), status),
      target_date    = case when _fields ? 'target_date' then (_fields->>'target_date')::date else target_date end,
      progress_notes = case when _fields ? 'progress_notes' then nullif(_fields->>'progress_notes', '') else progress_notes end,
      updated_at     = now()
    where id = _goal_id
    returning id into v_id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), case when _goal_id is null then 'space_coordinator_goal_added' else 'space_coordinator_goal_amended' end,
          'care_plan_goals', v_id, old_row, _fields);
  return v_id;
end; $$;
revoke all on function public.space_coord_save_goal(uuid, uuid, jsonb) from public, anon;
grant execute on function public.space_coord_save_goal(uuid, uuid, jsonb) to authenticated;

create or replace function public.space_coord_save_support(_care_plan_id uuid, _support_id uuid, _fields jsonb)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_client uuid; v_tenant uuid; v_id uuid; old_row jsonb;
begin
  select cp.client_id into v_client from public.care_plans cp where cp.id = _care_plan_id;
  v_tenant := public._space_coordinator_gate(v_client);
  if _fields ? 'review_status' then raise exception 'care_plan_review_requires_manager'; end if;
  if (_fields->>'allocated_amount')::numeric < 0 or (_fields->>'allocated_hours')::numeric < 0 or (_fields->>'unit_price')::numeric < 0 then
    raise exception 'negative_amount';
  end if;
  if _support_id is null then
    if coalesce(btrim(_fields->>'support_category'), '') = '' then raise exception 'support_category_required'; end if;
    insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, description, item_code, allocated_amount, allocated_hours, unit_price, review_status)
    values (v_tenant, _care_plan_id, btrim(_fields->>'support_category'), nullif(_fields->>'description', ''), nullif(_fields->>'item_code', ''),
            coalesce((_fields->>'allocated_amount')::numeric, 0), (_fields->>'allocated_hours')::numeric, (_fields->>'unit_price')::numeric,
            case when (select cp.review_status from public.care_plans cp where cp.id = _care_plan_id) = 'pending_review' then 'pending_review' else 'active' end)
    returning id into v_id;
  else
    select to_jsonb(s) into old_row from public.care_plan_supports s where s.id = _support_id and s.care_plan_id = _care_plan_id;
    if old_row is null then raise exception 'support_not_found'; end if;
    update public.care_plan_supports set
      support_category = coalesce(nullif(btrim(_fields->>'support_category'), ''), support_category),
      description      = case when _fields ? 'description' then nullif(_fields->>'description', '') else description end,
      item_code        = case when _fields ? 'item_code' then nullif(_fields->>'item_code', '') else item_code end,
      allocated_amount = coalesce((_fields->>'allocated_amount')::numeric, allocated_amount),
      allocated_hours  = case when _fields ? 'allocated_hours' then (_fields->>'allocated_hours')::numeric else allocated_hours end,
      unit_price       = case when _fields ? 'unit_price' then (_fields->>'unit_price')::numeric else unit_price end,
      updated_at       = now()
    where id = _support_id
    returning id into v_id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), case when _support_id is null then 'space_coordinator_support_added' else 'space_coordinator_support_amended' end,
          'care_plan_supports', v_id, old_row, _fields);
  return v_id;
end; $$;
revoke all on function public.space_coord_save_support(uuid, uuid, jsonb) from public, anon;
grant execute on function public.space_coord_save_support(uuid, uuid, jsonb) to authenticated;
