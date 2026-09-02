#!/usr/bin/env python3
"""Generate the Phase A2 migration by transforming the live bill_completed_shift
definition (20260812100000) with anchored replacements, then appending the
claim-gates v2 section. Each anchor must match exactly once or we abort —
a silent partial transform is how money bugs are born."""
import re, sys, pathlib

root = pathlib.Path(__file__).resolve().parents[1] / "supabase" / "migrations"
src = (root / "20260812100000_phase2_flat_umbrella_fee.sql").read_text(encoding="utf-8")

# Extract the bill_completed_shift block: from its create statement to its comment.
start = src.index("create or replace function public.bill_completed_shift")
end = src.index("-- ---------------------------------------------------------------------------\n-- review_subcontractor_claim")
fn = src[start:end]

def replace_once(text: str, old: str, new: str, label: str) -> str:
    n = text.count(old)
    if n != 1:
        sys.exit(f"ANCHOR FAILED ({label}): expected 1 occurrence, found {n}")
    return text.replace(old, new)

fn = replace_once(fn,
    "  v_eng jsonb; v_cfg jsonb; v_plan uuid; v_class_id uuid; v_route text;",
    "  v_eng jsonb; v_cfg jsonb; v_plan uuid; v_class_id uuid; v_route text;\n"
    "  v_unit text; v_qty numeric; v_gst text;",
    "declare block")

fn = replace_once(fn,
    "  v_total := round(v_hours * s.unit_price, 2);",
    """  -- ---- UNIT OF MEASURE (phase A2) ----
  -- hours x unit_price is only right for HOURLY items. A per-occurrence item
  -- (e.g. sleepover 01_010/01_832 at $311.79 Each) was previously multiplied
  -- by the shift's worked hours, overbilling ~8-10x. The catalogue's unit
  -- governs: 'H' bills the worked hours; anything else (Each/Day/Week/Month/
  -- Year) bills ONE occurrence per completed shift.
  if s.ndis_support_item_number is not null then
    select pc.unit into v_unit
      from ndis.papl_catalogue pc
     where pc.item_number = s.ndis_support_item_number
       and pc.effective_from <= s.shift_date
       and (pc.effective_to is null or pc.effective_to >= s.shift_date)
     order by pc.effective_from desc
     limit 1;
    if v_unit is null then
      select case g.unit when 'Hour' then 'H' when 'Each' then 'E' when 'Day' then 'D'
                         when 'Week' then 'WK' when 'Month' then 'MON' when 'Year' then 'YR'
                         else g.unit end
        into v_unit
        from public.ndis_price_guide g
       where g.tenant_id = s.tenant_id and g.support_item_number = s.ndis_support_item_number
       order by g.effective_from desc nulls last
       limit 1;
    end if;
    select case g.gst_treatment::text when 'taxable' then 'P1' when 'out_of_scope' then 'P5'
                else null end
      into v_gst
      from public.ndis_price_guide g
     where g.tenant_id = s.tenant_id and g.support_item_number = s.ndis_support_item_number
     order by g.effective_from desc nulls last
     limit 1;
  end if;
  if coalesce(v_unit, 'H') in ('H', 'Hour') then
    v_qty := v_hours;
  else
    v_qty := 1;
  end if;
  v_total := round(v_qty * s.unit_price, 2);""",
    "total computation")

fn = replace_once(fn,
    "  insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)\n"
    "  values (v_invoice_id, v_desc || ' — ' || s.shift_date, v_hours, s.unit_price, v_total);",
    "  insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)\n"
    "  values (v_invoice_id, v_desc || ' — ' || s.shift_date, v_qty, s.unit_price, v_total);",
    "invoice_items quantity")

fn = replace_once(fn,
    "  values (s.tenant_id, v_invoice_id, v_desc, v_hours, s.unit_price, 0, s.shift_date, 1);",
    "  values (s.tenant_id, v_invoice_id, v_desc, v_qty, s.unit_price, 0, s.shift_date, 1);",
    "invoice_line_items quantity")

