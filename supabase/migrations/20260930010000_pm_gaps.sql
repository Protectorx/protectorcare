-- PLAN MANAGER — gaps against the Desktop design (Plan Manager) and README business rules.
--
--   1. Invoice intake line items. Intake used to turn a provider invoice into ONE line priced at the
--      whole subtotal with quantity 1, so a 3-hour $202.68 invoice was validated as "$202.68/h against
--      a $67.56/h cap" and failed. The design reads and checks each line ("04_104_0125_6_1 @ $67.56/h
--      ✓ within cap · travel 6.4 km @ $0.99 ✓", "one unreadable line flagged for manual entry").
--      pm_enter_intake_invoice enters every line; the queue returns the extracted lines with their
--      price caps so the card and the confirm dialog can show the check before entry.
--   2. get_pm_invoice_lines: the invoice's lines, so an NDIA claim is drafted from them instead of
--      being re-keyed.
--   3. get_pm_invoice_funds: "plan funds available" — what the participant's live budget categories
--      have left against each invoice awaiting approval.
--   4. get_pm_alerted_claims: rejected lines whose coordinator has already been alerted (was only
--      remembered in the browser session).
--   5. Email intake ("Invoices arrive by email"): a per-firm intake address, a platform switch for the
--      inbound domain (off until PRTCAS has the SES receipt rule live), and two service-role RPCs the
--      pm-invoice-email-inbound edge function uses to file each attachment as an intake row.
--   6. Statements "sent to the participant": pm_statement_sends keeps what was sent (a snapshot of the
--      statement), and pm_send_participant_statement queues the email. Nothing claims portal delivery:
--      the participant app has no statement inbox (see the PR's handoffs).
--   7. Remittance advice: get_pm_invoice_remittance (the "Receipt" on a paid remittance row) and a
--      notice to the provider's managers when a payment run that pays their platform invoices is
--      marked paid.
--   8. get_pm_invoice_coordinator_release: how many of the shifts behind a platform invoice the
--      participant's support coordinator has released for payment, shown before the plan manager approves.

-- ═══ 0. helpers ══════════════════════════════════════════════════════════════════════════════════
create or replace function public._pm_try_date(_s text)
returns date language plpgsql immutable set search_path to 'pg_catalog' as $$
begin
  if _s is null or _s !~ '^\d{4}-\d{2}-\d{2}$' then return null; end if;
  return _s::date;
exception when others then return null;
end; $$;
revoke all on function public._pm_try_date(text) from public, anon;
grant execute on function public._pm_try_date(text) to authenticated, service_role;

create or replace function public._pm_try_numeric(_s text)
returns numeric language plpgsql immutable set search_path to 'pg_catalog' as $$
begin
  if _s is null or btrim(_s) = '' then return null; end if;
  return _s::numeric;
exception when others then return null;
end; $$;
revoke all on function public._pm_try_numeric(text) from public, anon;
grant execute on function public._pm_try_numeric(text) to authenticated, service_role;

-- ═══ 1. intake: email provenance columns ═════════════════════════════════════════════════════════
alter table public.pm_invoice_intake
  add column if not exists email_subject text check (email_subject is null or length(email_subject) <= 500),
  add column if not exists email_message_id text check (email_message_id is null or length(email_message_id) <= 500),
  add column if not exists email_attachment_index integer,
  -- SES receipt verdict: true only when the From domain passed DMARC. An unverified sender can be spoofed,
  -- so the card says so before anyone pays against it (bank-detail / invoice fraud).
  add column if not exists sender_verified boolean;
create unique index if not exists pm_invoice_intake_email_dedupe_idx
  on public.pm_invoice_intake (entity_id, email_message_id, email_attachment_index)
  where email_message_id is not null;

-- The queue gains the extracted lines (each with its price cap on its service date), the sender and
-- subject of an emailed invoice. Return type changes, so drop and recreate.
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
  extracted_lines jsonb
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
         ), '[]'::jsonb)
  from public.pm_invoice_intake pi
  left join public.clients c on c.id = pi.participant_id
  left join public.upload_scans us on us.bucket = pi.file_bucket and us.path = pi.file_path
  where (_entity_id is null or pi.entity_id = _entity_id)
    and exists (
      select 1 from public.business_entity_members m
      where m.entity_id = pi.entity_id and m.user_id = auth.uid() and m.active
        and m.role in ('owner','admin')
    )
  order by (pi.status in ('received','extracted','needs_info')) desc, pi.created_at desc;
