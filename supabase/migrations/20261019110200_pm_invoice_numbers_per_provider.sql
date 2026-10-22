-- Owner decision 2026-10-21 (on top of E2E #22, 20261019110100_pm_intake_duplicates.sql): a plan
-- manager's received provider invoices are checked for a repeated number PER PROVIDER, not tenant-wide.
--
-- Before: invoices_tenant_number_live_uq (20260807102000: unique (tenant_id, invoice_number) where
-- deleted_at is null) covered every live invoice. A plan-management firm's received provider invoices
-- (invoice_type 'payable', source_type 'pm_intake') live in the tenant that holds the firm's
-- business_entities row, so every firm in that tenant shared ONE number space with every other firm and
-- with the tenant's own receivable invoices: two providers that both number their invoices "INV-001"
-- could not both be entered (pm_enter_intake_invoice refused the second as 'invoice_number_in_use').
--
-- After:
--   1. invoices_tenant_number_live_uq keeps (tenant_id, invoice_number) unique for the tenant's OWN
--      invoices: every live invoice except PM-intake payables. It is rebuilt under a temporary name and
--      swapped in this one transaction, so there is no moment without the constraint, and it keeps its
--      name.
--   2. PM-intake payables are unique per firm + provider + number: invoices_pm_intake_provider_number_uq
--      on (pm_entity_id, pm_provider_key, lower(btrim(invoice_number))), live rows only. The two new
--      columns are filled by tg_invoices_pm_intake_key from the intake the payable was entered from
--      (source_id): the firm, and the provider's ABN digits or, with no ABN, the normalised provider name
--      (_pm_provider_key). No other invoice carries them. Existing PM-intake payables are backfilled.
--   3. pm_enter_intake_invoice: the tenant-wide 'invoice_number_in_use' refusal is gone. The per-provider
--      rule (_pm_intake_duplicate_of: same firm + same provider + same number) still refuses a re-sent
--      invoice as 'duplicate_invoice', and a racing insert that trips the new index gets the same code.
--      The intake records the typed provider and number before the payable is written, so the payable
--      is keyed on what was entered.
--   4. _pm_intake_duplicate_of normalises provider names exactly as the index key does.
--   5. Other readers that take an invoice number to mean "this tenant's own invoice", or that need it to
--      be unique, are brought in line:
--        * pm_draft_ndia_claims: claim references were "<invoice number>-<n>", and pm_ndia_claims is
--          unique (entity_id, claim_reference) (the NDIA remittance is matched back on it), so a second
--          provider's INV-001 in the same firm would have failed on "INV-001-1" with the raw unique
--          violation. That invoice now claims as "INV-001-<6 characters of its id>-<n>".
--        * migration_find_duplicate (Data migration import): an imported invoice is matched against the
--          tenant's own invoices only, never against a provider's invoice a plan manager received.
--        * reissue_weekly_invoice: "another invoice already has that number" counts the tenant's own
--          invoices only, as the index does.
--      Checked and unchanged: next_invoice_number / invoice_counters and every receivable writer (the
--      tenant's own numbers stay unique through the index; the counter's first-call seed may read a
--      provider's "<prefix>-<digits>" number, which can only skip numbers, never reuse one); accounting
--      sync (PM payables carry no partner, so they are never pushed; payments are matched on the external
--      id); payment runs, remittance advice, statements and exports (they show the number next to the
--      provider and key on invoice ids).
--
-- pm_draft_ndia_claims is one of the functions production holds a different version of (drift list) —
-- the release owner reconciles it.

-- ── 0. the provider key ──────────────────────────────────────────────────────────────────────────
-- 'abn:<11 digits>' when the ABN has digits, otherwise 'name:<lower-cased name, inner whitespace
-- collapsed>', otherwise null (nothing to compare on).
create or replace function public._pm_provider_key(_abn text, _name text)
returns text
language sql
immutable
parallel safe
set search_path to 'pg_catalog'
as $$
  select case
    when regexp_replace(coalesce(_abn, ''), '\D', '', 'g') <> ''
      then 'abn:' || regexp_replace(_abn, '\D', '', 'g')
    when btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g')) <> ''
      then 'name:' || lower(btrim(regexp_replace(_name, '\s+', ' ', 'g')))
  end;
$$;
comment on function public._pm_provider_key(text, text) is
  'Internal: who a received provider invoice is from, for the per-provider invoice-number check — ''abn:<digits>'' when the ABN has digits, else ''name:<normalised name>'', else null. Used by tg_invoices_pm_intake_key and _pm_intake_duplicate_of so the index and the rule agree.';
revoke all on function public._pm_provider_key(text, text) from public, anon, authenticated;

-- ── 1. firm + provider on PM-intake payables ─────────────────────────────────────────────────────
alter table public.invoices add column if not exists pm_entity_id uuid;
alter table public.invoices add column if not exists pm_provider_key text;
comment on column public.invoices.pm_entity_id is
  'PM-intake payables only (invoice_type payable, source_type pm_intake): the plan-management firm that received the provider invoice, copied from its intake by tg_invoices_pm_intake_key. Null on every other invoice.';
comment on column public.invoices.pm_provider_key is
  'PM-intake payables only: the provider the invoice is from (_pm_provider_key — ABN digits, or the normalised name without an ABN), set by tg_invoices_pm_intake_key. With pm_entity_id it scopes invoices_pm_intake_provider_number_uq. Null on every other invoice.';

create or replace function public.tg_invoices_pm_intake_key()
returns trigger
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_entity uuid; v_tenant uuid; v_abn text; v_name text;
begin
  if new.invoice_type is distinct from 'payable' or new.source_type is distinct from 'pm_intake' then
    new.pm_entity_id := null;
    new.pm_provider_key := null;
    return new;
  end if;
  -- Once keyed, a payable stays the provider invoice it was entered as: a later re-read of its intake
  -- does not move it, and the key columns cannot be edited. Only a change of source re-keys it.
  if tg_op = 'UPDATE' and old.pm_provider_key is not null
     and old.invoice_type = new.invoice_type
     and old.source_type is not distinct from new.source_type
     and old.source_id is not distinct from new.source_id then
    new.pm_entity_id := old.pm_entity_id;
    new.pm_provider_key := old.pm_provider_key;
    return new;
  end if;
  select pi.entity_id, pi.tenant_id, pi.provider_abn, pi.provider_name
    into v_entity, v_tenant, v_abn, v_name
    from public.pm_invoice_intake pi
   where pi.id = new.source_id;
  if v_entity is null or v_tenant is distinct from new.tenant_id then
    raise exception 'pm_intake_source_invalid'
      using errcode = 'check_violation',
            detail = 'A plan manager''s payable must come from an intake record of the same tenant.';
  end if;
  new.pm_entity_id := v_entity;
  new.pm_provider_key := public._pm_provider_key(v_abn, coalesce(nullif(btrim(v_name), ''), new.reference));
  if new.pm_provider_key is null then
    raise exception 'provider_required' using errcode = 'check_violation';
  end if;
  return new;
end $$;
comment on function public.tg_invoices_pm_intake_key() is
  'Keys a PM-intake payable on its firm and provider (from its intake) for invoices_pm_intake_provider_number_uq; clears the key on every other invoice. Owner decision 2026-10-21: plan-manager invoice numbers are unique per provider.';
revoke all on function public.tg_invoices_pm_intake_key() from public, anon, authenticated;

drop trigger if exists invoices_pm_intake_key on public.invoices;
create trigger invoices_pm_intake_key
  before insert or update of invoice_type, source_type, source_id, pm_entity_id, pm_provider_key on public.invoices
  for each row execute function public.tg_invoices_pm_intake_key();

-- Backfill: touching a key column makes the trigger derive the key from the payable's intake.
do $$
declare v_keyed int; v_left int;
begin
  update public.invoices i set pm_entity_id = null
   where i.invoice_type = 'payable' and i.source_type = 'pm_intake' and i.pm_provider_key is null
     and exists (select 1 from public.pm_invoice_intake pi
                  where pi.id = i.source_id and pi.tenant_id = i.tenant_id
                    and public._pm_provider_key(pi.provider_abn, coalesce(nullif(btrim(pi.provider_name), ''), i.reference)) is not null);
  get diagnostics v_keyed = row_count;
  select count(*) into v_left
    from public.invoices i
   where i.invoice_type = 'payable' and i.source_type = 'pm_intake' and i.pm_provider_key is null;
  raise notice 'per-provider invoice numbers: % PM-intake payable(s) keyed; % with no intake or provider to key on (left outside the per-provider index)', v_keyed, v_left;
end $$;

-- ── 2. the two indexes ───────────────────────────────────────────────────────────────────────────
-- Refuse loudly, with the rows named, if live payables of one provider in one firm already repeat a
-- number in a way the old index allowed (case or surrounding spaces only).
do $$
declare v_dups text;
begin
  select string_agg(format('firm %s, %s, number %s (%s payables)', d.pm_entity_id, d.pm_provider_key, d.num, d.n), '; ')
    into v_dups
    from (select i.pm_entity_id, i.pm_provider_key, lower(btrim(i.invoice_number)) as num, count(*) as n
            from public.invoices i
           where i.deleted_at is null and i.invoice_type = 'payable' and i.source_type = 'pm_intake'
             and i.pm_provider_key is not null
           group by 1, 2, 3
          having count(*) > 1) d;
  if v_dups is not null then
    raise exception 'per-provider invoice numbers: live plan-manager payables already repeat a provider''s invoice number: %', v_dups
      using hint = 'Void or remove the repeated payable(s), then apply this migration again.';
  end if;
end $$;

-- The tenant's own invoices: rebuilt with the extra predicate, then swapped in (same transaction).
drop index if exists public.invoices_tenant_number_live_uq_next;
create unique index invoices_tenant_number_live_uq_next
  on public.invoices (tenant_id, invoice_number)
  where deleted_at is null and (invoice_type <> 'payable' or source_type is distinct from 'pm_intake');
drop index if exists public.invoices_tenant_number_live_uq;
alter index public.invoices_tenant_number_live_uq_next rename to invoices_tenant_number_live_uq;
comment on index public.invoices_tenant_number_live_uq is
  'A tenant''s own live invoice numbers are unique (20260807102000). Provider invoices received by a plan manager (payable, pm_intake) are numbered by their provider and are unique per firm + provider instead (invoices_pm_intake_provider_number_uq, 20261019110200).';

create unique index if not exists invoices_pm_intake_provider_number_uq
  on public.invoices (pm_entity_id, pm_provider_key, lower(btrim(invoice_number)))
  where deleted_at is null and invoice_type = 'payable' and source_type = 'pm_intake';
comment on index public.invoices_pm_intake_provider_number_uq is
  'A provider invoice is entered once per plan-management firm: same firm + same provider (ABN digits, or name without an ABN) + same number (case and surrounding spaces ignored), live rows only. Owner decision 2026-10-21.';

-- ── 3. the "same provider invoice" rule, normalised like the key ─────────────────────────────────
-- Latest definition: 20261019110100_pm_intake_duplicates.sql. Only the provider-name comparison
-- changes: names compare through _pm_provider_key (inner whitespace collapsed), and "no ABN" means no
-- ABN digits — the same test the index key uses.
create or replace function public._pm_intake_duplicate_of(
  _entity_id uuid, _intake_id uuid, _abn text, _number text, _provider_name text
) returns uuid
language sql
stable
set search_path to 'public', 'pg_catalog'
as $$
  with k as (
    select nullif(regexp_replace(coalesce(_abn, ''), '\D', '', 'g'), '') as abn,
           nullif(lower(btrim(coalesce(_number, ''))), '') as num,
           public._pm_provider_key(null, _provider_name) as name_key
  )
  select pi.id
    from public.pm_invoice_intake pi, k
   where k.num is not null
     and pi.entity_id = _entity_id
     and pi.id is distinct from _intake_id
     and pi.status not in ('rejected', 'duplicate')
     and lower(btrim(coalesce(pi.invoice_number, ''))) = k.num
     and (case when k.abn is not null
               then nullif(regexp_replace(coalesce(pi.provider_abn, ''), '\D', '', 'g'), '') = k.abn
               else nullif(regexp_replace(coalesce(pi.provider_abn, ''), '\D', '', 'g'), '') is null
                    and k.name_key is not null
                    and public._pm_provider_key(null, pi.provider_name) = k.name_key
                    and pi.status = 'converted' end)
   order by (pi.status = 'converted') desc, pi.created_at, pi.id
   limit 1;
$$;
comment on function public._pm_intake_duplicate_of(uuid, uuid, text, text, text) is
  'Internal: the live intake of the same plan-management firm that an invoice with this ABN/number (or, without an ABN, provider name/number) duplicates; null when none. Invoice numbers are compared per provider (owner decision 2026-10-21). Shared by save_pm_intake_extraction and pm_enter_intake_invoice (E2E #22).';
revoke all on function public._pm_intake_duplicate_of(uuid, uuid, text, text, text) from public, anon, authenticated;

-- ── 4. entry ─────────────────────────────────────────────────────────────────────────────────────
-- Latest definition: 20261019110100_pm_intake_duplicates.sql. Changes: no tenant-wide
-- 'invoice_number_in_use' refusal; the intake records the typed provider/ABN/number before the payable
-- is inserted (the payable is keyed from it); a unique violation of the per-provider index (or of the
-- intake dedupe index) is 'duplicate_invoice'; any other unique violation is raised as it is.
create or replace function public.pm_enter_intake_invoice(
  _intake_id uuid,
  _participant_id uuid,
  _provider_name text,
  _provider_abn text,
  _invoice_number text,
  _invoice_date date,
  _due_date date,
  _total numeric,
  _tax_amount numeric,
  _lines jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'ndis', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid(); v_intake public.pm_invoice_intake; v_abn text; v_tax numeric := coalesce(_tax_amount, 0);
  v_sub numeric; v_sum numeric := 0; v_l jsonb; v_i integer := 0; v_qty numeric; v_price numeric; v_item text;
  v_date date; v_desc text; v_unit text; v_invoice uuid; v_review uuid; v_first_item text; v_problems integer;
  v_name text := btrim(coalesce(_provider_name, '')); v_number text := btrim(coalesce(_invoice_number, ''));
  v_dup uuid; v_constraint text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into v_intake from public.pm_invoice_intake where id = _intake_id for update;
  if v_intake.id is null then raise exception 'intake_not_found'; end if;
  if not public._is_pm_admin(v_intake.entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if v_intake.status = 'converted' then raise exception 'already_entered'; end if;
  if v_intake.status = 'rejected' then raise exception 'intake_rejected'; end if;
  if not exists (select 1 from public.participant_engagements pe
                  where pe.participant_id = _participant_id and pe.entity_id = v_intake.entity_id
                    and pe.service_kind = 'pm' and pe.status = 'active') then
    raise exception 'not_engaged';
  end if;
  if v_name = '' then raise exception 'provider_required'; end if;
  if v_number = '' then raise exception 'invoice_number_required'; end if;
  if _invoice_date is null then raise exception 'invoice_date_required'; end if;
  if _due_date is not null and _due_date < _invoice_date then raise exception 'due_before_invoice'; end if;
  v_abn := nullif(regexp_replace(coalesce(_provider_abn, ''), '\D', '', 'g'), '');
  if v_abn is not null and length(v_abn) <> 11 then raise exception 'invalid_abn'; end if;
  if coalesce(_total, 0) <= 0 or v_tax < 0 or v_tax > _total then raise exception 'invalid_amount'; end if;
  if jsonb_typeof(_lines) is distinct from 'array' or jsonb_array_length(_lines) = 0 then raise exception 'lines_required'; end if;
  if jsonb_array_length(_lines) > 100 then raise exception 'too_many_lines'; end if;

  -- Same provider invoice entered or received before by this firm (same ABN + number, or same name +
  -- number when there is no ABN) — the one rule the reader's save uses too. Invoice numbers are the
  -- provider's own, so another provider using the same number is NOT a duplicate (owner decision
  -- 2026-10-21); nor is a number the tenant uses on its own invoices.
  v_dup := public._pm_intake_duplicate_of(v_intake.entity_id, _intake_id, v_abn, v_number, v_name);
  if v_dup is not null then
    raise exception 'duplicate_invoice'
      using detail = coalesce((select o.invoice_number || ' (' || o.status || ')' from public.pm_invoice_intake o where o.id = v_dup), '');
  end if;

  -- Validate every line before writing anything.
  for v_l in select * from jsonb_array_elements(_lines) loop
    v_i := v_i + 1;
    if jsonb_typeof(v_l) <> 'object' then raise exception 'invalid_line' using detail = 'line ' || v_i; end if;
    v_qty := public._pm_try_numeric(v_l->>'quantity');
    v_price := public._pm_try_numeric(v_l->>'unit_price');
    v_date := public._pm_try_date(v_l->>'service_date');
    if v_qty is null or v_qty <= 0 or v_price is null or v_price < 0 then raise exception 'invalid_line' using detail = 'line ' || v_i; end if;
    if v_date is null then raise exception 'line_date_required' using detail = 'line ' || v_i; end if;
    if v_date > current_date + 1 then raise exception 'line_in_future' using detail = 'line ' || v_i; end if;
    v_sum := v_sum + v_qty * v_price;
  end loop;
  v_sub := round(_total - v_tax, 2);
  if abs(round(v_sum, 2) - v_sub) > 0.01 then
    raise exception 'lines_do_not_match_total' using detail = format('lines %s, invoice before GST %s', round(v_sum, 2), v_sub);
  end if;

  begin
    -- The payable is keyed on the provider its intake names (tg_invoices_pm_intake_key), so the intake
    -- records what was entered first.
    update public.pm_invoice_intake set provider_name = v_name, provider_abn = v_abn, invoice_number = v_number
     where id = _intake_id;
    insert into public.invoices
      (tenant_id, invoice_number, status, subtotal, tax_amount, total,
       issued_date, due_date, invoice_type, source_type, source_id,
       funding_source, reference, notes, created_by)
    values
      (v_intake.tenant_id, v_number, 'draft'::invoice_status, v_sub, v_tax, _total,
       _invoice_date, _due_date, 'payable', 'pm_intake', _intake_id,
       'ndis', v_name,
       'Received from ' || v_name || case when v_abn is null then '' else ' (ABN ' || v_abn || ')' end,
       v_uid)
    returning id into v_invoice;
  exception when unique_violation then
    -- A racing entry of the same provider invoice committed between the check above and this insert.
    -- Any OTHER unique violation (e.g. from a trigger) is a real failure and is raised as it is.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint in ('invoices_pm_intake_provider_number_uq', 'pm_invoice_intake_dedupe_idx') then
      raise exception 'duplicate_invoice' using detail = v_number;
    end if;
    raise;
  end;

  v_i := 0;
  for v_l in select * from jsonb_array_elements(_lines) loop
    v_item := nullif(upper(btrim(coalesce(v_l->>'support_item_number', ''))), '');
    v_date := public._pm_try_date(v_l->>'service_date');
    v_unit := (select k.unit from ndis.papl_catalogue k
                where k.item_number = v_item and k.effective_from <= v_date and (k.effective_to is null or k.effective_to >= v_date)
                order by k.effective_from desc limit 1);
    v_desc := coalesce(nullif(btrim(coalesce(v_l->>'description', '')), ''),
                       (select k.item_name from ndis.papl_catalogue k
                         where k.item_number = v_item and k.effective_from <= v_date and (k.effective_to is null or k.effective_to >= v_date)
                         order by k.effective_from desc limit 1),
                       v_name || ' — service');
    v_first_item := coalesce(v_first_item, v_item);
    insert into public.invoice_line_items
      (invoice_id, tenant_id, description, quantity, unit_price, tax_rate, service_date, support_item_number, unit, sort_order)
    values
      (v_invoice, v_intake.tenant_id, left(v_desc, 500), public._pm_try_numeric(v_l->>'quantity'),
       public._pm_try_numeric(v_l->>'unit_price'), case when v_tax > 0 then 10 else 0 end, v_date, v_item, v_unit, v_i);
    v_i := v_i + 1;
  end loop;

  update public.pm_invoice_intake set
    status = 'converted', invoice_id = v_invoice, participant_id = _participant_id, duplicate_of = null,
    provider_name = v_name, provider_abn = v_abn, invoice_number = v_number, invoice_date = _invoice_date,
    due_date = _due_date, subtotal = v_sub, tax_amount = v_tax, total = _total, support_item_number = v_first_item
  where id = _intake_id;

  v_review := public.ensure_pm_invoice_review(v_invoice);
  select problem_count into v_problems from public._pm_invoice_line_problems(v_invoice);

  return jsonb_build_object('invoice_id', v_invoice, 'review_id', v_review, 'queued_for_review', v_review is not null,
                            'lines', v_i, 'problem_lines', coalesce(v_problems, 0));
end; $$;
comment on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) is
  'Confirm a staged provider invoice line by line: creates the payable invoice with one invoice_line_items row per line (lines must sum to total − GST), then enrols it in plan-manager review. Invoice numbers are checked per provider within the firm (_pm_intake_duplicate_of, backed by invoices_pm_intake_provider_number_uq): a re-sent invoice is refused as duplicate_invoice; another provider using the same number is fine. Owners/admins of the receiving plan-management firm only.';
revoke all on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) from public, anon;
grant execute on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) to authenticated;

