-- Sleepover active periods: what a worker may log (board task SEC2, fix F3).
--
-- A worker on a sleepover logs the times they were woken and working (sleepover_periods). Shift pay
-- (_compute_shift_pay) pays every closed period on the shift as active time, adding them up as they are. Until now the
-- only guard was tg_sleepover_period_close_only, which runs on UPDATE and DELETE: an INSERT was not checked, so a
-- worker could insert an already closed period with any times, on any shift, overlapping others, and be paid for it.
--
-- Two triggers, for workers only (a signed-in user who is not staff); staff corrections and owner-run calls are not
-- limited by them.
--   * BEFORE INSERT OR UPDATE (trg_sleepover_period_clamp, named to run before tg_sleepover_period_close_only): on a
--     sleepover shift (or SIL sleepover coverage shift) rostered to the worker, a new period's start is moved into the
--     shift and to no later than now, and an end is moved to no later than the shift's end or now. Active time counts
--     only within the shift, and a device clock that runs fast, or a period closed after the shift, is put right
--     instead of refused (a refused stop would leave the period open). It changes nothing it does not own, and refuses
--     nothing.
--   * AFTER INSERT OR UPDATE (trg_sleepover_period_worker_guard), so row level security and the tenant ties refuse
--     first as before (raising after the write still undoes it):
--       - the period is on a sleepover shift (or SIL sleepover coverage shift) rostered to the worker, as theirs;
--       - it is inserted open (no end time), as the app does when the worker taps "start", and closed later;
--       - it starts within the shift (organisation time zone), and not before the shift has begun;
--       - it overlaps no other period on the same shift, open or closed, whoever logged it (shift pay counts every
--         period on the shift), checked when it is inserted and when it is closed, under a lock on the shift so two
--         sent at once cannot both pass. So no time is paid twice.
--     The app queues these writes when offline, so a start in the past is accepted: active time is the worker's own
--     record, and what the server ensures is that it lies in the shift, is not in the future and is counted once.

create or replace function public._sleepover_period_own_span(_p public.sleepover_periods, _emp uuid,
                                                             out lo timestamptz, out hi timestamptz)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_date date; v_start time; v_end time; v_owner uuid; v_tz text;
begin
  if _p.shift_id is not null then
    select cs.shift_date, cs.start_time, cs.end_time, cs.employee_id into v_date, v_start, v_end, v_owner
      from public.client_shifts cs
     where cs.id = _p.shift_id and cs.tenant_id = _p.tenant_id and coalesce(cs.is_sleepover, false);
  elsif _p.coverage_shift_id is not null then
    select sc.shift_date, sc.start_time, sc.end_time, sc.employee_id into v_date, v_start, v_end, v_owner
      from public.sil_coverage_shifts sc
     where sc.id = _p.coverage_shift_id and sc.tenant_id = _p.tenant_id and sc.coverage_type = 'sleepover';
  end if;
  if v_date is null or _emp is null or v_owner is distinct from _emp or _p.employee_id is distinct from _emp then
    return;   -- not the worker's own sleepover: lo and hi stay null
  end if;
  v_tz := public.tenant_tz(_p.tenant_id);
  lo := lower(public.shift_span(v_date, v_start, v_end)) at time zone v_tz;
  hi := upper(public.shift_span(v_date, v_start, v_end)) at time zone v_tz;
end $$;
revoke all on function public._sleepover_period_own_span(public.sleepover_periods, uuid) from public, anon, authenticated;
comment on function public._sleepover_period_own_span(public.sleepover_periods, uuid) is
  'The span of the sleepover shift (or SIL sleepover coverage shift) a period is on, when it is rostered to the given '
  'employee and the period is theirs; nulls otherwise. Used by the sleepover period triggers (SEC2 F3).';

