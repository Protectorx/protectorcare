-- Phase B2 — sleepover active periods, device-logged live (handoff hard rule 8:
-- "Sleepover active periods are device-logged live (start/stop), never
-- reconstructed — they drive pay and claims").
--
-- Until now a sleepover was a boolean + a flat allowance, and the only hours
-- available were the roster span — so a 22:00–06:00 sleepover priced as 8h of
-- night-rate work PLUS the allowance (overpay), with no way to record the
-- 40 minutes the worker was actually up. This table is the primary record:
-- the worker taps start when woken and stop when back down; pay prices the
-- logged bands (night/evening loadings per the real timestamps) on top of the
-- allowance, and an undisturbed night correctly pays the allowance alone.
--
-- Append-only per the RBAC hard gates: a period may be CLOSED once
-- (end_ts null → value) and is immutable after that; corrections are new
-- rows. No client role can delete.

create table if not exists public.sleepover_periods (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  shift_id uuid not null references public.client_shifts(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete set null,
  start_ts timestamptz not null,
  end_ts timestamptz,
  source text not null default 'device',
  note text,
  created_at timestamptz not null default now(),
  created_by uuid
);

create index if not exists sleepover_periods_shift_idx on public.sleepover_periods (shift_id, start_ts);
create index if not exists sleepover_periods_tenant_idx on public.sleepover_periods (tenant_id, start_ts desc);

-- Close-only lifecycle, enforced below the app layer.
create or replace function public.tg_sleepover_period_close_only()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
begin
  if tg_op = 'DELETE' then
    -- Append-only for every client role; service contexts (auth.uid() null)
    -- may remove rows (e.g. cascade cleanup, support tooling).
    if auth.uid() is not null then
      raise exception 'sleepover periods are append-only — corrections are new rows'
        using errcode = '42501';
    end if;
    return old;
  end if;

  if old.end_ts is not null then
    raise exception 'a closed sleepover period is immutable — corrections are new rows'
      using errcode = '42501';
  end if;
  if new.start_ts is distinct from old.start_ts
     or new.shift_id is distinct from old.shift_id
     or new.tenant_id is distinct from old.tenant_id
     or new.employee_id is distinct from old.employee_id
     or new.source is distinct from old.source then
    raise exception 'only end_ts (and note) may change when closing a sleepover period'
      using errcode = '42501';
  end if;
  if new.end_ts is not null then
    if new.end_ts <= new.start_ts then
      raise exception 'end must be after start' using errcode = '22023';
    end if;
    if new.end_ts - new.start_ts > interval '12 hours' then
      raise exception 'an active period longer than 12 hours is a logging error — close and correct with new rows'
        using errcode = '22023';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_sleepover_period_close_only on public.sleepover_periods;
create trigger trg_sleepover_period_close_only
  before update or delete on public.sleepover_periods
  for each row execute function public.tg_sleepover_period_close_only();

alter table public.sleepover_periods enable row level security;

drop policy if exists slp_read on public.sleepover_periods;
create policy slp_read on public.sleepover_periods for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

-- The logging worker writes their own periods; tenant staff may also write
-- (e.g. closing a period a worker forgot). The trigger above still enforces
-- the close-only lifecycle for everyone.
drop policy if exists slp_insert on public.sleepover_periods;
create policy slp_insert on public.sleepover_periods for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.is_tenant_staff(auth.uid())
                   or employee_id = public.my_employee_id()));

drop policy if exists slp_update on public.sleepover_periods;
create policy slp_update on public.sleepover_periods for update to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid())
              or employee_id = public.my_employee_id()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

-- No DELETE policy for authenticated: deny-all + the trigger backstop.

create policy auditor_no_insert on public.sleepover_periods as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.sleepover_periods as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.sleepover_periods as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

grant select, insert, update on public.sleepover_periods to authenticated;
grant select, insert, update, delete on public.sleepover_periods to service_role;

comment on table public.sleepover_periods is
  'Device-logged active time during sleepover shifts (start/stop, live — never reconstructed). '
  'The primary record driving sleepover pay (active bands priced on top of the allowance) and, '
  'later, active-hour claim lines. Close-only lifecycle; corrections are new rows.';

do $$
begin
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'sleepover_periods' and t.tgname = 'trg_sleepover_period_close_only') then
    raise exception 'sleepover close-only trigger is missing';
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public'
                  and tablename = 'sleepover_periods' and policyname = 'auditor_no_update') then
    raise exception 'auditor write-block missing on sleepover_periods';
  end if;
end $$;
