-- Phase G1 — cancellations run TWO independent rule sets (addendum §5, hard
-- rule 4). Until now "cancel" was a bare status flip: no notice evaluation, no
-- worker-pay decision, no claimability record, no pay item — the exact failure
-- the handoff calls out.
--
--   shift_cancellations      the event record: notice arithmetic, BOTH
--                            outcomes (worker-pay per tenant policy CANC-01,
--                            claimability per the PAPL short-notice rules),
--                            the three attestable claiming conditions, and
--                            the forgone revenue when the gap absorbs a
--                            claimable slot.
--   cancellation_pay_items   the payable obligation that survives the shift:
--                            SCHADS interpretation snapshot, min-engagement
--                            floored hours, pending → paid (payroll folds it
--                            in) or superseded (a fill shift covers the freed
--                            window — worker paid for worked time instead, no
--                            double-pay).
--   fill supersession        AFTER INSERT trigger on client_shifts: a new
--                            shift for the same worker overlapping a pending
--                            pay item's window supersedes it atomically, on
--                            EVERY path that creates shifts.
--
-- The 48h-vs-7-day policy question (handoff §7) remains the operator's:
-- CANC-01 defaults to 48h and is tenant-tunable; both rule sets are always
-- evaluated regardless of the dial.

create table if not exists public.shift_cancellations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  shift_id uuid not null references public.client_shifts(id) on delete cascade,
  cancelled_at timestamptz not null default now(),
  cancelled_by_kind text not null default 'participant',
  reason text,
  notice_hours numeric(8,1),
  clear_days integer,
  clear_business_days integer,
  worker_pay_outcome text not null,
  worker_pay_window_hours integer not null,
  claim_rule text,
  claim_outcome text not null,
  -- The three PAPL claiming conditions, attested by the person cancelling:
  could_not_refill boolean not null default false,
  worker_had_to_be_paid boolean not null default false,
  term_in_service_agreement boolean not null default false,
  forgone_revenue numeric(12,2),
  pay_item_id uuid,
  claim_id uuid references public.ndis_claims(id) on delete set null,
  fill_shift_id uuid references public.client_shifts(id) on delete set null,
  superseded_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (shift_id),
  check (cancelled_by_kind in ('participant','family','clinic','provider','worker')),
  check (worker_pay_outcome in ('payable','not_payable')),
  check (claim_outcome in ('claimable','not_claimable','gap_absorbed'))
);

comment on table public.shift_cancellations is
  'One row per cancelled shift: notice arithmetic, worker-pay outcome (tenant policy CANC-01) and '
  'NDIS claimability (PAPL short-notice rules + three attested conditions) evaluated INDEPENDENTLY. '
  'gap_absorbed = short-notice claimable but for the unpaid worker — recorded, never silent.';

create table if not exists public.cancellation_pay_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  shift_id uuid not null references public.client_shifts(id) on delete cascade,
  shift_date date not null,
  window_start time not null,
  window_end time not null,
  hours numeric(6,2) not null,            -- min-engagement floored
  amount_estimate numeric(12,2),          -- SCHADS interpretation at cancellation
  schads_snapshot jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  payroll_run_id uuid,
  fill_shift_id uuid references public.client_shifts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shift_id),
  check (status in ('pending','superseded','paid'))
);

create index if not exists cancellation_pay_items_pending_idx
  on public.cancellation_pay_items (tenant_id, employee_id, shift_date) where status = 'pending';

comment on table public.cancellation_pay_items is
  'The worker-pay obligation from a short-notice cancellation, carrying the SCHADS interpretation '
  'so it survives to the payslip even though the shift is gone. pending → paid (payroll run folds '
  'it in) or superseded (an accepted fill shift covers the freed window — no double-pay, ever).';

do $$
declare t text;
begin
  foreach t in array array['shift_cancellations','cancellation_pay_items']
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