$$;
comment on function public.get_pm_intake_queue(uuid) is
  'Received provider invoices awaiting a plan manager, newest unresolved first, with the lines read off the document (each with its national price cap on its service date), the AV verdict, and the sender/subject of emailed invoices.';
revoke all on function public.get_pm_intake_queue(uuid) from public, anon;
grant execute on function public.get_pm_intake_queue(uuid) to authenticated;

-- ═══ 2. enter an intake invoice line by line ═════════════════════════════════════════════════════
-- _lines: [{description?, support_item_number?, service_date (YYYY-MM-DD), quantity > 0, unit_price >= 0}]
-- The lines must add up to the invoice's GST-exclusive amount (total − GST) to the cent. A line with no
-- support item, or over its price cap, is still entered — the claims board and Validation show it as a
-- failure and NDIA claim drafting refuses it — because the plan manager is recording what the provider
-- invoiced, not what may be claimed.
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

  -- Same provider invoice entered before (by ABN + number, or by name + number when there is no ABN).
  if exists (
    select 1 from public.pm_invoice_intake pi
     where pi.entity_id = v_intake.entity_id and pi.id <> _intake_id and pi.status <> 'rejected'
       and lower(coalesce(pi.invoice_number, '')) = lower(v_number)
       and (case when v_abn is not null then pi.provider_abn = v_abn
                 else pi.provider_abn is null and lower(coalesce(pi.provider_name, '')) = lower(v_name) end)
       and (pi.status = 'converted' or pi.provider_abn is not null)
  ) then
    raise exception 'duplicate_invoice';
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
    status = 'converted', invoice_id = v_invoice, participant_id = _participant_id,
    provider_name = v_name, provider_abn = v_abn, invoice_number = v_number, invoice_date = _invoice_date,
    due_date = _due_date, subtotal = v_sub, tax_amount = v_tax, total = _total, support_item_number = v_first_item
  where id = _intake_id;

  v_review := public.ensure_pm_invoice_review(v_invoice);
  select problem_count into v_problems from public._pm_invoice_line_problems(v_invoice);

  return jsonb_build_object('invoice_id', v_invoice, 'review_id', v_review, 'queued_for_review', v_review is not null,
                            'lines', v_i, 'problem_lines', coalesce(v_problems, 0));
end; $$;
comment on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) is
  'Confirm a staged provider invoice line by line: creates the payable invoice with one invoice_line_items row per line (lines must sum to total − GST), then enrols it in plan-manager review. Duplicate-guarded; owners/admins of the receiving plan-management firm only.';
revoke all on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) from public, anon;
grant execute on function public.pm_enter_intake_invoice(uuid, uuid, text, text, text, date, date, numeric, numeric, jsonb) to authenticated;

-- ═══ 3. an invoice's lines, for drafting the NDIA claim ══════════════════════════════════════════
create or replace function public.get_pm_invoice_lines(_invoice_id uuid)
returns table(line_id uuid, description text, support_item_number text, service_date date, quantity numeric, unit_price numeric, unit text, tax_rate numeric)
language sql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
  select li.id, li.description, nullif(btrim(li.support_item_number), ''), coalesce(li.service_date, i.issued_date), li.quantity, li.unit_price,
         coalesce(li.unit, (select k.unit from ndis.papl_catalogue k
                             where k.item_number = nullif(btrim(li.support_item_number), '')
                               and k.effective_from <= coalesce(li.service_date, i.issued_date)
                               and (k.effective_to is null or k.effective_to >= coalesce(li.service_date, i.issued_date))
                             order by k.effective_from desc limit 1)),
         coalesce(li.tax_rate, 0)
    from public.invoice_line_items li
    join public.invoices i on i.id = li.invoice_id
    join public.pm_invoice_reviews r on r.invoice_id = li.invoice_id
   where li.invoice_id = _invoice_id
     and auth.uid() is not null
     and public._pm_is_member(r.entity_id, auth.uid())
   order by li.sort_order, li.created_at;
$$;
revoke all on function public.get_pm_invoice_lines(uuid) from public, anon;
grant execute on function public.get_pm_invoice_lines(uuid) to authenticated;

