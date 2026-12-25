-- Support at Home claims are priced and moved through their statuses on the server (20261224215500, SEC12).
-- The checks run as a signed-in manager or support worker with the authenticated role (RLS and grants apply), the way
-- the browser and the API reach the table; fixtures and rule changes are written as the owner.
--
-- P  pricing: a claim is built from an approved or invoiced service record of the organisation, is named by the
--    server and carries the server's figures, whatever the request says (an upsert too); an older claim with no
--    service record is priced from what it already says; editing a draft re-prices it; validating re-prices it
-- R  the service record: validating needs it still approved; exporting needs it to still give the claim's figures
-- I  a claim's id, organisation, service record and reference do not change
-- X  another organisation's manager learns nothing from the trigger (the table's policy refuses them first)
-- S  statuses: only the allowed moves; validating needs the rules to price it; exporting needs a batch and C02's
--    claim check; a claim in a claim file is not cancelled; a blank status keeps the claim's status
-- L  locks: past draft, the figures and the batch cannot change; the submitted and reconciled times are the server's
-- M  payment details: only once exported, fixed once paid or rejected; the payment status follows the status; the
--    amount paid is between nil and the total; a paid claim has one, a rejected one none; back to draft, they go
-- D  deletes: only drafts never exported, only managers and administrators of the organisation
-- W  a support worker's writes are refused by the table's policy (which the trigger leaves to answer)
-- E  the server records every status move; a signed-in user cannot write such a record
-- O  owner-run work is not affected; C02's server functions keep working under the rules
-- C  foreign-key actions: deleting a client clears its claims' client (figures kept); removing an organisation
--    removes its claims
-- A  the trigger functions are internal

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_worker uuid; v_mgr2 uuid; v_emp uuid;
  c_p uuid; c_n uuid; c_c uuid;
  v_t2 uuid; v_c2 uuid; v_e2 uuid; sr_other uuid; v_t3 uuid;
  v_sh uuid; v_sr uuid[] := '{}'; k9 uuid; k10 uuid; k11 uuid; k12 uuid; k13 uuid; k14 uuid; k15 uuid;
  k1 uuid; k3 uuid; k4 uuid; k5 uuid; k_owner uuid; k_odd uuid; k_legacy uuid; k_fill uuid; kc_ex uuid; kc_d uuid;
  r record; q record; j jsonb; v_err text; v_n int; v_txt text; v_pass int;
  fails text := '';