-- ---------------------------------------------------------------------------
-- CANC-01 joins the policy engine (rule defaults live in ops_policy_rule_for)
-- ---------------------------------------------------------------------------
create or replace function public.ops_policy_rule_for(_tenant uuid, _rule text)
returns public.ops_policy_rules
language plpgsql stable
security definer set search_path to 'public', 'pg_catalog'
as $$
declare r public.ops_policy_rules;
begin
  select * into r from public.ops_policy_rules where tenant_id = _tenant and rule_id = _rule;
  if not found then
    r.tenant_id := _tenant;
    r.rule_id := _rule;
    -- TS-01 (auto-approval) is opt-in; CANC-01 is a POLICY DIAL, not an
    -- automation — its default (48h worker-pay window) applies immediately.
    r.enabled := (_rule = 'CANC-01');
    r.version := 1;
    r.params := case _rule
      when 'TS-01' then '{"tolerance_minutes": 15, "geofence_required": false}'::jsonb
      when 'CANC-01' then '{"worker_pay_window_hours": 48}'::jsonb
      else '{}'::jsonb end;
  end if;
  return r;
end $$;
revoke all on function public.ops_policy_rule_for(uuid, text) from public, anon;
grant execute on function public.ops_policy_rule_for(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Fill supersession — on EVERY path that creates shifts
-- ---------------------------------------------------------------------------
create or replace function public.tg_supersede_cancellation_pay()
returns trigger
language plpgsql
security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  p public.cancellation_pay_items;
begin
  if new.employee_id is null or coalesce(new.status, '') = 'cancelled' then
    return new;
  end if;
  -- A pending pay item for this worker on this date whose freed window
  -- overlaps the new shift: the fill supersedes the pay item — the worker is
  -- paid for worked time, the hours claim as delivered support, no double-pay.
  select * into p
    from public.cancellation_pay_items cpi
   where cpi.tenant_id = new.tenant_id
     and cpi.employee_id = new.employee_id
     and cpi.shift_date = new.shift_date
     and cpi.status = 'pending'
     and cpi.window_start < new.end_time
     and cpi.window_end > new.start_time
   limit 1;
  if p.id is null then return new; end if;

  update public.cancellation_pay_items
     set status = 'superseded', fill_shift_id = new.id, updated_at = now()
   where id = p.id;
  update public.shift_cancellations
     set fill_shift_id = new.id, superseded_at = now()
   where pay_item_id = p.id;
  -- The freed window is filled — the ops-inbox card resolves itself.
  update public.ops_exceptions
     set status = 'resolved', resolution_action = 'fill_shift_accepted',
         resolution_note = 'a fill shift covering the window superseded the pay item',
         resolved_at = now(), updated_at = now()
   where tenant_id = new.tenant_id and type = 'cancellation_payable'
     and source_table = 'cancellation_pay_items' and source_id = p.id::text
     and status = 'open';

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (new.tenant_id, auth.uid(), 'cancellation_pay_superseded', 'cancellation_pay_items', p.id,
            jsonb_build_object('fill_shift_id', new.id, 'cancelled_shift_id', p.shift_id,
                               'hours_no_longer_payable', p.hours));
  exception when others then null;
  end;
  return new;
end $$;

drop trigger if exists trg_supersede_cancellation_pay on public.client_shifts;
create trigger trg_supersede_cancellation_pay
  after insert on public.client_shifts
  for each row execute function public.tg_supersede_cancellation_pay();

-- Trigger-fn EXECUTE sweep (hosted migrations grant PUBLIC on new functions).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'pg_catalog.trigger'::regtype
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
declare r public.ops_policy_rules;
begin
  r := public.ops_policy_rule_for(gen_random_uuid(), 'CANC-01');
  if (r.params->>'worker_pay_window_hours')::int <> 48 then
    raise exception 'CANC-01 default worker-pay window should be 48h';
  end if;
  r := public.ops_policy_rule_for(gen_random_uuid(), 'TS-01');
  if r.enabled or (r.params->>'tolerance_minutes')::int <> 15 then
    raise exception 'TS-01 defaults must be unchanged by the CANC-01 addition';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'client_shifts' and t.tgname = 'trg_supersede_cancellation_pay') then
    raise exception 'the fill-supersession trigger is missing';
  end if;
end $$;
