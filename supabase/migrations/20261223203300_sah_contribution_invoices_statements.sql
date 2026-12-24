-- Support at Home: each participant's own contribution rates, the monthly contribution invoice and the monthly
-- statement (S01). Builds on 20261223140100 (contributions priced at the service date).
--
-- THE RULES (Department of Health, Disability and Ageing, read 23 Dec 2026)
-- * Support at Home program manual v4.4 (Sep 2026), ch. 9: a participant's contribution rates are set by Services
--   Australia from an income and assets assessment and notified to the participant and the provider (9.5.1). Full
--   pensioners pay 0 / 5% / 17.5% (clinical / independence / everyday living); part pensioners and self-funded CSHC
--   holders a tapered rate between 5-50% and 17.5-80%; others 50% / 80%. Grandfathered HCP recipients pay the same
--   or less (0-25%). Once the lifetime cap is reached (Services Australia notifies) no further contributions are
--   paid. Providers collect contributions themselves, only after a service is delivered, and must record them in
--   the budget and the monthly statement; overpaid contributions must be refunded.
-- * ch. 17 (Aged Care Act 2024 s 155; Aged Care Rules 2025 ss 155-40, 155-45): a monthly statement, issued no
--   later than the last day of the following month, and a final statement when services stop. It must itemise:
--   the funding for the quarter, the funding available at the start of the month and remaining at its end, primary
--   supplements, carryover from the previous quarter, HCP unspent funds (transitioned HCP recipients); each service
--   (except care management) with its service-list name, the price charged, the date, the hours or units and the
--   government subsidy; care management as total hours or units; the participant contribution for each service and
--   the month's total; and adjustments or refunds from earlier months.
--   https://www.health.gov.au/resources/publications/support-at-home-program-manual-a-guide-for-registered-providers
--   https://www.health.gov.au/our-work/support-at-home/charging-for-support-at-home-services/support-at-home-participant-contributions
--
-- WHAT THIS ADDS
--   1. sah_participant_contribution_rates: each participant's independence and everyday-living rates, dated, as
--      Services Australia notified them (basis notice | interim | hardship | lifetime_cap_reached |
--      grandfathered). _sah_line_quote now uses the participant's rate in force on the service date before the
--      tenant's means-test-class table (which stays as the fallback). Clinical supports stay nil.
--   2. sah_contribution_adjustments: corrections to contributions already charged (e.g. a refund for personal care
--      delivered from 1 Oct 2026 that was charged the Independence rate). They go on the next statement and invoice.
--   3. sah_monthly_statements: one issued statement per participant per month (plus a final statement), holding
--      the figures and the exact HTML that was issued; sah_contribution_charges: the ledger of what each claim line
--      has been charged to the participant. Each statement charges, per line, the contribution the line carries now
--      less what the ledger holds, so a line added late, repriced, cancelled, rejected or moved is charged or
--      refunded on the next statement and nothing is charged twice. An adjustment recorded against a line counts as
--      charged on it; a line already sent with a contribution the rules do not give is charged what they give.
--      Charging starts at the organisation's charging start (sah_statement_settings, set once with
--      sah_set_contribution_charging_start): contributions before it were invoiced outside this ledger.
--      Contribution invoices and credit notes are locked to clients except their status (tg_sah_contribution_invoice_guard).
--   4. Staff RPCs: sah_set_participant_contribution_rate, sah_delete_participant_contribution_rate, sah_record_contribution_adjustment,
--      sah_statement_overview(month), sah_statement_preview(client, month), sah_issue_monthly_statement(client,
--      month, final, send_email), sah_monthly_statement_html(id). Portal RPCs (participant, or family with full
--      access): mportal_sah_statements(), mportal_sah_statement_html(id).
--   Issuing a statement raises the contribution invoice (SAHC, source_type 'sah_contribution', source_id the
--   statement) or, when the net is a refund, a credit note (SAHCR), for exactly the charges, corrections and
--   adjustments in its figures, and emails the statement to the participant's email on file when there is one. A
--   month cannot be issued while a delivered service in it has no claim line, a line has no contribution, or a draft or
--   validated line no longer matches the rules on its service date (reprice it first).
--
-- Funding figures come from the claim lines (the government subsidy is what the quarterly budget pays) and the
-- quarter's Support at Home buckets (provision_sah_quarter_budget, sah_carryover). Primary supplements, AT-HM
-- accounts and HCP unspent funds are not held by the platform yet: the statement says so rather than showing 0.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. Each participant's own contribution rates, dated
-- ---------------------------------------------------------------------------------------------
create table if not exists public.sah_participant_contribution_rates (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null references public.tenants (id) on delete cascade,
  client_id               uuid not null references public.clients (id) on delete cascade,
  effective_from          date not null,
  effective_to            date,
  independence_percent    numeric not null,
  everyday_living_percent numeric not null,
  basis                   text not null,
  reference               text,
  notes                   text,
  created_by              uuid,
  created_at              timestamptz not null default now(),
  constraint sah_pcr_pct_ck check (independence_percent between 0 and 100 and everyday_living_percent between 0 and 100),
  constraint sah_pcr_basis_ck check (basis in ('notice', 'interim', 'hardship', 'lifetime_cap_reached', 'grandfathered')),
  constraint sah_pcr_dates_ck check (effective_to is null or effective_to >= effective_from),
  constraint sah_pcr_cap_ck check (basis <> 'lifetime_cap_reached' or (independence_percent = 0 and everyday_living_percent = 0)),
  constraint sah_pcr_no_overlap exclude using gist (
    client_id with =, daterange(effective_from, effective_to, '[]') with &&)
);
comment on table public.sah_participant_contribution_rates is
  'A Support at Home participant''s own contribution rates (percent) for independence and everyday-living services, '
  'for services delivered between effective_from and effective_to, as Services Australia notified them. Used by '
  '_sah_line_quote before the tenant''s means-test-class table. Written through sah_set_participant_contribution_rate.';
create index if not exists sah_pcr_client_idx on public.sah_participant_contribution_rates (client_id, effective_from desc);

-- ---------------------------------------------------------------------------------------------
-- 2. Adjustments to contributions already charged
-- ---------------------------------------------------------------------------------------------
create table if not exists public.sah_contribution_adjustments (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants (id) on delete cascade,
  client_id     uuid not null references public.clients (id) on delete cascade,
  claim_id      uuid references public.aged_care_claims (id) on delete set null,
  amount        numeric not null,
  reason        text not null,
  statement_id  uuid,
  invoice_id    uuid references public.invoices (id) on delete set null,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  constraint sah_adj_amount_ck check (amount <> 0 and amount = round(amount, 2)),
  constraint sah_adj_reason_ck check (length(btrim(reason)) >= 5)
);
comment on table public.sah_contribution_adjustments is
  'A correction to a participant contribution already charged: negative = a refund or credit (e.g. personal care '
  'from 1 Oct 2026 charged at the Independence rate), positive = an amount under-charged. Shown on the next monthly '
  'statement and settled on its contribution invoice. Written through sah_record_contribution_adjustment.';
create index if not exists sah_adj_open_idx on public.sah_contribution_adjustments (client_id) where statement_id is null;

-- ---------------------------------------------------------------------------------------------
-- 3. Issued monthly statements, and the ledger of contributions charged per claim line
-- ---------------------------------------------------------------------------------------------
create table if not exists public.sah_monthly_statements (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants (id) on delete cascade,
  client_id             uuid not null references public.clients (id) on delete cascade,
  period_month          date not null,
  is_final              boolean not null default false,
  payload               jsonb not null,
  html                  text not null,
  contribution_total    numeric not null,
  subsidy_total         numeric not null,
  adjustments_total     numeric not null,
  invoice_total         numeric not null default 0,
  invoice_id            uuid references public.invoices (id) on delete set null,
  emailed_to            text,
  email_message_id      text,
  email_skipped_reason  text,
  issued_by             uuid,
  issued_at             timestamptz not null default now(),
  constraint sah_ms_month_ck check (period_month = date_trunc('month', period_month)::date),
  constraint sah_ms_uniq unique (client_id, period_month, is_final)
);
comment on table public.sah_monthly_statements is
  'Support at Home monthly statements as issued (program manual ch. 17): the figures (payload), the exact HTML the '
  'participant was given, the contribution invoice or credit note and the email. Written only by sah_issue_monthly_statement.';
