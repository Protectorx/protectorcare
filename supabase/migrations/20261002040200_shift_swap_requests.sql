-- Shift swaps (G21). A worker asks for a colleague to take one of their rostered shifts — optionally
-- taking one of the colleague's shifts in return — from the phone (Work › Roster). A manager approves
-- or declines it on Roster builder. Approval re-checks everything at that moment (both shifts still
-- as requested, leave, double-booking, compliance) and moves the shift(s) in the roster; the
-- screening gate trigger on client_shifts still applies. Both workers get a notification and see the
-- request's outcome on their phone roster.
--
-- Not built (recorded as owner decisions on PR #44): the colleague accepting before the manager sees
-- it, and SMS / push for the outcome.

create table if not exists public.shift_swap_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  shift_id uuid not null references public.client_shifts(id) on delete cascade,
  requester_employee_id uuid not null references public.employees(id) on delete cascade,
  target_employee_id uuid not null references public.employees(id) on delete cascade,
  return_shift_id uuid references public.client_shifts(id) on delete cascade,
  note text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requester_employee_id <> target_employee_id),
  check (return_shift_id is null or return_shift_id <> shift_id)
);
create unique index if not exists shift_swap_one_pending_per_shift on public.shift_swap_requests (shift_id) where status = 'pending';
create unique index if not exists shift_swap_one_pending_per_return on public.shift_swap_requests (return_shift_id) where status = 'pending' and return_shift_id is not null;
create index if not exists shift_swap_tenant_pending on public.shift_swap_requests (tenant_id, created_at desc) where status = 'pending';
create index if not exists shift_swap_requester on public.shift_swap_requests (requester_employee_id, created_at desc);
create index if not exists shift_swap_target on public.shift_swap_requests (target_employee_id, created_at desc);

alter table public.shift_swap_requests enable row level security;
drop policy if exists shift_swap_read on public.shift_swap_requests;
create policy shift_swap_read on public.shift_swap_requests for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid())
              or requester_employee_id = public.my_employee_id()
              or target_employee_id = public.my_employee_id()));
-- Writes only through the functions below.
revoke all on public.shift_swap_requests from anon, authenticated;
grant select on public.shift_swap_requests to authenticated;

select public._attach_auditor_write_block();