fn = replace_once(fn,
    """        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, status, invoice_id, shift_id, notes, engagement_classification_id)
        values
          (s.tenant_id, s.client_id, s.ndis_support_item_number, v_hours, s.unit_price, v_total,
           s.shift_date, 'draft', v_invoice_id, _shift_id,
           format('Auto-generated from completed shift on %s (server-billed)', s.shift_date),
           v_class_id);""",
    """        -- Complete claim rows at INSERT: without supports_delivered_from the
        -- claim-window gate never fired on this (dominant) path, and without
        -- hours the BPR Hours column exported blank on every hourly line.
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code,
           status, invoice_id, shift_id, notes, engagement_classification_id)
        values
          (s.tenant_id, s.client_id, s.ndis_support_item_number, v_qty, s.unit_price, v_total,
           s.shift_date, s.shift_date, s.shift_date,
           case when coalesce(v_unit, 'H') in ('H', 'Hour') then v_hours end,
           coalesce(v_gst, 'P2'),
           'draft', v_invoice_id, _shift_id,
           format('Auto-generated from completed shift on %s (server-billed)', s.shift_date),
           v_class_id);""",
    "ndis_claims insert")

fn = replace_once(fn,
    "    'total', v_total, 'hours', v_hours,",
    "    'total', v_total, 'hours', v_hours, 'quantity', v_qty, 'unit', coalesce(v_unit, 'H'),",
    "return jsonb")

fn = replace_once(fn,
    "comment on function public.bill_completed_shift(uuid,uuid) is\n"
    "  'Bills a completed shift. Routing comes from the ENGAGEMENT classification as at the SERVICE DATE; the umbrella fee is a FLAT 18% via umbrella_fee_fraction() (the recorded fee_tier is descriptive only).';",
    "comment on function public.bill_completed_shift(uuid,uuid) is\n"
    "  'Bills a completed shift. Routing comes from the ENGAGEMENT classification as at the SERVICE DATE; "
    "the umbrella fee is a FLAT 18% via umbrella_fee_fraction(). Unit-aware since phase A2: per-occurrence "
    "items (Each/Day/Week) bill one occurrence per shift, never hours x price. Claims are written complete "
    "(delivery dates, hours for hourly items, GST code) so the claim-window gate binds on this path.';",
    "function comment")

header = """-- Phase A2 — billing & claims correctness.
--
-- Three live money defects (handoff/gap-reports/01+03) and one policy fix:
--
-- 1. UNIT OF MEASURE. bill_completed_shift did hours x unit_price
--    unconditionally, so a per-Each item (sleepover $311.79) was overbilled
--    by the shift's worked hours. The catalogue's unit now governs.
-- 2. INCOMPLETE CLAIM ROWS. Auto-generated ndis_claims carried no
--    supports_delivered_from / hours / gst_code — so the claim-window gate
--    never fired on the dominant path and the BPR Hours column exported
--    blank. Claims are now written complete, and existing shift-linked rows
--    are backfilled.
-- 3. CLAIM WINDOW. The gate enforced a flat, tenant-configurable 30 days —
--    the spec's aged-care figure, not law. The statutory window (Act No. 66
--    of 2026) now ALWAYS applies: 730 days for supports delivered before
--    1 Dec 2026, 90 days from that date. A tenant setting can only narrow
--    it, never widen it; the default narrowing is none.
-- 4. PRICE CONTROL POSTURE. 2026-27 NDIS Pricing Schedule prices are a
--    "recommended maximum" — warn, don't reject. A new 'warn' mode records
--    the breach loudly (cap fields + evidence note + audit row) without
--    blocking, and becomes the default. 'enforce'/'strict' remain for
--    tenants that opt into hard caps, flippable if ministerial
--    determinations arrive. claim_gate_config has zero rows in prod, so
--    changing the fallback defaults changes every tenant coherently.

"""

