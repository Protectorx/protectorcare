-- Marking an NDIA bulk claim file's claims as exported (20261223233900_ndis_claims_mark_exported, board task M04).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   E1  a manager marks a file's claims: each gets what the file carried and payment_status 'pending', and one
--       'exported' event with the provider values, by that manager
--   E2  each claim on its own: a claim that cannot be marked (another organisation's, not a draft, or refused by
--       the claim gate) is reported with its reason and left exactly as it was (no stamp, no event, no price-region
--       lock), and the claims before and after it in the batch are marked; the file then holds only those
--   E3  only staff of the claim's own organisation: a worker, and an empty batch, are refused
--   E4  hygiene: security definer (as audit_money_security_regression V2 requires of writers of staff-only
--       tables) with a pinned search_path; authenticated may call it, anon may not

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_tb uuid; v_mgr uuid; v_emp uuid; v_p uuid; v_pb uuid;
  v_item text; v_cap numeric;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c_sub uuid; c_b uuid; c_over uuid; c_x uuid; res jsonb;
  v_today date := (now() at time zone 'UTC')::date;
  n int; v_txt text; v_err text;
  fails text := '';
begin
  -- a real, currently priced catalogue item (the claim gate checks the cap)
  select item_number, price_national into v_item, v_cap
    from ndis.papl_catalogue
   where price_national > 10 and effective_from <= current_date and (effective_to is null or effective_to >= current_date)
   order by item_number limit 1;
  if v_item is null then raise exception 'ndis_claims_mark_exported_regression: no current priced catalogue item'; end if;

  -- ---- fixtures ----------------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('MXE', 'mxe-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('MXE Other', 'mxo-' || substr(md5(random()::text), 1, 8)) returning id into v_tb;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at, registration_number)
  values (v_t, 'ndis', 'registered', now(), '4050012345'), (v_tb, 'ndis', 'registered', now(), '4050099999');
  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'mxe-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'MXE Manager'), (v_emp, v_t, 'MXE Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp, 'employee') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'MXE Pat', 'ndis') returning id into v_p;
  insert into public.clients (tenant_id, name, segment) values (v_tb, 'MXO Sam', 'ndis') returning id into v_pb;

  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 5, v_today - 5, 'draft') returning id into c1;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 4, v_today - 4, 'draft') returning id into c2;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 3, v_today - 3, 'draft') returning id into c3;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 3, v_today - 3, 'draft') returning id into c4;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 3, v_today - 3, 'draft') returning id into c5;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 3, v_today - 3, 'submitted') returning id into c_sub;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_tb, v_pb, v_item, 1, v_cap, v_cap, v_today - 3, v_today - 3, 'draft') returning id into c_b;
  -- priced over the cap while the organisation is on 'warn' (accepted, flagged); refused once it moves to 'enforce'
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_p, v_item, 1, v_cap + 1, v_cap + 1, v_today - 3, v_today - 3, 'draft') returning id into c_over;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- ---- E1 marking a file's claims ----------------------------------------------------------------------
  res := public.mark_ndis_claims_exported(jsonb_build_array(
    jsonb_build_object('id', c1, 'claim_reference', 'MXE-1', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 5, 'supports_delivered_to', v_today - 5, 'gst_code', 'P2',
                       'claim_type', '', 'abn', '51824753556'),
    jsonb_build_object('id', c2, 'claim_reference', 'MXE-2', 'registration_number', '4050012345', 'ndis_number', '430000001',
                       'supports_delivered_from', v_today - 4, 'supports_delivered_to', v_today - 4, 'gst_code', 'P2',
                       'claim_type', null, 'abn', null)));
  perform set_config('role', 'postgres', true); reset role;
  if res is distinct from jsonb_build_object('accepted', jsonb_build_array(c1, c2), 'refused', '[]'::jsonb) then
    fails := fails || coalesce('[E1a result: ' || res::text || '] ', '[E1a failure (message had a NULL part)]');
  end if;
  select string_agg(concat_ws('|', claim_reference, registration_number, coalesce(abn, '-'), payment_status, coalesce(claim_type, '-')), ' ' order by claim_reference)
    into v_txt from public.ndis_claims where id in (c1, c2);
  if v_txt is distinct from 'MXE-1|4050012345|51824753556|pending|- MXE-2|4050012345|-|pending|-' then
    fails := fails || coalesce('[E1b stamped: ' || coalesce(v_txt, '(none)') || '] ', '[E1b failure (message had a NULL part)]');
  end if;
  select string_agg(concat_ws('|', claim_reference, event_type, to_status, detail->>'registration_number', coalesce(detail->>'abn', '-'),
                              (created_by = v_mgr)::text, (detail ? 'ndis_number')::text), ' ' order by claim_reference)
    into v_txt from public.ndis_claim_events where claim_id in (c1, c2);
  if v_txt is distinct from 'MXE-1|exported|exported|4050012345|51824753556|true|false MXE-2|exported|exported|4050012345|-|true|false' then
    fails := fails || coalesce('[E1c events: ' || coalesce(v_txt, '(none)') || '] ', '[E1c failure (message had a NULL part)]');
  end if;

  -- ---- E2 each claim on its own -----------------------------------------------------------------------
  -- the refused claim sits between two good ones: (a) another organisation's, (b) not a draft, (c) refused by the
  -- claim gate (priced over the cap once the organisation is on 'enforce')
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_t, 'enforce')
    on conflict (tenant_id) do update set price_cap_mode = 'enforce';
  for v_txt in select unnest(array['other_org', 'not_draft', 'gate']) loop
    -- two fresh drafts for this round (inserted at the cap, so the enforce gate accepts them)
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
    values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 3, v_today - 3, 'draft') returning id into c3;
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
    values (v_t, v_p, v_item, 1, v_cap, v_cap, v_today - 3, v_today - 3, 'draft') returning id into c4;
    c_x := case v_txt when 'other_org' then c_b when 'not_draft' then c_sub else c_over end;
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    res := public.mark_ndis_claims_exported(jsonb_build_array(
      jsonb_build_object('id', c3, 'claim_reference', 'MXE-3-' || v_txt, 'registration_number', '4050012345', 'ndis_number', '430000001',
                         'supports_delivered_from', v_today - 3, 'supports_delivered_to', v_today - 3, 'gst_code', 'P2'),
      jsonb_build_object('id', c_x, 'claim_reference', 'MXE-X', 'registration_number', '4050012345', 'ndis_number', '430000001',
                         'supports_delivered_from', v_today - 3, 'supports_delivered_to', v_today - 3, 'gst_code', 'P2'),
      jsonb_build_object('id', c4, 'claim_reference', 'MXE-4-' || v_txt, 'registration_number', '4050012345', 'ndis_number', '430000001',
                         'supports_delivered_from', v_today - 3, 'supports_delivered_to', v_today - 3, 'gst_code', 'P2')));
    perform set_config('role', 'postgres', true); reset role;
    if res->'accepted' is distinct from jsonb_build_array(c3, c4)
       or jsonb_array_length(res->'refused') is distinct from 1
       or (res->'refused'->0->>'id')::uuid is distinct from c_x
       or (res->'refused'->0->>'claim_reference') is distinct from 'MXE-X' then
      fails := fails || coalesce('[E2 ' || v_txt || ': result ' || res::text || '] ', '[E2 failure (message had a NULL part)]');
    elsif (v_txt = 'gate' and (res->'refused'->0->>'message') not like 'Price cap exceeded:%')
       or (v_txt <> 'gate' and (res->'refused'->0->>'message') not like 'Claim MXE-X could not be marked as exported:%') then
      fails := fails || coalesce('[E2 ' || v_txt || ': refused for another reason: ' || (res->'refused'->0->>'message') || '] ', '[E2 failure (message had a NULL part)]');
    end if;
    -- the good claims are marked and logged; the refused one is exactly as it was
    if (select count(*) from public.ndis_claims where id in (c3, c4) and payment_status = 'pending') <> 2
       or (select count(*) from public.ndis_claim_events where claim_id in (c3, c4) and event_type = 'exported') <> 2 then
      fails := fails || coalesce('[E2 ' || v_txt || ': the claims either side of the refused one were not both marked and logged] ', '[E2 failure (message had a NULL part)]');
    end if;
    if exists (select 1 from public.ndis_claims where id = c_x and (claim_reference is not distinct from 'MXE-X'
                                                                   or (status = 'draft' and payment_status is not null)
                                                                   or (status = 'draft' and pricing_region_detail ? 'locked_at')))
       or exists (select 1 from public.ndis_claim_events where claim_id = c_x) then
      fails := fails || coalesce('[E2 ' || v_txt || ': the refused claim was changed, locked or logged] ', '[E2 failure (message had a NULL part)]');
    end if;
  end loop;
  if (select payment_status from public.ndis_claims where id = c_b) is not null then
    fails := fails || coalesce('[E2d another organisation''s claim was changed] ', '[E2d failure (message had a NULL part)]');
  end if;
  update public.claim_gate_config set price_cap_mode = 'warn' where tenant_id = v_t;

  -- ---- E3 who may mark ---------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    perform public.mark_ndis_claims_exported(jsonb_build_array(jsonb_build_object('id', c5, 'claim_reference', 'MXE-5',
      'registration_number', '4050012345', 'supports_delivered_from', v_today - 3, 'supports_delivered_to', v_today - 3, 'gst_code', 'P2')));
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is distinct from 'Only a manager or admin of the organisation can mark its claims as exported.'
     or (select payment_status from public.ndis_claims where id = c5) is not null then
    fails := fails || coalesce('[E3a a worker: ' || coalesce(v_err, 'marked a claim as exported') || '] ', '[E3a failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    perform public.mark_ndis_claims_exported('[]'::jsonb);
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is distinct from 'No claims to mark as exported.' then
    fails := fails || coalesce('[E3b empty batch: ' || coalesce(v_err, 'accepted') || '] ', '[E3b failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);

  -- ---- E4 hygiene --------------------------------------------------------------------------------------
  if exists (select 1 from pg_proc p where p.oid = 'public.mark_ndis_claims_exported(jsonb)'::regprocedure
              and (not p.prosecdef or p.provolatile <> 'v'
                   or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))) then
    fails := fails || coalesce('[E4a not a volatile security-definer function with a search_path] ', '[E4a failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.mark_ndis_claims_exported(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.mark_ndis_claims_exported(jsonb)', 'execute') then
    fails := fails || coalesce('[E4b grants: authenticated must, anon must not] ', '[E4b failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'ndis_claims_mark_exported_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'ndis_claims_mark_exported_regression PASS';
end $$;

rollback;
