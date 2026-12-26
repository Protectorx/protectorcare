-- NDIS claim money on the server (20261224094900_ndis_claim_money_server_side, board task SEC2 fix F1). Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Pins:
--   M1  a claim not yet lodged always carries total = round(quantity x unit_price, 2) (hours x unit_price when it has
--       no quantity), whatever total was sent, on insert and on every later write (quantity, price or a bare total)
--   M1f a claim with no status counts as a draft (as invoice_ndis_claims and the weekly re-issue treat it)
--   M2  once a claim is lodged (exported, submitted, or no longer a draft) its participant (client, NDIS number),
--       item, quantity, hours, price, total, GST code, shift, dates and claim type cannot change, even after it is
--       re-opened to draft (money_locked_at is stamped and cannot be cleared); its status, payment outcome, reference
--       and notes can
--   M3  a claim lodged before the migration keeps the total it was saved with, and one exported or submitted while
--       still a draft (no lock stamp yet), or exported and re-opened (it keeps its reference), is locked too
--   M2f a lodged claim cannot be deleted, even with its reference and outcome cleared
--   M4  the claim gate still refuses an over-limit price (it runs first); claims made from invoices are covered by
--       weekly_invoices_regression.sql and the other claim suites, which run with this trigger in place
--   M5  hygiene: the trigger is in place; its function is not callable by clients and has a pinned search_path

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_item text; v_cap numeric;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c_old uuid; c_oldx uuid; c_olds uuid; c_oldr uuid;
  v_today date := (now() at time zone 'UTC')::date;
  r record; v_err text; v_txt text;
  fails text := '';
