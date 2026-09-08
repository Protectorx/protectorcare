-- Ops inbox (Phase F1). CI, rolled back.
--
-- The invariants: emitters are idempotent (one OPEN card per tenant+type+
-- source); cause-level resolution clears a group atomically; the HARD FLOOR
-- refuses bulk resolution when statutory items are in the group; policy rules
-- version on every change so auto-approvals stay traceable; the sweep runs.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_staff uuid;
  v_e1 uuid; v_e2 uuid; v_e3 uuid; v_stat uuid;
  v_res jsonb;
  v_ver int;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Ops Co', 'ops-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  v_staff := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_staff, 'ops-'||substr(md5(random()::text),1,8)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_staff, v_t, 'Ops Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_staff, 'company_admin') on conflict do nothing;

  -- ---- F1a: idempotent emit — same source refreshes, never duplicates ----
  v_e1 := public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'first cause',
                                    'ndis_claims', 'claim-1', '[]'::jsonb,
                                    '{"net": -100}'::jsonb, null, 'grp-A');
  v_e2 := public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'refreshed cause',
                                    'ndis_claims', 'claim-1', '[]'::jsonb,
                                    '{"net": -150}'::jsonb, null, 'grp-A');
  if v_e1 is distinct from v_e2 then
    fails := fails || '[F1a re-emitting the same source must refresh, not duplicate] ';
  end if;
  if (select count(*) from public.ops_exceptions
       where tenant_id = v_t and source_id = 'claim-1' and status = 'open') <> 1 then
    fails := fails || '[F1a duplicate open exceptions for one source] ';
  end if;
  if (select cause from public.ops_exceptions where id = v_e1) <> 'refreshed cause' then
    fails := fails || '[F1a the re-emit did not refresh the cause] ';
  end if;

  -- ---- F1b: cause-level group resolution is atomic -----------------------
  v_e3 := public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'second in group',
                                    'ndis_claims', 'claim-2', '[]'::jsonb,
                                    '{"net": -50}'::jsonb, null, 'grp-A');
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  v_res := public.resolve_ops_exception_group('grp-A', 'resubmit', 'repriced and resubmitted');
  perform set_config('request.jwt.claims', null, true);
  if (v_res->>'resolved')::int <> 2 then
    fails := fails || format('[F1b expected the whole group (2) resolved, got %s] ', v_res->>'resolved');
  end if;
  if exists (select 1 from public.ops_exceptions
              where tenant_id = v_t and group_key = 'grp-A' and status = 'open') then
    fails := fails || '[F1b group members left open] ';
  end if;

  -- ---- F1c: THE HARD FLOOR — statutory never resolves in bulk ------------
  v_stat := public.emit_ops_exception(v_t, 'screening_block', 'statutory', 'worker suspended',
                                      'screening_records', 'sr-1', '[]'::jsonb,
                                      '{}'::jsonb, now() + interval '1 day', 'grp-B');
  perform public.emit_ops_exception(v_t, 'claim_rejection', 'money', 'money item sharing the key',
                                    'ndis_claims', 'claim-3', '[]'::jsonb,
                                    '{"net": -10}'::jsonb, null, 'grp-B');
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  begin
    v_res := public.resolve_ops_exception_group('grp-B', 'resubmit', null);
    fails := fails || '[F1c a group containing a STATUTORY item resolved in bulk] ';
  exception when others then null; end;
  -- The statutory item still resolves INDIVIDUALLY (a human commit).
  v_res := public.resolve_ops_exception(v_stat, 'stage_reassignment', 'reassigned the roster');
  if (v_res->>'resolved')::int <> 1 then
    fails := fails || '[F1c individual statutory resolution must work] ';
  end if;
  perform set_config('request.jwt.claims', null, true);

  -- ---- F1d: policy rules version on every change -------------------------
  insert into public.ops_policy_rules (tenant_id, rule_id, enabled, params)
  values (v_t, 'TS-01', true, '{"tolerance_minutes": 15}'::jsonb);
  update public.ops_policy_rules set params = '{"tolerance_minutes": 20}'::jsonb
   where tenant_id = v_t and rule_id = 'TS-01';
  select version into v_ver from public.ops_policy_rules where tenant_id = v_t and rule_id = 'TS-01';
  if v_ver <> 2 then
    fails := fails || format('[F1d a params change must bump the version (got v%s)] ', v_ver);
  end if;
  -- A no-op update must NOT bump.
  update public.ops_policy_rules set updated_by = null
   where tenant_id = v_t and rule_id = 'TS-01';
  select version into v_ver from public.ops_policy_rules where tenant_id = v_t and rule_id = 'TS-01';
  if v_ver <> 2 then
    fails := fails || '[F1d a no-op update bumped the version] ';
  end if;

  -- ---- F1e: the sweep runs without error (service context) ---------------
  v_res := public.sweep_ops_exceptions();
  if v_res->>'run_at' is null then
    fails := fails || '[F1e the sweep did not report a run] ';
  end if;

  if fails <> '' then
    raise exception 'OPS INBOX REGRESSION FAILED: %', fails;
  end if;
  raise notice 'ops inbox regression: all checks passed';
end $$;

rollback;
