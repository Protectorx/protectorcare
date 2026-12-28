-- Q41 (second half; the first is 20261228033300_banning_order_ec_team.sql): the client_assignments write path. An
-- active assignment of a worker with a banning order in force is refused, the same rule as offers and rostering (C18,
-- 20261224112800) and the early childhood team (20261228033300). The only writer found is the Assign Workers dialog
-- (src/components/client-management/AssignWorkerDialog.tsx), which inserts a row and later sets is_active = false; and
-- set_ec_team_member, whose own guard lands in 20261228033300. Ending an assignment always goes through, so the office
-- can always remove someone (the early childhood trigger clears the team fields as the row ends).

-- A banning order in force bars the worker from an active assignment: an insert, a re-activation, a row given to
-- them, a row re-pointed at another participant, a discipline set on their active row (the early childhood link, which
-- set_ec_team_member's own guard covers on its path), or the key worker role named on their active row. The trigger
-- fires on every insert and update (no column list): the transition test below only raises on those links, so an
-- unrelated column update, and ending an assignment, still pass through. Judged on the organisation's today, as C18's
-- guards are (Q35: _banning_order_gap with no day).
create or replace function public.tg_client_assignment_banning_order()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_reason text;
begin
  -- Ending an assignment always goes through, so the office can always remove someone.
  if not coalesce(new.is_active, true) then return new; end if;
  -- The participant link is created or strengthened: the row is new, re-activated, given to another worker or pointed
  -- at another participant, given a discipline, or named key worker.
  if tg_op = 'INSERT'
     or not old.is_active
     or new.employee_id is distinct from old.employee_id
     or new.client_id is distinct from old.client_id
     or (new.is_key_worker and not coalesce(old.is_key_worker, false))
     or (new.discipline is not null and new.discipline is distinct from old.discipline) then
    v_reason := public._banning_order_gap(new.employee_id);
    if v_reason is not null then
      raise exception 'Cannot assign this worker: % (no role may override)', v_reason using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.tg_client_assignment_banning_order() from public, anon, authenticated;
drop trigger if exists client_assignment_banning_order on public.client_assignments;
create trigger client_assignment_banning_order
  before insert or update on public.client_assignments
  for each row execute function public.tg_client_assignment_banning_order();

-- Self-check: the trigger is in place on every insert and update (no column list, so a hand-crafted write of any
-- column is judged), its body holds the guard, and it is not executable by a signed-in or anon client (trigger
-- functions run as their definer; the catalogue gate in
-- supabase/tests/security_catalogue_gate_regression.sql excludes trigger functions from the anon check, so this
-- pins the revokes here).
do $$
declare d text;
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.client_assignments'::regclass
                    and tgname = 'client_assignment_banning_order'
                    and tgattr::text = '') then
    raise exception 'Q41: the client_assignment_banning_order trigger is missing or has an update column list';
  end if;
  d := replace(pg_get_functiondef('public.tg_client_assignment_banning_order()'::regprocedure), E'\r\n', E'\n');
  if position('public._banning_order_gap(new.employee_id)' in d) = 0
     or position('Cannot assign this worker' in d) = 0 then
    raise exception 'Q41: the banning order guard is missing from tg_client_assignment_banning_order';
  end if;
  if has_function_privilege('anon', 'public.tg_client_assignment_banning_order()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.tg_client_assignment_banning_order()', 'EXECUTE') then
    raise exception 'Q41: tg_client_assignment_banning_order is executable by a client role';
  end if;
end $$;
