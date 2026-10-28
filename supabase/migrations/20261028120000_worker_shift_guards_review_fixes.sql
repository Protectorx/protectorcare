-- Worker shift guards, round 2: the fixes from the adversarial review of 20261028100000, as a FORWARD
-- migration. 20261028100000 is applied in production (recorded 20261028010611), so it stays as it was
-- and this one moves the database to the reviewed rules.
--
-- What changes, and why (each was a way around the guard, or a wrong answer):
--   1. A shift's worker must belong to the shift's organisation (new trigger client_shift_employee_tenant).
--   2. No "it already overlapped" allowance: with two rows moved in one statement or transaction each
--      excused the other. Every booking is checked against the rows as they will commit.
--   3. A change of billing item or service type is a booking (re-billing one of a group pair as 1:1).
--   4. Group activity is decided by the NDIS ITEM only (or, for an aged-care line, the organisation's own
--      active price guide that day). client_shifts.service_type = 'group' is the umbrella fee tier, which
--      care-plan uploads set for 1:1 items in registration group 0136; and the old price-guide lookup read
--      every tenant's guide. is_group_support and _worker_shift_clash therefore gain a tenant (and date),
--      and every check is scoped to the shift's organisation.
--   5. Screening gate: cancel/complete -> move -> reinstate, insert-as-cancelled -> reinstate, and
--      in_progress -> move -> scheduled are screened (client and SIL coverage shifts); the triggers fire on
--      status too.
--   6. A shift whose start equals its end can't be booked (its span is empty, so it could never clash).
--   7. The worker's offer accept, the portal auto-matcher and the shift import use the guard's rule
--      (overnight spans); the import's trial insert runs the deferred guard. Their bodies on main were
--      checked: only the clash test (and the import's trial) differ.
--   8. The shift-swap check (_swap_blocker, 20261028110000) follows rules 4 and 6, then the superseded
--      overloads is_group_support(text, text) and _worker_shift_clash(..., tsrange) are dropped — nothing
--      calls them any more.
--
-- The two triggers that already exist (client_shift_worker_no_overlap, client_shift_expire_offers) are
-- dropped and re-created in the same transaction, so the table is never without them at commit.
-- Production had 0 overlapping pairs, 0 cross-organisation assignments and 0 equal-time shifts when the
-- review was written; the apply pre-check re-confirms all three.

-- Design notes (from a read of every client_shifts write path, then an adversarial review):
--   * The overlap guard is a DEFERRABLE INITIALLY DEFERRED constraint trigger: decide_shift_swap moves
--     two workers with two UPDATEs, so mid-transaction the target briefly holds both shifts. The check
--     runs at commit, against the rows as they will be committed.
--   * It checks a new booking: an insert, a change of worker, day, hours or billing item, or a shift
--     coming back to life (cancelled/sick → live). Completing, approving, locking or annotating a shift
--     is not re-checked, so an overlap older than this guard can't block that work. Production had none
--     when this was written (0 overlapping pairs, 0 cross-organisation assignments, 0 equal-time shifts).
--   * Every booking is checked against the other rows as they will commit — there is deliberately no
--     "it already overlapped" allowance: with two rows moved in one statement each would excuse the other.
--   * An advisory lock per worker serialises concurrent checks under READ COMMITTED (PostgREST and every
--     RPC here): each check sees the other's committed row.
--   * Live = not cancelled and not 'sick' (a worker off sick isn't attending; the RPC pre-checks already
--     treat 'sick' this way). Spans are public.shift_span(): overnight when end < start, back-to-back
--     shifts don't overlap. A shift whose end equals its start is refused when booked (its span is empty,
--     so it could never clash — billing already treats equal times as a data-entry slip).
--   * Group activity = the billing ITEM (NDIS 04_102–106_0136_6_1, 04_600–604_0104_6_1), or for an
--     aged-care shift without an NDIS item, its service code whose name in the organisation's own active
--     price guide says group. Not client_shifts.service_type = 'group': on NDIS shifts that column holds
--     the umbrella fee tier, which care-plan uploads set to 'group' for 1:1 items in registration group 0136.
--   * Everything is scoped to the shift's organisation: another organisation's rows never block, and
--     never appear in a message.
--   * No demo-data exemption: the demo seed never double-books a worker, and an exemption keyed on a
--     column users can set would be a bypass.
--   * Function bodies redefined here (_roster_flags, tg_shift_screening_gate,
--     tg_sil_coverage_screening_gate, _respond_shift_offer_as, _mportal_offer_next,
--     migration_import_shifts) were checked identical to production (comments aside) first; only the
--     lines named in their comments change.

-- ── shared helpers ──────────────────────────────────────────────────────────────────────────────

