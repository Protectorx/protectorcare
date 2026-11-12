-- Probe: what the prototype invariant layer allows / refuses for a SERVER-SIDE writer (role postgres with a
-- company_admin JWT, i.e. what a SECURITY DEFINER RPC body would hit), then what a direct PostgREST write
-- hits once the revoke is in. Run via run_probe.sh with proto_invariants.sql (or '-' for the baseline).
-- One transaction; the final ROLLBACK undoes everything (fixture, proto DDL, attempts).
\set ON_ERROR_STOP on
begin;
\i :fx
set client_min_messages = notice;

create or replace function pg_temp.try(_label text, _sql text, _keep boolean) returns void language plpgsql as $$
begin
  begin
    execute _sql;
    if not _keep then raise exception using errcode = 'P0U01', message = 'undo'; end if;
    raise notice '% => ALLOWED (kept)', _label;
  exception when sqlstate 'P0U01' then
    raise notice '% => ALLOWED (undone)', _label;
  when others then
    raise notice '% => REFUSED % %', _label, sqlstate, left(sqlerrm, 150);
  end;
end $$;

do $$
declare t1 uuid; t2 uuid; c1 uuid; c2 uuid; inv1 uuid; inv2 uuid; sh1 uuid; sh2 uuid; a1 uuid;
        itm text; v_cap numeric; d uuid; e uuid; s uuid; x uuid; inv_live uuid; cp uuid; fp uuid; f uuid;
        canc_sh uuid; n int;
