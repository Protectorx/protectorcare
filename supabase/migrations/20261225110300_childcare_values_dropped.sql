-- CHC1 (owner, 25 Dec 2026): ProtectorCare has nothing to do with the childcare sector. The childcare tables, functions
-- and jobs were dropped earlier (20261207100000, and on production 20261212110311 and 20261212115939); that migration
-- left three values allowed on purpose, as records of what had happened. They go now:
--   * 'childcare' from incidents.program and regulatory_notifications.program;
--   * 'acecqa' from regulatory_notifications.regulator.
-- and four comments are restated without it (tenant_capabilities and its capability column, clients.plan_management_type,
-- classification_configs, seed_default_rates).
-- Each is counted first: if any row still holds one, the migration stops (nothing is changed) and the owner decides.
-- Past migration files are not edited: they are applied history.

do $$
declare
  v_incidents bigint;
  v_notifications bigint;
begin
  select count(*) into v_incidents from public.incidents where program = 'childcare';
  select count(*) into v_notifications from public.regulatory_notifications where program = 'childcare' or regulator = 'acecqa';
  if v_incidents > 0 or v_notifications > 0 then
    raise exception 'CHC1: % incident(s) and % regulatory notification(s) still hold a childcare value; nothing was changed',
      v_incidents, v_notifications;
  end if;
end $$;

alter table public.incidents drop constraint if exists incidents_program_check;
alter table public.incidents add constraint incidents_program_check
  check (program is null or program = any (array['ndis'::text, 'aged_care'::text]));

alter table public.regulatory_notifications drop constraint if exists regulatory_notifications_program_check;
alter table public.regulatory_notifications add constraint regulatory_notifications_program_check
  check (program = any (array['ndis'::text, 'aged_care'::text]));

alter table public.regulatory_notifications drop constraint if exists regulatory_notifications_regulator_check;
alter table public.regulatory_notifications add constraint regulatory_notifications_regulator_check
  check (regulator = any (array['ndis_commission'::text, 'sirs'::text, 'acqsc'::text]));

-- The comments, as they were less their childcare part.
comment on table public.tenant_capabilities is
  'The care segments an organisation has switched on, one row per capability.';
comment on column public.tenant_capabilities.capability is
  'care.ndis | care.aged_care | care.aged_care_residential. care.aged_care_residential is a SUB-capability of care.aged_care (residential service: 24/7 RN coverage, AN-ACC funding, care minutes, Quality Indicators). It has no effect unless care.aged_care is also enabled.';
comment on column public.clients.plan_management_type is
  'NDIS management type (self_managed | plan_managed | ndia_managed). NOT NULL — never unknown; a BEFORE trigger + default coerce any null to plan_managed. Only ndia_managed triggers an NDIA/PRODA claim; plan_managed routes to plan-manager review; self_managed is participant-paid. Inert for aged-care participants.';
comment on table public.classification_configs is
  'Config-resolver source of truth: a classification (program + management type) resolves to claiming route, invoice prefix, price source/cap enforcement, regulator and schema requirements. DATA not constants — add a future program (e.g. CHSP) by inserting a row, not by editing portal code. `source`/`verified_at` record provenance so unverified regulatory values are visible as such.';
comment on function public.seed_default_rates(uuid) is
  'Fires on tenant create. Seeds the verified SCHADS award set ACTIVE (no legacy placeholder rows — those seeded invented rates as dual-active FY25+FY26 until phase A3) and the NDIS price list from the global catalogue. Every block is exception-guarded so provisioning can never block a tenant create.';