create or replace function public.is_group_support(_tenant uuid, _on date, _item text, _service_type text)
returns boolean
language sql
stable
set search_path = public, pg_catalog
as $$
  select case
    -- An NDIS line decides by its item. Registration group 0136 alone is NOT enough: it also holds 1:1
    -- items (04_450_0136_1_1, intensive behaviour supports; 04_049_0136_1_1).
    when nullif(btrim(coalesce(_item, '')), '') is not null
      then _item ~ '^04_(10[2-6]_0136|60[0-4]_0104)_6_1$'
    -- An aged-care line: its service code, in the organisation's own price guide in force that day.
    else coalesce(_service_type, '') <> '' and exists (
      select 1 from public.sah_price_guide g
       where g.tenant_id = _tenant and g.service_code = _service_type and g.is_active
         and g.effective_from <= _on and (g.effective_to is null or g.effective_to >= _on)
         and g.service_name ~* '\mgroup\M')
  end;
$$;
revoke all on function public.is_group_support(uuid, date, text, text) from public, anon;
grant execute on function public.is_group_support(uuid, date, text, text) to authenticated;

-- The worker's first live shift in the organisation whose span overlaps the given one, or no row.
-- `_exclude` is the shift being checked. Internal: the guard, the flags and the RPCs below call it as
-- the definer; worker_shift_clash wraps it with access checks for the app.
create or replace function public._worker_shift_clash(
  _tenant uuid, _employee uuid, _shift_date date, _start time, _end time, _exclude uuid,
  _item text, _service_type text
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
   where cs.tenant_id = _tenant
     and cs.employee_id = _employee
     and cs.id is distinct from _exclude
     and coalesce(cs.status, '') not in ('cancelled', 'sick')
     and cs.start_time is not null and cs.end_time is not null
     -- ±1 day covers overnight spans either way and keeps idx_client_shifts_employee usable.
     and cs.shift_date between _shift_date - 1 and _shift_date + 1
     and public.shift_span(cs.shift_date, cs.start_time, cs.end_time) && public.shift_span(_shift_date, _start, _end)
     and not (public.is_group_support(_tenant, cs.shift_date, cs.ndis_support_item_number, cs.service_type)
              and public.is_group_support(_tenant, _shift_date, _item, _service_type))
   order by cs.shift_date, cs.start_time
   limit 1;
$$;
revoke all on function public._worker_shift_clash(uuid, uuid, date, time, time, uuid, text, text) from public, anon, authenticated;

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
declare v record; v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if not public.is_tenant_staff(auth.uid())
     or not exists (select 1 from public.employees e where e.id = _employee_id and e.tenant_id = v_tenant) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select * into v from public._worker_shift_clash(v_tenant, _employee_id, _shift_date, _start, _end, _exclude_shift_id, _item, _service_type);
  if v.shift_id is null then return null; end if;
  return jsonb_build_object('shift_id', v.shift_id, 'shift_date', v.shift_date,
                            'start_time', v.start_time, 'end_time', v.end_time, 'client_name', v.client_name);
end $$;
revoke all on function public.worker_shift_clash(uuid, date, time, time, uuid, text, text) from public, anon;
grant execute on function public.worker_shift_clash(uuid, date, time, time, uuid, text, text) to authenticated;

-- ── 1. a shift's worker is one of the organisation's own ──────────────────────────────────────────

-- PRTCAS subcontractors' workers are employees of the PRTCAS tenant (tg_subcontractor_space_rows), so
-- there is no legitimate cross-organisation assignment. Sorts before client_shift_no_overlap, so a
-- foreign worker is refused before any other rule can name them.
create or replace function public.tg_client_shift_employee_tenant()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if new.employee_id is not null and not exists (
       select 1 from public.employees e where e.id = new.employee_id and e.tenant_id = new.tenant_id) then
    raise exception 'That worker isn''t part of this organisation, so they can''t be rostered on its shifts.'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.tg_client_shift_employee_tenant() from public, anon, authenticated;

drop trigger if exists client_shift_employee_tenant on public.client_shifts;
create trigger client_shift_employee_tenant
  before insert or update of employee_id, tenant_id on public.client_shifts
  for each row execute function public.tg_client_shift_employee_tenant();

-- ── 2. worker double-booking guard ──────────────────────────────────────────────────────────────

create or replace function public.tg_client_shift_worker_no_overlap()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  r public.client_shifts;
  v record;
begin
  -- Deferred to commit: the row may have changed again, or gone, since this event was queued.
  -- Check what will actually commit.
  select * into r from public.client_shifts where id = new.id;
  if not found or r.employee_id is null
     or coalesce(r.status, '') in ('cancelled', 'sick')
     or r.start_time is null or r.end_time is null then
    return null;
  end if;

  -- Only a new booking is checked: anything else (complete, approve, lock, notes) is not.
  if tg_op = 'UPDATE'
     and new.employee_id is not distinct from old.employee_id
     and new.shift_date is not distinct from old.shift_date
     and new.start_time is not distinct from old.start_time
     and new.end_time is not distinct from old.end_time
     and new.ndis_support_item_number is not distinct from old.ndis_support_item_number  -- group ↔ 1:1
     and new.service_type is not distinct from old.service_type
     and not (coalesce(old.status, '') in ('cancelled', 'sick') and coalesce(new.status, '') not in ('cancelled', 'sick')) then
    return null;
  end if;

  if r.start_time = r.end_time then
    raise exception '%', format(
      'A shift can''t start and end at the same time (%s). Set its real hours before rostering a worker.',
      to_char(r.start_time, 'HH24:MI'));
  end if;

  -- Serialise checks for this worker: a concurrent booking commits first and is then seen here.
  perform pg_advisory_xact_lock(hashtextextended('client_shifts:worker:' || r.employee_id::text, 0));

  select * into v from public._worker_shift_clash(r.tenant_id, r.employee_id, r.shift_date, r.start_time, r.end_time, r.id,
                                                  r.ndis_support_item_number, r.service_type);
  if v.shift_id is not null then
    raise exception '%', format(
      'This worker already has a shift at that time (%s %s to %s%s). A worker can only be on one shift at a time — move or reassign one of them. Group activities may overlap only when both shifts bill a group-activity item.',
      to_char(v.shift_date, 'Dy DD Mon'), to_char(v.start_time, 'HH24:MI'), to_char(v.end_time, 'HH24:MI'),
      coalesce(', with ' || v.client_name, ''));
  end if;
  return null;
end $$;
revoke all on function public.tg_client_shift_worker_no_overlap() from public, anon, authenticated;

drop trigger if exists client_shift_worker_no_overlap on public.client_shifts;
create constraint trigger client_shift_worker_no_overlap
  after insert or update of employee_id, shift_date, start_time, end_time, status, ndis_support_item_number, service_type
  on public.client_shifts
  deferrable initially deferred
  for each row
  execute function public.tg_client_shift_worker_no_overlap();

-- ── 3. screening gate: date moves and revivals are bookings ─────────────────────────────────────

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
    -- A visit already under way was screened at check-in on its real day; re-dating it fixes the record.
    if old.status = 'in_progress' and new.status = 'in_progress' then return new; end if;
    -- Same worker, same day, on a shift that was already a live booking: not an assignment (notes,
    -- status, billing edits). A shift coming back from cancelled or completed, or from an in-progress
    -- visit, is a booking again and is screened — otherwise cancel → move → reinstate gets around it.
    if new.shift_date is not distinct from old.shift_date
       and coalesce(old.status, '') not in ('cancelled', 'completed', 'in_progress') then
      return new;
    end if;
  end if;

  v_reason := public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date));
  if v_reason is not null then
    raise exception 'Cannot roster this worker: % (screening gate — no role may override; renew the document or choose another worker)',
      v_reason using errcode = '23514';
  end if;
  return new;