-- ── 5a. NDIA claim references stay unique in the firm ────────────────────────────────────────────
-- Latest definition: 20260925110000_pm_ndia_claiming.sql (the only one). Changes: VOLATILE stated; when
-- another invoice of this firm already claims under "<number>-…", this invoice's references carry a
-- 6-character tag from its id; a reference already taken in the firm is skipped instead of failing on
-- the unique (entity_id, claim_reference) constraint.
CREATE OR REPLACE FUNCTION public.pm_draft_ndia_claims(_invoice_id uuid, _lines jsonb)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid(); r public.pm_invoice_reviews%ROWTYPE; v_inv record; v_line jsonb; v_n integer := 0;
  v_qty numeric; v_hours numeric; v_unit numeric; v_line_total numeric; v_sum numeric := 0; v_cap numeric;
  v_item text; v_from date; v_to date; v_seq integer; v_ref_base text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT * INTO r FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'invoice_not_found'; END IF;
  IF NOT public._is_pm_admin(r.entity_id, v_uid) THEN RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.decision <> 'approved' THEN RAISE EXCEPTION 'invoice_not_approved'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.participant_engagements pe
                  WHERE pe.entity_id = r.entity_id AND pe.participant_id = r.participant_id
                    AND pe.service_kind = 'pm' AND pe.status = 'active') THEN
    RAISE EXCEPTION 'participant_not_engaged';
  END IF;
  IF jsonb_typeof(_lines) <> 'array' OR jsonb_array_length(_lines) = 0 THEN RAISE EXCEPTION 'no_lines'; END IF;

  -- One live claim set per invoice; re-claiming is allowed once every earlier line was rejected or cancelled.
  PERFORM 1 FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.pm_ndia_claims WHERE invoice_id = _invoice_id AND status NOT IN ('rejected','cancelled')) THEN
    RAISE EXCEPTION 'already_claimed';
  END IF;

  SELECT i.id, i.tenant_id, i.total, i.invoice_number, pr.provider_abn
    INTO v_inv
    FROM public.invoices i
    LEFT JOIN public.pm_invoice_intake pr ON pr.invoice_id = i.id
   WHERE i.id = _invoice_id;

  v_ref_base := left(regexp_replace(coalesce(v_inv.invoice_number, left(_invoice_id::text, 8)), '[^A-Za-z0-9-]', '', 'g'), 40);
  -- Invoice numbers are the provider's own (owner decision 2026-10-21), so two invoices of this firm can
  -- share one. A claim reference must stay unique in the firm — the NDIA remittance is matched back on
  -- it — so when another invoice already claims under this base, this invoice's references carry a tag.
  -- (The base holds only [A-Za-z0-9-], so it is safe inside LIKE.)
  IF EXISTS (SELECT 1 FROM public.pm_ndia_claims c
              WHERE c.entity_id = r.entity_id AND c.invoice_id <> _invoice_id
                AND c.claim_reference LIKE v_ref_base || '-%') THEN
    v_ref_base := left(v_ref_base, 33) || '-' || upper(left(replace(_invoice_id::text, '-', ''), 6));
  END IF;
  SELECT count(*) INTO v_seq FROM public.pm_ndia_claims WHERE invoice_id = _invoice_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(_lines) LOOP
    v_item  := nullif(btrim(v_line->>'support_item_number'), '');
    v_from  := (v_line->>'delivered_from')::date;
    v_to    := coalesce((v_line->>'delivered_to')::date, v_from);
    v_qty   := nullif(v_line->>'quantity', '')::numeric;
    v_hours := nullif(v_line->>'hours', '')::numeric;
    v_unit  := (v_line->>'unit_price')::numeric;
    IF v_item IS NULL OR v_from IS NULL OR v_unit IS NULL THEN RAISE EXCEPTION 'line_incomplete'; END IF;
    IF (coalesce(v_qty,0) > 0) = (coalesce(v_hours,0) > 0) THEN RAISE EXCEPTION 'quantity_or_hours'; END IF;

    -- National PAPL catalogue (point-in-time, geography-aware) — the same source every other claim
    -- path validates against. A NULL cap is a quotable / unit-priced item.
    IF NOT EXISTS (SELECT 1 FROM ndis.papl_catalogue c
                    WHERE c.item_number = v_item AND c.effective_from <= v_from
                      AND (c.effective_to IS NULL OR c.effective_to >= v_from)) THEN
      RAISE EXCEPTION 'unknown_support_item:%', v_item;
    END IF;
    v_cap := public.ndis_price_cap(v_item, coalesce(nullif(v_line->>'geography', ''), 'national'), v_from);
    IF v_cap IS NOT NULL AND v_unit > v_cap THEN RAISE EXCEPTION 'over_price_cap:%:%', v_item, v_cap; END IF;

    v_line_total := round(coalesce(v_qty, v_hours) * v_unit, 2);
    v_sum := v_sum + v_line_total;
    v_seq := v_seq + 1;
    WHILE EXISTS (SELECT 1 FROM public.pm_ndia_claims c
                   WHERE c.entity_id = r.entity_id AND c.claim_reference = v_ref_base || '-' || v_seq) LOOP
      v_seq := v_seq + 1;
    END LOOP;

    INSERT INTO public.pm_ndia_claims (
      entity_id, tenant_id, invoice_id, participant_id, claim_reference, support_item_number,
      delivered_from, delivered_to, quantity, hours, unit_price, total, gst_code, claim_type,
      cancellation_reason, provider_abn, price_cap, created_by)
    VALUES (
      r.entity_id, v_inv.tenant_id, _invoice_id, r.participant_id, v_ref_base || '-' || v_seq, v_item,
      v_from, v_to, v_qty, v_hours, v_unit, v_line_total, coalesce(nullif(v_line->>'gst_code',''), 'P2'),
      coalesce(v_line->>'claim_type', ''), nullif(v_line->>'cancellation_reason', ''), v_inv.provider_abn, v_cap, v_uid);
    v_n := v_n + 1;
  END LOOP;

  IF v_sum > coalesce(v_inv.total, 0) + 0.01 THEN RAISE EXCEPTION 'claims_exceed_invoice:%:%', v_sum, v_inv.total; END IF;
  RETURN v_n;
