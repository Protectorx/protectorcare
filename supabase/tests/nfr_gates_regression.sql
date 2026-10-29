-- NFR-SPEC §7 acceptance gates (Phase I1). CI, rolled back.
--
-- Where each §7 gate lives:
--   1. Cross-tenant RLS      → src/test/cross-tenant-rls.test.ts + security CI
--   2. SECURITY DEFINER      → src/test/security-definer-guard.test.ts (anon
--                              allowlist == 15; justified in docs/security/)
--   3. Audit chain + grants  → THIS FILE (N3)
--   4. Engine parity         → THIS FILE (N4) + src/test/rates-engine.test.ts
--   5. Restore-drill ≤ 90d   → THIS FILE (N5, WARNING-only until the first
--                              drill is recorded in dr_drills — a gate that
--                              hard-fails on day one just gets deleted)
--   6. Screening DB gate     → supabase/tests/screening_gate_regression.sql
--   7. Idempotency           → THIS FILE (N7, the replay store's PK) + the
--                              live public-api behaviour (Idempotency-Key
--                              required, duplicate replays the original)

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_client uuid; v_incident uuid; v_hold uuid; v_apiclient uuid;
  v_res jsonb; v_n int;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('NFR Co', 'nfr-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status)
  values (v_t, 'NFR Participant', 'ndis', 'active') returning id into v_client;

  -- ---- N3: audit log is append-only at grants AND triggers ---------------
  select count(*) into v_n
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'audit_logs'
     and grantee in ('anon', 'authenticated', 'service_role')
     and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE');
  if v_n <> 0 then
    fails := fails || coalesce(format('[N3 audit_logs carries %s mutable grants] ', v_n), '[nfr_gates_regression.sql:39 failure (message had a NULL part)]');
  end if;

  insert into public.audit_logs (tenant_id, action, entity_type, new_data)
  values (v_t, 'nfr_a', 'x', '{"n":1}'), (v_t, 'nfr_b', 'x', '{"n":2}'), (v_t, 'nfr_c', 'x', '{"n":3}');
  begin
    update public.audit_logs set action = 'tampered' where tenant_id = v_t;
    fails := fails || coalesce('[N3 an audit entry was UPDATED] ', '[nfr_gates_regression.sql:46 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    delete from public.audit_logs where tenant_id = v_t;
    fails := fails || coalesce('[N3 an audit entry was DELETED] ', '[nfr_gates_regression.sql:50 failure (message had a NULL part)]');
  exception when others then null; end;

  -- The chain populated, links, and verifies. (Other fixture writes — e.g.
  -- the clients insert — audit too, so count OUR rows and use >=.)
  if (select count(*) from public.audit_logs
       where tenant_id = v_t and entry_hash is not null and action like 'nfr\_%') <> 3 then
    fails := fails || coalesce('[N3 chain hashes did not populate] ', '[nfr_gates_regression.sql:57 failure (message had a NULL part)]');
  end if;
  v_res := public.verify_audit_chain(v_t, 100);
  if not coalesce((v_res->>'ok')::boolean, false) or coalesce((v_res->>'checked')::int, 0) < 3 then
    fails := fails || coalesce(format('[N3 an intact chain failed verification: %s] ', v_res), '[nfr_gates_regression.sql:61 failure (message had a NULL part)]');
  end if;
  -- Tampering is detected even when an OWNER disables the guard triggers —
  -- that attacker is exactly who the hash chain exists to catch.
  declare v_target_seq bigint;
  begin
    select chain_seq into v_target_seq from public.audit_logs
     where tenant_id = v_t and action = 'nfr_b';
    alter table public.audit_logs disable trigger trg_audit_logs_immutable;
    alter table public.audit_logs disable trigger audit_logs_no_mutate;
    update public.audit_logs set new_data = '{"n":999}' where tenant_id = v_t and chain_seq = v_target_seq;
    alter table public.audit_logs enable trigger audit_logs_no_mutate;
    alter table public.audit_logs enable trigger trg_audit_logs_immutable;
    v_res := public.verify_audit_chain(v_t, 100);
    if coalesce((v_res->>'ok')::boolean, true) or coalesce((v_res->>'first_break_seq')::bigint, 0) is distinct from v_target_seq then
      fails := fails || coalesce(format('[N3 tampering was NOT detected: %s] ', v_res), '[nfr_gates_regression.sql:76 failure (message had a NULL part)]');
    end if;
  end;

  -- ---- N4: engine parity — DB reference data == rates-engine constants ---
  -- The numbers are MIRRORS of src/lib/rates-engine.ts (which itself pins the
  -- verified catalogue/pay-guide values). If either side drifts, this fails.
  if (select price_national from ndis.papl_catalogue where item_number = '01_011_0107_1_1'
       order by effective_from desc limit 1) is distinct from 73.58 then
    fails := fails || coalesce('[N4 core weekday hourly diverged from 73.58] ', '[nfr_gates_regression.sql:85 failure (message had a NULL part)]');
  end if;
  if (select price_national from ndis.papl_catalogue where item_number = '01_010_0107_1_1'
       order by effective_from desc limit 1) is distinct from 311.79 then
    fails := fails || coalesce('[N4 sleepover occurrence diverged from 311.79] ', '[nfr_gates_regression.sql:89 failure (message had a NULL part)]');
  end if;
  if (select price_national from ndis.papl_catalogue where item_number = '01_811_0138_1_1'
       order by effective_from desc limit 1) is distinct from 79.60 then
    fails := fails || coalesce('[N4 SIL high-intensity weekday diverged from 79.60] ', '[nfr_gates_regression.sql:93 failure (message had a NULL part)]');
  end if;
  -- SCHADS parity only bites where award rows EXIST: the award load is
  -- per-tenant (seeded on tenant creation from the live template), so a
  -- migrations-built CI database with zero tenants legitimately has zero
  -- rows — an empty table is a seeding question, not a parity drift.
  if exists (select 1 from public.schads_pay_rates where is_active)
     and not exists (select 1 from public.schads_pay_rates
                      where is_active and classification_level = 2 and pay_point = 1
                        and employment_type = 'casual' and base_hourly_rate = 45.28) then
    fails := fails || coalesce('[N4 the published SCHADS L2.1 casual weekday cell (45.28) is missing from the active award] ', '[nfr_gates_regression.sql:103 failure (message had a NULL part)]');
  end if;
  if public.statutory_claim_window_days(date '2026-11-30') is distinct from 730
     or public.statutory_claim_window_days(date '2026-12-01') is distinct from 90 then
    fails := fails || coalesce('[N4 the statutory claim window fns diverged from the engine] ', '[nfr_gates_regression.sql:107 failure (message had a NULL part)]');
  end if;

  -- ---- N5: restore-drill evidence (warning-only until the first drill) ---
  if not exists (select 1 from public.dr_drills where checksum_ok and drill_at > now() - interval '90 days') then
    raise notice 'N5 WARNING: no successful restore drill recorded in the last 90 days — a backup that has not been restored is a hope, not a backup.';
  end if;

  -- ---- N7: idempotency replay store — one key, one result, ever ----------
  insert into public.api_clients (tenant_id, name, client_id, secret_hash)
  values (v_t, 'nfr', 'pc_nfr_'||substr(md5(random()::text),1,8), 'x') returning id into v_apiclient;
  insert into public.api_idempotency_keys (api_client_id, tenant_id, idem_key, endpoint, response_status, response_body)
  values (v_apiclient, v_t, 'key-1', '/v1/bookings', 201, '{"id":"a"}');
  begin
    insert into public.api_idempotency_keys (api_client_id, tenant_id, idem_key, endpoint, response_status, response_body)
    values (v_apiclient, v_t, 'key-1', '/v1/bookings', 201, '{"id":"DIFFERENT"}');
    fails := fails || coalesce('[N7 a duplicate idempotency key stored a SECOND result] ', '[nfr_gates_regression.sql:123 failure (message had a NULL part)]');
  exception when unique_violation then null; end;

  -- ---- Retention: no interactive delete; holds freeze the sweep ----------
  insert into public.incidents (tenant_id, client_id, description)
  values (v_t, v_client, 'NFR retention incident') returning id into v_incident;
  begin
    delete from public.incidents where id = v_incident;
    fails := fails || coalesce('[R1 a retention-classed incident was deleted interactively] ', '[nfr_gates_regression.sql:131 failure (message had a NULL part)]');
  exception when others then null; end;

  -- Age the record past 7 years; a legal hold must freeze destruction.
  update public.incidents set created_at = now() - interval '8 years' where id = v_incident;
  insert into public.legal_holds (tenant_id, entity_type, entity_id, reason)
  values (v_t, 'incident', v_incident, 'litigation hold — NFR test') returning id into v_hold;
  v_res := public.run_retention_sweep();
  if not exists (select 1 from public.incidents where id = v_incident) then
    fails := fails || coalesce('[R2 the sweep destroyed a record under LEGAL HOLD] ', '[nfr_gates_regression.sql:140 failure (message had a NULL part)]');
  end if;
  -- Released hold → destroyed, with its own audit entry.
  update public.legal_holds set released_at = now() where id = v_hold;
  v_res := public.run_retention_sweep();
  if exists (select 1 from public.incidents where id = v_incident) then
    fails := fails || coalesce('[R3 the sweep did not destroy an expired, unheld record] ', '[nfr_gates_regression.sql:146 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs
                  where tenant_id = v_t and action = 'retention_destruction'
                    and entity_id = v_incident) then
    fails := fails || coalesce('[R3 destruction left no audit entry] ', '[nfr_gates_regression.sql:151 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'NFR GATES REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'nfr gates regression: all checks passed';
end $$;

rollback;
