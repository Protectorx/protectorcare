-- R02: provider progress and outcome reports for the NDIA, and billing the time spent writing them.
--
-- Support coordinators already compile NDIA reports (ScReportsSection). Providers and allied health
-- did not: their plan-review evidence pack (plan_reviews) is numbers, not a report. A provider report
-- has the sections the NDIA asks providers for (supports delivered, progress towards goals, functional
-- capacity, informal / community / mainstream supports, barriers, risks, evidence that supports are
-- reasonable and necessary, and recommendations with their justification). The browser compiles the
-- first draft from records the staff member can already read; the provider writes the judgement.
-- Sources (NDIA, read 2026-12-23): ndis.gov.au/providers/working-provider/working-ndis/guide-report-writing,
-- .../allied-health-professionals/how-write-plan-reassessment-report,
-- .../support-coordinators/what-are-support-coordinator-reporting-requirements.
--
-- Reports are READ through row security (staff of the report's organisation) and WRITTEN only through
-- the SECURITY DEFINER functions below, which tie every write to the caller's organisation, its
-- client and that client's plan. Clients hold no INSERT / UPDATE / DELETE privilege on the table, so
-- it is not client-writable (and is not one of the relations the cross-tenant matrix probes).
--
-- Billing: bill_provider_report turns the time spent writing a FINAL report into one draft NDIS claim,
-- once per report. Claim type NF2F (non-face-to-face) on an item the support catalogue marks as allowing
-- non-face-to-face delivery, or on the item's own non-face-to-face line (item number ending _NF); claim
-- type REPW (NDIA requested report) only when the report records an NDIA request and the item is an
-- "NDIA Requested Reports" line (_RR). Both are priced at the provider's location by the existing claim
-- gate (20261220100000), which also enforces the price limit, the 90-day window and funding periods.

-- =====================================================================================================
-- 1. The table: readable by the organisation's staff, writable only by the functions below
-- =====================================================================================================
create table if not exists public.provider_reports (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  client_id        uuid not null references public.clients(id) on delete cascade,
  care_plan_id     uuid references public.care_plans(id) on delete set null,
  report_type      text not null default 'progress' check (report_type in ('progress', 'plan_reassessment')),
  title            text not null check (length(btrim(title)) between 1 and 200),
  period_from      date not null,
  period_to        date not null,
  sections         jsonb not null default '{}'::jsonb check (jsonb_typeof(sections) = 'object'),
  recommendations  jsonb not null default '[]'::jsonb check (jsonb_typeof(recommendations) = 'array'),
  ndia_requested   boolean not null default false,
  ndia_request_ref text,
  status           text not null default 'draft' check (status in ('draft', 'final')),
  author_id        uuid,
  finalised_at     timestamptz,
  finalised_by     uuid,
  writing_minutes  integer check (writing_minutes is null or writing_minutes between 1 and 1440),
  claim_id         uuid references public.ndis_claims(id) on delete set null,
  billed_at        timestamptz,
  billed_by        uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint provider_reports_period check (period_to >= period_from),
  constraint provider_reports_finalised check (status = 'draft' or finalised_at is not null)
);
create index if not exists provider_reports_client_idx on public.provider_reports (tenant_id, client_id, created_at desc);
create unique index if not exists provider_reports_claim_uk on public.provider_reports (claim_id) where claim_id is not null;

alter table public.provider_reports enable row level security;
revoke all on table public.provider_reports from public, anon, authenticated;
grant select on table public.provider_reports to authenticated;
grant all on table public.provider_reports to service_role;

drop policy if exists provider_reports_staff_read on public.provider_reports;
create policy provider_reports_staff_read on public.provider_reports for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
-- An auditor login writes nothing, as on every table: the statement trigger also covers the SECURITY
-- DEFINER functions below (the CI gate _tables_missing_auditor_write_trigger), and the policies keep the
-- rule uniform if a client write grant is ever added (security catalogue gate W).
drop trigger if exists trg_auditor_read_only on public.provider_reports;
create trigger trg_auditor_read_only
  before insert or update or delete or truncate on public.provider_reports
  for each statement execute function public.tg_block_auditor_writes();
drop policy if exists auditor_no_insert on public.provider_reports;
drop policy if exists auditor_no_update on public.provider_reports;
drop policy if exists auditor_no_delete on public.provider_reports;
create policy auditor_no_insert on public.provider_reports as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.provider_reports as restrictive for update to authenticated using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.provider_reports as restrictive for delete to authenticated using (not public.current_user_is_auditor());

comment on table public.provider_reports is
  'Provider progress / plan reassessment reports for the NDIA (R02). Read by the organisation''s staff; '
  'written only through save_provider_report, finalise_provider_report, delete_provider_report and '
  'bill_provider_report.';

-- =====================================================================================================
-- 2. Who may write: staff of the caller's organisation, never an auditor
-- =====================================================================================================
create or replace function public._provider_report_actor()
returns uuid
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public._provider_report_actor() from public, anon, authenticated;

-- A recommendation is an object of short texts; the NDIA asks for each to be justified.
create or replace function public._provider_report_recommendations_ok(_recs jsonb)
returns boolean
language sql
immutable
set search_path to 'pg_catalog'
as $$
  select jsonb_typeof(_recs) = 'array'
     and jsonb_array_length(_recs) <= 50
     and not exists (
       select 1 from jsonb_array_elements(_recs) r
        where jsonb_typeof(r) <> 'object'
           or exists (select 1 from jsonb_each(r) kv
                       where kv.key not in ('recommendation', 'support', 'justification', 'expected_outcome', 'risk_if_not_funded')
                          or jsonb_typeof(kv.value) not in ('string', 'null')
                          or length(coalesce(kv.value #>> '{}', '')) > 4000));
$$;
revoke all on function public._provider_report_recommendations_ok(jsonb) from public, anon, authenticated;

-- =====================================================================================================
-- 3. Save a draft (create when _report_id is null)
-- =====================================================================================================
create or replace function public.save_provider_report(
  _report_id uuid, _client_id uuid, _care_plan_id uuid, _report_type text, _title text,
  _period_from date, _period_to date, _sections jsonb, _recommendations jsonb,
  _ndia_requested boolean default false, _ndia_request_ref text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid := public._provider_report_actor();
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone public.tenant_tz(v_tenant))::date;
  v_row public.provider_reports;
  v_id uuid;
begin
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'client_not_found' using errcode = '22023';
  end if;
  if _care_plan_id is not null and not exists (
       select 1 from public.care_plans p where p.id = _care_plan_id and p.client_id = _client_id and p.tenant_id = v_tenant) then
    raise exception 'care_plan_not_found' using errcode = '22023';
  end if;
  if coalesce(_report_type, '') not in ('progress', 'plan_reassessment') then
    raise exception 'report_type_invalid' using errcode = '22023';
  end if;
  if length(btrim(coalesce(_title, ''))) not between 1 and 200 then
    raise exception 'title_invalid' using errcode = '22023';
  end if;
  -- The organisation's own today: the hosted database runs in UTC, a day behind Australia every morning.
  if _period_from is null or _period_to is null or _period_to < _period_from or _period_to > v_today then
    raise exception 'period_invalid' using errcode = '22023';
  end if;
  if _sections is null or jsonb_typeof(_sections) <> 'object' or pg_column_size(_sections) > 200000
     or exists (select 1 from jsonb_each(_sections) kv
                 where jsonb_typeof(kv.value) not in ('string', 'null')
                    or kv.key not in ('supports_delivered', 'goals', 'functional_capacity', 'informal_supports',
                                      'barriers', 'risks', 'reasonable_necessary')) then
    raise exception 'sections_invalid' using errcode = '22023';
  end if;
  if _recommendations is null or not public._provider_report_recommendations_ok(_recommendations) then
    raise exception 'recommendations_invalid' using errcode = '22023';
  end if;

  if _report_id is null then
    insert into public.provider_reports (tenant_id, client_id, care_plan_id, report_type, title, period_from, period_to,
                                         sections, recommendations, ndia_requested, ndia_request_ref, author_id)
    values (v_tenant, _client_id, _care_plan_id, _report_type, btrim(_title), _period_from, _period_to,
            _sections, _recommendations, coalesce(_ndia_requested, false), nullif(btrim(coalesce(_ndia_request_ref, '')), ''), v_uid)
    returning id into v_id;
  else
    select * into v_row from public.provider_reports where id = _report_id for update;
    if v_row.id is null or v_row.tenant_id is distinct from v_tenant then
      raise exception 'report_not_found' using errcode = '22023';
    end if;
    if v_row.status <> 'draft' then raise exception 'report_final' using errcode = '22023'; end if;
    if v_row.client_id <> _client_id then raise exception 'report_client_fixed' using errcode = '22023'; end if;
    update public.provider_reports
       set care_plan_id = _care_plan_id, report_type = _report_type, title = btrim(_title),
           period_from = _period_from, period_to = _period_to, sections = _sections,
           recommendations = _recommendations, ndia_requested = coalesce(_ndia_requested, false),
           ndia_request_ref = nullif(btrim(coalesce(_ndia_request_ref, '')), ''), updated_at = now()
     where id = _report_id;
    v_id := _report_id;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'provider_report_saved', 'provider_report', v_id,
          jsonb_build_object('client_id', _client_id, 'report_type', _report_type,
                             'period_from', _period_from, 'period_to', _period_to));
  return v_id;
end $$;
revoke all on function public.save_provider_report(uuid, uuid, uuid, text, text, date, date, jsonb, jsonb, boolean, text) from public, anon;
grant execute on function public.save_provider_report(uuid, uuid, uuid, text, text, date, date, jsonb, jsonb, boolean, text) to authenticated;

-- =====================================================================================================
-- 4. Finalise: no further edits; every recommendation must say why and what it is expected to achieve
-- =====================================================================================================
create or replace function public.finalise_provider_report(_report_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid := public._provider_report_actor();
  v_uid uuid := auth.uid();
  v_row public.provider_reports;
  v_bad int;
begin
  select * into v_row from public.provider_reports where id = _report_id for update;
  if v_row.id is null or v_row.tenant_id is distinct from v_tenant then
    raise exception 'report_not_found' using errcode = '22023';
  end if;
  if v_row.status <> 'draft' then raise exception 'report_final' using errcode = '22023'; end if;
  if not exists (select 1 from jsonb_each_text(v_row.sections) kv where length(btrim(coalesce(kv.value, ''))) > 0) then
    raise exception 'report_empty' using errcode = '22023';
  end if;
  select count(*) into v_bad
    from jsonb_array_elements(v_row.recommendations) r
   where length(btrim(coalesce(r ->> 'recommendation', ''))) = 0
      or length(btrim(coalesce(r ->> 'justification', ''))) = 0
      or length(btrim(coalesce(r ->> 'expected_outcome', ''))) = 0;
  if v_bad > 0 then
    raise exception 'recommendation_needs_justification' using errcode = '22023',
      detail = format('%s recommendation(s) lack the recommendation, its justification or its expected outcome', v_bad);
  end if;
  if v_row.ndia_requested and length(btrim(coalesce(v_row.ndia_request_ref, ''))) = 0 then
    raise exception 'ndia_request_ref_required' using errcode = '22023';
  end if;

  update public.provider_reports
     set status = 'final', finalised_at = now(), finalised_by = v_uid, updated_at = now()
   where id = _report_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'provider_report_finalised', 'provider_report', _report_id,
          jsonb_build_object('client_id', v_row.client_id, 'recommendations', jsonb_array_length(v_row.recommendations)));
end $$;
revoke all on function public.finalise_provider_report(uuid) from public, anon;
grant execute on function public.finalise_provider_report(uuid) to authenticated;

-- =====================================================================================================
-- 5. Delete a draft (a final report is a record and stays)
-- =====================================================================================================
create or replace function public.delete_provider_report(_report_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid := public._provider_report_actor();
  v_uid uuid := auth.uid();
  v_row public.provider_reports;
begin
  select * into v_row from public.provider_reports where id = _report_id for update;
  if v_row.id is null or v_row.tenant_id is distinct from v_tenant then
    raise exception 'report_not_found' using errcode = '22023';
  end if;
  if v_row.status <> 'draft' then raise exception 'report_final' using errcode = '22023'; end if;
  delete from public.provider_reports where id = _report_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data)
  values (v_tenant, v_uid, 'provider_report_deleted', 'provider_report', _report_id,
          jsonb_build_object('client_id', v_row.client_id, 'title', v_row.title));
end $$;
revoke all on function public.delete_provider_report(uuid) from public, anon;
grant execute on function public.delete_provider_report(uuid) to authenticated;

-- =====================================================================================================
-- 6. Bill the writing time of a final report: one draft NDIS claim, once
-- =====================================================================================================
create or replace function public.bill_provider_report(
  _report_id uuid, _support_item_number text, _minutes integer, _kind text,
  _claim_date date default null, _unit_price numeric default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'ndis', 'pg_catalog'
as $$
declare
  v_tenant uuid := public._provider_report_actor();
  v_uid uuid := auth.uid();
  v_tz text := public.tenant_tz(v_tenant);
  v_today date := (now() at time zone public.tenant_tz(v_tenant))::date;
  v_row public.provider_reports;
  v_segment text;
  v_item ndis.papl_catalogue;
  v_claim_type text;
  v_region text;
  v_cap numeric;
  v_price numeric;
  v_qty numeric;
  v_claim uuid;
  v_date date;
begin
  select * into v_row from public.provider_reports where id = _report_id for update;
  if v_row.id is null or v_row.tenant_id is distinct from v_tenant then
    raise exception 'report_not_found' using errcode = '22023';
  end if;
  if v_row.status <> 'final' then raise exception 'report_not_final' using errcode = '22023'; end if;
  -- Once per report. A draft claim deleted before it was exported clears claim_id (on delete set null), and
  -- the time can then be claimed again on the right item. An exported claim cannot be deleted: the retention
  -- trigger (tg_claims_retention_delete, 20260910150000) refuses any claim with a claim_reference, submitted_at
  -- or payment_status, whatever its status.
  if v_row.claim_id is not null then
    raise exception 'report_already_billed' using errcode = '22023';
  end if;
  select c.segment into v_segment from public.clients c where c.id = v_row.client_id and c.tenant_id = v_tenant;
  if coalesce(v_segment, '') <> 'ndis' then raise exception 'client_not_ndis' using errcode = '22023'; end if;
  if _minutes is null or _minutes < 1 or _minutes > 1440 then
    raise exception 'minutes_invalid' using errcode = '22023';
  end if;
  -- The writing happened while the report was drafted: from the day it was first saved to the day it was
  -- finalised, in the organisation's own dates (the default is the day it was finalised).
  v_date := coalesce(_claim_date, (v_row.finalised_at at time zone v_tz)::date);
  if v_date < (v_row.created_at at time zone v_tz)::date or v_date > (v_row.finalised_at at time zone v_tz)::date
     or v_date > v_today then
    raise exception 'claim_date_invalid' using errcode = '22023';
  end if;

  select * into v_item
    from ndis.papl_catalogue c
   where c.item_number = btrim(coalesce(_support_item_number, ''))
     and c.effective_from <= v_date and (c.effective_to is null or c.effective_to >= v_date)
   order by c.effective_from desc
   limit 1;
  if v_item.id is null then raise exception 'item_not_in_catalogue' using errcode = '22023'; end if;
  if coalesce(v_item.unit, '') <> 'H' then raise exception 'item_not_hourly' using errcode = '22023'; end if;

  if _kind = 'non_face_to_face' then
    if not (coalesce(v_item.non_face_to_face, false) or v_item.item_number like '%\_NF' escape '\') then
      raise exception 'item_not_non_face_to_face' using errcode = '22023';
    end if;
    v_claim_type := 'NF2F';
  elsif _kind = 'ndia_requested' then
    if not v_row.ndia_requested then raise exception 'report_not_ndia_requested' using errcode = '22023'; end if;
    if not (v_item.item_number like '%\_RR' escape '\' or coalesce(v_item.item_name, '') ilike '%NDIA Requested Report%') then
      raise exception 'item_not_ndia_requested_report' using errcode = '22023';
    end if;
    v_claim_type := 'REPW';
  else
    raise exception 'kind_invalid' using errcode = '22023';
  end if;

  -- The price limit where the provider is (the claim gate prices these claim types there too).
  v_region := coalesce(public.ndis_claim_pricing_preview(v_row.client_id, v_date, v_claim_type, 'non_face_to_face',
                                                         null, null, null) ->> 'region', 'national');
  v_cap := public.ndis_price_cap(v_item.item_number, v_region, v_date);
  v_price := round(coalesce(_unit_price, v_cap), 2);
  if _unit_price is not null and v_price <= 0 then raise exception 'unit_price_invalid' using errcode = '22023'; end if;
  if v_price is null or v_price <= 0 then raise exception 'unit_price_required' using errcode = '22023'; end if;
  -- A known price limit is a hard limit here, whatever the organisation's claim gate mode.
  if v_cap is not null and v_price > v_cap then raise exception 'unit_price_above_limit' using errcode = '22023'; end if;
  v_qty := round(_minutes / 60.0, 2);

  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, hours, unit_price, total,
                                  claim_date, supports_delivered_from, supports_delivered_to, gst_code, status,
                                  claim_type, delivery_mode, notes)
  values (v_tenant, v_row.client_id, v_item.item_number, v_qty, v_qty, v_price, round(v_qty * v_price, 2),
          v_date, v_date, v_date, 'P2', 'draft', v_claim_type, 'non_face_to_face',
          format('Report writing: %s (%s minutes, provider report %s)', v_row.title, _minutes, left(v_row.id::text, 8)))
  returning id into v_claim;

  update public.provider_reports
     set claim_id = v_claim, writing_minutes = _minutes, billed_at = now(), billed_by = v_uid, updated_at = now()
   where id = _report_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'provider_report_billed', 'provider_report', _report_id,
          jsonb_build_object('claim_id', v_claim, 'support_item_number', v_item.item_number, 'claim_type', v_claim_type,
                             'minutes', _minutes, 'quantity', v_qty, 'unit_price', v_price));
  return v_claim;
end $$;
revoke all on function public.bill_provider_report(uuid, text, integer, text, date, numeric) from public, anon;
grant execute on function public.bill_provider_report(uuid, text, integer, text, date, numeric) to authenticated;

-- =====================================================================================================
-- 7. These audit rows are written only by the functions above: a signed-in user cannot insert a
--    look-alike. Appended in place, so no existing entry is lost (a later replacement must keep them).
-- =====================================================================================================
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
begin
  if position('''provider_report_billed''' in v_def) = 0 then
    v_new := replace(v_def, '''claim_outside_funding_periods'',',
                     '''claim_outside_funding_periods'', ''provider_report_saved'', ''provider_report_finalised'', '
                     '''provider_report_deleted'', ''provider_report_billed'',');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor claim_outside_funding_periods not found';
    end if;
    execute v_new;
  end if;
  if not (array['provider_report_saved', 'provider_report_finalised', 'provider_report_deleted', 'provider_report_billed']
          <@ public.audit_server_only_actions()) then
    raise exception 'provider report audit actions are not server-only';
  end if;
end $$;
