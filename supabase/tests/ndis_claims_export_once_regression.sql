-- An NDIS claim goes into a bulk claim file once, and only for supports already delivered
-- (20261224211200_claims_export_once, board tasks Q21, Q20). Runs in CI against a database built from migrations;
-- everything is rolled back.
--
-- Pins (every refusal is checked by its message, and a refused claim is left exactly as it was):
--   X1  a claim already in a file and awaiting its outcome is refused the second time: no new stamp, no new event;
--       clearing its payment_status does not hide the earlier export, nor does a rejection put back to draft
--   X2  sent again only when its own row says resend and names its latest export (resend_of): marked again, its
--       event says resend; a resend keeps the claim's reference; the choice is per claim (a claim exported meanwhile
--       is refused in the same batch); a review opened before another export of the claim cannot repeat it; the
--       reference kept is the one the export went with, even if the claim's was cleared
--   X3  a claim with a payment outcome (paid, partial, rejected) is never sent again, even with resend
--   X4  supports running past today are refused (also ones that began before today, one with only a start date, and
--       one whose claim says later than the file), and so is a claim with no delivery date or with its dates the
--       wrong way round; today is accepted; no refused claim is stamped or logged
--   X7  the export history is the server's: a client cannot insert an 'exported' event, and a client event is stamped
--       with the time it is made
--   X5  "today" is the organisation's own date (time zone), not the server's: checked on both sides of the date line
--       (UTC+14 and UTC-11), so a check against the server's date fails at any hour
--   X6  hygiene: the function keeps its one-argument signature (no overload), volatile security definer with a
--       pinned search_path; authenticated may call it, anon may not

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_tk uuid; v_tp uuid; v_mgr uuid; v_mgrk uuid; v_mgrp uuid; v_p uuid; v_pk uuid; v_pp uuid;
  v_item text; v_cap numeric;
  c1 uuid; c_paid uuid; c_future uuid; c_span uuid; c_today uuid; c_nodate uuid; ck_today uuid; ck_tomorrow uuid; cp_tomorrow uuid;
  c_clr uuid; c_rej uuid; c_x uuid; c_y uuid; c_rev uuid; c_part uuid; c_rejo uuid; c_half uuid; c_moved uuid; r record;
  v_sent timestamptz; v_err text;
  v_today date; v_ktoday date; v_ptoday date;
  res jsonb; n int; v_txt text;
  fails text := '';
