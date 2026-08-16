-- Phase 5 — claiming gates: price cap ENFORCED, claim window, evidence, remittance timing,
-- and the two-strike hold applied to the mirror path.
--
-- WHY TRIGGERS AND NOT EDITS TO THE BIG FUNCTIONS. bill_completed_shift is 15KB and
-- review_subcontractor_claim is 8KB, and between them they are not the only writers — the mirror
-- path, manual entry and CSV import all create priced rows too. Editing them would be a large
-- diff that still left doors open. The lesson already learned here is that the money chain having
-- ONE door is what let unpriced work through; so these gates sit on the TABLES, where every path
-- must pass regardless of which function it came from.
--
-- ---------------------------------------------------------------------------
-- WHAT WAS WRONG
-- ---------------------------------------------------------------------------
-- * The NDIS price cap NEVER blocked anything. ndis_price_cap() is correctly built — PAPL-backed,
--   point-in-time, geography-aware — and had exactly ZERO callers in SQL. Marketing says "if a line
--   exceeds the cap, we don't pay it". It did not. bill_completed_shift checked only that a price
--   EXISTED and then used it verbatim, while writing an audit line asserting
--   'rate_source':'ndis_price_guide' that nothing had verified.
-- * A remittance was payable the moment the invoice was raised — long before any funder paid.
--   provider_remittances had no funder_paid_at, no due date, nothing. In the mirror path it was
--   inserted BEFORE the umbrella invoice was even attempted, so a subcontractor was payable even
--   when invoicing failed outright.
-- * The two-strike hold worked only on the native path. review_subcontractor_claim hard-codes
--   'pending' and never calls contractor_on_hold(), so an on-hold subcontractor's mirror claims
--   were immediately payable — precisely the case the hold exists for.
-- * mark_remittance_paid() did not look at the current status, so 'held' -> 'paid' was one click.
-- * There was no claim window at all: a service from any date could be claimed today.

-- ---------------------------------------------------------------------------
-- 1. Configuration, because §7 forbids hardcoding a rule that can change
-- ---------------------------------------------------------------------------
create table if not exists public.claim_gate_config (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,

  -- 'enforce' blocks a claim priced above a KNOWN cap and allows an item with no cap row.
  -- 'strict' also blocks when no cap can be found. 'off' records but never blocks.
  price_cap_mode text not null default 'enforce',

  -- The claim window. 30 days is the spec's aged-care figure and is the default here, NOT a
  -- verified regulator rule for every programme — NDIS payment-request timeframes differ. It is
  -- configurable precisely so an operator can set what their programme actually requires, and
  -- 0 disables the window.
  claim_window_days integer not null default 30,

  -- Evidence. Default false so this migration cannot silently stop existing billing; turning it on
  -- is a deliberate act once a tenant knows its attendance capture is reliable.
  require_attendance boolean not null default false,

  -- Days after the FUNDER's money clears before a subcontractor remittance becomes payable.
  remittance_days_after_funder_payment integer not null default 7,
  -- When true, a remittance cannot be paid until the funder payment is recorded. Default false so
  -- existing remittances are not stranded; a tenant turns it on when it starts recording receipts.
  require_funder_payment_before_remittance boolean not null default false,

  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname='cgc_cap_mode_ck') then
    alter table public.claim_gate_config add constraint cgc_cap_mode_ck
      check (price_cap_mode in ('off','enforce','strict'));
  end if;
  if not exists (select 1 from pg_constraint where conname='cgc_window_ck') then
    alter table public.claim_gate_config add constraint cgc_window_ck
      check (claim_window_days between 0 and 3650);
  end if;
end $$;

alter table public.claim_gate_config enable row level security;

drop policy if exists cgc_read on public.claim_gate_config;
create policy cgc_read on public.claim_gate_config for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists cgc_write on public.claim_gate_config;
create policy cgc_write on public.claim_gate_config for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin')))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin')));

drop trigger if exists trg_cgc_updated_at on public.claim_gate_config;
create trigger trg_cgc_updated_at before update on public.claim_gate_config
  for each row execute function public.set_updated_at();

grant select, insert, update on public.claim_gate_config to authenticated;

create or replace function public.claim_gates_for(_tenant uuid)
returns public.claim_gate_config
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare c public.claim_gate_config;
begin
  select * into c from public.claim_gate_config where tenant_id = _tenant;
  if not found then
    -- Defaults apply to a tenant that has never configured anything, so the gate is live from day
    -- one rather than waiting for someone to opt in.
    c.tenant_id := _tenant;
    c.price_cap_mode := 'enforce';
    c.claim_window_days := 30;
    c.require_attendance := false;
    c.remittance_days_after_funder_payment := 7;
    c.require_funder_payment_before_remittance := false;
  end if;
  return c;
end $$;

