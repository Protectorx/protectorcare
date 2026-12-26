-- Q54: the bills a pay run books add up to the money that leaves the organisation, and say what they are made of.
--
-- approve_payroll_run booked the wage bill (WAGE) at the run's gross. The gross already holds the PAYG withheld, which
-- the PAYG bill (TAX) books again for the ATO, and the salary sacrifice, which the super bill (SUPER) books again for
-- the funds; so the bills came to the gross plus the PAYG and the sacrifice, and a wage bill paid as booked overpaid
-- the workers. correct_payroll_entry kept a draft wage bill at the corrected gross the same way.
--
-- Now the wage bill is the run's net pay (what the workers are paid, travel reimbursements included), the PAYG bill the
-- PAYG withheld, and the super bill the super (guarantee and sacrifice): together, net + PAYG + super = gross + super
-- guarantee, the run's cost. Each bill has line items, out of scope of GST (wages, PAYG and super are not supplies):
--   WAGE   1 net wages (the net less the travel reimbursements)        2 travel reimbursements, if any
--   TAX    1 PAYG withheld (W2)
--   SUPER  1 super guarantee (the super less the sacrifice)            2 salary sacrifice, if any
-- so the wages-expense lines (WAGE 1, TAX 1, SUPER 2) come to the gross and SUPER 1 to the guarantee. A bill's total is
-- the sum of its lines. The bills still have no contact: the accounting sync pushes only invoices with one, and pushes
-- them as sales invoices. The Finance page exports them to Xero as bills, in a file of their own.
--
-- _payroll_run_bill_lines states the lines once; _payroll_write_bill_lines writes them, and the bill's total from them,
-- on a draft pay-run bill. approve_payroll_run writes them on the bills it books; correct_payroll_entry writes them
-- again on the draft bills of the run it corrects (a bill already issued is reported, as before). The writer is
-- SECURITY DEFINER, as every writer of the invoice tables is (audit_money_security V2); neither helper is callable
-- through the API. Patched in place on the live definitions (20261225195500 and Q53's
-- 20261226152100; 20260929050000): LF-normalised, each text found exactly once, skipped when applied.
--
-- Bills booked before this that are still drafts are written again from their runs (below): their lines, and a draft
-- wage bill's total moves from the gross to the net, as a correction would move it. Bills already issued keep their
-- amounts and have no lines; a wage bill booked at the gross is listed by this query, for a person to correct:
--   select i.invoice_number, i.status, i.total, r.run_number, r.total_gross, r.total_net from public.invoices i
--     join public.payroll_runs r on r.id = i.source_id
--    where i.source_type = 'payroll' and i.deleted_at is null and i.total = r.total_gross and r.total_gross <> r.total_net;

create or replace function public._payroll_run_bill_lines(_run_id uuid)
returns table (source_type text, sort_order int, description text, amount numeric)
language sql stable set search_path to 'public', 'pg_catalog' as $$
  with r as (select * from public.payroll_runs where id = _run_id),
  k as (select coalesce(round(sum(coalesce((pe.breakdown_json->'reimbursements'->>'km_travel')::numeric, 0)), 2), 0) as km
          from public.payroll_entries pe where pe.payroll_run_id = _run_id),
  s as (select coalesce(round(sum(coalesce(sr.salary_sacrifice_amount, 0)), 2), 0) as sac
          from public.super_records sr where sr.payroll_run_id = _run_id)
  select x.source_type, x.sort_order, x.description, x.amount
    from r, k, s, lateral (values
      ('payroll', 1, 'Net wages: gross wages less PAYG withheld and salary sacrifice (' || r.run_number || ', ' || r.period_start || ' to ' || r.period_end || ')',
       r.total_net - k.km),
      ('payroll', 2, 'Travel reimbursements paid with the wages (not wages: no PAYG or super) (' || r.run_number || ')', k.km),
      ('payroll_tax', 1, 'PAYG withheld from wages, reported at W2 and paid to the ATO (' || r.run_number || ')', r.total_tax),
      ('payroll_super', 1, 'Super guarantee contributions (' || r.run_number || ')', r.total_super - least(r.total_super, greatest(s.sac, 0))),
      ('payroll_super', 2, 'Salary sacrifice contributions, out of the workers'' gross wages (' || r.run_number || ')', least(r.total_super, greatest(s.sac, 0)))
    ) as x(source_type, sort_order, description, amount)
   where x.amount <> 0 or x.sort_order = 1
$$;

