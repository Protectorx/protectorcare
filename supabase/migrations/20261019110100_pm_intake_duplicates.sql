-- E2E #22 (MEDIUM) — Plan manager → Invoice intake: a provider re-sent an invoice the firm already had
-- (same ABN + invoice number) and nothing said so.
--
-- What happened:
--   * extract-provider-invoice read the copy, and save_pm_intake_extraction's UPDATE hit the intake
--     dedupe index pm_invoice_intake_dedupe_idx. The function only logged the error and answered 200,
--     so the screen said "Details read from the document" while the row stayed unread ("Unidentified
--     provider — no number … duplicate check can't run").
--   * Keying the same number by hand then reached the invoices insert and showed the raw
--     "duplicate key value violates unique constraint invoices_tenant_number_live_uq".
--
-- Fix (this file; the edge function and the panel change with it):
--   1. pm_invoice_intake gains status 'duplicate' and duplicate_of (the intake it is a copy of). A copy
--      keeps what was read off it, so the dedupe index now ignores 'duplicate' rows as well as rejected
--      ones — the original is still the only live row for that ABN + number.
--   2. _pm_intake_duplicate_of(): ONE rule for "same provider invoice", used by the reader's save and by
--      entry (same ABN + number; with no ABN, same provider name + number against an entered invoice).
--   3. save_pm_intake_extraction() returns what happened (jsonb) and saves a re-sent copy as
--      'duplicate', linked to the original, instead of failing. A concurrent save that still trips the
--      index is caught and marked the same way. Any other failure raises — it never pretends.
--   4. pm_enter_intake_invoice() uses the same rule, and turns a clash with ANOTHER live invoice's
--      number in the tenant (invoices_tenant_number_live_uq) into the code 'invoice_number_in_use'
--      instead of the raw unique violation.
--   5. get_pm_intake_queue() returns the link (number, provider, status, invoice, received date of the
--      original) so the card can say "Duplicate of invoice E2E-INV-001 from E2E Therapy Co — already
--      entered and on the claims board". The original is always in the same firm (rule 2 is per entity).
--
-- save_pm_intake_extraction is one of the functions production holds a different version of (drift
-- list) — the release owner reconciles it.

-- ── 1. status + link ─────────────────────────────────────────────────────────────────────────────
alter table public.pm_invoice_intake
  add column if not exists duplicate_of uuid references public.pm_invoice_intake(id) on delete set null;
alter table public.pm_invoice_intake drop constraint if exists pm_invoice_intake_duplicate_not_self;
alter table public.pm_invoice_intake add constraint pm_invoice_intake_duplicate_not_self
  check (duplicate_of is null or duplicate_of <> id);
comment on column public.pm_invoice_intake.duplicate_of is
  'Set when this intake is a re-sent copy of another intake of the same firm (same provider ABN + invoice number). The copy is status ''duplicate'' and is never entered; E2E #22.';
create index if not exists pm_invoice_intake_duplicate_of_idx
  on public.pm_invoice_intake (duplicate_of) where duplicate_of is not null;

alter table public.pm_invoice_intake drop constraint if exists pm_invoice_intake_status_chk;
alter table public.pm_invoice_intake add constraint pm_invoice_intake_status_chk
  check (status in ('received','extracting','extracted','needs_info','converted','rejected','duplicate'));

drop index if exists public.pm_invoice_intake_dedupe_idx;
create unique index pm_invoice_intake_dedupe_idx
  on public.pm_invoice_intake (entity_id, lower(provider_abn), lower(invoice_number))
  where provider_abn is not null and invoice_number is not null and status not in ('rejected', 'duplicate');

-- ── 2. the one "same provider invoice" rule ──────────────────────────────────────────────────────
-- The original that _intake_id would duplicate, or null. Originals are live intakes of the SAME firm
-- (never rejected, never themselves a copy). With an ABN: same ABN (digits) + number. Without one:
-- same provider name + number against an entered invoice that also had no ABN — the rule
-- pm_enter_intake_invoice has applied since 20260930010000. An entered (converted) original wins.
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
           lower(btrim(coalesce(_provider_name, ''))) as name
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
               else pi.provider_abn is null and k.name <> '' and lower(btrim(coalesce(pi.provider_name, ''))) = k.name
                    and pi.status = 'converted' end)
   order by (pi.status = 'converted') desc, pi.created_at, pi.id
   limit 1;