-- ═══ 4. plan funds against invoices awaiting approval ═════════════════════════════════════════════
-- Remaining = allocated − spent − committed over the participant's live categories today. Totals across
-- categories: which category an invoice is charged to is chosen at payment, so this is the ceiling, and
-- the card says so. live_categories = 0 means no budgets are loaded for the participant at all.
create or replace function public.get_pm_invoice_funds(_entity_id uuid)
returns table(invoice_id uuid, participant_id uuid, invoice_total numeric, live_categories integer, remaining numeric)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select r.invoice_id, r.participant_id, i.total,
         (select count(*)::integer from public.funding_buckets b
           where b.client_id = r.participant_id and coalesce(b.is_active, true)
             and (b.effective_from is null or b.effective_from <= current_date)
             and (b.effective_until is null or b.effective_until >= current_date)),
         (select round(sum(b.allocated_amount - coalesce(b.spent_amount, 0) - coalesce(b.committed_amount, 0)), 2)
            from public.funding_buckets b
           where b.client_id = r.participant_id and coalesce(b.is_active, true)
             and (b.effective_from is null or b.effective_from <= current_date)
             and (b.effective_until is null or b.effective_until >= current_date))
    from public.pm_invoice_reviews r
    join public.invoices i on i.id = r.invoice_id and i.deleted_at is null
   where r.entity_id = _entity_id and r.decision in ('pending', 'queried')
     and auth.uid() is not null and public._pm_is_member(_entity_id, auth.uid());
$$;
revoke all on function public.get_pm_invoice_funds(uuid) from public, anon;
grant execute on function public.get_pm_invoice_funds(uuid) to authenticated;

-- ═══ 5. coordinator alerts already sent for rejected lines ════════════════════════════════════════
create or replace function public.get_pm_alerted_claims(_entity_id uuid)
returns table(claim_id uuid, alerted_at timestamptz, coordinators integer)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select e.claim_id, max(e.at), max((e.detail->>'coordinator_alerted')::integer)
    from public.pm_ndia_claim_events e
    join public.pm_ndia_claims c on c.id = e.claim_id
   where c.entity_id = _entity_id and e.detail ? 'coordinator_alerted'
     and auth.uid() is not null and public._is_pm_admin(_entity_id, auth.uid())
   group by e.claim_id;
$$;
revoke all on function public.get_pm_alerted_claims(uuid) from public, anon;
grant execute on function public.get_pm_alerted_claims(uuid) to authenticated;

-- ═══ 6. email intake ═════════════════════════════════════════════════════════════════════════════
-- One row: the domain SES receives plan-manager invoices on. Off until PRTCAS has the MX record, the
-- SES receipt rule (S3 + SNS) and the edge function's secrets in place — the workspace says so rather
-- than showing an address that bounces.
create table if not exists public.platform_inbound_email (
  singleton   boolean primary key default true check (singleton),
  domain      text check (domain is null or domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  enabled     boolean not null default false,
  updated_by  uuid,
  updated_at  timestamptz not null default now(),
  constraint pie_enabled_needs_domain check (not enabled or domain is not null)
);
alter table public.platform_inbound_email enable row level security;
drop policy if exists pie_read on public.platform_inbound_email;
create policy pie_read on public.platform_inbound_email for select to authenticated using (true);
revoke insert, update, delete on public.platform_inbound_email from anon, authenticated;
revoke all on public.platform_inbound_email from anon;

create table if not exists public.pm_intake_mailboxes (
  entity_id   uuid primary key references public.business_entities(id) on delete cascade,
  local_part  text not null unique check (local_part ~ '^pm-[a-f0-9]{12}$'),
  created_by  uuid,
  created_at  timestamptz not null default now()
);
alter table public.pm_intake_mailboxes enable row level security;
drop policy if exists pim_member_read on public.pm_intake_mailboxes;
-- Membership is inlined: _pm_is_member is not executable by authenticated (it takes any uid).
create policy pim_member_read on public.pm_intake_mailboxes for select to authenticated
  using (exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                 where m.entity_id = pm_intake_mailboxes.entity_id and m.user_id = auth.uid() and m.active and b.entity_type = 'plan_management'));
revoke insert, update, delete on public.pm_intake_mailboxes from anon, authenticated;
revoke all on public.pm_intake_mailboxes from anon;