end $$;

create or replace trigger trg_shift_screening_gate
  before insert or update of employee_id, shift_date, status on public.client_shifts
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
  -- Same worker, same day, already a live booking: not an assignment. Coming back from cancelled or
  -- completed is a booking again.
  if tg_op = 'UPDATE' and new.employee_id is not distinct from old.employee_id
     and new.shift_date is not distinct from old.shift_date
     and coalesce(old.status, '') not in ('cancelled', 'completed') then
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
  before insert or update of employee_id, shift_date, status on public.sil_coverage_shifts
  for each row execute function public.tg_sil_coverage_screening_gate();

-- ── 4. withdraw pending offers for a filled, moved, cancelled or completed shift ────────────────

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

drop trigger if exists client_shift_expire_offers on public.client_shifts;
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

-- ── 5. the same rule in the award checks, the offer paths and the shift import ─────────────────

-- _roster_flags: unchanged from production apart from start/end/status/item/service type carried
-- through `sh`, and the worker_overlap branch (blocking, so a double-booked week can't be published).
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
  -- double-booked: the same rule as client_shift_worker_no_overlap, so an overlap that predates the
  -- guard is flagged on both of its shifts.
  select w.id, w.employee_id, w.shift_date, 'worker_overlap', 'block',
         format('Overlaps this worker’s %s shift %s–%s%s — a worker can only be on one shift at a time.',
                to_char(c.shift_date, 'Dy DD Mon'), to_char(c.start_time, 'HH24:MI'), to_char(c.end_time, 'HH24:MI'),
                coalesce(' with ' || c.client_name, ''))
    from wk w
    cross join lateral public._worker_shift_clash(_tenant, w.employee_id, w.shift_date, w.start_time, w.end_time, w.id,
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


-- _respond_shift_offer_as: unchanged from production except the "already booked" check, which now uses
-- the guard's rule (it compared same-day times only, so an overnight clash passed here and failed at commit).
CREATE OR REPLACE FUNCTION public._respond_shift_offer_as(v_emp uuid, v_uid uuid, p_offer_id uuid, p_accept boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare o public.shift_offers; s public.client_shifts;
        v_bucket uuid; v_code text; v_est numeric; v_hours numeric;
begin
  select * into o from public.shift_offers where id = p_offer_id for update;
  if not found then raise exception 'offer not found'; end if;
  if v_emp is null or o.offered_to_employee_id <> v_emp then raise exception 'this offer is not addressed to you'; end if;
  if o.status <> 'pending' then raise exception 'this offer is no longer open (%).', o.status; end if;
  if o.expires_at is not null and o.expires_at <= now() then
    update public.shift_offers set status='expired', responded_at=now() where id=p_offer_id;
    raise exception 'this offer has expired';
  end if;

  if not p_accept then
    update public.shift_offers set status='declined', responded_at=now() where id=p_offer_id;
    perform public._so_notify(o.tenant_id, o.offered_by, 'Shift offer declined',
      'A worker declined a shift offer.', 'info', '/client-management');

    select * into s from public.client_shifts where id = o.shift_id;
    if s.id is not null and s.employee_id is null and s.status not in ('cancelled','completed')
       and not exists (select 1 from public.shift_offers p
                       where p.shift_id = o.shift_id and p.status = 'pending') then
      perform public._so_notify(o.tenant_id, o.offered_by, 'Shift still unfilled — all offers declined',
        format('Every offered worker declined the shift on %s. Broadcast to more workers or arrange cover.',
               to_char(s.shift_date, 'FMDay DD Mon')),
        'error', '/client-management');
      perform public._raise_shift_alert(o.tenant_id, s.id, s.client_id, null,
        'offers_all_declined', 'high', 'All shift offers declined',
        format('Shift on %s: every offered worker declined and no offers remain pending.', s.shift_date));
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (o.tenant_id, v_uid, 'shift_offers_all_declined', 'client_shift', s.id, '{}'::jsonb);
    end if;
    return jsonb_build_object('status','declined');
  end if;

  select * into s from public.client_shifts where id = o.shift_id for update;
  if not found then raise exception 'shift not found'; end if;

  if s.employee_id is not null or s.status in ('cancelled','completed') or coalesce(s.is_locked,false) then
    update public.shift_offers set status='expired', responded_at=now() where id=p_offer_id;
    raise exception 'this shift has already been filled';
  end if;
  if exists (select 1 from public.leave_requests l where l.employee_id=v_emp and l.status='approved'
              and s.shift_date between l.start_date and l.end_date) then
    raise exception 'you are on approved leave for this date';
  end if;
  -- The double-booking guard's own rule (overnight spans, group activities), so this refusal comes first.
  if exists (select 1 from public._worker_shift_clash(s.tenant_id, v_emp, s.shift_date, s.start_time, s.end_time, s.id,
                                                      s.ndis_support_item_number, s.service_type)) then
    raise exception 'you already have a shift booked at that time';
  end if;
  if public.worker_compliance_gap(v_emp, s.shift_date) is not null then
    raise exception 'a required compliance document is missing or expired — contact your coordinator';
  end if;

  update public.client_shifts set employee_id=v_emp, status='scheduled', updated_at=now() where id=s.id;
  update public.shift_offers set status='accepted', responded_at=now() where id=p_offer_id;
  update public.shift_offers set status='expired', responded_at=now()
    where shift_id=s.id and status='pending' and id<>p_offer_id;

  if coalesce(s.unit_price, 0) > 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
      - (s.shift_date + s.start_time))) / 3600.0)::numeric, 2);
    v_est := round(coalesce(v_hours, 0) * s.unit_price, 2);
    v_code := public.ndis_item_bucket_code(s.ndis_support_item_number);
    select b.id into v_bucket from public.funding_buckets b
    where b.client_id = s.client_id and b.segment = coalesce(s.segment, 'ndis')
      and coalesce(b.is_active, true)
      and (v_code is null or b.category_code = v_code)
    order by b.created_at limit 1;
    if v_bucket is not null and v_est > 0 then
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, shift_id, idempotency_key, description, created_by)
      values
        (o.tenant_id, s.client_id, v_bucket, 'commit', v_est,
         'shift', s.id, s.id, 'commit:shift:' || s.id::text, 'Roster commit (shift)', v_uid)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (o.tenant_id, v_uid, 'shift_offer_accepted', 'client_shift', s.id, jsonb_build_object('offer_id', p_offer_id, 'employee_id', v_emp));
  perform public._so_notify(o.tenant_id, o.offered_by, 'Shift offer accepted',
    format('%s accepted a shift on %s.', (select full_name from public.employees where id=v_emp), to_char(s.shift_date,'FMDay DD Mon')), 'success', '/client-management');
  return jsonb_build_object('status','accepted');