revoke all on function public.claim_gates_for(uuid) from public, anon;
grant execute on function public.claim_gates_for(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Price cap — enforced on the claim itself, so every path passes through it
-- ---------------------------------------------------------------------------
alter table public.ndis_claims
  add column if not exists price_cap_at_claim numeric(12,2),
  add column if not exists price_cap_verified boolean,
  add column if not exists evidence_note text;

comment on column public.ndis_claims.price_cap_verified is
  'True when a PAPL cap was found and the unit price was checked against it. FALSE means no cap row '
  'existed for that item on that date — the claim is NOT verified, and price_cap_at_claim is null. '
  'Quoted and stated supports legitimately have no cap; an unloaded catalogue does not.';

create or replace function public.tg_enforce_claim_gates()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  cfg public.claim_gate_config;
  v_cap numeric;
  v_date date;
  v_geo text := 'national';
  v_age int;
begin
  cfg := public.claim_gates_for(new.tenant_id);

  -- ---- price cap -------------------------------------------------------
  v_date := coalesce(new.supports_delivered_from, new.claim_date, current_date);

  if new.support_item_number is not null then
    v_cap := public.ndis_price_cap(new.support_item_number, v_geo, v_date);
  end if;

  new.price_cap_at_claim := v_cap;
  new.price_cap_verified := (v_cap is not null);

  if cfg.price_cap_mode <> 'off' then
    if v_cap is not null and coalesce(new.unit_price, 0) > v_cap then
      raise exception
        'Price cap exceeded: % is capped at % for % but this claim is priced at %. Reprice the line or claim it as a quoted support.',
        new.support_item_number,
        to_char(v_cap, 'FM$999,999,990.00'),
        to_char(v_date, 'DD Mon YYYY'),
        to_char(new.unit_price, 'FM$999,999,990.00')
        using errcode = '22023';
    end if;

    -- 'strict' additionally refuses what it cannot verify. Off by default because quoted and stated
    -- supports genuinely have no published cap, and blocking those would stop lawful claims.
    if cfg.price_cap_mode = 'strict' and v_cap is null then
      raise exception
        'No published price cap found for % on %, and this organisation requires every claim to be cap-verified.',
        coalesce(new.support_item_number, '(no item number)'), to_char(v_date, 'DD Mon YYYY')
        using errcode = '22023';
    end if;
  end if;

  -- ---- claim window ----------------------------------------------------
  -- Only on INSERT: re-saving an old claim to correct a typo must not become impossible just
  -- because time has passed.
  if tg_op = 'INSERT' and cfg.claim_window_days > 0 and new.supports_delivered_from is not null then
    v_age := current_date - new.supports_delivered_from;
    if v_age > cfg.claim_window_days then
      raise exception
        'Outside the claim window: the support was delivered % days ago and this organisation claims within % days.',
        v_age, cfg.claim_window_days
        using errcode = '22023';
    end if;
  end if;

  -- ---- evidence --------------------------------------------------------
  -- A shift with no attendance record bills at full rostered hours. Where a tenant has turned this
  -- on, a claim tied to a shift must have attendance behind it.
  if tg_op = 'INSERT' and cfg.require_attendance and new.shift_id is not null then
    if not exists (select 1 from public.client_attendance a
                    where a.shift_id = new.shift_id and coalesce(a.worked_hours, 0) > 0) then
      raise exception
        'No attendance recorded for this shift, so there is no evidence the support was delivered.'
        using errcode = '22023';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_ndis_claims_gates on public.ndis_claims;
create trigger trg_ndis_claims_gates
  before insert or update of unit_price, support_item_number, supports_delivered_from
  on public.ndis_claims
  for each row execute function public.tg_enforce_claim_gates();

comment on function public.tg_enforce_claim_gates() is
  'Price cap, claim window and evidence, enforced on the CLAIM ROW so that every path — native '
  'billing, the subcontractor mirror, manual entry, CSV import — passes the same gate. Enforcing '
  'inside bill_completed_shift would have covered one door out of four.';

-- Where the cap could not be checked, so the gap is visible rather than assumed away.
create or replace function public.unverified_price_claims(_tenant uuid default null)
returns table (id uuid, support_item_number text, unit_price numeric, service_date date, total numeric)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select c.id, c.support_item_number, c.unit_price,
         coalesce(c.supports_delivered_from, c.claim_date), c.total
    from public.ndis_claims c
   where c.tenant_id = coalesce(_tenant, public.get_user_tenant_id(auth.uid()))
     and coalesce(c.price_cap_verified, false) = false
   order by c.created_at desc;
$$;

revoke all on function public.unverified_price_claims(uuid) from public, anon;
grant execute on function public.unverified_price_claims(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Remittance timing, and the two-strike hold on EVERY path
-- ---------------------------------------------------------------------------
alter table public.provider_remittances
  add column if not exists funder_paid_at timestamptz,
  add column if not exists payable_after date,
  add column if not exists held_reason text,
  add column if not exists paid_at timestamptz;

comment on column public.provider_remittances.payable_after is
  'Set when the funder''s payment is recorded, not when the invoice is raised. Until then a '
  'remittance is a liability we have not been funded for.';

create or replace function public.tg_remittance_hold_and_timing()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  -- The two-strike hold, applied wherever the remittance came from. review_subcontractor_claim
  -- hard-codes 'pending' and never asks; asking here means it cannot forget.
  if tg_op = 'INSERT' and new.provider_id is not null then
    if public.contractor_on_hold(new.provider_id) then
      new.status := 'held';
      new.held_reason := coalesce(new.held_reason,
        'Two or more unresolved compliance faults in the last 90 days.');
    end if;
  end if;

  -- Payability follows the funder's money, not our invoice.
  if new.funder_paid_at is not null and new.payable_after is null then
    new.payable_after := (new.funder_paid_at
      + make_interval(days => coalesce(
          (select remittance_days_after_funder_payment from public.claim_gate_config
            where tenant_id = new.tenant_id), 7)))::date;
  end if;

  return new;
end $$;

drop trigger if exists trg_remittance_hold_timing on public.provider_remittances;
create trigger trg_remittance_hold_timing
  before insert or update of funder_paid_at, provider_id
  on public.provider_remittances
  for each row execute function public.tg_remittance_hold_and_timing();

-- Record the funder's payment. This is the event that starts the clock.
create or replace function public.record_funder_payment(_remittance_id uuid, _paid_at timestamptz default now())
returns date
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_after date;
begin
  if not (public.has_role(auth.uid(),'manager') or public.has_role(auth.uid(),'company_admin')
          or public.has_role(auth.uid(),'platform_admin')) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select tenant_id into v_tenant from public.provider_remittances where id = _remittance_id;
  if v_tenant is null then raise exception 'remittance not found' using errcode='42704'; end if;
  if v_tenant <> public.get_user_tenant_id(auth.uid())
     and not public.has_role(auth.uid(),'platform_admin') then
    raise exception 'forbidden' using errcode='42501';
  end if;

  update public.provider_remittances
     set funder_paid_at = _paid_at, payable_after = null, updated_at = now()
   where id = _remittance_id
  returning payable_after into v_after;

  return v_after;
end $$;

revoke all on function public.record_funder_payment(uuid,timestamptz) from public, anon;
grant execute on function public.record_funder_payment(uuid,timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. mark_remittance_paid must not launder a held remittance
-- ---------------------------------------------------------------------------
create or replace function public.mark_remittance_paid(_remittance_id uuid)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_uid uuid := auth.uid();
  r public.provider_remittances;
  cfg public.claim_gate_config;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF NOT (public.has_role(v_uid,'manager'::app_role)
       OR public.has_role(v_uid,'company_admin'::app_role)
       OR public.has_role(v_uid,'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO r FROM public.provider_remittances WHERE id = _remittance_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT public.has_role(v_uid,'platform_admin'::app_role)
     AND r.tenant_id <> public.get_user_tenant_id(v_uid) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  -- A held remittance is held BECAUSE of unresolved compliance faults. Paying it out was one click
  -- away, which made the two-strike hold advisory in practice.
  IF r.status = 'held' THEN
    RAISE EXCEPTION 'This remittance is on hold: %. Resolve the compliance faults first.',
      coalesce(r.held_reason, 'unresolved compliance faults');
  END IF;
  IF r.status = 'paid' THEN
    RETURN 'paid';   -- idempotent
  END IF;
  IF r.status NOT IN ('pending','approved') THEN
    RAISE EXCEPTION 'cannot pay a remittance with status %', r.status;
  END IF;

  cfg := public.claim_gates_for(r.tenant_id);
  IF cfg.require_funder_payment_before_remittance AND r.funder_paid_at IS NULL THEN
    RAISE EXCEPTION
      'The funder has not paid this yet. Record the funder payment first — a remittance paid before we are funded is money out the door against nothing.';
  END IF;
  IF r.payable_after IS NOT NULL AND r.payable_after > current_date THEN
    RAISE EXCEPTION 'Not payable until % (% days after the funder paid).',
      to_char(r.payable_after, 'DD Mon YYYY'), cfg.remittance_days_after_funder_payment;
  END IF;

  UPDATE public.provider_remittances
     SET status = 'paid', paid_at = now(), updated_at = now()
   WHERE id = _remittance_id;
  RETURN 'paid';
END $function$;

-- ---------------------------------------------------------------------------
-- 5. Assertions
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                  where c.relname='ndis_claims' and t.tgname='trg_ndis_claims_gates') then
    raise exception 'the claim gate trigger is missing — the price cap would stay decorative';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                  where c.relname='provider_remittances' and t.tgname='trg_remittance_hold_timing') then
    raise exception 'the remittance hold trigger is missing';
  end if;
  -- The cap function must actually resolve something, or the gate is inert whatever the mode says.
  if (select count(*) from ndis.papl_catalogue) < 100 then
    raise exception 'the PAPL catalogue looks unloaded (% rows) — a cap gate with no caps is theatre',
      (select count(*) from ndis.papl_catalogue);
  end if;
end $$;
