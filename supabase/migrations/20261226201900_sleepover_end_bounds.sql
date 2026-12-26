-- Q65B: a manager's end of a sleepover active period stays within the shift and overlaps no other period on it.
--
-- record_sleepover_period_end (Q65, 20261226182900) checked only that the end was after the start, not in the future
-- and within 12 hours. SEC2's guard, which keeps a period within its shift and refuses one that overlaps another
-- (20261224095600), runs for workers only. So a manager could record an end hours after the shift ended (paid as
-- active time), or close a stale open period that a closed correction already covers (that time paid twice).
--
-- Now record_sleepover_period_end:
--   * records an end after the shift's end at the shift's end (organisation time zone), as SEC2 keeps a worker's
--     (_sleepover_period_own_span); a period not on a sleepover shift rostered to its worker is refused;
--   * refuses an end that makes the period overlap another on the same shift, open or closed, whoever logged it,
--     under SEC2's per-shift lock. The lock and the overlap rule move out of tg_sleepover_period_worker_guard into
--     _sleepover_period_overlaps, which the guard and this function both call: one copy of the rule.
-- The 12-hour limit goes: the shift's end bounds the period. Patched in place (LF-normalised, each text once, skipped
-- when applied). Lands with Q65, right after it.

-- SEC2's rule (from tg_sleepover_period_worker_guard): whether another period on the same shift overlaps this one,
-- open or closed, whoever logged it, under a lock on the shift so two writes at once cannot both pass.
create or replace function public._sleepover_period_overlaps(_p public.sleepover_periods)
returns boolean language plpgsql volatile set search_path to 'public', 'pg_catalog' as $$
begin
  -- one period at a time per shift: two sent at once wait for each other, and the second then sees the first
  perform pg_advisory_xact_lock(hashtextextended('sleepover_periods:' || coalesce(_p.shift_id, _p.coverage_shift_id)::text, 0));
  return exists (select 1 from public.sleepover_periods p
                  where p.id <> _p.id
                    and p.shift_id is not distinct from _p.shift_id
                    and p.coverage_shift_id is not distinct from _p.coverage_shift_id
                    and p.start_ts < coalesce(_p.end_ts, 'infinity'::timestamptz)
                    and coalesce(p.end_ts, 'infinity'::timestamptz) > _p.start_ts);
end $$;
revoke all on function public._sleepover_period_overlaps(public.sleepover_periods) from public, anon, authenticated;

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 1. SEC2's guard calls the shared rule
      (1, 'public.tg_sleepover_period_worker_guard()',
$o1$  -- one period at a time per shift: two sent at once wait for each other, and the second then sees the first
  perform pg_advisory_xact_lock(hashtextextended('sleepover_periods:' || coalesce(new.shift_id, new.coverage_shift_id)::text, 0));
  if exists (select 1 from public.sleepover_periods p
              where p.id <> new.id
                and p.shift_id is not distinct from new.shift_id
                and p.coverage_shift_id is not distinct from new.coverage_shift_id
                and p.start_ts < coalesce(new.end_ts, 'infinity'::timestamptz)
                and coalesce(p.end_ts, 'infinity'::timestamptz) > new.start_ts) then
$o1$,
$n1$  -- one period at a time per shift, under a lock on the shift (_sleepover_period_overlaps, shared with
  -- record_sleepover_period_end, Q65B)
  if public._sleepover_period_overlaps(new) then
$n1$),
      -- 2. the manager's end: within the shift, and over no other period
      (2, 'public.record_sleepover_period_end(uuid,timestamptz,text)',
$o2$declare v_uid uuid := auth.uid(); v_tenant uuid; v_reason text := btrim(coalesce(_reason, '')); p public.sleepover_periods;
$o2$,
$n2$declare v_uid uuid := auth.uid(); v_tenant uuid; v_reason text := btrim(coalesce(_reason, '')); p public.sleepover_periods;
  v_lo timestamptz; v_hi timestamptz; v_end timestamptz; v_closed public.sleepover_periods;
$n2$),
      (3, 'public.record_sleepover_period_end(uuid,timestamptz,text)',
$o3$  if _end_ts is null or _end_ts <= p.start_ts or _end_ts > now() or _end_ts > p.start_ts + interval '12 hours' then
    raise exception 'sleepover_period_end_invalid: the end is after the start (%), within 12 hours of it, and not in the future', p.start_ts
      using errcode = 'check_violation';
  end if;
$o3$,
$n3$  -- Q65B: within the shift, as SEC2 keeps a worker's period: an end after the shift's end is recorded at the shift's end
  select s.lo, s.hi into v_lo, v_hi from public._sleepover_period_own_span(p, p.employee_id) s;
  if v_hi is null then
    raise exception 'sleepover_period_not_on_shift: this period is not on a sleepover shift rostered to its worker' using errcode = 'check_violation';
  end if;
  v_end := least(_end_ts, v_hi);
  if _end_ts is null or v_end <= p.start_ts or _end_ts > now() then
    raise exception 'sleepover_period_end_invalid: the end is after the start (%) and not in the future (an end after the shift is recorded at its end, %)', p.start_ts, v_hi
      using errcode = 'check_violation';
  end if;
  -- nor over another period on the shift, open or closed, whoever logged it (SEC2's rule, under its lock): no time is
  -- paid twice
  v_closed := p;
  v_closed.end_ts := v_end;
  if public._sleepover_period_overlaps(v_closed) then
    raise exception 'sleepover_period_overlaps: this active time overlaps another period on the shift (or one still open): end that one first; a period logged twice is not closed (ask support to remove it)'
      using errcode = 'check_violation';
  end if;
$n3$),
      (4, 'public.record_sleepover_period_end(uuid,timestamptz,text)',
$o4$  update public.sleepover_periods set end_ts = _end_ts,
$o4$,
$n4$  update public.sleepover_periods set end_ts = v_end,
$n4$),
      (5, 'public.record_sleepover_period_end(uuid,timestamptz,text)',
$o5$jsonb_build_object('end_ts', _end_ts, 'reason', v_reason));$o5$,
$n5$jsonb_build_object('end_ts', v_end, 'end_asked', _end_ts, 'reason', v_reason));$n5$),
      (6, 'public.record_sleepover_period_end(uuid,timestamptz,text)',
$o6$return jsonb_build_object('id', _period_id, 'end_ts', _end_ts, 'in_closed_run'$o6$,
$n6$return jsonb_build_object('id', _period_id, 'end_ts', v_end, 'in_closed_run'$n6$)
    ) as t(ord, sig, old, new)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    r.old := replace(r.old, E'\r\n', E'\n');
    r.new := replace(r.new, E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    -- already applied: the new text once, and the old text only where the new text itself holds it
    continue when m = 1 and n = (length(r.new) - length(replace(r.new, r.old, ''))) / length(r.old);
    if n <> 1 then
      raise exception 'Q65B: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;
