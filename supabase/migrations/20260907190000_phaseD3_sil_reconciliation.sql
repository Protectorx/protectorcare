-- Phase D3 — SIL reconciliation: the record side of "claims generate from
-- coverage reconciled against the RoC, never from the roster".
--
-- The reconciliation MATH lives in TypeScript (src/lib/sil-reconcile.ts),
-- composed from the canonical rates engine — re-implementing window splits and
-- largest-remainder apportionment in SQL would create a second copy that
-- drifts (the repo's own hard-won lesson). These tables store what a run
-- concluded, what a human decided, and what was claimed:
--
--   sil_absences                resident away (hospital etc.): IRSS where the
--                               service agreement permits, otherwise write-off.
--                               NEVER silent redistribution to housemates.
--   sil_reconciliations         one run per house+period, with summary totals.
--   sil_reconciliation_lines    per-resident, per-window, per-date outcome —
--                               delivered / gap / extra / absence_irss /
--                               absence_writeoff / sleepover — each priced so
--                               the review queue shows both sides of the money.
--
-- sil_houses.high_intensity selects the 0138 claim series variant
-- (01_811–816 vs 01_801–806).

alter table public.sil_houses
  add column if not exists high_intensity boolean not null default false;

comment on column public.sil_houses.high_intensity is
  'Claims use the high-intensity 0138 series (01_811-816) instead of standard (01_801-806).';

create table if not exists public.sil_absences (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  house_id uuid not null references public.sil_houses(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  from_date date not null,
  to_date date not null,
  reason text,
  -- irss = claim the absent resident's share as Irregular SIL Supports (the
  -- service agreement must permit it); write_off = the share is not claimed.
  treatment text not null default 'irss',
  agreement_permits_irss boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  check (to_date >= from_date),
  check (treatment in ('irss', 'write_off'))
);

create index if not exists sil_absences_house_idx on public.sil_absences (house_id, from_date);

create table if not exists public.sil_reconciliations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  house_id uuid not null references public.sil_houses(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  status text not null default 'review',
  summary jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  claimed_by uuid,
  check (period_end >= period_start),
  check (status in ('review', 'claimed', 'void'))
);

create index if not exists sil_recon_house_idx on public.sil_reconciliations (house_id, period_start desc);

create table if not exists public.sil_reconciliation_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reconciliation_id uuid not null references public.sil_reconciliations(id) on delete cascade,
  service_date date not null,
  client_id uuid references public.clients(id) on delete set null,
  kind text not null,
  rate_window text,
  support_item_number text,
  unit text not null default 'H',
  minutes integer not null default 0,
  quantity numeric(10,4) not null default 0,
  unit_price numeric(12,2) not null default 0,
  amount numeric(12,2) not null default 0,
  share_fraction numeric(8,4),
  note text,
  claim_id uuid references public.ndis_claims(id) on delete set null,
  created_at timestamptz not null default now(),
  check (kind in ('delivered', 'gap', 'extra', 'absence_irss', 'absence_writeoff', 'sleepover', 'sleepover_active'))
);

create index if not exists sil_recon_lines_recon_idx on public.sil_reconciliation_lines (reconciliation_id);

comment on table public.sil_reconciliation_lines is
  'Per-resident, per-window reconciliation outcomes. delivered/sleepover/sleepover_active and '
  'absence_irss lines are claimable (IRSS carries the IRSS claim type); gap lines are foregone '
  'revenue AND an operational incident; extra lines are unpriced review items; absence_writeoff '
  'is recorded, never claimed, never redistributed.';

do $$
declare t text;
begin
  foreach t in array array['sil_absences','sil_reconciliations','sil_reconciliation_lines']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated
                    using (tenant_id = public.get_user_tenant_id(auth.uid()))', t, t);
    execute format('drop policy if exists %I_write on public.%I', t, t);
    execute format('create policy %I_write on public.%I for all to authenticated
                    using (tenant_id = public.get_user_tenant_id(auth.uid())
                           and public.is_tenant_staff(auth.uid()))
                    with check (tenant_id = public.get_user_tenant_id(auth.uid())
                                and public.is_tenant_staff(auth.uid()))', t, t);
    execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated
                    with check (not public.current_user_is_auditor())', t);
    execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- A claimed reconciliation is claiming history: lines freeze.
create or replace function public.tg_sil_recon_lines_freeze()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
declare v_status text;
begin
  select status into v_status from public.sil_reconciliations
   where id = coalesce(new.reconciliation_id, old.reconciliation_id);
  if v_status = 'claimed'
     and not (tg_op = 'UPDATE' and new.claim_id is distinct from old.claim_id
              and new.amount = old.amount and new.kind = old.kind
              and new.quantity = old.quantity) then
    raise exception 'this reconciliation has been claimed — its lines are frozen' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists trg_sil_recon_lines_freeze on public.sil_reconciliation_lines;
create trigger trg_sil_recon_lines_freeze
  before update or delete on public.sil_reconciliation_lines
  for each row execute function public.tg_sil_recon_lines_freeze();

do $$
begin
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'sil_reconciliation_lines' and t.tgname = 'trg_sil_recon_lines_freeze') then
    raise exception 'the reconciliation freeze trigger is missing';
  end if;
end $$;