begin
  select v into t1 from _ids where k='t1'; select v into t2 from _ids where k='t2';
  select v into c1 from _ids where k='c1'; select v into c2 from _ids where k='c2';
  select v into inv1 from _ids where k='inv1'; select v into inv2 from _ids where k='inv2';
  select v into sh1 from _ids where k='sh1'; select v into sh2 from _ids where k='sh2';
  select v into a1 from _ids where k='a1';
  select item, cap into itm, v_cap from _item;
  perform set_config('request.jwt.claims', json_build_object('sub', a1, 'role', 'authenticated')::text, true);
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (t1, 'warn')
    on conflict (tenant_id) do update set price_cap_mode = 'warn', require_attendance = false;

  -- fixtures: d = pristine draft, e = exported draft, s = submitted (via export then submit)
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status)
  values (t1, c1, itm, 1, v_cap, v_cap, current_date - 3, 'draft') returning id into d;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date,
                                  supports_delivered_from, supports_delivered_to, status)
  values (t1, c1, itm, 2, v_cap, 2 * v_cap, current_date - 3, current_date - 3, current_date - 3, 'draft') returning id into e;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date,
                                  supports_delivered_from, supports_delivered_to, status)
  values (t1, c1, itm, 1, v_cap, v_cap, current_date - 4, current_date - 4, current_date - 4, 'draft') returning id into s;
  raise notice 'fixture drafts d=% e=% s=%', d, e, s;

  -- ===================== legitimate transitions =====================
  perform pg_temp.try('L1 insert draft (A1/A4/A5/A6/B2/B3/B4 shape)', format(
    $q$insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date,
        supports_delivered_from, supports_delivered_to, hours, gst_code, status, notes)
        values (%L, %L, %L, 1.5, 10, 15, current_date - 2, current_date - 2, current_date - 2, 1.5, 'P2', 'draft', 'L1')$q$,
    t1, c1, itm), false);
  perform pg_temp.try('L2 edit a pristine draft (B3 shape: item/qty/price/total/hours/notes)', format(
    $q$update public.ndis_claims set quantity = 3, unit_price = %s, total = round(3 * %s, 2), hours = 3,
        notes = 'edited', updated_at = now() where id = %L$q$, v_cap, v_cap, d), false);
  perform pg_temp.try('L3 export stamp draft->exported (A2 shape, dates normalised, cleartext ndis_number)', format(
    $q$update public.ndis_claims set claim_reference = 'CLM-' || upper(left(id::text, 8)), registration_number = '4050000000',
        ndis_number = '430000001', supports_delivered_from = coalesce(supports_delivered_from, claim_date),
        supports_delivered_to = coalesce(supports_delivered_to, claim_date), gst_code = 'P2', abn = '12345678901',
        payment_status = 'pending' where id = %L$q$, e), true);
  perform pg_temp.try('L3b export stamp of s', format(
    $q$update public.ndis_claims set claim_reference = 'CLM-' || upper(left(id::text, 8)), payment_status = 'pending' where id = %L$q$, s), true);
  perform pg_temp.try('L4 re-export exported->exported (same reference, identity re-stamped)', format(
    $q$update public.ndis_claims set claim_reference = 'CLM-' || upper(left(id::text, 8)), registration_number = '4050000000',
        ndis_number = '430000001', supports_delivered_from = supports_delivered_from, gst_code = 'P2', abn = '12345678901',
        payment_status = 'pending' where id = %L$q$, e), false);
  perform pg_temp.try('L5 B1 submit after export: link invoice then status submitted', format(
    $q$update public.ndis_claims set invoice_id = %L, updated_at = now() where id = %L;
       update public.ndis_claims set status = 'submitted', submitted_at = now(), updated_at = now() where id = %L$q$, inv1, s, s), true);
  perform pg_temp.try('L6 outcome paid on submitted', format(
    $q$update public.ndis_claims set payment_status = 'paid', payment_amount = %s, reconciled_at = now(), status = 'paid'
       where id = %L$q$, v_cap, s), false);
  perform pg_temp.try('L7 outcome partial on exported, then paid', format(
    $q$update public.ndis_claims set payment_status = 'partial', payment_amount = 1, reconciled_at = now() where id = %L;
       update public.ndis_claims set payment_status = 'paid', payment_amount = %s, reconciled_at = now(), status = 'paid' where id = %L$q$,
    e, 2 * v_cap, e), false);
  perform pg_temp.try('L8 outcome rejected on exported (webhook trigger path)', format(
    $q$update public.ndis_claims set payment_status = 'rejected', reject_code = 'R1', reject_reason = 'r', reject_cause = 'c',
       reject_group_key = 'g', reconciled_at = now(), status = 'rejected' where id = %L$q$, e), false);
  perform pg_temp.try('L9 delete a pristine draft (B3 shape)', format($q$delete from public.ndis_claims where id = %L$q$, d), false);

  -- CANC claim tied to a cancelled (unattended) shift with require_attendance on
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (t1, c1, current_date - 1, '09:00', '11:00', 'cancelled') returning id into canc_sh;
  update public.claim_gate_config set require_attendance = true where tenant_id = t1;
  perform pg_temp.try('L10 CANC draft on a cancelled shift, require_attendance on (A4 shape)', format(
    $q$insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date,
        supports_delivered_from, supports_delivered_to, hours, gst_code, status, claim_type, cancellation_reason, shift_id)
        values (%L, %L, %L, 2, 10, 20, current_date - 1, current_date - 1, current_date - 1, 2, 'P2', 'draft', 'CANC', 'NSDH', %L)$q$,
    t1, c1, itm, canc_sh), false);
  update public.claim_gate_config set require_attendance = false where tenant_id = t1;

  -- funding period deleted -> ON DELETE SET NULL reaches the claim
  insert into public.care_plans (tenant_id, client_id, plan_start_date, plan_end_date)
  values (t1, c1, current_date - 30, current_date + 300) returning id into cp;
  insert into public.funding_periods (tenant_id, care_plan_id, sequence, period_start, period_end)
  values (t1, cp, 1, current_date - 30, current_date + 60) returning id into fp;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date,
                                  supports_delivered_from, supports_delivered_to, status)
  values (t1, c1, itm, 1, 10, 10, current_date - 2, current_date - 2, current_date - 2, 'draft') returning id into f;
  raise notice 'L11 funding period stamped on insert: %', (select funding_period_id = fp from public.ndis_claims where id = f);
  perform pg_temp.try('L11 delete the funding period (FK SET NULL updates the claim)', format(
    $q$delete from public.funding_periods where id = %L$q$, fp), false);

  -- B4 shape: umbrella claim whose shift belongs to the subcontractor tenant, mapped by subcontractor_shift_claims
  insert into public.subcontractor_shift_claims (tenant_id, participant_id, entity_id, provider_id, shift_id, mirror_client_id, subcontractor_tenant_id)
  values (t1, c1, gen_random_uuid(), gen_random_uuid(), sh2, c2, t2);
  perform pg_temp.try('L12 B4 shape: umbrella draft on a mapped subcontractor shift + umbrella invoice', format(
    $q$insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status,
        invoice_id, shift_id, notes, engagement_classification_id)
        values (%L, %L, %L, 3, 33.33, 100, current_date - 3, 'draft', %L, %L, 'Auto-drafted from authorised subcontractor claim x', null)$q$,
    t1, c1, itm, inv1, sh2), false);

  -- ===================== attacks (server-side writer) =====================
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date,
                                  supports_delivered_from, supports_delivered_to, status)
  values (t1, c1, itm, 1, v_cap, v_cap, current_date - 3, current_date - 3, current_date - 3, 'draft') returning id into x;
  update public.ndis_claims set claim_reference = 'CLM-X-' || left(md5(random()::text), 6), payment_status = 'pending' where id = e and false; -- no-op
  -- e is exported (kept from L3), s is submitted (kept from L5)

  perform pg_temp.try('G1 insert already paid with evidence (F1/D2)', format(
    $q$insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status,
        claim_reference, submitted_at, payment_status, payment_amount) values (%L, %L, %L, 1, 10, 10, current_date, 'paid',
        'PC-FAKE-1', now(), 'paid', 999999)$q$, t1, c1, itm), false);
  perform pg_temp.try('G2 status banana (D3)', format($q$update public.ndis_claims set status = 'banana' where id = %L$q$, x), false);
  perform pg_temp.try('G3 draft -> paid shortcut (D4)', format(
    $q$update public.ndis_claims set status = 'paid', payment_status = 'paid', claim_reference = 'F', payment_amount = 1 where id = %L$q$, x), false);
  perform pg_temp.try('G4 exported claim total -> 999999 (F2 after lodgement)', format(
    $q$update public.ndis_claims set total = 999999 where id = %L$q$, e), false);
  perform pg_temp.try('G4b exported claim quantity -> 9999 (F2)', format(
    $q$update public.ndis_claims set quantity = 9999 where id = %L$q$, e), false);
  perform pg_temp.try('G4c pristine draft total -> 999999 (D5; guard allows drafts to be edited)', format(
    $q$update public.ndis_claims set total = 999999 where id = %L$q$, x), false);
  perform pg_temp.try('G5 insert negative total (F2)', format(
    $q$insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status)
       values (%L, %L, %L, 1, 10, -42, current_date, 'draft')$q$, t1, c1, itm), false);
  perform pg_temp.try('G6 back-date a draft 1825 days (F3/D7)', format(
    $q$update public.ndis_claims set supports_delivered_from = current_date - 1825, supports_delivered_to = current_date - 1825,
       claim_date = current_date - 1825 where id = %L$q$, x), false);
  perform pg_temp.try('G6b re-date a draft inside the window (typo fix)', format(
    $q$update public.ndis_claims set supports_delivered_from = current_date - 5, supports_delivered_to = current_date - 5 where id = %L$q$, x), false);
  perform pg_temp.try('G7 submitted -> draft with evidence nulled (F4/D10)', format(
    $q$update public.ndis_claims set status = 'draft', submitted_at = null, claim_reference = null, payment_status = null where id = %L$q$, s), false);
  perform pg_temp.try('G8 delete a submitted claim (control: retention trigger)', format(
    $q$delete from public.ndis_claims where id = %L$q$, s), false);
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date,
                                  supports_delivered_from, supports_delivered_to, status)
  values (t1, c1, itm, 1, 5 * v_cap, 5 * v_cap, current_date - 3, current_date - 3, current_date - 3, 'draft') returning id into f;
  raise notice 'G9 setup warn-mode over-cap draft: price_cap_verified=% evidence_note set=%',
    (select price_cap_verified from public.ndis_claims where id = f), (select evidence_note is not null from public.ndis_claims where id = f);
  perform pg_temp.try('G9 flip price_cap_verified true + clear evidence_note on the over-cap draft (F8/D6)', format(
    $q$update public.ndis_claims set price_cap_verified = true, evidence_note = null where id = %L$q$, f), false);
  perform pg_temp.try('G9b set authorised_by/participant_approved on a lodged claim (F8)', format(
    $q$update public.ndis_claims set authorised_by = 'forged', participant_approved = 'yes' where id = %L$q$, s), false);
  perform pg_temp.try('G10 repoint client_id to T2 participant (F6)', format(
    $q$update public.ndis_claims set client_id = %L where id = %L$q$, c2, x), false);
  perform pg_temp.try('G11 repoint invoice_id to T2 invoice (F6)', format(
    $q$update public.ndis_claims set invoice_id = %L where id = %L$q$, inv2, x), false);
  insert into public.invoices (tenant_id, invoice_number, status) values (t1, 'INV-T1-LIVE-' || left(md5(random()::text), 6), 'draft')
    returning id into inv_live;
  update public.ndis_claims set invoice_id = inv_live where id = x;   -- legit first link (allowed path)
  perform pg_temp.try('G12 move invoice_id off a LIVE invoice to another (D8)', format(
    $q$update public.ndis_claims set invoice_id = %L where id = %L$q$, inv1, x), false);
  perform pg_temp.try('G13 clear invoice_id (T2 double-invoicing precursor)', format(
    $q$update public.ndis_claims set invoice_id = null where id = %L$q$, x), false);
  perform pg_temp.try('G14 attach shift_id after insert (F7)', format(
    $q$update public.ndis_claims set shift_id = %L where id = %L$q$, sh1, x), false);
  perform pg_temp.try('G15 insert with another tenant''s shift (F6 shift, no subcontract mapping)', format(
    $q$insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, shift_id)
       values (%L, %L, %L, 1, 10, 10, current_date, 'draft', %L)$q$, t1, c1, itm, sh2), false);
  perform pg_temp.try('G16 write ndis_number_enc garbage (F9)', format(
    $q$update public.ndis_claims set ndis_number_enc = '\x00ff'::bytea where id = %L$q$, x), false);
  perform pg_temp.try('G17 forge ndis_number_mask (F9)', format(
    $q$update public.ndis_claims set ndis_number_mask = '***999999' where id = %L$q$, x), false);
  perform pg_temp.try('G18 draft -> rejected with forged reasons (F10)', format(
    $q$update public.ndis_claims set status = 'rejected', payment_status = 'rejected', claim_reference = 'F10',
       reject_reason = 'forged' where id = %L$q$, x), false);
  perform pg_temp.try('G19 forge proda_response (F1)', format(
    $q$update public.ndis_claims set proda_response = '{"outcome":"ACCEPTED"}' where id = %L$q$, s), false);
  perform pg_temp.try('G20 B2-style relink of an EXPORTED draft (map 6.1)', format(
    $q$update public.ndis_claims set invoice_id = %L, quantity = 2, unit_price = 75, total = 150 where id = %L$q$, inv_live, e), false);
  perform pg_temp.try('G21 change claim_reference after export', format(
    $q$update public.ndis_claims set claim_reference = 'OTHER' where id = %L$q$, e), false);
  update public.ndis_claims set payment_status = 'paid', payment_amount = v_cap, reconciled_at = now(), status = 'paid' where id = s;
  perform pg_temp.try('G22 change payment_amount on a PAID claim', format(
    $q$update public.ndis_claims set payment_amount = 1000000 where id = %L$q$, s), false);
  perform pg_temp.try('G23 paid -> rejected', format(
    $q$update public.ndis_claims set status = 'rejected', payment_status = 'rejected' where id = %L$q$, s), false);
  update public.tenant_registrations set status = 'unregistered' where tenant_id = t1 and program = 'ndis';
  perform pg_temp.try('G24 export a draft after registration lapsed (6.4)', format(
    $q$update public.ndis_claims set claim_reference = 'LAPSED-1', payment_status = 'pending' where id = %L$q$, x), false);
  perform pg_temp.try('G24b submit a draft after registration lapsed (6.4, B1 path)', format(
    $q$update public.ndis_claims set status = 'submitted', submitted_at = now() where id = %L$q$, x), false);
  update public.tenant_registrations set status = 'registered' where tenant_id = t1 and program = 'ndis';

  select count(*) into n from public.audit_logs
   where entity_type = 'ndis_claims' and tenant_id = t1 and action in ('created', 'updated', 'deleted') and user_id = a1;
  raise notice 'AUDIT row-audit entries for T1 claims carrying the acting user: %', n;
  select count(*) into n from public.audit_logs
   where entity_type = 'ndis_claims' and tenant_id = t1 and action in ('created', 'updated', 'deleted') and user_id is null;
  raise notice 'AUDIT row-audit entries for T1 claims with no user: %', n;
  perform set_config('t10.x', x::text, true);
