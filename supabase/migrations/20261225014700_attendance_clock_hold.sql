-- SEC7A2: a pay hold on attendance whose clock times differ really holds, for every writer, and one open record per
-- worker is enforced by the database (follow-up to 20261224151000_attendance_server_clock, which must be applied first).
--
-- SEC7a held such a record by setting worked_hours to 0, with the server's hours in recorded_hours. But the server's
-- pay (_compute_shift_pay) and billing (_shift_supported_hours, _shift_billable_amount) read 0 as "no hours recorded"
-- and fell back to the clocked span or the roster, so a held record was still paid and billed. And the hold and the
-- one-open-record rule sat in the web path's trigger only, so the phone app's server functions went round both: a late
-- check-in on the web, then a check-in to another shift on the phone, could pay the same time twice.
--
-- Now:
--   * client_attendance.clock_times_held marks a held record, and clock_times_decided_at records when a manager decided
--     its times. A trigger for every writer (the web, the phone app's server functions, imports) holds a record on a
--     shift when its check-out is first set and the device's check-in (unless already decided) or check-out is more
--     than 10 minutes from the server's: worked_hours 0, the server's hours kept as recorded_hours. (A record with no
--     shift, a staff member's own from the Attendance tab, is not held: its times are decided on a shift's clock
--     alert, which it has none of.) Writes through the API cannot set or clear either column, nor change a held
--     record's times, hours, shift or client, nor the device's times, nor the check-in (or a set check-out) of a
--     record that carries the device's times: those are decided on the clock alert.
--   * _compute_shift_pay sends the shift to review ('clock_times_undecided') while a record it would pay is held;
--     _shift_supported_hours and _shift_billable_amount count a held shift as 0 hours (no roster fallback), and
--     bill_completed_shift refuses it ('clock_times_undecided') until the times are decided, and the hourly sweep
--     (bill_unbilled_completed_shifts) passes it over, so held shifts cannot crowd out billable ones. (The hold changes
--     only with the hours or the check-out, so the shift's charges reconcile as for any change of hours.)
--   * A record whose times are undecided cannot be locked (held, or still open with a check-in that differs): approving
--     its timesheet (review_timesheet, the Ops Inbox's approve and trim) is refused with 'clock_times_undecided', and
--     TS-01's auto-approval leaves its week for a manager.
--   * accept_device_clock_times releases the hold, records the decision, works the shift's pay out again and bills it
--     when the shift is completed, and keeps the over-roster prompt for the shift's other capped records. With nothing
--     left to decide it resolves the clock alert. A hold set later (say at the phone app's check-out) raises the alert
--     again.
--   * approve_hours_overrun passes over held records (refusing when only held ones are left).
--   * One open record per worker, except a group activity's (one worker, several participants at once, the only case
--     where a worker's shifts may overlap: is_group_support): a partial unique index over the records that are not a
--     group's, and the web and phone check-ins refuse a second open record unless both are a group's. The phone app's
--     refusal is 'checked_in_elsewhere:<the open shift>'. (Production pre-check, 2026-12-25: no employee had more
--     than one open record.)
-- Changed existing functions are patched in place by anchor, on their definitions normalised to LF (production keeps
-- many with CRLF): each anchor must occur exactly once, and each patch is checked afterwards, so other changes to them
-- are kept.

ALTER TABLE public.client_attendance ADD COLUMN IF NOT EXISTS clock_times_held boolean NOT NULL DEFAULT false;
ALTER TABLE public.client_attendance ADD COLUMN IF NOT EXISTS clock_times_decided_at timestamptz;
ALTER TABLE public.client_attendance ADD COLUMN IF NOT EXISTS is_group boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.client_attendance.clock_times_held IS
  'Pay and billing held: a check-in or check-out reached the server more than 10 minutes from the device''s time and no manager has decided which times to use (accept_device_clock_times). Set by the server only (20261225014700).';
COMMENT ON COLUMN public.client_attendance.clock_times_decided_at IS
  'When a manager decided this record''s clock times (accept_device_clock_times). Set by the server only (20261225014700).';
COMMENT ON COLUMN public.client_attendance.is_group IS
  'The record''s shift is a group activity (is_group_support), where a worker may be checked in to several shifts at once. Set by the server from the shift (20261225014700); records written before it read false.';

-- Whether a shift is a group activity (one worker, several participants at once). The attendance triggers call it for
-- API writes too, so it reads the shift as the server.
-- (Only for a shift of the caller's own organisation when a login calls it; server functions, with no login, read any.)
CREATE OR REPLACE FUNCTION public._attendance_shift_is_group(_shift_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT coalesce((SELECT public.is_group_support(cs.tenant_id, cs.shift_date, cs.ndis_support_item_number, cs.service_type)
                     FROM public.client_shifts cs
                    WHERE cs.id = _shift_id
                      AND (auth.uid() IS NULL OR cs.tenant_id = public.get_user_tenant_id(auth.uid()))), false)
$$;
REVOKE ALL ON FUNCTION public._attendance_shift_is_group(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public._attendance_shift_is_group(uuid) TO authenticated;

DROP INDEX IF EXISTS public.client_attendance_one_open_per_employee;
CREATE UNIQUE INDEX client_attendance_one_open_per_employee
  ON public.client_attendance (employee_id) WHERE check_out IS NULL AND employee_id IS NOT NULL AND NOT is_group;

-- The web path's stamp (20261224151000), without its own hold (it moves to tg_attendance_clock_hold below), with the
-- device's times written by it alone, a device-timed record's times kept against any API write, and a group
-- activity's records allowed open together.
CREATE OR REPLACE FUNCTION public.tg_attendance_server_clock()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_emp uuid; v_staff boolean;
BEGIN
  IF current_user IS DISTINCT FROM 'authenticated' THEN RETURN new; END IF;
  -- The device's times are written by this trigger only (on the writer's own records, below). A record that carries
  -- them keeps its check-in, and its check-out once set, against any API write: its times are decided on the clock
  -- alert (accept_device_clock_times), which is audited.
  IF tg_op = 'INSERT' THEN
    new.device_check_in := NULL;
    new.device_check_out := NULL;
  ELSE
    new.device_check_in := old.device_check_in;
    new.device_check_out := old.device_check_out;
    IF old.device_check_in IS NOT NULL THEN
      new.check_in := old.check_in;
      IF old.check_out IS NOT NULL THEN new.check_out := old.check_out; END IF;
    END IF;
  END IF;
  v_emp := public.my_employee_id();
  IF v_emp IS NULL THEN RETURN new; END IF;
  v_staff := public.is_tenant_staff(auth.uid());
  -- No one moves a record to or from their own employee record (that would launder times written as staff).
  IF tg_op = 'UPDATE' AND (old.employee_id IS NOT DISTINCT FROM v_emp) IS DISTINCT FROM (new.employee_id IS NOT DISTINCT FROM v_emp) THEN
    RAISE EXCEPTION 'attendance_owner_fixed' USING hint = 'A record cannot be moved to or from your own; ask another manager.';
  END IF;
  -- The office records and corrects other people's times; anyone's own times are the server's.
  IF v_staff AND new.employee_id IS DISTINCT FROM v_emp THEN
    RETURN new;
  END IF;

  IF NOT v_staff THEN
    -- A worker's record belongs to one of their own shifts, and stays there.
    IF tg_op = 'INSERT' THEN
      IF new.shift_id IS NULL THEN
        RAISE EXCEPTION 'shift_required' USING hint = 'Check in from the shift you are working.';
      END IF;
      -- trg_attendance_worker_guard's check, made first here so a colleague's shift is refused as such (42501) before
      -- any of this trigger's own refusals.
      IF (SELECT cs.employee_id FROM public.client_shifts cs WHERE cs.id = new.shift_id) IS DISTINCT FROM v_emp THEN
        RAISE EXCEPTION 'this shift is not rostered to you' USING errcode = '42501';
      END IF;
    END IF;
  END IF;
  -- Anyone's own record stays on its shift and client (a record taken off its shift would skip the hours cap).
  IF tg_op = 'UPDATE' THEN
    new.shift_id := old.shift_id;
    new.client_id := old.client_id;
  END IF;

  IF tg_op = 'INSERT' THEN
    IF new.check_out IS NOT NULL THEN
      RAISE EXCEPTION 'check_out_separately'
        USING hint = 'Check in when you start and check out when you finish; for a time you missed, add a manual entry for your manager to approve.';
    END IF;
    -- One record at a time, but for a group activity's (the unique index client_attendance_one_open_per_employee
    -- enforces it for every writer; this gives the web path a plain refusal first).
    IF EXISTS (SELECT 1 FROM public.client_attendance a
                WHERE a.employee_id = new.employee_id AND a.check_out IS NULL AND a.id IS DISTINCT FROM new.id
                  AND NOT (a.is_group AND public._attendance_shift_is_group(new.shift_id))) THEN
      RAISE EXCEPTION 'already_checked_in' USING hint = 'Check out of your other shift first.';
    END IF;
    new.device_check_in := new.check_in;
    new.check_in := now();
    new.device_check_out := NULL;
    new.worked_hours := NULL;
    new.recorded_hours := NULL;
    RETURN new;
  END IF;

  -- UPDATE: the server keeps its own times and hours.
  new.check_in := old.check_in;
  new.device_check_in := old.device_check_in;
  new.recorded_hours := old.recorded_hours;
  IF old.check_out IS NULL AND new.check_out IS NOT NULL THEN
    new.device_check_out := new.check_out;
    new.check_out := now();
    new.worked_hours := round((extract(epoch FROM (new.check_out - new.check_in)) / 3600.0)::numeric, 2);
  ELSE
    new.check_out := old.check_out;
    new.device_check_out := old.device_check_out;
    new.worked_hours := old.worked_hours;
  END IF;
  RETURN new;
END $$;
REVOKE ALL ON FUNCTION public.tg_attendance_server_clock() FROM public, anon, authenticated;

-- The hold, for every writer. Fires after attendance_clock_server_stamp (triggers fire in name order), so it sees the
-- server's times on the web path, and before attendance_roster_guard, so a held record is not capped as well.
CREATE OR REPLACE FUNCTION public.tg_attendance_clock_hold()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $$
BEGIN
  -- A record whose times are undecided is not locked (a timesheet's approval locks its rows): held, or still open with
  -- a check-in that differs (it would be held at its check-out, locked, and then could not be decided).
  IF tg_op = 'UPDATE' AND coalesce(new.is_locked, false) AND NOT coalesce(old.is_locked, false)
     AND (old.clock_times_held
          OR (old.check_out IS NULL AND old.shift_id IS NOT NULL AND old.clock_times_decided_at IS NULL
              AND abs(extract(epoch FROM (old.device_check_in - old.check_in))) > 600)) THEN
    RAISE EXCEPTION 'clock_times_undecided'
      USING hint = 'A record in this period is held because its clock times differ from the device''s: decide them on the shift''s "Clock time differs" alert first.';
  END IF;
  -- Whether the record's shift is a group activity, from the shift (never from the writer), on every write.
  new.is_group := new.shift_id IS NOT NULL AND public._attendance_shift_is_group(new.shift_id);
  -- Only server functions set or clear the hold and the decision, or change a held record's hours; a write through the
  -- API keeps them as they were.
  IF current_user = 'authenticated' THEN
    IF tg_op = 'INSERT' THEN
      new.clock_times_held := false;
      new.clock_times_decided_at := NULL;
    ELSE
      new.clock_times_held := old.clock_times_held;
      new.clock_times_decided_at := old.clock_times_decided_at;
      IF old.clock_times_held THEN
        new.worked_hours := old.worked_hours;
        new.recorded_hours := old.recorded_hours;
        new.check_in := old.check_in;
        new.check_out := old.check_out;
        -- kept on its shift, whose clock alert decides it
        new.shift_id := old.shift_id;
        new.client_id := old.client_id;
        new.is_group := old.is_group;
      END IF;
    END IF;
  END IF;
  -- When the check-out is first set, by whichever writer: a check-in that differs (unless its times were already
  -- decided) or a check-out that differs holds the record's pay and billing. Only a record on a shift: its times are
  -- decided on the shift's clock alert.
  IF new.check_out IS NOT NULL AND (tg_op = 'INSERT' OR old.check_out IS NULL) AND new.shift_id IS NOT NULL
     AND ((new.clock_times_decided_at IS NULL AND abs(extract(epoch FROM (new.device_check_in - new.check_in))) > 600)
          OR abs(extract(epoch FROM (new.device_check_out - new.check_out))) > 600) THEN
    new.clock_times_held := true;
    new.recorded_hours := coalesce(nullif(new.worked_hours, 0),
                                   round((extract(epoch FROM (new.check_out - new.check_in)) / 3600.0)::numeric, 2));
    new.worked_hours := 0;
  END IF;
  RETURN new;
END $$;
REVOKE ALL ON FUNCTION public.tg_attendance_clock_hold() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS attendance_clock_stamp_hold ON public.client_attendance;
CREATE TRIGGER attendance_clock_stamp_hold BEFORE INSERT OR UPDATE ON public.client_attendance
  FOR EACH ROW EXECUTE FUNCTION public.tg_attendance_clock_hold();

-- The clock alert (20261224151000), raised again whenever a record becomes held (for example at the phone app's
-- check-out of a late web check-in, or on a record staff moved to another shift).
CREATE OR REPLACE FUNCTION public.tg_attendance_clock_alert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_tz text; v_what text; v_device timestamptz; v_server timestamptz; v_text text;
BEGIN
  IF new.shift_id IS NULL THEN RETURN NULL; END IF;
  v_tz := public.tenant_tz(new.tenant_id);
  IF tg_op = 'INSERT' AND new.device_check_in IS NOT NULL THEN
    v_what := 'check-in'; v_device := new.device_check_in; v_server := new.check_in;
  ELSIF tg_op = 'UPDATE' AND new.device_check_out IS NOT NULL AND new.device_check_out IS DISTINCT FROM old.device_check_out THEN
    v_what := 'check-out'; v_device := new.device_check_out; v_server := new.check_out;
  END IF;
  IF v_what IS NOT NULL AND v_server IS NOT NULL AND abs(extract(epoch FROM (v_device - v_server))) > 600 THEN
    v_text := format('The device sent a %s of %s; it reached the server at %s (for example, sent late after being offline).',
                     v_what, to_char(v_device AT TIME ZONE v_tz, 'DD Mon HH24:MI'), to_char(v_server AT TIME ZONE v_tz, 'DD Mon HH24:MI'));
  ELSIF new.clock_times_held AND (tg_op = 'INSERT' OR NOT old.clock_times_held) THEN
    v_text := format('The record checked in at %s is held: its clock times differ from the device''s.',
                     to_char(new.check_in AT TIME ZONE v_tz, 'DD Mon HH24:MI'));
  ELSE
    RETURN NULL;
  END IF;
  BEGIN
    IF NOT public._raise_shift_alert(new.tenant_id, new.shift_id, new.client_id, new.employee_id,
             'clock_time_differs', 'medium', 'Clock time differs from the device',
             v_text || ' Pay and billing for it are held until a manager takes the device''s times or the server''s; check the worker was there first.') THEN
      UPDATE public.shift_alerts SET description = description || ' ' || v_text
       WHERE shift_id = new.shift_id AND alert_type = 'clock_time_differs' AND status = 'open';
    END IF;
  EXCEPTION WHEN others THEN NULL;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tg_attendance_clock_alert() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS attendance_clock_alert ON public.client_attendance;
CREATE TRIGGER attendance_clock_alert AFTER INSERT OR UPDATE OF check_in, check_out, device_check_in, device_check_out ON public.client_attendance
  FOR EACH ROW EXECUTE FUNCTION public.tg_attendance_clock_alert();

-- A manager decides the times on a shift's attendance (the clock_time_differs alert's actions): as 20261224151000,
-- for each record that is held or whose undecided times differ, and now also: the hold is released and the decision
-- recorded (a later check-out that differs is held again), the shift's pay is worked out again and the shift billed
-- when it is completed, an over-roster prompt is kept for the shift's other capped records, and with nothing left to
-- decide the clock alert is resolved rather than left open.
CREATE OR REPLACE FUNCTION public.accept_device_clock_times(_shift_id uuid, _notes text DEFAULT NULL, _use_server boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); s record; a record; v_in timestamptz; v_out timestamptz; v_n int := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT cs.id, cs.tenant_id, cs.employee_id, cs.client_id, cs.status::text AS status INTO s FROM public.client_shifts cs WHERE cs.id = _shift_id;
  IF s.id IS NULL THEN RAISE EXCEPTION 'shift not found'; END IF;
  IF s.tenant_id IS DISTINCT FROM public.get_user_tenant_id(v_uid)
     OR NOT (public.has_role(v_uid, 'manager'::app_role) OR public.has_role(v_uid, 'company_admin'::app_role) OR public.has_role(v_uid, 'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;
  IF s.employee_id IS NOT NULL AND s.employee_id = public.my_employee_id() THEN RAISE EXCEPTION 'not_your_own_shift'; END IF;
  -- The over-roster alert is resolved first, so the roster guard raises it again if the accepted hours are still over.
  UPDATE public.shift_alerts SET status = 'resolved', resolved_at = now(), resolved_by = v_uid,
         resolution_notes = CASE WHEN _use_server THEN 'Server times accepted' ELSE 'Device times accepted' END || '; hours worked out again'
   WHERE shift_id = _shift_id AND alert_type = 'hours_over_roster' AND status <> 'resolved';
  FOR a IN
    SELECT ca.* FROM public.client_attendance ca
     WHERE ca.shift_id = _shift_id AND ca.tenant_id = s.tenant_id
       AND (ca.clock_times_held
            OR (ca.clock_times_decided_at IS NULL
                AND ((ca.device_check_in IS NOT NULL AND abs(extract(epoch FROM (ca.device_check_in - ca.check_in))) > 600)
                     OR (ca.device_check_out IS NOT NULL AND ca.check_out IS NOT NULL AND abs(extract(epoch FROM (ca.device_check_out - ca.check_out))) > 600))))
     FOR UPDATE
  LOOP
    IF a.employee_id IS NOT NULL AND a.employee_id = public.my_employee_id() THEN RAISE EXCEPTION 'not_your_own_record'; END IF;
    IF coalesce(a.is_locked, false) THEN RAISE EXCEPTION 'attendance_locked'; END IF;
    IF coalesce(_use_server, false) THEN
      v_in := a.check_in;
      v_out := a.check_out;
    ELSE
      -- a check-in already decided keeps its decided time
      v_in := CASE WHEN a.clock_times_decided_at IS NOT NULL THEN a.check_in ELSE coalesce(a.device_check_in, a.check_in) END;
      v_out := CASE WHEN a.check_out IS NULL THEN NULL ELSE least(coalesce(a.device_check_out, a.check_out), a.check_out) END;
    END IF;
    IF NOT coalesce(_use_server, false) AND v_out IS NOT NULL AND v_out <= v_in THEN RAISE EXCEPTION 'device_times_out_of_order'; END IF;
    UPDATE public.client_attendance
       SET check_in = v_in, check_out = v_out,
           worked_hours = CASE WHEN v_out IS NULL THEN worked_hours ELSE round((extract(epoch FROM (v_out - v_in)) / 3600.0)::numeric, 2) END,
           recorded_hours = NULL, overrun_approved_at = NULL, overrun_approved_by = NULL,
           clock_times_held = false, clock_times_decided_at = now()
     WHERE id = a.id;
    INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    VALUES (s.tenant_id, v_uid, 'attendance_device_times_accepted', 'client_attendance', a.id,
            jsonb_build_object('check_in', a.check_in, 'check_out', a.check_out, 'worked_hours', a.worked_hours,
                               'recorded_hours', a.recorded_hours, 'held', a.clock_times_held),
            jsonb_build_object('check_in', v_in, 'check_out', v_out, 'times', CASE WHEN coalesce(_use_server, false) THEN 'server' ELSE 'device' END,
                               'notes', nullif(btrim(_notes), '')));
    v_n := v_n + 1;
  END LOOP;
  IF v_n = 0 THEN
    -- Nothing left to decide (staff corrected the times, or the record is gone): the alert is settled, not left open.
    IF EXISTS (SELECT 1 FROM public.shift_alerts WHERE shift_id = _shift_id AND alert_type = 'clock_time_differs' AND status <> 'resolved') THEN
      UPDATE public.shift_alerts SET status = 'resolved', resolved_at = now(), resolved_by = v_uid,
             resolution_notes = coalesce(nullif(btrim(_notes), ''), 'Nothing left to decide')
       WHERE shift_id = _shift_id AND alert_type = 'clock_time_differs' AND status <> 'resolved';
      RETURN jsonb_build_object('records', 0);
    END IF;
    RAISE EXCEPTION 'nothing_to_accept';
  END IF;
  UPDATE public.shift_alerts SET status = 'resolved', resolved_at = now(), resolved_by = v_uid,
         resolution_notes = coalesce(nullif(btrim(_notes), ''), CASE WHEN coalesce(_use_server, false) THEN 'Server times accepted' ELSE 'Device times accepted' END)
   WHERE shift_id = _shift_id AND alert_type = 'clock_time_differs' AND status <> 'resolved';
  -- Another record of the shift still held at the roster keeps its prompt.
  IF EXISTS (SELECT 1 FROM public.client_attendance x
              WHERE x.shift_id = _shift_id AND x.recorded_hours IS NOT NULL AND x.overrun_approved_at IS NULL AND NOT x.clock_times_held) THEN
    BEGIN
      PERFORM public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'hours_over_roster', 'medium', 'Hours over the roster — approval needed',
        'Recorded hours on this shift are over the roster. Billing and pay use the rostered hours until a manager approves the extra time.');
    EXCEPTION WHEN others THEN NULL;
    END;
  END IF;
  -- The shift's pay was sent to review, and its billing refused, while it was held: work it out again and bill it.
  IF s.status = 'completed' OR EXISTS (SELECT 1 FROM public.shift_pay sp WHERE sp.shift_id = _shift_id) THEN
    BEGIN
      PERFORM public._compute_shift_pay(_shift_id, v_uid);
    EXCEPTION WHEN others THEN
      PERFORM public._shift_pay_mark_review(_shift_id, 'calculation_error', jsonb_build_object('error', sqlerrm, 'sqlstate', sqlstate), null, null, v_uid);
    END;
  END IF;
  IF s.status = 'completed' THEN
    BEGIN
      PERFORM public.bill_completed_shift(_shift_id, null);
    EXCEPTION WHEN others THEN
      BEGIN
        PERFORM public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id, 'billing_failed', 'high',
          'Billing failed after the clock times were decided', sqlerrm);
      EXCEPTION WHEN others THEN NULL;
      END;
    END;
  END IF;
  RETURN jsonb_build_object('records', v_n);
END $$;
REVOKE ALL ON FUNCTION public.accept_device_clock_times(uuid, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_device_clock_times(uuid, text, boolean) TO authenticated;

-- approve_hours_overrun: as 20261224151000, passing over records held for their clock times.
CREATE OR REPLACE FUNCTION public.approve_hours_overrun(_shift_id uuid, _hours numeric DEFAULT NULL::numeric, _notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); a record; v_hours numeric;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select ca.* into a from public.client_attendance ca
   where ca.shift_id = _shift_id and ca.recorded_hours is not null and ca.overrun_approved_at is null
     and not ca.clock_times_held
   order by ca.check_in desc limit 1;
  if a.id is null then
    -- a record held for its clock times is decided with accept_device_clock_times first, which caps it at the roster
    if exists (select 1 from public.client_attendance ca where ca.shift_id = _shift_id and ca.clock_times_held) then
      raise exception 'clock_times_undecided' using hint = 'Use the device''s or the server''s times on the clock alert first.';
    end if;
    raise exception 'nothing_to_approve';
  end if;
  if a.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if a.employee_id is not null and a.employee_id = public.my_employee_id() then raise exception 'not_your_own_hours'; end if;
  v_hours := coalesce(_hours, a.recorded_hours);
  if v_hours <= 0 or v_hours > a.recorded_hours then raise exception 'invalid_hours'; end if;
  update public.client_attendance
     set worked_hours = v_hours, overrun_approved_by = v_uid, overrun_approved_at = now()
   where id = a.id;
  update public.shift_alerts set status = 'resolved', resolved_at = now(), resolved_by = v_uid,
         resolution_notes = coalesce(nullif(btrim(_notes), ''), format('Approved %s h', v_hours))
   where shift_id = _shift_id and alert_type = 'hours_over_roster' and status <> 'resolved';
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (a.tenant_id, v_uid, 'hours_overrun_approved', 'client_attendance', a.id,
          jsonb_build_object('worked_hours', a.worked_hours, 'recorded_hours', a.recorded_hours),
          jsonb_build_object('worked_hours', v_hours, 'notes', _notes));
  return jsonb_build_object('attendance_id', a.id, 'worked_hours', v_hours);
end; $function$;

-- Patches by anchor, on each function's definition normalised to LF (production keeps many with CRLF). Each anchor
-- must occur exactly once; a patch already in place is left alone; and each patch is checked afterwards. The suite
-- attendance_clock_hold_regression.sql (P) runs these same steps on CRLF copies: keep the two in step.
DO $patch$
DECLARE
  p record; v_def text; v_new text; v_n int;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    -- shift pay: a held record it would pay sends the shift to review
    (1, 'public._compute_shift_pay(uuid,uuid)', 'before', $a$  select count(*),
         sum(case when a.worked_hours > 0 then a.worked_hours
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not paid until a manager decides its times
  -- (accept_device_clock_times); the shift's pay waits for review meanwhile.
  if exists (select 1 from public.client_attendance a
              where a.shift_id = _shift_id and a.tenant_id = s.tenant_id and a.employee_id = s.employee_id
                and a.check_out is not null and a.clock_times_held) then
    return public._shift_pay_mark_review(_shift_id, 'clock_times_undecided', '{}'::jsonb, null, 'attendance', _actor);
  end if;
$b$),
    -- the review's wording
    (3, 'public._shift_pay_mark_review(uuid,text,jsonb,numeric,text,uuid)', 'before', $a$      when 'calculation_error' then 'the pay calculation failed'
$a$, $b$      when 'clock_times_undecided' then 'a check-in or check-out reached the server more than 10 minutes from the device''s time and a manager has not decided which times to use (the shift''s clock alert)'
$b$),
    -- billing's supported hours: a held record supports none
    (4, 'public._shift_supported_hours(uuid)', 'replace', $a$    from (select case when a.worked_hours > 0 then a.worked_hours
$a$, $b$    from (select case when a.clock_times_held then 0 when a.worked_hours > 0 then a.worked_hours
$b$),
    -- billing's amount: while a closed record is held the shift bills no hours (not its roster)
    (5, 'public._shift_billable_amount(uuid)', 'replace', $a$  if v_hours is null or v_hours <= 0 then
$a$, $b$  -- 20261225014700: while a closed record is held for its clock times the shift supports no hours (not its roster)
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    v_hours := 0;
  elsif v_hours is null or v_hours <= 0 then
$b$),
    -- billing itself: a held shift is not billed until its times are decided
    (6, 'public.bill_completed_shift(uuid,uuid)', 'before', $a$  -- Staff removed this shift from an invoice (a dispute correction): automatic billing leaves it alone.
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not billed until a manager decides its times
  -- (accept_device_clock_times bills the shift then).
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    return jsonb_build_object('billed', false, 'reason', 'clock_times_undecided');
  end if;
$b$),
    -- TS-01's auto-approval: a week with undecided times waits for a manager (whose approval is refused until decided)
    (7, 'public.run_timesheet_automation()', 'after', $a$    if not v_rule.enabled then continue; end if;
$a$, $b$    -- 20261225014700: a week with a record whose clock times are undecided (held, or open with a check-in that
    -- differs) is left for a manager
    if exists (select 1 from public.client_attendance a
                where a.tenant_id = rec.tenant_id and a.employee_id = rec.employee_id
                  and (a.clock_times_held
                       or (a.check_out is null and a.shift_id is not null and a.clock_times_decided_at is null
                           and abs(extract(epoch from (a.device_check_in - a.check_in))) > 600))
                  and public._timesheet_counted_range(rec.id) @> a.check_in) then continue; end if;
$b$),
    -- the phone app's check-in: one open record per worker, but for a group activity's (after its compliance check,
    -- before the geofence)
    (8, 'public.worker_mobile_check_in(text,uuid,double precision,double precision)', 'before', $a$  select latitude, longitude, coalesce(geofence_radius_meters, 100) as radius into _c
$a$, $b$  -- 20261225014700: one open record per worker (also the unique index client_attendance_one_open_per_employee), but for
  -- a group activity's: 'checked_in_elsewhere:<the open shift>'.
  if exists (select 1 from public.client_attendance a where a.employee_id = _session.employee_id and a.check_out is null
               and not (a.is_group and public._attendance_shift_is_group(_shift_id))) then
    raise exception 'checked_in_elsewhere:%', coalesce((select public._shift_ref(a.shift_id) from public.client_attendance a
                                                          where a.employee_id = _session.employee_id and a.check_out is null
                                                          order by a.check_in desc limit 1), 'another shift')
      using hint = 'Clock out of the other shift first, or ask the office to close it.';
  end if;
$b$),
    -- the hourly billing sweep: a held shift is refused until decided, so it is not rescanned every run
    (9, 'public.bill_unbilled_completed_shifts(integer)', 'before', $a$    order by cs.completed_at nulls last
$a$, $b$      -- 20261225014700: nor a shift with a record held for its clock times (refused until a manager decides them,
      -- which bills it)
      and not exists (select 1 from public.client_attendance a
                       where a.shift_id = cs.id and a.check_out is not null and a.clock_times_held)
$b$)
  ) AS t(n, fn, how, anchor, ins) ORDER BY n LOOP
    v_def := replace(pg_get_functiondef(p.fn::regprocedure), E'\r\n', E'\n');
    IF position(p.ins IN v_def) > 0 THEN CONTINUE; END IF;
    v_n := (length(v_def) - length(replace(v_def, p.anchor, ''))) / length(p.anchor);
    IF v_n <> 1 THEN
      RAISE EXCEPTION '20261225014700 patch %: anchor found % times in %', p.n, v_n, p.fn;
    END IF;
    v_new := replace(v_def, p.anchor, CASE p.how WHEN 'before' THEN p.ins || p.anchor
                                                 WHEN 'after' THEN p.anchor || p.ins
                                                 ELSE p.ins END);
    EXECUTE v_new;
    IF position(p.ins IN replace(pg_get_functiondef(p.fn::regprocedure), E'\r\n', E'\n')) = 0 THEN
      RAISE EXCEPTION '20261225014700 patch %: not in place in % after applying it', p.n, p.fn;
    END IF;
  END LOOP;
END $patch$;