end; $function$;

-- _mportal_offer_next: unchanged from production except the free-worker filter, which now uses the guard's
-- rule (same-day only before), so the portal never offers to a worker whose accept would be refused.
CREATE OR REPLACE FUNCTION public._mportal_offer_next(_shift_id uuid, _by uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare s record; v_hrs numeric; v_emp uuid; v_user uuid; v_start timestamptz;
begin
  select cs.*, c.name as client_name into s from public.client_shifts cs left join public.clients c on c.id = cs.client_id
   where cs.id = _shift_id;
  if s.id is null or s.employee_id is not null or s.status not in ('scheduled', 'approved') then return null; end if;
  if exists (select 1 from public.shift_offers o where o.shift_id = s.id and o.status = 'pending') then return null; end if;
  v_hrs := public._mportal_hours(s.start_time, s.end_time);
  select e.id, e.user_id into v_emp, v_user
    from public.employees e
   where e.tenant_id = s.tenant_id and e.is_active and e.deleted_at is null
     and coalesce(e.onboarding_status, 'approved') = 'approved'
     and public.worker_compliance_gap(e.id, s.shift_date) is null
     and not exists (select 1 from public.shift_offers o where o.shift_id = s.id and o.offered_to_employee_id = e.id)
     and not exists (select 1 from public.leave_requests l
                      where l.employee_id = e.id and l.status = 'approved' and s.shift_date between l.start_date and l.end_date)
     and not exists (select 1 from public.worker_unavailability wu
                      where wu.employee_id = e.id
                        and ((wu.is_recurring and wu.day_of_week = extract(dow from s.shift_date)::int)
                             or (not wu.is_recurring and s.shift_date between wu.start_date and coalesce(wu.end_date, wu.start_date)))
                        and (wu.start_time is null or wu.end_time is null or (wu.start_time < s.end_time and wu.end_time > s.start_time)))
     -- The double-booking guard's own rule: never offer to a worker whose accept it would refuse.
     and not exists (select 1 from public._worker_shift_clash(s.tenant_id, e.id, s.shift_date, s.start_time, s.end_time, s.id,
                                                             s.ndis_support_item_number, s.service_type))
     and public._worker_capacity(e) - public._worker_week_hours(e.id, s.shift_date) >= v_hrs
   order by (select count(*) from public.client_shifts p
              where p.employee_id = e.id and p.client_id = s.client_id and p.status = 'completed'
                and p.shift_date > s.shift_date - 90) desc,
            public._worker_capacity(e) - public._worker_week_hours(e.id, s.shift_date) desc,
            e.full_name
   limit 1;
  if v_emp is null then
    perform public._mportal_notify_team(s.tenant_id, s.client_id, 'No worker available — ' || coalesce(s.client_name, 'client'),
      'Nobody eligible is free for ' || to_char(s.shift_date, 'Dy DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI')
        || '. Arrange cover or offer it on the job board.', 'warning', '/client-management');
    return null;
  end if;
  v_start := (s.shift_date + s.start_time) at time zone public.tenant_tz(s.tenant_id);
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, offered_by, status, expires_at, note)
  values (s.tenant_id, s.id, v_emp, _by, 'pending', least(now() + interval '24 hours', v_start), 'Requested by the client — matched on availability');
  perform public._notify_user(s.tenant_id, v_user, 'New shift offer',
    coalesce(s.client_name, 'A client') || ' · ' || to_char(s.shift_date, 'Dy DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI')
      || '–' || to_char(s.end_time, 'HH24:MI'), 'info', '/m/work');
  return v_emp;
