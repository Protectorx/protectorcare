-- SEC7 (part a): a worker's clock-in and clock-out are stamped by the server, not the browser.
--
-- The phone app checks in and out through server functions that stamp now(). The web paths (the worker portal's
-- check-in and check-out, and the client page's attendance tab) wrote client_attendance straight from the browser,
-- with the browser's own check_in, check_out and worked_hours. A worker could therefore write a believable record
-- for their own shift (any times inside the check-in window, hours up to the roster plus 30 minutes) without
-- having been there at those times (SEC2 inventory; SEC9).
--
-- Now, for anyone's own attendance written through the API (the role is authenticated, and the row is the writer's
-- own employee record, staff included). Server functions run as their owner and are unaffected, and so is the office
-- recording someone else's times.
--   * On insert, check_in is the server's time. A record cannot be inserted already checked out.
--   * On check-out (check_out first set), check_out is the server's time and worked_hours is worked out from the
--     two server times; the roster guard then caps it.
--   * Afterwards check_in, a set check_out, worked_hours and recorded_hours cannot be changed: the server keeps its
--     own values. They are kept rather than refused, so the web app's offline queue can safely send a check-out
--     again after a lost reply.
--   * A worker who is not staff must check in to one of their own shifts (no record without a shift, which would skip
--     the check-in window and the hours cap). Nobody can move their own record to another shift or client afterwards,
--     and staff cannot move a record to or from their own employee record.
--   * Nobody can check in while they still have another record open: one record at a time, so no hours are counted
--     twice for the same time.
-- The time the device sent is kept (device_check_in / device_check_out). The roster guard checks the check-in window
-- against the device's time, as before, so a check-in the web app queued while offline and sent later (up to a day) is
-- kept, at the server's time; the server's time itself may not be before the window opens, nor more than 24 hours
-- after it closes. When the device's time is more than 10 minutes from the server's, the shift gets a 'clock_time_differs'
-- alert, and the record's pay and billing are held (worked_hours 0, the server's hours kept as recorded_hours) until a
-- manager (not for their own record) takes the device's times or the server's with accept_device_clock_times; either
-- way the roster cap then applies as usual. approve_hours_overrun no longer lets a manager approve their own hours, nor
-- a record held for its clock times.

ALTER TABLE public.client_attendance ADD COLUMN IF NOT EXISTS device_check_in timestamptz;
ALTER TABLE public.client_attendance ADD COLUMN IF NOT EXISTS device_check_out timestamptz;
COMMENT ON COLUMN public.client_attendance.device_check_in IS
  'The check-in time the browser sent for the writer''s own attendance (20261224151000); check_in is the server''s time. Kept for a manager to compare, and accept with accept_device_clock_times.';
COMMENT ON COLUMN public.client_attendance.device_check_out IS
  'The check-out time the browser sent (20261224151000); check_out is the server''s time.';

-- Runs as the writer (SECURITY INVOKER), so it can tell a direct API write (current_user authenticated) from a server
-- function writing as its owner.
CREATE OR REPLACE FUNCTION public.tg_attendance_server_clock()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_emp uuid; v_staff boolean;
BEGIN
  IF current_user IS DISTINCT FROM 'authenticated' THEN RETURN new; END IF;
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
    -- One record at a time: a second open record would count the same time twice (for example a late check-in to a
    -- shift that was not worked, kept open beside the real one).
    IF new.check_out IS NOT NULL THEN
      RAISE EXCEPTION 'check_out_separately'
        USING hint = 'Check in when you start and check out when you finish; for a time you missed, add a manual entry for your manager to approve.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.client_attendance a
                WHERE a.employee_id = new.employee_id AND a.check_out IS NULL AND a.id IS DISTINCT FROM new.id) THEN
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
    -- A time that reached the server more than 10 minutes from the device's is not paid or billed until a manager
    -- decides (accept_device_clock_times, with the device's or the server's times): the server's hours are kept as
    -- recorded_hours and worked_hours is held at 0. A late check-in kept open would otherwise be paid on the server's
    -- times for a shift that was not worked.
    IF abs(extract(epoch FROM (new.device_check_in - new.check_in))) > 600
       OR abs(extract(epoch FROM (new.device_check_out - new.check_out))) > 600 THEN
      new.recorded_hours := new.worked_hours;
      new.worked_hours := 0;
    END IF;
  ELSE
    new.check_out := old.check_out;
    new.device_check_out := old.device_check_out;
    new.worked_hours := old.worked_hours;
  END IF;
  RETURN new;
