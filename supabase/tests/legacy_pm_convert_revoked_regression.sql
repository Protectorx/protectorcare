-- Owner decision 2026-10-21 (E2E #22 follow-on): the legacy convert_pm_intake_to_invoice RPC is not
-- executable by app roles (20261021110000). Runs in CI against a database built from migrations.
--   L1  public, anon and authenticated have no EXECUTE
--   L2  a signed-in call is refused with "permission denied"
--   L3  the live entry point, pm_enter_intake_invoice, is still callable by signed-in users

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_sig constant text := 'public.convert_pm_intake_to_invoice(uuid,uuid,text,text,text,date,numeric,numeric,text,date,uuid)';
  v_entry regprocedure;
  fails text := '';
begin
  if to_regprocedure(v_sig) is null then
    raise exception 'legacy pm convert regression: % not found (the test must be updated with the migration)', v_sig;
  end if;

  -- L1
  if has_function_privilege('authenticated', v_sig, 'EXECUTE') then fails := fails || coalesce('[L1 authenticated can execute] ', '[legacy_pm_convert_revoked_regression.sql:21 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', v_sig, 'EXECUTE') then fails := fails || coalesce('[L1 anon can execute] ', '[legacy_pm_convert_revoked_regression.sql:22 failure (message had a NULL part)]'); end if;
  if exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              where p.oid = v_sig::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
    fails := fails || coalesce('[L1 PUBLIC can execute] ', '[legacy_pm_convert_revoked_regression.sql:25 failure (message had a NULL part)]');
  end if;

  -- L2
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin
      perform public.convert_pm_intake_to_invoice(gen_random_uuid(), gen_random_uuid(), 'Provider', null, 'INV-1',
                                                  current_date, 10::numeric, 0::numeric, null, null, null);
      fails := fails || coalesce('[L2 signed-in call was not refused] ', '[legacy_pm_convert_revoked_regression.sql:35 failure (message had a NULL part)]');
    exception when insufficient_privilege then
      if sqlerrm not like 'permission denied for function%' then fails := fails || coalesce('[L2 wrong refusal: ' || sqlerrm || '] ', '[legacy_pm_convert_revoked_regression.sql:37 failure (message had a NULL part)]'); end if;
    end;
    execute 'reset role';
  exception when others then
    execute 'reset role';
    fails := fails || coalesce('[L2 setup: ' || sqlerrm || '] ', '[legacy_pm_convert_revoked_regression.sql:42 failure (message had a NULL part)]');
  end;

  -- L3
  select p.oid::regprocedure into v_entry from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'pm_enter_intake_invoice' limit 1;
  if v_entry is null or not has_function_privilege('authenticated', v_entry, 'EXECUTE') then
    fails := fails || coalesce('[L3 pm_enter_intake_invoice missing or not callable by authenticated] ', '[legacy_pm_convert_revoked_regression.sql:49 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'legacy pm convert regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'legacy pm convert regression: all checks passed';
end $$;

rollback;