$$;
comment on function public._pm_intake_duplicate_of(uuid, uuid, text, text, text) is
  'Internal: the live intake of the same plan-management firm that an invoice with this ABN/number (or, without an ABN, provider name/number) duplicates; null when none. Shared by save_pm_intake_extraction and pm_enter_intake_invoice (E2E #22).';
revoke all on function public._pm_intake_duplicate_of(uuid, uuid, text, text, text) from public, anon, authenticated;

-- What the panel and the reader's reply say about the original.
create or replace function public._pm_intake_duplicate_json(_original uuid)
returns jsonb
language sql
stable
set search_path to 'public', 'pg_catalog'
as $$
  select jsonb_build_object(
           'intake_id', o.id, 'status', o.status, 'invoice_number', o.invoice_number,
           'provider_name', o.provider_name, 'provider_abn', o.provider_abn,
           'invoice_id', o.invoice_id, 'received_at', o.created_at)
    from public.pm_invoice_intake o where o.id = _original;
$$;
revoke all on function public._pm_intake_duplicate_json(uuid) from public, anon, authenticated;

-- ── 3. the reader's save ─────────────────────────────────────────────────────────────────────────
-- Latest definition on main: 20260806100000_pm_invoice_intake.sql (void). Same checks and the same
-- field mapping; now returns what happened and files a re-sent copy as a duplicate instead of failing.
drop function if exists public.save_pm_intake_extraction(uuid, text, jsonb, text);
create function public.save_pm_intake_extraction(
  _intake_id uuid,
  _status text,
  _extraction jsonb default null,
  _error text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_row public.pm_invoice_intake;
  v_name text; v_abn text; v_number text;
  v_dup uuid; v_status text; v_try integer := 0;
begin
  select * into v_row from public.pm_invoice_intake where id = _intake_id for update;
  if v_row.id is null then raise exception 'Intake record not found'; end if;
  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_row.entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;
  if _status not in ('pending','ok','unavailable','failed') then
    raise exception 'Invalid extraction status %', _status;
  end if;

  -- What the row will hold once this read is applied (the same coalesce the UPDATE does).
  v_name   := coalesce(nullif(_extraction->>'provider_name',''), v_row.provider_name);
  v_abn    := coalesce(nullif(regexp_replace(coalesce(_extraction->>'provider_abn',''), '\s', '', 'g'), ''), v_row.provider_abn);
  v_number := coalesce(nullif(_extraction->>'invoice_number',''), v_row.invoice_number);

  loop
    v_try := v_try + 1;
    -- Only an open intake can become (or stop being) a copy; an entered or rejected one keeps its status.
    v_dup := case when _status = 'ok' and v_row.status not in ('converted', 'rejected')
                  then public._pm_intake_duplicate_of(v_row.entity_id, v_row.id, v_abn, v_number, v_name) end;
    v_status := case
      when v_row.status in ('converted', 'rejected') then v_row.status
      when v_dup is not null then 'duplicate'
      -- a fresh read that no longer matches anything: back to the review queue
      when v_row.status = 'duplicate' and _status = 'ok' then 'extracted'
      -- Only advance the workflow on a successful read; a failure leaves it for manual keying.
      when _status = 'ok' and v_row.status = 'received' then 'extracted'
      else v_row.status end;
    begin
      update public.pm_invoice_intake set
        extraction_status = _status,
        extraction = coalesce(_extraction, extraction),
        extraction_error = _error,
        status = v_status,
        duplicate_of = case when v_status = 'duplicate' then v_dup
                            when v_row.status in ('converted', 'rejected') then duplicate_of
                            else null end,
        provider_name        = coalesce(nullif(_extraction->>'provider_name',''), provider_name),
        provider_abn         = coalesce(nullif(regexp_replace(coalesce(_extraction->>'provider_abn',''), '\s', '', 'g'), ''), provider_abn),
        invoice_number       = coalesce(nullif(_extraction->>'invoice_number',''), invoice_number),
        invoice_date         = coalesce((nullif(_extraction->>'invoice_date',''))::date, invoice_date),
        due_date             = coalesce((nullif(_extraction->>'due_date',''))::date, due_date),
        subtotal             = coalesce((nullif(_extraction->>'subtotal',''))::numeric, subtotal),
        tax_amount           = coalesce((nullif(_extraction->>'tax_amount',''))::numeric, tax_amount),
        total                = coalesce((nullif(_extraction->>'total',''))::numeric, total),
        support_item_number  = coalesce(nullif(_extraction->>'support_item_number',''), support_item_number)
      where id = _intake_id;
      exit;
    exception when unique_violation then
      -- Another save committed the original between our check and our write (or the index and the
      -- rule disagree on spacing/case). Look again once; if the rule still finds nothing, this is a
      -- real failure and it is raised, never swallowed.
      if v_try >= 2 then raise; end if;
    end;
  end loop;

  return jsonb_build_object(
    'intake_id', _intake_id,
    'status', v_status,
    'extraction_status', _status,
    'duplicate_of', case when v_status = 'duplicate' then public._pm_intake_duplicate_json(v_dup) end
  );
end; $$;
comment on function public.save_pm_intake_extraction(uuid, text, jsonb, text) is
  'Save what the reader found on a received provider invoice (owners/admins of the receiving firm). Returns {intake_id, status, extraction_status, duplicate_of}. A re-sent copy of an invoice the firm already has (same ABN + number) is saved as status ''duplicate'' linked to the original, never entered twice; E2E #22.';
revoke all on function public.save_pm_intake_extraction(uuid, text, jsonb, text) from public, anon;
grant execute on function public.save_pm_intake_extraction(uuid, text, jsonb, text) to authenticated;

-- ── 4. entry ─────────────────────────────────────────────────────────────────────────────────────
-- Latest definition on main: 20260930010000_pm_gaps.sql. Changes: the duplicate check uses
-- _pm_intake_duplicate_of (and so never treats a flagged copy as the original); a number already used
-- by another live invoice of the tenant is refused as 'invoice_number_in_use' (checked first, and the
-- unique violation is caught in case of a race); entering clears duplicate_of.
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

  -- Same provider invoice entered or received before (by ABN + number, or by name + number when there
  -- is no ABN) — the one rule the reader's save uses too.
  v_dup := public._pm_intake_duplicate_of(v_intake.entity_id, _intake_id, v_abn, v_number, v_name);
  if v_dup is not null then
    raise exception 'duplicate_invoice'
      using detail = coalesce((select o.invoice_number || ' (' || o.status || ')' from public.pm_invoice_intake o where o.id = v_dup), '');
  end if;
  -- Invoice numbers are unique per tenant across ALL live invoices (invoices_tenant_number_live_uq,
  -- 20260807102000), and every plan-management firm's payables live in the provider tenant. Say so in
  -- words rather than letting the insert fail with the raw constraint.
  if exists (select 1 from public.invoices i where i.tenant_id = v_intake.tenant_id and i.invoice_number = v_number and i.deleted_at is null) then
    raise exception 'invoice_number_in_use';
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
    -- A racing insert took the number between the check above and this insert. Any OTHER unique
    -- violation (e.g. from a trigger) is a real failure and is raised as it is, never relabelled.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'invoices_tenant_number_live_uq' then raise exception 'invoice_number_in_use'; end if;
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
  'Confirm a staged provider invoice line by line: creates the payable invoice with one invoice_line_items row per line (lines must sum to total − GST), then enrols it in plan-manager review. Duplicate-guarded (_pm_intake_duplicate_of); a number another live invoice of the tenant already uses is refused as invoice_number_in_use; owners/admins of the receiving plan-management firm only.';
revoke all on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) from public, anon;
grant execute on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) to authenticated;

