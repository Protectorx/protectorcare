-- Phase M — cancellation_payable cards heal when the item is settled.
--
-- Payroll deferral close-out: the fill-supersession trigger closed cards when
-- a fill covered the window, but an item PAID through payroll left its ops
-- card open forever (cancellation_payable was missing from close_healed's
-- list). With payroll now sweeping up ALL pending items (no lower date bound)
-- and cancel-only weeks running, paid is the common exit — heal it.
--
-- Body identical to phase L's close_healed_ops_exceptions plus the
-- cancellation_payable clause.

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
end $$;
revoke all on function public.close_healed_ops_exceptions() from public, anon, authenticated;
grant execute on function public.close_healed_ops_exceptions() to service_role;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims: a paid item's card closes; a pending
-- item's card survives.
-- ---------------------------------------------------------------------------
do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_shift1 uuid; v_shift2 uuid;
  v_paid uuid; v_pending uuid;
begin
  insert into public.tenants (name, slug)
  values ('M check', 'm-'||substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'M client', 'ndis') returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active)
  values (v_t, 'M Worker', true) returning id into v_emp;
  -- One pay item per shift (unique shift_id) — two shifts, non-overlapping.
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, current_date + 7, '09:00', '17:00', 'scheduled') returning id into v_shift1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, current_date + 7, '18:00', '20:00', 'scheduled') returning id into v_shift2;

  insert into public.cancellation_pay_items
      (tenant_id, shift_id, employee_id, shift_date, window_start, window_end, hours, amount_estimate, status)
  values (v_t, v_shift1, v_emp, current_date + 7, '09:00', '17:00', 8, 244.64, 'paid')
  returning id into v_paid;
  insert into public.cancellation_pay_items
      (tenant_id, shift_id, employee_id, shift_date, window_start, window_end, hours, amount_estimate, status)
  values (v_t, v_shift2, v_emp, current_date + 7, '18:00', '20:00', 2, 61.16, 'pending')
  returning id into v_pending;

  perform public.emit_ops_exception(v_t, 'cancellation_payable', 'money', 'M paid item',
    'cancellation_pay_items', v_paid::text, '[]'::jsonb, '{}'::jsonb, null, null, '[]'::jsonb, null, null);
  perform public.emit_ops_exception(v_t, 'cancellation_payable', 'money', 'M pending item',
    'cancellation_pay_items', v_pending::text, '[]'::jsonb, '{}'::jsonb, null, null, '[]'::jsonb, null, null);

  perform public.close_healed_ops_exceptions();

  if not exists (select 1 from public.ops_exceptions
                  where tenant_id = v_t and source_id = v_paid::text and status = 'superseded') then
    raise exception 'M: the PAID item''s card did not heal';
  end if;
  if not exists (select 1 from public.ops_exceptions
                  where tenant_id = v_t and source_id = v_pending::text and status = 'open') then
    raise exception 'M: the PENDING item''s card must stay open';
  end if;

  -- Leave nothing behind (best-effort).
  begin
    delete from public.ops_exceptions where tenant_id = v_t;
    delete from public.cancellation_pay_items where tenant_id = v_t;
    delete from public.client_shifts where tenant_id = v_t;
    delete from public.tenants where id = v_t;
  exception when others then
    raise notice 'M self-check fixture cleanup incomplete (%) — harmless', sqlerrm;
  end;
end $$;
