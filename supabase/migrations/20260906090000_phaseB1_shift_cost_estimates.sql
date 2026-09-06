-- Phase B1 — the margin computed at rostering, persisted.
--
-- Differentiator 1 of the handoff: "the SCHADS margin computed at rostering
-- survives unchanged to the payslip and the claim." Phase A1 made every
-- surface compute from the SAME inputs; this table makes the roster-time
-- interpretation a RECORD — what the platform believed a shift would cost and
-- earn at the moment it was rostered, with the award coordinates it used.
-- Completion then writes actuals to shift_pay, and estimate-vs-actual drift
-- becomes an auditable, queryable fact instead of a vibe.
--
-- Written best-effort from the app (ShiftsTab create, auto-assignment) — an
-- estimate failure must never block rostering. One row per shift, overwritten
-- on recompute (reassignment/reprice); the shift_pay row is the actuals side.

create table if not exists public.shift_cost_estimates (
  shift_id uuid primary key references public.client_shifts(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete set null,

  -- The award interpretation used (the thing that must survive):
  day_type text,
  schads_level integer,
  pay_point integer,
  stream text,
  employment_type text,
  is_casual boolean,
  rate_verified boolean,

  -- The billing interpretation:
  billing_unit text,          -- 'H' bills hours; anything else one occurrence
  est_hours numeric(8,2),
  est_paid_hours numeric(8,2), -- after the SCHADS minimum-engagement floor
  est_wage numeric(12,2),
  est_revenue numeric(12,2),
  est_margin numeric(12,2),

  breakdown text,
  computed_at timestamptz not null default now(),
  computed_by uuid
);

create index if not exists shift_cost_estimates_tenant_idx
  on public.shift_cost_estimates (tenant_id, computed_at desc);

alter table public.shift_cost_estimates enable row level security;

drop policy if exists sce_read on public.shift_cost_estimates;
create policy sce_read on public.shift_cost_estimates for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists sce_write on public.shift_cost_estimates;
create policy sce_write on public.shift_cost_estimates for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_tenant_staff(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and public.is_tenant_staff(auth.uid()));

-- Read-only auditors must never write the data they audit (CI-gated pattern).
create policy auditor_no_insert on public.shift_cost_estimates as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.shift_cost_estimates as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.shift_cost_estimates as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

grant select, insert, update, delete on public.shift_cost_estimates to authenticated;
grant select, insert, update, delete on public.shift_cost_estimates to service_role;

comment on table public.shift_cost_estimates is
  'The roster-time SCHADS interpretation of a shift: award coordinates, billing unit, estimated '
  'wage/revenue/margin (paid hours include the minimum-engagement floor). One row per shift, '
  'overwritten on recompute; shift_pay holds the completion-time actuals. Best-effort writes — '
  'an estimate must never block rostering.';

do $$
begin
  if not exists (select 1 from pg_policies where schemaname='public'
                  and tablename='shift_cost_estimates' and policyname='auditor_no_update') then
    raise exception 'auditor write-block missing on shift_cost_estimates';
  end if;
end $$;
