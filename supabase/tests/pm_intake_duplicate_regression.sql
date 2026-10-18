-- E2E #22 (cluster b-plan-manager) — 20261019110100_pm_intake_duplicates.sql.
-- A provider re-sends an invoice the plan-management firm already has (same ABN + invoice number):
-- the reader's save files the copy as a duplicate linked to the original instead of failing on
-- pm_invoice_intake_dedupe_idx, the queue carries the link, entry refuses it with a code (never the raw
-- unique violation), and a number another live invoice of the tenant uses is refused in words too.
-- Runs in CI against a database built from migrations; everything is rolled back.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_e uuid; v_e2 uuid; v_admin uuid; v_member uuid; v_x uuid; v_p uuid; v_p2 uuid;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_f uuid; v_g uuid; v_h uuid; v_h2 uuid; v_o uuid; v_k uuid;
  v_inv uuid; v_j jsonb; v_n int; v_s text; v_ok boolean;
  v_line jsonb := jsonb_build_array(jsonb_build_object('service_date', (current_date - 3)::text, 'quantity', 1, 'unit_price', 193.99));
  v_read jsonb := '{"provider_name":"E2E Therapy Co","provider_abn":"51824753556","invoice_number":"E2E-INV-001","invoice_date":"2026-09-30","total":193.99,"tax_amount":0}'::jsonb;
  fails text := '';
