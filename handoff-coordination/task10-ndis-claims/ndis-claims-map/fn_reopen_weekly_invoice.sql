CREATE OR REPLACE FUNCTION public.reopen_weekly_invoice(_invoice_id uuid, _reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_tenant uuid := public._weekly_invoice_staff_tenant();
  inv record; v_locked jsonb; v_n int; v_msg text;
begin
  if coalesce(length(btrim(_reason)), 0) < 5 then
    raise exception 'Give a reason for reverting to draft (at least 5 characters)' using errcode = '22023';
  end if;
  select * into inv from public.invoices where id = _invoice_id for update;
  if not found or inv.tenant_id is distinct from v_tenant or inv.deleted_at is not null then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  if inv.source_type is distinct from 'participant_week' then
    raise exception 'Only weekly invoices use Revert to draft here' using errcode = '22023';
  end if;
  if inv.status::text <> 'disputed' then
    raise exception 'Only a disputed weekly invoice can go back to draft (this one is %)', inv.status using errcode = '22023';
  end if;

  v_locked := public._weekly_invoice_locked_claims(inv.id);
  v_n := jsonb_array_length(v_locked);
  if v_n > 0 then
    v_msg := format('%s NDIS claim(s) on %s have already been submitted or paid. They will NOT be changed by this correction; adjust or cancel them with the NDIA separately.',
                    v_n, inv.invoice_number);
  end if;

  perform set_config('protectorcare.weekly_invoice_reopen', inv.id::text, true);
  update public.invoices
     set status = 'draft',
         base_invoice_number = coalesce(base_invoice_number, invoice_number),
         reopened_at = now(), reopened_by = auth.uid(), reopen_reason = btrim(_reason),
         is_locked = false, locked_at = null, updated_at = now()
   where id = inv.id;
  perform set_config('protectorcare.weekly_invoice_reopen', '', true);

  insert into public.invoice_revisions
    (tenant_id, invoice_id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor)
  values
    (inv.tenant_id, inv.id, 'reopened', inv.revision, inv.invoice_number, inv.invoice_number, inv.total, inv.total,
     btrim(_reason), jsonb_build_object('locked_claims', v_locked), auth.uid());
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, auth.uid(), 'weekly_invoice_reopened', 'invoice', inv.id,
          jsonb_build_object('invoice_number', inv.invoice_number, 'reason', btrim(_reason), 'total', inv.total,
                             'locked_claims', v_n));
  if v_n > 0 then
    perform public._notify_tenant_managers(inv.tenant_id, 'Disputed invoice has submitted NDIS claims', v_msg, 'warning', '/finance');
  end if;

  return jsonb_build_object('reopened', true, 'invoice_id', inv.id, 'invoice_number', inv.invoice_number,
    'next_number', coalesce(inv.base_invoice_number, inv.invoice_number) || '-' || lpad((inv.revision + 1)::text, 2, '0'),
    'locked_claims', v_n, 'message', v_msg);
end $function$

