-- Phase L — Ops Inbox actions ACT, and healed cards close themselves.
--
-- System-wide audit finding (the worst UI dead end in the platform): every
-- action button on an Ops Inbox card only stamped the exception resolved —
-- nothing performed the action it named. "Approve the submitted hours" left
-- the timesheet 'submitted' (payroll never folds it, the sweep re-flags it an
-- hour later), "Mark as booked" left the appointment 'handed_off' (so the
-- 7-day sweep EXPIRED a booking the manager had just confirmed), and
-- "Confirm private (self-funded)" re-emitted the same card every hour forever
-- because nothing recorded the answer.
--
-- Model after this migration:
--   ACT actions    — performed by a trigger on the resolution itself, in the
--                    same transaction: approve/trim/reject a timesheet,
--                    mark_booked (incl. the escort shift the UI would have
--                    created), confirm_private, notify_worker.
--   NAV actions    — open_notification / check_plan / attach_line /
--                    stage_reassignment / resubmit are navigation: the UI
--                    takes the user to the surface where the fix happens and
--                    does NOT resolve the card. The card then closes ITSELF:
--   AUTO-CLOSE     — close_healed_ops_exceptions() (first step of the hourly
--                    sweep) supersedes any open card whose underlying cause
--                    is verifiably gone (notification submitted, claim no
--                    longer rejected, clearance renewed, period attached,
--                    booking funded/private/cancelled).

-- ---------------------------------------------------------------------------
-- L1: "private/self-funded" is an answer, not a nag — record it.
-- ---------------------------------------------------------------------------
alter table public.clinical_appointments
  add column if not exists privately_funded boolean not null default false;

comment on column public.clinical_appointments.privately_funded is
  'Operator confirmed the booking is privately funded — the unfunded_booking sweep stops nagging.';

-- ---------------------------------------------------------------------------
-- L2: auto-close healed cards. status=''superseded'' (system outcome, same as
-- fill-supersession and handoff expiry) — the statutory floor only guards
-- human ''resolved''/''dismissed'' outcomes, and these closes are evidence-based.
-- ---------------------------------------------------------------------------
create or replace function public.close_healed_ops_exceptions()
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_n int; v_total int := 0;
begin
  perform set_config('app.ops_resolution', 'system', true);

  -- incident_clock: the notification was submitted / ruled not notifiable
  -- (or the row is gone) — the deadline card has no work left.
  update public.ops_exceptions oe
     set status = 'superseded', resolved_at = now(), updated_at = now(),
         resolution_note = 'auto-closed: the regulator notification was submitted or ruled not notifiable'
   where oe.status = 'open' and oe.type = 'incident_clock'
     and oe.source_table = 'regulatory_notifications'
     and not exists (select 1 from public.regulatory_notifications rn
                      where rn.id::text = oe.source_id
                        and rn.submitted_at is null
                        and coalesce(rn.status, '') not in ('submitted', 'not_notifiable'));
  get diagnostics v_n = row_count; v_total := v_total + v_n;

  -- screening_block: the worker renewed (cleared, expiry beyond the 14-day
  -- watch window) or the record is gone.
  update public.ops_exceptions oe
     set status = 'superseded', resolved_at = now(), updated_at = now(),
         resolution_note = 'auto-closed: the screening clearance was renewed'
   where oe.status = 'open' and oe.type = 'screening_block'
     and oe.source_table = 'screening_records'
     and not exists (select 1 from public.screening_records sr
                      where sr.id::text = oe.source_id
                        and ((sr.state = 'cleared' and sr.expiry_date is not null
                              and sr.expiry_date <= current_date + 14)
                             or sr.state in ('interim_bar','suspended','excluded','expired')));
  get diagnostics v_n = row_count; v_total := v_total + v_n;

  -- claim_rejection: the claim left ''rejected'' (resubmitted or written off).
  update public.ops_exceptions oe
     set status = 'superseded', resolved_at = now(), updated_at = now(),
         resolution_note = 'auto-closed: the claim is no longer rejected'
   where oe.status = 'open' and oe.type = 'claim_rejection'
     and oe.source_table = 'ndis_claims'
     and not exists (select 1 from public.ndis_claims c
                      where c.id::text = oe.source_id and c.status = 'rejected');
  get diagnostics v_n = row_count; v_total := v_total + v_n;

  -- funding_period_gap: the draft claim gained a period or left draft.
  update public.ops_exceptions oe
     set status = 'superseded', resolved_at = now(), updated_at = now(),
         resolution_note = 'auto-closed: the claim now sits inside a funding period'
   where oe.status = 'open' and oe.type = 'funding_period_gap'
     and oe.source_table = 'ndis_claims'
     and not exists (select 1 from public.ndis_claims c
                      where c.id::text = oe.source_id
                        and c.status = 'draft' and c.funding_period_id is null);
  get diagnostics v_n = row_count; v_total := v_total + v_n;

  -- unfunded_booking: funded, confirmed-private, or no longer a confirmed
  -- booking at all.
  update public.ops_exceptions oe
     set status = 'superseded', resolved_at = now(), updated_at = now(),
         resolution_note = 'auto-closed: the booking is funded, private, or no longer active'
   where oe.status = 'open' and oe.type = 'unfunded_booking'
     and oe.source_table = 'clinical_appointments'
     and not exists (select 1 from public.clinical_appointments ca
                      where ca.id::text = oe.source_id
                        and ca.state = 'confirmed' and ca.funded = false
                        and ca.privately_funded = false);
  get diagnostics v_n = row_count; v_total := v_total + v_n;

  perform set_config('app.ops_resolution', '', true);
  return jsonb_build_object('healed', v_total);