-- Shared label for messages: "Tue 14 Oct, 9:00am–1:00pm".
create or replace function public._swap_shift_label(_shift uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select to_char(s.shift_date, 'Dy DD Mon') || ', ' || lower(to_char(s.start_time, 'FMHH12:MIam')) || '–' || lower(to_char(s.end_time, 'FMHH12:MIam'))
    from public.client_shifts s where s.id = _shift;
$$;
revoke all on function public._swap_shift_label(uuid) from public, anon, authenticated;

-- Why _emp can't take _shift (null = can). _giving_up is the shift they hand over in the same swap,
-- which doesn't count as a clash.
create or replace function public._swap_blocker(_emp uuid, _shift uuid, _giving_up uuid)
returns text language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare s public.client_shifts; v_name text;
begin
  select * into s from public.client_shifts where id = _shift;
  select full_name into v_name from public.employees where id = _emp and coalesce(is_active, true);
  if v_name is null then return 'worker_inactive'; end if;
  if exists (select 1 from public.leave_requests l where l.employee_id = _emp and l.status = 'approved'
              and s.shift_date between l.start_date and l.end_date) then
    return v_name || ' is on approved leave that day';
  end if;
  if exists (select 1 from public.client_shifts c where c.employee_id = _emp and c.shift_date = s.shift_date
              and c.id <> s.id and c.id is distinct from _giving_up and c.status not in ('cancelled', 'sick')
              and c.start_time < s.end_time and c.end_time > s.start_time) then
    return v_name || ' already has a shift at that time';
  end if;
  if public.worker_compliance_gap(_emp, s.shift_date) is not null then
    return v_name || ': ' || public.worker_compliance_gap(_emp, s.shift_date);
  end if;
  return null;
end $$;
revoke all on function public._swap_blocker(uuid, uuid, uuid) from public, anon, authenticated;

-- A shift that can still be swapped: this worker's, in the future (tenant time), not cancelled,
-- completed, checked into or locked.
create or replace function public._swap_shift_ok(_emp uuid, _shift uuid, _tenant uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (
    select 1 from public.client_shifts s
     where s.id = _shift and s.tenant_id = _tenant and s.employee_id = _emp
       and s.status in ('scheduled', 'confirmed', 'approved')
       and not coalesce(s.is_locked, false)
       and (s.shift_date + s.start_time) > (now() at time zone public.tenant_tz(_tenant))
       and not exists (select 1 from public.client_attendance a where a.shift_id = s.id));
$$;
revoke all on function public._swap_shift_ok(uuid, uuid, uuid) from public, anon, authenticated;

-- Colleagues the worker could ask, for the phone's picker: active workers in the tenant who are free
-- and compliant for that shift. Names only — why someone else isn't available (leave, compliance) is
-- not the requester's business.
create or replace function public.worker_mobile_swap_colleagues(_session_token text, _shift_id uuid)
returns table(employee_id uuid, full_name text)
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not public._swap_shift_ok(_session.employee_id, _shift_id, _session.tenant_id) then raise exception 'shift_not_swappable'; end if;
  return query
  select e.id, e.full_name from public.employees e
   where e.tenant_id = _session.tenant_id and e.id <> _session.employee_id and coalesce(e.is_active, true)
     and e.deleted_at is null
     and public._swap_blocker(e.id, _shift_id, null) is null
   order by e.full_name
   limit 200;
end $$;
revoke all on function public.worker_mobile_swap_colleagues(text, uuid) from public;
grant execute on function public.worker_mobile_swap_colleagues(text, uuid) to anon, authenticated;

-- The colleague's upcoming shifts the worker could take in return (next 28 days): when and where in
-- suburb terms only — no client name.
create or replace function public.worker_mobile_swap_return_options(_session_token text, _shift_id uuid, _colleague uuid)
returns table(shift_id uuid, shift_date date, start_time time, end_time time, label text)
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_today date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not public._swap_shift_ok(_session.employee_id, _shift_id, _session.tenant_id) then raise exception 'shift_not_swappable'; end if;
  if not exists (select 1 from public.employees e where e.id = _colleague and e.tenant_id = _session.tenant_id) then raise exception 'colleague_not_found'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  return query
  select s.id, s.shift_date, s.start_time, s.end_time, public._swap_shift_label(s.id)
    from public.client_shifts s
   where s.employee_id = _colleague and s.tenant_id = _session.tenant_id
     and s.shift_date between v_today and v_today + 28
     and public._swap_shift_ok(_colleague, s.id, _session.tenant_id)
     and public._swap_blocker(_session.employee_id, s.id, _shift_id) is null
   order by s.shift_date, s.start_time
   limit 50;
end $$;
revoke all on function public.worker_mobile_swap_return_options(text, uuid, uuid) from public;
grant execute on function public.worker_mobile_swap_return_options(text, uuid, uuid) to anon, authenticated;

create or replace function public.worker_mobile_request_swap(
  _session_token text, _shift_id uuid, _target_employee_id uuid, _return_shift_id uuid default null, _note text default null
) returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_req text; v_tgt text; v_tgt_user uuid; v_block text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not public._swap_shift_ok(_session.employee_id, _shift_id, _session.tenant_id) then raise exception 'shift_not_swappable'; end if;
  if _target_employee_id is null or _target_employee_id = _session.employee_id
     or not exists (select 1 from public.employees e where e.id = _target_employee_id and e.tenant_id = _session.tenant_id
                     and coalesce(e.is_active, true) and e.deleted_at is null) then
    raise exception 'colleague_not_found';
  end if;
  if _return_shift_id is not null and not public._swap_shift_ok(_target_employee_id, _return_shift_id, _session.tenant_id) then
    raise exception 'return_shift_not_swappable';
  end if;
  if length(coalesce(_note, '')) > 500 then raise exception 'note_too_long'; end if;
  if exists (select 1 from public.shift_swap_requests r where r.status = 'pending'
              and (r.shift_id in (_shift_id, _return_shift_id) or r.return_shift_id in (_shift_id, _return_shift_id))) then
    raise exception 'swap_already_pending';
  end if;
  -- Refuse up front what approval would refuse anyway.
  if public._swap_blocker(_target_employee_id, _shift_id, _return_shift_id) is not null then
    raise exception 'swap_blocked: that colleague isn''t available for this shift';
  end if;
  if _return_shift_id is not null then
    v_block := public._swap_blocker(_session.employee_id, _return_shift_id, _shift_id);
    if v_block is not null then raise exception 'swap_blocked: %', v_block; end if;
  end if;

  insert into public.shift_swap_requests (tenant_id, shift_id, requester_employee_id, target_employee_id, return_shift_id, note)
  values (_session.tenant_id, _shift_id, _session.employee_id, _target_employee_id, _return_shift_id, nullif(btrim(_note), ''))
  returning id into v_id;

  select full_name into v_req from public.employees where id = _session.employee_id;
  select full_name, user_id into v_tgt, v_tgt_user from public.employees where id = _target_employee_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id), 'shift_swap_requested',
          'shift_swap_request', v_id, jsonb_build_object('shift_id', _shift_id, 'target_employee_id', _target_employee_id,
          'return_shift_id', _return_shift_id, 'via', 'worker_mobile'));
  perform public._notify_tenant_managers(_session.tenant_id, 'Shift swap requested',
    coalesce(v_req, 'A worker') || ' asked for ' || coalesce(v_tgt, 'a colleague') || ' to take ' || public._swap_shift_label(_shift_id)
      || coalesce(' in exchange for ' || public._swap_shift_label(_return_shift_id), '') || ' — approve or decline on Roster builder.',
    'info', '/ops/roster');
  if v_tgt_user is not null then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (_session.tenant_id, v_tgt_user, 'Shift swap requested',
            coalesce(v_req, 'A colleague') || ' asked for you to take ' || public._swap_shift_label(_shift_id)
              || coalesce(' in exchange for ' || public._swap_shift_label(_return_shift_id), '') || '. Your manager decides.', 'info', null);
  end if;
  return v_id;
