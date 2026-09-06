-- Phase C4 — the NDIS worker-screening STATE MACHINE (last slice of the
-- compliance-clocks task).
--
-- Until now screening was a generic expiring document: a worker whose
-- clearance was SUSPENDED or BARRED mid-term stayed rosterable until the
-- recorded expiry date passed, because "expired" was the only bad state the
-- system could express. The Worker Screening Rules model more states, and the
-- specs are explicit: state derives from the Worker Screening Database — no
-- manual override to cleared (RBAC note ³), s18(3) record fields, 7-year
-- retention with history.
--
--   screening_records         one CURRENT record per worker: state ∈
--                             (cleared | in_process_s14 | interim_bar |
--                              suspended | excluded | expired), check/
--                             application numbers, expiry, verification
--                             provenance.
--   screening_record_events   append-only history of every transition.
--   record_screening_verification()
--                             the ONLY write path (staff record the result of
--                             checking the NDISWSD portal; 'cleared' demands
--                             check number + expiry as evidence; everything is
--                             audit-logged). Direct writes are refused below
--                             the app layer.
--   worker_compliance_gap v2  a blocking STATE (interim_bar/suspended/
--                             excluded) or an expired clearance blocks
--                             rostering IMMEDIATELY on every assignment path
--                             (the C1 trigger already binds them all).
--                             Absence still passes by default; a tenant
--                             flips tenant_settings
--                             'screening_record_required' when ready to make
--                             presence mandatory.
--
-- Backfill: existing worker_screening documents seed a starting record
-- (cleared/expired by their expiry date, source marks the provenance).

create table if not exists public.screening_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  state text not null,
  check_number text,
  application_number text,
  outcome text,
  risk_assessed_role text,
  expiry_date date,
  verified_at timestamptz not null default now(),
  verified_by uuid,
  source text not null default 'ndiswsd_portal',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, employee_id)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'screening_state_ck') then
    alter table public.screening_records add constraint screening_state_ck
      check (state in ('cleared', 'in_process_s14', 'interim_bar', 'suspended', 'excluded', 'expired'));
  end if;
end $$;

create table if not exists public.screening_record_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  employee_id uuid not null,
  screening_record_id uuid not null,
  from_state text,
  to_state text not null,
  check_number text,
  expiry_date date,
  recorded_by uuid,
  recorded_at timestamptz not null default now()
);

create index if not exists screening_events_emp_idx on public.screening_record_events (employee_id, recorded_at desc);

-- The ONLY write path is the verification RPC (sets the transaction-local
-- flag) or a service context. "Cleared" cannot be typed into the table.
create or replace function public.tg_screening_write_guard()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
begin
  if tg_op = 'DELETE' then
    if auth.uid() is not null then
      raise exception 'screening records are retained for 7 years — they are never deleted from a client session'
        using errcode = '42501';
    end if;
    return old;
  end if;
  if auth.uid() is not null
     and coalesce(current_setting('app.screening_verification', true), '') <> 'on' then
    raise exception 'screening state derives from a recorded NDISWSD verification — use record_screening_verification(), never a direct write'
      using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_screening_write_guard on public.screening_records;
create trigger trg_screening_write_guard
  before insert or update or delete on public.screening_records
  for each row execute function public.tg_screening_write_guard();

-- Every transition lands in the append-only history.
create or replace function public.tg_screening_event_log()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
begin
  if tg_op = 'INSERT'
     or new.state is distinct from old.state
     or new.expiry_date is distinct from old.expiry_date then
    insert into public.screening_record_events
      (tenant_id, employee_id, screening_record_id, from_state, to_state,
       check_number, expiry_date, recorded_by)
    values (new.tenant_id, new.employee_id, new.id,
            case when tg_op = 'UPDATE' then old.state end, new.state,
            new.check_number, new.expiry_date, coalesce(new.verified_by, auth.uid()));
  end if;
  return new;
end $$;

drop trigger if exists trg_screening_event_log on public.screening_records;
create trigger trg_screening_event_log
  after insert or update on public.screening_records
  for each row execute function public.tg_screening_event_log();

create or replace function public.tg_screening_events_append_only()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
begin
  raise exception 'screening history is append-only' using errcode = '42501';
end $$;

drop trigger if exists trg_screening_events_append_only on public.screening_record_events;
create trigger trg_screening_events_append_only
  before update or delete on public.screening_record_events
  for each row execute function public.tg_screening_events_append_only();

alter table public.screening_records enable row level security;
alter table public.screening_record_events enable row level security;

drop policy if exists scr_read on public.screening_records;
create policy scr_read on public.screening_records for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists scr_write on public.screening_records;
create policy scr_write on public.screening_records for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));

drop policy if exists scre_read on public.screening_record_events;
create policy scre_read on public.screening_record_events for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

create policy auditor_no_insert on public.screening_records as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.screening_records as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.screening_records as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_insert on public.screening_record_events as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.screening_record_events as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.screening_record_events as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

grant select, insert, update on public.screening_records to authenticated;
grant select on public.screening_record_events to authenticated;
grant select, insert, update, delete on public.screening_records to service_role;
grant select, insert on public.screening_record_events to service_role;

comment on table public.screening_records is
  'CURRENT NDIS worker-screening state per worker (s18(3) fields). State derives from a recorded '
  'NDISWSD verification — record_screening_verification() is the only write path; there is no '
  'manual override to cleared. History in screening_record_events; 7-year retention.';

