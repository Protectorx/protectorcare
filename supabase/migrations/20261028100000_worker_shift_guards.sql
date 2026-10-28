-- Worker shift guards — the database rules the Schedule (PR #66) pre-checks in the browser, so they hold
-- on every write path (the app, raw API calls, imports, RPCs, offline replay), not just the calendar.
--
--   1. A worker can't be booked on two overlapping shifts. The database already refused a CLIENT
--      overlap (client_shifts_no_client_overlap); nothing refused a WORKER overlap. One exception:
--      group activities, where one worker supports several participants at once and each participant
--      has their own row — allowed only when BOTH rows bill a group-support item.
--   2. The screening gate also binds when only the date moves (same worker, new day). It used to run
--      only when the worker changed, so a drag to a day after the worker's clearance lapsed slipped by.
--      Same fix for SIL coverage shifts, which share the gate's shape.
--   3. Pending shift offers are withdrawn (status 'expired') when the shift is filled, moved to another
--      day or time, cancelled or completed — workers no longer see, or try to accept, a stale offer.
--   4. Roster award checks get a blocking 'worker_overlap' flag, so any overlap that predates this
--      migration is visible before a week is published.
--
-- Design notes (from a read of every client_shifts write path):
--   * The overlap guard is a DEFERRABLE INITIALLY DEFERRED constraint trigger: decide_shift_swap moves
--     two workers with two UPDATEs, so mid-transaction the target briefly holds both shifts. The check
--     runs at commit, against the rows as they will be committed.
--   * It checks only an assignment, a move, or a shift coming back to life (cancelled/sick → live), and
--     ignores clashes that already overlapped the row before the change. Completing, approving, billing,
--     locking or annotating a shift never trips it, so an overlap older than this guard can't block
--     unrelated work. (Production had none when this was written: 0 overlapping pairs.)
--   * An advisory lock per worker serialises concurrent checks, so two simultaneous assignments of the
--     same worker can't both pass (each READ COMMITTED check sees the other's committed row).
--   * Live = not cancelled and not 'sick' (a worker off sick isn't attending; the RPC pre-checks
--     already treat 'sick' this way). Spans are public.shift_span(): overnight when end < start,
--     back-to-back shifts don't overlap, and a shift ending at its start is empty.
--   * No demo-data exemption: the demo seed never double-books a worker, and an exemption keyed on a
--     column users can set would be a bypass.
--   * Function bodies redefined here (_roster_flags, tg_shift_screening_gate,
--     tg_sil_coverage_screening_gate) were checked identical to production (comments aside) first.

-- ── shared helpers ──────────────────────────────────────────────────────────────────────────────

-- A group-support billing line: one worker with several participants at once. NDIS "Group Activities"
-- (standard 04_102–106_0136_6_1, high intensity 04_600–604_0104_6_1), an explicit service type 'group',
-- or an aged-care service whose price-guide name says group (e.g. social support – group). The NDIS
-- registration group 0136 alone is NOT enough: it also holds 1:1 items (04_450_0136_1_1, intensive
-- behaviour supports).
create or replace function public.is_group_support(_item text, _service_type text)
returns boolean
language sql
stable
set search_path = public, pg_catalog
as $$
  select coalesce(_item, '') ~ '^04_(10[2-6]_0136|60[0-4]_0104)_6_1$'
      or lower(coalesce(_service_type, '')) = 'group'
      or (coalesce(_service_type, '') <> ''
          and exists (select 1 from public.sah_price_guide g
                       where g.service_code = _service_type and g.service_name ~* '\mgroup\M'));
$$;
revoke all on function public.is_group_support(text, text) from public, anon;
grant execute on function public.is_group_support(text, text) to authenticated;