end $$;
revoke all on function public.close_healed_ops_exceptions() from public, anon, authenticated;
grant execute on function public.close_healed_ops_exceptions() to service_role;

-- ---------------------------------------------------------------------------
-- L3: resolutions with a named action PERFORM the action — atomically, in the
-- resolve transaction. Fires only under the sanctioned RPC flags; a failure
-- aborts the resolution, so a card can never claim an action that didn't run.
-- ---------------------------------------------------------------------------
create or replace function public.tg_ops_exception_apply_action()
returns trigger
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_mode text := coalesce(current_setting('app.ops_resolution', true), '');
  wt public.worker_timesheets;
  ca public.clinical_appointments;
  v_rostered numeric;
  v_emp record;
  v_tz text;
  v_start timestamptz; v_end timestamptz;
  v_shift uuid;
begin
  if not (old.status = 'open' and new.status = 'resolved' and v_mode in ('single','group')) then
    return new;
  end if;

  -- ---- timesheet_delta: approve / trim / reject act on the timesheet -----
  if new.type = 'timesheet_delta' and new.source_table = 'worker_timesheets'
     and new.resolution_action in ('approve','trim','reject') then
    select * into wt from public.worker_timesheets
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
    -- A stale card (timesheet re-opened, deleted, or already reviewed) may
    -- still be resolved as cleanup — but never mutates anything.
    if wt.id is not null and wt.status = 'submitted' then
      if new.resolution_action = 'approve' then
        update public.worker_timesheets
           set status = 'approved', reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = 'Approved from the Ops Inbox — submitted hours accepted despite roster variance',
               updated_at = now()
         where id = wt.id;
      elsif new.resolution_action = 'trim' then
        select coalesce(sum(
          case when cs.end_time >= cs.start_time
               then extract(epoch from (cs.end_time - cs.start_time))/3600.0
               else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 end
        ),0) into v_rostered
          from public.client_shifts cs
         where cs.tenant_id = wt.tenant_id and cs.employee_id = wt.employee_id
           and cs.status = 'completed'
           and cs.shift_date >= wt.week_start and cs.shift_date < wt.week_start + 7;
        if v_rostered <= 0 then
          raise exception 'cannot trim to the roster — no completed rostered hours found for the week of %', wt.week_start;
        end if;
        update public.worker_timesheets
           set total_hours = round(v_rostered, 2), status = 'approved',
               reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = format('Trimmed from %sh to the rostered %sh and approved from the Ops Inbox',
                                    round(coalesce(wt.total_hours,0),2), round(v_rostered,2)),
               updated_at = now()
         where id = wt.id;
      else -- reject
        update public.worker_timesheets
           set status = 'rejected', reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = 'Rejected from the Ops Inbox — the hours don''t match the roster; please correct and resubmit',
               updated_at = now()
         where id = wt.id;
        -- Tell the worker, if they have a portal account.
        insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        select wt.tenant_id, e.user_id, 'Timesheet returned',
               'Your timesheet for the week of '||to_char(wt.week_start,'DD Mon')||' was returned: the hours don''t match the roster. Please correct and resubmit.',
               'timesheet', false, '/worker'
          from public.employees e
         where e.id = wt.employee_id and e.user_id is not null;
      end if;
      -- Approval locks that week's attendance, exactly like auto-approval.
      if new.resolution_action in ('approve','trim') then
        update public.client_attendance
           set is_locked = true, locked_at = now()
         where tenant_id = wt.tenant_id and employee_id = wt.employee_id
           and check_in >= wt.week_start::timestamptz
           and check_in < (wt.week_start + 7)::timestamptz
           and is_locked = false;
      end if;
    end if;
  end if;

  -- ---- handoff_expiring: mark_booked really confirms the appointment ------
  if new.type = 'handoff_expiring' and new.source_table = 'clinical_appointments'
     and new.resolution_action = 'mark_booked' then
    select * into ca from public.clinical_appointments
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
    if ca.id is null or ca.state in ('cancelled_by_clinic','completed') then
      raise exception 'this booking can no longer be confirmed (state: %) — dismiss the card instead',
        coalesce(ca.state, 'deleted');
    end if;
    if ca.state in ('handed_off','expired') then
      -- The UI''s confirm path creates the escort shift; confirming from the
      -- inbox must too, or an escorted appointment confirms with no worker.
      if ca.escort_requested and ca.escort_shift_id is null then
        v_tz := public.tenant_tz(ca.tenant_id);
        v_start := ca.appointment_start - make_interval(mins => ca.travel_lead_minutes);
        v_end   := ca.appointment_end + make_interval(mins => ca.return_travel_minutes);
        insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment, notes)
        values (ca.tenant_id, ca.client_id,
                (v_start at time zone v_tz)::date,
                (v_start at time zone v_tz)::time,
                (v_end at time zone v_tz)::time,
                'scheduled', 'ndis',
                format('ESCORT: %s%s. Appointment %s–%s inside the shift window (travel %s+%s min).',
                       ca.clinic_name, coalesce(' ('||ca.practitioner||')',''),
                       to_char(ca.appointment_start at time zone v_tz, 'HH24:MI'),
                       to_char(ca.appointment_end at time zone v_tz, 'HH24:MI'),
                       ca.travel_lead_minutes, ca.return_travel_minutes))
        returning id into v_shift;
      end if;
      update public.clinical_appointments
         set state = 'confirmed', confirmation_source = 'manual',
             escort_shift_id = coalesce(v_shift, escort_shift_id)
       where id = ca.id;
    end if; -- already confirmed → resolving the stale card is fine, no-op
  end if;

  -- ---- unfunded_booking: confirm_private records the answer ---------------
  if new.type = 'unfunded_booking' and new.source_table = 'clinical_appointments'
     and new.resolution_action = 'confirm_private' then
    update public.clinical_appointments
       set privately_funded = true, updated_at = now()
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
  end if;

  -- ---- screening_block: notify_worker really notifies ---------------------
  if new.type = 'screening_block' and new.source_table = 'screening_records'
     and new.resolution_action = 'notify_worker' then
    select e.id, e.user_id, e.email, e.full_name, sr.expiry_date into v_emp
      from public.screening_records sr
      join public.employees e on e.id = sr.employee_id
     where sr.id = new.source_id::uuid and sr.tenant_id = new.tenant_id;
    if v_emp.id is null then
      null; -- record gone: stale-card cleanup
    elsif v_emp.user_id is null then
      raise exception '% has no portal account — contact them directly%',
        coalesce(v_emp.full_name, 'This worker'),
        coalesce(' (email on file: '||v_emp.email||')', '');
    else
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (new.tenant_id, v_emp.user_id, 'Screening clearance renewal',
              'Your worker screening clearance '||
              coalesce('expires '||to_char(v_emp.expiry_date,'DD Mon YYYY'), 'needs attention')||
              '. Please start the renewal now — an expired clearance blocks rostering.',
              'compliance', false, '/worker');
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_ops_exception_apply_action on public.ops_exceptions;
create trigger trg_ops_exception_apply_action
  after update on public.ops_exceptions
  for each row execute function public.tg_ops_exception_apply_action();

