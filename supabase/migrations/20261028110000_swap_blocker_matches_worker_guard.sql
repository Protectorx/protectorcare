-- Shift swaps: the swap check uses the same "already on a shift" rule as the worker double-booking guard.
--
-- _swap_blocker (20261002040200) is the one check behind every swap step: the colleagues a worker can
-- ask, the return shifts offered, the request, the colleague's accept and the manager's decision. Its
-- clash test compared shifts on the SAME day by clock time only, so it missed overnight shifts: a
-- colleague on Mon 22:00–06:00 looked free for Tue 05:00–08:00. Since 20261028100000 the database
-- refuses that booking at commit (client_shift_worker_no_overlap), so such a swap was offered, accepted,
-- and then failed only when the manager approved it — with the guard's raw error instead of a
-- swap_blocked reason.
--
-- The clash test now matches _worker_shift_clash (20261028100000): real time spans (public.shift_span,
-- overnight when end < start, back-to-back is not a clash), the day either side, live shifts only
-- (not cancelled, not sick), and two group-support shifts may overlap. It still ignores the shift the
-- worker gives up in return (_giving_up): after the swap it is no longer theirs, which is also how the
-- guard sees it at commit. Leave, inactive and compliance checks are unchanged.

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
  -- Same rule as _worker_shift_clash, plus the shift being given up in return.
  if s.start_time is not null and s.end_time is not null and exists (
       select 1 from public.client_shifts c
        where c.employee_id = _emp
          and c.id <> s.id and c.id is distinct from _giving_up
          and coalesce(c.status, '') not in ('cancelled', 'sick')
          and c.start_time is not null and c.end_time is not null
          and c.shift_date between s.shift_date - 1 and s.shift_date + 1
          and public.shift_span(c.shift_date, c.start_time, c.end_time) && public.shift_span(s.shift_date, s.start_time, s.end_time)
          and not (public.is_group_support(c.ndis_support_item_number, c.service_type)
                   and public.is_group_support(s.ndis_support_item_number, s.service_type))) then
    return v_name || ' already has a shift at that time';
  end if;
  if public.worker_compliance_gap(_emp, s.shift_date) is not null then
    return v_name || ': ' || public.worker_compliance_gap(_emp, s.shift_date);
  end if;
  return null;
end $$;
revoke all on function public._swap_blocker(uuid, uuid, uuid) from public, anon, authenticated;