create or replace function public._payroll_write_bill_lines(_invoice_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_inv public.invoices; v_total numeric;
begin
  select * into v_inv from public.invoices where id = _invoice_id for update;
  if v_inv.id is null or v_inv.source_type not in ('payroll', 'payroll_tax', 'payroll_super') or v_inv.status <> 'draft' then
    raise exception 'payroll_bill_not_draft: % is not a draft pay-run bill', coalesce(v_inv.invoice_number, _invoice_id::text);
  end if;
  delete from public.invoice_line_items where invoice_id = _invoice_id;
  -- (subtotal is generated: quantity x unit_price)
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, sort_order, gst_treatment)
  select v_inv.tenant_id, _invoice_id, l.description, 1, l.amount, 0, l.sort_order, 'out_of_scope'
    from public._payroll_run_bill_lines(v_inv.source_id) l
   where l.source_type = v_inv.source_type
   order by l.sort_order;
  select coalesce(sum(subtotal), 0) into v_total from public.invoice_line_items where invoice_id = _invoice_id;
  update public.invoices set subtotal = v_total, tax_amount = 0, total = v_total, updated_at = now() where id = _invoice_id;
end $$;

revoke all on function public._payroll_run_bill_lines(uuid) from public, anon, authenticated;
revoke all on function public._payroll_write_bill_lines(uuid) from public, anon, authenticated;

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 1. approval: the wage bill at the net, and every bill's lines
      (1, 'public.approve_payroll_run(uuid,numeric)',
$o1$    VALUES (v_tenant, v_num, v_run.total_gross, 0, v_run.total_gross, 'draft', 'vendor_bill', coalesce(v_run.payment_date, v_run.period_end), v_uid, 'payroll', _run_id,
            'Wages: ' || v_run.run_number$o1$,
$n1$    VALUES (v_tenant, v_num, v_run.total_net, 0, v_run.total_net, 'draft', 'vendor_bill', coalesce(v_run.payment_date, v_run.period_end), v_uid, 'payroll', _run_id,
            'Wages (net pay): ' || v_run.run_number$n1$),
      (2, 'public.approve_payroll_run(uuid,numeric)',
$o2$    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
$o2$,
$n2$    END IF;
  END IF;
  -- Q54: each bill's lines, and its total from them
  PERFORM public._payroll_write_bill_lines((b->>'id')::uuid) FROM jsonb_array_elements(v_bills) b;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
$n2$),
      -- 2. a correction: a draft bill is written again from the corrected run
      (3, 'public.correct_payroll_entry(uuid,text,numeric,numeric,numeric,numeric,numeric,numeric,uuid)',
$o3$    select total_gross, total_tax, total_super into v_totals from public.payroll_runs where id = v_run.id;
$o3$,
$n3$    select total_gross, total_tax, total_super, total_net into v_totals from public.payroll_runs where id = v_run.id;
$n3$),
      (4, 'public.correct_payroll_entry(uuid,text,numeric,numeric,numeric,numeric,numeric,numeric,uuid)',
$o4$      v_expected := case v_type when 'payroll' then v_totals.total_gross when 'payroll_tax'$o4$,
$n4$      v_expected := case v_type when 'payroll' then v_totals.total_net when 'payroll_tax'$n4$),
      (5, 'public.correct_payroll_entry(uuid,text,numeric,numeric,numeric,numeric,numeric,numeric,uuid)',
$o5$      elsif v_bill.total is distinct from v_expected then
        if v_bill.st = 'draft' and not v_bill.locked then
          update public.invoices set subtotal = v_expected, total = round(v_expected + coalesce(tax_amount, 0), 2), updated_at = now()
           where id = v_bill.id;
        else
          v_warn := v_warn || jsonb_build_array(jsonb_build_object('bill_type', v_type, 'problem', 'not_draft',
            'invoice_id', v_bill.id, 'invoice_number', v_bill.invoice_number, 'status', v_bill.st,
            'recorded_total', v_bill.total, 'expected_total', v_expected));
        end if;
      end if;
$o5$,
$n5$      elsif v_bill.st = 'draft' and not v_bill.locked then
        -- Q54: its lines written again from the corrected run, and its total from them
        perform public._payroll_write_bill_lines(v_bill.id);
      elsif v_bill.total is distinct from v_expected then
          v_warn := v_warn || jsonb_build_array(jsonb_build_object('bill_type', v_type, 'problem', 'not_draft',
            'invoice_id', v_bill.id, 'invoice_number', v_bill.invoice_number, 'status', v_bill.st,
            'recorded_total', v_bill.total, 'expected_total', v_expected));
      end if;
$n5$)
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
      raise exception 'Q54: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- The draft pay-run bills booked before this: written again from their runs (lines, and the total from them).
do $$
declare v_n int := 0; b record;
begin
  for b in select i.id from public.invoices i
            where i.source_type in ('payroll', 'payroll_tax', 'payroll_super') and i.status = 'draft' and i.deleted_at is null
              and not coalesce(i.is_locked, false)
              and exists (select 1 from public.payroll_runs r where r.id = i.source_id)
              and not exists (select 1 from public.invoice_line_items l where l.invoice_id = i.id)
  loop
    perform public._payroll_write_bill_lines(b.id);
    v_n := v_n + 1;
  end loop;
  if v_n > 0 then raise notice 'Q54: % draft pay-run bill(s) written again from their runs', v_n; end if;
end $$;