gates = """
-- ---------------------------------------------------------------------------
-- Public seam for the browser billing path: the catalogue unit for an item.
-- The ndis schema is not exposed via PostgREST, and the browser twin of the
-- billing function (clientmgmt-finance.ts) needs the same unit-of-measure
-- answer the SQL path uses, or the two doors disagree about the same shift.
-- ---------------------------------------------------------------------------
create or replace function public.ndis_item_unit(_item text, _on date default current_date)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select pc.unit
    from ndis.papl_catalogue pc
   where pc.item_number = _item
     and pc.effective_from <= _on
     and (pc.effective_to is null or pc.effective_to >= _on)
   order by pc.effective_from desc
   limit 1;
$$;
revoke all on function public.ndis_item_unit(text, date) from public, anon;
grant execute on function public.ndis_item_unit(text, date) to authenticated, service_role;
comment on function public.ndis_item_unit(text, date) is
  'Catalogue unit (H/E/D/WK/MON/YR) for a support item as at a date. The seam the browser billing '
  'path uses so units resolve identically to bill_completed_shift.';

-- ---------------------------------------------------------------------------
-- Claim gates v2 — statutory window + 'warn' cap tier
-- ---------------------------------------------------------------------------
-- Pure and separately testable: the 90-day branch cannot fire on live dates
-- until December 2026, so the regression test asserts this function directly.
create or replace function public.statutory_claim_window_days(_delivered date)
returns integer language sql immutable as $$
  select case when _delivered >= date '2026-12-01' then 90 else 730 end;
$$;
revoke all on function public.statutory_claim_window_days(date) from public, anon;
grant execute on function public.statutory_claim_window_days(date) to authenticated, service_role;
comment on function public.statutory_claim_window_days(date) is
  'Claim window in days for a support, conditional on its DELIVERY date. Act No. 66 of 2026: '
  '90 days for supports delivered from 1 Dec 2026, 730 before. Mirrors claimWindowDaysFor() in '
  'src/lib/rates-engine.ts — the two must agree.';

alter table public.claim_gate_config drop constraint if exists cgc_cap_mode_ck;
alter table public.claim_gate_config add constraint cgc_cap_mode_ck
  check (price_cap_mode in ('off','warn','enforce','strict'));
alter table public.claim_gate_config alter column price_cap_mode set default 'warn';
-- 0 = statutory window only; a positive value is an ops narrowing, never a widening.
alter table public.claim_gate_config alter column claim_window_days set default 0;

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
    -- Defaults for a tenant that has never configured anything. 'warn' honours
    -- the 2026-27 recommended-max pricing posture; window 0 means the statutory
    -- window applies with no organisational narrowing.
    c.tenant_id := _tenant;
    c.price_cap_mode := 'warn';
    c.claim_window_days := 0;
    c.require_attendance := false;
    c.remittance_days_after_funder_payment := 7;
    c.require_funder_payment_before_remittance := false;
  end if;
  return c;
end $$;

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
  v_from date;
  v_window int;
  v_statutory int;
begin
  cfg := public.claim_gates_for(new.tenant_id);

  -- ---- price cap -------------------------------------------------------
  v_date := coalesce(new.supports_delivered_from, new.claim_date, current_date);

  if new.support_item_number is not null then
    v_cap := public.ndis_price_cap(new.support_item_number, v_geo, v_date);
  end if;

  new.price_cap_at_claim := v_cap;
  new.price_cap_verified := (v_cap is not null);

  if v_cap is not null and coalesce(new.unit_price, 0) > v_cap then
    if cfg.price_cap_mode in ('enforce', 'strict') then
      raise exception
        'Price cap exceeded: %% is capped at %% for %% but this claim is priced at %%. Reprice the line or claim it as a quoted support.',
        new.support_item_number,
        to_char(v_cap, 'FM$999,999,990.00'),
        to_char(v_date, 'DD Mon YYYY'),
        to_char(new.unit_price, 'FM$999,999,990.00')
        using errcode = '22023';
    elsif cfg.price_cap_mode = 'warn' then
      -- 2026-27: the published price is a recommended maximum. Record the
      -- breach loudly — unverified flag, evidence note, audit row — but never
      -- block a lawful claim.
      new.price_cap_verified := false;
      new.evidence_note := left(coalesce(new.evidence_note || ' ', '') ||
        format('[priced above the recommended maximum: %%s vs %%s on %%s]',
               to_char(new.unit_price, 'FM$999,999,990.00'),
               to_char(v_cap, 'FM$999,999,990.00'),
               to_char(v_date, 'DD Mon YYYY')), 2000);
      begin
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (new.tenant_id, null, 'claim_priced_above_recommended_max', 'ndis_claims', new.id,
                jsonb_build_object('support_item_number', new.support_item_number,
                                   'unit_price', new.unit_price, 'price_cap', v_cap,
                                   'on_date', v_date));
      exception when others then null; -- an audit hiccup must not abort the claim write
      end;
    end if;
  end if;

  -- 'strict' additionally refuses what it cannot verify. Quoted and stated
  -- supports genuinely have no published cap, so this stays opt-in.
  if cfg.price_cap_mode = 'strict' and v_cap is null then
    raise exception
      'No published price cap found for %% on %%, and this organisation requires every claim to be cap-verified.',
      coalesce(new.support_item_number, '(no item number)'), to_char(v_date, 'DD Mon YYYY')
      using errcode = '22023';
  end if;

  -- ---- claim window ----------------------------------------------------
  -- Only on INSERT: re-saving an old claim to correct a typo must not become
  -- impossible just because time has passed. The statutory window ALWAYS
  -- applies (Act No. 66 of 2026); a tenant's claim_window_days can only
  -- narrow it, never widen it.
  if tg_op = 'INSERT' then
    v_from := coalesce(new.supports_delivered_from, new.claim_date);
    if v_from is not null then
      v_statutory := public.statutory_claim_window_days(v_from);
      v_window := v_statutory;
      if cfg.claim_window_days > 0 then
        v_window := least(cfg.claim_window_days, v_statutory);
      end if;
      v_age := current_date - v_from;
      if v_age > v_window then
        raise exception
          'Outside the claim window: the support was delivered %% days ago and the window is %% days (statutory %% days under Act No. 66 of 2026%%).',
          v_age, v_window, v_statutory,
          case when cfg.claim_window_days > 0 and cfg.claim_window_days < v_statutory
               then format('; narrowed to %%s by organisation policy', cfg.claim_window_days)
               else '' end
          using errcode = '22023';
      end if;
    end if;
  end if;

  -- ---- evidence --------------------------------------------------------
  -- A shift with no attendance record bills at full rostered hours. Where a
  -- tenant has turned this on, a claim tied to a shift must have attendance.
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

comment on function public.tg_enforce_claim_gates() is
  'Price cap, claim window and evidence, enforced on the CLAIM ROW so every path passes through it. '
  'Cap modes: off | warn (default — 2026-27 recommended-max posture, records without blocking) | '
  'enforce | strict. Window: statutory 730/90 by delivery date (Act No. 66 of 2026), tenant setting '
  'narrows only.';

-- ---------------------------------------------------------------------------
-- Backfill: shift-linked claims get their delivery date, hours and GST code
-- ---------------------------------------------------------------------------
update public.ndis_claims c
   set supports_delivered_from = cs.shift_date,
       supports_delivered_to   = coalesce(c.supports_delivered_to, cs.shift_date)
  from public.client_shifts cs
 where cs.id = c.shift_id
   and c.supports_delivered_from is null;

-- quantity held the worked hours for auto-generated hourly claims; mirror it
-- into hours so the BPR Hours column stops exporting blank.
update public.ndis_claims c
   set hours = c.quantity
  from ndis.papl_catalogue pc
 where pc.item_number = c.support_item_number
   and pc.unit = 'H'
   and c.shift_id is not null
   and c.hours is null;

update public.ndis_claims set gst_code = 'P2' where gst_code is null and shift_id is not null;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if public.statutory_claim_window_days(date '2026-11-30') <> 730
     or public.statutory_claim_window_days(date '2026-12-01') <> 90
     or public.statutory_claim_window_days(date '2027-03-15') <> 90 then
    raise exception 'statutory claim window values are wrong';
  end if;
  if position('warn' in (select pg_get_constraintdef(oid) from pg_constraint where conname = 'cgc_cap_mode_ck')) = 0 then
    raise exception 'cap-mode constraint does not allow warn';
  end if;
  if position('papl_catalogue' in lower(pg_get_functiondef('public.bill_completed_shift(uuid,uuid)'::regprocedure))) = 0 then
    raise exception 'bill_completed_shift is not unit-aware';
  end if;
  if position('supports_delivered_from' in lower(pg_get_functiondef('public.bill_completed_shift(uuid,uuid)'::regprocedure))) = 0 then
    raise exception 'bill_completed_shift does not stamp the delivery date';
  end if;
  if position('statutory_claim_window_days' in lower(pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure))) = 0 then
    raise exception 'the claim gate does not apply the statutory window';
  end if;
end $$;
"""

# The gates block is plain concatenation — un-escape the %% that would
# otherwise reach SQL literally and break the raise/format placeholders.
gates = gates.replace("%%", "%")

out = header + fn + gates
(root / "20260903100000_phaseA2_billing_claims_correctness.sql").write_text(out, encoding="utf-8", newline="\n")
print("OK — wrote 20260903100000_phaseA2_billing_claims_correctness.sql")
print(f"function block: {len(fn)} chars; total: {len(out)} chars")