-- The worker's first live shift whose span overlaps the given one, or no row. `_exclude` is the shift
-- being checked; `_already` is the span the shift had before this change — a clash that already
-- overlapped it is pre-existing and not reported (so an edit that shrinks a legacy overlap is allowed).
-- Internal: the trigger and the flags call it as the definer; the RPC below wraps it with access checks.
create or replace function public._worker_shift_clash(
  _employee uuid, _shift_date date, _start time, _end time, _exclude uuid,
  _item text, _service_type text, _already tsrange default null
)
returns table (shift_id uuid, shift_date date, start_time time, end_time time, client_name text)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select cs.id, cs.shift_date, cs.start_time, cs.end_time, c.name
    from public.client_shifts cs
    left join public.clients c on c.id = cs.client_id
   where cs.employee_id = _employee
     and cs.id is distinct from _exclude
     and coalesce(cs.status, '') not in ('cancelled', 'sick')
     and cs.start_time is not null and cs.end_time is not null
     -- ±1 day covers overnight spans either way and keeps idx_client_shifts_employee usable.
     and cs.shift_date between _shift_date - 1 and _shift_date + 1
     and public.shift_span(cs.shift_date, cs.start_time, cs.end_time) && public.shift_span(_shift_date, _start, _end)
     and not (public.is_group_support(cs.ndis_support_item_number, cs.service_type)
              and public.is_group_support(_item, _service_type))
     and not (_already is not null
              and public.shift_span(cs.shift_date, cs.start_time, cs.end_time) && _already)
   order by cs.shift_date, cs.start_time
   limit 1;
$$;
revoke all on function public._worker_shift_clash(uuid, date, time, time, uuid, text, text, tsrange) from public, anon, authenticated;

-- For the app's pre-check (the Schedule's drag, Bulk edit and shift form): the same rule the database
-- enforces, so the message comes before the save. Staff of the worker's own organisation only.
create or replace function public.worker_shift_clash(
  _employee_id uuid, _shift_date date, _start time, _end time,
  _exclude_shift_id uuid default null, _item text default null, _service_type text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v record;
begin
  if not public.is_tenant_staff(auth.uid())
     or not exists (select 1 from public.employees e
                     where e.id = _employee_id and e.tenant_id = public.get_user_tenant_id(auth.uid())) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select * into v from public._worker_shift_clash(_employee_id, _shift_date, _start, _end, _exclude_shift_id, _item, _service_type);
  if v.shift_id is null then return null; end if;
  return jsonb_build_object('shift_id', v.shift_id, 'shift_date', v.shift_date,
                            'start_time', v.start_time, 'end_time', v.end_time, 'client_name', v.client_name);
end $$;
revoke all on function public.worker_shift_clash(uuid, date, time, time, uuid, text, text) from public, anon;
grant execute on function public.worker_shift_clash(uuid, date, time, time, uuid, text, text) to authenticated;

-- ── 1. worker double-booking guard ──────────────────────────────────────────────────────────────

create or replace function public.tg_client_shift_worker_no_overlap()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  r public.client_shifts;
  v record;
  v_already tsrange;
begin
  -- Deferred to commit: the row may have changed again, or gone, since this event was queued.
  -- Check what will actually commit.
  select * into r from public.client_shifts where id = new.id;
  if not found or r.employee_id is null
     or coalesce(r.status, '') in ('cancelled', 'sick')
     or r.start_time is null or r.end_time is null then
    return null;
  end if;

  if tg_op = 'UPDATE' then
    -- Only an assignment, a move, or a shift coming back to life is a new booking. Anything else
    -- (complete, approve, bill, lock, notes) is not re-checked.
    if new.employee_id is not distinct from old.employee_id
       and new.shift_date is not distinct from old.shift_date
       and new.start_time is not distinct from old.start_time
       and new.end_time is not distinct from old.end_time
       and not (coalesce(old.status, '') in ('cancelled', 'sick') and coalesce(new.status, '') not in ('cancelled', 'sick')) then
      return null;
    end if;
    -- Same worker, still live before: clashes that already overlapped the old span predate this change.
    if old.employee_id is not distinct from r.employee_id
       and coalesce(old.status, '') not in ('cancelled', 'sick')
       and old.start_time is not null and old.end_time is not null then
      v_already := public.shift_span(old.shift_date, old.start_time, old.end_time);
    end if;
  end if;

  -- Serialise checks for this worker: a concurrent assignment commits first and is then seen here.
  perform pg_advisory_xact_lock(hashtextextended('client_shifts:worker:' || r.employee_id::text, 0));

  select * into v from public._worker_shift_clash(r.employee_id, r.shift_date, r.start_time, r.end_time, r.id,
                                                  r.ndis_support_item_number, r.service_type, v_already);
  if v.shift_id is not null then
    raise exception '%', format(
      'This worker already has a shift at that time (%s %s to %s%s). A worker can only be on one shift at a time — move or reassign one of them. Group activities may overlap only when both shifts bill a group-support item.',
      to_char(v.shift_date, 'Dy DD Mon'), to_char(v.start_time, 'HH24:MI'), to_char(v.end_time, 'HH24:MI'),
      coalesce(', with ' || v.client_name, ''));
  end if;
  return null;
end $$;
revoke all on function public.tg_client_shift_worker_no_overlap() from public, anon, authenticated;

create constraint trigger client_shift_worker_no_overlap
  after insert or update of employee_id, shift_date, start_time, end_time, status
  on public.client_shifts
  deferrable initially deferred
  for each row
  execute function public.tg_client_shift_worker_no_overlap();

-- ── 2. screening gate binds on a same-worker date move ──────────────────────────────────────────

create or replace function public.tg_shift_screening_gate()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare v_reason text;
begin
  if new.employee_id is null then return new; end if;
  -- Historical/administrative edits of dead shifts are not assignments.
  if coalesce(new.status, '') in ('cancelled', 'completed') then return new; end if;
  if tg_op = 'UPDATE' and new.employee_id is not distinct from old.employee_id then
    -- Neither the worker nor the day changed: not an assignment (notes, status, billing edits).
    if new.shift_date is not distinct from old.shift_date then return new; end if;
    -- A visit already under way was screened at check-in on its real day; re-dating it fixes the record.
    if old.status = 'in_progress' and new.status = 'in_progress' then return new; end if;
  end if;

  v_reason := public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date));
  if v_reason is not null then
    raise exception 'Cannot roster this worker: % (screening gate — no role may override; renew the document or choose another worker)',
      v_reason using errcode = '23514';
  end if;
  return new;