-- ---------------------------------------------------------------------------
-- L4: sweep v3 — heal first, then emit; and privately-funded bookings stop
-- re-emitting (the emitter itself must know, or confirm_private only buys an
-- hour of silence). Body otherwise identical to the deployed v2.
-- ---------------------------------------------------------------------------
create or replace function public.sweep_ops_exceptions()
returns jsonb
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  rec record;
  v_healed jsonb;
  v_incident int := 0; v_screening int := 0; v_rejection int := 0; v_fp_gap int := 0;
  v_handoff int := 0; v_unfunded int := 0; v_expired int := 0;
begin
  -- Heal before emitting: cards whose cause is verifiably gone close now,
  -- so a fixed problem never re-surfaces below fresh emissions.
  v_healed := public.close_healed_ops_exceptions();

  -- incident_clock: a regulator notification due within 48h (or overdue) and
  -- not yet submitted. Statutory — pins to the top by time remaining.
  for rec in
    select rn.id, rn.tenant_id, rn.due_at, rn.kind, rn.regulator, rn.incident_id
      from public.regulatory_notifications rn
     where rn.submitted_at is null
       and coalesce(rn.status, '') not in ('submitted', 'not_notifiable')
       and rn.due_at is not null
       and rn.due_at <= now() + interval '48 hours'
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'incident_clock', 'statutory',
      format('%s notification (%s) due %s', coalesce(rec.regulator, 'Regulator'),
             coalesce(rec.kind, 'notification'),
             case when rec.due_at < now() then 'OVERDUE since ' || to_char(rec.due_at, 'DD Mon HH24:MI')
                  else to_char(rec.due_at, 'DD Mon HH24:MI') end),
      'regulatory_notifications', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'incident', 'id', rec.incident_id)),
      '{}'::jsonb, rec.due_at, null,
      jsonb_build_array(jsonb_build_object('key', 'open_notification', 'label', 'Open the pre-filled draft', 'suggested', true)),
      'SWEEP-IC', 1);
    v_incident := v_incident + 1;
  end loop;

  -- screening_block: a cleared check expiring within 14 days, or a worker in a
  -- blocking state.
  for rec in
    select sr.id, sr.tenant_id, sr.employee_id, sr.state, sr.expiry_date, e.full_name
      from public.screening_records sr
      join public.employees e on e.id = sr.employee_id
     where (sr.state = 'cleared' and sr.expiry_date is not null
            and sr.expiry_date <= current_date + 14)
        or sr.state in ('interim_bar', 'suspended', 'excluded', 'expired')
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'screening_block', 'statutory',
      case when rec.state = 'cleared'
           then format('%s''s screening clearance expires %s', coalesce(rec.full_name, 'Worker'), to_char(rec.expiry_date, 'DD Mon YYYY'))
           else format('%s is in screening state ''%s'' — assignment is blocked', coalesce(rec.full_name, 'Worker'), rec.state) end,
      'screening_records', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'employee', 'id', rec.employee_id, 'label', rec.full_name)),
      '{}'::jsonb,
      case when rec.state = 'cleared' then rec.expiry_date::timestamptz else now() end,
      null,
      jsonb_build_array(
        jsonb_build_object('key', 'notify_worker', 'label', 'Notify the worker to renew', 'suggested', rec.state = 'cleared'),
        jsonb_build_object('key', 'stage_reassignment', 'label', 'Stage reassignments for affected shifts', 'suggested', rec.state <> 'cleared')),
      'SWEEP-SB', 1);
    v_screening := v_screening + 1;
  end loop;

  -- claim_rejection: rejected claims, grouped by their classified cause.
  for rec in
    select c.id, c.tenant_id, c.reject_group_key, c.reject_cause, c.reject_reason,
           c.total, c.support_item_number, c.client_id
      from public.ndis_claims c
     where c.status = 'rejected'
       and c.reject_group_key is not null
       and not exists (select 1 from public.ops_exceptions oe
                        where oe.tenant_id = c.tenant_id and oe.type = 'claim_rejection'
                          and oe.source_table = 'ndis_claims' and oe.source_id = c.id::text
                          and oe.status <> 'open')
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'claim_rejection', 'money',
      coalesce('Claim rejected: ' || rec.reject_reason, 'Claim rejected (' || coalesce(rec.reject_cause, 'unclassified') || ')'),
      'ndis_claims', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'claim', 'id', rec.id, 'item', rec.support_item_number),
                        jsonb_build_object('kind', 'client', 'id', rec.client_id)),
      jsonb_build_object('revenue', -rec.total, 'net', -rec.total),
      null, rec.reject_group_key,
      jsonb_build_array(
        jsonb_build_object('key', 'resubmit', 'label', 'Fix the cause and resubmit the group', 'suggested', true),
        jsonb_build_object('key', 'write_off', 'label', 'Write the group off', 'suggested', false)),
      'SWEEP-CR', 1);
    v_rejection := v_rejection + 1;
  end loop;

  -- funding_period_gap: a draft claim whose delivery date no period covers.
  for rec in
    select c.id, c.tenant_id, c.client_id, c.total, c.supports_delivered_from
      from public.ndis_claims c
     where c.status = 'draft'
       and c.funding_period_id is null
       and c.supports_delivered_from is not null
       and exists (select 1 from public.funding_periods fp
                     join public.care_plans cp on cp.id = fp.care_plan_id
                    where cp.client_id = c.client_id and fp.tenant_id = c.tenant_id)
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'funding_period_gap', 'money',
      format('Draft claim delivered %s falls outside every funding period — the plan may have lapsed',
             to_char(rec.supports_delivered_from, 'DD Mon YYYY')),
      'ndis_claims', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'claim', 'id', rec.id),
                        jsonb_build_object('kind', 'client', 'id', rec.client_id)),
      jsonb_build_object('revenue', rec.total, 'net', rec.total),
      null, 'funding_period_gap:' || rec.client_id::text,
      jsonb_build_array(
        jsonb_build_object('key', 'check_plan', 'label', 'Check the plan dates / regenerate periods', 'suggested', true),
        jsonb_build_object('key', 'write_off', 'label', 'Write off', 'suggested', false)),
      'SWEEP-FP', 1);
    v_fp_gap := v_fp_gap + 1;
  end loop;

  -- handoff_expiring (phase G2): a Tier-C handoff unconfirmed for 24h+ nags;
  -- at 7 days it EXPIRES — never silently assume a handoff became a booking.
  for rec in
    select ca.id, ca.tenant_id, ca.client_id, ca.clinic_name, ca.handed_off_at, ca.appointment_start
      from public.clinical_appointments ca
     where ca.state = 'handed_off'
       and ca.handed_off_at is not null
       and ca.handed_off_at <= now() - interval '24 hours'
  loop
    if rec.handed_off_at <= now() - interval '7 days' then
      update public.clinical_appointments set state = 'expired' where id = rec.id;
      update public.ops_exceptions
         set status = 'superseded', resolution_note = 'handoff expired unconfirmed after 7 days',
             resolved_at = now(), updated_at = now()
       where type = 'handoff_expiring' and source_table = 'clinical_appointments'
         and source_id = rec.id::text and status = 'open';
      v_expired := v_expired + 1;
      continue;
    end if;
    perform public.emit_ops_exception(
      rec.tenant_id, 'handoff_expiring', 'operational',
      format('Booking handoff to %s unconfirmed since %s — confirm it, or it expires %s',
             rec.clinic_name, to_char(rec.handed_off_at, 'DD Mon HH24:MI'),
             to_char(rec.handed_off_at + interval '7 days', 'DD Mon')),
      'clinical_appointments', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'appointment', 'id', rec.id),
                        jsonb_build_object('kind', 'client', 'id', rec.client_id)),
      '{}'::jsonb, rec.handed_off_at + interval '7 days', null,
      jsonb_build_array(
        jsonb_build_object('key', 'mark_booked', 'label', 'Mark as booked (confirmed at the clinic)', 'suggested', true),
        jsonb_build_object('key', 'nudge', 'label', 'Nudge the booker', 'suggested', false)),
      'SWEEP-HO', 1);
    v_handoff := v_handoff + 1;
  end loop;

  -- unfunded_booking (phase G2): a confirmed clinical booking with no funding
  -- line — allowed, but someone must attach a line or confirm it is private.
  for rec in
    select ca.id, ca.tenant_id, ca.client_id, ca.clinic_name, ca.appointment_start
      from public.clinical_appointments ca
     where ca.state = 'confirmed' and ca.funded = false
       and ca.privately_funded = false
  loop
    perform public.emit_ops_exception(
      rec.tenant_id, 'unfunded_booking', 'operational',
      format('Confirmed booking at %s on %s has no funding line — attach one or confirm private',
             rec.clinic_name, to_char(rec.appointment_start, 'DD Mon HH24:MI')),
      'clinical_appointments', rec.id::text,
      jsonb_build_array(jsonb_build_object('kind', 'appointment', 'id', rec.id),
                        jsonb_build_object('kind', 'client', 'id', rec.client_id)),
      '{}'::jsonb, rec.appointment_start, null,
      jsonb_build_array(
        jsonb_build_object('key', 'attach_line', 'label', 'Attach a funding line', 'suggested', true),
        jsonb_build_object('key', 'confirm_private', 'label', 'Confirm private (self-funded)', 'suggested', false)),
      'SWEEP-UB', 1);
    v_unfunded := v_unfunded + 1;
  end loop;

  return jsonb_build_object('incident_clock', v_incident, 'screening_block', v_screening,
                            'claim_rejection', v_rejection, 'funding_period_gap', v_fp_gap,
                            'handoff_expiring', v_handoff, 'handoffs_expired', v_expired,
                            'unfunded_booking', v_unfunded, 'healed', v_healed,
                            'run_at', now());