alter table public.sah_contribution_adjustments
  drop constraint if exists sah_adj_statement_fk,
  add constraint sah_adj_statement_fk foreign key (statement_id) references public.sah_monthly_statements (id) on delete set null;

-- What has been charged to a participant for each claim line. A statement charges, per line, the contribution the line
-- carries now less what this ledger already holds for it, so a line added late, repriced, cancelled, rejected, moved
-- to another participant or to another month is charged or refunded on the next statement, never twice.
create table if not exists public.sah_contribution_charges (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants (id) on delete cascade,
  client_id       uuid not null references public.clients (id) on delete cascade,
  claim_id        uuid not null references public.aged_care_claims (id) on delete restrict,
  statement_id    uuid not null references public.sah_monthly_statements (id) on delete restrict,
  invoice_id      uuid references public.invoices (id) on delete set null,
  amount          numeric not null,
  expected_after  numeric not null,
  kind            text not null,
  created_at      timestamptz not null default now(),
  constraint sah_cc_kind_ck check (kind in ('charge', 'correction')),
  constraint sah_cc_amount_ck check (amount <> 0)
);
comment on table public.sah_contribution_charges is
  'Ledger of Support at Home participant contributions charged per claim line (positive) or refunded (negative), '
  'with the statement and invoice they were on. A claim line that has been charged cannot be deleted. Written only '
  'by sah_issue_monthly_statement.';
create index if not exists sah_cc_claim_idx on public.sah_contribution_charges (claim_id, client_id);
create index if not exists sah_cc_client_idx on public.sah_contribution_charges (client_id);

-- The month from which an organisation charges contributions through these statements. Fixed once anything has
-- been charged: contributions for services before it were invoiced outside this ledger and are never charged here.
create table if not exists public.sah_statement_settings (
  tenant_id      uuid primary key references public.tenants (id) on delete cascade,
  charging_from  date not null,
  set_by         uuid,
  set_at         timestamptz not null default now(),
  constraint sah_ss_month_ck check (charging_from = date_trunc('month', charging_from)::date)
);
comment on table public.sah_statement_settings is
  'The month from which an organisation charges Support at Home contributions through monthly statements '
  '(sah_set_contribution_charging_start). Lines delivered before it are never charged by the statements.';
alter table public.sah_statement_settings enable row level security;
drop policy if exists sah_ss_staff_read on public.sah_statement_settings;
create policy sah_ss_staff_read on public.sah_statement_settings for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke all on public.sah_statement_settings from anon;
revoke insert, update, delete, truncate, references, trigger on public.sah_statement_settings from authenticated;
grant select on public.sah_statement_settings to authenticated;

-- Staff of the organisation read these; nobody writes them directly (the RPCs below do, and audit it).
alter table public.sah_participant_contribution_rates enable row level security;
alter table public.sah_contribution_adjustments enable row level security;
alter table public.sah_monthly_statements enable row level security;
drop policy if exists sah_pcr_staff_read on public.sah_participant_contribution_rates;
create policy sah_pcr_staff_read on public.sah_participant_contribution_rates for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
drop policy if exists sah_adj_staff_read on public.sah_contribution_adjustments;
create policy sah_adj_staff_read on public.sah_contribution_adjustments for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
drop policy if exists sah_ms_staff_read on public.sah_monthly_statements;
create policy sah_ms_staff_read on public.sah_monthly_statements for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke all on public.sah_participant_contribution_rates, public.sah_contribution_adjustments, public.sah_monthly_statements from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.sah_participant_contribution_rates, public.sah_contribution_adjustments, public.sah_monthly_statements from authenticated;
grant select on public.sah_participant_contribution_rates, public.sah_contribution_adjustments, public.sah_monthly_statements to authenticated;
alter table public.sah_contribution_charges enable row level security;
drop policy if exists sah_cc_staff_read on public.sah_contribution_charges;
create policy sah_cc_staff_read on public.sah_contribution_charges for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke all on public.sah_contribution_charges from anon;
revoke insert, update, delete, truncate, references, trigger on public.sah_contribution_charges from authenticated;
grant select on public.sah_contribution_charges to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. _sah_line_quote: the participant's own rate on the service date first (patched in place, so the
--    20261223140100 definition stays the one source; each anchor must be found)
-- ---------------------------------------------------------------------------------------------
do $$
declare
  -- CRLF normalised first: the anchors below span lines, and stored function text can carry CRLF line endings.
  v_def text := replace(pg_get_functiondef('public._sah_line_quote(uuid,uuid,text,date,numeric,numeric)'::regprocedure),
                        E'\r\n', E'\n');
  v_new text := v_def;
  v_step text;
