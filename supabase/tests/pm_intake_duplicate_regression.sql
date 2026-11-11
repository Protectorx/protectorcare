-- E2E #22 (cluster b-plan-manager) — 20261019110100_pm_intake_duplicates.sql and the owner decision of
-- 2026-10-21, 20261019110200_pm_invoice_numbers_per_provider.sql.
-- A provider re-sends an invoice the plan-management firm already has (same ABN + invoice number):
-- the reader's save files the copy as a duplicate linked to the original instead of failing on
-- pm_invoice_intake_dedupe_idx, the queue carries the link, and entry refuses it with a code (never the
-- raw unique violation). Invoice numbers are checked PER PROVIDER within the firm: two providers can both
-- use INV-001, the same provider cannot (the rule, and invoices_pm_intake_provider_number_uq behind it),
-- and the tenant's own invoice numbers stay unique (invoices_tenant_number_live_uq). NDIA claim
-- references stay unique in the firm when two providers' invoices share a number.
-- Runs in CI against a database built from migrations; everything is rolled back.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_e uuid; v_e2 uuid; v_admin uuid; v_member uuid; v_x uuid; v_p uuid; v_p2 uuid;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_f uuid; v_g uuid; v_h uuid; v_h2 uuid; v_o uuid; v_k uuid;
  v_inv uuid; v_j jsonb; v_n int; v_s text; v_ok boolean;
  v_g2 uuid; v_inv_g uuid; v_inv_f uuid; v_inv_k uuid; v_rcv uuid; v_ref_a text; v_ref_g text; v_constraint text;
  v_line50 jsonb := jsonb_build_array(jsonb_build_object('service_date', (current_date - 3)::text, 'quantity', 1, 'unit_price', 50));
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
  insert into public.pm_invoice_intake (tenant_id, entity_id, source, status) values (v_t, v_e, 'upload', 'received') returning id into v_g2;  -- other provider, re-sent
  -- the tenant's own receivable, numbered by the tenant
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'PMD-OWN-0001', 10, 10, 'invoice') returning id into v_rcv;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- D1: the first read is saved and is not a duplicate
  v_j := public.save_pm_intake_extraction(v_a, 'ok', v_read);
  if v_j->>'status' is distinct from 'extracted' or v_j->'duplicate_of' is distinct from 'null'::jsonb then fails := fails || coalesce('[D1 ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:60 failure (message had a NULL part)]'); end if;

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
      fails := fails || coalesce('[D2 reply ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:73 failure (message had a NULL part)]');
    end if;
  exception when others then fails := fails || coalesce('[D2 save of the re-sent copy raised: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:75 failure (message had a NULL part)]'); end;
  select status || '|' || extraction_status || '|' || coalesce(invoice_number, '-') || '|' || coalesce(provider_abn, '-') || '|' || coalesce((duplicate_of = v_a)::text, 'null')
    into v_s from public.pm_invoice_intake where id = v_b;
  if v_s is distinct from 'duplicate|ok|E2E-INV-001|51824753556|true' then fails := fails || coalesce('[D2 row ' || coalesce(v_s, 'null') || '] ', '[pm_intake_duplicate_regression.sql:78 failure (message had a NULL part)]'); end if;

  -- D3: the queue carries the link (and the original's state) for the card
  select duplicate_of = v_a and duplicate_of_status = 'converted' and duplicate_of_number = 'E2E-INV-001'
         and duplicate_of_provider = 'E2E Therapy Co' and duplicate_of_invoice_id = v_inv and duplicate_of_received_at is not null
    into v_ok from public.get_pm_intake_queue(v_e) where id = v_b;
  if v_ok is not true then fails := fails || coalesce('[D3 queue link missing] ', '[pm_intake_duplicate_regression.sql:84 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_pm_intake_queue(v_e) where id = v_a and duplicate_of is null;
  if v_n <> 1 then fails := fails || coalesce('[D3b original shows a link] ', '[pm_intake_duplicate_regression.sql:86 failure (message had a NULL part)]'); end if;

  -- D4: entering the copy with the same ABN + number is refused with the code, not the raw constraint
  begin
    perform public.pm_enter_intake_invoice(v_b, v_p, 'E2E Therapy Co', '51824753556', 'E2E-INV-001', '2026-09-30', null, 193.99, 0, v_line);
    fails := fails || coalesce('[D4 copy entered] ', '[pm_intake_duplicate_regression.sql:91 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'duplicate_invoice' then fails := fails || coalesce('[D4 unexpected: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:92 failure (message had a NULL part)]'); end if; end;

  -- D5: "Read again" with the number read correctly this time clears the flag; reading it as 001 again re-flags it
  v_j := public.save_pm_intake_extraction(v_b, 'ok', jsonb_set(v_read, '{invoice_number}', '"E2E-INV-002"'));
  select status || '|' || coalesce(duplicate_of::text, 'null') into v_s from public.pm_invoice_intake where id = v_b;
  if v_j->>'status' is distinct from 'extracted' or v_s is distinct from 'extracted|null' then fails := fails || coalesce('[D5a ' || v_j::text || ' / ' || coalesce(v_s, 'null') || '] ', '[pm_intake_duplicate_regression.sql:97 failure (message had a NULL part)]'); end if;
  v_j := public.save_pm_intake_extraction(v_b, 'ok', v_read);
  if v_j->>'status' is distinct from 'duplicate' then fails := fails || coalesce('[D5b not re-flagged: ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:99 failure (message had a NULL part)]'); end if;

  -- D6: a copy of an invoice that is received but not yet entered is flagged too, with the original's state
  v_read := jsonb_set(jsonb_set(v_read, '{invoice_number}', '"HC-77"'), '{provider_abn}', '"12345678901"');
  perform public.save_pm_intake_extraction(v_c, 'ok', v_read);
  v_j := public.save_pm_intake_extraction(v_d, 'ok', v_read);
  if v_j->>'status' is distinct from 'duplicate' or (v_j#>>'{duplicate_of,intake_id}')::uuid is distinct from v_c or v_j#>>'{duplicate_of,status}' is distinct from 'extracted' then
    fails := fails || coalesce('[D6 ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:106 failure (message had a NULL part)]');
  end if;

  -- D7: a flagged copy can be dismissed (rejected), and the original then stands alone
  perform public.reject_pm_invoice_intake(v_d, 'Duplicate of invoice HC-77');
  select status into v_s from public.pm_invoice_intake where id = v_d;
  if v_s is distinct from 'rejected' then fails := fails || coalesce('[D7 dismiss ' || coalesce(v_s, 'null') || '] ', '[pm_intake_duplicate_regression.sql:112 failure (message had a NULL part)]'); end if;

  -- D8: the no-ABN rule (the one entry always applied): same provider name + number against an entered invoice
  v_j := public.pm_enter_intake_invoice(v_h, v_p, 'Harbour Care', null, 'H-1', '2026-09-30', null, 193.99, 0, v_line);
  v_j := public.save_pm_intake_extraction(v_h2, 'ok', '{"provider_name":"harbour care ","invoice_number":"h-1","total":193.99}'::jsonb);
  if v_j->>'status' is distinct from 'duplicate' or (v_j#>>'{duplicate_of,intake_id}')::uuid is distinct from v_h then fails := fails || coalesce('[D8 ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:117 failure (message had a NULL part)]'); end if;

  -- D9: a failed read changes nothing but the read state, and says so
  v_j := public.save_pm_intake_extraction(v_k, 'failed', null, 'reader down');
  select status || '|' || extraction_status into v_s from public.pm_invoice_intake where id = v_k;
  if v_j->>'status' is distinct from 'received' or v_j->'duplicate_of' is distinct from 'null'::jsonb or v_s is distinct from 'received|failed' then
    fails := fails || coalesce('[D9 ' || v_j::text || ' / ' || coalesce(v_s, 'null') || '] ', '[pm_intake_duplicate_regression.sql:123 failure (message had a NULL part)]');
  end if;

  -- D10: a different provider (other ABN) using the same number is NOT a duplicate on read…
  v_j := public.save_pm_intake_extraction(v_g, 'ok', '{"provider_name":"Other Provider","provider_abn":"98765432109","invoice_number":"E2E-INV-001","total":50}'::jsonb);
  if v_j->>'status' is distinct from 'extracted' then fails := fails || coalesce('[D10a ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:128 failure (message had a NULL part)]'); end if;
  -- …and is entered: invoice numbers are the provider's own, checked per provider (owner decision 2026-10-21)
  begin
    v_j := public.pm_enter_intake_invoice(v_g, v_p, 'Other Provider', '98765432109', 'E2E-INV-001', '2026-09-30', null, 50, 0, v_line50);
    v_inv_g := (v_j->>'invoice_id')::uuid;
    if v_inv_g is null then fails := fails || coalesce('[D10b no invoice: ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:133 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[D10b second provider''s INV-001 refused: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:134 failure (message had a NULL part)]'); end;
  select count(*) into v_n from public.pm_invoice_intake where id = v_g and status = 'converted' and invoice_id = v_inv_g;
  if v_n <> 1 then fails := fails || coalesce('[D10c second provider''s intake not entered] ', '[pm_intake_duplicate_regression.sql:136 failure (message had a NULL part)]'); end if;

  -- D10d: the same provider (98765432109) cannot use E2E-INV-001 twice, even when the rule misses the
  --       original (here: its intake forced to rejected) — the per-provider index refuses the payable, and
  --       entry reports it as the duplicate it is, not as a raw unique violation
  perform set_config('role', 'postgres', true);
  update public.pm_invoice_intake set status = 'rejected' where id = v_g;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.pm_enter_intake_invoice(v_g2, v_p, 'Other Provider', '98 765 432 109', 'e2e-inv-001 ', '2026-09-30', null, 50, 0, v_line50);
    fails := fails || coalesce('[D10d same provider entered the same number twice] ', '[pm_intake_duplicate_regression.sql:146 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'duplicate_invoice' then fails := fails || coalesce('[D10d unexpected: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:147 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true);
  update public.pm_invoice_intake set status = 'converted' where id = v_g;
  select status into v_s from public.pm_invoice_intake where id = v_g2;
  if v_s is distinct from 'received' then fails := fails || coalesce('[D10d refused entry changed the intake: ' || coalesce(v_s, 'null') || '] ', '[pm_intake_duplicate_regression.sql:151 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);

  -- D10e: a provider's number that the tenant uses on its OWN invoice does not block the plan manager
  begin
    v_j := public.pm_enter_intake_invoice(v_k, v_p, 'Third  Provider ', null, 'PMD-OWN-0001', '2026-09-30', null, 50, 0, v_line50);
    v_inv_k := (v_j->>'invoice_id')::uuid;
  exception when others then fails := fails || coalesce('[D10e tenant''s own number blocked a provider invoice: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:158 failure (message had a NULL part)]'); end;

  -- D11: firm isolation — another firm's identical invoice is not a duplicate of this firm's (and reveals nothing)
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  v_j := public.save_pm_intake_extraction(v_f, 'ok', '{"provider_name":"E2E Therapy Co","provider_abn":"51824753556","invoice_number":"E2E-INV-001","total":193.99}'::jsonb);
  if v_j->>'status' is distinct from 'extracted' or v_j->'duplicate_of' is distinct from 'null'::jsonb then fails := fails || coalesce('[D11a ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:163 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_pm_intake_queue(v_e);
  if v_n <> 0 then fails := fails || coalesce('[D11b other firm reads this firm''s queue] ', '[pm_intake_duplicate_regression.sql:165 failure (message had a NULL part)]'); end if;
  -- …and the other firm enters it: numbers are checked within the firm and provider, not across the tenant
  begin
    v_j := public.pm_enter_intake_invoice(v_f, v_p2, 'E2E Therapy Co', '51824753556', 'E2E-INV-001', '2026-09-30', null, 193.99, 0, v_line);
    v_inv_f := (v_j->>'invoice_id')::uuid;
    if v_inv_f is null then fails := fails || coalesce('[D11c no invoice: ' || v_j::text || '] ', '[pm_intake_duplicate_regression.sql:170 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[D11c other firm refused: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:171 failure (message had a NULL part)]'); end;

  -- D12: only the firm's owners/admins save reads (unchanged)
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform public.save_pm_intake_extraction(v_b, 'ok', v_read);
    fails := fails || coalesce('[D12 member saved a read] ', '[pm_intake_duplicate_regression.sql:177 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
            when others then fails := fails || coalesce('[D12 unexpected: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:179 failure (message had a NULL part)]'); end;

  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);

  -- D4b: after every attempt above, each firm holds each provider's E2E-INV-001 exactly once (read as the
  --      owner: invoices RLS hides provider-tenant rows from plan managers), keyed on firm + provider
  select count(*) into v_n from public.invoices where tenant_id = v_t and lower(btrim(invoice_number)) = 'e2e-inv-001' and deleted_at is null;
  if v_n <> 3 then fails := fails || coalesce('[D4b expected 3 live E2E-INV-001 payables, got ' || v_n || '] ', '[pm_intake_duplicate_regression.sql:187 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.invoices
   where id in (v_inv, v_inv_g, v_inv_f, v_inv_k) and invoice_type = 'payable' and source_type = 'pm_intake'
     and ((id = v_inv and pm_entity_id = v_e and pm_provider_key = 'abn:51824753556')
       or (id = v_inv_g and pm_entity_id = v_e and pm_provider_key = 'abn:98765432109')
       or (id = v_inv_f and pm_entity_id = v_e2 and pm_provider_key = 'abn:51824753556')
       or (id = v_inv_k and pm_entity_id = v_e and pm_provider_key = 'name:third provider'));
  if v_n <> 4 then fails := fails || coalesce('[D4c payables not keyed on firm + provider (' || v_n || ' of 4)] ', '[pm_intake_duplicate_regression.sql:194 failure (message had a NULL part)]'); end if;

  -- D15: the tenant's OWN numbering is still unique across its own invoices…
  begin
    insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'PMD-OWN-0001', 10, 10, 'invoice');
    fails := fails || coalesce('[D15a tenant''s own number used twice] ', '[pm_intake_duplicate_regression.sql:199 failure (message had a NULL part)]');
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'invoices_tenant_number_live_uq' then fails := fails || coalesce('[D15a wrong constraint ' || coalesce(v_constraint, 'null') || '] ', '[pm_intake_duplicate_regression.sql:202 failure (message had a NULL part)]'); end if;
  end;
  -- …including its own payables (only plan-manager intake payables are numbered per provider)
  begin
    insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'PMD-OWN-0001', 10, 10, 'payable');
    fails := fails || coalesce('[D15b tenant''s own payable reused its number] ', '[pm_intake_duplicate_regression.sql:207 failure (message had a NULL part)]');
  exception when unique_violation then null; end;
  -- …a provider's number does not block the tenant's own invoice…
  begin
    insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'E2E-INV-001', 10, 10, 'invoice');
  exception when others then fails := fails || coalesce('[D15c provider''s number blocked the tenant''s own invoice: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:212 failure (message had a NULL part)]'); end;
  -- …and the tenant's counter still hands out distinct numbers that insert cleanly
  begin
    insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type)
    select v_t, public.next_invoice_number(v_t, 'PMDN'), 10, 10, 'invoice' from generate_series(1, 2);
    select count(distinct invoice_number) into v_n from public.invoices where tenant_id = v_t and invoice_number like 'PMDN-%';
    if v_n <> 2 then fails := fails || coalesce('[D15d counter numbers ' || v_n || '] ', '[pm_intake_duplicate_regression.sql:218 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[D15d counter numbering failed: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:219 failure (message had a NULL part)]'); end;

  -- D16: the per-provider index backs the rule directly — same firm + provider + number (case and spaces
  --      ignored) is refused at the table, by name
  begin
    insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type, source_type, source_id)
    values (v_t, ' e2e-inv-001', 10, 10, 'payable', 'pm_intake', v_b);   -- v_b: the flagged copy, same ABN as v_a
    fails := fails || coalesce('[D16a same provider number inserted twice] ', '[pm_intake_duplicate_regression.sql:226 failure (message had a NULL part)]');
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'invoices_pm_intake_provider_number_uq' then fails := fails || coalesce('[D16a wrong constraint ' || coalesce(v_constraint, 'null') || '] ', '[pm_intake_duplicate_regression.sql:229 failure (message had a NULL part)]'); end if;
  end;
  -- a PM-intake payable needs a real intake of the same tenant
  begin
    insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type, source_type, source_id)
    values (v_t, 'PMD-GHOST-1', 10, 10, 'payable', 'pm_intake', gen_random_uuid());
    fails := fails || coalesce('[D16b payable without an intake accepted] ', '[pm_intake_duplicate_regression.sql:235 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'pm_intake_source_invalid' then fails := fails || coalesce('[D16b unexpected: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:236 failure (message had a NULL part)]'); end if; end;

  -- D17: the key belongs to PM-intake payables only and cannot be edited
  update public.invoices set pm_entity_id = v_e, pm_provider_key = 'abn:00000000000' where id = v_rcv;
  update public.invoices set pm_entity_id = v_e2, pm_provider_key = 'abn:00000000000' where id = v_inv;
  select count(*) into v_n from public.invoices
   where (id = v_rcv and pm_entity_id is null and pm_provider_key is null)
      or (id = v_inv and pm_entity_id = v_e and pm_provider_key = 'abn:51824753556');
  if v_n <> 2 then fails := fails || coalesce('[D17 key columns editable or set on a non-PM invoice] ', '[pm_intake_duplicate_regression.sql:244 failure (message had a NULL part)]'); end if;

  -- D18: schema — the tenant-wide index leaves PM-intake payables out; the per-provider index exists
  select pg_get_indexdef(indexrelid) into v_s from pg_index where indexrelid = 'public.invoices_tenant_number_live_uq'::regclass and indisunique;
  if v_s is null or v_s not like '%(tenant_id, invoice_number)%' or v_s not like '%deleted_at IS NULL%' or v_s not like '%pm_intake%' then
    fails := fails || coalesce('[D18a tenant index ' || coalesce(v_s, 'missing') || '] ', '[pm_intake_duplicate_regression.sql:249 failure (message had a NULL part)]');
  end if;
  select pg_get_indexdef(indexrelid) into v_s from pg_index where indexrelid = 'public.invoices_pm_intake_provider_number_uq'::regclass and indisunique;
  if v_s is null or v_s not like '%pm_entity_id, pm_provider_key, lower(btrim(invoice_number))%' or v_s not like '%deleted_at IS NULL%' then
    fails := fails || coalesce('[D18b provider index ' || coalesce(v_s, 'missing') || '] ', '[pm_intake_duplicate_regression.sql:253 failure (message had a NULL part)]');
  end if;

  -- D19: Data migration import matches the tenant's own invoice, never a provider's PM payable
  select count(*) into v_n from public.migration_find_duplicate(v_t, 'invoices', '{"invoice_number":"PMD-OWN-0001"}'::jsonb) m where m.match_id = v_rcv;
  if v_n <> 1 then fails := fails || coalesce('[D19a own invoice not matched] ', '[pm_intake_duplicate_regression.sql:258 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.migration_find_duplicate(v_t, 'invoices', '{"invoice_number":"E2E-INV-001"}'::jsonb) m
   where m.match_id in (v_inv, v_inv_g, v_inv_f);
  if v_n <> 0 then fails := fails || coalesce('[D19b import matched a provider''s PM payable] ', '[pm_intake_duplicate_regression.sql:261 failure (message had a NULL part)]'); end if;
  if position('pm_intake' in pg_get_functiondef('public.reissue_weekly_invoice(uuid,text)'::regprocedure)) = 0 then
    fails := fails || coalesce('[D19c weekly re-issue still counts PM payables as the tenant''s numbers] ', '[pm_intake_duplicate_regression.sql:263 failure (message had a NULL part)]');
  end if;

  -- D20: NDIA claim references stay unique in the firm when two providers' invoices share a number
  insert into ndis.papl_catalogue (item_number, item_name, unit, price_national, price_remote, effective_from)
  values ('99_PMD_TEST_1', 'PMD regression item', 'H', 67.56, 94.58, '2020-07-01');
  update public.pm_invoice_reviews set decision = 'approved' where invoice_id in (v_inv, v_inv_g) and entity_id = v_e;
  get diagnostics v_n = row_count;
  if v_n <> 2 then fails := fails || coalesce('[D20 fixture: ' || v_n || ' reviews approved] ', '[pm_intake_duplicate_regression.sql:271 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMD_TEST_1","delivered_from":"2026-09-20","hours":1,"unit_price":50}]');
    perform public.pm_draft_ndia_claims(v_inv_g, '[{"support_item_number":"99_PMD_TEST_1","delivered_from":"2026-09-20","hours":1,"unit_price":50}]');
  exception when others then fails := fails || coalesce('[D20a claim drafting failed: ' || sqlerrm || '] ', '[pm_intake_duplicate_regression.sql:277 failure (message had a NULL part)]'); end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  select claim_reference into v_ref_a from public.pm_ndia_claims where invoice_id = v_inv;
  select claim_reference into v_ref_g from public.pm_ndia_claims where invoice_id = v_inv_g;
  if v_ref_a is distinct from 'E2E-INV-001-1' then fails := fails || coalesce('[D20b first invoice ref ' || coalesce(v_ref_a, 'null') || '] ', '[pm_intake_duplicate_regression.sql:282 failure (message had a NULL part)]'); end if;
  if v_ref_g is null or v_ref_g is not distinct from v_ref_a or v_ref_g !~ '^E2E-INV-001-[0-9A-F]{6}-1$' or length(v_ref_g) > 50 then
    fails := fails || coalesce('[D20c second provider''s ref ' || coalesce(v_ref_g, 'null') || '] ', '[pm_intake_duplicate_regression.sql:284 failure (message had a NULL part)]');
  end if;

  -- D13: schema — the copy is outside the dedupe index, the status is allowed, the link cannot point at itself
  select pg_get_indexdef(indexrelid) into v_s from pg_index where indexrelid = 'public.pm_invoice_intake_dedupe_idx'::regclass;
  if v_s is null or v_s not like '%duplicate%' or v_s not like '%rejected%' or not exists (select 1 from pg_index where indexrelid = 'public.pm_invoice_intake_dedupe_idx'::regclass and indisunique) then
    fails := fails || coalesce('[D13a index ' || coalesce(v_s, 'missing') || '] ', '[pm_intake_duplicate_regression.sql:290 failure (message had a NULL part)]');
  end if;
  begin
    update public.pm_invoice_intake set duplicate_of = id where id = v_c;
    fails := fails || coalesce('[D13b self link allowed] ', '[pm_intake_duplicate_regression.sql:294 failure (message had a NULL part)]');
  exception when check_violation then null; end;

  -- D14: grants and function properties
  if has_function_privilege('anon', 'public.save_pm_intake_extraction(uuid,text,jsonb,text)', 'execute') then fails := fails || coalesce('[D14a anon can save] ', '[pm_intake_duplicate_regression.sql:298 failure (message had a NULL part)]'); end if;
  if not has_function_privilege('authenticated', 'public.save_pm_intake_extraction(uuid,text,jsonb,text)', 'execute') then fails := fails || coalesce('[D14b authenticated cannot save] ', '[pm_intake_duplicate_regression.sql:299 failure (message had a NULL part)]'); end if;
  if has_function_privilege('authenticated', 'public._pm_intake_duplicate_of(uuid,uuid,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public._pm_intake_duplicate_of(uuid,uuid,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public._pm_intake_duplicate_json(uuid)', 'execute') then
    fails := fails || coalesce('[D14c internal helpers are callable by clients] ', '[pm_intake_duplicate_regression.sql:303 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from pg_proc p
   where p.oid in ('public.save_pm_intake_extraction(uuid,text,jsonb,text)'::regprocedure,
                   'public.pm_enter_intake_invoice(uuid,uuid,text,text,text,date,date,numeric,numeric,jsonb)'::regprocedure)
     and p.prosecdef and p.provolatile = 'v' and array_to_string(p.proconfig, ',') like '%search_path=%';
  if v_n <> 2 then fails := fails || coalesce('[D14d save/enter not volatile definer with pinned search_path] ', '[pm_intake_duplicate_regression.sql:309 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_proc p
   where p.oid in ('public.pm_draft_ndia_claims(uuid,jsonb)'::regprocedure, 'public.tg_invoices_pm_intake_key()'::regprocedure)
     and p.prosecdef and p.provolatile = 'v' and array_to_string(p.proconfig, ',') like '%search_path=%';
  if v_n <> 2 then fails := fails || coalesce('[D14f claim drafting / key trigger not volatile definer with pinned search_path] ', '[pm_intake_duplicate_regression.sql:313 failure (message had a NULL part)]'); end if;
  if has_function_privilege('authenticated', 'public._pm_provider_key(text,text)', 'execute')
     or has_function_privilege('anon', 'public._pm_provider_key(text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.tg_invoices_pm_intake_key()', 'execute') then
    fails := fails || coalesce('[D14g provider-key helpers are callable by clients] ', '[pm_intake_duplicate_regression.sql:317 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.get_pm_intake_queue(uuid)', 'execute') then fails := fails || coalesce('[D14e anon can read the queue] ', '[pm_intake_duplicate_regression.sql:319 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'PM INTAKE DUPLICATE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'pm intake duplicate regression: all checks passed';
end $$;

rollback;