end $$;
revoke all on function public.worker_mobile_request_swap(text, uuid, uuid, uuid, text) from public;
grant execute on function public.worker_mobile_request_swap(text, uuid, uuid, uuid, text) to anon, authenticated;

create or replace function public.worker_mobile_cancel_swap(_session_token text, _request_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; r public.shift_swap_requests;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select * into r from public.shift_swap_requests where id = _request_id for update;
  if r.id is null or r.requester_employee_id <> _session.employee_id then raise exception 'swap_not_found'; end if;
  if r.status <> 'pending' then raise exception 'swap_not_pending'; end if;
  update public.shift_swap_requests set status = 'cancelled', updated_at = now() where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, (select user_id from public.employees where id = r.requester_employee_id), 'shift_swap_cancelled',
          'shift_swap_request', r.id, '{}'::jsonb);
end $$;
revoke all on function public.worker_mobile_cancel_swap(text, uuid) from public;
grant execute on function public.worker_mobile_cancel_swap(text, uuid) to anon, authenticated;

-- The phone's list: requests I made and requests that name me, newest first.
create or replace function public.worker_mobile_get_swaps(_session_token text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'status', r.status, 'mine', r.requester_employee_id = _session.employee_id,
      'shift_id', r.shift_id, 'shift', public._swap_shift_label(r.shift_id),
      'return_shift', public._swap_shift_label(r.return_shift_id),
      'other_name', case when r.requester_employee_id = _session.employee_id then t.full_name else q.full_name end,
      'note', r.note, 'decision_reason', r.decision_reason, 'created_at', r.created_at, 'decided_at', r.decided_at)
      order by r.created_at desc)
    from (select * from public.shift_swap_requests x
           where x.tenant_id = _session.tenant_id
             and (x.requester_employee_id = _session.employee_id or x.target_employee_id = _session.employee_id)
             and (x.status = 'pending' or x.updated_at > now() - interval '30 days')
           order by x.created_at desc limit 50) r
    join public.employees q on q.id = r.requester_employee_id
    join public.employees t on t.id = r.target_employee_id), '[]'::jsonb);
end $$;
revoke all on function public.worker_mobile_get_swaps(text) from public;
grant execute on function public.worker_mobile_get_swaps(text) to anon, authenticated;