-- The firm's intake address (created on first ask). address is null while platform intake is off.
create or replace function public.pm_intake_mailbox(_entity_id uuid)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_local text; s public.platform_inbound_email%rowtype;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  select local_part into v_local from public.pm_intake_mailboxes where entity_id = _entity_id;
  if v_local is null and not public.current_user_is_auditor() then
    insert into public.pm_intake_mailboxes (entity_id, local_part, created_by)
    values (_entity_id, 'pm-' || substr(md5(gen_random_uuid()::text), 1, 12), v_uid)
    on conflict (entity_id) do nothing;
    select local_part into v_local from public.pm_intake_mailboxes where entity_id = _entity_id;
  end if;
  select * into s from public.platform_inbound_email where singleton;
  return jsonb_build_object(
    'local_part', v_local,
    'enabled', coalesce(s.enabled, false),
    'address', case when coalesce(s.enabled, false) and v_local is not null then v_local || '@' || s.domain end);
end; $$;
revoke all on function public.pm_intake_mailbox(uuid) from public, anon;
grant execute on function public.pm_intake_mailbox(uuid) to authenticated;

-- PRTCAS platform admins switch email intake on once the receiving side is live.
create or replace function public.set_platform_inbound_email(_domain text, _enabled boolean)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_domain text := nullif(lower(btrim(coalesce(_domain, ''))), '');
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public.has_role(v_uid, 'platform_admin'::app_role) then raise exception 'not_authorised'; end if;
  if coalesce(_enabled, false) and v_domain is null then raise exception 'domain_required'; end if;
  insert into public.platform_inbound_email (singleton, domain, enabled, updated_by, updated_at)
  values (true, v_domain, coalesce(_enabled, false), v_uid, now())
  on conflict (singleton) do update set domain = excluded.domain, enabled = excluded.enabled,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end; $$;
revoke all on function public.set_platform_inbound_email(text, boolean) from public, anon;
grant execute on function public.set_platform_inbound_email(text, boolean) to authenticated;

-- Service role (pm-invoice-email-inbound): which firm an SES recipient address belongs to. Refuses
-- anything while intake is off, on another domain, or for a firm that is not an active plan manager.
create or replace function public.pm_email_intake_mailbox(_recipient text)
returns table(entity_id uuid, tenant_id uuid)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select b.id, b.tenant_id
    from public.pm_intake_mailboxes mb
    join public.business_entities b on b.id = mb.entity_id
    join public.platform_inbound_email s on s.singleton and s.enabled
   where lower(btrim(_recipient)) = mb.local_part || '@' || s.domain
     and b.entity_type = 'plan_management' and b.status = 'active';
$$;
revoke all on function public.pm_email_intake_mailbox(text) from public, anon, authenticated;
grant execute on function public.pm_email_intake_mailbox(text) to service_role;

-- Service role: file an emailed invoice. _files: [{intake_id, path, mime, size, index}], each already
-- uploaded to pm-invoices at {entity_id}/{intake_id}/{name}. No attachment → one row without a document
-- so the plan manager still sees that something arrived. Idempotent per (message id, attachment).
create or replace function public.pm_record_email_intake(
  _entity_id uuid, _sender text, _subject text, _message_id text, _files jsonb, _sender_verified boolean default false
) returns integer
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid; f jsonb; v_id uuid; v_path text; v_n integer := 0; v_new uuid;
        v_sender text := left(nullif(lower(btrim(coalesce(_sender, ''))), ''), 320);
        v_subject text := left(nullif(btrim(coalesce(_subject, '')), ''), 500);
        v_msg text := left(nullif(btrim(coalesce(_message_id, '')), ''), 500);