end $$;

create or replace trigger trg_shift_screening_gate
  before insert or update of employee_id, shift_date on public.client_shifts
  for each row execute function public.tg_shift_screening_gate();

create or replace function public.tg_sil_coverage_screening_gate()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare v_reason text;
begin
  if new.employee_id is null then return new; end if;
  if new.status in ('cancelled', 'completed') then return new; end if;
  if tg_op = 'UPDATE' and new.employee_id is not distinct from old.employee_id
     and new.shift_date is not distinct from old.shift_date then
    return new;
  end if;
  v_reason := public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date));
  if v_reason is not null then
    raise exception 'Cannot roster this worker on the house: % (screening gate — no role may override)',
      v_reason using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;

create or replace trigger trg_sil_coverage_screening_gate
  before insert or update of employee_id, shift_date on public.sil_coverage_shifts
  for each row execute function public.tg_sil_coverage_screening_gate();

-- ── 3. withdraw pending offers for a filled, moved, cancelled or completed shift ────────────────

-- AFTER, so anything reacting to the expiry (mportal_reoffer → _mportal_offer_next) sees the shift as
-- it now is. The worker-accept path (_respond_shift_offer_as) updates the shift first, which expires
-- every pending offer including the one being accepted, then sets that offer to 'accepted' itself.
create or replace function public.tg_client_shift_expire_offers()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if (new.employee_id is not null and new.employee_id is distinct from old.employee_id)
     or (coalesce(new.status, '') in ('cancelled', 'completed') and new.status is distinct from old.status)
     or (new.shift_date, new.start_time, new.end_time) is distinct from (old.shift_date, old.start_time, old.end_time) then
    update public.shift_offers
       set status = 'expired', responded_at = now()
     where shift_id = new.id and status = 'pending';
  end if;
  return null;
