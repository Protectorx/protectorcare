-- Server-side shift pay uses the TENANT's effective public-holiday calendar.
--
-- 20260929050000_payroll_lock_server_pay priced holidays in _compute_shift_pay with
--   v_hol := public._schads_holidays(v_tz, s.shift_date, s.shift_date + 1);
-- which reads the shared public.public_holidays table only. 20260929060000_clinical_plan_writes_tenant_holidays
-- then gave each organisation its own overrides (tenant_public_holidays: add an organisation day / mark a
-- state holiday as not observed) and a service-only lookup, public.tenant_holiday_dates(tenant, from, to),
-- that applies ONLY that tenant's overrides. The browser payroll engine (holidays.ts ->
-- effective_public_holidays) already uses the effective calendar, so without this patch server shift pay
-- and the browser pay run disagreed on override dates.
--
-- This migration:
--   1. patches _compute_shift_pay in place to call tenant_holiday_dates(s.tenant_id, ...). Overrides are
--      keyed on the shift's own tenant, so one organisation's holiday edits never reprice another
--      organisation's shifts. Jurisdiction comes from tenants.timezone exactly as in the browser
--      (jurisdictionFromTimezone: unknown/unset timezone -> NATIONAL only). The old call went through
--      tenant_tz(), which falls back to Australia/Sydney (NSW) for an unset timezone; that was a parity gap.
--   2. drops _schads_holidays, which has no other caller, so the tenant-blind lookup cannot be reused.
--
-- Fails loudly if the snippet is missing or ambiguous (rebase drift must not be skipped silently).

create or replace function pg_temp._ph_patch(_sig text, _old text, _new text)
returns void language plpgsql as $$
declare d text; pat text; n int;
begin
  d := pg_get_functiondef(_sig::regprocedure);
  pat := regexp_replace(btrim(_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
  pat := regexp_replace(pat, '\s+', '\\s+', 'g');
  select count(*) into n from regexp_matches(d, pat, 'g');
  if n <> 1 then
    raise exception 'payroll tenant holidays: patch of % expected exactly 1 match, found %', _sig, n;
  end if;
  execute regexp_replace(d, pat, replace(btrim(_new), '\', '\\'));
end $$;

-- Re-running is a no-op once patched.
do $$
begin
  if position('tenant_holiday_dates(s.tenant_id' in pg_get_functiondef('public._compute_shift_pay(uuid, uuid)'::regprocedure)) = 0 then
    perform pg_temp._ph_patch(
      'public._compute_shift_pay(uuid, uuid)',
      $old$v_hol := public._schads_holidays(v_tz, s.shift_date, s.shift_date + 1);$old$,
      $new$v_hol := public.tenant_holiday_dates(s.tenant_id, s.shift_date, s.shift_date + 1);$new$
    );
  end if;
end $$;

do $$
declare d text := pg_get_functiondef('public._compute_shift_pay(uuid, uuid)'::regprocedure);
begin
  if position('tenant_holiday_dates(s.tenant_id' in d) = 0 or position('_schads_holidays' in d) > 0 then
    raise exception 'payroll tenant holidays: _compute_shift_pay was not patched as expected';
  end if;
end $$;

-- No remaining caller (checked: only _compute_shift_pay used it). Refuse to drop if anything else does.
do $$
declare v_self regprocedure := to_regprocedure('public._schads_holidays(text, date, date)'); v_n int;
begin
  if v_self is null then return; end if;
  select count(*) into v_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and position('_schads_holidays(' in p.prosrc) > 0
     and p.oid <> v_self::oid;
  if v_n > 0 then
    raise exception 'payroll tenant holidays: % function(s) still call _schads_holidays', v_n;
  end if;
  drop function public._schads_holidays(text, date, date);
end $$;