end $$;

-- adjacent: can a non-staff tenant member write ndis_claim_events?
do $$
declare t1 uuid; emp uuid := gen_random_uuid();
begin
  select v into t1 from _ids where k='t1';
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (emp,'fx-e-'||substr(md5(random()::text),1,8)||'@example.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (emp,t1,'FX Worker') on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (emp,'employee') on conflict do nothing;
  perform set_config('t10.emp', emp::text, true);
end $$;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('t10.emp'), 'role', 'authenticated')::text, true);
set local role authenticated;
do $$
declare t1 uuid;
begin
  select v into t1 from _ids where k='t1';
  perform pg_temp.try('X1 employee inserts an ndis_claim_events row', format(
    $q$insert into public.ndis_claim_events (tenant_id, claim_id, to_status, event_type, detail) values (%L, null, 'paid', 'payment_outcome', '{"forged":true}')$q$, t1), false);
end $$;
reset role;

-- ===================== direct PostgREST write (role authenticated) =====================
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; x uuid := current_setting('t10.x')::uuid;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1'; select item into itm from _item;
  perform pg_temp.try('R1 authenticated INSERT draft', format(
    $q$insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status)
       values (%L, %L, %L, 1, 10, 10, current_date, 'draft')$q$, t1, c1, itm), false);
  perform pg_temp.try('R2 authenticated UPDATE notes', format($q$update public.ndis_claims set notes = 'x' where id = %L$q$, x), false);
  perform pg_temp.try('R3 authenticated DELETE', format($q$delete from public.ndis_claims where id = %L$q$, x), false);
  perform pg_temp.try('R4 authenticated SELECT', format($q$select 1 from public.ndis_claims where id = %L$q$, x), false);
end $$;
reset role;
rollback;
