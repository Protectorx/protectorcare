-- Audit fix #3 (SQL half): approval must ACTIVATE what the upload deferred.
--
-- The upload now holds back everything that commits the participant to something: extracted
-- goals/supports/buckets are inserted as pending_review (they defaulted to 'active', so the
-- approve RPC's "WHERE review_status = 'pending_review'" matched nothing and the gate was
-- cosmetic), shifts stay 'draft' and unassigned, no worker is notified, and no NDIS service
-- bookings exist. Previously all of it was created live BEFORE any human reviewed the
-- extraction, and the toast promising "draft shifts will activate on approval" described
-- behaviour that did not exist — this function never touched client_shifts or bookings.
--
-- Return type widens void -> jsonb so the reviewer can be told what changed. The single caller
-- (ClientReviewQueue) reads only `error`, so this is source-compatible.
--
-- Shifts are deliberately left UNASSIGNED on approval: who works a shift is a human rostering
-- decision, not an approval side effect. The roster-gap suggester and vacant-shift board surface
-- them immediately.
drop function if exists public.approve_pending_care_plan(uuid);

create function public.approve_pending_care_plan(_care_plan_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  _tenant_id     uuid;
  _client_id     uuid;
  _segment       text;
  _start         date;
  _end           date;
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _has_role      bool;
  _shifts        int := 0;
  _bookings      int := 0;
begin
  if auth.uid() is null then
    raise exception 'auth required' using errcode = '42501';
  end if;

  select tenant_id, client_id, segment, plan_start_date, plan_end_date
    into _tenant_id, _client_id, _segment, _start, _end
  from public.care_plans where id = _care_plan_id;
  if _tenant_id is null then
    raise exception 'care_plan_not_found' using errcode = '02000';
  end if;
  if _tenant_id is distinct from _caller_tenant then
    raise exception 'cross_tenant_denied' using errcode = '42501';
  end if;

  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role in ('company_admin','platform_admin')
  ) into _has_role;
  if not _has_role then
    raise exception 'admin_role_required' using errcode = '42501';
  end if;

  update public.care_plans          set review_status = 'active' where id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_goals     set review_status = 'active' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_supports  set review_status = 'active' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.funding_buckets     set review_status = 'active' where care_plan_id = _care_plan_id and review_status = 'pending_review';

  with promoted as (
    update public.client_shifts
    set status = 'scheduled', updated_at = now()
    where care_plan_id = _care_plan_id and status = 'draft'
    returning 1
  )
  select count(*) into _shifts from promoted;

  if coalesce(_segment, 'ndis') = 'ndis' then
    with created as (
      insert into public.ndis_service_bookings
        (tenant_id, client_id, care_plan_id, support_item_number, start_date, end_date,
         allocated_hours, allocated_amount, status)
      select _tenant_id, _client_id, _care_plan_id, s.item_code, _start, _end,
             s.allocated_hours, s.allocated_amount, 'active'
      from public.care_plan_supports s
      where s.care_plan_id = _care_plan_id
        and s.item_code is not null
        and not exists (
          select 1 from public.ndis_service_bookings b
          where b.care_plan_id = _care_plan_id and b.support_item_number = s.item_code)
      returning 1
    )
    select count(*) into _bookings from created;
  end if;

  insert into public.system_events (tenant_id, event_name, payload, source_module)
  values (
    _tenant_id,
    'care_plan_created',
    jsonb_build_object(
      'care_plan_id', _care_plan_id,
      'client_id',    _client_id,
      'approved_by',  auth.uid(),
      'approved_at',  now()
    ),
    'approve_pending_care_plan'
  );

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (
    _tenant_id, auth.uid(),
    'care_plan_approved', 'care_plan', _care_plan_id,
    jsonb_build_object('review_status', 'active', 'shifts_activated', _shifts, 'service_bookings_created', _bookings)
  );

  return jsonb_build_object('shifts_activated', _shifts, 'service_bookings_created', _bookings);
end;
$function$;

revoke all on function public.approve_pending_care_plan(uuid) from public, anon;
grant execute on function public.approve_pending_care_plan(uuid) to authenticated;
