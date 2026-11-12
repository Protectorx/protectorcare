CREATE OR REPLACE FUNCTION public.close_healed_ops_exceptions()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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

  -- cancellation_payable (phase M): the pay item left ''pending'' — paid on a
  -- payroll run, or superseded by a fill the trigger missed. The card's work
  -- is done; the payslip is the record now.
  update public.ops_exceptions oe
     set status = 'superseded', resolved_at = now(), updated_at = now(),
         resolution_note = 'auto-closed: the cancellation pay item was settled (paid or superseded)'
   where oe.status = 'open' and oe.type = 'cancellation_payable'
     and oe.source_table = 'cancellation_pay_items'
     and not exists (select 1 from public.cancellation_pay_items cpi
                      where cpi.id::text = oe.source_id and cpi.status = 'pending');
  get diagnostics v_n = row_count; v_total := v_total + v_n;

  perform set_config('app.ops_resolution', '', true);
  return jsonb_build_object('healed', v_total);
end $function$