begin
  if position('sah_participant_contribution_rates' in v_def) > 0 then
    return;  -- already patched
  end if;

  v_step := replace(v_new, '  v_total   numeric;
begin', '  v_total   numeric;
  v_own     boolean := false;
begin');
  if v_step = v_new then raise exception '_sah_line_quote patch: declare anchor not found'; end if;
  v_new := v_step;

  v_step := replace(v_new, '  elsif v_ccat in (''independence'', ''everyday_living'') then
    select c.means_test_class into v_class', '  elsif v_ccat in (''independence'', ''everyday_living'') then
    -- The participant''s own rate in force on the service date, as Services Australia notified it, wins over
    -- the tenant''s means-test-class table (20261223203300).
    select case v_ccat when ''independence'' then pr.independence_percent else pr.everyday_living_percent end
      into v_pct
      from public.sah_participant_contribution_rates pr
     where pr.tenant_id = _tenant_id
       and pr.client_id = _client_id
       and pr.effective_from <= _service_date
       and (pr.effective_to is null or pr.effective_to >= _service_date)
     order by pr.effective_from desc
     limit 1;
    v_own := found;
  end if;
  if v_ccat in (''independence'', ''everyday_living'') and not v_own then
    select c.means_test_class into v_class');
  if v_step = v_new then raise exception '_sah_line_quote patch: rate anchor not found'; end if;
  v_new := v_step;

  v_step := replace(v_new, 'when v_ccat <> ''clinical'' and nullif(btrim(v_class), '''') is null then ''no_means_test_class''',
                           'when v_ccat <> ''clinical'' and not v_own and nullif(btrim(v_class), '''') is null then ''no_means_test_class''');
  if v_step = v_new then raise exception '_sah_line_quote patch: problem anchor not found'; end if;
  v_new := v_step;

  execute v_new;
end $$;
comment on function public._sah_line_quote(uuid, uuid, text, date, numeric, numeric) is
  'Internal. One Support at Home line priced at its service date: the tenant''s price row in force that day '
  '(by service code, then category), unit price capped, the contribution category that day (an untyped row in a '
  'category a service type moves in or out of that day cannot be priced: service_type_needed), the participant''s '
  'own rate that day (sah_participant_contribution_rates), else the tenant''s rate for their means-test class '
  '(clinical: 0), contribution and subsidy, and the first problem that stops it being claimable (contribution NULL '
  'when it cannot be determined).';
revoke all on function public._sah_line_quote(uuid, uuid, text, date, numeric, numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Writing rates and adjustments (staff, audited)
-- ---------------------------------------------------------------------------------------------
create or replace function public.sah_set_participant_contribution_rate(
  _client_id uuid, _effective_from date, _independence_percent numeric, _everyday_living_percent numeric,
  _basis text, _reference text default null, _notes text default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_client_tenant uuid;
  v_prev record;
  v_next date;
  v_id uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select c.tenant_id into v_client_tenant from public.clients c where c.id = _client_id;
  if v_tenant is null or v_client_tenant is distinct from v_tenant then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  if _effective_from is null then raise exception 'effective_from_required' using errcode = '22023'; end if;
  if _basis = 'lifetime_cap_reached' then
    _independence_percent := 0;
    _everyday_living_percent := 0;
  end if;

  -- A later period already recorded bounds this one; the period running on the new date ends the day before.
  select min(r.effective_from) into v_next from public.sah_participant_contribution_rates r
   where r.client_id = _client_id and r.effective_from > _effective_from;
  if exists (select 1 from public.sah_participant_contribution_rates r
              where r.client_id = _client_id and r.effective_from = _effective_from) then
    raise exception 'a rate already starts on that date' using errcode = '23505';
  end if;
  select r.* into v_prev from public.sah_participant_contribution_rates r
   where r.client_id = _client_id and r.effective_from < _effective_from
     and (r.effective_to is null or r.effective_to >= _effective_from)
   order by r.effective_from desc limit 1;
  if v_prev.id is not null then
    update public.sah_participant_contribution_rates set effective_to = _effective_from - 1 where id = v_prev.id;
  end if;

  insert into public.sah_participant_contribution_rates
    (tenant_id, client_id, effective_from, effective_to, independence_percent, everyday_living_percent, basis,
     reference, notes, created_by)
  values (v_tenant, _client_id, _effective_from, case when v_next is not null then v_next - 1 end,
          _independence_percent, _everyday_living_percent, _basis, nullif(btrim(_reference), ''), nullif(btrim(_notes), ''), v_uid)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'sah_contribution_rate_set', 'clients', _client_id,
          case when v_prev.id is not null then jsonb_build_object('id', v_prev.id, 'effective_to', v_prev.effective_to) end,
          jsonb_build_object('id', v_id, 'effective_from', _effective_from, 'independence_percent', _independence_percent,
                             'everyday_living_percent', _everyday_living_percent, 'basis', _basis, 'reference', _reference));
  return v_id;
end;
$$;
comment on function public.sah_set_participant_contribution_rate(uuid, date, numeric, numeric, text, text, text) is
  'Record a Support at Home participant''s contribution rates from a date (Services Australia notice, interim, '
  'hardship, lifetime cap reached = 0, or grandfathered). The period running on that date ends the day before; a '
  'later period already recorded bounds the new one. Audited (sah_contribution_rate_set). Managers and administrators.';

-- Remove a rate recorded in error (a typo, the wrong notice). The period it closed is reopened to where it ended, so
-- the dates it covered fall back to what applied before. Audited.
create or replace function public.sah_delete_participant_contribution_rate(_rate_id uuid, _reason text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  r public.sah_participant_contribution_rates%rowtype;
  v_prev uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select * into r from public.sah_participant_contribution_rates where id = _rate_id for update;
  if r.id is null or r.tenant_id is distinct from v_tenant then
    raise exception 'rate not found in your organisation' using errcode = '42501';
  end if;
  if length(btrim(coalesce(_reason, ''))) < 5 then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  perform 1 from public.clients c where c.id = r.client_id for update;

  delete from public.sah_participant_contribution_rates where id = r.id;
  select p.id into v_prev from public.sah_participant_contribution_rates p
   where p.client_id = r.client_id and p.effective_to = r.effective_from - 1;
  if v_prev is not null then
    update public.sah_participant_contribution_rates set effective_to = r.effective_to where id = v_prev;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'sah_contribution_rate_deleted', 'clients', r.client_id, to_jsonb(r),
          jsonb_build_object('reason', btrim(_reason), 'reopened', v_prev));
end;
$$;
comment on function public.sah_delete_participant_contribution_rate(uuid, text) is
  'Remove a Support at Home participant contribution rate recorded in error, reopening the period it closed. Audited '
  '(sah_contribution_rate_deleted). Managers and administrators.';

create or replace function public.sah_set_contribution_charging_start(_from date)
returns date
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_month date := date_trunc('month', _from)::date;
  v_old date;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'not authorised' using errcode = '42501'; end if;
  if _from is null then raise exception 'month_required' using errcode = '22023'; end if;
  perform 1 from public.tenants t where t.id = v_tenant for update;
  if exists (select 1 from public.sah_contribution_charges ch where ch.tenant_id = v_tenant)
     or exists (select 1 from public.sah_monthly_statements st where st.tenant_id = v_tenant) then
    raise exception 'charging_start_locked: statements have already been issued' using errcode = '23514';
  end if;
  select ss.charging_from into v_old from public.sah_statement_settings ss where ss.tenant_id = v_tenant;
  insert into public.sah_statement_settings (tenant_id, charging_from, set_by)
  values (v_tenant, v_month, v_uid)
  on conflict (tenant_id) do update set charging_from = excluded.charging_from, set_by = excluded.set_by, set_at = now();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'sah_contribution_charging_start_set', 'tenants', v_tenant,
          case when v_old is not null then jsonb_build_object('charging_from', v_old) end,
          jsonb_build_object('charging_from', v_month));
  return v_month;
end;
$$;
comment on function public.sah_set_contribution_charging_start(date) is
  'Set the month from which the organisation charges Support at Home contributions through monthly statements. '
  'Refused once a statement has been issued (it would charge, or stop charging, services already settled). Audited '
  '(sah_contribution_charging_start_set). Managers and administrators.';

create or replace function public.sah_record_contribution_adjustment(_claim_id uuid, _amount numeric, _reason text, _client_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_client uuid;
  v_client_tenant uuid;
  v_id uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if _claim_id is not null then
    select a.client_id, a.tenant_id into v_client, v_client_tenant from public.aged_care_claims a where a.id = _claim_id;
    if _client_id is not null and _client_id is distinct from v_client then
      raise exception 'the claim is for another participant' using errcode = '22023';
    end if;
  else
    v_client := _client_id;
    select c.tenant_id into v_client_tenant from public.clients c where c.id = _client_id;
  end if;
  if v_tenant is null or v_client is null or v_client_tenant is distinct from v_tenant then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  if _amount is null or _amount = 0 or _amount <> round(_amount, 2) then
    raise exception 'amount must be a non-zero amount in cents' using errcode = '22023';
  end if;
  if length(btrim(coalesce(_reason, ''))) < 5 then
    raise exception 'a reason is required' using errcode = '22023';
  end if;

  -- The participant row is the lock a statement issue takes first: an adjustment is either in its figures or waits.
  perform 1 from public.clients c where c.id = v_client for update;
  insert into public.sah_contribution_adjustments (tenant_id, client_id, claim_id, amount, reason, created_by)
  values (v_tenant, v_client, _claim_id, _amount, btrim(_reason), v_uid)
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'sah_contribution_adjusted', 'clients', v_client,
          jsonb_build_object('id', v_id, 'claim_id', _claim_id, 'amount', _amount, 'reason', btrim(_reason)));
  return v_id;
end;
$$;
comment on function public.sah_record_contribution_adjustment(uuid, numeric, text, uuid) is
  'Record a correction to a participant contribution already charged (negative = refund or credit), for a claim '
  'line or for the participant. It goes on the next monthly statement and contribution invoice. Audited '
  '(sah_contribution_adjusted). Managers and administrators.';

-- ---------------------------------------------------------------------------------------------
-- 6. The statement: figures and HTML (internal), preview, overview, issue
-- ---------------------------------------------------------------------------------------------
create or replace function public._sah_service_name(_tenant_id uuid, _service_code text, _service_type text, _on date)
returns text
language sql
stable
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(
    (select g.service_name from public.sah_price_guide g
      where g.tenant_id = _tenant_id and lower(btrim(g.service_code)) = lower(btrim(_service_code))
        and g.effective_from <= _on and (g.effective_to is null or g.effective_to >= _on)
      order by g.effective_from desc limit 1),
    (select t.name from public.sah_service_types t where t.code = _service_type),
    _service_code);
$$;
revoke all on function public._sah_service_name(uuid, text, text, date) from public, anon, authenticated;

create or replace function public._sah_statement_payload(_client_id uuid, _month date, _final boolean default false,
                                                         _light boolean default false)
returns jsonb
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_from date := date_trunc('month', _month)::date;
  v_to date := (date_trunc('month', _month) + interval '1 month - 1 day')::date;
  v_q date := date_trunc('quarter', _month)::date;
  v_floor date;
  v_client record;
  v_provider text;
  v_alloc numeric; v_care_alloc numeric; v_carry numeric;
  v_spent_before numeric; v_spent_month numeric;
  v_services jsonb; v_care jsonb; v_adj jsonb; v_charges jsonb;
  v_contrib numeric; v_subsidy numeric; v_adj_total numeric;
  v_month_charges numeric; v_corrections numeric; v_already numeric;
  v_unclaimed int; v_unpriced int; v_reprice int; v_rejected int; v_sent_mismatch int; v_awaiting int;
  v_no_start boolean;
  v_scan_from date;
begin
  select c.id, c.tenant_id, c.name, c.aged_care_number_mask into v_client from public.clients c where c.id = _client_id;
  if v_client.id is null then
    return null;
  end if;
  select t.name into v_provider from public.tenants t where t.id = v_client.tenant_id;

  -- The quarter's Support at Home funding (provision_sah_quarter_budget): services + care management; the
  -- service allocation already includes any carryover sah_carryover added.
  select sum(b.allocated_amount), sum(b.allocated_amount) filter (where b.category_code = 'sah_care_management')
    into v_alloc, v_care_alloc
    from public.funding_buckets b
   where b.client_id = _client_id and b.tenant_id = v_client.tenant_id and b.effective_from = v_q
     and b.category_code in ('sah_service', 'sah_care_management');
  select sum((l.new_data->>'carried_over')::numeric) into v_carry
    from public.audit_logs l
   where l.tenant_id = v_client.tenant_id and l.action = 'sah_carryover' and l.entity_id = _client_id
     and (l.new_data->>'to_quarter')::date = v_q;

  -- The subsidy is what the quarterly budget pays (the participant's contribution is paid by them).
  select coalesce(sum(a.subsidy_amount) filter (where a.service_date_from < v_from), 0),
         coalesce(sum(a.subsidy_amount) filter (where a.service_date_from between v_from and v_to), 0)
    into v_spent_before, v_spent_month
    from public.aged_care_claims a
   where a.client_id = _client_id and a.tenant_id = v_client.tenant_id
     and a.status not in ('cancelled', 'rejected')
     and a.service_date_from >= v_q and a.service_date_from <= v_to;

  -- Contributions are charged from the organisation's charging start on (sah_statement_settings): anything delivered
  -- before it was invoiced outside this ledger, and is never charged here. Without a start nothing can be issued.
  select ss.charging_from into v_floor from public.sah_statement_settings ss where ss.tenant_id = v_client.tenant_id;
  v_no_start := v_floor is null;
  v_floor := coalesce(v_floor, v_from);
  -- The full scan (every line since the start, each checked at its service date) is for preview and issue; the
  -- overview's light pass looks at the month's lines only.
  v_scan_from := case when coalesce(_light, false) then greatest(v_floor, v_from) else v_floor end;

  -- Each service in the month except care management (shown as a total below).
  select coalesce(jsonb_agg(jsonb_build_object(
           'claim_id', a.id, 'date', a.service_date_from,
           'service', public._sah_service_name(a.tenant_id, a.service_code, a.sah_service_type, a.service_date_from),
           'category', a.service_category, 'quantity', a.quantity, 'unit', a.unit, 'unit_price', a.unit_price,
           'price', a.total, 'subsidy', a.subsidy_amount, 'contribution', a.participant_contribution)
           order by a.service_date_from, a.claim_reference, a.id), '[]'::jsonb),
         coalesce(sum(a.participant_contribution), 0),
         coalesce(sum(a.subsidy_amount), 0)
    into v_services, v_contrib, v_subsidy
    from public.aged_care_claims a
   where a.client_id = _client_id and a.tenant_id = v_client.tenant_id
     and a.status not in ('cancelled', 'rejected')
     and a.service_date_from between v_from and v_to
     and coalesce(a.sah_service_type, '') not in ('care_management', 'restorative_care_management');

  select jsonb_build_object('quantity', coalesce(sum(a.quantity), 0), 'unit', min(a.unit),
                            'subsidy', coalesce(sum(a.subsidy_amount), 0), 'lines', count(*))
    into v_care
    from public.aged_care_claims a
   where a.client_id = _client_id and a.tenant_id = v_client.tenant_id
     and a.status not in ('cancelled', 'rejected')
     and a.service_date_from between v_from and v_to
     and a.sah_service_type in ('care_management', 'restorative_care_management');

  -- What is still to charge or refund, per claim line: the contribution the line carries now (nil once cancelled,
  -- rejected, moved to another participant, or outside the charged period) less what this participant has been
  -- charged for it so far. A line of this month never charged before is a charge; anything else is a correction.
  -- Lines dated after the period are left to a later statement (issuing an earlier month never refunds them).
  with scope as (
    select a.id from public.aged_care_claims a
     where a.client_id = _client_id and a.tenant_id = v_client.tenant_id
       and a.service_date_from between v_floor and v_to
    union
    select ch.claim_id from public.sah_contribution_charges ch where ch.client_id = _client_id
  ), base as (
    -- charged: the ledger for this line and participant, plus any adjustment recorded against the line (a refund
    -- already given by hand is not given again by the ledger).
    -- rules_expected: for a line already sent with a contribution the rules on its service date do not give, the
    -- contribution they do give (the participant is charged that, whatever was lodged).
    select a.id, a.tenant_id, a.client_id, a.service_code, a.sah_service_type, a.service_date_from, a.quantity, a.unit,
           a.status, a.participant_contribution, a.total, a.subsidy_amount,
           coalesce((select sum(ch.amount) from public.sah_contribution_charges ch
                      where ch.claim_id = a.id and ch.client_id = _client_id), 0)
           + coalesce((select sum(j.amount) from public.sah_contribution_adjustments j
                        where j.claim_id = a.id and j.client_id = _client_id), 0) as charged,
           case when not coalesce(_light, false) and a.status in ('exported', 'submitted', 'paid') then
             (select k.expected_contribution from public._sah_claim_check(a.id) k where k.contribution_mismatch) end as rules_expected
      from public.aged_care_claims a
      join scope s on s.id = a.id
     where a.service_date_from <= v_to
  ), lines as (
    select b.*,
           case when b.client_id = _client_id and b.status not in ('cancelled', 'rejected')
                     and (b.service_date_from >= v_floor or b.charged <> 0)
                then coalesce(b.rules_expected, b.participant_contribution, 0) else 0 end as expected
      from base b
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'claim_id', l.id, 'date', l.service_date_from,
           'service', public._sah_service_name(l.tenant_id, l.service_code, l.sah_service_type, l.service_date_from),
           'quantity', l.quantity, 'unit', l.unit, 'status', l.status, 'price', l.total, 'subsidy', l.subsidy_amount,
           'expected', l.expected, 'charged', l.charged, 'amount', l.expected - l.charged,
           'kind', case when l.charged = 0 and l.service_date_from between v_from and v_to then 'charge' else 'correction' end)
           order by l.service_date_from, l.id) filter (where l.expected <> l.charged), '[]'::jsonb),
         coalesce(sum(l.expected - l.charged) filter (where l.charged = 0 and l.service_date_from between v_from and v_to), 0),
         coalesce(sum(l.expected - l.charged) filter (where not (l.charged = 0 and l.service_date_from between v_from and v_to)), 0),
         coalesce(sum(l.charged) filter (where l.service_date_from between v_from and v_to), 0)
    into v_charges, v_month_charges, v_corrections, v_already
    from lines l;

  -- Adjustments not yet on a statement.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', j.id, 'amount', j.amount, 'reason', j.reason, 'claim_id', j.claim_id,
           'service', case when a.id is not null then public._sah_service_name(a.tenant_id, a.service_code, a.sah_service_type, a.service_date_from) end,
           'service_date', a.service_date_from, 'recorded', j.created_at::date)
           order by j.created_at, j.id), '[]'::jsonb),
         coalesce(sum(j.amount), 0)
    into v_adj, v_adj_total
    from public.sah_contribution_adjustments j
    left join public.aged_care_claims a on a.id = j.claim_id
   where j.client_id = _client_id and j.tenant_id = v_client.tenant_id and j.statement_id is null;

  -- What stops the statement being issued, and what it should say it leaves out.
  select count(*) into v_unclaimed
    from public.service_records sr
   where sr.client_id = _client_id and sr.tenant_id = v_client.tenant_id
     and sr.status in ('approved', 'invoiced')
     and sr.service_date between v_from and v_to
     and not exists (select 1 from public.aged_care_claims a where a.service_record_id = sr.id and a.status <> 'cancelled');
  select count(*) into v_awaiting
    from public.service_records sr
   where sr.client_id = _client_id and sr.tenant_id = v_client.tenant_id
     and sr.status in ('draft', 'pending_validation')
     and sr.service_date between v_from and v_to;
  select count(*) filter (where a.participant_contribution is null or a.subsidy_amount is null),
         count(*) filter (where a.status in ('draft', 'validated') and a.participant_contribution is not null
                            and (k.contribution_mismatch or k.category_mismatch or k.problem is not null)),
         count(*) filter (where a.status in ('exported', 'submitted', 'paid') and k.contribution_mismatch),
         count(*) filter (where a.status = 'rejected' and a.service_date_from between v_from and v_to)
    into v_unpriced, v_reprice, v_sent_mismatch, v_rejected
    from public.aged_care_claims a
    cross join lateral public._sah_claim_check(a.id) k
   where a.client_id = _client_id and a.tenant_id = v_client.tenant_id
     and a.status <> 'cancelled'
     and a.service_date_from between v_scan_from and v_to;

  return jsonb_build_object(
    'client', jsonb_build_object('id', v_client.id, 'name', v_client.name, 'aged_care_id', v_client.aged_care_number_mask),
    'provider', v_provider,
    'period', jsonb_build_object('month', v_from, 'from', v_from, 'to', v_to, 'final', coalesce(_final, false),
                                 'charged_from', v_floor, 'issue_by', (v_from + interval '2 months - 1 day')::date),
    'funding', case when v_alloc is null then null else jsonb_build_object(
        'quarter_start', v_q, 'quarter_end', (v_q + interval '3 months - 1 day')::date,
        'quarterly_funding', v_alloc, 'care_management_reserve', coalesce(v_care_alloc, 0),
        'carryover', coalesce(v_carry, 0),
        'available_at_start', v_alloc - v_spent_before,
        'used_in_month', v_spent_month,
        'remaining_at_end', v_alloc - v_spent_before - v_spent_month) end,
    'services', v_services,
    'care_management', v_care,
    'charges', v_charges,
    'adjustments', v_adj,
    'totals', jsonb_build_object('contribution', v_contrib, 'subsidy', v_subsidy, 'already_invoiced', v_already,
                                 'month_charges', v_month_charges, 'corrections', v_corrections,
                                 'adjustments', v_adj_total, 'to_invoice', v_month_charges + v_corrections + v_adj_total),
    'blockers', jsonb_build_object('unclaimed_services', v_unclaimed, 'unpriced_lines', v_unpriced,
                                   'lines_need_reprice', v_reprice, 'charging_start_not_set', v_no_start,
                                   'before_charging_start', not v_no_start and v_from < v_floor),
    'warnings', jsonb_build_object('rejected_lines', v_rejected, 'sent_lines_mismatch', v_sent_mismatch,
                                   'services_awaiting_approval', v_awaiting));