END; $$;
REVOKE ALL ON FUNCTION public.pm_draft_ndia_claims(uuid, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.pm_draft_ndia_claims(uuid, jsonb) TO authenticated;

-- ── 5b. Data migration import matches the tenant's own invoices only ─────────────────────────────
-- Latest definition: 20260903130000_phaseA4_definer_surface_hardening.sql. Change: the natural
-- (invoice number) match for invoices skips provider invoices received by a plan manager.
CREATE OR REPLACE FUNCTION public.migration_find_duplicate(_tenant_id uuid, _entity text, _candidate jsonb)
 RETURNS TABLE(match_id uuid, match_type text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  _natural_match uuid;
  _external_match uuid;
BEGIN
  -- This function decrypts PII (NDIS numbers) for comparison. Without the
  -- guard it was a cross-tenant existence oracle for any authenticated user.
  IF auth.uid() IS NOT NULL
     AND NOT public.has_role(auth.uid(), 'platform_admin')
     AND _tenant_id IS DISTINCT FROM public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'access denied for this organisation' USING ERRCODE = '42501';
  END IF;

  IF _entity NOT IN ('clients', 'employees', 'invoices') THEN
    RAISE EXCEPTION 'Unsupported entity for migration: %', _entity;
  END IF;

  IF _entity = 'clients' AND _candidate->>'ndis_number' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.clients
     WHERE tenant_id = _tenant_id
       AND ndis_number_enc IS NOT NULL
       AND pgp_sym_decrypt(ndis_number_enc, public._pii_key()) = _candidate->>'ndis_number'
     LIMIT 1;
  ELSIF _entity = 'employees' AND _candidate->>'email' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.employees
     WHERE tenant_id = _tenant_id AND lower(email) = lower(_candidate->>'email')
     LIMIT 1;
  ELSIF _entity = 'invoices' AND _candidate->>'invoice_number' IS NOT NULL THEN
    -- The tenant's own invoices only: a provider's invoice a plan manager received carries the
    -- provider's number, not this tenant's (20261019110200).
    SELECT id INTO _natural_match
      FROM public.invoices
     WHERE tenant_id = _tenant_id AND invoice_number = _candidate->>'invoice_number'
       AND (invoice_type <> 'payable' OR source_type IS DISTINCT FROM 'pm_intake')
     LIMIT 1;
  END IF;

  IF _natural_match IS NOT NULL THEN
    RETURN QUERY SELECT _natural_match, 'natural'::text;
    RETURN;
  END IF;

  IF _candidate->>'external_id' IS NOT NULL THEN
    EXECUTE format(
      'SELECT id FROM public.%I WHERE tenant_id = $1 AND external_id = $2 LIMIT 1',
      _entity
    ) INTO _external_match
    USING _tenant_id, _candidate->>'external_id';
  END IF;

  IF _external_match IS NOT NULL THEN
    RETURN QUERY SELECT _external_match, 'external'::text;
  END IF;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.migration_find_duplicate(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.migration_find_duplicate(uuid, text, jsonb) TO authenticated;

-- ── 5c. weekly re-issue: "number already taken" means one of the tenant's own invoices ───────────
-- reissue_weekly_invoice's latest text is 20260929090100 as patched by 20260929090600 (section 4).
-- Only that pre-check's WHERE clause changes, so it is patched in place (exactly one match required).
create or replace function pg_temp._pn_patch(_sig text, _old text, _new text)
returns void language plpgsql as $$
declare d text; pat text; n int;
begin
  d := pg_get_functiondef(_sig::regprocedure);
  if position(btrim(_new) in d) > 0 then
    raise notice 'per-provider invoice numbers: % already patched', _sig;
    return;
  end if;
  pat := regexp_replace(btrim(_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
  pat := regexp_replace(pat, '\s+', '\\s+', 'g');
  select count(*) into n from regexp_matches(d, pat, 'g');
  if n <> 1 then
    raise exception 'per-provider invoice numbers: patch of % expected exactly 1 match, found %', _sig, n;
  end if;
  execute regexp_replace(d, pat, replace(btrim(_new), '\', '\\'));
end $$;

select pg_temp._pn_patch('public.reissue_weekly_invoice(uuid, text)',
$o$where o.tenant_id = inv.tenant_id and o.invoice_number = v_number
                and o.deleted_at is null and o.id <> inv.id) then$o$,
$n$where o.tenant_id = inv.tenant_id and o.invoice_number = v_number
                and o.deleted_at is null and o.id <> inv.id
                and (o.invoice_type <> 'payable' or o.source_type is distinct from 'pm_intake')) then$n$);