END $$;
REVOKE ALL ON FUNCTION public.tg_attendance_server_clock() FROM public, anon, authenticated;

-- After the row is written: an alert when the device's time is more than 10 minutes from the server's. A late
-- check-out on a shift that already has the alert open is added to it.
CREATE OR REPLACE FUNCTION public.tg_attendance_clock_alert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_tz text; v_what text; v_device timestamptz; v_server timestamptz; v_text text;
BEGIN
  IF new.shift_id IS NULL THEN RETURN NULL; END IF;
  IF tg_op = 'INSERT' AND new.device_check_in IS NOT NULL THEN
    v_what := 'check-in'; v_device := new.device_check_in; v_server := new.check_in;
  ELSIF tg_op = 'UPDATE' AND new.device_check_out IS NOT NULL AND new.device_check_out IS DISTINCT FROM old.device_check_out THEN
    v_what := 'check-out'; v_device := new.device_check_out; v_server := new.check_out;
  ELSE
    RETURN NULL;
  END IF;
  IF v_server IS NULL OR abs(extract(epoch FROM (v_device - v_server))) <= 600 THEN RETURN NULL; END IF;
  v_tz := public.tenant_tz(new.tenant_id);
  v_text := format('The device sent a %s of %s; it reached the server at %s (for example, sent late after being offline).',
                   v_what, to_char(v_device AT TIME ZONE v_tz, 'DD Mon HH24:MI'), to_char(v_server AT TIME ZONE v_tz, 'DD Mon HH24:MI'));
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

-- Before attendance_roster_guard (triggers fire in name order), so its hours cap applies to the server's hours.
DROP TRIGGER IF EXISTS attendance_clock_server_stamp ON public.client_attendance;
CREATE TRIGGER attendance_clock_server_stamp BEFORE INSERT OR UPDATE ON public.client_attendance
  FOR EACH ROW EXECUTE FUNCTION public.tg_attendance_server_clock();
DROP TRIGGER IF EXISTS attendance_clock_alert ON public.client_attendance;
CREATE TRIGGER attendance_clock_alert AFTER INSERT OR UPDATE OF check_in, check_out, device_check_in, device_check_out ON public.client_attendance
  FOR EACH ROW EXECUTE FUNCTION public.tg_attendance_clock_alert();