begin
  select b.tenant_id into v_tenant from public.business_entities b
   where b.id = _entity_id and b.entity_type = 'plan_management' and b.status = 'active';
  if v_tenant is null then raise exception 'entity_not_found'; end if;
  if v_msg is null then raise exception 'message_id_required'; end if;

  if jsonb_typeof(_files) is distinct from 'array' or jsonb_array_length(_files) = 0 then
    insert into public.pm_invoice_intake (tenant_id, entity_id, source, status, sender_email, email_subject, email_message_id,
                                          email_attachment_index, extraction_status, notes, sender_verified)
    values (v_tenant, _entity_id, 'email', 'needs_info', v_sender, v_subject, v_msg, 0, 'failed',
            'The email had no PDF or image attached — ask the sender to attach the invoice.', coalesce(_sender_verified, false))
    on conflict (entity_id, email_message_id, email_attachment_index) where email_message_id is not null do nothing
    returning id into v_new;
    if v_new is not null then v_n := 1; end if;
  else
    for f in select * from jsonb_array_elements(_files) loop
      v_id := (f->>'intake_id')::uuid;
      v_path := f->>'path';
      if v_id is null or v_path is null or v_path not like _entity_id::text || '/' || v_id::text || '/%' then
        raise exception 'invalid_file_path';
      end if;
      insert into public.pm_invoice_intake (id, tenant_id, entity_id, source, status, file_bucket, file_path, file_mime,
                                            file_size_bytes, sender_email, email_subject, email_message_id, email_attachment_index, sender_verified)
      values (v_id, v_tenant, _entity_id, 'email', 'received', 'pm-invoices', v_path, left(f->>'mime', 100),
              (f->>'size')::integer, v_sender, v_subject, v_msg, coalesce((f->>'index')::integer, 0), coalesce(_sender_verified, false))
      on conflict (entity_id, email_message_id, email_attachment_index) where email_message_id is not null do nothing
      returning id into v_new;
      if v_new is not null then
        v_n := v_n + 1;
        insert into public.upload_scans (bucket, path, tenant_id, declared_type, size_bytes, scan_status)
        values ('pm-invoices', v_path, v_tenant, left(f->>'mime', 100), (f->>'size')::integer, 'pending')
        on conflict (bucket, path) do nothing;
      end if;
    end loop;
  end if;

  if v_n > 0 then
    perform public._notify_entity_members(_entity_id, 'Invoice received by email',
      coalesce(v_sender, 'An unknown sender') || ' sent ' || v_n || ' document' || case when v_n = 1 then '' else 's' end
      || coalesce(' (“' || left(v_subject, 120) || '”)', '') || ' to your intake address.', 'info', '/entity?s=invoices', true);
  end if;
  return v_n;
end; $$;
revoke all on function public.pm_record_email_intake(uuid, text, text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.pm_record_email_intake(uuid, text, text, text, jsonb, boolean) to service_role;

-- ═══ 7. statements sent to participants ═══════════════════════════════════════════════════════════
create table if not exists public.pm_statement_sends (
  id               uuid primary key default gen_random_uuid(),
  entity_id        uuid not null references public.business_entities(id) on delete cascade,
  participant_id   uuid not null references public.clients(id) on delete cascade,
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  period_from      date not null,
  period_to        date not null,
  sent_to_email    text not null,
  email_message_id text not null,
  snapshot         jsonb not null,
  sent_by          uuid not null,
  sent_at          timestamptz not null default now(),
  constraint pss_period check (period_to >= period_from)
);
create index if not exists pss_entity_participant_idx on public.pm_statement_sends (entity_id, participant_id, sent_at desc);
alter table public.pm_statement_sends enable row level security;
drop policy if exists pss_read on public.pm_statement_sends;
create policy pss_read on public.pm_statement_sends for select to authenticated
  using (exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                 where m.entity_id = pm_statement_sends.entity_id and m.user_id = auth.uid() and m.active and b.entity_type = 'plan_management')
         or (tenant_id = public.get_user_tenant_id(auth.uid())
             and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
                  or public.has_role(auth.uid(), 'platform_admin'::app_role) or public.has_role(auth.uid(), 'auditor'::app_role))));
revoke insert, update, delete on public.pm_statement_sends from anon, authenticated;
revoke all on public.pm_statement_sends from anon;
drop policy if exists staff_write_insert on public.pm_statement_sends;
drop policy if exists staff_write_update on public.pm_statement_sends;
drop policy if exists staff_write_delete on public.pm_statement_sends;
create policy staff_write_insert on public.pm_statement_sends as restrictive for insert to authenticated with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_update on public.pm_statement_sends as restrictive for update to authenticated using (public.is_tenant_staff(auth.uid())) with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_delete on public.pm_statement_sends as restrictive for delete to authenticated using (public.is_tenant_staff(auth.uid()));

create or replace function public._pm_money(_n numeric)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case when _n is null then '—' when _n < 0 then '-$' || to_char(abs(_n), 'FM999,999,990.00') else '$' || to_char(_n, 'FM999,999,990.00') end;
$$;
revoke all on function public._pm_money(numeric) from public, anon;