begin
  -- ── fixtures (the firms' rows live in one provider tenant, as in production) ───────────────────
  insert into public.tenants (name, slug, plan) values ('PMD provider', 'pmd-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_admin := gen_random_uuid(); v_member := gen_random_uuid(); v_x := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pmd-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_member, v_x]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, null, 'PMD Admin'), (v_member, null, 'PMD Member'), (v_x, null, 'Other firm owner')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'PMD Plans', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'PMD Other Plans', 'active') returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (v_e, v_admin, 'owner', true), (v_e, v_member, 'member', true), (v_e2, v_x, 'owner', true);
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PMD Participant', 'ndis', 'active') returning id into v_p;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PMD Other Participant', 'ndis', 'active') returning id into v_p2;
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values
    (v_t, v_p, v_e, 'pm', 'active'), (v_t, v_p2, v_e2, 'pm', 'active');
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_a;   -- original
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_b;   -- re-sent copy
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_c;   -- original, not yet entered
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_d;   -- copy of C
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e2, 'upload', 'received') returning id into v_f;  -- other firm, same invoice
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_g;   -- other provider, same number
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'manual', 'received') returning id into v_h;   -- no-ABN original
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_h2;  -- no-ABN copy
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_k;   -- failed read

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- D1: the first read is saved and is not a duplicate
  v_j := public.save_pm_intake_extraction(v_a, 'ok', v_read);
  if v_j->>'status' is distinct from 'extracted' or v_j->'duplicate_of' <> 'null'::jsonb then fails := fails || '[D1 ' || v_j::text || '] '; end if;

  -- the original is entered and goes on the claims board
  v_j := public.pm_enter_intake_invoice(v_a, v_p, 'E2E Therapy Co', '51824753556', 'E2E-INV-001', '2026-09-30', null, 193.99, 0, v_line);
  v_inv := (v_j->>'invoice_id')::uuid;

  -- D2: the provider re-sends it (ABN spaced differently): saved as a duplicate linked to the original — no error
  begin
    v_j := public.save_pm_intake_extraction(v_b, 'ok', jsonb_set(v_read, '{provider_abn}', '"51 824 753 556"'));
    if v_j->>'status' is distinct from 'duplicate' or (v_j#>>'{duplicate_of,intake_id}')::uuid is distinct from v_a
       or v_j#>>'{duplicate_of,status}' is distinct from 'converted' or (v_j#>>'{duplicate_of,invoice_id}')::uuid is distinct from v_inv
       or v_j#>>'{duplicate_of,invoice_number}' is distinct from 'E2E-INV-001' or v_j#>>'{duplicate_of,provider_name}' is distinct from 'E2E Therapy Co'
       or v_j->>'extraction_status' is distinct from 'ok' then
      fails := fails || '[D2 reply ' || v_j::text || '] ';
    end if;
  exception when others then fails := fails || '[D2 save of the re-sent copy raised: ' || sqlerrm || '] '; end;
  select status || '|' || extraction_status || '|' || coalesce(invoice_number, '-') || '|' || coalesce(provider_abn, '-') || '|' || coalesce((duplicate_of = v_a)::text, 'null')
    into v_s from public.pm_invoice_intake where id = v_b;
  if v_s is distinct from 'duplicate|ok|E2E-INV-001|51824753556|true' then fails := fails || '[D2 row ' || coalesce(v_s, 'null') || '] '; end if;

  -- D3: the queue carries the link (and the original's state) for the card
  select duplicate_of = v_a and duplicate_of_status = 'converted' and duplicate_of_number = 'E2E-INV-001'
         and duplicate_of_provider = 'E2E Therapy Co' and duplicate_of_invoice_id = v_inv and duplicate_of_received_at is not null
    into v_ok from public.get_pm_intake_queue(v_e) where id = v_b;
  if v_ok is not true then fails := fails || '[D3 queue link missing] '; end if;
  select count(*) into v_n from public.get_pm_intake_queue(v_e) where id = v_a and duplicate_of is null;
  if v_n <> 1 then fails := fails || '[D3b original shows a link] '; end if;

  -- D4: entering the copy with the same ABN + number is refused with the code, not the raw constraint
  begin
    perform public.pm_enter_intake_invoice(v_b, v_p, 'E2E Therapy Co', '51824753556', 'E2E-INV-001', '2026-09-30', null, 193.99, 0, v_line);
    fails := fails || '[D4 copy entered] ';
  exception when others then if sqlerrm <> 'duplicate_invoice' then fails := fails || '[D4 unexpected: ' || sqlerrm || '] '; end if; end;

  -- D5: "Read again" with the number read correctly this time clears the flag; reading it as 001 again re-flags it
  v_j := public.save_pm_intake_extraction(v_b, 'ok', jsonb_set(v_read, '{invoice_number}', '"E2E-INV-002"'));
  select status || '|' || coalesce(duplicate_of::text, 'null') into v_s from public.pm_invoice_intake where id = v_b;
  if v_j->>'status' is distinct from 'extracted' or v_s is distinct from 'extracted|null' then fails := fails || '[D5a ' || v_j::text || ' / ' || coalesce(v_s, 'null') || '] '; end if;
  v_j := public.save_pm_intake_extraction(v_b, 'ok', v_read);
  if v_j->>'status' is distinct from 'duplicate' then fails := fails || '[D5b not re-flagged: ' || v_j::text || '] '; end if;

  -- D6: a copy of an invoice that is received but not yet entered is flagged too, with the original's state
  v_read := jsonb_set(jsonb_set(v_read, '{invoice_number}', '"HC-77"'), '{provider_abn}', '"12345678901"');
  perform public.save_pm_intake_extraction(v_c, 'ok', v_read);
  v_j := public.save_pm_intake_extraction(v_d, 'ok', v_read);
  if v_j->>'status' is distinct from 'duplicate' or (v_j#>>'{duplicate_of,intake_id}')::uuid is distinct from v_c or v_j#>>'{duplicate_of,status}' is distinct from 'extracted' then
    fails := fails || '[D6 ' || v_j::text || '] ';
  end if;

  -- D7: a flagged copy can be dismissed (rejected), and the original then stands alone
  perform public.reject_pm_invoice_intake(v_d, 'Duplicate of invoice HC-77');
  select status into v_s from public.pm_invoice_intake where id = v_d;
  if v_s is distinct from 'rejected' then fails := fails || '[D7 dismiss ' || coalesce(v_s, 'null') || '] '; end if;

  -- D8: the no-ABN rule (the one entry always applied): same provider name + number against an entered invoice
  v_j := public.pm_enter_intake_invoice(v_h, v_p, 'Harbour Care', null, 'H-1', '2026-09-30', null, 193.99, 0, v_line);
  v_j := public.save_pm_intake_extraction(v_h2, 'ok', '{"provider_name":"harbour care ","invoice_number":"h-1","total":193.99}'::jsonb);
  if v_j->>'status' is distinct from 'duplicate' or (v_j#>>'{duplicate_of,intake_id}')::uuid is distinct from v_h then fails := fails || '[D8 ' || v_j::text || '] '; end if;

  -- D9: a failed read changes nothing but the read state, and says so
  v_j := public.save_pm_intake_extraction(v_k, 'failed', null, 'reader down');
  select status || '|' || extraction_status into v_s from public.pm_invoice_intake where id = v_k;
  if v_j->>'status' is distinct from 'received' or v_j->'duplicate_of' <> 'null'::jsonb or v_s is distinct from 'received|failed' then
    fails := fails || '[D9 ' || v_j::text || ' / ' || coalesce(v_s, 'null') || '] ';
  end if;

  -- D10: a different provider (other ABN) using the same number is NOT a duplicate on read…
  v_j := public.save_pm_intake_extraction(v_g, 'ok', '{"provider_name":"Other Provider","provider_abn":"98765432109","invoice_number":"E2E-INV-001","total":50}'::jsonb);
  if v_j->>'status' is distinct from 'extracted' then fails := fails || '[D10a ' || v_j::text || '] '; end if;
  -- …but the tenant-wide invoice-number rule still applies at entry: refused in words, not the raw constraint
  begin
    perform public.pm_enter_intake_invoice(v_g, v_p, 'Other Provider', '98765432109', 'E2E-INV-001', '2026-09-30', null, 50, 0,
      jsonb_build_array(jsonb_build_object('service_date', (current_date - 3)::text, 'quantity', 1, 'unit_price', 50)));
    fails := fails || '[D10b clashing number entered] ';
  exception when others then if sqlerrm <> 'invoice_number_in_use' then fails := fails || '[D10b unexpected: ' || sqlerrm || '] '; end if; end;

  -- D11: firm isolation — another firm's identical invoice is not a duplicate of this firm's (and reveals nothing)
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  v_j := public.save_pm_intake_extraction(v_f, 'ok', '{"provider_name":"E2E Therapy Co","provider_abn":"51824753556","invoice_number":"E2E-INV-001","total":193.99}'::jsonb);
  if v_j->>'status' is distinct from 'extracted' or v_j->'duplicate_of' <> 'null'::jsonb then fails := fails || '[D11a ' || v_j::text || '] '; end if;
  select count(*) into v_n from public.get_pm_intake_queue(v_e);
  if v_n <> 0 then fails := fails || '[D11b other firm reads this firm''s queue] '; end if;
  begin
    perform public.pm_enter_intake_invoice(v_f, v_p2, 'E2E Therapy Co', '51824753556', 'E2E-INV-001', '2026-09-30', null, 193.99, 0, v_line);
    fails := fails || '[D11c same number entered twice in the tenant] ';
  exception when others then if sqlerrm <> 'invoice_number_in_use' then fails := fails || '[D11c unexpected: ' || sqlerrm || '] '; end if; end;

  -- D12: only the firm's owners/admins save reads (unchanged)
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform public.save_pm_intake_extraction(v_b, 'ok', v_read);
    fails := fails || '[D12 member saved a read] ';
  exception when insufficient_privilege then null;
            when others then fails := fails || '[D12 unexpected: ' || sqlerrm || '] '; end;

  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);

  -- D4b: after every attempt above, the provider's invoice E2E-INV-001 exists exactly once (read as the
  --      owner: invoices RLS hides provider-tenant rows from plan managers)
  select count(*) into v_n from public.invoices where tenant_id = v_t and invoice_number = 'E2E-INV-001' and deleted_at is null;
  if v_n <> 1 then fails := fails || '[D4b invoice count ' || v_n || '] '; end if;

  -- D13: schema — the copy is outside the dedupe index, the status is allowed, the link cannot point at itself
  select pg_get_indexdef(indexrelid) into v_s from pg_index where indexrelid = 'public.pm_invoice_intake_dedupe_idx'::regclass;
  if v_s not like '%duplicate%' or v_s not like '%rejected%' or not exists (select 1 from pg_index where indexrelid = 'public.pm_invoice_intake_dedupe_idx'::regclass and indisunique) then
    fails := fails || '[D13a index ' || coalesce(v_s, 'missing') || '] ';
  end if;
  begin
    update public.pm_invoice_intake set duplicate_of = id where id = v_c;
    fails := fails || '[D13b self link allowed] ';
  exception when check_violation then null; end;

  -- D14: grants and function properties
  if has_function_privilege('anon', 'public.save_pm_intake_extraction(uuid,text,jsonb,text)', 'execute') then fails := fails || '[D14a anon can save] '; end if;
  if not has_function_privilege('authenticated', 'public.save_pm_intake_extraction(uuid,text,jsonb,text)', 'execute') then fails := fails || '[D14b authenticated cannot save] '; end if;
  if has_function_privilege('authenticated', 'public._pm_intake_duplicate_of(uuid,uuid,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public._pm_intake_duplicate_of(uuid,uuid,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public._pm_intake_duplicate_json(uuid)', 'execute') then
    fails := fails || '[D14c internal helpers are callable by clients] ';
  end if;
  select count(*) into v_n from pg_proc p
   where p.oid in ('public.save_pm_intake_extraction(uuid,text,jsonb,text)'::regprocedure,
                   'public.pm_enter_intake_invoice(uuid,uuid,text,text,text,date,date,numeric,numeric,jsonb)'::regprocedure)
     and p.prosecdef and p.provolatile = 'v' and array_to_string(p.proconfig, ',') like '%search_path=%';
  if v_n <> 2 then fails := fails || '[D14d save/enter not volatile definer with pinned search_path] '; end if;
  if has_function_privilege('anon', 'public.get_pm_intake_queue(uuid)', 'execute') then fails := fails || '[D14e anon can read the queue] '; end if;

  if fails <> '' then
    raise exception 'PM INTAKE DUPLICATE REGRESSION FAILED: %', fails;
  end if;
  raise notice 'pm intake duplicate regression: all checks passed';
end $$;

rollback;