begin
  select item_number, price_national into v_item, v_cap
    from ndis.papl_catalogue
   where price_national > 10 and effective_from <= current_date and (effective_to is null or effective_to >= current_date)
   order by item_number limit 1;
  if v_item is null then raise exception 'ndis_claim_money_regression: no current priced catalogue item'; end if;

  insert into public.tenants (name, slug) values ('NCM', 'ncm-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at, registration_number)
  values (v_t, 'ndis', 'registered', now(), '4050012345');
  insert into public.clients (tenant_id, name, segment) values (v_t, 'NCM Pat', 'ndis') returning id into v_p;

  -- ---- M1 the total of a claim not yet lodged ------------------------------------------------------------
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, ndis_number)
  values (v_t, v_p, v_item, 2.5, 10.13, 999999, v_today - 3, v_today - 3, 'draft', '430000123') returning id into c1;
  if (select total from public.ndis_claims where id = c1) is distinct from 25.33 then
    fails := fails || coalesce('[M1a insert kept the total sent: ' || (select total from public.ndis_claims where id = c1) || '] ', '[M1a failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set quantity = 3 where id = c1;
  if (select total from public.ndis_claims where id = c1) is distinct from 30.39 then
    fails := fails || coalesce('[M1b total not recomputed on a quantity change] ', '[M1b failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set unit_price = 10 where id = c1;
  update public.ndis_claims set total = 1 where id = c1;   -- a bare total change is put right
  if (select total from public.ndis_claims where id = c1) is distinct from 30.00 then
    fails := fails || coalesce('[M1c a bare total change was kept: ' || (select total from public.ndis_claims where id = c1) || '] ', '[M1c failure (message had a NULL part)]');
  end if;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, null, 10, 50, v_today - 3, v_today - 3, 'draft') returning id into c2;
  if (select total from public.ndis_claims where id = c2) is distinct from 0.00 then
    fails := fails || coalesce('[M1d a claim with no quantity or hours claims nothing, got ' || (select total from public.ndis_claims where id = c2) || '] ', '[M1d failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set quantity = 0, hours = 1.5 where id = c2;   -- an hourly claim with only hours
  if (select total from public.ndis_claims where id = c2) is distinct from 15.00 then
    fails := fails || coalesce('[M1e an hours-only claim: ' || (select total from public.ndis_claims where id = c2) || '] ', '[M1e failure (message had a NULL part)]');
  end if;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 2, 10, 77, v_today - 3, v_today - 3, null) returning id into c4;
  update public.ndis_claims set quantity = 3 where id = c4;
  if (select total from public.ndis_claims where id = c4) is distinct from 30.00 then
    fails := fails || coalesce('[M1f a claim with no status was not treated as a draft: ' || (select total from public.ndis_claims where id = c4) || '] ', '[M1f failure (message had a NULL part)]');
  end if;

  -- ---- M2 a lodged claim -----------------------------------------------------------------------------------
  update public.ndis_claims set payment_status = 'pending', claim_reference = 'NCM-1' where id = c1;   -- exported
  for r in
    select * from (values
      ('quantity', 'update public.ndis_claims set quantity = 4 where id = $1'),
      ('hours', 'update public.ndis_claims set hours = 4 where id = $1'),
      ('unit_price', 'update public.ndis_claims set unit_price = 9 where id = $1'),
      ('total', 'update public.ndis_claims set total = 1 where id = $1'),
      ('support_item_number', 'update public.ndis_claims set support_item_number = support_item_number || ''_X'' where id = $1'),
      ('supports_delivered_from', 'update public.ndis_claims set supports_delivered_from = supports_delivered_from - 1 where id = $1'),
      ('supports_delivered_to', 'update public.ndis_claims set supports_delivered_to = coalesce(supports_delivered_to, supports_delivered_from) + 1 where id = $1'),
      ('claim_date', 'update public.ndis_claims set claim_date = claim_date - 1 where id = $1'),
      ('claim_type', 'update public.ndis_claims set claim_type = ''CANC'' where id = $1'),
      ('client_id', 'update public.ndis_claims set client_id = gen_random_uuid() where id = $1'),
      ('ndis_number (another number with the same last digits)', 'update public.ndis_claims set ndis_number = ''431999123'' where id = $1'),
      ('service_booking_id', 'update public.ndis_claims set service_booking_id = gen_random_uuid() where id = $1'),
      ('ndis_number_mask (written directly)', 'update public.ndis_claims set ndis_number_mask = ''******999'' where id = $1'),
      ('gst_code', 'update public.ndis_claims set gst_code = ''P1'' where id = $1'),
      ('shift_id', 'update public.ndis_claims set shift_id = gen_random_uuid() where id = $1'),
      ('registration_number', 'update public.ndis_claims set registration_number = ''4050099999'' where id = $1'),
      ('abn', 'update public.ndis_claims set abn = ''51824753556'' where id = $1'),
      ('quantity, re-opened to draft in the same write', 'update public.ndis_claims set payment_status = null, quantity = 5 where id = $1')
    ) as t(col, stmt)
  loop
    v_err := null;
    begin
      execute r.stmt using c1;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or v_err not like 'Claim NCM-1 has been lodged%' then
      fails := fails || coalesce('[M2a ' || r.col || ' of an exported claim: ' || coalesce(v_err, 'changed') || '] ', '[M2a failure (message had a NULL part)]');
    end if;
  end loop;
  -- the outcome, reference, notes and status still change; the money does not
  update public.ndis_claims
     set status = 'paid', payment_status = 'paid', payment_amount = 30, reconciled_at = now(), notes = 'paid in full',
         claim_reference = 'NCM-1'
   where id = c1;
  if (select (status, payment_status, payment_amount, total)::text from public.ndis_claims where id = c1)
     is distinct from '(paid,paid,30,30.00)' then
    fails := fails || coalesce('[M2b outcome on a lodged claim: ' || (select (status, payment_status, payment_amount, total)::text from public.ndis_claims where id = c1) || '] ', '[M2b failure (message had a NULL part)]');
  end if;
  -- submitted (invoice_ndis_claims) and a non-draft status are lodged too
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, 10, 10, v_today - 3, v_today - 3, 'draft') returning id into c3;
  update public.ndis_claims set submitted_at = now() where id = c3;
  v_err := null;
  begin update public.ndis_claims set unit_price = 11 where id = c3; exception when others then v_err := sqlerrm; end;
  if v_err is null then fails := fails || coalesce('[M2c the price of a submitted claim changed] ', '[M2c failure (message had a NULL part)]'); end if;
  -- re-opened to draft (allowed): its money stays locked, and the stamp cannot be cleared
  update public.ndis_claims set submitted_at = null, money_locked_at = null where id = c3;
  v_err := null;
  begin update public.ndis_claims set unit_price = 12 where id = c3; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like 'Claim % has been lodged%' or (select money_locked_at from public.ndis_claims where id = c3) is null then
    fails := fails || coalesce('[M2e a re-opened claim''s price changed or its lock stamp was cleared: ' || coalesce(v_err, 'accepted') || '] ', '[M2e failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set status = 'rejected' where id = c3;
  -- a lodged claim cannot be deleted, even once its reference and outcome are cleared
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, 10, 10, v_today - 3, v_today - 3, 'draft') returning id into c5;
  update public.ndis_claims set payment_status = 'pending', claim_reference = 'NCM-5' where id = c5;
  update public.ndis_claims set payment_status = null, claim_reference = null where id = c5;
  v_err := null;
  begin delete from public.ndis_claims where id = c5; exception when others then v_err := sqlerrm; end;
  if v_err is null or v_err not like 'Claim % has been lodged, so it cannot be deleted%' then
    fails := fails || coalesce('[M2f a lodged claim was deleted: ' || coalesce(v_err, 'deleted') || '] ', '[M2f failure (message had a NULL part)]');
  end if;
  v_err := null;
  begin update public.ndis_claims set quantity = 2 where id = c3; exception when others then v_err := sqlerrm; end;
  if v_err is null then fails := fails || coalesce('[M2d the quantity of a rejected claim changed] ', '[M2d failure (message had a NULL part)]'); end if;

  -- ---- M3 a claim lodged before the migration keeps its total ----------------------------------------------
  perform set_config('session_replication_role', 'replica', true);
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, submitted_at)
  values (v_t, v_p, v_item, 1, 10, 12.34, v_today - 40, v_today - 40, 'submitted', now() - interval '30 days') returning id into c_old;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status)
  values (v_t, v_p, v_item, 1, 10, 10, v_today - 40, v_today - 40, 'draft', 'pending') returning id into c_oldx;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, submitted_at)
  values (v_t, v_p, v_item, 1, 10, 10, v_today - 40, v_today - 40, 'draft', now() - interval '30 days') returning id into c_olds;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, claim_reference)
  values (v_t, v_p, v_item, 1, 10, 10, v_today - 40, v_today - 40, 'draft', 'NCM-OLD') returning id into c_oldr;
  perform set_config('session_replication_role', 'origin', true);
  for r in select * from (values ('exported', c_oldx), ('submitted', c_olds), ('exported and re-opened', c_oldr)) as t(what, id) loop
    v_err := null;
    begin update public.ndis_claims set quantity = 2 where id = r.id; exception when others then v_err := sqlerrm; end;
    if v_err is null or v_err not like 'Claim % has been lodged%' then
      fails := fails || coalesce('[M3b a draft ' || r.what || ' before the migration changed quantity: ' || coalesce(v_err, 'accepted') || '] ', '[M3b failure (message had a NULL part)]');
    end if;
  end loop;
  update public.ndis_claims set status = 'paid', payment_status = 'paid' where id = c_old;
  if (select total from public.ndis_claims where id = c_old) is distinct from 12.34 then
    fails := fails || coalesce('[M3 a lodged claim''s total was rewritten] ', '[M3 failure (message had a NULL part)]');
  end if;

  -- ---- M4 the claim gate still runs first; a weekly-invoice claim ------------------------------------------
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_t, 'enforce')
    on conflict (tenant_id) do update set price_cap_mode = 'enforce';
  v_err := null;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
    values (v_t, v_p, v_item, 1, v_cap + 1, v_cap, v_today - 3, v_today - 3, 'draft');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or v_err not like 'Price cap exceeded:%' then
    fails := fails || coalesce('[M4a an over-limit price under enforce: ' || coalesce(v_err, 'accepted') || '] ', '[M4a failure (message had a NULL part)]');
  end if;
  update public.claim_gate_config set price_cap_mode = 'warn' where tenant_id = v_t;

  -- ---- M5 hygiene ------------------------------------------------------------------------------------------
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.ndis_claims'::regclass and t.tgname = 'trg_ndis_claims_money'
                  and not t.tgisinternal and t.tgenabled <> 'D') then
    fails := fails || coalesce('[M5a the money trigger is missing or disabled] ', '[M5a failure (message had a NULL part)]');
  end if;
  if (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
       where t.tgrelid = 'public.ndis_claims'::regclass and not t.tgisinternal
         and t.tgname in ('trg_ndis_claims_gates', 'trg_ndis_claims_money')) is distinct from 'trg_ndis_claims_gates,trg_ndis_claims_money' then
    fails := fails || coalesce('[M5b the gate must sort before the money trigger] ', '[M5b failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.tg_ndis_claims_money()', 'execute')
     or has_function_privilege('anon', 'public.tg_ndis_claims_money()', 'execute')
     or not exists (select 1 from pg_proc p, unnest(p.proconfig) c
                     where p.oid = 'public.tg_ndis_claims_money()'::regprocedure and c like 'search_path=%') then
    fails := fails || coalesce('[M5c the trigger function is callable by clients or has no search_path] ', '[M5c failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'ndis_claim_money_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'ndis_claim_money_regression PASS';
end $$;

rollback;