end; $function$;

-- migration_import_shifts: unchanged from production except pass 3 (the guard's rule) and pass 4, which runs
-- the deferred guard inside its trial insert (a rolled-back subtransaction otherwise drops the check, and a
-- "valid" preview could fail as a whole at commit).
CREATE OR REPLACE FUNCTION public.migration_import_shifts(_rows jsonb, _commit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_today date;
  r jsonb; i int := 0; v_total int;
  v_client text; v_worker text; v_errs text[];
  v_client_id uuid; v_client_name text; v_employee_id uuid; v_worker_name text; v_cnt int;
  v_date date; v_start time; v_end time; v_status text; v_segment text; v_notes text; v_row_no int;
  x record; v_ids uuid[] := '{}'; v_id uuid; v_bad int; v_ndis_lookups int := 0;
begin
  if v_uid is null or v_tenant is null or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'not_authorised: only your organisation''s admins and managers can import shifts' using errcode = '42501';
  end if;
  if jsonb_typeof(_rows) is distinct from 'array' or jsonb_array_length(_rows) = 0 then
    raise exception 'no_rows: the file has no shifts to import' using errcode = '22023';
  end if;
  v_total := jsonb_array_length(_rows);
  if v_total > 2000 then raise exception 'too_many_rows: % rows (the limit is 2,000 per import — split the file)', v_total using errcode = '22023'; end if;
  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;

  drop table if exists pg_temp._shift_import;
  create temp table _shift_import (
    n int primary key, row_no int, client_id uuid, client_name text, employee_id uuid, worker_name text,
    shift_date date, start_time time, end_time time, status text, segment text, notes text, errors text[] not null default '{}'
  ) on commit drop;

  -- ── pass 1: parse and resolve each row ──
  for r in select value from jsonb_array_elements(_rows) loop
    i := i + 1;
    v_errs := '{}'; v_client_id := null; v_client_name := null; v_employee_id := null; v_worker_name := null;
    v_date := null; v_start := null; v_end := null;
    v_row_no := case when (r->>'row') ~ '^\d{1,7}$' then (r->>'row')::int else i end;
    v_client := nullif(btrim(coalesce(r->>'client', '')), '');
    v_worker := nullif(btrim(coalesce(r->>'worker', '')), '');

    if v_client is null then v_errs := v_errs || 'Client is required.'::text;
    else
      select count(*), min(c.id::text)::uuid, min(c.name) into v_cnt, v_client_id, v_client_name
        from public.clients c
       where c.tenant_id = v_tenant and c.deleted_at is null
         and c.external_id = v_client;
      -- NDIS numbers are stored encrypted: the shared resolver decrypts within this tenant.
      if v_cnt = 0 and public.normalize_ndis(v_client) is not null then
        v_client_id := public._resolve_client_by_ndis(v_tenant, v_client);
        if v_client_id is not null then
          v_cnt := 1; v_ndis_lookups := v_ndis_lookups + 1;
          select c.name into v_client_name from public.clients c where c.id = v_client_id;
        end if;
      end if;
      if v_cnt = 0 then
        select count(*), min(c.id::text)::uuid, min(c.name) into v_cnt, v_client_id, v_client_name
          from public.clients c
         where c.tenant_id = v_tenant and c.deleted_at is null and lower(btrim(c.name)) = lower(v_client);
      end if;
      if v_cnt = 0 then v_errs := v_errs || format('Client "%s" not found — import or create the client first, or use their NDIS number or external ID.', v_client);
        v_client_id := null;
      elsif v_cnt > 1 then v_errs := v_errs || format('%s clients match "%s" — use their NDIS number or external ID.', v_cnt, v_client);
        v_client_id := null;
      end if;
    end if;

    if v_worker is null then v_errs := v_errs || 'Worker is required.'::text;
    else
      select count(*), min(e.id::text)::uuid, min(e.full_name) into v_cnt, v_employee_id, v_worker_name
        from public.employees e
       where e.tenant_id = v_tenant and e.deleted_at is null
         and (lower(e.email) = lower(v_worker) or e.external_id = v_worker);
      if v_cnt = 0 then
        select count(*), min(e.id::text)::uuid, min(e.full_name) into v_cnt, v_employee_id, v_worker_name
          from public.employees e
         where e.tenant_id = v_tenant and e.deleted_at is null and lower(btrim(e.full_name)) = lower(v_worker);
      end if;
      if v_cnt = 0 then v_errs := v_errs || format('Worker "%s" not found — import the worker first, or use their email or external ID.', v_worker);
        v_employee_id := null;
      elsif v_cnt > 1 then v_errs := v_errs || format('%s workers match "%s" — use their email or external ID.', v_cnt, v_worker);
        v_employee_id := null;
      elsif not exists (select 1 from public.employees e where e.id = v_employee_id and coalesce(e.is_active, true)) then
        v_errs := v_errs || format('Worker "%s" is inactive.', v_worker_name);
      end if;
    end if;

    begin
      if (r->>'shift_date') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'bad'; end if;
      v_date := (r->>'shift_date')::date;
    exception when others then v_errs := v_errs || format('Date "%s" isn''t valid — use DD/MM/YYYY.', coalesce(r->>'shift_date', '')); v_date := null; end;
    begin
      if (r->>'start_time') !~ '^\d{2}:\d{2}$' then raise exception 'bad'; end if;
      v_start := (r->>'start_time')::time;
    exception when others then v_errs := v_errs || format('Start time "%s" isn''t valid — use 24-hour HH:MM.', coalesce(r->>'start_time', '')); v_start := null; end;
    begin
      if (r->>'end_time') !~ '^\d{2}:\d{2}$' then raise exception 'bad'; end if;
      v_end := (r->>'end_time')::time;
    exception when others then v_errs := v_errs || format('End time "%s" isn''t valid — use 24-hour HH:MM.', coalesce(r->>'end_time', '')); v_end := null; end;
    if v_start is not null and v_end is not null and v_start = v_end then
      v_errs := v_errs || 'Start and end time are the same.'::text;
    end if;

    v_status := lower(coalesce(nullif(btrim(r->>'status'), ''), 'scheduled'));
    if v_status not in ('scheduled', 'cancelled') then
      v_errs := v_errs || format('Status "%s" can''t be imported — use scheduled or cancelled (completed history is not importable yet).', r->>'status');
    end if;
    v_segment := lower(coalesce(nullif(btrim(r->>'segment'), ''), ''));
    if v_segment = '' then
      select coalesce(nullif(c.segment, ''), 'ndis') into v_segment from public.clients c where c.id = v_client_id;
      v_segment := coalesce(v_segment, 'ndis');
    elsif v_segment not in ('ndis', 'aged_care') then
      v_errs := v_errs || format('Segment "%s" isn''t valid — use ndis or aged_care.', r->>'segment');
    end if;
    v_notes := nullif(btrim(coalesce(r->>'notes', '')), '');
    if length(v_notes) > 2000 then v_errs := v_errs || 'Notes are longer than 2,000 characters.'::text; end if;

    if v_date is not null and v_status = 'scheduled' then
      if v_date < v_today then
        v_errs := v_errs || 'A scheduled shift can''t be in the past (past shifts aren''t importable yet).'::text;
      elsif v_date > v_today + 730 then
        v_errs := v_errs || 'The date is more than two years away.'::text;
      end if;
    end if;

    insert into _shift_import values (i, v_row_no, v_client_id, v_client_name, v_employee_id, v_worker_name,
                                      v_date, v_start, v_end, v_status, v_segment, v_notes, v_errs);
  end loop;

  -- ── pass 2: overlaps inside the file (non-cancelled rows) ──
  for x in
    select a.n, b.row_no as other, case when a.client_id = b.client_id then 'client' else 'worker' end as who
      from _shift_import a join _shift_import b on b.n < a.n
     where a.status <> 'cancelled' and b.status <> 'cancelled'
       and a.shift_date is not null and a.start_time is not null and a.end_time is not null
       and b.shift_date is not null and b.start_time is not null and b.end_time is not null
       and (a.client_id = b.client_id or a.employee_id = b.employee_id)
       and public.shift_span(a.shift_date, a.start_time, a.end_time) && public.shift_span(b.shift_date, b.start_time, b.end_time)
  loop
    update _shift_import set errors = errors || format('Overlaps row %s for the same %s.', x.other, x.who) where n = x.n;
  end loop;

  -- ── pass 3: the worker's existing shifts — the double-booking guard's own rule (the table's own rule covers the client) ──
  for x in
    select s.n, s.worker_name, cs.shift_date, cs.start_time, cs.end_time
      from _shift_import s
      cross join lateral public._worker_shift_clash(v_tenant, s.employee_id, s.shift_date, s.start_time, s.end_time, null, null, null) cs
     where s.status not in ('cancelled', 'sick') and s.employee_id is not null and s.shift_date is not null and s.start_time is not null and s.end_time is not null
  loop
    update _shift_import set errors = errors || format('%s already has a shift then (%s %s–%s).', x.worker_name, x.shift_date,
                                                      to_char(x.start_time, 'HH24:MI'), to_char(x.end_time, 'HH24:MI'))
     where n = x.n;
  end loop;

  -- ── pass 4: every database rule, by a trial insert that is always rolled back ──
  for x in select * from _shift_import where cardinality(errors) = 0 order by n loop
    begin
      -- The double-booking guard is deferred to commit; run it now so the trial sees it (undone with the trial).
      set constraints public.client_shift_worker_no_overlap immediate;
      insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, notes, created_by)
      values (v_tenant, x.client_id, x.employee_id, x.shift_date, x.start_time, x.end_time, x.status, x.segment, x.notes, v_uid::text);
      raise exception using message = '__shift_import_trial__';
    exception when others then
      if sqlerrm <> '__shift_import_trial__' then
        update _shift_import set errors = errors || public._shift_import_friendly(sqlerrm) where n = x.n;
      end if;
    end;
  end loop;

  select count(*) into v_bad from _shift_import where cardinality(errors) > 0;

  if _commit and v_bad = 0 then
    for x in select * from _shift_import order by n loop
      insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, notes, created_by)
      values (v_tenant, x.client_id, x.employee_id, x.shift_date, x.start_time, x.end_time, x.status, x.segment, x.notes, v_uid::text)
      returning id into v_id;
      v_ids := v_ids || v_id;
    end loop;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'data_import', 'client_shifts', null,
            jsonb_build_object('entity_type', 'shifts', 'total', v_total, 'created', cardinality(v_ids),
                               'shift_ids', to_jsonb(v_ids[1:500]), 'ids_truncated', cardinality(v_ids) > 500,
                               'ndis_lookups', v_ndis_lookups));
  end if;

  return jsonb_build_object(
    'committed', _commit and v_bad = 0,
    'total', v_total,
    'valid', v_total - v_bad,
    'invalid', v_bad,
    'created', cardinality(v_ids),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
                'row', s.row_no, 'client_id', s.client_id, 'client_name', s.client_name,
                'employee_id', s.employee_id, 'worker_name', s.worker_name,
                'shift_date', s.shift_date, 'start_time', to_char(s.start_time, 'HH24:MI'), 'end_time', to_char(s.end_time, 'HH24:MI'),
                'status', s.status, 'segment', s.segment, 'errors', to_jsonb(s.errors)) order by s.n), '[]'::jsonb)
             from _shift_import s));
