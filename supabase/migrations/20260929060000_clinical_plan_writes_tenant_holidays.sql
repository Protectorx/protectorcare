-- Care plans / medication plans: who may write them; company admins edit their own state's holidays.
--
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- PART 1 — clinical PLAN records are written only by managers, company_admins, platform_admins and
--          the client's assigned support coordinator.
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Before: care_plans, care_plan_goals, care_plan_supports and medications had ONE permissive
-- "tenant isolation" policy FOR ALL (tenant_id = caller's tenant) plus the auditor blocks. So any
-- member of the tenant — an employee, a viewer, even a client/family portal user whose profile
-- sits in the tenant — could insert, edit or delete a participant's care plan, goals, funded
-- supports, or medication chart through PostgREST.
--
-- Tables restricted here (RESTRICTIVE policies, AND-ed with the existing tenant isolation):
--   care_plans          plan header (dates, budget, review_status)          → client_id
--   care_plan_goals     plan goals (text, status, progress)                 → via care_plan_id
--   care_plan_supports  funded support lines                                 → via care_plan_id
--   medications         the medication CHART (what is prescribed)           → client_id
-- DELETE of care_plans / medications is staff-only (cascades — see can_delete_client_plan), and a
-- non-staff writer can never move review_status (tg_clinical_plan_review_gate): approving intake
-- stays a manager decision.
--
-- Tables deliberately NOT changed:
--   emar_records        medication ADMINISTRATION — a worker records "given / refused / withheld"
--                       during shift delivery. Workers must keep writing it; it is already fenced
--                       to the worker's own clients (worker_client_scope) and workers cannot
--                       delete (worker_no_delete).
--   client_notes        progress / case notes (shift delivery, SC notes) — untouched.
--   funding_buckets     finance table — already staff-write-only via the RESTRICTIVE staff_write_*
--                       policies from 20260929000100 (managers / company_admins / platform_admins).
--                       Coordinators are NOT added there: that would loosen the #36 finance model.
--
-- SECURITY DEFINER RPCs that write these tables bypass RLS, so each one carries its own gate. They
-- were reviewed against the same rule and already comply (no change needed):
--   approve_pending_care_plan / approve_pending_care_plans / reject_pending_care_plan
--       manager / company_admin / platform_admin of the plan's tenant (intake approval is a
--       manager decision — coordinators are intentionally NOT approvers).
--   set_sc_goal_progress  SC business-entity path (_sc_entity_for) — must keep working.
--   provision_sah_quarter_budget / sah_carryover   funding_buckets, is_tenant_staff + tenant check.
--   recompute_funding_bucket_balance / tg_* triggers  system bookkeeping.
-- The AI care-plan extraction runs in the browser and inserts with the caller's JWT, so the
-- policies below are what gate it (the intake screens are already manager-only routes).
--
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- PART 2 — tenant-scoped public-holiday overrides.
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- public.public_holidays is ONE table shared by every tenant; it feeds the SCHADS public-holiday
-- penalty (payroll-engine, schads-engine, sil-claims, clientmgmt-finance billing), leave-day
-- counting, the roster week view and shift-profit. Letting a company admin write it would let
-- tenant A change tenant B's pay and billing outcomes. So company admins never write it (it stays
-- platform_admin only — test D2 in audit_money_security_regression still holds). Instead:
--
--   public.tenant_public_holidays   one row per (tenant, state jurisdiction, date):
--       action = 'add'     the organisation observes an extra holiday (e.g. a regional show day)
--       action = 'remove'  the organisation does not observe a STATE holiday from the shared list
--   The jurisdiction is derived SERVER-SIDE from tenants.timezone (same mapping as
--   jurisdictionFromTimezone) — a company admin can only touch their own state, never NATIONAL.
--   Writes go only through set_tenant_holiday_override / delete_tenant_holiday_override (no direct
--   table writes for authenticated).
--
--   public.effective_public_holidays(_jurisdiction, _from, _to)
--       shared NATIONAL + state rows, minus the CALLER's tenant 'remove' rows, plus the caller's
--       tenant 'add' rows. The tenant is always get_user_tenant_id(auth.uid()) — a caller cannot
--       ask for another tenant's view, and overrides of other tenants are never read.
--   public.tenant_holiday_dates(_tenant, _from, _to)  (service_role only)
--       the same set as a date[] for server-side pay code.
--
-- add_business_days (regulatory reporting clocks) and holiday_coverage_gaps (platform data check)
-- intentionally keep reading only the shared table: statutory deadlines don't move because one
-- organisation chose not to observe a day.

