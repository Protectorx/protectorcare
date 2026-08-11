-- Coordinator Portal — PHASE 0 (slice 1 of 2): classification as VERSIONED, ENGAGEMENT-SCOPED DATA
-- plus a config resolver. Purely ADDITIVE — no existing behaviour changes in this migration.
--
-- Why: today classification is effectively a single field on the client. bill_completed_shift reads
-- clients.plan_management_type + client_shifts.segment and never reads client_shifts.care_plan_id,
-- even though care_plans already carries the full tuple (plan_type/segment/management_type/hcp_level/
-- sah_classification/plan dates). The spec requires the opposite: classification scoped to the
-- ENGAGEMENT, VERSIONED over time, with "classification at time of service" governing claims and
-- routing, and program behaviour resolved through a central CONFIG OBJECT rather than scattered
-- `if segment = 'ndis'` branching.
--
-- Model:
--   classification_configs      — the config object, as DATA (updatable without redeploy, per §1/§7).
--                                 Carries source + verified_at so an unverified regulatory value is
--                                 visibly unverified rather than silently trusted.
--   engagement_classifications  — one row per (engagement, version). effective_to IS NULL = current.
--                                 Re-classification SUPERSEDES (closes effective_to, opens v+1); it
--                                 never rewrites history, so records stay bound to the rules that
--                                 applied when they were created.
--   resolve_engagement_classification(care_plan, as_of) / resolve_engagement_config(care_plan, as_of)
--
-- 'pending' is a first-class state here. Slice 2 makes it BLOCK claiming/routing.

