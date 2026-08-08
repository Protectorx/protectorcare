-- Drift backfill (#9): public.provider_remittances exists in PRODUCTION but was never created by any
-- committed migration on any branch (created out-of-band — a dashboard edit or a lost Lovable
-- migration). Every subcontractor-remittance path depends on it (bill_completed_shift,
-- review_subcontractor_claim, mark_remittance_paid, get_pending_remittances,
-- release_contractor_faults, plus the tiered-fee and reconciliation migrations), so a fresh
-- `supabase db reset` / replay would fail. This recreates it so version control can rebuild prod.
--
-- Dated just BEFORE the earliest reference (20260719190000_contractor_fault_tracking_two_strike,
-- which only touches the table inside a function body). Deliberately created WITHOUT:
--   * fee_tier      -> added later by 20260719210000 (ADD COLUMN IF NOT EXISTS — no-op after this)
--   * client_id FK  -> added later by 20260724190000 (ADD CONSTRAINT — would clash if duplicated)
-- Everything here is idempotent, so it is a safe no-op against the existing production table.
-- The auditor_no_* write-block policies are intentionally NOT recreated here — the auditor
-- write-block sweep migration adds them across all tables.

create table if not exists public.provider_remittances (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  provider_id uuid not null,
  client_id uuid,
  shift_id uuid,
  invoice_id uuid,
  gross_amount numeric not null check (gross_amount >= 0),
  platform_fee_pct numeric not null default 15,
  platform_fee_amount numeric not null check (platform_fee_amount >= 0),
  remittance_amount numeric not null check (remittance_amount >= 0),
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid
);

create index if not exists provider_remittances_provider_idx
  on public.provider_remittances (provider_id, status);
create index if not exists provider_remittances_tenant_idx
  on public.provider_remittances (tenant_id, created_at desc);
create unique index if not exists provider_remittances_shift_uidx
  on public.provider_remittances (shift_id) where shift_id is not null;

alter table public.provider_remittances enable row level security;

drop policy if exists provider_remittances_staff_read on public.provider_remittances;
create policy provider_remittances_staff_read on public.provider_remittances
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role)
           or public.has_role(auth.uid(), 'company_admin'::app_role)
           or public.has_role(auth.uid(), 'platform_admin'::app_role)));

drop policy if exists provider_remittances_staff_insert on public.provider_remittances;
create policy provider_remittances_staff_insert on public.provider_remittances
  for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role)
           or public.has_role(auth.uid(), 'company_admin'::app_role)
           or public.has_role(auth.uid(), 'platform_admin'::app_role)));