-- ── 5. the queue carries the link ────────────────────────────────────────────────────────────────
-- Latest definition on main: 20260930010000_pm_gaps.sql. Adds the duplicate columns (return type
-- changes, so drop and recreate) and sorts a just-flagged copy with the open items.
drop function if exists public.get_pm_intake_queue(uuid);
create function public.get_pm_intake_queue(_entity_id uuid default null)
returns table (
  id uuid, status text, source text, created_at timestamptz,
  file_path text, file_mime text,
  extraction_status text, extraction_error text,
  provider_name text, provider_abn text,
  invoice_number text, invoice_date date, due_date date,
  total numeric, tax_amount numeric, support_item_number text,
  participant_id uuid, participant_name text,
  matched_provider_id uuid, invoice_id uuid, rejected_reason text,
  scan_status text,
  sender_email text, email_subject text, sender_verified boolean,
  extracted_lines jsonb,
  duplicate_of uuid, duplicate_of_status text, duplicate_of_number text, duplicate_of_provider text,
  duplicate_of_invoice_id uuid, duplicate_of_received_at timestamptz
)
language sql
stable
security definer
set search_path to 'public', 'ndis', 'pg_catalog'
as $$
  select pi.id, pi.status, pi.source, pi.created_at,
         pi.file_path, pi.file_mime,
         pi.extraction_status, pi.extraction_error,
         pi.provider_name, pi.provider_abn,
         pi.invoice_number, pi.invoice_date, pi.due_date,
         pi.total, pi.tax_amount, pi.support_item_number,
         pi.participant_id, c.name,
         pi.matched_provider_id, pi.invoice_id, pi.rejected_reason,
         us.scan_status,
         pi.sender_email, pi.email_subject, pi.sender_verified,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'description', nullif(btrim(x.l->>'description'), ''),
                    'support_item_number', nullif(btrim(x.l->>'support_item_number'), ''),
                    'service_date', public._pm_try_date(x.l->>'service_date'),
                    'quantity', public._pm_try_numeric(x.l->>'quantity'),
                    'unit_price', public._pm_try_numeric(x.l->>'unit_price'),
                    'unit', nullif(btrim(x.l->>'unit'), ''),
                    'price_cap', public.ndis_price_cap(nullif(btrim(x.l->>'support_item_number'), ''), 'national',
                                   coalesce(public._pm_try_date(x.l->>'service_date'), pi.invoice_date, pi.created_at::date)))
                  order by x.ord)
             from jsonb_array_elements(case when jsonb_typeof(pi.extraction->'lines') = 'array' then pi.extraction->'lines' else '[]'::jsonb end)
                  with ordinality as x(l, ord)
            where jsonb_typeof(x.l) = 'object'
         ), '[]'::jsonb),
         -- the original is always of the same firm (_pm_intake_duplicate_of is per entity)
         o.id, o.status, o.invoice_number, o.provider_name, o.invoice_id, o.created_at
  from public.pm_invoice_intake pi
  left join public.clients c on c.id = pi.participant_id
  left join public.upload_scans us on us.bucket = pi.file_bucket and us.path = pi.file_path
  left join public.pm_invoice_intake o on o.id = pi.duplicate_of and o.entity_id = pi.entity_id
  where (_entity_id is null or pi.entity_id = _entity_id)
    and exists (
      select 1 from public.business_entity_members m
      where m.entity_id = pi.entity_id and m.user_id = auth.uid() and m.active
        and m.role in ('owner','admin')
    )
  order by (pi.status in ('received','extracted','needs_info','duplicate')) desc, pi.created_at desc;
$$;
comment on function public.get_pm_intake_queue(uuid) is
  'Received provider invoices awaiting a plan manager, newest unresolved first, with the lines read off the document (each with its national price cap on its service date), the AV verdict, the sender/subject of emailed invoices, and — for a re-sent copy — the invoice it duplicates (E2E #22).';
revoke all on function public.get_pm_intake_queue(uuid) from public, anon;
grant execute on function public.get_pm_intake_queue(uuid) to authenticated;