end;
$$;
comment on function public._sah_statement_payload(uuid, date, boolean, boolean) is
  'Internal. The figures of a Support at Home monthly statement (program manual ch. 17) for a participant and month: '
  'funding from the quarter''s buckets and the claim lines'' subsidy, the month''s services, care management, what is '
  'still to charge or refund per claim line against sah_contribution_charges and claim-linked adjustments (from the organisation''s charging '
  'start on), the open adjustments, blockers and warnings. _light (the overview) checks only the month''s lines.';
revoke all on function public._sah_statement_payload(uuid, date, boolean, boolean) from public, anon, authenticated;

create or replace function public._sah_statement_html(_p jsonb)
returns text
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_rows text := '';
  v_corr text := '';
  v_adj text := '';
  s jsonb;
  f jsonb := nullif(_p->'funding', 'null'::jsonb);  -- JSON null (no budget recorded) is not SQL NULL
  t jsonb := _p->'totals';
  d date;
  v_title text;
  v_due numeric;
begin
  for s in select * from jsonb_array_elements(coalesce(_p->'services', '[]'::jsonb)) loop
    v_rows := v_rows || '<tr><td>' || to_char((s->>'date')::date, 'FMDD Mon YYYY') || '</td><td>'
      || public._html_escape(s->>'service') || '</td><td style="text-align:right">'
      || public._html_escape(coalesce(trim_scale((s->>'quantity')::numeric)::text, '') || ' ' || coalesce(s->>'unit', '')) || '</td><td style="text-align:right">'
      || public._pm_money((s->>'price')::numeric) || '</td><td style="text-align:right">'
      || public._pm_money((s->>'subsidy')::numeric) || '</td><td style="text-align:right">'
      || public._pm_money((s->>'contribution')::numeric) || '</td></tr>';
  end loop;
  for s in select * from jsonb_array_elements(coalesce(_p->'charges', '[]'::jsonb)) loop
    if s->>'kind' = 'correction' then
      v_corr := v_corr || '<tr><td>' || to_char((s->>'date')::date, 'FMDD Mon YYYY') || '</td><td>' || public._html_escape(s->>'service')
        || '</td><td style="text-align:right">' || public._html_escape(coalesce(trim_scale((s->>'quantity')::numeric)::text, '') || ' ' || coalesce(s->>'unit', ''))
        || '</td><td style="text-align:right">' || public._pm_money((s->>'price')::numeric)
        || '</td><td style="text-align:right">' || public._pm_money((s->>'subsidy')::numeric)
        || '</td><td>' || case when (s->>'charged')::numeric = 0 then 'Not charged before'
                               else 'Charged ' || public._pm_money((s->>'charged')::numeric) || ' before, now '
                                    || public._pm_money((s->>'expected')::numeric) end
        || '</td><td style="text-align:right">' || public._pm_money((s->>'amount')::numeric) || '</td></tr>';
    end if;
  end loop;
  for s in select * from jsonb_array_elements(coalesce(_p->'adjustments', '[]'::jsonb)) loop
    v_adj := v_adj || '<tr><td>' || public._html_escape(coalesce(s->>'service', 'Contribution adjustment'))
      || coalesce(' (' || to_char((s->>'service_date')::date, 'FMDD Mon YYYY') || ')', '') || '</td><td>'
      || public._html_escape(s->>'reason') || '</td><td style="text-align:right">'
      || public._pm_money((s->>'amount')::numeric) || '</td></tr>';
  end loop;
  d := (_p->'period'->>'month')::date;
  v_title := case when (_p->'period'->>'final')::boolean then 'final statement' else 'monthly statement' end;
  v_due := (t->>'to_invoice')::numeric;

  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111">'
    || '<h2 style="margin:0 0 4px">Support at Home ' || v_title || ': ' || to_char(d, 'FMMonth YYYY') || '</h2>'
    || '<p style="margin:0 0 12px">' || public._html_escape(_p->'client'->>'name')
    || coalesce(' &middot; Aged care ID ' || public._html_escape(nullif(_p->'client'->>'aged_care_id', '')), '')
    || ' &middot; ' || public._html_escape(coalesce(_p->>'provider', 'Your provider')) || '</p>'
    || '<h3>Your funding</h3>'
    || case when f is null then '<p>No quarterly Support at Home budget is recorded for this quarter.</p>'
       else '<table cellpadding="4" style="border-collapse:collapse">'
         || '<tr><td>Funding for the quarter (' || to_char((f->>'quarter_start')::date, 'FMDD Mon') || ' to '
         || to_char((f->>'quarter_end')::date, 'FMDD Mon YYYY') || ')</td><td style="text-align:right">' || public._pm_money((f->>'quarterly_funding')::numeric) || '</td></tr>'
         || '<tr><td>of which care management</td><td style="text-align:right">' || public._pm_money((f->>'care_management_reserve')::numeric) || '</td></tr>'
         || '<tr><td>Carried over from the previous quarter (included above)</td><td style="text-align:right">' || public._pm_money((f->>'carryover')::numeric) || '</td></tr>'
         || '<tr><td>Available at the start of the month</td><td style="text-align:right">' || public._pm_money((f->>'available_at_start')::numeric) || '</td></tr>'
         || '<tr><td>Government subsidy used this month</td><td style="text-align:right">' || public._pm_money((f->>'used_in_month')::numeric) || '</td></tr>'
         || '<tr><td><strong>Remaining at the end of the month</strong></td><td style="text-align:right"><strong>' || public._pm_money((f->>'remaining_at_end')::numeric) || '</strong></td></tr>'
         || '</table>' end
    || '<p style="font-size:11px;color:#555">Not held by your provider''s system yet, so not shown: primary supplements, '
    || 'assistive technology and home modifications accounts, and Home Care Package unspent funds.</p>'
    || '<h3>Services delivered</h3>'
    || case when v_rows = '' then '<p>No services were delivered this month.</p>'
       else '<table cellpadding="4" style="border-collapse:collapse"><tr><th align="left">Date</th><th align="left">Service</th>'
         || '<th align="right">Hours/units</th><th align="right">Price</th><th align="right">Government subsidy</th>'
         || '<th align="right">Your contribution</th></tr>' || v_rows || '</table>' end
    || case when coalesce((_p->'care_management'->>'lines')::int, 0) > 0
       then '<p>Care management: ' || public._html_escape(trim_scale((_p->'care_management'->>'quantity')::numeric)::text) || ' '
         || public._html_escape(coalesce(_p->'care_management'->>'unit', 'units')) || ' this month (no contribution).</p>'
       else '' end
    || case when v_corr = '' then ''
       else '<h3>Corrections and late charges for earlier services</h3><table cellpadding="4" style="border-collapse:collapse">'
         || '<tr><th align="left">Date</th><th align="left">Service</th><th align="right">Hours/units</th><th align="right">Price</th>'
         || '<th align="right">Government subsidy</th><th align="left">Change</th><th align="right">Amount</th></tr>' || v_corr || '</table>' end
    || case when v_adj = '' then ''
       else '<h3>Adjustments and refunds</h3><table cellpadding="4" style="border-collapse:collapse">'
         || '<tr><th align="left">Service</th><th align="left">Reason</th><th align="right">Amount</th></tr>' || v_adj || '</table>' end
    || '<h3>Your contribution</h3>'
    || '<p>Contributions for this month''s services: ' || public._pm_money((t->>'contribution')::numeric) || '.</p>'
    || '<table cellpadding="4" style="border-collapse:collapse">'
    || '<tr><td>Charged on this statement for this month''s services</td><td style="text-align:right">' || public._pm_money((t->>'month_charges')::numeric) || '</td></tr>'
    || case when (t->>'corrections')::numeric <> 0
       then '<tr><td>Corrections and late charges</td><td style="text-align:right">' || public._pm_money((t->>'corrections')::numeric) || '</td></tr>' else '' end
    || case when (t->>'adjustments')::numeric <> 0
       then '<tr><td>Adjustments</td><td style="text-align:right">' || public._pm_money((t->>'adjustments')::numeric) || '</td></tr>' else '' end
    || '<tr><td><strong>' || case when v_due < 0 then 'Credit due to you' else 'Total payable now' end
    || '</strong></td><td style="text-align:right"><strong>' || public._pm_money(abs(v_due)) || '</strong></td></tr></table>'
    || '<p style="font-size:11px;color:#555">Clinical supports, including personal care delivered from 1 October 2026, '
    || 'carry no contribution. Contributions are set by Services Australia from your income and assets assessment.</p>'
    || '</div>';