end $$;
revoke all on function public.sweep_ops_exceptions() from public, anon, authenticated;
grant execute on function public.sweep_ops_exceptions() to service_role;

-- ---------------------------------------------------------------------------
-- Trigger-fn EXECUTE sweep (hosted migrations grant PUBLIC on new functions).
-- ---------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'pg_catalog.trigger'::regtype
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims.
-- ---------------------------------------------------------------------------
do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_wt1 uuid; v_wt2 uuid; v_a1 uuid; v_a2 uuid;
  v_ex uuid; v_status text; v_state text; v_priv boolean; v_escort uuid;
  v_res jsonb;
begin
  insert into public.tenants (name, slug)
  values ('L check', 'l-'||substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'L client', 'ndis') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_t, 'L Worker', true) returning id into v_emp;

  -- L3a: approve acts on the timesheet
  insert into public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, submitted_at)
  values (v_t, v_emp, date_trunc('week', current_date)::date, 'submitted', 30, now()) returning id into v_wt1;
  perform public.emit_ops_exception(v_t, 'timesheet_delta', 'money', 'L self-check variance',
    'worker_timesheets', v_wt1::text, '[]'::jsonb, '{}'::jsonb, null, null,
    '[{"key":"approve","label":"Approve"}]'::jsonb, 'TS-01', 1);
  select id into v_ex from public.ops_exceptions
   where tenant_id = v_t and source_id = v_wt1::text and status = 'open';
  perform public.resolve_ops_exception(v_ex, 'approve', null);
  select status into v_status from public.worker_timesheets where id = v_wt1;
  if v_status is distinct from 'approved' then
    raise exception 'L3a: approve did not approve the timesheet (status=%)', v_status;
  end if;

  -- L3b: reject acts on the timesheet
  insert into public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, submitted_at)
  values (v_t, v_emp, (date_trunc('week', current_date)::date - 7), 'submitted', 12, now()) returning id into v_wt2;
  perform public.emit_ops_exception(v_t, 'timesheet_delta', 'money', 'L self-check variance 2',
    'worker_timesheets', v_wt2::text, '[]'::jsonb, '{}'::jsonb, null, null,
    '[{"key":"reject","label":"Reject"}]'::jsonb, 'TS-01', 1);
  select id into v_ex from public.ops_exceptions
   where tenant_id = v_t and source_id = v_wt2::text and status = 'open';
  perform public.resolve_ops_exception(v_ex, 'reject', null);
  select status into v_status from public.worker_timesheets where id = v_wt2;
  if v_status is distinct from 'rejected' then
    raise exception 'L3b: reject did not reject the timesheet (status=%)', v_status;
  end if;

  -- L3c: mark_booked confirms the appointment AND creates the escort shift
  insert into public.clinical_appointments
      (tenant_id, client_id, clinic_name, appointment_start, appointment_end,
       state, handed_off_at, escort_requested, travel_lead_minutes, return_travel_minutes)
  values (v_t, v_c, 'L Clinic', now() + interval '3 days', now() + interval '3 days 1 hour',
          'handed_off', now() - interval '25 hours', true, 30, 30)
  returning id into v_a1;
  perform public.emit_ops_exception(v_t, 'handoff_expiring', 'operational', 'L self-check handoff',
    'clinical_appointments', v_a1::text, '[]'::jsonb, '{}'::jsonb, null, null,
    '[{"key":"mark_booked","label":"Mark as booked"}]'::jsonb, 'SWEEP-HO', 1);
  select id into v_ex from public.ops_exceptions
   where tenant_id = v_t and source_id = v_a1::text and status = 'open';
  perform public.resolve_ops_exception(v_ex, 'mark_booked', null);
  select state, escort_shift_id into v_state, v_escort from public.clinical_appointments where id = v_a1;
  if v_state is distinct from 'confirmed' then
    raise exception 'L3c: mark_booked did not confirm the appointment (state=%)', v_state;
  end if;
  if v_escort is null then
    raise exception 'L3c: mark_booked confirmed an escorted appointment without creating the escort shift';
  end if;

  -- L3d: confirm_private records the answer (and the emitter now skips it)
  insert into public.clinical_appointments
      (tenant_id, client_id, clinic_name, appointment_start, appointment_end,
       state, confirmed_at, funded, escort_requested)
  values (v_t, v_c, 'L Clinic 2', now() + interval '10 days', now() + interval '10 days 1 hour',
          'confirmed', now(), false, false)
  returning id into v_a2;
  perform public.emit_ops_exception(v_t, 'unfunded_booking', 'operational', 'L self-check unfunded',
    'clinical_appointments', v_a2::text, '[]'::jsonb, '{}'::jsonb, null, null,
    '[{"key":"confirm_private","label":"Confirm private"}]'::jsonb, 'SWEEP-UB', 1);
  select id into v_ex from public.ops_exceptions
   where tenant_id = v_t and source_id = v_a2::text and status = 'open';
  perform public.resolve_ops_exception(v_ex, 'confirm_private', null);
  select privately_funded into v_priv from public.clinical_appointments where id = v_a2;
  if not v_priv then
    raise exception 'L3d: confirm_private did not record privately_funded';
  end if;

  -- L2: a healed statutory card closes itself (source notification gone)
  perform public.emit_ops_exception(v_t, 'incident_clock', 'statutory', 'L self-check healed clock',
    'regulatory_notifications', gen_random_uuid()::text, '[]'::jsonb, '{}'::jsonb, now(), null,
    '[{"key":"open_notification","label":"Open"}]'::jsonb, 'SWEEP-IC', 1);
  v_res := public.close_healed_ops_exceptions();
  if not exists (select 1 from public.ops_exceptions
                  where tenant_id = v_t and type = 'incident_clock' and status = 'superseded') then
    raise exception 'L2: close_healed did not supersede the healed statutory card (healed=%)', v_res;
  end if;

  -- Leave nothing behind (best-effort — assertions above already proved the fix).
  begin
    delete from public.ops_exceptions where tenant_id = v_t;
    delete from public.client_shifts where tenant_id = v_t;
    delete from public.clinical_appointments where tenant_id = v_t;
    delete from public.worker_timesheets where tenant_id = v_t;
    delete from public.tenants where id = v_t;
  exception when others then
    raise notice 'L self-check fixture cleanup incomplete (%) — harmless', sqlerrm;
  end;
end $$;