create or replace function public.tg_sleepover_period_clamp()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_lo timestamptz; v_hi timestamptz;
begin
  if v_uid is null or public.is_tenant_staff(v_uid) then
    return new;
  end if;
  select s.lo, s.hi into v_lo, v_hi from public._sleepover_period_own_span(new, public.my_employee_id()) s;
  if v_lo is null then
    return new;   -- not theirs: the AFTER guard refuses it
  end if;
  if tg_op = 'INSERT' and new.start_ts is not null then
    new.start_ts := greatest(least(new.start_ts, now()), v_lo);
  end if;
  if new.end_ts is not null and (tg_op = 'INSERT' or old.end_ts is null) then
    new.end_ts := least(new.end_ts, now(), v_hi);
  end if;
  return new;
end $$;
revoke all on function public.tg_sleepover_period_clamp() from public, anon, authenticated;
comment on function public.tg_sleepover_period_clamp() is
  'sleepover_periods BEFORE INSERT/UPDATE, workers only, on their own sleepover: a new start is moved into the shift and '
  'to no later than now; an end to no later than the shift''s end or now. Refuses nothing (SEC2 F3).';

create or replace function public.tg_sleepover_period_worker_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_lo timestamptz; v_hi timestamptz;
  v_tz text;
begin
  if v_uid is null or public.is_tenant_staff(v_uid) then
    return null;
  end if;
  select s.lo, s.hi into v_lo, v_hi from public._sleepover_period_own_span(new, public.my_employee_id()) s;
  if v_lo is null then
    raise exception 'Active time can only be logged on a sleepover shift rostered to you.' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' and new.end_ts is not null then
    raise exception 'Start active time first, then end it: a period cannot be logged already finished.' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' and new.start_ts > now() + interval '5 minutes' then
    raise exception 'Active time cannot be logged before the shift has begun.' using errcode = '22023';
  end if;
  if new.start_ts < v_lo or new.start_ts >= v_hi or (new.end_ts is not null and new.end_ts > v_hi) then
    v_tz := public.tenant_tz(new.tenant_id);
    raise exception 'Active time must be within the shift (% to %).',
      to_char(v_lo at time zone v_tz, 'DD Mon HH24:MI'), to_char(v_hi at time zone v_tz, 'DD Mon HH24:MI')
      using errcode = '22023';
  end if;

  -- one period at a time per shift: two sent at once wait for each other, and the second then sees the first
  perform pg_advisory_xact_lock(hashtextextended('sleepover_periods:' || coalesce(new.shift_id, new.coverage_shift_id)::text, 0));
  if exists (select 1 from public.sleepover_periods p
              where p.id <> new.id
                and p.shift_id is not distinct from new.shift_id
                and p.coverage_shift_id is not distinct from new.coverage_shift_id
                and p.start_ts < coalesce(new.end_ts, 'infinity'::timestamptz)
                and coalesce(p.end_ts, 'infinity'::timestamptz) > new.start_ts) then
    raise exception 'This active time overlaps another period on the shift (or one is still open): end that one first.'
      using errcode = '22023';
  end if;
  return null;
end $$;
revoke all on function public.tg_sleepover_period_worker_guard() from public, anon, authenticated;
comment on function public.tg_sleepover_period_worker_guard() is
  'sleepover_periods AFTER INSERT/UPDATE, workers only: the shift is a sleepover rostered to them; inserted open; starts '
  'within the shift (organisation time zone), not before it has begun; overlaps no other period on the shift, open or '
  'closed, on insert and on close, under a per-shift lock (SEC2 F3).';

drop trigger if exists trg_sleepover_period_clamp on public.sleepover_periods;
create trigger trg_sleepover_period_clamp
  before insert or update on public.sleepover_periods
  for each row execute function public.tg_sleepover_period_clamp();

drop trigger if exists trg_sleepover_period_worker_guard on public.sleepover_periods;
create trigger trg_sleepover_period_worker_guard
  after insert or update on public.sleepover_periods
  for each row execute function public.tg_sleepover_period_worker_guard();