-- ---------------------------------------------------------------------------
-- 1. The config object, as data
-- ---------------------------------------------------------------------------
create table if not exists public.classification_configs (
  key                text primary key,
  program            text not null check (program in ('ndis','aged_care')),
  management_type    text,                       -- NDIS only; null for aged care
  label              text not null,
  -- claiming / routing behaviour
  claim_route        text not null check (claim_route in
                       ('ndia_proda','plan_manager_invoice','participant_invoice',
                        'services_australia','none')),
  invoice_prefix     text not null,
  enforce_price_cap  boolean not null default true,
  price_source       text,                       -- 'ndis_price_guide' | 'sah_price_guide'
  claim_window_days  integer,                    -- aged care: invoice within N days of service
  -- compliance / regulator (incident TIMEFRAMES are deliberately NOT here — Phase 1 adds a
  -- dedicated regulator-rules config after verifying against live ACQSC / NDIS Commission guidance)
  regulator          text,
  -- schema-driving config
  mandatory_fields   jsonb not null default '[]'::jsonb,
  worker_screening   jsonb not null default '[]'::jsonb,
  -- provenance of any regulatory value in this row
  source             text,
  verified_at        timestamptz,
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.classification_configs is
  'Config-resolver source of truth: a classification (program + management type) resolves to claiming route, invoice prefix, price source/cap enforcement, regulator and schema requirements. DATA not constants — add a future program (CHSP/CCS) by inserting a row, not by editing portal code. `source`/`verified_at` record provenance so unverified regulatory values are visible as such.';
comment on column public.classification_configs.claim_window_days is
  'Invoicing window in calendar days from service date. Aged care = 30 per the Support at Home Manual; MUST be re-verified against live guidance before it is enforced (Phase 5).';

alter table public.classification_configs enable row level security;

-- Readable by any authenticated tenant user (it is non-tenant reference data); writes are
-- platform_admin only, so a tenant cannot re-route its own claiming or relax its own price cap.
drop policy if exists cc_read on public.classification_configs;
create policy cc_read on public.classification_configs
  for select to authenticated using (true);
drop policy if exists cc_admin_write on public.classification_configs;
create policy cc_admin_write on public.classification_configs
  for all to authenticated
  using (public.has_role(auth.uid(), 'platform_admin'::app_role))
  with check (public.has_role(auth.uid(), 'platform_admin'::app_role));
drop policy if exists auditor_no_insert on public.classification_configs;
create policy auditor_no_insert on public.classification_configs
  for insert to authenticated with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.classification_configs;
create policy auditor_no_update on public.classification_configs
  for update to authenticated using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.classification_configs;
create policy auditor_no_delete on public.classification_configs
  for delete to authenticated using (not public.current_user_is_auditor());

-- Seed the four routes that exist today. NDIS routing mirrors the behaviour already implemented in
-- bill_completed_shift (only ndia_managed lodges to PRODA); aged care never lodges to PRODA.
insert into public.classification_configs
  (key, program, management_type, label, claim_route, invoice_prefix, enforce_price_cap,
   price_source, claim_window_days, regulator, source, verified_at)
values
  ('ndis.ndia_managed', 'ndis', 'ndia_managed', 'NDIS — agency (NDIA) managed',
   'ndia_proda', 'NDIS', true, 'ndis_price_guide', null, 'ndis_commission',
   'NDIS Pricing Arrangements and Price Limits (PAPL) 2026-27; routing mirrors existing bill_completed_shift behaviour', now()),
  ('ndis.plan_managed', 'ndis', 'plan_managed', 'NDIS — plan managed',
   'plan_manager_invoice', 'NDIS', true, 'ndis_price_guide', null, 'ndis_commission',
   'NDIS PAPL 2026-27; plan managers are bound by the same price limits', now()),
  ('ndis.self_managed', 'ndis', 'self_managed', 'NDIS — self managed',
   'participant_invoice', 'NDIS', false, 'ndis_price_guide', null, 'ndis_commission',
   'Self-managed participants are not bound by PAPL price limits — cap enforcement deliberately off', now()),
  ('aged_care.sah', 'aged_care', null, 'Aged care — Support at Home',
   'services_australia', 'SAH', true, 'sah_price_guide', 30, 'acqsc',
   'Support at Home Manual — 30-day invoicing window NOT yet re-verified; do not enforce until Phase 5 verification', null)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Versioned, engagement-scoped classification
-- ---------------------------------------------------------------------------
create table if not exists public.engagement_classifications (
  id                        uuid primary key default gen_random_uuid(),
  tenant_id                 uuid not null,
  care_plan_id              uuid not null references public.care_plans(id) on delete cascade,
  client_id                 uuid not null,
  version                   integer not null,
  config_key                text not null references public.classification_configs(key),
  program                   text not null check (program in ('ndis','aged_care')),
  management_type           text,
  hcp_level                 integer,
  sah_classification        integer check (sah_classification is null or sah_classification between 1 and 8),
  support_coordination_level integer check (support_coordination_level is null or support_coordination_level between 1 and 3),
  status                    text not null default 'pending'
                              check (status in ('pending','active','superseded')),
  effective_from            date not null default current_date,
  effective_to              date,
  reason                    text,
  created_by                uuid,
  created_at                timestamptz not null default now(),
  unique (care_plan_id, version),
  check (effective_to is null or effective_to >= effective_from)
);

-- Exactly one CURRENT classification per engagement.
create unique index if not exists engagement_classifications_current_uidx
  on public.engagement_classifications (care_plan_id) where effective_to is null;
create index if not exists engagement_classifications_client_idx
  on public.engagement_classifications (client_id, effective_from desc);
create index if not exists engagement_classifications_tenant_idx
  on public.engagement_classifications (tenant_id, created_at desc);

comment on table public.engagement_classifications is
  'Classification of record, scoped to the ENGAGEMENT (care_plans row) and VERSIONED. effective_to IS NULL marks the current version. Re-classification closes the current row and opens version+1 — history is never rewritten, so a shift/claim/incident stays bound to the rules that applied on its service date. status=pending means unconfirmed and BLOCKS claiming and regulator routing.';

alter table public.engagement_classifications enable row level security;

drop policy if exists ec_tenant_read on public.engagement_classifications;
create policy ec_tenant_read on public.engagement_classifications
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists ec_staff_write on public.engagement_classifications;
create policy ec_staff_write on public.engagement_classifications
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
drop policy if exists auditor_no_insert on public.engagement_classifications;
create policy auditor_no_insert on public.engagement_classifications
  for insert to authenticated with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.engagement_classifications;
create policy auditor_no_update on public.engagement_classifications
  for update to authenticated using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.engagement_classifications;
create policy auditor_no_delete on public.engagement_classifications
  for delete to authenticated using (not public.current_user_is_auditor());

-- ---------------------------------------------------------------------------
-- 3. Derive a config key from a programme + management type
-- ---------------------------------------------------------------------------
create or replace function public.classification_config_key(_program text, _management_type text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when lower(coalesce(_program,'')) in ('aged_care','agedcare','hcp','sah') then 'aged_care.sah'
    when lower(coalesce(_management_type,'')) = 'ndia_managed' then 'ndis.ndia_managed'
    when lower(coalesce(_management_type,'')) = 'self_managed' then 'ndis.self_managed'
    when lower(coalesce(_management_type,'')) = 'plan_managed' then 'ndis.plan_managed'
    else null   -- unknown NDIS management type -> caller must treat as PENDING, never guess a route
  end;
$$;

comment on function public.classification_config_key(text,text) is
  'Maps programme + management type to a classification_configs key. Returns NULL for an NDIS engagement whose management type is unknown — callers must treat NULL as pending and refuse to route, never fall back to a guess.';

-- ---------------------------------------------------------------------------
-- 4. Resolvers — "classification at time of service governs"
-- ---------------------------------------------------------------------------
create or replace function public.resolve_engagement_classification(_care_plan_id uuid, _as_of date default current_date)
returns public.engagement_classifications
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select ec.* from public.engagement_classifications ec
  where ec.care_plan_id = _care_plan_id
    and ec.effective_from <= _as_of
    and (ec.effective_to is null or ec.effective_to >= _as_of)
  order by ec.version desc
  limit 1;
$$;

-- Returns the resolved classification joined to its config, as one jsonb object. `claimable` is the
-- single flag every money path should consult: false when the engagement has no classification, is
-- pending, or resolves to no route.
create or replace function public.resolve_engagement_config(_care_plan_id uuid, _as_of date default current_date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare c public.engagement_classifications; cfg public.classification_configs;
begin
  select * into c from public.resolve_engagement_classification(_care_plan_id, _as_of);
  if c.id is null then
    return jsonb_build_object('resolved', false, 'reason', 'no_classification', 'claimable', false);
  end if;
  select * into cfg from public.classification_configs where key = c.config_key;
  if cfg.key is null or not cfg.is_active then
    return jsonb_build_object('resolved', false, 'reason', 'config_missing', 'claimable', false,
                              'config_key', c.config_key);
  end if;
  return jsonb_build_object(
    'resolved', true,
    'claimable', (c.status = 'active'),
    'reason', case when c.status = 'active' then null else 'classification_' || c.status end,
    'classification_id', c.id,
    'classification_version', c.version,
    'status', c.status,
    'program', c.program,
    'management_type', c.management_type,
    'hcp_level', c.hcp_level,
    'sah_classification', c.sah_classification,
    'support_coordination_level', c.support_coordination_level,
    'config_key', cfg.key,
    'claim_route', cfg.claim_route,
    'invoice_prefix', cfg.invoice_prefix,
    'enforce_price_cap', cfg.enforce_price_cap,
    'price_source', cfg.price_source,
    'claim_window_days', cfg.claim_window_days,
    'regulator', cfg.regulator
  );
end; $$;

comment on function public.resolve_engagement_config(uuid,date) is
  'Resolves an engagement to its classification version effective on _as_of, joined to its config. Consult `claimable` before any claim/route decision — it is false for a missing, pending or superseded classification, so an unconfirmed engagement can never be claimed.';

revoke all on function public.resolve_engagement_classification(uuid,date) from public, anon;
revoke all on function public.resolve_engagement_config(uuid,date) from public, anon;
grant execute on function public.resolve_engagement_classification(uuid,date) to authenticated, service_role;
grant execute on function public.resolve_engagement_config(uuid,date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Open/supersede a classification (the only supported write path)
-- ---------------------------------------------------------------------------
create or replace function public.set_engagement_classification(
  _care_plan_id uuid,
  _program text,
  _management_type text default null,
  _hcp_level integer default null,
  _sah_classification integer default null,
  _support_coordination_level integer default null,
  _status text default 'active',
  _effective_from date default current_date,
  _reason text default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_client uuid; v_key text;
        v_next int; v_cur public.engagement_classifications; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select cp.tenant_id, cp.client_id into v_tenant, v_client
  from public.care_plans cp where cp.id = _care_plan_id;
  if v_tenant is null then raise exception 'care plan not found'; end if;
  if not (v_tenant = public.get_user_tenant_id(v_uid) and public.is_tenant_staff(v_uid)) then
    raise exception 'not_authorised';
  end if;
  if _status not in ('pending','active') then
    raise exception 'status must be pending or active (superseded is set automatically)';
  end if;

  v_key := public.classification_config_key(_program, _management_type);
  -- An NDIS engagement with an unknown management type cannot be routed. Record it as PENDING
  -- against the plan-managed key (the route that never auto-lodges to the NDIA) rather than
  -- inventing a route; `claimable` stays false until a human confirms the real type.
  if v_key is null then
    v_key := 'ndis.plan_managed';
    _status := 'pending';
    _reason := coalesce(_reason || ' | ', '') || 'management type unknown at capture — pending until confirmed';
  end if;

  select * into v_cur from public.engagement_classifications
   where care_plan_id = _care_plan_id and effective_to is null;

  -- No-op if nothing material changed (keeps the version history meaningful).
  if v_cur.id is not null
     and v_cur.config_key = v_key
     and coalesce(v_cur.management_type,'') = coalesce(_management_type,'')
     and coalesce(v_cur.hcp_level,-1) = coalesce(_hcp_level,-1)
     and coalesce(v_cur.sah_classification,-1) = coalesce(_sah_classification,-1)
     and coalesce(v_cur.support_coordination_level,-1) = coalesce(_support_coordination_level,-1)
     and v_cur.status = _status then
    return v_cur.id;
  end if;

  if v_cur.id is not null then
    update public.engagement_classifications
       set effective_to = greatest(_effective_from - 1, effective_from),
           status = 'superseded'
     where id = v_cur.id;
  end if;

  select coalesce(max(version),0) + 1 into v_next
    from public.engagement_classifications where care_plan_id = _care_plan_id;

  insert into public.engagement_classifications
    (tenant_id, care_plan_id, client_id, version, config_key, program, management_type,
     hcp_level, sah_classification, support_coordination_level, status, effective_from, reason, created_by)
  values
    (v_tenant, _care_plan_id, v_client, v_next, v_key,
     case when v_key like 'aged_care.%' then 'aged_care' else 'ndis' end,
     _management_type, _hcp_level, _sah_classification, _support_coordination_level,
     _status, _effective_from, _reason, v_uid)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'engagement_classification_set', 'care_plan', _care_plan_id,
          jsonb_build_object('classification_id', v_id, 'version', v_next, 'config_key', v_key,
                             'status', _status, 'effective_from', _effective_from, 'reason', _reason));
  return v_id;
end; $$;

revoke all on function public.set_engagement_classification(uuid,text,text,integer,integer,integer,text,date,text) from public, anon;
grant execute on function public.set_engagement_classification(uuid,text,text,integer,integer,integer,text,date,text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Backfill v1 from existing engagements
-- ---------------------------------------------------------------------------
-- Existing care_plans get a version 1 derived from what they already carry. An NDIS plan whose
-- management_type is unknown becomes PENDING (blocking, per the spec) rather than being defaulted —
-- clients.plan_management_type is NOT consulted here, deliberately: guessing from a client-level
-- default is exactly the behaviour this phase removes.
insert into public.engagement_classifications
  (tenant_id, care_plan_id, client_id, version, config_key, program, management_type,
   hcp_level, sah_classification, status, effective_from, reason, created_by)
select
  cp.tenant_id, cp.id, cp.client_id, 1,
  coalesce(public.classification_config_key(coalesce(cp.segment, cp.plan_type), cp.management_type::text),
           'ndis.plan_managed'),
  case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah') then 'aged_care' else 'ndis' end,
  cp.management_type::text, cp.hcp_level, cp.sah_classification,
  case
    when public.classification_config_key(coalesce(cp.segment, cp.plan_type), cp.management_type::text) is null
      then 'pending'
    when cp.status = 'active' then 'active'
    else 'pending'
  end,
  cp.plan_start_date,
  'Backfilled from care_plans at Phase 0',
  cp.created_by
from public.care_plans cp
where not exists (
  select 1 from public.engagement_classifications ec where ec.care_plan_id = cp.id
);