begin
  select item_number, price_national into v_item, v_cap
    from ndis.papl_catalogue
   where price_national > 10 and effective_from <= current_date and (effective_to is null or effective_to >= current_date)
   order by item_number limit 1;
  if v_item is null then raise exception 'ndis_claims_export_once_regression: no current priced catalogue item'; end if;

  -- ---- fixtures: an organisation in Sydney, and one on the other side of the date line ----------------------
  insert into public.tenants (name, slug) values ('XO', 'xo-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('XO Kiritimati', 'xok-' || substr(md5(random()::text), 1, 8)) returning id into v_tk;
  insert into public.tenants (name, slug) values ('XO Pago Pago', 'xop-' || substr(md5(random()::text), 1, 8)) returning id into v_tp;
  update public.tenants set timezone = 'Pacific/Pago_Pago' where id = v_tp;   -- UTC-11
  v_ptoday := (now() at time zone 'Pacific/Pago_Pago')::date;
  update public.tenants set timezone = 'Australia/Sydney' where id = v_t;
  update public.tenants set timezone = 'Pacific/Kiritimati' where id = v_tk;   -- UTC+14
  v_today := (now() at time zone 'Australia/Sydney')::date;
  v_ktoday := (now() at time zone 'Pacific/Kiritimati')::date;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at, registration_number)
  values (v_t, 'ndis', 'registered', now(), '4050012345'), (v_tk, 'ndis', 'registered', now(), '4050012346'),
         (v_tp, 'ndis', 'registered', now(), '4050012347');
  v_mgr := gen_random_uuid(); v_mgrk := gen_random_uuid(); v_mgrp := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'xo-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_mgrk, v_mgrp]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'XO Manager'), (v_mgrk, v_tk, 'XOK Manager'), (v_mgrp, v_tp, 'XOP Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_mgrk, 'manager'), (v_mgrp, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'XO Pat', 'ndis') returning id into v_p;
  insert into public.clients (tenant_id, name, segment) values (v_tk, 'XOK Sam', 'ndis') returning id into v_pk;
  insert into public.clients (tenant_id, name, segment) values (v_tp, 'XOP Lee', 'ndis') returning id into v_pp;

  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 5, v_today - 5, 'draft') returning id into c1;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 6, v_today - 6, 'draft') returning id into c_paid;
  update public.ndis_claims set payment_status = 'paid', claim_reference = 'XO-PAID' where id = c_paid;   -- outcome recorded, still a draft
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 6, v_today - 6, 'draft') returning id into c_part;
  update public.ndis_claims set payment_status = 'partial', claim_reference = 'XO-PART' where id = c_part;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 6, v_today - 6, 'draft') returning id into c_rejo;
  update public.ndis_claims set payment_status = 'rejected', claim_reference = 'XO-REJO' where id = c_rejo;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  select v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 7, v_today - 7, 'draft' from generate_series(1, 5);
  select (array_agg(id order by id))[1], (array_agg(id order by id))[2], (array_agg(id order by id))[3],
         (array_agg(id order by id))[4], (array_agg(id order by id))[5]
    into c_clr, c_rej, c_x, c_y, c_rev
    from public.ndis_claims where tenant_id = v_t and claim_date = v_today - 7;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today + 2, v_today + 2, 'draft') returning id into c_half;
  -- the claim says its supports run to next week; a stale file row says last week
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 2, v_today - 2, v_today + 5, 'draft') returning id into c_moved;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today + 1, v_today + 1, 'draft') returning id into c_future;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 1, v_today - 1, 'draft') returning id into c_span;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today, v_today, 'draft') returning id into c_today;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 2, v_today - 2, 'draft') returning id into c_nodate;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_tk, v_pk, v_item, 1, v_cap, v_cap, v_ktoday, v_ktoday, 'draft') returning id into ck_today;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_tk, v_pk, v_item, 1, v_cap, v_cap, v_ktoday, v_ktoday, 'draft') returning id into ck_tomorrow;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_tp, v_pp, v_item, 1, v_cap, v_cap, v_ptoday - 1, v_ptoday - 1, 'draft') returning id into cp_tomorrow;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- ---- X1 / X2 a claim goes into a file once, unless sent again on purpose ----------------------------------
  res := public.mark_ndis_claims_exported(jsonb_build_array(jsonb_build_object('id', c1, 'claim_reference', 'XO-1',
           'registration_number', '4050012345', 'ndis_number', '430000001', 'supports_delivered_from', v_today - 5,
           'supports_delivered_to', v_today - 5, 'gst_code', 'P2')));
  if res is distinct from jsonb_build_object('accepted', jsonb_build_array(c1), 'refused', '[]'::jsonb) then
    fails := fails || coalesce('[X1a the first export: ' || res::text || '] ', '[X1a failure (message had a NULL part)]');
  end if;
  res := public.mark_ndis_claims_exported(jsonb_build_array(jsonb_build_object('id', c1, 'claim_reference', 'XO-1B',
           'registration_number', '4050012345', 'ndis_number', '430000001', 'supports_delivered_from', v_today - 5,
           'supports_delivered_to', v_today - 5, 'gst_code', 'P2')));
  perform set_config('role', 'postgres', true); reset role;
  if jsonb_array_length(res->'accepted') is distinct from 0
     or coalesce(res->'refused'->0->>'message', '') not like 'Claim XO-1B is already in a bulk claim file and awaiting its outcome%' then
    fails := fails || coalesce('[X1b a second export of the same claim: ' || res::text || '] ', '[X1b failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.ndis_claim_events where claim_id = c1 and event_type = 'exported';
  if n <> 1 or (select claim_reference from public.ndis_claims where id = c1) is distinct from 'XO-1' then
    fails := fails || coalesce(format('[X1c the refused export changed the claim or logged an event (events %s, reference %s)] ', n,
                                      (select claim_reference from public.ndis_claims where id = c1)), '[X1c failure (message had a NULL part)]');
  end if;
  select max(created_at) into v_sent from public.ndis_claim_events where claim_id = c1 and event_type = 'exported';
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(jsonb_build_object('id', c1, 'claim_reference', 'XO-1',
           'registration_number', '4050012345', 'ndis_number', '430000001', 'supports_delivered_from', v_today - 5,
           'supports_delivered_to', v_today - 5, 'gst_code', 'P2', 'resend', true, 'resend_of', v_sent)));
  perform set_config('role', 'postgres', true); reset role;
  select format('%s exported, %s resend', count(*), count(*) filter (where detail->>'resend' = 'true')) into v_txt
    from public.ndis_claim_events where claim_id = c1 and event_type = 'exported';
  if res is distinct from jsonb_build_object('accepted', jsonb_build_array(c1), 'refused', '[]'::jsonb) or v_txt is distinct from '2 exported, 1 resend' then
    fails := fails || coalesce('[X2 sent again on purpose: ' || res::text || ' events ' || coalesce(v_txt, '(none)') || '] ', '[X2 failure (message had a NULL part)]');
  end if;
  -- X2b a resend keeps the reference it was sent with
  select max(created_at) into v_sent from public.ndis_claim_events where claim_id = c1 and event_type = 'exported';
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(jsonb_build_object('id', c1, 'claim_reference', 'XO-1-NEW',
           'registration_number', '4050012345', 'ndis_number', '430000001', 'supports_delivered_from', v_today - 5,
           'supports_delivered_to', v_today - 5, 'gst_code', 'P2', 'resend', true, 'resend_of', v_sent)));
  perform set_config('role', 'postgres', true); reset role;
  if jsonb_array_length(res->'accepted') is distinct from 0
     or coalesce(res->'refused'->0->>'message', '') not like 'Claim XO-1 is sent again under a different reference (XO-1-NEW)%'
     or (select count(*) from public.ndis_claim_events where claim_id = c1 and event_type = 'exported') is distinct from 2 then
    fails := fails || coalesce('[X2b a resend under another reference: ' || res::text || '] ', '[X2b failure (message had a NULL part)]');
  end if;

  -- ---- X1d / X1e what counts as already in a file -----------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_clr, 'claim_reference', 'XO-CLR', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2'),
    jsonb_build_object('id', c_rej, 'claim_reference', 'XO-REJ', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2')));
  perform set_config('role', 'postgres', true); reset role;
  if jsonb_array_length(res->'accepted') is distinct from 2 then
    fails := fails || coalesce('[X1d/e fixture export: ' || res::text || '] ', '[X1d/e failure (message had a NULL part)]');
  end if;
  -- c_clr: its payment_status cleared by a direct write; c_rej: rejected by the NDIA (the outcome import logs it), then
  -- put back to draft
  update public.ndis_claims set payment_status = null where id = c_clr;
  insert into public.ndis_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, created_at)
  values (v_t, c_rej, 'XO-REJ', 'exported', 'rejected', 'payment_outcome', now() + interval '1 second');
  update public.ndis_claims set payment_status = null where id = c_rej;
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_clr, 'claim_reference', 'XO-CLR', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2'),
    jsonb_build_object('id', c_rej, 'claim_reference', 'XO-REJ', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2')));
  perform set_config('role', 'postgres', true); reset role;
  select string_agg(x->>'claim_reference', ',' order by x->>'claim_reference') into v_txt
    from jsonb_array_elements(res->'refused') x where x->>'message' like 'Claim % is already in a bulk claim file%';
  if jsonb_array_length(res->'accepted') is distinct from 0 or v_txt is distinct from 'XO-CLR,XO-REJ' then
    fails := fails || coalesce('[X1d/e a cleared status or a rejection put back to draft hid the earlier export: ' || res::text || '] ', '[X1d/e failure (message had a NULL part)]');
  end if;
  -- with its reference cleared too, a resend still has to use the reference it was sent with (on its export event)
  update public.ndis_claims set claim_reference = null where id = c_clr;
  select max(created_at) into v_sent from public.ndis_claim_events where claim_id = c_clr and event_type = 'exported';
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_clr, 'claim_reference', 'XO-OTHER', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2',
                       'resend', true, 'resend_of', v_sent)));
  perform set_config('role', 'postgres', true); reset role;
  if jsonb_array_length(res->'accepted') is distinct from 0
     or coalesce(res->'refused'->0->>'message', '') not like 'Claim XO-CLR is sent again under a different reference (XO-OTHER)%' then
    fails := fails || coalesce('[X2e a resend under another reference once the claim''s was cleared: ' || res::text || '] ', '[X2e failure (message had a NULL part)]');
  end if;
  -- the rejected one goes again when chosen, naming its export
  select max(created_at) into v_sent from public.ndis_claim_events where claim_id = c_rej and event_type = 'exported';
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_rej, 'claim_reference', 'XO-REJ', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2',
                       'resend', true, 'resend_of', v_sent)));
  perform set_config('role', 'postgres', true); reset role;
  if res->'accepted' is distinct from jsonb_build_array(c_rej) then
    fails := fails || coalesce('[X1f a rejected claim put back to draft could not be sent again on purpose: ' || res::text || '] ', '[X1f failure (message had a NULL part)]');
  end if;

  -- ---- X2c the choice to send again is per claim ---------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_y, 'claim_reference', 'XO-Y', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2')));
  -- another manager exports c_x while the first one's review (c_x new, c_y chosen to go again) is open
  perform public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_x, 'claim_reference', 'XO-X', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2')));
  perform set_config('role', 'postgres', true); reset role;
  select max(created_at) into v_sent from public.ndis_claim_events where claim_id = c_y and event_type = 'exported';
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_x, 'claim_reference', 'XO-X', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2'),
    jsonb_build_object('id', c_y, 'claim_reference', 'XO-Y', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2',
                       'resend', true, 'resend_of', v_sent)));
  perform set_config('role', 'postgres', true); reset role;
  if res->'accepted' is distinct from jsonb_build_array(c_y)
     or coalesce(res->'refused'->0->>'message', '') not like 'Claim XO-X is already in a bulk claim file%'
     or (select count(*) from public.ndis_claim_events where claim_id = c_x and event_type = 'exported') is distinct from 1 then
    fails := fails || coalesce('[X2c a claim exported meanwhile went again with another''s resend: ' || res::text || '] ', '[X2c failure (message had a NULL part)]');
  end if;
  -- X2d a review opened before that resend names the earlier export: refused
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_y, 'claim_reference', 'XO-Y', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 7, 'supports_delivered_to', v_today - 7, 'gst_code', 'P2',
                       'resend', true, 'resend_of', v_sent - interval '1 minute')));
  perform set_config('role', 'postgres', true); reset role;
  if jsonb_array_length(res->'accepted') is distinct from 0
     or coalesce(res->'refused'->0->>'message', '') not like 'Claim XO-Y was sent again since this review was opened%'
     or (select count(*) from public.ndis_claim_events where claim_id = c_y and event_type = 'exported') is distinct from 2 then
    fails := fails || coalesce('[X2d a stale review repeated an export: ' || res::text || '] ', '[X2d failure (message had a NULL part)]');
  end if;

  -- ---- X3 a claim with an outcome is never sent again --------------------------------------------------------
  for r in select * from (values (c_paid, 'XO-PAID', 'paid'), (c_part, 'XO-PART', 'partial'), (c_rejo, 'XO-REJO', 'rejected')) as t(id, ref, outcome) loop
    perform set_config('role', 'authenticated', true);
    res := public.mark_ndis_claims_exported(jsonb_build_array(jsonb_build_object('id', r.id, 'claim_reference', r.ref,
             'registration_number', '4050012345', 'ndis_number', '430000001', 'supports_delivered_from', v_today - 6,
             'supports_delivered_to', v_today - 6, 'gst_code', 'P2', 'resend', true)));
    perform set_config('role', 'postgres', true); reset role;
    if jsonb_array_length(res->'accepted') is distinct from 0
       or coalesce(res->'refused'->0->>'message', '') not like 'Claim ' || r.ref || ' already has a payment outcome (' || r.outcome || ')%'
       or (select payment_status from public.ndis_claims where id = r.id) is distinct from r.outcome
       or exists (select 1 from public.ndis_claim_events where claim_id = r.id) then
      fails := fails || coalesce('[X3 a ' || r.outcome || ' claim sent again: ' || res::text || '] ', '[X3 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- X4 only supports already delivered --------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c_future, 'claim_reference', 'XO-F', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today + 1, 'supports_delivered_to', v_today + 1, 'gst_code', 'P2'),
    jsonb_build_object('id', c_today, 'claim_reference', 'XO-T', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 1, 'supports_delivered_to', v_today, 'gst_code', 'P2'),
    jsonb_build_object('id', c_nodate, 'claim_reference', 'XO-N', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'gst_code', 'P2'),
    jsonb_build_object('id', c_span, 'claim_reference', 'XO-S', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 1, 'supports_delivered_to', v_today + 2, 'gst_code', 'P2'),
    jsonb_build_object('id', c_rev, 'claim_reference', 'XO-R', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today + 1, 'supports_delivered_to', v_today - 3, 'gst_code', 'P2'),
    jsonb_build_object('id', c_half, 'claim_reference', 'XO-H', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today + 2, 'gst_code', 'P2'),
    jsonb_build_object('id', c_moved, 'claim_reference', 'XO-M', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 2, 'supports_delivered_to', v_today - 2, 'gst_code', 'P2')));
  perform set_config('role', 'postgres', true); reset role;
  if res->'accepted' is distinct from jsonb_build_array(c_today) then
    fails := fails || coalesce('[X4a accepted: ' || coalesce((res->'accepted')::text, '(none)') || '] ', '[X4a failure (message had a NULL part)]');
  end if;
  select string_agg(x->>'claim_reference' || ': ' || (x->>'message'), ' | ' order by x->>'claim_reference') into v_txt
    from jsonb_array_elements(res->'refused') x;
  if v_txt is null
     or v_txt not like '%XO-F: Claim XO-F: its supports run to ' || to_char(v_today + 1, 'DD/MM/YYYY') || ', after today (' || to_char(v_today, 'DD/MM/YYYY') || '). A support can only be claimed once it has been delivered.%'
     or v_txt not like '%XO-N: Claim XO-N has no delivery date, so it cannot be claimed.%'
     or v_txt not like '%XO-S: Claim XO-S: its supports run to ' || to_char(v_today + 2, 'DD/MM/YYYY') || ', after today%'
     or v_txt not like '%XO-R: Claim XO-R: its supports end (' || to_char(v_today - 3, 'DD/MM/YYYY') || ') before they start%'
     or v_txt not like '%XO-H: Claim XO-H: its supports run to ' || to_char(v_today + 2, 'DD/MM/YYYY') || ', after today%'
     or v_txt not like '%XO-M: Claim XO-M: its supports run to ' || to_char(v_today + 5, 'DD/MM/YYYY') || ', after today%' then
    fails := fails || coalesce('[X4b refusals: ' || coalesce(v_txt, '(none)') || '] ', '[X4b failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ndis_claims where id in (c_future, c_nodate, c_span, c_rev, c_half, c_moved) and payment_status is not null)
     or exists (select 1 from public.ndis_claim_events where claim_id in (c_future, c_nodate, c_span, c_rev, c_half, c_moved))
     or (select supports_delivered_to from public.ndis_claims where id = c_moved) is distinct from v_today + 5 then
    fails := fails || coalesce('[X4c a refused claim was stamped or logged] ', '[X4c failure (message had a NULL part)]');
  end if;

  -- ---- X5 the organisation's own date ----------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgrk, 'role', 'authenticated')::text, true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', ck_today, 'claim_reference', 'XOK-T', 'registration_number', '4050012346', 'ndis_number', '430000002',
                       'supports_delivered_from', v_ktoday, 'supports_delivered_to', v_ktoday, 'gst_code', 'P2'),
    jsonb_build_object('id', ck_tomorrow, 'claim_reference', 'XOK-F', 'registration_number', '4050012346', 'ndis_number', '430000002',
                       'supports_delivered_from', v_ktoday + 1, 'supports_delivered_to', v_ktoday + 1, 'gst_code', 'P2')));
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if res->'accepted' is distinct from jsonb_build_array(ck_today)
     or coalesce(res->'refused'->0->>'message', '') not like 'Claim XOK-F: its supports run to %after today (' || to_char(v_ktoday, 'DD/MM/YYYY') || ')%' then
    fails := fails || coalesce('[X5 the organisation''s date (' || v_ktoday || '): ' || res::text || '] ', '[X5 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgrp, 'role', 'authenticated')::text, true);
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', cp_tomorrow, 'claim_reference', 'XOP-F', 'registration_number', '4050012347', 'ndis_number', '430000003',
                       'supports_delivered_from', v_ptoday + 1, 'supports_delivered_to', v_ptoday + 1, 'gst_code', 'P2')));
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if jsonb_array_length(res->'accepted') is distinct from 0
     or coalesce(res->'refused'->0->>'message', '') not like 'Claim XOP-F: its supports run to %after today (' || to_char(v_ptoday, 'DD/MM/YYYY') || ')%' then
    fails := fails || coalesce('[X5b tomorrow in Pago Pago (' || v_ptoday || '): ' || res::text || '] ', '[X5b failure (message had a NULL part)]');
  end if;

  -- ---- X7 the export history is the server's --------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    insert into public.ndis_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, created_by)
    values (v_t, c_today, 'XO-T', 'validated', 'exported', 'exported', v_mgr);
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or v_err not like 'A claim is recorded as exported only by the bulk claim export%' then
    fails := fails || coalesce('[X7a a client recorded an export: ' || coalesce(v_err, 'accepted') || '] ', '[X7a failure (message had a NULL part)]');
  end if;
  insert into public.ndis_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, created_by, created_at)
  values (v_t, c_today, 'XO-T', 'exported', 'rejected', 'payment_outcome', v_mgr, timestamptz '2999-01-01');
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if exists (select 1 from public.ndis_claim_events where claim_id = c_today and event_type = 'payment_outcome' and created_at <> now()) then
    fails := fails || coalesce('[X7b a client event kept the time it was sent with] ', '[X7b failure (message had a NULL part)]');
  end if;

  -- ---- X6 hygiene --------------------------------------------------------------------------------------------
  if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'mark_ndis_claims_exported') <> 1
     or not exists (select 1 from pg_proc p where p.oid = 'public.mark_ndis_claims_exported(jsonb)'::regprocedure
                     and p.prosecdef and p.provolatile = 'v'
                     and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')) then
    fails := fails || coalesce('[X6a one volatile security-definer function with a search_path, no overload] ', '[X6a failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.mark_ndis_claims_exported(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.mark_ndis_claims_exported(jsonb)', 'execute') then
    fails := fails || coalesce('[X6b grants: authenticated must, anon must not] ', '[X6b failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.ndis_claim_events'::regclass
                  and t.tgname = 'trg_ndis_claim_events_client_guard' and not t.tgisinternal and t.tgenabled <> 'D')
     or has_function_privilege('authenticated', 'public.tg_ndis_claim_events_client_guard()', 'execute') then
    fails := fails || coalesce('[X6c the client event guard is missing or callable by clients] ', '[X6c failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'ndis_claims_export_once_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'ndis_claims_export_once_regression PASS';
end $$;

rollback;