end $function$;

-- ── 6. the shift-swap check follows the same rule; the superseded overloads go ──────────────────

-- _swap_blocker (20261028110000): the clash test is _worker_shift_clash's, scoped to the shift's
-- organisation, with the group decided by the billing item (rule 4) — plus the shift the worker gives up
-- in return, which is no longer theirs once the swap commits. A shift with no hours (start = end) can't
-- be taken (rule 6). Leave, inactive and compliance checks are unchanged.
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
  if s.start_time is not null and s.start_time = s.end_time then
    return 'the shift has no hours set (it starts and ends at ' || to_char(s.start_time, 'HH24:MI') || ')';
  end if;
  -- Same rule as _worker_shift_clash, plus the shift being given up in return.
  if s.start_time is not null and s.end_time is not null and exists (
       select 1 from public.client_shifts c
        where c.tenant_id = s.tenant_id
          and c.employee_id = _emp
          and c.id <> s.id and c.id is distinct from _giving_up
          and coalesce(c.status, '') not in ('cancelled', 'sick')
          and c.start_time is not null and c.end_time is not null
          and c.shift_date between s.shift_date - 1 and s.shift_date + 1
          and public.shift_span(c.shift_date, c.start_time, c.end_time) && public.shift_span(s.shift_date, s.start_time, s.end_time)
          and not (public.is_group_support(s.tenant_id, c.shift_date, c.ndis_support_item_number, c.service_type)
                   and public.is_group_support(s.tenant_id, s.shift_date, s.ndis_support_item_number, s.service_type))) then
    return v_name || ' already has a shift at that time';
  end if;
  if public.worker_compliance_gap(_emp, s.shift_date) is not null then
    return v_name || ': ' || public.worker_compliance_gap(_emp, s.shift_date);
  end if;
  return null;