-- ---------------------------------------------------------------------------
-- The one write path
-- ---------------------------------------------------------------------------
create or replace function public.record_screening_verification(
  _employee uuid,
  _state text,
  _check_number text default null,
  _application_number text default null,
  _expiry date default null,
  _outcome text default null,
  _risk_assessed_role text default null,
  _notes text default null
) returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'only tenant staff may record a screening verification' using errcode = '42501';
  end if;
  select e.tenant_id into v_tenant from public.employees e where e.id = _employee;
  if v_tenant is null or v_tenant <> public.get_user_tenant_id(v_uid) then
    raise exception 'worker not found in your organisation' using errcode = '42501';
  end if;
  if _state not in ('cleared', 'in_process_s14', 'interim_bar', 'suspended', 'excluded', 'expired') then
    raise exception 'unknown screening state %', _state using errcode = '22023';
  end if;
  -- "Cleared" is a registry fact, not an opinion: it demands the check number
  -- and expiry from the Worker Screening Database as recorded evidence.
  if _state = 'cleared' and (coalesce(btrim(_check_number), '') = '' or _expiry is null) then
    raise exception 'a CLEARED verification requires the NDISWSD check number and its expiry date'
      using errcode = '22023';
  end if;

  perform set_config('app.screening_verification', 'on', true);

  insert into public.screening_records
    (tenant_id, employee_id, state, check_number, application_number, outcome,
     risk_assessed_role, expiry_date, verified_at, verified_by, source, notes)
  values
    (v_tenant, _employee, _state, nullif(btrim(_check_number), ''), nullif(btrim(_application_number), ''),
     _outcome, _risk_assessed_role, _expiry, now(), v_uid, 'ndiswsd_portal', _notes)
  on conflict (tenant_id, employee_id) do update
     set state = excluded.state,
         check_number = coalesce(excluded.check_number, public.screening_records.check_number),
         application_number = coalesce(excluded.application_number, public.screening_records.application_number),
         outcome = excluded.outcome,
         risk_assessed_role = coalesce(excluded.risk_assessed_role, public.screening_records.risk_assessed_role),
         expiry_date = excluded.expiry_date,
         verified_at = now(),
         verified_by = excluded.verified_by,
         source = excluded.source,
         notes = excluded.notes,
         updated_at = now()
  returning id into v_id;

  perform set_config('app.screening_verification', 'off', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'screening_verification_recorded', 'screening_records', v_id,
          jsonb_build_object('employee_id', _employee, 'state', _state,
                             'check_number', _check_number, 'expiry', _expiry));
  return v_id;
end $$;
revoke all on function public.record_screening_verification(uuid, text, text, text, date, text, text, text) from public, anon;
grant execute on function public.record_screening_verification(uuid, text, text, text, date, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- The gate learns the state machine
-- ---------------------------------------------------------------------------
create or replace function public.worker_compliance_gap(_employee uuid, _on date default current_date)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case
    -- A blocking STATE bites immediately — a mid-term suspension must never
    -- wait for a recorded expiry date to pass.
    when exists (
      select 1 from public.screening_records s
       where s.employee_id = _employee
         and (s.state in ('interim_bar', 'suspended', 'excluded', 'expired')
              or (s.state = 'cleared' and s.expiry_date is not null and s.expiry_date < _on))
    ) then 'the worker''s NDIS screening clearance is barred, suspended, excluded or expired'
    when exists (
      select 1 from public.document_compliance d
       where d.employee_id = _employee
         and d.blocks_shifts = true
         and (d.status is null
              or d.status not in ('valid', 'verified', 'approved')
              or (d.expiry_date is not null and d.expiry_date < _on))
    ) then 'a required screening/compliance document is missing, invalid or expired'
    -- Presence becomes mandatory per tenant, when the tenant is ready.
    when exists (
      select 1 from public.employees e
       join public.tenant_settings ts on ts.tenant_id = e.tenant_id
       where e.id = _employee
         and coalesce(ts.settings->>'screening_record_required', '') in ('true', 'on', '1')
         and not exists (select 1 from public.screening_records s2 where s2.employee_id = _employee)
    ) then 'no verified NDIS worker-screening record on file (this organisation requires one before rostering)'
  end;
$$;

-- ---------------------------------------------------------------------------
-- Backfill: existing worker_screening documents seed a starting record
-- ---------------------------------------------------------------------------
insert into public.screening_records
  (tenant_id, employee_id, state, expiry_date, verified_at, source, notes)
select distinct on (d.employee_id)
  d.tenant_id, d.employee_id,
  case when d.expiry_date is not null and d.expiry_date < current_date then 'expired' else 'cleared' end,
  d.expiry_date,
  coalesce(d.verified_at, d.created_at, now()),
  'backfill:document_compliance',
  'Seeded from the worker_screening compliance document; verify against the NDISWSD and re-record.'
from public.document_compliance d
join public.employees e on e.id = d.employee_id
where d.document_type = 'worker_screening' and d.employee_id is not null
order by d.employee_id, d.expiry_date desc nulls last
on conflict (tenant_id, employee_id) do nothing;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if position('screening_records' in
       lower(pg_get_functiondef('public.worker_compliance_gap(uuid,date)'::regprocedure))) = 0 then
    raise exception 'the compliance gate does not consult the screening state machine';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'screening_records' and t.tgname = 'trg_screening_write_guard') then
    raise exception 'the screening write guard is missing';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'screening_record_events' and t.tgname = 'trg_screening_events_append_only') then
    raise exception 'the screening history append-only guard is missing';
  end if;
end $$;
