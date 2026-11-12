CREATE OR REPLACE FUNCTION public.sweep_ops_exceptions()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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
end $function$