end;
$$;
comment on function public._sah_statement_html(jsonb) is
  'Internal. The HTML of a Support at Home monthly statement from _sah_statement_payload (every text escaped).';
revoke all on function public._sah_statement_html(jsonb) from public, anon, authenticated;

create or replace function public._sah_staff_tenant()
returns uuid
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'not authorised' using errcode = '42501'; end if;
  return v_tenant;
end;
$$;
revoke all on function public._sah_staff_tenant() from public, anon, authenticated;

create or replace function public.sah_statement_preview(_client_id uuid, _month date, _final boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._sah_staff_tenant(); v_p jsonb;
begin
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  if _month is null then raise exception 'month_required' using errcode = '22023'; end if;
  v_p := public._sah_statement_payload(_client_id, _month, _final, false);
  return v_p || jsonb_build_object('html', public._sah_statement_html(v_p),
    'issued', (select jsonb_build_object('id', s.id, 'issued_at', s.issued_at, 'invoice_id', s.invoice_id)
                 from public.sah_monthly_statements s
                where s.client_id = _client_id and s.period_month = date_trunc('month', _month)::date
                  and s.is_final = coalesce(_final, false)));
end;
$$;
comment on function public.sah_statement_preview(uuid, date, boolean) is
  'The Support at Home statement a participant would be issued for a month (figures, blockers and HTML), and the one '
  'already issued if any. Caller''s organisation only; managers and administrators.';

create or replace function public.sah_statement_overview(_month date)
returns table (
  client_id uuid, client_name text, services integer, care_lines integer, subsidy numeric, contribution numeric,
  to_invoice numeric, unclaimed_services integer, unpriced_lines integer, lines_need_reprice integer,
  statement_id uuid, issued_at timestamptz, invoice_number text, invoice_total numeric, emailed_to text,
  email_skipped_reason text, final_statement_id uuid, issue_by date)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._sah_staff_tenant(); c record; v_p jsonb; s record; v_final uuid;
begin
  if _month is null then raise exception 'month_required' using errcode = '22023'; end if;
  for c in
    select cl.id, cl.name from public.clients cl
     where cl.tenant_id = v_tenant and cl.deleted_at is null
       and (cl.segment = 'aged_care'
            or exists (select 1 from public.aged_care_claims a where a.client_id = cl.id and a.tenant_id = v_tenant
                         and a.service_date_from between date_trunc('month', _month)::date
                                                     and (date_trunc('month', _month) + interval '1 month - 1 day')::date))
     order by cl.name, cl.id
  loop
    v_p := public._sah_statement_payload(c.id, _month, false, true);
    select st.id, st.issued_at, i.invoice_number, st.invoice_total, st.emailed_to, st.email_skipped_reason into s
      from public.sah_monthly_statements st left join public.invoices i on i.id = st.invoice_id
     where st.client_id = c.id and st.period_month = date_trunc('month', _month)::date and not st.is_final;
    select st.id into v_final from public.sah_monthly_statements st
     where st.client_id = c.id and st.period_month = date_trunc('month', _month)::date and st.is_final;
    client_id := c.id;
    client_name := c.name;
    services := jsonb_array_length(v_p->'services');
    care_lines := coalesce((v_p->'care_management'->>'lines')::int, 0);
    subsidy := (v_p->'totals'->>'subsidy')::numeric;
    contribution := (v_p->'totals'->>'contribution')::numeric;
    to_invoice := (v_p->'totals'->>'to_invoice')::numeric;
    unclaimed_services := (v_p->'blockers'->>'unclaimed_services')::int;
    unpriced_lines := (v_p->'blockers'->>'unpriced_lines')::int;
    lines_need_reprice := (v_p->'blockers'->>'lines_need_reprice')::int;
    statement_id := s.id;
    issued_at := s.issued_at;
    invoice_number := s.invoice_number;
    invoice_total := s.invoice_total;
    emailed_to := s.emailed_to;
    email_skipped_reason := s.email_skipped_reason;
    final_statement_id := v_final;
    issue_by := (v_p->'period'->>'issue_by')::date;
    return next;
  end loop;
end;
$$;
comment on function public.sah_statement_overview(date) is
  'Every Support at Home participant of the caller''s organisation for a month: services, care management, subsidy, '
  'contributions, what a statement issued now would charge or refund (to_invoice: after a statement was issued, what '
  'would carry to the next one), what blocks it, and the statements issued (regular and final). Managers and administrators.';

create or replace function public.sah_issue_monthly_statement(
  _client_id uuid, _month date, _final boolean default false, _send_email boolean default true,
  _expected_total numeric default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public._sah_staff_tenant();
  v_today date := (now() at time zone 'Australia/Sydney')::date;
  v_month date := date_trunc('month', _month)::date;
  v_client record;
  v_p jsonb;
  v_html text;
  v_id uuid := gen_random_uuid();
  v_inv uuid;
  v_number text;
  v_type text;
  v_lines int := 0;
  v_total numeric;
  v_email text;
  v_skip text;
  v_msg text;
  v_provider text;
  c_domain constant text := 'notify.prtcas.com.au';
  x jsonb;
begin
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  if _month is null then raise exception 'month_required' using errcode = '22023'; end if;
  if v_month > date_trunc('month', v_today)::date
     or (not coalesce(_final, false) and v_month = date_trunc('month', v_today)::date) then
    raise exception 'month_not_ended' using errcode = '22023';
  end if;
  -- The participant row is the lock every statement and adjustment for them takes first.
  select c.id, c.name, c.email, c.tenant_id into v_client
    from public.clients c where c.id = _client_id and c.tenant_id = v_tenant
     for update;
  if v_client.id is null then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  if exists (select 1 from public.sah_monthly_statements s
              where s.client_id = _client_id and s.period_month = v_month and s.is_final = coalesce(_final, false)) then
    raise exception 'already_issued' using errcode = '23505';
  end if;
  -- A final statement says services stopped: no regular statement for the same month after it.
  if not coalesce(_final, false) and exists (select 1 from public.sah_monthly_statements s
              where s.client_id = _client_id and s.period_month = v_month and s.is_final) then
    raise exception 'final_issued' using errcode = '23514';
  end if;

  -- Lock the participant's claim lines (theirs, and any charged to them before) so nothing changes under the statement.
  perform 1 from public.aged_care_claims a
   where a.tenant_id = v_tenant
     and (a.client_id = _client_id
          or exists (select 1 from public.sah_contribution_charges ch where ch.claim_id = a.id and ch.client_id = _client_id))
   order by a.id
     for update;

  v_p := public._sah_statement_payload(_client_id, v_month, _final, false);
  if (v_p->'blockers'->>'charging_start_not_set')::boolean then
    raise exception 'charging_start_not_set: choose the month statements start charging contributions from' using errcode = '23514';
  end if;
  if (v_p->'blockers'->>'before_charging_start')::boolean then
    raise exception 'before_charging_start: this month is before the organisation''s charging start' using errcode = '23514';
  end if;
  if (v_p->'blockers'->>'unclaimed_services')::int > 0 then
    raise exception 'services_not_claimed: % delivered service(s) in the month have no claim line', (v_p->'blockers'->>'unclaimed_services')
      using errcode = '23514';
  end if;
  if (v_p->'blockers'->>'unpriced_lines')::int > 0 then
    raise exception 'contributions_not_worked_out: % claim line(s) have no contribution', (v_p->'blockers'->>'unpriced_lines')
      using errcode = '23514';
  end if;
  if (v_p->'blockers'->>'lines_need_reprice')::int > 0 then
    raise exception 'lines_need_reprice: % draft or validated claim line(s) do not match the rules on their service date', (v_p->'blockers'->>'lines_need_reprice')
      using errcode = '23514';
  end if;
  v_html := public._sah_statement_html(v_p);
  v_total := round((v_p->'totals'->>'to_invoice')::numeric, 2);
  -- What the person issuing was shown: if the figures moved since (a late line, an adjustment), they see it again.
  if _expected_total is not null and round(_expected_total, 2) is distinct from v_total then
    raise exception 'figures_changed: the statement now comes to %', v_total using errcode = '40001';
  end if;

  insert into public.sah_monthly_statements
    (id, tenant_id, client_id, period_month, is_final, payload, html, contribution_total, subsidy_total, adjustments_total,
     invoice_total, issued_by)
  values (v_id, v_tenant, _client_id, v_month, coalesce(_final, false), v_p, v_html,
          (v_p->'totals'->>'contribution')::numeric, (v_p->'totals'->>'subsidy')::numeric,
          (v_p->'totals'->>'adjustments')::numeric, v_total, v_uid);

  -- The invoice (or, when the participant is owed money, a credit note) for exactly the charges, corrections and
  -- adjustments in the statement's figures. Nothing to settle, or a net nil, raises no invoice.
  if v_total <> 0 then
    v_type := case when v_total > 0 then 'invoice' else 'credit_note' end;
    v_number := public.next_invoice_number(v_tenant, case when v_total > 0 then 'SAHC' else 'SAHCR' end);
    insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, due_date, issued_date,
                                 source_type, source_id, invoice_type, reference, billing_client_id, created_by, notes)
    values (v_tenant, v_number, 'sent', v_total, 0, v_total, case when v_total > 0 then v_today + 14 end, v_today,
            'sah_contribution', v_id, v_type, v_client.name, _client_id, v_uid,
            case when v_total > 0 then 'Support at Home participant contribution, '
                 else 'Support at Home contribution credit (refund due to the participant), ' end
              || to_char(v_month, 'FMMonth YYYY'))
    returning id into v_inv;
    update public.sah_monthly_statements set invoice_id = v_inv where id = v_id;
  end if;

  for x in select * from jsonb_array_elements(v_p->'charges') loop
    insert into public.sah_contribution_charges (tenant_id, client_id, claim_id, statement_id, invoice_id, amount, expected_after, kind)
    values (v_tenant, _client_id, (x->>'claim_id')::uuid, v_id, v_inv, (x->>'amount')::numeric, (x->>'expected')::numeric, x->>'kind');
    if v_inv is not null then
      v_lines := v_lines + 1;
      insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, tax_rate, sort_order, service_date, gst_treatment)
      values (v_inv, v_tenant,
              case when x->>'kind' = 'charge'
                   then coalesce(x->>'service', 'Support at Home service') || ' on ' || to_char((x->>'date')::date, 'FMDD Mon YYYY')
                        || coalesce(' (' || trim_scale((x->>'quantity')::numeric)::text || ' ' || coalesce(x->>'unit', '') || ')', '')
                   else 'Correction: ' || coalesce(x->>'service', 'Support at Home service') || ' on ' || to_char((x->>'date')::date, 'FMDD Mon YYYY')
                        || case when (x->>'charged')::numeric = 0 then ' (not charged before)'
                                else ' (charged ' || public._pm_money((x->>'charged')::numeric) || ', now '
                                     || public._pm_money((x->>'expected')::numeric) || ')' end end,
              1, (x->>'amount')::numeric, 0, v_lines, (x->>'date')::date, 'gst_free');
    end if;
  end loop;
  for x in select * from jsonb_array_elements(v_p->'adjustments') loop
    if v_inv is not null then
      v_lines := v_lines + 1;
      insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, tax_rate, sort_order, service_date, gst_treatment)
      values (v_inv, v_tenant, 'Adjustment: ' || (x->>'reason'), 1, (x->>'amount')::numeric, 0, v_lines,
              coalesce((x->>'service_date')::date, (x->>'recorded')::date), 'gst_free');
    end if;
    -- Only the adjustments in the statement's figures are settled; one recorded meanwhile waits for the next.
    update public.sah_contribution_adjustments set statement_id = v_id, invoice_id = v_inv
     where id = (x->>'id')::uuid and statement_id is null;
  end loop;

  -- Email the statement to the participant's email on file.
  v_email := nullif(lower(btrim(coalesce(v_client.email, ''))), '');
  if not coalesce(_send_email, true) then
    v_skip := 'not_requested';
  elsif v_email is null or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    v_skip := 'no_email_on_file';
  elsif exists (select 1 from public.suppressed_emails se where lower(se.email) = v_email) then
    v_skip := 'email_suppressed';
  else
    select t.name into v_provider from public.tenants t where t.id = v_tenant;
    v_msg := 'sah-statement-' || v_id;
    perform public.enqueue_email('transactional_emails', jsonb_build_object(
      'message_id', v_msg, 'to', v_email,
      'from', coalesce(v_provider, 'Support at Home') || ' <noreply@' || c_domain || '>',
      'sender_domain', c_domain,
      'subject', 'Your Support at Home ' || case when coalesce(_final, false) then 'final statement' else 'statement' end
                 || ': ' || to_char(v_month, 'FMMonth YYYY'),
      'html', v_html,
      'text', 'Your Support at Home statement for ' || to_char(v_month, 'FMMonth YYYY') || ': '
              || case when v_total < 0 then 'a credit of ' || public._pm_money(abs(v_total)) || ' is due to you'
                      else public._pm_money(v_total) || ' payable now' end
              || '. The full statement is in your portal.',
      'purpose', 'transactional', 'label', 'sah_monthly_statement',
      'tenant_id', v_tenant, 'queued_at', now()));
  end if;
  update public.sah_monthly_statements
     set emailed_to = case when v_skip is null then v_email end, email_message_id = v_msg, email_skipped_reason = v_skip
   where id = v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'sah_statement_issued', 'clients', _client_id,
          jsonb_build_object('statement_id', v_id, 'month', v_month, 'final', coalesce(_final, false),
                             'invoice_id', v_inv, 'invoice_number', v_number, 'invoice_type', v_type, 'invoice_total', v_total,
                             'emailed_to', case when v_skip is null then v_email end, 'email_skipped_reason', v_skip));

  return jsonb_build_object('statement_id', v_id, 'invoice_id', v_inv, 'invoice_number', v_number, 'invoice_type', v_type,
                            'invoice_total', v_total, 'invoice_lines', v_lines,
                            'emailed_to', case when v_skip is null then v_email end, 'email_skipped_reason', v_skip);