-- The roster guard: its current definition, with the check-in window read from the device's time.
CREATE OR REPLACE FUNCTION public.tg_attendance_roster_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare b record; v_cap numeric;
begin
  if new.shift_id is null then return new; end if;
  select * into b from public._shift_bounds(new.shift_id);
  if b.starts_at is null then return new; end if;

  -- Check-in window: from 2 hours before the rostered start to 2 hours after the rostered end.
  -- 20261224151000: an own check-in is the server's time, and the device's is kept as device_check_in. The device's
  -- time must be in the window, as before, so a check-in the web app queued offline and sent later is not lost; the
  -- server's time may be up to 24 hours after the window closes (sent late), but never before it opens (no checking in
  -- now to a later shift). It is stored at the server's time, and the clock_time_differs alert asks a manager about it.
  if tg_op = 'INSERT' and coalesce(new.device_check_in, new.check_in) is not null
     and (coalesce(new.device_check_in, new.check_in) < b.starts_at - interval '2 hours'
          or coalesce(new.device_check_in, new.check_in) > b.ends_at + interval '2 hours'
          or (new.device_check_in is not null
              and (new.check_in < b.starts_at - interval '2 hours' or new.check_in > b.ends_at + interval '26 hours'))) then
    raise exception 'outside_shift_window'
      using hint = 'Check-in is open from 2 hours before the shift starts until 2 hours after it ends.';
  end if;

  -- Hours cap: up to 30 minutes over the roster is accepted as-is; anything more is held at the
  -- rostered length until a manager approves the overrun (approve_hours_overrun). The worker's
  -- recorded figure is kept, and the manager is alerted.
  if new.worked_hours is not null and new.overrun_approved_at is null and b.rostered_hours > 0 then
    v_cap := b.rostered_hours + 0.5;
    if new.worked_hours > v_cap then
      new.recorded_hours := new.worked_hours;
      new.worked_hours := b.rostered_hours;
      begin
        perform public._raise_shift_alert(new.tenant_id, new.shift_id, new.client_id, new.employee_id,
          'hours_over_roster', 'medium', 'Hours over the roster — approval needed',
          format('Recorded %s h against a %s h roster. Billing and pay use %s h until a manager approves the extra time.',
                 new.recorded_hours, b.rostered_hours, b.rostered_hours));
      exception when others then null;
      end;
    end if;
  end if;
  return new;
end; $function$;

