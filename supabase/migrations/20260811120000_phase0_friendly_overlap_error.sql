-- Phase 0 follow-up: give the one-shift-at-a-time rule a HUMAN error message.
--
-- 20260811110000 added `client_shifts_no_client_overlap` as an exclusion constraint, which is the
-- right enforcement (declarative, race-safe). But a coordinator who double-books a client would see
-- the raw Postgres text — "conflicting key value violates exclusion constraint ..." — which means
-- nothing to them and does not say WHICH shift they clashed with.
--
-- This BEFORE trigger pre-checks and raises a readable message naming the conflicting shift. The
-- exclusion constraint stays as the backstop for the race the trigger cannot close (two concurrent
-- inserts), so this improves the message without weakening enforcement.

create or replace function public.tg_client_shift_no_overlap()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare v_other record;
begin
  -- Mirror the constraint's own predicate: cancelled and demo rows are out of scope.
  if new.status = 'cancelled' or coalesce(new.is_demo_data, false) then
    return new;
  end if;

  select cs.id, cs.shift_date, cs.start_time, cs.end_time, cs.segment, e.full_name as worker
    into v_other
  from public.client_shifts cs
  left join public.employees e on e.id = cs.employee_id
  where cs.client_id = new.client_id
    and cs.id is distinct from new.id
    and cs.status <> 'cancelled'
    and coalesce(cs.is_demo_data, false) = false
    and public.shift_span(cs.shift_date, cs.start_time, cs.end_time)
        && public.shift_span(new.shift_date, new.start_time, new.end_time)
  limit 1;

  if v_other.id is not null then
    raise exception '%', format(
      'This client already has a shift at that time (%s %s to %s%s). A client can only have one shift, with one worker, at a time — whether NDIS or aged care. Move or cancel the existing shift first.',
      v_other.shift_date, v_other.start_time, v_other.end_time,
      coalesce(', assigned to ' || v_other.worker, ''))
      using errcode = 'exclusion_violation';
  end if;

  return new;
end; $$;

drop trigger if exists client_shift_no_overlap on public.client_shifts;
create trigger client_shift_no_overlap
  before insert or update of client_id, shift_date, start_time, end_time, status, is_demo_data
  on public.client_shifts
  for each row execute function public.tg_client_shift_no_overlap();

comment on function public.tg_client_shift_no_overlap() is
  'Readable error for the one-shift-per-client-at-a-time rule, naming the conflicting shift. Raises with SQLSTATE 23P01 so callers already handling exclusion_violation keep working. The client_shifts_no_client_overlap exclusion constraint remains the race-safe backstop.';