end $$;
revoke all on function public._swap_blocker(uuid, uuid, uuid) from public, anon, authenticated;

-- Nothing calls these any more: the guard, the flags, the app's pre-check, the offer and import paths
-- and the swap check all use the tenant-scoped forms above.
drop function if exists public._worker_shift_clash(uuid, date, time, time, uuid, text, text, tsrange);
drop function if exists public.is_group_support(text, text);

-- ── self-check ──────────────────────────────────────────────────────────────────────────────────

do $$
begin
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.client_shifts'::regclass
                  and t.tgname = 'client_shift_worker_no_overlap' and t.tgdeferrable and t.tginitdeferred) then
    raise exception 'worker_shift_guards: client_shift_worker_no_overlap is missing or not deferred';
  end if;
  if pg_get_triggerdef((select oid from pg_trigger where tgrelid = 'public.client_shifts'::regclass
                         and tgname = 'trg_shift_screening_gate')) not like '%UPDATE OF employee_id, shift_date, status%' then
    raise exception 'worker_shift_guards: trg_shift_screening_gate does not fire on shift_date and status';
  end if;
  if pg_get_triggerdef((select oid from pg_trigger where tgrelid = 'public.sil_coverage_shifts'::regclass
                         and tgname = 'trg_sil_coverage_screening_gate')) not like '%UPDATE OF employee_id, shift_date, status%' then
    raise exception 'worker_shift_guards: trg_sil_coverage_screening_gate does not fire on shift_date and status';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.client_shifts'::regclass and tgname = 'client_shift_expire_offers')
     or not exists (select 1 from pg_trigger where tgrelid = 'public.client_shifts'::regclass and tgname = 'client_shift_employee_tenant') then
    raise exception 'worker_shift_guards: a client_shifts trigger is missing';
  end if;
  if position('_worker_shift_clash' in pg_get_functiondef('public._respond_shift_offer_as(uuid, uuid, uuid, boolean)'::regprocedure)) = 0
     or position('_worker_shift_clash' in pg_get_functiondef('public._mportal_offer_next(uuid, uuid)'::regprocedure)) = 0
     or position('client_shift_worker_no_overlap immediate' in pg_get_functiondef('public.migration_import_shifts(jsonb, boolean)'::regprocedure)) = 0 then
    raise exception 'worker_shift_guards: an offer or import path does not use the guard''s rule';
  end if;
  if to_regprocedure('public.is_group_support(text, text)') is not null
     or to_regprocedure('public._worker_shift_clash(uuid, date, time, time, uuid, text, text, tsrange)') is not null then
    raise exception 'worker_shift_guards: a superseded overload is still there';
  end if;
  if position('is_group_support(s.tenant_id' in pg_get_functiondef('public._swap_blocker(uuid, uuid, uuid)'::regprocedure)) = 0 then
    raise exception 'worker_shift_guards: _swap_blocker does not use the reviewed group rule';
  end if;
end $$;