begin
  -- ---- fixtures (owner) ------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('SaH Claims Server', 'sahcs-' || substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('SaH Claims Server other', 'sahcs-o-' || substr(md5(random()::text),1,8)) returning id into v_t2;
  insert into public.tenants (name, slug) values ('SaH Claims Server gone', 'sahcs-g-' || substr(md5(random()::text),1,8)) returning id into v_t3;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  select t, 'aged_care', 'registered', now() from unnest(array[v_t, v_t2, v_t3]) t
  on conflict (tenant_id, program) do update set status = 'registered', verified_at = now();
  for r in select * from (values ('mgr', 'manager', v_t), ('worker', 'employee', v_t), ('mgr2', 'manager', v_t2)) v(k, role, tenant) loop
    insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
    values (gen_random_uuid(), 'sahcs-' || r.k || '-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated')
    returning id into v_sh;
    insert into public.profiles (id, tenant_id, full_name) values (v_sh, r.tenant, 'SaHCS ' || r.k)
      on conflict (id) do update set tenant_id = excluded.tenant_id;
    insert into public.user_roles (user_id, role) values (v_sh, r.role::app_role) on conflict do nothing;
    if r.k = 'mgr' then v_mgr := v_sh; elsif r.k = 'worker' then v_worker := v_sh; else v_mgr2 := v_sh; end if;
  end loop;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_worker, 'SaHCS Worker', true) returning id into v_emp;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'SaHCS Pat', 'aged_care', 'active', 'full_pensioner') returning id into c_p;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SaHCS Nell', 'aged_care', 'active') returning id into c_n;
  -- Cleo has no service records, so she can be deleted (C).
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'SaHCS Cleo', 'aged_care', 'active', 'full_pensioner') returning id into c_c;
  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_t, 'SAH-DA', 'General house cleaning', 'everyday_living', 'domestic_assistance', 'Hour', 80, date '2025-11-01');
  insert into public.sah_contribution_rates (tenant_id, service_category, means_test_class, contribution_percent, effective_from) values
    (v_t, 'everyday_living', 'full_pensioner', 17.5, date '2025-11-01');
  -- Delivered services: 1 Pat 2h at 70 on 5 Oct; 2 Pat 1h on 6 Oct; 3 Nell (no class: cannot be priced) 1h on 7 Oct;
  -- 4 Pat 1h on 9 Oct; 5 Pat 1h on 10 Oct; 6 Pat 1h on 11 Oct, not yet approved; 7 Pat 1h on 12 Oct named by its
  -- official service type, which no price row matches (no price cap, but a contribution); 8 Pat 0h on 13 Oct;
  -- 9 and 10 Pat 1h on 14 and 15 Oct (changed after the claim is built, R); 11 Pat "NaN" hours on 16 Oct;
  -- 12 Pat 1h on 17 Oct at no rate; 13, 14 and 15 Pat 1h on 18, 19 and 20 Oct (deleted or set back after the claim).
  for r in select * from (values (1, c_p, date '2026-10-05', 2::numeric, 'approved', 'SAH-DA', 70::numeric), (2, c_p, date '2026-10-06', 1, 'approved', 'SAH-DA', 70),
                                 (3, c_n, date '2026-10-07', 1, 'approved', 'SAH-DA', 70), (4, c_p, date '2026-10-09', 1, 'invoiced', 'SAH-DA', 70),
                                 (5, c_p, date '2026-10-10', 1, 'approved', 'SAH-DA', 70), (6, c_p, date '2026-10-11', 1, 'draft', 'SAH-DA', 70),
                                 (7, c_p, date '2026-10-12', 1, 'approved', 'domestic_assistance', 70),
                                 (8, c_p, date '2026-10-13', 0, 'approved', 'SAH-DA', 70),
                                 (9, c_p, date '2026-10-14', 1, 'approved', 'SAH-DA', 70), (10, c_p, date '2026-10-15', 1, 'approved', 'SAH-DA', 70),
                                 (11, c_p, date '2026-10-16', 'NaN', 'approved', 'SAH-DA', 70),
                                 (12, c_p, date '2026-10-17', 1, 'approved', 'SAH-DA', 0),
                                 (13, c_p, date '2026-10-18', 1, 'approved', 'SAH-DA', 70), (14, c_p, date '2026-10-19', 1, 'approved', 'SAH-DA', 70),
                                 (15, c_p, date '2026-10-20', 1, 'approved', 'SAH-DA', 70)) v(i, client, d, hrs, st, svc, rate) loop
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type)
    values (v_t, r.client, v_emp, r.d, make_time(8 + r.i, 0, 0), make_time(8 + r.i, 50, 0), 'completed', 'aged_care', 'SAH-DA') returning id into v_sh;
    insert into public.service_records (tenant_id, client_id, shift_id, employee_id, service_date, service_type, hours, rate, total, status)
    values (v_t, r.client, v_sh, v_emp, r.d, r.svc, r.hrs, r.rate, r.hrs * r.rate, r.st) returning id into v_sh;
    v_sr := v_sr || v_sh;
  end loop;
  -- Another organisation's delivered service (P5).
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t2, 'SaHCS Other', 'aged_care', 'active', 'full_pensioner') returning id into v_c2;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t2, 'SaHCS Other Worker', true) returning id into v_e2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type)
  values (v_t2, v_c2, v_e2, date '2026-10-05', time '09:00', time '09:50', 'completed', 'aged_care', 'SAH-DA') returning id into v_sh;
  insert into public.service_records (tenant_id, client_id, shift_id, employee_id, service_date, service_type, hours, rate, total, status)
  values (v_t2, v_c2, v_sh, v_e2, date '2026-10-05', 'SAH-DA', 1, 70, 70, 'approved') returning id into sr_other;
  -- An organisation holding only a paid claim (C3); what creating it seeded is cleared, so it can be removed.
  insert into public.aged_care_claims (tenant_id, claim_reference, service_code, service_date_from, service_date_to,
                                       quantity, unit, unit_price, total, status, payment_amount, payment_status)
  values (v_t3, 'SAHCS-GONE', 'SAH-DA', date '2026-10-04', date '2026-10-04', 1, 'Hour', 70, 70, 'paid', 70, 'paid');
  for v_pass in 1..3 loop
    for r in select c.conrelid::regclass::text as tbl, a.attname as col
               from pg_constraint c
               join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
              where c.confrelid = 'public.tenants'::regclass and c.contype = 'f' and c.confdeltype in ('a', 'r') loop
      begin
        execute format('delete from %s where %I = $1', r.tbl, r.col) using v_t3;
      exception when others then null;
      end;
    end loop;
  end loop;
  -- Claims written by owner-run work (trusted as before):
  --   k_odd     left in a status that is not one of the seven (S7)
  --   k_owner   a claim with no service record, straight to exported (O1, S9)
  --   kc_ex/kc_d Cleo's exported claim and draft (C)
  --   k_legacy  an older claim with no service record: 1.5h at 120 with a forged total (P2, L6, S11, S12)
  --   k_fill    a validated claim from service record 4 at the right figures, its service type and rate missing (O2)
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_date_from, service_date_to,
                                       quantity, unit, unit_price, total, status)
  values (v_t, c_p, 'SAHCS-ODD', 'SAH-DA', date '2026-10-03', date '2026-10-03', 1, 'Hour', 70, 70, 'lodged') returning id into k_odd;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status, claim_batch_id)
  values (v_t, c_p, 'SAHCS-OWNER', 'SAH-DA', 'everyday_living', date '2026-10-04', date '2026-10-04', 1, 'Hour', 70, 0, 70, 70, 'exported', gen_random_uuid())
  returning id into k_owner;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status, claim_batch_id)
  values (v_t, c_c, 'SAHCS-CLEO-EX', 'SAH-DA', 'everyday_living', date '2026-10-04', date '2026-10-04', 1, 'Hour', 70, 12.25, 57.75, 70, 'exported', gen_random_uuid())
  returning id into kc_ex;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_t, c_c, 'SAHCS-CLEO-D', 'SAH-DA', 'everyday_living', date '2026-10-09', date '2026-10-09', 1, 'Hour', 70, 12.25, 57.75, 70, 'draft')
  returning id into kc_d;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_t, c_p, 'SAHCS-LEGACY', 'SAH-DA', date '2026-10-08', date '2026-10-08', 1.5, 'Hour', 120, 0, 999, 999, 'draft')
  returning id into k_legacy;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution,
                                       subsidy_amount, total, status)
  values (v_t, c_p, 'SAHCS-FILL', v_sr[4], 'SAH-DA', 'everyday_living', date '2026-10-09', date '2026-10-09', 1, 'Hour', 70, 12.25,
          57.75, 70, 'validated')
  returning id into k_fill;

  -- ---- signed in as the manager -------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  -- ---- P: pricing ---------------------------------------------------------------------------------
  -- P1: a claim for Pat's 5 Oct service written with forged figures (10 hours at 200, a 9,999 total, no contribution,
  -- the wrong client and date): it carries the service record's 2h at 70 = 140.00, 17.5% = 24.50, subsidy 115.50.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category,
                                       service_date_from, service_date_to, quantity, unit, unit_price, contribution_percent,
                                       participant_contribution, subsidy_amount, total, status, created_by)
  values (v_t, c_n, 'SAHCS-1', v_sr[1], 'SAH-DA', 'clinical', date '2026-12-01', date '2026-12-01', 10, 'Hour', 200, 0, 0, 9999, 9999, 'draft', v_mgr)
  returning id into k1;
  select * into r from public.aged_care_claims where id = k1;
  if r.client_id is distinct from c_p or r.quantity is distinct from 2::numeric or r.unit_price is distinct from 70::numeric
     or r.total is distinct from 140.00 or r.participant_contribution is distinct from 24.50 or r.subsidy_amount is distinct from 115.50
     or r.contribution_percent is distinct from 17.5 or r.service_category is distinct from 'everyday_living'
     or r.sah_service_type is distinct from 'domestic_assistance' or r.service_date_from is distinct from date '2026-10-05'
     or r.service_date_to is distinct from date '2026-10-05'
     or r.claim_reference is distinct from 'SAH-' || upper(substr(replace(v_sr[1]::text, '-', ''), 1, 8)) then
    fails := fails || coalesce(format('[P1 forged figures and reference replaced by the server''s: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:156 failure (message had a NULL part)]');
  end if;
  -- P2: an older claim with no service record, saved with forged inputs (10 hours at 200, another client, another day,
  -- another service): priced from what it already said, 1.5h with the 120 capped at 80 = 120.00, 21.00, 99.00.
  update public.aged_care_claims set quantity = 10, unit_price = 200, client_id = c_n, service_date_from = date '2026-12-01',
                                     service_date_to = date '2026-12-01', service_code = 'SAH-XX', total = 2000 where id = k_legacy;
  select * into r from public.aged_care_claims where id = k_legacy;
  if r.quantity is distinct from 1.5 or r.unit_price is distinct from 80::numeric or r.total is distinct from 120.00
     or r.participant_contribution is distinct from 21.00 or r.subsidy_amount is distinct from 99.00 or r.client_id is distinct from c_p
     or r.service_date_from is distinct from date '2026-10-08' or r.service_code is distinct from 'SAH-DA' then
    fails := fails || coalesce(format('[P2 an older claim priced from what it already said: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:166 failure (message had a NULL part)]');
  end if;
  -- P3: editing a draft's figures is re-priced.
  update public.aged_care_claims set total = 1, subsidy_amount = 1, participant_contribution = 0, quantity = 9 where id = k1;
  select * into r from public.aged_care_claims where id = k1;
  if r.total is distinct from 140.00 or r.participant_contribution is distinct from 24.50 or r.quantity is distinct from 2::numeric then
    fails := fails || coalesce(format('[P3 a draft edit is re-priced: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:172 failure (message had a NULL part)]');
  end if;
  -- U1: an upsert onto the draft with forged figures is priced too.
  insert into public.aged_care_claims (id, tenant_id, client_id, service_record_id, service_code, quantity, unit_price, total, status, created_by)
  values (k1, v_t, c_p, v_sr[1], 'SAH-DA', 9, 200, 1800, 'draft', v_mgr)
  on conflict (id) do update set quantity = excluded.quantity, unit_price = excluded.unit_price, total = excluded.total;
  select * into r from public.aged_care_claims where id = k1;
  if r.total is distinct from 140.00 or r.quantity is distinct from 2::numeric or r.unit_price is distinct from 70::numeric then
    fails := fails || coalesce(format('[U1 an upsert is re-priced: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:180 failure (message had a NULL part)]');
  end if;
  -- B1: a new claim with an export batch is refused.
  begin
    insert into public.aged_care_claims (tenant_id, client_id, service_record_id, service_code, status, claim_batch_id, created_by)
    values (v_t, c_p, v_sr[5], 'SAH-DA', 'draft', gen_random_uuid(), v_mgr);
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_locked' in v_err) = 0 then
    fails := fails || coalesce(format('[B1 a new claim with an export batch: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:190 failure (message had a NULL part)]');
  end if;
  -- P4-P8, M0: new claims that are refused.
  for q in select * from (values
      ('P4 an unknown service record', gen_random_uuid(), null::numeric, 'claim_service_record'),
      ('P5 another organisation''s service record', sr_other, null::numeric, 'claim_service_record'),
      ('P6 no service record', null::uuid, null::numeric, 'claim_service_record'),
      ('P8 a service record not yet approved', v_sr[6], null::numeric, 'claim_service_record'),
      ('M0 a new claim with an amount paid', v_sr[5], 10::numeric, 'claim_payment_early')
    ) v(label, srid, amt, want) loop
    begin
      insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_date_from, service_date_to,
                                           quantity, unit, unit_price, total, status, payment_amount, created_by)
      values (v_t, c_p, 'SAHCS-Y', q.srid, 'SAH-DA', date '2026-10-10', date '2026-10-10', 1, 'Hour', 70, 70, 'draft', q.amt, v_mgr);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:208 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- I: what identifies a claim -------------------------------------------------------------------------
  for q in select * from (values
      ('I1 a draft detached from its service record', 'detach'), ('I2 a draft moved to another service record', 'other'),
      ('I3 a draft given another id', 'id'), ('I4 a draft given another reference', 'ref'),
      ('I5 a draft moved to another organisation', 'tenant'), ('I6 a draft given an export batch', 'batch')
    ) v(label, what) loop
    begin
      case q.what
        when 'detach' then update public.aged_care_claims set service_record_id = null where id = k1;
        when 'other' then update public.aged_care_claims set service_record_id = v_sr[5] where id = k1;
        when 'id' then update public.aged_care_claims set id = gen_random_uuid() where id = k1;
        when 'ref' then update public.aged_care_claims set claim_reference = 'SAHCS-1B' where id = k1;
        when 'batch' then update public.aged_care_claims set claim_batch_id = gen_random_uuid() where id = k1;
        else update public.aged_care_claims set tenant_id = v_t2 where id = k1;
      end case;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or (position('claim_locked' in v_err) = 0 and not (q.what = 'tenant' and position('row-level security' in v_err) > 0)) then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:231 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- X: another organisation's manager ------------------------------------------------------------
  -- X1: tenant B's manager writes a claim into this organisation naming one of its service records, or a made-up one:
  -- both are refused by the table's policy, so the answer does not tell them which service records exist here.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated')::text, true);
  for q in select * from (values ('X1 naming this organisation''s service record', v_sr[1]), ('X1 naming a made-up one', gen_random_uuid())) v(label, srid) loop
    begin
      insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_date_from, service_date_to,
                                           quantity, unit, unit_price, total, status, created_by)
      values (v_t, c_p, 'SAHCS-X1', q.srid, 'SAH-DA', date '2026-10-05', date '2026-10-05', 1, 'Hour', 70, 70, 'draft', v_mgr2);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('row-level security' in v_err) = 0 or position('claim_' in v_err) > 0 then
      fails := fails || coalesce(format('[%s, as another organisation''s manager: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:248 failure (message had a NULL part)]');
    end if;
  end loop;
  -- ---- W: a support worker -----------------------------------------------------------------------------
  -- W1/W2: a support worker's new claim, and their edit of a draft's figures, are refused by the table's policy.
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  for q in select * from (values ('W1 a support worker builds a claim', 'insert'), ('W2 a support worker edits a draft', 'update')) v(label, what) loop
    begin
      if q.what = 'insert' then
        insert into public.aged_care_claims (tenant_id, client_id, service_record_id, service_code, status, created_by)
        values (v_t, c_p, v_sr[5], 'SAH-DA', 'draft', v_worker);
      else
        update public.aged_care_claims set total = 1 where id = k1;
      end if;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('row-level security' in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:266 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- ---- S: statuses ---------------------------------------------------------------------------------
  for q in select * from (values
      ('S1 a new claim straight to paid', 'insert_paid', 'claim_status_invalid'),
      ('S2 draft straight to paid', 'draft_paid', 'claim_status_move'),
      ('S3 draft straight to exported', 'draft_exported', 'claim_status_move'),
      ('S4 a made-up status', 'draft_lodged', 'claim_status_move'),
      ('S7 a claim left in a made-up status by an owner-run write', 'odd_edit', 'claim_status_invalid'),
      ('S9 a claim in a claim file cancelled', 'exported_cancelled', 'claim_status_move')
    ) v(label, what, want) loop
    begin
      case q.what
        when 'insert_paid' then
          insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_date_from, service_date_to,
                                               quantity, unit, unit_price, total, status, payment_amount, created_by)
          values (v_t, c_p, 'SAHCS-X', v_sr[2], 'SAH-DA', date '2026-10-06', date '2026-10-06', 1, 'Hour', 70, 70, 'paid', 70, v_mgr);
        when 'draft_paid' then update public.aged_care_claims set status = 'paid', payment_amount = 115.50 where id = k1;
        when 'draft_exported' then update public.aged_care_claims set status = 'exported', claim_batch_id = gen_random_uuid() where id = k1;
        when 'odd_edit' then update public.aged_care_claims set notes = 'edited' where id = k_odd;
        when 'exported_cancelled' then update public.aged_care_claims set status = 'cancelled' where id = k_owner;
        else update public.aged_care_claims set status = 'lodged' where id = k1;
      end case;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:296 failure (message had a NULL part)]');
    end if;
  end loop;
  -- S5: validating a claim the rules cannot price (Nell has no means-test class) is refused.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_date_from, service_date_to,
                                       quantity, unit, unit_price, total, status, created_by)
  values (v_t, c_n, 'SAHCS-3', v_sr[3], 'SAH-DA', date '2026-10-07', date '2026-10-07', 1, 'Hour', 70, 70, 'draft', v_mgr)
  returning id into k3;
  begin
    update public.aged_care_claims set status = 'validated' where id = k3;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_not_valid' in v_err) = 0 then
    fails := fails || coalesce(format('[S5 validating a claim that cannot be priced: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:310 failure (message had a NULL part)]');
  end if;
  -- S13/S14: validating a line with no price cap (the quote's own problem, though it has a contribution), or with no
  -- hours, is refused.
  for q in select * from (values
      ('S13 validating a line with no price cap', 7, 'no_price_cap'),
      ('S14 validating a line with no hours', 8, 'no_quantity')
    ) v(label, i, want) loop
    insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_date_from, service_date_to,
                                         quantity, unit, unit_price, total, status, created_by)
    values (v_t, c_p, 'SAHCS-S' || q.i, v_sr[q.i], 'SAH-DA', date '2026-10-12', date '2026-10-12', 1, 'Hour', 70, 70, 'draft', v_mgr)
    returning id into v_sh;
    begin
      update public.aged_care_claims set status = 'validated' where id = v_sh;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('claim_not_valid' in v_err) = 0 or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:328 failure (message had a NULL part)]');
    end if;
  end loop;
  -- S8: validating re-prices: a draft whose stored figures are wrong (as an older write could have left them) is
  -- validated at the server's 70.00, 12.25, 57.75; then it goes back to draft for D.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_date_from, service_date_to,
                                       quantity, unit, unit_price, total, status, created_by)
  values (v_t, c_p, 'SAHCS-5', v_sr[5], 'SAH-DA', date '2026-10-10', date '2026-10-10', 1, 'Hour', 70, 70, 'draft', v_mgr)
  returning id into k5;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{}', true);
  update public.aged_care_claims set total = 999, participant_contribution = 0, subsidy_amount = 999 where id = k5;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.aged_care_claims set status = 'validated' where id = k5;
  select * into r from public.aged_care_claims where id = k5;
  if r.status is distinct from 'validated' or r.total is distinct from 70.00 or r.participant_contribution is distinct from 12.25
     or r.subsidy_amount is distinct from 57.75 then
    fails := fails || coalesce(format('[S8 validating re-prices a draft: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:346 failure (message had a NULL part)]');
  end if;
  -- S16: a validated claim taken back to draft is priced again (an owner-run write had changed its figures).
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{}', true);
  update public.aged_care_claims set total = 999, participant_contribution = 0 where id = k5;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.aged_care_claims set status = 'draft' where id = k5;
  select * into r from public.aged_care_claims where id = k5;
  if r.status is distinct from 'draft' or r.total is distinct from 70.00 or r.participant_contribution is distinct from 12.25 then
    fails := fails || coalesce(format('[S16 validated back to draft is re-priced: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:357 failure (message had a NULL part)]');
  end if;
  -- S6: validating a priced draft works; exporting it without a batch is refused; the export function exports it.
  update public.aged_care_claims set status = 'validated' where id = k1;
  begin
    update public.aged_care_claims set status = 'exported' where id = k1;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_not_exported' in v_err) = 0 then
    fails := fails || coalesce(format('[S6 exported without an export batch: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:367 failure (message had a NULL part)]');
  end if;
  -- S15: exported directly, with a batch of the caller's own, is refused: only sah_export_validated_claims exports.
  begin
    update public.aged_care_claims set status = 'exported', claim_batch_id = gen_random_uuid() where id = k1;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_not_exported' in v_err) = 0 then
    fails := fails || coalesce(format('[S15 exported directly with its own batch: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:376 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_export_validated_claims(array[k1]);
  select * into r from public.aged_care_claims where id = k1;
  if q.outcome is distinct from 'exported' or r.status is distinct from 'exported' or r.claim_batch_id is null
     or r.payment_status is distinct from 'pending' then
    fails := fails || coalesce(format('[S6 the export function exports it: %s / %s] ', to_jsonb(q), to_jsonb(r)), '[sah_claims_server_regression.sql:382 failure (message had a NULL part)]');
  end if;
  -- S18: after that export, a direct export naming the same batch is still refused (the mark lasts only for the call).
  update public.aged_care_claims set status = 'validated' where id = k5;
  begin
    update public.aged_care_claims set status = 'exported', claim_batch_id = r.claim_batch_id where id = k5;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_not_exported' in v_err) = 0 then
    fails := fails || coalesce(format('[S18 exported directly in the export function''s batch: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:392 failure (message had a NULL part)]');
  end if;
  update public.aged_care_claims set status = 'draft' where id = k5;

  -- ---- L: locks ----------------------------------------------------------------------------------
  for q in select * from (values
      ('L1 an exported claim''s total', 'total'), ('L2 its quantity', 'quantity'), ('L3 its client', 'client'),
      ('L4 its export batch', 'batch'), ('L5 back to validated', 'back'), ('L7 back to draft', 'draft'),
      ('L9 its unit price', 'price'), ('L10 its subsidy', 'subsidy'),
      ('L11 its category', 'category'), ('L12 its service day', 'date')
    ) v(label, what) loop
    begin
      case q.what
        when 'total' then update public.aged_care_claims set total = 150 where id = k1;
        when 'quantity' then update public.aged_care_claims set quantity = 3 where id = k1;
        when 'client' then update public.aged_care_claims set client_id = c_n where id = k1;
        when 'batch' then update public.aged_care_claims set claim_batch_id = gen_random_uuid() where id = k1;
        when 'back' then update public.aged_care_claims set status = 'validated' where id = k1;
        when 'draft' then update public.aged_care_claims set status = 'draft' where id = k1;
        when 'price' then update public.aged_care_claims set unit_price = 80 where id = k1;
        when 'subsidy' then update public.aged_care_claims set subsidy_amount = 140 where id = k1;
        when 'category' then update public.aged_care_claims set service_category = 'clinical' where id = k1;
        else update public.aged_care_claims set service_date_from = date '2026-10-04' where id = k1;
      end case;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or (position('claim_locked' in v_err) = 0 and position('claim_status_move' in v_err) = 0) then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:420 failure (message had a NULL part)]');
    end if;
  end loop;
  -- L8: the submitted and reconciled times are the server's: an exported claim's are not set by the caller.
  update public.aged_care_claims set submitted_at = now() - interval '9 days', reconciled_at = now() - interval '9 days' where id = k1;
  select * into r from public.aged_care_claims where id = k1;
  if r.submitted_at is not null or r.reconciled_at is not null then
    fails := fails || coalesce(format('[L8 the caller sets an exported claim''s times: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:427 failure (message had a NULL part)]');
  end if;
  -- L6: a validated claim's contribution is fixed (the older claim, validated at its 120.00).
  update public.aged_care_claims set status = 'validated' where id = k_legacy;
  begin
    update public.aged_care_claims set participant_contribution = 0 where id = k_legacy;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_locked' in v_err) = 0 then
    fails := fails || coalesce(format('[L6 a validated claim''s contribution: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:437 failure (message had a NULL part)]');
  end if;
  -- S11: a blank or missing status keeps the claim's status.
  update public.aged_care_claims set status = '  ' where id = k_legacy;
  update public.aged_care_claims set status = null where id = k_legacy;
  select status into v_txt from public.aged_care_claims where id = k_legacy;
  if v_txt is distinct from 'validated' then
    fails := fails || coalesce(format('[S11 a blank status keeps the status: %s] ', v_txt), '[sah_claims_server_regression.sql:444 failure (message had a NULL part)]');
  end if;
  -- S12: the contribution rate changes after validation (to 20%): exporting the claim directly is refused; the export
  -- function returns it to draft, where it is priced again at 24.00. The rate is then put back.
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{}', true);
  update public.sah_contribution_rates set contribution_percent = 20 where tenant_id = v_t;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    update public.aged_care_claims set status = 'exported', claim_batch_id = gen_random_uuid() where id = k_legacy;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_not_exported' in v_err) = 0 then
    fails := fails || coalesce(format('[S12 a claim that no longer passes exported directly: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:459 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_export_validated_claims(array[k_legacy]);
  select * into r from public.aged_care_claims where id = k_legacy;
  if q.outcome is distinct from 'returned_to_draft' or r.status is distinct from 'draft' or r.participant_contribution is distinct from 24.00 then
    fails := fails || coalesce(format('[S12 the export function returns it to draft, priced again: %s / %s] ', to_jsonb(q), to_jsonb(r)), '[sah_claims_server_regression.sql:464 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{}', true);
  update public.sah_contribution_rates set contribution_percent = 17.5 where tenant_id = v_t;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  -- ---- M: payment details --------------------------------------------------------------------------
  for q in select * from (values
      ('M1 payment details on a draft', k3, 70::numeric, 'pending', 'claim_payment_early'),
      ('M2 more paid than the claim''s total', k1, 140.01, 'pending', 'claim_payment_amount'),
      ('M3 a negative amount paid', k1, -1::numeric, 'pending', 'claim_payment_amount'),
      ('M8 an exported claim whose payment status alone says paid', k1, null::numeric, 'paid', 'claim_payment_status'),
      ('M8 an exported claim whose payment status alone says rejected', k1, null::numeric, 'rejected', 'claim_payment_status')
    ) v(label, id, amt, pst, want) loop
    begin
      update public.aged_care_claims set payment_amount = q.amt, payment_status = q.pst where id = q.id;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:486 failure (message had a NULL part)]');
    end if;
  end loop;
  -- M4: exported -> submitted stamps the time; a submitted claim does not go back to draft; submitted -> paid needs the
  -- amount; with it, the payment status says paid and the reconciliation time is stamped.
  update public.aged_care_claims set status = 'submitted', submitted_at = null where id = k1;
  for q in select * from (values
      ('M4 a submitted claim back to draft', 'draft', null::numeric, 'claim_status_move'),
      ('M4 paid with no amount', 'paid', null::numeric, 'claim_payment_amount')
    ) v(label, st, amt, want) loop
    begin
      update public.aged_care_claims set status = q.st, payment_amount = q.amt where id = k1;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:502 failure (message had a NULL part)]');
    end if;
  end loop;
  update public.aged_care_claims set status = 'paid', payment_amount = 115.50 where id = k1;
  select * into r from public.aged_care_claims where id = k1;
  if r.status is distinct from 'paid' or r.payment_status is distinct from 'paid' or r.submitted_at is null
     or r.reconciled_at is null or r.payment_amount is distinct from 115.50 then
    fails := fails || coalesce(format('[M4 submitted then paid: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:509 failure (message had a NULL part)]');
  end if;
  -- M5, M7: a paid claim is final, and so are its payment details.
  for q in select * from (values
      ('M5 a paid claim back to draft', 'draft', 'claim_status_move'),
      ('M7 a paid claim''s amount changed', 'amount', 'claim_locked'),
      ('M7 a paid claim''s amount removed', 'no_amount', 'claim_locked')
    ) v(label, what, want) loop
    begin
      case q.what
        when 'draft' then update public.aged_care_claims set status = 'draft' where id = k1;
        when 'amount' then update public.aged_care_claims set payment_amount = 100 where id = k1;
        else update public.aged_care_claims set payment_amount = null where id = k1;
      end case;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:527 failure (message had a NULL part)]');
    end if;
  end loop;
  -- M6: a rejected claim says so in its payment status; its rejection is fixed; it does not go straight back to
  -- validated; back in draft it is priced again (the service record now says 1.5 hours: 105.00, 18.38).
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_date_from, service_date_to,
                                       quantity, unit, unit_price, total, status, created_by)
  values (v_t, c_p, 'SAHCS-4', v_sr[2], 'SAH-DA', date '2026-10-06', date '2026-10-06', 1, 'Hour', 70, 70, 'draft', v_mgr)
  returning id into k4;
  update public.aged_care_claims set status = 'validated' where id = k4;
  perform public.sah_export_validated_claims(array[k4]);
  update public.aged_care_claims set status = 'rejected', reject_code = 'R12' where id = k4;
  select * into r from public.aged_care_claims where id = k4;
  if r.status is distinct from 'rejected' or r.payment_status is distinct from 'rejected' or r.reconciled_at is null then
    fails := fails || coalesce(format('[M6 rejected: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:541 failure (message had a NULL part)]');
  end if;
  for q in select * from (values
      ('M9 a rejected claim''s reject code changed', 'code', 'claim_locked'),
      ('M6 a rejected claim straight to validated', 'validated', 'claim_status_move')
    ) v(label, what, want) loop
    begin
      case q.what
        when 'code' then update public.aged_care_claims set reject_code = 'R99' where id = k4;
        else update public.aged_care_claims set status = 'validated' where id = k4;
      end case;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:556 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{}', true);
  update public.service_records set hours = 1.5, total = 105 where id = v_sr[2];
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.aged_care_claims set status = 'draft' where id = k4;
  select * into r from public.aged_care_claims where id = k4;
  if r.status is distinct from 'draft' or r.total is distinct from 105.00 or r.participant_contribution is distinct from 18.38
     or r.payment_status is not null or r.reject_code is not null or r.reconciled_at is not null or r.submitted_at is not null then
    fails := fails || coalesce(format('[M6 a rejected claim corrected: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:568 failure (message had a NULL part)]');
  end if;
  select e.detail->'rejection'->>'reject_code' into v_txt from public.aged_care_claim_events e
   where e.claim_id = k4 and e.event_type = 'status' and e.from_status = 'rejected' and e.to_status = 'draft';
  if v_txt is distinct from 'R12' then
    fails := fails || coalesce(format('[M6 the status event keeps the rejection: %s] ', v_txt), '[sah_claims_server_regression.sql:573 failure (message had a NULL part)]');
  end if;
  -- D5: a draft that was exported before (rejected, taken back) is not deleted: it is cancelled if it is not claimed again.
  begin
    delete from public.aged_care_claims where id = k4;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_not_deletable' in v_err) = 0 then
    fails := fails || coalesce(format('[D5 a draft exported before is deleted: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:582 failure (message had a NULL part)]');
  end if;
  -- M10: claimed again, it is paid straight from exported.
  update public.aged_care_claims set status = 'validated' where id = k4;
  perform public.sah_export_validated_claims(array[k4]);
  update public.aged_care_claims set status = 'paid', payment_amount = 86.62 where id = k4;
  select * into r from public.aged_care_claims where id = k4;
  if r.status is distinct from 'paid' or r.payment_amount is distinct from 86.62 or r.submitted_at is not null or r.reconciled_at is null then
    fails := fails || coalesce(format('[M10 exported straight to paid: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:590 failure (message had a NULL part)]');
  end if;
  -- S10: a cancelled claim is final.
  update public.aged_care_claims set status = 'cancelled' where id = k3;
  begin
    update public.aged_care_claims set status = 'draft' where id = k3;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_status_move' in v_err) = 0 then
    fails := fails || coalesce(format('[S10 a cancelled claim back to draft: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:600 failure (message had a NULL part)]');
  end if;
  -- M11: the older claim (re-priced at 17.5% again) goes out, is submitted and rejected: a rejection with an amount paid
  -- is refused; a rejected claim can be cancelled.
  update public.aged_care_claims set notes = 'saved' where id = k_legacy;
  update public.aged_care_claims set status = 'validated' where id = k_legacy;
  perform public.sah_export_validated_claims(array[k_legacy]);
  update public.aged_care_claims set status = 'submitted' where id = k_legacy;
  begin
    update public.aged_care_claims set status = 'rejected', payment_amount = 120 where id = k_legacy;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_payment_amount' in v_err) = 0 then
    fails := fails || coalesce(format('[M11 rejected with an amount paid: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:614 failure (message had a NULL part)]');
  end if;
  update public.aged_care_claims set status = 'rejected', reject_code = 'R1' where id = k_legacy;
  update public.aged_care_claims set status = 'cancelled' where id = k_legacy;
  select * into r from public.aged_care_claims where id = k_legacy;
  if r.status is distinct from 'cancelled' or r.participant_contribution is distinct from 21.00 or r.reject_code is distinct from 'R1' then
    fails := fails || coalesce(format('[M11 submitted, rejected, cancelled: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:620 failure (message had a NULL part)]');
  end if;
  -- M12: payment details on a validated or a cancelled claim are refused.
  for q in select * from (values ('M12 payment details on a validated claim', k_fill), ('M12 payment details on a cancelled claim', k3)) v(label, id) loop
    begin
      update public.aged_care_claims set payment_amount = 1 where id = q.id;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('claim_payment_early' in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:630 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- R: the service record ---------------------------------------------------------------------------
  -- R1: the record is set back to draft after the claim was built: validating is refused.
  -- R2: the record's hours change after the claim was validated: the export function sends it back to draft, where it
  --     is priced again (2h: 140.00).
  -- N1: a record with "NaN" hours: validating is refused. R3: a record with no rate: saving it again is not a reprice.
  insert into public.aged_care_claims (tenant_id, client_id, service_record_id, service_code, status, created_by)
  values (v_t, c_p, v_sr[9], 'SAH-DA', 'draft', v_mgr) returning id into k9;
  insert into public.aged_care_claims (tenant_id, client_id, service_record_id, service_code, status, created_by)
  values (v_t, c_p, v_sr[10], 'SAH-DA', 'draft', v_mgr) returning id into k10;
  insert into public.aged_care_claims (tenant_id, client_id, service_record_id, service_code, status, created_by)
  values (v_t, c_p, v_sr[11], 'SAH-DA', 'draft', v_mgr) returning id into k11;
  insert into public.aged_care_claims (tenant_id, client_id, service_record_id, service_code, status, created_by)
  values (v_t, c_p, v_sr[12], 'SAH-DA', 'draft', v_mgr) returning id into k12;
  for v_n in 13..15 loop
    insert into public.aged_care_claims (tenant_id, client_id, service_record_id, service_code, status, created_by)
    values (v_t, c_p, v_sr[v_n], 'SAH-DA', 'draft', v_mgr) returning id into v_sh;
    if v_n = 13 then k13 := v_sh; elsif v_n = 14 then k14 := v_sh; else k15 := v_sh; end if;
  end loop;
  update public.aged_care_claims set status = 'validated' where id in (k10, k14, k15);
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '{}', true);
  update public.service_records set status = 'draft' where id in (v_sr[9], v_sr[15]);
  update public.service_records set hours = 2, total = 140 where id = v_sr[10];
  delete from public.service_records where id in (v_sr[13], v_sr[14]);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  for q in select * from (values ('R1 validating a claim whose record is no longer approved', k9, 'service_record_not_approved'),
                                 ('R4 validating a claim whose record is gone', k13, 'service_record_missing'),
                                 ('N1 validating a claim of "NaN" hours', k11, 'no_quantity')) v(label, id, want) loop
    begin
      update public.aged_care_claims set status = 'validated' where id = q.id;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('claim_not_valid' in v_err) = 0 or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:669 failure (message had a NULL part)]');
    end if;
  end loop;
  select * into q from public.sah_export_validated_claims(array[k10]);
  select * into r from public.aged_care_claims where id = k10;
  if q.outcome is distinct from 'returned_to_draft' or q.reason is distinct from 'service_record_changed'
     or r.status is distinct from 'draft' or r.total is distinct from 140.00 then
    fails := fails || coalesce(format('[R2 a claim whose record changed after validation: %s / %s] ', to_jsonb(q), to_jsonb(r)), '[sah_claims_server_regression.sql:676 failure (message had a NULL part)]');
  end if;
  -- R5/R6: a validated claim whose record is gone, or no longer approved, goes back to draft at export.
  for q in select * from (values ('R5 exporting a claim whose record is gone', k14, 'service_record_missing'),
                                 ('R6 exporting a claim whose record is no longer approved', k15, 'service_record_not_approved')) v(label, id, want) loop
    select x.outcome, x.reason into r from public.sah_export_validated_claims(array[q.id]) x;
    if r.outcome is distinct from 'returned_to_draft' or r.reason is distinct from q.want then
      fails := fails || coalesce(format('[%s: %s] ', q.label, to_jsonb(r)), '[sah_claims_server_regression.sql:683 failure (message had a NULL part)]');
    end if;
  end loop;
  j := public.sah_reprice_draft_claims(array[k12]);
  if (j->>'repriced')::int is distinct from 0 then
    fails := fails || coalesce(format('[R3 a claim with no rate counted as repriced: %s] ', j), '[sah_claims_server_regression.sql:688 failure (message had a NULL part)]');
  end if;

  -- ---- D: deletes ----------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  begin
    delete from public.aged_care_claims where id = k5;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('not authorised' in v_err) = 0 then
    fails := fails || coalesce(format('[D1 a support worker deletes a claim: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:699 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated')::text, true);
  begin
    delete from public.aged_care_claims where id = k5;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if not exists (select 1 from public.aged_care_claims where id = k5) then
    fails := fails || coalesce(format('[D4 another organisation''s manager deletes a draft: %s] ', coalesce(v_err, 'deleted')), '[sah_claims_server_regression.sql:709 failure (message had a NULL part)]');
  end if;
  begin
    delete from public.aged_care_claims where id = k1;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_not_deletable' in v_err) = 0 then
    fails := fails || coalesce(format('[D2 a manager deletes a paid claim: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:717 failure (message had a NULL part)]');
  end if;
  delete from public.aged_care_claims where id = k5;
  if exists (select 1 from public.aged_care_claims where id = k5) then
    fails := fails || coalesce('[D3 a manager deletes a draft] ', '[sah_claims_server_regression.sql:721 failure (message had a NULL part)]');
  end if;

  -- ---- E: the server's record of each move ----------------------------------------------------------
  select string_agg(coalesce(e.from_status, '-') || '>' || e.to_status, ',' order by coalesce(e.from_status, '-') || '>' || e.to_status) into v_txt
    from public.aged_care_claim_events e
   where e.claim_id = k1 and e.event_type = 'status' and e.detail->>'by' = 'server';
  if v_txt is distinct from '->draft,draft>validated,exported>submitted,submitted>paid,validated>exported' then
    fails := fails || coalesce(format('[E1 the server''s status events for claim 1: %s] ', v_txt), '[sah_claims_server_regression.sql:729 failure (message had a NULL part)]');
  end if;
  begin
    insert into public.aged_care_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, detail, created_by)
    values (v_t, k4, 'SAHCS-4', 'draft', 'paid', 'status', jsonb_build_object('by', 'server'), v_mgr);
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('row-level security' in v_err) = 0 then
    fails := fails || coalesce(format('[E2 a manager writes a server status event: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:738 failure (message had a NULL part)]');
  end if;

  -- ---- O: owner-run work, and C02's functions under the rules ------------------------------------------
  select * into r from public.aged_care_claims where id = k_owner;
  if r.status is distinct from 'exported' or r.total is distinct from 70::numeric then
    fails := fails || coalesce(format('[O1 an owner-run write is trusted: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:744 failure (message had a NULL part)]');
  end if;
  -- O2: sah_reprice_draft_claims on a validated claim already at the rules, missing its service type and rate: it
  -- stays validated and the two are filled in.
  begin
    update public.aged_care_claims set sah_service_type = 'personal_care', contribution_percent = 17.5 where id = k_fill;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_locked' in v_err) = 0 then
    fails := fails || coalesce(format('[F1 a validated claim''s missing service type filled in with another: %s] ', coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:754 failure (message had a NULL part)]');
  end if;
  -- F2: nor its missing rate with another; F3: an exported claim's missing service type is not filled in at all.
  for q in select * from (values ('F2 a validated claim''s missing rate filled in with another', 'pct'),
                                 ('F3 an exported claim''s missing service type and rate filled in, even with the quote''s', 'exported')) v(label, what) loop
    begin
      if q.what = 'pct' then
        update public.aged_care_claims set sah_service_type = 'domestic_assistance', contribution_percent = 99 where id = k_fill;
      else
        update public.aged_care_claims set sah_service_type = 'domestic_assistance', contribution_percent = 17.5 where id = k_owner;
      end if;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('claim_locked' in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_claims_server_regression.sql:769 failure (message had a NULL part)]');
    end if;
  end loop;
  j := public.sah_reprice_draft_claims(array[k_fill]);
  select * into r from public.aged_care_claims where id = k_fill;
  if (j->>'unchanged')::int is distinct from 1 or r.status is distinct from 'validated'
     or r.sah_service_type is distinct from 'domestic_assistance' or r.contribution_percent is distinct from 17.5 then
    fails := fails || coalesce(format('[O2 reprice fills in a validated claim''s service type and rate: %s / %s] ', j, to_jsonb(r)), '[sah_claims_server_regression.sql:776 failure (message had a NULL part)]');
  end if;
  -- S17: a validated claim can be cancelled.
  update public.aged_care_claims set status = 'cancelled' where id = k_fill;
  select status into v_txt from public.aged_care_claims where id = k_fill;
  if v_txt is distinct from 'cancelled' then
    fails := fails || coalesce(format('[S17 a validated claim cancelled: %s] ', v_txt), '[sah_claims_server_regression.sql:782 failure (message had a NULL part)]');
  end if;

  -- ---- C: foreign-key actions -----------------------------------------------------------------------
  -- C1/C2: a manager deletes Cleo. Her exported claim and her draft keep their figures and statuses and lose the client
  -- (the claim lock and the draft pricing do not apply to the foreign-key action).
  begin
    delete from public.clients where id = c_c;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is not null then
    fails := fails || coalesce(format('[C1 a manager deletes a client with an exported claim: %s] ', v_err), '[sah_claims_server_regression.sql:794 failure (message had a NULL part)]');
  end if;
  select * into r from public.aged_care_claims where id = kc_ex;
  if r.client_id is not null or r.status is distinct from 'exported' or r.total is distinct from 70::numeric then
    fails := fails || coalesce(format('[C1 the exported claim after its client is deleted: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:798 failure (message had a NULL part)]');
  end if;
  select * into r from public.aged_care_claims where id = kc_d;
  if r.client_id is not null or r.status is distinct from 'draft' or r.total is distinct from 70::numeric
     or r.participant_contribution is distinct from 12.25 then
    fails := fails || coalesce(format('[C2 the draft after its client is deleted: %s] ', to_jsonb(r)), '[sah_claims_server_regression.sql:803 failure (message had a NULL part)]');
  end if;
  -- C3: an organisation removed by a signed-in user's server call (as a SECURITY DEFINER function would: the owner's
  -- role, the user's identity) takes its claims with it, a paid one included.
  perform set_config('role', 'postgres', true);
  begin
    delete from public.tenants where id = v_t3;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is not null or exists (select 1 from public.aged_care_claims where tenant_id = v_t3) then
    fails := fails || coalesce(format('[C3 an organisation removed with its claims: %s] ', coalesce(v_err, 'claims left')), '[sah_claims_server_regression.sql:814 failure (message had a NULL part)]');
  end if;

  -- ---- A: internal -------------------------------------------------------------------------------------
  for v_txt in select unnest(array['public.tg_aged_care_claim_server()', 'public.tg_aged_care_claim_status_event()',
                                   'public.tg_aged_care_claim_delete_guard()']) loop
    if has_function_privilege('authenticated', v_txt, 'execute') or has_function_privilege('anon', v_txt, 'execute') then
      fails := fails || coalesce(format('[A1 %s is callable by clients] ', v_txt), '[sah_claims_server_regression.sql:821 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('role', 'postgres', true);

  if fails is distinct from '' then
    raise exception 'SAH CLAIMS SERVER REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sah claims server regression: all checks passed';
end $$;
reset role;

rollback;
