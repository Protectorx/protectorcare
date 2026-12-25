-- Invoices and payments decided on the server (20261224220400_invoices_payments_server.sql).
--
-- Written as a signed-in manager, the way a modified browser would: an invoice's totals come from its
-- lines; once issued its amounts and lines are fixed and it does not return to draft; payments and
-- credit notes go only through record_payment() / record_credit_note(), which check them; and an
-- invoice is paid only when payments and credits cover it. Each check fails if a rule stops holding.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_mgr uuid; v_emp uuid; v_mgr2 uuid; v_aud uuid; v_cadm uuid;
  v_inv uuid; v_inv2 uuid; v_draft uuid; v_line uuid; v_r uuid; v_r2 uuid;
  j jsonb; n int; v numeric; v_status text; v_txt text;
  fails text := '';
begin
  -- ---- fixtures ---------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('IPS', 'ips-' || substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('IPS Other', 'ips2-' || substr(md5(random()::text),1,8)) returning id into v_t2;
  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid(); v_mgr2 := gen_random_uuid(); v_aud := gen_random_uuid(); v_cadm := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ips-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp, v_mgr2, v_aud, v_cadm]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'IPS Manager'), (v_emp, v_t, 'IPS Worker'), (v_mgr2, v_t2, 'IPS Other Manager'),
    (v_aud, v_t, 'IPS Auditor'), (v_cadm, v_t, 'IPS Company Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  -- An auditor login is dedicated (it holds no other role), so the staff check already refuses it; the
  -- auditor check in record_payment / record_credit_note is a second line.
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp, 'employee'), (v_mgr2, 'manager'), (v_aud, 'auditor'),
    (v_cadm, 'company_admin') on conflict do nothing;

  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  -- ---- I: totals come from the lines -----------------------------------------------------------
  -- I1: a draft written with made-up totals; its lines decide them (25.50 + 10% GST on 20.00 = 27.50).
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-1', 'draft', 999, 99, 1098, 'manual') returning id into v_inv;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_inv, 'Two hours', 2, 10, 10), (v_t, v_inv, 'Materials', 1, 5.50, 0);
  if (select (subtotal, tax_amount, total) from public.invoices where id = v_inv) is distinct from (25.50::numeric(12,2), 2.00::numeric(12,2), 27.50::numeric(12,2)) then
    fails := fails || coalesce(format('[I1 a draft''s header is not its lines: %s] ',
      (select row(subtotal, tax_amount, total)::text from public.invoices where id = v_inv)), '[invoices_payments_server_regression.sql:44 failure (message had a NULL part)]');
  end if;
  -- I2: an invoice can't be created already paid (or sent).
  begin
    insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
    values (v_t, 'IPS-PAID', 'paid', 100, 0, 100, 'manual');
    fails := fails || coalesce('[I2 an invoice was created as paid] ', '[invoices_payments_server_regression.sql:50 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- I3: a draft can't be marked paid.
  begin
    update public.invoices set status = 'paid' where id = v_inv;
    fails := fails || coalesce('[I3 a draft was marked paid with no payment] ', '[invoices_payments_server_regression.sql:56 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- I4: a header edited by hand before issue is put back to the lines' totals when issued.
  update public.invoices set total = 1, subtotal = 1, tax_amount = 0 where id = v_inv;
  update public.invoices set status = 'sent' where id = v_inv;
  if (select (status::text, total) from public.invoices where id = v_inv) is distinct from ('sent'::text, 27.50::numeric(12,2)) then
    fails := fails || coalesce(format('[I4 issuing did not restore the lines'' total: %s] ',
      (select row(status, total)::text from public.invoices where id = v_inv)), '[invoices_payments_server_regression.sql:64 failure (message had a NULL part)]');
  end if;

  -- ---- L: an issued invoice is locked --------------------------------------------------------------
  begin
    update public.invoices set total = 10 where id = v_inv;
    fails := fails || coalesce('[L1 an issued invoice''s total changed] ', '[invoices_payments_server_regression.sql:70 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
    values (v_t, v_inv, 'Extra', 1, 100, 0);
    fails := fails || coalesce('[L2 a line was added to an issued invoice] ', '[invoices_payments_server_regression.sql:76 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  select id into v_line from public.invoice_line_items where invoice_id = v_inv limit 1;
  begin
    update public.invoice_line_items set unit_price = 1 where id = v_line;
    fails := fails || coalesce('[L3 a line of an issued invoice changed] ', '[invoices_payments_server_regression.sql:82 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.invoice_line_items where id = v_line;
    get diagnostics n = row_count;
    if n > 0 then
      fails := fails || coalesce('[L4 a line of an issued invoice was deleted] ', '[invoices_payments_server_regression.sql:89 failure (message had a NULL part)]');
    end if;
  exception when insufficient_privilege then null;
  end;
  begin
    update public.invoices set status = 'draft' where id = v_inv;
    fails := fails || coalesce('[L5 an issued invoice went back to draft] ', '[invoices_payments_server_regression.sql:95 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;

  -- ---- P: payments only through record_payment --------------------------------------------------
  begin
    insert into public.payments (tenant_id, invoice_id, amount, method) values (v_t, v_inv, 27.50, 'cash');
    fails := fails || coalesce('[P1 a payment row was written directly] ', '[invoices_payments_server_regression.sql:102 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.invoice_adjustments (tenant_id, invoice_id, adjustment_type, amount, reason) values (v_t, v_inv, 'credit_note', 27.50, 'direct');
    fails := fails || coalesce('[P1b a credit note was written directly] ', '[invoices_payments_server_regression.sql:107 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- P2: nothing, negative, or more than is owed: refused.
  foreach v in array array[0, -5, 27.51]::numeric[] loop
    begin
      perform public.record_payment(v_inv, v, 'cash');
      fails := fails || coalesce(format('[P2 a payment of %s was accepted] ', v), '[invoices_payments_server_regression.sql:114 failure (message had a NULL part)]');
    exception when sqlstate '22023' then null;
    end;
  end loop;
  -- P3: a part payment leaves it open.
  j := public.record_payment(v_inv, 10, 'bank_transfer', now(), 'EFT 1');
  if (j->>'outstanding')::numeric is distinct from 17.50 or (select status::text from public.invoices where id = v_inv) is distinct from 'sent' then
    fails := fails || coalesce(format('[P3 a part payment: %s] ', j), '[invoices_payments_server_regression.sql:121 failure (message had a NULL part)]');
  end if;
  -- P4: a credit note reduces what is owed (its amount is positive; the type says which way it goes).
  j := public.record_credit_note(v_inv, 2.50, 'Rounding agreed with the family', 'credit_note');
  if (j->>'outstanding')::numeric is distinct from 15.00 then
    fails := fails || coalesce(format('[P4 a credit note: %s] ', j), '[invoices_payments_server_regression.sql:126 failure (message had a NULL part)]');
  end if;
  -- P5: the payment that covers the rest marks it paid.
  j := public.record_payment(v_inv, 15, 'cash');
  if (select status::text from public.invoices where id = v_inv) is distinct from 'paid' or (j->>'outstanding')::numeric <> 0 then
    fails := fails || coalesce(format('[P5 covering the rest did not mark it paid: %s] ', j), '[invoices_payments_server_regression.sql:131 failure (message had a NULL part)]');
  end if;
  -- P6: a fully paid invoice stays paid; P7: no payment on a paid invoice.
  begin
    update public.invoices set status = 'sent' where id = v_inv;
    fails := fails || coalesce('[P6 a fully paid invoice was moved back to sent] ', '[invoices_payments_server_regression.sql:136 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_payment(v_inv, 1, 'cash');
    fails := fails || coalesce('[P7 a payment was recorded on a paid invoice] ', '[invoices_payments_server_regression.sql:141 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
  end;
  -- P8: a debit note reopens it.
  j := public.record_credit_note(v_inv, 5, 'Late cancellation fee', 'debit_note');
  if (select status::text from public.invoices where id = v_inv) is distinct from 'sent' or (j->>'outstanding')::numeric is distinct from 5.00 then
    fails := fails || coalesce(format('[P8 a debit note on a paid invoice: %s] ', j), '[invoices_payments_server_regression.sql:147 failure (message had a NULL part)]');
  end if;
  -- P9: an invoice with payments can't be cancelled.
  begin
    update public.invoices set status = 'cancelled' where id = v_inv;
    fails := fails || coalesce('[P9 an invoice with payments was cancelled] ', '[invoices_payments_server_regression.sql:152 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- P10: no payment or credit note on a draft.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-2', 'draft', 0, 0, 0, 'manual') returning id into v_draft;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_draft, 'Session', 1, 50, 0);
  begin
    perform public.record_payment(v_draft, 50, 'cash');
    fails := fails || coalesce('[P10 a payment was recorded on a draft] ', '[invoices_payments_server_regression.sql:162 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.record_credit_note(v_draft, 5, 'A reason here', 'credit_note');
    fails := fails || coalesce('[P10b a credit note was recorded on a draft] ', '[invoices_payments_server_regression.sql:167 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
  end;
  -- P11: a credit larger than is owed, or of an unknown type: refused.
  update public.invoices set status = 'sent' where id = v_draft;
  begin
    perform public.record_credit_note(v_draft, 60, 'Too much credit', 'credit_note');
    fails := fails || coalesce('[P11 a credit note above what is owed was accepted] ', '[invoices_payments_server_regression.sql:174 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.record_credit_note(v_draft, 5, 'Strange type', 'gift');
    fails := fails || coalesce('[P11b an unknown adjustment type was accepted] ', '[invoices_payments_server_regression.sql:179 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
  end;
  -- P12: the same payment sent twice is recorded once.
  j := public.record_payment(v_draft, 20, 'cash', now(), null, 'ips-key-1');
  j := public.record_payment(v_draft, 20, 'cash', now(), null, 'ips-key-1');
  select count(*) into n from public.payments where invoice_id = v_draft;
  if n <> 1 or not coalesce((j->>'duplicate')::boolean, false) then
    fails := fails || coalesce(format('[P12 a repeated payment was recorded %s times: %s] ', n, j), '[invoices_payments_server_regression.sql:187 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  reset role;

  -- P13: a worker of the organisation, and another organisation's manager, can't record payments.
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.record_payment(v_draft, 1, 'cash');
    fails := fails || coalesce('[P13 a worker recorded a payment] ', '[invoices_payments_server_regression.sql:197 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.record_payment(v_draft, 1, 'cash');
    fails := fails || coalesce('[P13b another organisation''s manager recorded a payment] ', '[invoices_payments_server_regression.sql:206 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- P14: a payment written by server code still only settles an open invoice (never a draft).
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-3', 'draft', 40, 0, 40, 'manual') returning id into v_inv2;
  insert into public.payments (tenant_id, invoice_id, amount, method) values (v_t, v_inv2, 40, 'cash');
  if (select status::text from public.invoices where id = v_inv2) is distinct from 'draft' then
    fails := fails || coalesce('[P14 a payment on a draft marked it paid] ', '[invoices_payments_server_regression.sql:218 failure (message had a NULL part)]');
  end if;
  -- P15: payments are positive (new rows).
  begin
    insert into public.payments (tenant_id, invoice_id, amount, method) values (v_t, v_inv2, -1, 'cash');
    fails := fails || coalesce('[P15 a negative payment row was stored] ', '[invoices_payments_server_regression.sql:223 failure (message had a NULL part)]');
  exception when check_violation then null;
  end;

  -- ---- R: deleting, what an invoice is, and the review's other cases -------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- R1: each line is rounded to the cent, as the invoice form shows it (2 x round(0.33 x 67.56, 2) = 44.58).
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-R1', 'draft', 0, 0, 0, 'manual') returning id into v_r;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r, 'Part hour', 0.33, 67.56, 0), (v_t, v_r, 'Part hour', 0.33, 67.56, 0);
  if (select total from public.invoices where id = v_r) is distinct from 44.58::numeric(12,2) then
    fails := fails || coalesce(format('[R1 per-line rounding: total %s, expected 44.58] ', (select total from public.invoices where id = v_r)), '[invoices_payments_server_regression.sql:236 failure (message had a NULL part)]');
  end if;
  -- R2: an invoice made from a priced entry (coordination) keeps the header it was made with, issued too.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'IPS-R2', 'draft', 33.38, 0, 33.38, 'coordination', gen_random_uuid()) returning id into v_r2;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r2, 'Support coordination (20 min)', 0.33, 100.14, 0);
  update public.invoices set status = 'sent' where id = v_r2;
  if (select (status::text, total) from public.invoices where id = v_r2) is distinct from ('sent'::text, 33.38::numeric(12,2)) then
    fails := fails || coalesce(format('[R2 a coordination invoice''s header was rewritten: %s] ', (select row(status, total)::text from public.invoices where id = v_r2)), '[invoices_payments_server_regression.sql:245 failure (message had a NULL part)]');
  end if;
  -- R3, R4: an invoice with payments can't be deleted, hard or soft (a delete would take its payments).
  begin
    delete from public.invoices where id = v_inv;
    get diagnostics n = row_count;
    if n > 0 then
      fails := fails || coalesce('[R3 an invoice with payments was deleted] ', '[invoices_payments_server_regression.sql:252 failure (message had a NULL part)]');
    end if;
  exception when insufficient_privilege then null;
  end;
  begin
    update public.invoices set deleted_at = now() where id = v_inv;
    fails := fails || coalesce('[R4 an invoice with payments was soft-deleted] ', '[invoices_payments_server_regression.sql:258 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.invoices where id = v_r2;
    get diagnostics n = row_count;
    if n > 0 then
      fails := fails || coalesce('[R4b an issued invoice was deleted] ', '[invoices_payments_server_regression.sql:265 failure (message had a NULL part)]');
    end if;
  exception when insufficient_privilege then null;
  end;
  -- R5: a draft nothing is recorded on can be deleted (soft, then hard).
  update public.invoices set deleted_at = now() where id = v_r;
  delete from public.invoices where id = v_r;
  get diagnostics n = row_count;
  if n <> 1 then
    fails := fails || coalesce(format('[R5 a plain draft could not be deleted (%s rows)] ', n), '[invoices_payments_server_regression.sql:274 failure (message had a NULL part)]');
  end if;
  -- R5b: a draft with a payment against it (written by server code, P14) can't be deleted either.
  begin
    delete from public.invoices where id = v_inv2;
    get diagnostics n = row_count;
    if n > 0 then
      fails := fails || coalesce('[R5b a draft with a payment was deleted] ', '[invoices_payments_server_regression.sql:281 failure (message had a NULL part)]');
    end if;
  exception when insufficient_privilege then null;
  end;
  -- R6: what an invoice is (its type, its source) can't change after it is made.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-R6', 'draft', 0, 0, 0, 'manual') returning id into v_r;
  begin
    update public.invoices set invoice_type = 'vendor_bill' where id = v_r;
    fails := fails || coalesce('[R6 a draft''s type was changed] ', '[invoices_payments_server_regression.sql:290 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.invoices set source_type = 'coordination' where id = v_r;
    fails := fails || coalesce('[R6b a draft''s source was changed] ', '[invoices_payments_server_regression.sql:295 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- R7: only the two kinds the app makes can be created.
  foreach v_txt in array array['invoice ', 'payable'] loop
    begin
      insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, invoice_type)
      values (v_t, 'IPS-R7-' || length(v_txt), 'draft', 0, 0, 0, 'manual', v_txt);
      fails := fails || coalesce(format('[R7 an invoice of type %L was created] ', v_txt), '[invoices_payments_server_regression.sql:303 failure (message had a NULL part)]');
    exception when insufficient_privilege then null;
    end;
  end loop;
  -- R8: a cancelled invoice stays cancelled (no edit-then-reissue round the issue recompute).
  update public.invoices set total = 5000, subtotal = 5000 where id = v_r;
  update public.invoices set status = 'cancelled' where id = v_r;
  begin
    update public.invoices set status = 'sent' where id = v_r;
    fails := fails || coalesce('[R8 a cancelled invoice was issued] ', '[invoices_payments_server_regression.sql:312 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- R8b: the same with a line (so issuing it would otherwise just recompute it): still refused.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-R8B', 'draft', 0, 0, 0, 'manual') returning id into v_r;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r, 'Session', 1, 20, 0);
  update public.invoices set status = 'cancelled' where id = v_r;
  begin
    update public.invoices set status = 'sent' where id = v_r;
    fails := fails || coalesce('[R8b a cancelled invoice with lines was issued] ', '[invoices_payments_server_regression.sql:323 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- R9: a rejected invoice nothing is recorded on goes back to draft; one with a payment does not.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-R9', 'draft', 0, 0, 0, 'manual') returning id into v_r;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r, 'Session', 1, 80, 0);
  update public.invoices set status = 'rejected' where id = v_r;
  update public.invoices set status = 'draft' where id = v_r;
  if (select status::text from public.invoices where id = v_r) is distinct from 'draft' then
    fails := fails || coalesce('[R9 a rejected invoice did not go back to draft] ', '[invoices_payments_server_regression.sql:334 failure (message had a NULL part)]');
  end if;
  update public.invoices set status = 'sent' where id = v_r;
  perform public.record_payment(v_r, 30, 'cash', now(), null, 'ips-key-r9');
  update public.invoices set status = 'rejected' where id = v_r;
  begin
    update public.invoices set status = 'draft' where id = v_r;
    fails := fails || coalesce('[R9b a rejected invoice with a payment went back to draft] ', '[invoices_payments_server_regression.sql:341 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- R9c: a draft rejected before it was issued but with a payment against it (written by server code, P14)
  -- does not go back to draft either.
  update public.invoices set status = 'rejected' where id = v_inv2;
  begin
    update public.invoices set status = 'draft' where id = v_inv2;
    fails := fails || coalesce('[R9c a rejected draft with a payment went back to draft] ', '[invoices_payments_server_regression.sql:349 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- R10: a payment key used before must be the same payment (same invoice, same amount).
  begin
    perform public.record_payment(v_draft, 5, 'cash', now(), null, 'ips-key-r9');
    fails := fails || coalesce('[R10 a used payment key was taken for another invoice] ', '[invoices_payments_server_regression.sql:355 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;
  begin
    perform public.record_payment(v_r, 31, 'cash', now(), null, 'ips-key-r9');
    fails := fails || coalesce('[R10b a used payment key was taken for another amount] ', '[invoices_payments_server_regression.sql:360 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  -- R11: a payable (what the organisation owes, such as a plan-manager payable) is paid by its payment run, not record_payment.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id, invoice_type)
  values (v_t, 'IPS-R11', 'sent', 70, 0, 70, 'purchase_order', gen_random_uuid(), 'payable') returning id into v_r2;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.record_payment(v_r2, 70, 'bank_transfer');
    fails := fails || coalesce('[R11 a plan-manager payable was paid through record_payment] ', '[invoices_payments_server_regression.sql:371 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  -- R12: a worker, and another organisation's manager, can't record credit notes.
  foreach v_r2 in array array[v_emp, v_mgr2] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_r2, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    begin
      perform public.record_credit_note(v_draft, 1, 'Not theirs to give', 'credit_note');
      fails := fails || coalesce(format('[R12 %s recorded a credit note] ', case when v_r2 = v_emp then 'a worker' else 'another organisation''s manager' end), '[invoices_payments_server_regression.sql:382 failure (message had a NULL part)]');
    exception when insufficient_privilege then null;
    end;
    perform set_config('role', 'postgres', true);
    reset role;
  end loop;
  perform set_config('request.jwt.claims', '', true);

  -- ---- S: the second review's cases ----------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-S1', 'draft', 0, 0, 0, 'manual') returning id into v_r;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r, 'Session', 1, 10, 0);
  -- S1: a soft delete changes nothing else (it skipped every other rule: paid at 5000, then undeleted).
  begin
    update public.invoices set deleted_at = now(), status = 'paid', total = 5000, subtotal = 5000 where id = v_r;
    fails := fails || coalesce('[S1 a soft delete also marked the invoice paid at 5000] ', '[invoices_payments_server_regression.sql:400 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.invoices set deleted_at = now(), total = 5000 where id = v_r;
    fails := fails || coalesce('[S1b a soft delete also changed the total] ', '[invoices_payments_server_regression.sql:405 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- S2: a soft-deleted invoice is restored only as it was (Data Recycle); it is not changed while deleted.
  update public.invoices set deleted_at = now() where id = v_r;
  begin
    update public.invoices set deleted_at = null, status = 'paid', total = 5000, subtotal = 5000 where id = v_r;
    fails := fails || coalesce('[S2 a deleted invoice was restored as paid at 5000] ', '[invoices_payments_server_regression.sql:412 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.invoices set total = 5000 where id = v_r;
    fails := fails || coalesce('[S2b a deleted invoice was changed] ', '[invoices_payments_server_regression.sql:417 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  update public.invoices set deleted_at = null where id = v_r;
  if (select (deleted_at is null, status::text, total) from public.invoices where id = v_r) is distinct from (true, 'draft'::text, 10::numeric) then
    fails := fails || coalesce(format('[S2c a plain restore did not bring the draft back as it was: %s] ',
      (select row(deleted_at, status, total)::text from public.invoices where id = v_r)), '[invoices_payments_server_regression.sql:423 failure (message had a NULL part)]');
  end if;
  -- S3: an invoice once issued doesn't go back to draft through rejected (it was: sent, rejected, draft,
  -- edited, sent again at a new price; or deleted).
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-S3', 'draft', 0, 0, 0, 'manual') returning id into v_r;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r, 'Session', 1, 60, 0);
  update public.invoices set status = 'sent' where id = v_r;
  update public.invoices set status = 'rejected' where id = v_r;
  begin
    update public.invoices set status = 'draft' where id = v_r;
    fails := fails || coalesce('[S3 an issued, then rejected invoice went back to draft] ', '[invoices_payments_server_regression.sql:435 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  if (select first_issued_at from public.invoices where id = v_r) is null then
    fails := fails || coalesce('[S3b issuing did not stamp first_issued_at] ', '[invoices_payments_server_regression.sql:439 failure (message had a NULL part)]');
  end if;
  -- S4: the browser can't clear (or set) when an invoice was first issued.
  update public.invoices set first_issued_at = null where id = v_r;
  if (select first_issued_at from public.invoices where id = v_r) is null then
    fails := fails || coalesce('[S4 the browser cleared first_issued_at] ', '[invoices_payments_server_regression.sql:444 failure (message had a NULL part)]');
  end if;
  -- S5: once issued, its number and who it is for are fixed; what it was made from never changes.
  begin
    update public.invoices set invoice_number = 'IPS-S3-X' where id = v_r;
    fails := fails || coalesce('[S5 an issued invoice''s number changed] ', '[invoices_payments_server_regression.sql:449 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.invoices set billing_client_id = gen_random_uuid() where id = v_r;
    fails := fails || coalesce('[S5b an issued invoice''s client changed] ', '[invoices_payments_server_regression.sql:454 failure (message had a NULL part)]');
  exception when insufficient_privilege or foreign_key_violation then null;
  end;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'IPS-S5', 'draft', 40, 0, 40, 'coordination', gen_random_uuid()) returning id into v_r2;
  begin
    update public.invoices set source_id = gen_random_uuid() where id = v_r2;
    fails := fails || coalesce('[S5c a draft''s source_id changed] ', '[invoices_payments_server_regression.sql:461 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- S6: an invoice made from something else keeps its amounts, as a draft too.
  begin
    update public.invoices set total = 12000, subtotal = 12000 where id = v_r2;
    fails := fails || coalesce('[S6 the browser changed a coordination draft''s total] ', '[invoices_payments_server_regression.sql:467 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
  values (v_t, 'IPS-S6', 'draft', 120, 0, 120, 'ndis_claim', gen_random_uuid()) returning id into v_r2;
  perform set_config('role', 'authenticated', true);
  begin
    update public.invoices set total = 12000, subtotal = 12000 where id = v_r2;
    fails := fails || coalesce('[S6b the browser changed a server-made draft''s total] ', '[invoices_payments_server_regression.sql:477 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  update public.invoices set status = 'sent' where id = v_r2;
  if (select total from public.invoices where id = v_r2) is distinct from 120::numeric then
    fails := fails || coalesce('[S6c a server-made invoice was not issued at its own total] ', '[invoices_payments_server_regression.sql:482 failure (message had a NULL part)]');
  end if;
  -- S7: the browser creates only the app's own kinds of invoice.
  foreach v_txt in array array['ndis_claim', 'participant_week', 'pm_intake'] loop
    begin
      insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
      values (v_t, 'IPS-S7-' || v_txt, 'draft', 7777, 0, 7777, v_txt, gen_random_uuid());
      fails := fails || coalesce(format('[S7 the browser created a %s invoice] ', v_txt), '[invoices_payments_server_regression.sql:489 failure (message had a NULL part)]');
    exception when insufficient_privilege then null;
    end;
  end loop;
  -- S8: a manual invoice needs a line to be issued, and nothing is issued below $0.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-S8', 'draft', 900, 0, 900, 'manual') returning id into v_r;
  begin
    update public.invoices set status = 'sent' where id = v_r;
    fails := fails || coalesce('[S8 a manual invoice with no lines was issued at its typed total] ', '[invoices_payments_server_regression.sql:498 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r, 'Refund', 1, -250, 0);
  begin
    update public.invoices set status = 'sent' where id = v_r;
    fails := fails || coalesce('[S8b an invoice was issued for -250] ', '[invoices_payments_server_regression.sql:505 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- S9: a draft the approval flow rejected and then sent is issued at its lines' totals (not its header).
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-S9', 'draft', 0, 0, 0, 'manual') returning id into v_r;
  insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
  values (v_t, v_r, 'Session', 1, 45, 0);
  update public.invoices set total = 4500, subtotal = 4500 where id = v_r;
  update public.invoices set status = 'rejected' where id = v_r;
  update public.invoices set status = 'sent' where id = v_r;
  if (select total from public.invoices where id = v_r) is distinct from 45::numeric then
    fails := fails || coalesce(format('[S9 a rejected draft was sent at %s, not its lines'' 45] ', (select total from public.invoices where id = v_r)), '[invoices_payments_server_regression.sql:517 failure (message had a NULL part)]');
  end if;
  -- S10: writing off or discounting is a company admin's decision; a payable takes no credit note.
  begin
    perform public.record_credit_note(v_r, 45, 'Bad debt, written off', 'write_off');
    fails := fails || coalesce('[S10 a manager wrote an invoice off] ', '[invoices_payments_server_regression.sql:522 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  select id into v_r2 from public.invoices where invoice_number = 'IPS-R11' and tenant_id = v_t;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.record_credit_note(v_r2, 10, 'Credit on a payable', 'credit_note');
    fails := fails || coalesce('[S10b a credit note was recorded on a payable] ', '[invoices_payments_server_regression.sql:531 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_cadm, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  j := public.record_credit_note(v_r, 45, 'Bad debt, written off', 'write_off');
  if (select status::text from public.invoices where id = v_r) is distinct from 'paid' then
    fails := fails || coalesce(format('[S10c a company admin''s write-off did not settle the invoice: %s] ', j), '[invoices_payments_server_regression.sql:540 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  reset role;
  -- S11: an auditor records neither payments nor credit notes.
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.record_payment(v_draft, 1, 'cash');
    fails := fails || coalesce('[S11 an auditor recorded a payment] ', '[invoices_payments_server_regression.sql:549 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_credit_note(v_draft, 1, 'Auditor credit', 'credit_note');
    fails := fails || coalesce('[S11b an auditor recorded a credit note] ', '[invoices_payments_server_regression.sql:554 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ---- X: an import's steps against the real rules (SEC8B: src/lib/invoice-import.ts) ------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- X1: a manual draft with the file's header, its one line at the rate that gives back the file's tax, issued,
  -- then paid by record_payment dated by the invoice: the server's totals are the file's.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-X1', 'draft', 7.77, 0.78, 8.55, 'manual') returning id into v_r;
  insert into public.invoice_line_items (id, tenant_id, invoice_id, description, quantity, unit_price, tax_rate, sort_order)
  values ('5ec8b1e7-0000-4000-8000-000000000001'::text::uuid, v_t, v_r, 'Imported invoice total', 1, 7.77, 10.038610038610038, 0);
  update public.invoices set status = 'sent' where id = v_r;
  if (select (subtotal, tax_amount, total, status::text) from public.invoices where id = v_r) is distinct from (7.77::numeric, 0.78::numeric, 8.55::numeric, 'sent'::text) then
    fails := fails || coalesce(format('[X1 an imported invoice was not issued at the file''s amounts: %s] ',
      (select row(subtotal, tax_amount, total, status)::text from public.invoices where id = v_r)), '[invoices_payments_server_regression.sql:573 failure (message had a NULL part)]');
  end if;
  j := public.record_payment(v_r, public.invoice_outstanding(v_r), 'other', '2026-01-15T00:00:00Z'::timestamptz, 'Imported (data migration)', 'import:' || v_r::text);
  if (select status::text from public.invoices where id = v_r) is distinct from 'paid'
     or (select paid_at from public.payments where invoice_id = v_r) is distinct from '2026-01-15T00:00:00Z'::timestamptz then
    fails := fails || coalesce(format('[X1b an imported paid invoice: %s] ', j), '[invoices_payments_server_regression.sql:578 failure (message had a NULL part)]');
  end if;
  -- X2: a second line with the import line's id (a re-run, or two imports at once) is refused.
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'IPS-X2', 'draft', 110, 0, 110, 'manual') returning id into v_r2;
  insert into public.invoice_line_items (id, tenant_id, invoice_id, description, quantity, unit_price, tax_rate, sort_order)
  values ('5ec8b1e7-0000-4000-8000-000000000002'::text::uuid, v_t, v_r2, 'Imported invoice total', 1, 110, 0, 0);
  begin
    insert into public.invoice_line_items (id, tenant_id, invoice_id, description, quantity, unit_price, tax_rate, sort_order)
    values ('5ec8b1e7-0000-4000-8000-000000000002'::text::uuid, v_t, v_r2, 'Imported invoice total', 1, 110, 0, 0);
    fails := fails || coalesce('[X2 a second import line was added to the same invoice] ', '[invoices_payments_server_regression.sql:588 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ---- A: audit and grants ----------------------------------------------------------------------
  select count(*) into n from public.audit_logs where entity_id = v_inv and action = 'invoice_payment_recorded';
  if n <> 2 then
    fails := fails || coalesce(format('[A1 %s payment audit rows, expected 2] ', n), '[invoices_payments_server_regression.sql:598 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.audit_logs where entity_id = v_inv and action = 'invoice_adjustment_recorded';
  if n <> 2 then
    fails := fails || coalesce(format('[A2 %s adjustment audit rows, expected 2] ', n), '[invoices_payments_server_regression.sql:602 failure (message had a NULL part)]');
  end if;
  if not ('invoice_payment_recorded' = any (public.audit_server_only_actions()))
     or not ('invoice_adjustment_recorded' = any (public.audit_server_only_actions())) then
    fails := fails || coalesce('[A3 the payment audit actions are not server-only] ', '[invoices_payments_server_regression.sql:606 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.record_payment(uuid, numeric, public.payment_method, timestamptz, text, text)', 'execute')
     or has_function_privilege('anon', 'public.record_credit_note(uuid, numeric, text, text)', 'execute') then
    fails := fails || coalesce('[A4 anon may record payments or credit notes] ', '[invoices_payments_server_regression.sql:610 failure (message had a NULL part)]');
  end if;
  -- has_any_column_privilege also sees column grants, which has_table_privilege misses.
  if has_any_column_privilege('authenticated', 'public.payments', 'insert') or has_any_column_privilege('authenticated', 'public.payments', 'update')
     or has_table_privilege('authenticated', 'public.payments', 'delete') or has_any_column_privilege('authenticated', 'public.invoice_adjustments', 'insert')
     or has_any_column_privilege('authenticated', 'public.invoice_adjustments', 'update') or has_table_privilege('authenticated', 'public.invoice_adjustments', 'delete')
     or has_any_column_privilege('anon', 'public.payments', 'insert') or has_any_column_privilege('anon', 'public.invoice_adjustments', 'insert') then
    fails := fails || coalesce('[A5 authenticated may still write payments or adjustments directly] ', '[invoices_payments_server_regression.sql:617 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public._invoice_settle(uuid)', 'execute') then
    fails := fails || coalesce('[A6 authenticated may run _invoice_settle] ', '[invoices_payments_server_regression.sql:620 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'INVOICES PAYMENTS SERVER REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'invoices payments server regression: all checks passed';
end $$;

rollback;