end;
$$;
comment on function public.sah_issue_monthly_statement(uuid, date, boolean, boolean, numeric) is
  'Issue a participant''s Support at Home statement for a month that has ended (a final statement also for the current '
  'month, Australia/Sydney date), once per month and once as final (no regular statement after a final one), only from the '
  'organisation''s charging start, and only if the total is still _expected_total when given. Refused while a delivered service in the month has '
  'no claim line, a line has no contribution, or a draft or validated line does not match the rules on its service date. '
  'Records each charge and correction in sah_contribution_charges, raises an invoice (SAHC, due in 14 days) or a credit '
  'note (SAHCR) for the net amount, settles the adjustments in its figures, snapshots the figures and HTML, emails it '
  'when asked and possible, and audits it (sah_statement_issued). Managers and administrators.';

create or replace function public.sah_monthly_statement_html(_statement_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._sah_staff_tenant(); v_html text;
begin
  select s.html into v_html from public.sah_monthly_statements s where s.id = _statement_id and s.tenant_id = v_tenant;
  if v_html is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  return v_html;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Portal: the participant (or family with full access) sees their issued statements
-- ---------------------------------------------------------------------------------------------
create or replace function public.mportal_sah_statements()
returns table (id uuid, period_month date, is_final boolean, contribution_total numeric, subsidy_total numeric,
               adjustments_total numeric, issued_at timestamptz, invoice_number text, invoice_total numeric,
               invoice_type text, invoice_status text, invoice_due date)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v record;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  return query
    select s.id, s.period_month, s.is_final, s.contribution_total, s.subsidy_total, s.adjustments_total, s.issued_at,
           i.invoice_number, i.total, i.invoice_type, i.status::text, i.due_date
      from public.sah_monthly_statements s
      left join public.invoices i on i.id = s.invoice_id and i.deleted_at is null
     where s.client_id = v.vclient and s.tenant_id = v.vtenant
     order by s.period_month desc, s.is_final desc;
end;
$$;

create or replace function public.mportal_sah_statement_html(_statement_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v record; v_html text;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select s.html into v_html from public.sah_monthly_statements s
   where s.id = _statement_id and s.client_id = v.vclient and s.tenant_id = v.vtenant;
  if v_html is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  return v_html;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 7b. A contribution invoice or credit note is the statement's record: a client role may move it between sent,
--     overdue and paid, and nothing else (no new ones, no edits to its money, lines or identity, no deletion). A
--     correction is an adjustment on the next statement.
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_sah_contribution_invoice_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'invoices' then
    if tg_op = 'INSERT' then
      if new.source_type = 'sah_contribution' then
        raise exception 'sah_contribution_invoice_locked: contribution invoices are raised by issuing a statement' using errcode = '42501';
      end if;
      return new;
    end if;
    if old.source_type is distinct from 'sah_contribution' then
      return coalesce(new, old);
    end if;
    if tg_op = 'DELETE' then
      raise exception 'sah_contribution_invoice_locked: record an adjustment on the next statement instead' using errcode = '42501';
    end if;
    if (new.tenant_id, new.invoice_number, new.subtotal, new.tax_amount, new.total, new.source_type, new.source_id,
        new.invoice_type, new.billing_client_id, new.deleted_at, new.issued_date)
       is distinct from
       (old.tenant_id, old.invoice_number, old.subtotal, old.tax_amount, old.total, old.source_type, old.source_id,
        old.invoice_type, old.billing_client_id, old.deleted_at, old.issued_date)
       or new.status::text not in ('sent', 'overdue', 'paid') then
      raise exception 'sah_contribution_invoice_locked: only its status (sent, overdue, paid) can change' using errcode = '42501';
    end if;
    return new;
  end if;
  -- invoice_line_items
  if exists (select 1 from public.invoices i
              where i.id in (new.invoice_id, old.invoice_id) and i.source_type = 'sah_contribution') then
    raise exception 'sah_contribution_invoice_locked: its lines are the statement''s' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.tg_sah_contribution_invoice_guard() from public, anon, authenticated;
drop trigger if exists trg_sah_contribution_invoice_guard on public.invoices;
create trigger trg_sah_contribution_invoice_guard before insert or update or delete on public.invoices
  for each row execute function public.tg_sah_contribution_invoice_guard();
drop trigger if exists trg_sah_contribution_invoice_lines_guard on public.invoice_line_items;
create trigger trg_sah_contribution_invoice_lines_guard before insert or update or delete on public.invoice_line_items
  for each row execute function public.tg_sah_contribution_invoice_guard();

-- ---------------------------------------------------------------------------------------------
-- 8. Grants, server-only audit actions, auditor block
-- ---------------------------------------------------------------------------------------------
revoke all on function public.sah_set_participant_contribution_rate(uuid, date, numeric, numeric, text, text, text) from public, anon;
revoke all on function public.sah_record_contribution_adjustment(uuid, numeric, text, uuid) from public, anon;
revoke all on function public.sah_delete_participant_contribution_rate(uuid, text) from public, anon;
revoke all on function public.sah_statement_preview(uuid, date, boolean) from public, anon;
revoke all on function public.sah_statement_overview(date) from public, anon;
revoke all on function public.sah_issue_monthly_statement(uuid, date, boolean, boolean, numeric) from public, anon;
revoke all on function public.sah_set_contribution_charging_start(date) from public, anon;
revoke all on function public.sah_monthly_statement_html(uuid) from public, anon;
revoke all on function public.mportal_sah_statements() from public, anon;
revoke all on function public.mportal_sah_statement_html(uuid) from public, anon;
grant execute on function public.sah_set_participant_contribution_rate(uuid, date, numeric, numeric, text, text, text) to authenticated;
grant execute on function public.sah_record_contribution_adjustment(uuid, numeric, text, uuid) to authenticated;
grant execute on function public.sah_delete_participant_contribution_rate(uuid, text) to authenticated;
grant execute on function public.sah_statement_preview(uuid, date, boolean) to authenticated;
grant execute on function public.sah_statement_overview(date) to authenticated;
grant execute on function public.sah_issue_monthly_statement(uuid, date, boolean, boolean, numeric) to authenticated;
grant execute on function public.sah_set_contribution_charging_start(date) to authenticated;
grant execute on function public.sah_monthly_statement_html(uuid) to authenticated;
grant execute on function public.mportal_sah_statements() to authenticated;
grant execute on function public.mportal_sah_statement_html(uuid) to authenticated;

-- The audit rows these functions write are server-only (a signed-in user cannot insert look-alikes). Each name is
-- appended in place after sah_claim_repriced (20261223140100) when missing, so no existing entry is lost.
do $$
declare
  v_def text;
  v_new text;
  v_name text;
begin
  foreach v_name in array array['sah_statement_issued', 'sah_contribution_rate_set', 'sah_contribution_rate_deleted',
                                'sah_contribution_charging_start_set', 'sah_contribution_adjusted'] loop
    v_def := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
    if position('''' || v_name || '''' in v_def) = 0 then
      v_new := replace(v_def, '''sah_claim_repriced'',', '''sah_claim_repriced'', ''' || v_name || ''',');
      if v_new = v_def then
        raise exception 'audit_server_only_actions(): anchor sah_claim_repriced not found';
      end if;
      execute v_new;
    end if;
  end loop;
  if not (array['sah_contribution_adjusted', 'sah_contribution_charging_start_set', 'sah_contribution_rate_deleted',
                'sah_contribution_rate_set', 'sah_statement_issued'] <@ public.audit_server_only_actions()) then
    raise exception 'the Support at Home statement actions are not server-only audit actions';
  end if;
end $$;

select public._attach_auditor_write_block();

commit;