end $$;
revoke all on function public.tg_client_shift_expire_offers() from public, anon, authenticated;

create trigger client_shift_expire_offers
  after update of employee_id, shift_date, start_time, end_time, status on public.client_shifts
  for each row execute function public.tg_client_shift_expire_offers();

-- Offers already left pending on shifts that are filled, cancelled or completed.
update public.shift_offers o
   set status = 'expired', responded_at = now()
  from public.client_shifts s
 where s.id = o.shift_id
   and o.status = 'pending'
   and (s.employee_id is not null or coalesce(s.status, '') in ('cancelled', 'completed'));

-- ── 4. 'worker_overlap' award check ──────────────────────────────────────────────────────────────

-- Unchanged from production apart from: start/end/status/item/service type carried through `sh`,
-- and the worker_overlap branch (blocking, so a double-booked week can't be published).
create or replace function public._roster_flags(_tenant uuid, _week_start date)
returns table(shift_id uuid, employee_id uuid, shift_date date, code text, severity text, message text)
language sql
stable
security definer
set search_path = public, pg_catalog
as $function$
  with sh as (
    select s.id, s.employee_id, s.shift_date, s.start_time, s.end_time, s.status,
           s.ndis_support_item_number as item, s.service_type,
           (s.shift_date + s.start_time) as st,
           (s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end) as en
      from public.client_shifts s
     where s.tenant_id = _tenant
       and s.shift_date between _week_start - 1 and _week_start + 7
       and coalesce(s.status, '') not in ('cancelled')
       and s.start_time is not null and s.end_time is not null
  ), dur as (
    select sh.*, extract(epoch from (en - st)) / 3600.0 as hrs,
           lag(en) over (partition by employee_id order by st) as prev_en,
           lag(shift_date) over (partition by employee_id order by st) as prev_date
      from sh
  ), wk as (select * from dur where shift_date between _week_start and _week_start + 6),
  daily as (
    select employee_id, shift_date, count(*) as n, sum(hrs) as hrs,
           extract(epoch from (max(en) - min(st))) / 3600.0 as span
      from wk where employee_id is not null group by employee_id, shift_date
  ), weekly as (
    select employee_id, sum(hrs) as hrs, (array_agg(id order by st desc))[1] as last_id
      from wk where employee_id is not null group by employee_id
  )
  -- rest between days
  select w.id, w.employee_id, w.shift_date, 'rest_break', 'block',
         format('Only %s h rest since the previous day’s shift — at least 10 h is required.', round((extract(epoch from (w.st - w.prev_en)) / 3600.0)::numeric, 1))
    from wk w
   where w.employee_id is not null and w.prev_en is not null and w.prev_date <> w.shift_date
     and w.st >= w.prev_en and w.st - w.prev_en < interval '10 hours'
  union all
  select w.id, w.employee_id, w.shift_date, 'broken_breaks', 'block',
         format('%s engagements on one day — a broken shift allows at most 2 breaks (3 engagements).', d.n)
    from wk w join daily d on d.employee_id = w.employee_id and d.shift_date = w.shift_date
   where d.n > 3
  union all
  select w.id, w.employee_id, w.shift_date, 'broken_span', 'block',
         format('The day’s work spans %s h — a broken shift must finish within 12 h of starting.', round(d.span::numeric, 1))
    from wk w join daily d on d.employee_id = w.employee_id and d.shift_date = w.shift_date
   where d.n > 1 and d.span > 12
  union all
  select w.id, w.employee_id, w.shift_date, 'daily_overtime', 'warn',
         format('%s h rostered this day — hours past 10 are overtime.', round(d.hrs::numeric, 1))
    from wk w join daily d on d.employee_id = w.employee_id and d.shift_date = w.shift_date
   where d.hrs > 10
  union all
  select k.last_id, k.employee_id, (select shift_date from wk where id = k.last_id), 'weekly_overtime', 'warn',
         format('%s h rostered this week — hours past 38 are overtime.', round(k.hrs::numeric, 1))
    from weekly k where k.hrs > 38
  union all
  select w.id, w.employee_id, w.shift_date, 'min_engagement', 'warn',
         format('%s h shift — paid as the 2 h minimum engagement.', round(w.hrs::numeric, 2))
    from wk w where w.employee_id is not null and w.hrs < 2
  union all
  select w.id, w.employee_id, w.shift_date, 'on_leave', 'block', 'Worker has approved leave this day.'
    from wk w
   where w.employee_id is not null and exists (
     select 1 from public.leave_requests l where l.employee_id = w.employee_id and l.status = 'approved'
        and w.shift_date between l.start_date and l.end_date)
  union all
  select w.id, w.employee_id, w.shift_date, 'compliance', 'block',
         'Worker can’t be rostered: ' || public.worker_compliance_gap(w.employee_id, w.shift_date) || '.'
    from wk w
   where w.employee_id is not null and public.worker_compliance_gap(w.employee_id, w.shift_date) is not null
  union all
  -- double-booked: the same rule as client_shift_worker_no_overlap, without the "already overlapped"
  -- allowance, so an overlap that predates the guard is flagged on both of its shifts.
  select w.id, w.employee_id, w.shift_date, 'worker_overlap', 'block',
         format('Overlaps this worker’s %s shift %s–%s%s — a worker can only be on one shift at a time.',
                to_char(c.shift_date, 'Dy DD Mon'), to_char(c.start_time, 'HH24:MI'), to_char(c.end_time, 'HH24:MI'),
                coalesce(' with ' || c.client_name, ''))
    from wk w
    cross join lateral public._worker_shift_clash(w.employee_id, w.shift_date, w.start_time, w.end_time, w.id,
                                                  w.item, w.service_type) c
   where w.employee_id is not null and coalesce(w.status, '') <> 'sick'
  union all
  select w.id, w.employee_id, w.shift_date, 'unavailable', 'warn',
         'Worker marked themselves unavailable' || coalesce(' (' || nullif(btrim(u.reason), '') || ')', '') || '.'
    from wk w
    join lateral (
      select wu.reason from public.worker_unavailability wu
       where wu.employee_id = w.employee_id
         and ((wu.is_recurring and wu.day_of_week = extract(dow from w.shift_date)::int)
              or (not wu.is_recurring and w.shift_date between wu.start_date and coalesce(wu.end_date, wu.start_date)))
         and (wu.start_time is null or wu.end_time is null
              or (w.st::time < wu.end_time and w.en::time > wu.start_time))
       limit 1) u on true
   where w.employee_id is not null
  union all
  -- not assigned
  select w.id, null, w.shift_date, 'unassigned', 'warn', 'No worker on this shift.'
    from wk w where w.employee_id is null;
$function$;

-- ── self-check ──────────────────────────────────────────────────────────────────────────────────

do $$
begin
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.client_shifts'::regclass
                  and t.tgname = 'client_shift_worker_no_overlap' and t.tgdeferrable and t.tginitdeferred) then
    raise exception 'worker_shift_guards: client_shift_worker_no_overlap is missing or not deferred';
  end if;
  if pg_get_triggerdef((select oid from pg_trigger where tgrelid = 'public.client_shifts'::regclass
                         and tgname = 'trg_shift_screening_gate')) not like '%UPDATE OF employee_id, shift_date%' then
    raise exception 'worker_shift_guards: trg_shift_screening_gate does not fire on shift_date';
  end if;
  if pg_get_triggerdef((select oid from pg_trigger where tgrelid = 'public.sil_coverage_shifts'::regclass
                         and tgname = 'trg_sil_coverage_screening_gate')) not like '%UPDATE OF employee_id, shift_date%' then
    raise exception 'worker_shift_guards: trg_sil_coverage_screening_gate does not fire on shift_date';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.client_shifts'::regclass and tgname = 'client_shift_expire_offers') then
    raise exception 'worker_shift_guards: client_shift_expire_offers is missing';
  end if;
end $$;