-- Queue the statement to the participant's email on file. Any member of the plan-management firm the
-- participant has actively engaged may send it; the send is recorded with the statement as sent.
create or replace function public.pm_send_participant_statement(_entity_id uuid, _participant_id uuid, _from date, _to date)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_uid uuid := auth.uid(); v_client record; v_firm text; v_s jsonb; v_id uuid := gen_random_uuid(); v_msg text;
  v_html text; v_text text; v_rows text := ''; v_cats text := ''; t jsonb; c jsonb; v_email text;
  c_domain constant text := 'notify.prtcas.com.au';
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._pm_is_member(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if not exists (select 1 from public.participant_engagements pe where pe.entity_id = _entity_id and pe.participant_id = _participant_id
                  and pe.service_kind = 'pm' and pe.status = 'active') then
    raise exception 'not_engaged';
  end if;
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  if _to > current_date then raise exception 'period_in_future'; end if;

  select cl.id, cl.name, cl.email, cl.tenant_id into v_client from public.clients cl where cl.id = _participant_id and cl.deleted_at is null;
  if v_client.id is null then raise exception 'participant_not_found'; end if;
  v_email := nullif(lower(btrim(coalesce(v_client.email, ''))), '');
  if v_email is null or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'no_email_on_file'; end if;
  if exists (select 1 from public.suppressed_emails se where lower(se.email) = v_email) then raise exception 'email_suppressed'; end if;
  -- A double click (or a second admin) must not email the participant the same statement twice.
  if exists (select 1 from public.pm_statement_sends ss where ss.entity_id = _entity_id and ss.participant_id = _participant_id
              and ss.period_from = _from and ss.period_to = _to and ss.sent_at > now() - interval '10 minutes') then
    raise exception 'recently_sent';
  end if;

  select coalesce(b.trading_name, b.legal_name) into v_firm from public.business_entities b where b.id = _entity_id;
  v_s := public.get_participant_plan_statement(_participant_id, _from, _to);

  for c in select * from jsonb_array_elements(coalesce(v_s->'categories', '[]'::jsonb)) loop
    v_cats := v_cats || '<tr><td>' || public._html_escape(c->>'category_name') || '</td><td style="text-align:right">'
      || public._pm_money((c->>'allocated')::numeric) || '</td><td style="text-align:right">' || public._pm_money((c->>'spent')::numeric)
      || '</td><td style="text-align:right">' || public._pm_money((c->>'remaining')::numeric) || '</td></tr>';
  end loop;
  for t in select * from jsonb_array_elements(coalesce(v_s->'transactions', '[]'::jsonb)) loop
    v_rows := v_rows || '<tr><td>' || to_char((t->>'date')::date, 'FMDD Mon YYYY') || '</td><td>' || public._html_escape(t->>'provider_name')
      || '</td><td>' || public._html_escape(coalesce(t->>'invoice_number', '—')) || '</td><td style="text-align:right">'
      || public._pm_money((t->>'amount')::numeric) || '</td><td>'
      || case when t->>'paid_at' is not null then 'Paid ' || to_char((t->>'paid_at')::timestamptz, 'FMDD Mon') else public._html_escape(t->>'status') end
      || '</td></tr>';
  end loop;

  v_html := '<p>Hi ' || public._html_escape(coalesce(v_client.name, 'there')) || ',</p>'
    || '<p>Here is your plan statement from ' || public._html_escape(coalesce(v_firm, 'your plan manager')) || ' for '
    || to_char(_from, 'FMDD Mon YYYY') || ' – ' || to_char(_to, 'FMDD Mon YYYY') || '.</p>'
    || '<h3>What was spent</h3><p>' || jsonb_array_length(coalesce(v_s->'transactions', '[]'::jsonb)) || ' invoice(s) came in for this period, totalling '
    || public._pm_money((v_s->'totals'->>'invoiced_in_period')::numeric) || '; ' || public._pm_money((v_s->'totals'->>'paid_in_period')::numeric)
    || ' of it has been paid.</p>'
    || '<h3>Where your plan stands</h3><p>' || public._pm_money((v_s->'totals'->>'remaining')::numeric) || ' is left across your plan budgets.</p>'
    || case when v_cats <> '' then '<table style="border-collapse:collapse;font-size:13px" cellpadding="4"><tr><th align="left">Budget</th><th align="right">Allocated</th><th align="right">Spent</th><th align="right">Left</th></tr>' || v_cats || '</table>' else '' end
    || case when v_rows <> '' then '<h3>Invoices handled for you</h3><table style="border-collapse:collapse;font-size:13px" cellpadding="4"><tr><th align="left">Date</th><th align="left">Provider</th><th align="left">Invoice</th><th align="right">Amount</th><th align="left">Status</th></tr>' || v_rows || '</table>' else '<p>No invoices were received for this period.</p>' end
    || '<p>If anything here looks wrong, reply to your plan manager.</p>';
  v_text := 'Your plan statement from ' || coalesce(v_firm, 'your plan manager') || ' for ' || to_char(_from, 'FMDD Mon YYYY') || ' – '
    || to_char(_to, 'FMDD Mon YYYY') || ': invoiced ' || public._pm_money((v_s->'totals'->>'invoiced_in_period')::numeric)
    || ', paid ' || public._pm_money((v_s->'totals'->>'paid_in_period')::numeric) || ', left in your plan '
    || public._pm_money((v_s->'totals'->>'remaining')::numeric) || '.';

  v_msg := 'pm-statement-' || v_id;
  perform public.enqueue_email('transactional_emails', jsonb_build_object(
    'message_id', v_msg, 'to', v_email,
    'from', coalesce(v_firm, 'Plan management') || ' <noreply@' || c_domain || '>',
    'sender_domain', c_domain,
    'subject', 'Your plan statement — ' || to_char(_from, 'FMDD Mon') || ' to ' || to_char(_to, 'FMDD Mon YYYY'),
    'html', v_html, 'text', v_text,
    'purpose', 'transactional', 'label', 'pm_participant_statement',
    'tenant_id', v_client.tenant_id, 'queued_at', now()));

  insert into public.pm_statement_sends (id, entity_id, participant_id, tenant_id, period_from, period_to, sent_to_email, email_message_id, snapshot, sent_by)
  values (v_id, _entity_id, _participant_id, v_client.tenant_id, _from, _to, v_email, v_msg, v_s, v_uid);

  return jsonb_build_object('id', v_id, 'queued_to', v_email, 'message_id', v_msg);
end; $$;
revoke all on function public.pm_send_participant_statement(uuid, uuid, date, date) from public, anon;
grant execute on function public.pm_send_participant_statement(uuid, uuid, date, date) to authenticated;

-- What was sent for a participant, with what the email pipeline did with it.
create or replace function public.get_pm_statement_sends(_entity_id uuid, _participant_id uuid)
returns table(id uuid, period_from date, period_to date, sent_to_email text, sent_at timestamptz, sent_by_name text, delivery_status text)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select s.id, s.period_from, s.period_to, s.sent_to_email, s.sent_at, p.full_name,
         (select l.status from public.email_send_log l where l.message_id = s.email_message_id order by l.created_at desc limit 1)
    from public.pm_statement_sends s
    left join public.profiles p on p.id = s.sent_by
   where s.entity_id = _entity_id and s.participant_id = _participant_id
     and auth.uid() is not null and public._pm_is_member(_entity_id, auth.uid())
   order by s.sent_at desc
   limit 50;
$$;
revoke all on function public.get_pm_statement_sends(uuid, uuid) from public, anon;
grant execute on function public.get_pm_statement_sends(uuid, uuid) to authenticated;

-- ═══ 8. remittance advice ════════════════════════════════════════════════════════════════════════
create or replace function public.get_pm_invoice_remittance(_invoice_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare r public.pm_invoice_reviews%rowtype; v jsonb;
begin
  select * into r from public.pm_invoice_reviews where invoice_id = _invoice_id;
  if r.id is null or auth.uid() is null or not public._is_pm_admin(r.entity_id, auth.uid()) then raise exception 'not_authorised'; end if;
  select jsonb_build_object(
    'firm_name', coalesce(b.trading_name, b.legal_name), 'firm_abn', b.abn,
    'batch_number', pb.batch_number, 'payment_reference', pb.payment_reference, 'paid_at', pb.paid_at,
    'amount', bi.amount, 'invoice_number', i.invoice_number, 'invoice_date', i.issued_date, 'invoice_total', i.total,
    'provider_name', coalesce(bi.provider_name, pi.provider_name, p.entity_name, i.reference),
    'provider_abn', coalesce(bi.provider_abn, pi.provider_abn, p.abn),
    'participant_name', c.name)
    into v
    from public.pm_payment_batch_items bi
    join public.pm_payment_batches pb on pb.id = bi.batch_id and pb.status = 'paid'
    join public.invoices i on i.id = bi.invoice_id
    join public.business_entities b on b.id = pb.entity_id
    left join public.pm_invoice_intake pi on pi.invoice_id = i.id
    left join ndis.providers p on p.id = r.provider_id
    left join public.clients c on c.id = r.participant_id
   where bi.invoice_id = _invoice_id and not bi.cancelled and pb.entity_id = r.entity_id
   order by pb.paid_at desc limit 1;
  if v is null then raise exception 'not_paid'; end if;
  return v;
end; $$;
revoke all on function public.get_pm_invoice_remittance(uuid) from public, anon;
grant execute on function public.get_pm_invoice_remittance(uuid) to authenticated;

-- A provider on the platform hears that its invoices were paid, with the transfer reference. Invoices
-- received through intake belong to outside providers (no managers here to notify) and are skipped.
create or replace function public.tg_pm_batch_paid_notify()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare t record; v_firm text;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    select coalesce(b.trading_name, b.legal_name) into v_firm from public.business_entities b where b.id = new.entity_id;
    for t in
      select i.tenant_id, count(*) as n, sum(bi.amount) as amt,
             string_agg(coalesce(i.invoice_number, 'invoice'), ', ' order by i.invoice_number) as nums
        from public.pm_payment_batch_items bi
        join public.invoices i on i.id = bi.invoice_id
       where bi.batch_id = new.id and not bi.cancelled and i.source_type is distinct from 'pm_intake'
       group by i.tenant_id
    loop
      perform public._notify_tenant_managers(t.tenant_id, 'Plan manager paid your invoices',
        coalesce(v_firm, 'The plan manager') || ' paid ' || t.n || ' invoice' || case when t.n = 1 then '' else 's' end
        || ' (' || left(t.nums, 300) || ') totalling ' || public._pm_money(t.amt)
        || ' — transfer reference ' || coalesce(new.payment_reference, '—') || '.', 'success', '/finance');
    end loop;
  end if;
  return new;
end; $$;
revoke all on function public.tg_pm_batch_paid_notify() from public, anon, authenticated;
drop trigger if exists pm_batch_paid_notify on public.pm_payment_batches;
create trigger pm_batch_paid_notify after update of status on public.pm_payment_batches
  for each row execute function public.tg_pm_batch_paid_notify();

-- ═══ 9. coordinator sign-off on the shifts behind an invoice ══════════════════════════════════════
-- README: the support coordinator "marks services payable → routes by funding type (plan-managed → PM)".
-- For an invoice built from platform shifts, the plan manager sees how many of those shifts the
-- participant's coordinator has released (sc_shift_reviews) before approving. Informational: payment is
-- the plan manager's decision; an invoice with no shifts (received from an outside provider) or a
-- participant with no coordinator on the platform returns no row.
create or replace function public.get_pm_invoice_coordinator_release(_entity_id uuid)
returns table(invoice_id uuid, shifts integer, released integer, last_released_at timestamptz)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  with inv as (
    select r.invoice_id, r.participant_id
      from public.pm_invoice_reviews r
     where r.entity_id = _entity_id and r.decision in ('pending', 'queried')
       and auth.uid() is not null and public._pm_is_member(_entity_id, auth.uid())
       and exists (select 1 from public.participant_engagements pe where pe.participant_id = r.participant_id
                    and pe.service_kind = 'sc' and pe.status = 'active')
  ), sh as (
    select inv.invoice_id, i.source_id as shift_id from inv join public.invoices i on i.id = inv.invoice_id where i.source_type = 'client_shift'
    union
    select inv.invoice_id, li.shift_id from inv join public.invoice_line_items li on li.invoice_id = inv.invoice_id where li.shift_id is not null
    union
    select inv.invoice_id, l.shift_id from inv join public.invoice_shift_links l on l.invoice_id = inv.invoice_id where l.released_at is null
  )
  select sh.invoice_id, count(*)::integer, count(rv.shift_id)::integer, max(rv.reviewed_at)
    from sh left join public.sc_shift_reviews rv on rv.shift_id = sh.shift_id
   where sh.shift_id is not null
   group by sh.invoice_id;
$$;
revoke all on function public.get_pm_invoice_coordinator_release(uuid) from public, anon;
grant execute on function public.get_pm_invoice_coordinator_release(uuid) to authenticated;

select public._attach_auditor_write_block();