-- A manager decides the times on a shift's attendance (the clock_time_differs alert's actions). Each of the shift's
-- records whose device time is more than 10 minutes from the server's takes either the device's check-in, and the
-- device's check-out if it is not after the server's (a late sync is only ever earlier), or with _use_server the
-- server's own times. Its hours are worked out again with any hold and earlier overrun approval cleared, so the roster
-- guard caps them as for any record, and the alerts are resolved. Not on one's own shift or record, nor on a locked
-- record.
CREATE OR REPLACE FUNCTION public.accept_device_clock_times(_shift_id uuid, _notes text DEFAULT NULL, _use_server boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); s record; a record; v_in timestamptz; v_out timestamptz; v_n int := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT cs.id, cs.tenant_id, cs.employee_id INTO s FROM public.client_shifts cs WHERE cs.id = _shift_id;
  IF s.id IS NULL THEN RAISE EXCEPTION 'shift not found'; END IF;
  IF s.tenant_id IS DISTINCT FROM public.get_user_tenant_id(v_uid)
     OR NOT (public.has_role(v_uid, 'manager'::app_role) OR public.has_role(v_uid, 'company_admin'::app_role) OR public.has_role(v_uid, 'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;
  IF s.employee_id IS NOT DISTINCT FROM public.my_employee_id() THEN RAISE EXCEPTION 'not_your_own_shift'; END IF;
  -- The over-roster alert is resolved first, so the roster guard raises it again if the accepted hours are still over.
  UPDATE public.shift_alerts SET status = 'resolved', resolved_at = now(), resolved_by = v_uid,
         resolution_notes = CASE WHEN _use_server THEN 'Server times accepted' ELSE 'Device times accepted' END || '; hours worked out again'
   WHERE shift_id = _shift_id AND alert_type = 'hours_over_roster' AND status <> 'resolved';
  FOR a IN
    SELECT ca.* FROM public.client_attendance ca
     WHERE ca.shift_id = _shift_id AND ca.tenant_id = s.tenant_id
       AND ((ca.device_check_in IS NOT NULL AND abs(extract(epoch FROM (ca.device_check_in - ca.check_in))) > 600)
            OR (ca.device_check_out IS NOT NULL AND ca.check_out IS NOT NULL AND abs(extract(epoch FROM (ca.device_check_out - ca.check_out))) > 600))
     FOR UPDATE
  LOOP
    IF a.employee_id IS NOT DISTINCT FROM public.my_employee_id() THEN RAISE EXCEPTION 'not_your_own_record'; END IF;
    IF coalesce(a.is_locked, false) THEN RAISE EXCEPTION 'attendance_locked'; END IF;
    IF coalesce(_use_server, false) THEN
      v_in := a.check_in;
      v_out := a.check_out;
    ELSE
      v_in := coalesce(a.device_check_in, a.check_in);
      v_out := CASE WHEN a.check_out IS NULL THEN NULL ELSE least(coalesce(a.device_check_out, a.check_out), a.check_out) END;
    END IF;
    IF NOT coalesce(_use_server, false) AND v_out IS NOT NULL AND v_out <= v_in THEN RAISE EXCEPTION 'device_times_out_of_order'; END IF;
    UPDATE public.client_attendance
       SET check_in = v_in, check_out = v_out,
           worked_hours = CASE WHEN v_out IS NULL THEN worked_hours ELSE round((extract(epoch FROM (v_out - v_in)) / 3600.0)::numeric, 2) END,
           recorded_hours = NULL, overrun_approved_at = NULL, overrun_approved_by = NULL
     WHERE id = a.id;
    INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    VALUES (s.tenant_id, v_uid, 'attendance_device_times_accepted', 'client_attendance', a.id,
            jsonb_build_object('check_in', a.check_in, 'check_out', a.check_out, 'worked_hours', a.worked_hours),
            jsonb_build_object('check_in', v_in, 'check_out', v_out, 'times', CASE WHEN coalesce(_use_server, false) THEN 'server' ELSE 'device' END,
                               'notes', nullif(btrim(_notes), '')));
    v_n := v_n + 1;
  END LOOP;
  IF v_n = 0 THEN RAISE EXCEPTION 'nothing_to_accept'; END IF;
  UPDATE public.shift_alerts SET status = 'resolved', resolved_at = now(), resolved_by = v_uid,
         resolution_notes = coalesce(nullif(btrim(_notes), ''), CASE WHEN coalesce(_use_server, false) THEN 'Server times accepted' ELSE 'Device times accepted' END)
   WHERE shift_id = _shift_id AND alert_type = 'clock_time_differs' AND status <> 'resolved';
  RETURN jsonb_build_object('records', v_n);
END $$;
REVOKE ALL ON FUNCTION public.accept_device_clock_times(uuid, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_device_clock_times(uuid, text, boolean) TO authenticated;

-- 'attendance_device_times_accepted' is written by a server function only (appended by anchor: the list is replaced
-- whole elsewhere; a later replacement must keep this entry).
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
BEGIN
  IF position('''attendance_device_times_accepted''' in v_def) = 0 THEN
    v_new := replace(v_def, '''claim_outside_funding_periods'',',
                     '''claim_outside_funding_periods'', ''attendance_device_times_accepted'',');
    IF v_new = v_def THEN
      RAISE EXCEPTION 'audit_server_only_actions(): anchor claim_outside_funding_periods not found';
    END IF;
    EXECUTE v_new;
  END IF;
  IF NOT ('attendance_device_times_accepted' = any (public.audit_server_only_actions())) THEN
    RAISE EXCEPTION 'attendance_device_times_accepted is not a server-only audit action';
  END IF;
END $$;

-- approve_hours_overrun: its current definition (20260927100000), with two checks added: not one's own hours, and not
-- a record held for its clock times.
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
   order by ca.check_in desc limit 1;
  if a.id is null then raise exception 'nothing_to_approve'; end if;
  -- a record held for its clock times is decided with accept_device_clock_times first, which caps it at the roster
  if a.worked_hours = 0 and (abs(extract(epoch from (a.device_check_in - a.check_in))) > 600
                             or abs(extract(epoch from (a.device_check_out - a.check_out))) > 600) then
    raise exception 'clock_times_undecided' using hint = 'Use the device''s or the server''s times on the clock alert first.';
  end if;
  if a.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if a.employee_id is not distinct from public.my_employee_id() then raise exception 'not_your_own_hours'; end if;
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
