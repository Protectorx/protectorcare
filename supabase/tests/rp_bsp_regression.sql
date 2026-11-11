-- Restrictive-practice monthly cycle + BSP clocks (Phase C3). CI, rolled back.
--
-- Fails if: the monthly report row stops being created (nil months INCLUDED),
-- the due date drifts off N-business-days-after-month-end, use counts stop
-- feeding the report, the use log stops being append-only, or the BSP
-- interim/comprehensive clocks stop being computed from engagement.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_rpa uuid; v_bsp record; v_rep record;
  v_month date := date_trunc('month', current_date - interval '1 month')::date;
  v_expected timestamptz; v_use uuid;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug)
    values ('REGTEST rp', 'regtest-rp-'||substr(md5(clock_timestamp()::text),1,8))
    returning id into v_t;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'RP participant', 'ndis')
    returning id into v_c;
  insert into public.restrictive_practice_authorisations
    (tenant_id, client_id, practice_type, description, status)
  values (v_t, v_c, 'physical', 'REGTEST authorisation', 'authorised')
  returning id into v_rpa;

  -- Two uses in the reported month; one this month (must NOT count).
  insert into public.restrictive_practice_uses (tenant_id, client_id, authorisation_id, practice_type, used_at, details)
  values (v_t, v_c, v_rpa, 'physical', v_month + interval '3 days', 'REGTEST use 1'),
         (v_t, v_c, v_rpa, 'physical', v_month + interval '10 days', 'REGTEST use 2'),
         (v_t, v_c, v_rpa, 'physical', date_trunc('month', current_date) + interval '1 day', 'REGTEST out of period');

  -- ---- M1: the cycle creates the prior month's report with the right facts
  perform public.run_rp_monthly_cycle();
  select * into v_rep from public.rp_monthly_reports
   where tenant_id = v_t and period_month = v_month;
  if v_rep.id is null then
    fails := fails || coalesce(' [M1 no monthly report row was created]', '[rp_bsp_regression.sql:40 failure (message had a NULL part)]');
  else
    if v_rep.use_count is distinct from 2 or v_rep.nil_use then
      fails := fails || coalesce(format(' [M1b use_count should be 2 non-nil, got %s nil=%s]', v_rep.use_count, v_rep.nil_use), '[rp_bsp_regression.sql:43 failure (message had a NULL part)]');
    end if;
    v_expected := public.add_business_days(date_trunc('month', current_date)::timestamptz, 5,
                                           public.tenant_jurisdiction(v_t));
    if v_rep.due_at is null or v_expected is null or abs(extract(epoch from (v_rep.due_at - v_expected))) > 120 then
      fails := fails || coalesce(format(' [M1c due %s should be 5 business days after month end (%s)]', v_rep.due_at, v_expected), '[rp_bsp_regression.sql:48 failure (message had a NULL part)]');
    end if;
  end if;

  -- ---- M2: idempotent — a second run creates nothing new -----------------
  perform public.run_rp_monthly_cycle();
  if (select count(*) from public.rp_monthly_reports where tenant_id = v_t and period_month = v_month) <> 1 then
    fails := fails || coalesce(' [M2 the cycle duplicated the monthly report row]', '[rp_bsp_regression.sql:55 failure (message had a NULL part)]');
  end if;

  -- ---- M3: a tenant with an active RPA but ZERO uses still gets a NIL row
  declare v_t2 uuid;
  begin
    insert into public.tenants (name, slug)
      values ('REGTEST rp nil', 'regtest-rpn-'||substr(md5(clock_timestamp()::text),1,8))
      returning id into v_t2;
    insert into public.restrictive_practice_authorisations (tenant_id, practice_type, description, status)
    values (v_t2, 'seclusion', 'REGTEST nil tenant', 'authorised');
    perform public.run_rp_monthly_cycle();
    if not exists (select 1 from public.rp_monthly_reports
                    where tenant_id = v_t2 and period_month = v_month and nil_use and use_count = 0) then
      fails := fails || coalesce(' [M3 nil-use month did not get a nil report row]', '[rp_bsp_regression.sql:69 failure (message had a NULL part)]');
    end if;
  end;

  -- ---- U1: the use log is append-only ------------------------------------
  select id into v_use from public.restrictive_practice_uses
   where tenant_id = v_t limit 1;
  -- Emulate a client session so the append-only trigger sees a caller.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  begin
    update public.restrictive_practice_uses set details = 'tampered' where id = v_use;
    fails := fails || coalesce(' [U1 a use record was edited — append-only failed]', '[rp_bsp_regression.sql:80 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    delete from public.restrictive_practice_uses where id = v_use;
    fails := fails || coalesce(' [U1b a use record was deleted — append-only failed]', '[rp_bsp_regression.sql:84 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', null, true);

  -- ---- B1: BSP clocks compute from engagement ----------------------------
  insert into public.behaviour_support_plans (tenant_id, client_id, engaged_on)
  values (v_t, v_c, date '2026-08-01');
  select * into v_bsp from public.behaviour_support_plans
   where tenant_id = v_t and client_id = v_c;
  if v_bsp.interim_due is distinct from date '2026-09-01' or v_bsp.comprehensive_due is distinct from date '2027-02-01' then
    fails := fails || coalesce(format(' [B1 clocks wrong: interim %s (want 2026-09-01), comprehensive %s (want 2027-02-01)]',
                             v_bsp.interim_due, v_bsp.comprehensive_due), '[rp_bsp_regression.sql:94 failure (message had a NULL part)]');
  end if;

  -- Correcting the engagement date moves the clocks.
  update public.behaviour_support_plans set engaged_on = date '2026-08-15' where id = v_bsp.id;
  select * into v_bsp from public.behaviour_support_plans where id = v_bsp.id;
  if v_bsp.interim_due is distinct from date '2026-09-15' or v_bsp.comprehensive_due is distinct from date '2027-02-15' then
    fails := fails || coalesce(format(' [B1b corrected engagement did not move the clocks: %s / %s]',
                             v_bsp.interim_due, v_bsp.comprehensive_due), '[rp_bsp_regression.sql:102 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'RP/BSP REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'rp/bsp regression: all checks passed';
end $$;

rollback;