-- Manager's list for Roster builder.
create or replace function public.list_shift_swap_requests(_status text default 'pending')
returns table(id uuid, status text, created_at timestamptz, requester text, target text,
              shift_id uuid, shift_label text, client_name text, return_shift_id uuid, return_label text, return_client text,
              note text, decision_reason text, blocker text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not allowed' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  return query
  select r.id, r.status, r.created_at, q.full_name, t.full_name,
         r.shift_id, public._swap_shift_label(r.shift_id), c1.name,
         r.return_shift_id, public._swap_shift_label(r.return_shift_id), c2.name,
         r.note, r.decision_reason,
         case when r.status = 'pending' then coalesce(
           case when not public._swap_shift_ok(r.requester_employee_id, r.shift_id, r.tenant_id) then 'The shift has changed since the request' end,
           case when r.return_shift_id is not null and not public._swap_shift_ok(r.target_employee_id, r.return_shift_id, r.tenant_id) then 'The return shift has changed since the request' end,
           public._swap_blocker(r.target_employee_id, r.shift_id, r.return_shift_id),
           case when r.return_shift_id is not null then public._swap_blocker(r.requester_employee_id, r.return_shift_id, r.shift_id) end) end
    from public.shift_swap_requests r
    join public.employees q on q.id = r.requester_employee_id
    join public.employees t on t.id = r.target_employee_id
    join public.client_shifts s1 on s1.id = r.shift_id
    left join public.clients c1 on c1.id = s1.client_id
    left join public.client_shifts s2 on s2.id = r.return_shift_id
    left join public.clients c2 on c2.id = s2.client_id
   where r.tenant_id = v_tenant and (_status is null or r.status = _status)
   order by r.created_at desc
   limit 200;
end $$;
revoke all on function public.list_shift_swap_requests(text) from public, anon;
grant execute on function public.list_shift_swap_requests(text) to authenticated;

create or replace function public.decide_shift_swap(_request_id uuid, _approve boolean, _reason text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.shift_swap_requests; v_block text; v_req_user uuid; v_tgt_user uuid;
        v_label text; v_ret text; v_msg text;
begin
  select * into r from public.shift_swap_requests where id = _request_id for update;
  if r.id is null or v_uid is null or not public.is_tenant_staff(v_uid) or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if r.status <> 'pending' then raise exception 'swap_not_pending'; end if;
  if not _approve and length(btrim(coalesce(_reason, ''))) < 3 then raise exception 'reason_required'; end if;

  v_label := public._swap_shift_label(r.shift_id);
  v_ret := public._swap_shift_label(r.return_shift_id);
  select user_id into v_req_user from public.employees where id = r.requester_employee_id;
  select user_id into v_tgt_user from public.employees where id = r.target_employee_id;

  if _approve then
    -- Lock both shifts, then re-check: nothing moves unless all of it can.
    perform 1 from public.client_shifts where id in (r.shift_id, r.return_shift_id) for update;
    if not public._swap_shift_ok(r.requester_employee_id, r.shift_id, r.tenant_id) then raise exception 'swap_blocked: the shift has changed since the request'; end if;
    if r.return_shift_id is not null and not public._swap_shift_ok(r.target_employee_id, r.return_shift_id, r.tenant_id) then
      raise exception 'swap_blocked: the return shift has changed since the request';
    end if;
    v_block := coalesce(public._swap_blocker(r.target_employee_id, r.shift_id, r.return_shift_id),
                        case when r.return_shift_id is not null then public._swap_blocker(r.requester_employee_id, r.return_shift_id, r.shift_id) end);
    if v_block is not null then raise exception 'swap_blocked: %', v_block; end if;

    update public.client_shifts set employee_id = r.target_employee_id, updated_at = now() where id = r.shift_id;
    if r.return_shift_id is not null then
      update public.client_shifts set employee_id = r.requester_employee_id, updated_at = now() where id = r.return_shift_id;
    end if;
    update public.shift_swap_requests set status = 'approved', decided_by = v_uid, decided_at = now(),
           decision_reason = nullif(btrim(_reason), ''), updated_at = now() where id = r.id;
    v_msg := 'Approved: ' || (select full_name from public.employees where id = r.target_employee_id) || ' now has ' || v_label
             || coalesce(' and ' || (select full_name from public.employees where id = r.requester_employee_id) || ' has ' || v_ret, '') || '.';
  else
    update public.shift_swap_requests set status = 'declined', decided_by = v_uid, decided_at = now(),
           decision_reason = btrim(_reason), updated_at = now() where id = r.id;
    v_msg := 'Declined: the swap for ' || v_label || ' was not approved — ' || btrim(_reason) || '. The roster is unchanged.';
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, case when _approve then 'shift_swap_approved' else 'shift_swap_declined' end, 'shift_swap_request', r.id,
          jsonb_build_object('shift_id', r.shift_id, 'return_shift_id', r.return_shift_id,
                             'from_employee_id', r.requester_employee_id, 'to_employee_id', r.target_employee_id, 'reason', _reason));
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select r.tenant_id, u, case when _approve then 'Shift swap approved' else 'Shift swap declined' end, v_msg,
         case when _approve then 'success' else 'warning' end, null
    from unnest(array[v_req_user, v_tgt_user]) u where u is not null;
  return jsonb_build_object('id', r.id, 'status', case when _approve then 'approved' else 'declined' end);
end $$;
revoke all on function public.decide_shift_swap(uuid, boolean, text) from public, anon;
grant execute on function public.decide_shift_swap(uuid, boolean, text) to authenticated;