-- =============================================================================================
-- PART 1
-- =============================================================================================

create or replace function public.can_write_client_plan(_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select auth.uid() is not null
     and _client_id is not null
     and not public.current_user_is_auditor()
     and (
       -- staff of the client's tenant
       (public.is_tenant_staff(auth.uid())
        and exists (select 1 from public.clients c
                     where c.id = _client_id and c.tenant_id = public.get_user_tenant_id(auth.uid())))
       -- the client's assigned support coordinator (active assignment, same tenant)
       or exists (select 1 from public.coordinator_assignments ca
                    join public.clients c on c.id = ca.client_id and c.tenant_id = ca.tenant_id
                   where ca.client_id = _client_id
                     and ca.user_id = auth.uid()
                     and ca.is_active
                     and ca.tenant_id = public.get_user_tenant_id(auth.uid()))
     )
$$;

-- DELETE of a care plan or a medication is staff-only (NOT coordinators). Both cascade into records
-- the coordinator may not write directly: deleting a care plan cascades funding_periods,
-- ndis_funding_categories, plan_reviews and engagement_classifications and nulls
-- funding_buckets.care_plan_id / service_agreements.care_plan_id (FK actions run without RLS);
-- deleting a medication cascades its emar_records (the administration history). A coordinator ends a
-- medication by discontinuing it (is_active = false), which EMARTab already does.
create or replace function public.can_delete_client_plan(_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select auth.uid() is not null
     and _client_id is not null
     and not public.current_user_is_auditor()
     and public.is_tenant_staff(auth.uid())
     and exists (select 1 from public.clients c
                  where c.id = _client_id and c.tenant_id = public.get_user_tenant_id(auth.uid()))
$$;

create or replace function public.can_write_care_plan(_care_plan_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select public.can_write_client_plan((select cp.client_id from public.care_plans cp where cp.id = _care_plan_id))
$$;

revoke all on function public.can_write_client_plan(uuid) from public, anon;
revoke all on function public.can_write_care_plan(uuid) from public, anon;
revoke all on function public.can_delete_client_plan(uuid) from public, anon;
grant execute on function public.can_delete_client_plan(uuid) to authenticated, service_role;
grant execute on function public.can_write_client_plan(uuid) to authenticated, service_role;
grant execute on function public.can_write_care_plan(uuid) to authenticated, service_role;

-- care_plans
drop policy if exists clinical_plan_write_insert on public.care_plans;
drop policy if exists clinical_plan_write_update on public.care_plans;
drop policy if exists clinical_plan_write_delete on public.care_plans;
create policy clinical_plan_write_insert on public.care_plans as restrictive for insert to authenticated
  with check (public.can_write_client_plan(client_id));
create policy clinical_plan_write_update on public.care_plans as restrictive for update to authenticated
  using (public.can_write_client_plan(client_id))
  with check (public.can_write_client_plan(client_id));
create policy clinical_plan_write_delete on public.care_plans as restrictive for delete to authenticated
  using (public.can_delete_client_plan(client_id));

-- care_plan_goals
drop policy if exists clinical_plan_write_insert on public.care_plan_goals;
drop policy if exists clinical_plan_write_update on public.care_plan_goals;
drop policy if exists clinical_plan_write_delete on public.care_plan_goals;
create policy clinical_plan_write_insert on public.care_plan_goals as restrictive for insert to authenticated
  with check (public.can_write_care_plan(care_plan_id));
create policy clinical_plan_write_update on public.care_plan_goals as restrictive for update to authenticated
  using (public.can_write_care_plan(care_plan_id))
  with check (public.can_write_care_plan(care_plan_id));
create policy clinical_plan_write_delete on public.care_plan_goals as restrictive for delete to authenticated
  using (public.can_write_care_plan(care_plan_id));

-- care_plan_supports
drop policy if exists clinical_plan_write_insert on public.care_plan_supports;
drop policy if exists clinical_plan_write_update on public.care_plan_supports;
drop policy if exists clinical_plan_write_delete on public.care_plan_supports;
create policy clinical_plan_write_insert on public.care_plan_supports as restrictive for insert to authenticated
  with check (public.can_write_care_plan(care_plan_id));
create policy clinical_plan_write_update on public.care_plan_supports as restrictive for update to authenticated
  using (public.can_write_care_plan(care_plan_id))
  with check (public.can_write_care_plan(care_plan_id));
create policy clinical_plan_write_delete on public.care_plan_supports as restrictive for delete to authenticated
  using (public.can_write_care_plan(care_plan_id));

-- medications (the chart — administration lives in emar_records and is NOT restricted here)
drop policy if exists clinical_plan_write_insert on public.medications;
drop policy if exists clinical_plan_write_update on public.medications;
drop policy if exists clinical_plan_write_delete on public.medications;
create policy clinical_plan_write_insert on public.medications as restrictive for insert to authenticated
  with check (public.can_write_client_plan(client_id));
create policy clinical_plan_write_update on public.medications as restrictive for update to authenticated
  using (public.can_write_client_plan(client_id))
  with check (public.can_write_client_plan(client_id));
create policy clinical_plan_write_delete on public.medications as restrictive for delete to authenticated
  using (public.can_delete_client_plan(client_id));

-- Intake approval stays a MANAGER decision. RLS lets an assigned coordinator write the plan, but
-- a WITH CHECK cannot see OLD, so without this trigger a coordinator could approve an AI-extracted
-- plan themselves (UPDATE care_plans SET review_status = 'active'), activate its pending goals /
-- support lines, or insert an AI extraction straight in as 'active'. For callers who are not
-- manager / company_admin / platform_admin:
--   care_plans          INSERT with ai_extracted_data must be 'pending_review'; UPDATE may not
--                       change review_status.
--   care_plan_goals /   INSERT under a 'pending_review' plan must be 'pending_review'; UPDATE may
--   care_plan_supports  not change review_status.
-- Staff, SECURITY DEFINER RPCs run by staff (approve/reject_pending_care_plan) and service_role
-- (auth.uid() is null) are unaffected. set_sc_goal_progress never touches review_status.
create or replace function public.tg_clinical_plan_review_gate()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_parent text;
begin
  if auth.uid() is null or public.is_tenant_staff(auth.uid()) then
    return new;
  end if;
  if tg_table_name = 'care_plans' then
    if tg_op = 'INSERT' then
      if new.ai_extracted_data is not null and new.review_status is distinct from 'pending_review' then
        raise exception 'care_plan_review_requires_manager'
          using errcode = '42501', hint = 'An AI-extracted care plan waits in pending_review until a manager approves it.';
      end if;
    elsif new.review_status is distinct from old.review_status then
      raise exception 'care_plan_review_requires_manager'
        using errcode = '42501', hint = 'Only a manager or company admin approves or rejects a care plan.';
    end if;
  else
    if tg_op = 'INSERT' then
      select cp.review_status into v_parent from public.care_plans cp where cp.id = new.care_plan_id;
      if v_parent = 'pending_review' and new.review_status is distinct from 'pending_review' then
        raise exception 'care_plan_review_requires_manager'
          using errcode = '42501', hint = 'Items added to a plan awaiting approval stay pending until a manager approves the plan.';
      end if;
    elsif new.review_status is distinct from old.review_status then
      raise exception 'care_plan_review_requires_manager'
        using errcode = '42501', hint = 'Only a manager or company admin approves or rejects care-plan items.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.tg_clinical_plan_review_gate() from public, anon, authenticated;

drop trigger if exists trg_clinical_plan_review_gate on public.care_plans;
create trigger trg_clinical_plan_review_gate before insert or update on public.care_plans
  for each row execute function public.tg_clinical_plan_review_gate();
drop trigger if exists trg_clinical_plan_review_gate on public.care_plan_goals;
create trigger trg_clinical_plan_review_gate before insert or update on public.care_plan_goals
  for each row execute function public.tg_clinical_plan_review_gate();
drop trigger if exists trg_clinical_plan_review_gate on public.care_plan_supports;
create trigger trg_clinical_plan_review_gate before insert or update on public.care_plan_supports
  for each row execute function public.tg_clinical_plan_review_gate();

-- =============================================================================================
-- PART 2
-- =============================================================================================

-- jurisdictionFromTimezone (src/lib/holidays.ts) for a tenant. Unknown timezone → 'NATIONAL'.
create or replace function public._tenant_holiday_jurisdiction(_tenant uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select coalesce((
    select case t.timezone
      when 'Australia/Sydney' then 'NSW' when 'Australia/Melbourne' then 'VIC'
      when 'Australia/Brisbane' then 'QLD' when 'Australia/Adelaide' then 'SA'
      when 'Australia/Perth' then 'WA' when 'Australia/Hobart' then 'TAS'
      when 'Australia/Darwin' then 'NT' when 'Australia/Canberra' then 'ACT'
      else 'NATIONAL' end
      from public.tenants t where t.id = _tenant), 'NATIONAL')
$$;

create table if not exists public.tenant_public_holidays (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  jurisdiction  text not null check (jurisdiction in ('NSW','VIC','QLD','SA','WA','TAS','NT','ACT')),
  holiday_date  date not null,
  action        text not null check (action in ('add','remove')),
  name          text not null check (length(btrim(name)) between 2 and 120),
  reason        text check (reason is null or length(reason) <= 500),
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (tenant_id, jurisdiction, holiday_date)
);
create index if not exists tenant_public_holidays_tenant_date_idx
  on public.tenant_public_holidays (tenant_id, holiday_date);

alter table public.tenant_public_holidays enable row level security;

-- Everyone in the tenant may READ their organisation's overrides (workers see the same calendar).
-- There is deliberately NO insert/update/delete policy: writes go through the RPCs below.
drop policy if exists tenant_public_holidays_read on public.tenant_public_holidays;
create policy tenant_public_holidays_read on public.tenant_public_holidays
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

-- anon gets nothing (plan_entitlement_regression P6 pins anon's grant surface); authenticated reads only.
revoke all on public.tenant_public_holidays from anon;
revoke all on public.tenant_public_holidays from authenticated;
grant select on public.tenant_public_holidays to authenticated;
grant all on public.tenant_public_holidays to service_role;

-- Effective holidays for ONE tenant (internal; service_role only).
create or replace function public._tenant_holiday_rows(_tenant uuid, _jurisdiction text, _from date, _to date)
returns table (holiday_date date, name text, jurisdiction text, origin text, holiday_id uuid)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  with j as (
    select upper(coalesce(nullif(btrim(_jurisdiction), ''), public._tenant_holiday_jurisdiction(_tenant))) as jur
  ), shared as (
    select h.id, h.holiday_date, h.name, h.jurisdiction
      from public.public_holidays h, j
     where h.jurisdiction = any(case when j.jur = 'NATIONAL' then array['NATIONAL'] else array['NATIONAL', j.jur] end)
       and (_from is null or h.holiday_date >= _from)
       and (_to is null or h.holiday_date <= _to)
  ), ov as (
    select o.* from public.tenant_public_holidays o, j
     where _tenant is not null
       and o.tenant_id = _tenant
       and o.jurisdiction = j.jur
       and (_from is null or o.holiday_date >= _from)
       and (_to is null or o.holiday_date <= _to)
  )
  select s.holiday_date, s.name, s.jurisdiction, 'shared'::text, s.id
    from shared s
   where not exists (select 1 from ov
                      where ov.action = 'remove' and ov.holiday_date = s.holiday_date and ov.jurisdiction = s.jurisdiction)
  union all
  select o.holiday_date, o.name, o.jurisdiction, 'organisation'::text, o.id
    from ov o
   where o.action = 'add'
$$;

revoke all on function public._tenant_holiday_rows(uuid, text, date, date) from public, anon, authenticated;
grant execute on function public._tenant_holiday_rows(uuid, text, date, date) to service_role;

-- Caller-facing: always the caller's own tenant.
create or replace function public.effective_public_holidays(_jurisdiction text default null, _from date default null, _to date default null)
returns table (holiday_date date, name text, jurisdiction text, origin text, holiday_id uuid)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid;
begin
  if auth.uid() is null then raise exception 'auth required' using errcode = '42501'; end if;
  if _jurisdiction is not null
     and upper(btrim(_jurisdiction)) not in ('NATIONAL','NSW','VIC','QLD','SA','WA','TAS','NT','ACT') then
    raise exception 'invalid_jurisdiction' using errcode = '22023';
  end if;
  v_tenant := public.get_user_tenant_id(auth.uid());
  return query
    select r.holiday_date, r.name, r.jurisdiction, r.origin, r.holiday_id
      from public._tenant_holiday_rows(v_tenant, _jurisdiction, _from, _to) r
     order by r.holiday_date, r.jurisdiction;
end;
$$;

revoke all on function public.effective_public_holidays(text, date, date) from public, anon;
grant execute on function public.effective_public_holidays(text, date, date) to authenticated, service_role;

-- Server-side pay/billing: the tenant's effective holiday dates in its own state.
create or replace function public.tenant_holiday_dates(_tenant uuid, _from date, _to date)
returns date[]
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select coalesce(array_agg(distinct r.holiday_date order by r.holiday_date), '{}'::date[])
    from public._tenant_holiday_rows(_tenant, null, _from, _to) r
$$;

revoke all on function public.tenant_holiday_dates(uuid, date, date) from public, anon, authenticated;
grant execute on function public.tenant_holiday_dates(uuid, date, date) to service_role;

-- Company admin (or platform admin, for their own organisation) adds / un-observes a holiday in
-- THEIR state only. Returns the override id.
create or replace function public.set_tenant_holiday_override(_holiday_date date, _action text, _name text default null, _reason text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid;
  v_jur    text;
  v_name   text := nullif(btrim(coalesce(_name, '')), '');
  v_old    public.tenant_public_holidays%rowtype;
  v_id     uuid;
begin
  if v_uid is null then raise exception 'auth required' using errcode = '42501'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  if not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'company_admin_required' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_organisation' using errcode = '42501'; end if;
  v_jur := public._tenant_holiday_jurisdiction(v_tenant);
  if v_jur = 'NATIONAL' then
    raise exception 'organisation_state_unknown' using errcode = '22023',
      hint = 'Set the organisation timezone to your state (Settings) before editing state holidays.';
  end if;
  if _holiday_date is null then raise exception 'date_required' using errcode = '22023'; end if;
  if _action not in ('add', 'remove') then raise exception 'invalid_action' using errcode = '22023'; end if;
  if _reason is not null and length(_reason) > 500 then raise exception 'reason_too_long' using errcode = '22023'; end if;

  if _action = 'add' then
    if v_name is null or length(v_name) < 2 or length(v_name) > 120 then
      raise exception 'name_required' using errcode = '22023';
    end if;
    if exists (select 1 from public.public_holidays h
                where h.holiday_date = _holiday_date and h.jurisdiction in ('NATIONAL', v_jur)) then
      raise exception 'already_a_public_holiday' using errcode = '23505';
    end if;
  else
    if exists (select 1 from public.public_holidays h where h.holiday_date = _holiday_date and h.jurisdiction = 'NATIONAL') then
      raise exception 'national_holiday_not_editable' using errcode = '42501';
    end if;
    select h.name into v_name from public.public_holidays h
     where h.holiday_date = _holiday_date and h.jurisdiction = v_jur
     order by h.name limit 1;
    if v_name is null then raise exception 'not_a_state_holiday' using errcode = '22023'; end if;
  end if;

  select * into v_old from public.tenant_public_holidays
   where tenant_id = v_tenant and jurisdiction = v_jur and holiday_date = _holiday_date;

  insert into public.tenant_public_holidays (tenant_id, jurisdiction, holiday_date, action, name, reason, created_by)
  values (v_tenant, v_jur, _holiday_date, _action, v_name, nullif(btrim(coalesce(_reason, '')), ''), v_uid)
  on conflict (tenant_id, jurisdiction, holiday_date)
  do update set action = excluded.action, name = excluded.name, reason = excluded.reason,
                created_by = excluded.created_by, updated_at = now()
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'tenant_holiday_override_set', 'tenant_public_holidays', v_id,
          case when v_old.id is null then null else to_jsonb(v_old) end,
          jsonb_build_object('jurisdiction', v_jur, 'holiday_date', _holiday_date, 'action', _action, 'name', v_name));
  return v_id;
end;
$$;

create or replace function public.delete_tenant_holiday_override(_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid;
  v_old    public.tenant_public_holidays%rowtype;
begin
  if v_uid is null then raise exception 'auth required' using errcode = '42501'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  if not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'company_admin_required' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  delete from public.tenant_public_holidays where id = _id and tenant_id = v_tenant
  returning * into v_old;
  if v_old.id is null then raise exception 'override_not_found' using errcode = 'P0002'; end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'tenant_holiday_override_deleted', 'tenant_public_holidays', v_old.id, to_jsonb(v_old), null);
end;
$$;

revoke all on function public.set_tenant_holiday_override(date, text, text, text) from public, anon;
revoke all on function public.delete_tenant_holiday_override(uuid) from public, anon;
grant execute on function public.set_tenant_holiday_override(date, text, text, text) to authenticated, service_role;
grant execute on function public.delete_tenant_holiday_override(uuid) to authenticated, service_role;
-- Internal: only the SECURITY DEFINER functions above call it. Not granted to authenticated, so a
-- user can't probe another organisation's state by tenant id.
revoke all on function public._tenant_holiday_jurisdiction(uuid) from public, anon, authenticated;
grant execute on function public._tenant_holiday_jurisdiction(uuid) to service_role;

select public._attach_auditor_write_block();
