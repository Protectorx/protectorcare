-- Plan management, part 1 of 3: INVOICE INTAKE.
--
-- The PM review queue (pm_invoice_reviews / get_pm_invoice_queue / record_pm_invoice_decision)
-- has worked since 20260804101000 — but it has had nothing to review. `ensure_pm_invoice_review`
-- is reachable from exactly one caller (onClientShiftCompleted) and its body hard-requires
-- `invoices.source_type = 'client_shift'`, so:
--   * a third-party provider invoice sent TO the plan manager cannot exist at all — there was no
--     way to get one into the system;
--   * an invoice keyed in by hand is stamped source_type='manual' and returns NULL at the
--     client_shifts join, so it silently never enters the queue.
--
-- Receiving, checking and paying other providers' invoices IS plan management. This migration
-- adds the receiving half: a staging table for an inbound invoice document, and a generalised
-- review-enrolment that no longer assumes the invoice came from one of our own shifts.

-- ---------------------------------------------------------------------------
-- Staging table for a received provider invoice
-- ---------------------------------------------------------------------------
create table if not exists public.pm_invoice_intake (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  entity_id uuid not null references public.business_entities(id) on delete cascade,
  participant_id uuid references public.clients(id) on delete set null,

  -- received | extracting | extracted | needs_info | converted | rejected
  status text not null default 'received',
  -- upload (a person attached a file) | email (an inbox forwarded one) | manual (keyed, no document)
  source text not null default 'upload',

  file_bucket text,
  file_path text,
  file_mime text,
  file_size_bytes integer,
  sender_email text,

  -- pending | ok | unavailable | failed. `unavailable` means no vision model is configured —
  -- distinct from `failed`, so an operator can tell "not set up" from "it tried and broke".
  extraction_status text not null default 'pending',
  extraction jsonb,
  extraction_error text,

  provider_name text,
  provider_abn text,
  matched_provider_id uuid references ndis.providers(id) on delete set null,
  invoice_number text,
  invoice_date date,
  due_date date,
  subtotal numeric(12,2),
  tax_amount numeric(12,2),
  total numeric(12,2),
  support_item_number text,
  notes text,

  invoice_id uuid references public.invoices(id) on delete set null,
  rejected_reason text,

  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint pm_invoice_intake_status_chk
    check (status in ('received','extracting','extracted','needs_info','converted','rejected')),
  constraint pm_invoice_intake_source_chk
    check (source in ('upload','email','manual')),
  constraint pm_invoice_intake_extraction_status_chk
    check (extraction_status in ('pending','ok','unavailable','failed'))
);

comment on table public.pm_invoice_intake is
  'Inbound third-party provider invoices addressed to a plan manager, staged for extraction and operator confirmation before becoming a real invoices row. Nothing here has touched a participant budget yet.';

create index if not exists pm_invoice_intake_entity_status_idx
  on public.pm_invoice_intake (entity_id, status, created_at desc);
create index if not exists pm_invoice_intake_participant_idx
  on public.pm_invoice_intake (participant_id) where participant_id is not null;

-- Duplicate-invoice control. Paying the same provider invoice twice is the single most common
-- and most expensive plan-management error, and providers do re-send. Same entity + same ABN +
-- same invoice number is a duplicate; a rejected intake does not block a corrected resubmission.
create unique index if not exists pm_invoice_intake_dedupe_idx
  on public.pm_invoice_intake (entity_id, lower(provider_abn), lower(invoice_number))
  where provider_abn is not null and invoice_number is not null and status <> 'rejected';

alter table public.pm_invoice_intake enable row level security;

-- Readable/writable by admins of the receiving entity, or by platform-tenant staff.
-- Mirrors the access shape already used by get_pm_invoice_queue so the two stay consistent.
drop policy if exists pm_invoice_intake_entity_admin_all on public.pm_invoice_intake;
create policy pm_invoice_intake_entity_admin_all
on public.pm_invoice_intake
for all
to authenticated
using (
  exists (
    select 1 from public.business_entity_members m
    where m.entity_id = pm_invoice_intake.entity_id
      and m.user_id = auth.uid() and m.active and m.role in ('owner','admin')
  )
  or (
    public.get_user_tenant_id(auth.uid()) = pm_invoice_intake.tenant_id
    and (public.has_role(auth.uid(),'manager'::app_role)
         or public.has_role(auth.uid(),'company_admin'::app_role)
         or public.has_role(auth.uid(),'platform_admin'::app_role))
  )
)
with check (
  exists (
    select 1 from public.business_entity_members m
    where m.entity_id = pm_invoice_intake.entity_id
      and m.user_id = auth.uid() and m.active and m.role in ('owner','admin')
  )
  or (
    public.get_user_tenant_id(auth.uid()) = pm_invoice_intake.tenant_id
    and (public.has_role(auth.uid(),'manager'::app_role)
         or public.has_role(auth.uid(),'company_admin'::app_role)
         or public.has_role(auth.uid(),'platform_admin'::app_role))
  )
);

-- The auditor read-only block that 20260804100000 sweeps for.
drop policy if exists pm_invoice_intake_no_auditor_write on public.pm_invoice_intake;
create policy pm_invoice_intake_no_auditor_write
on public.pm_invoice_intake
as restrictive
for all
to authenticated
using (not public.has_role(auth.uid(), 'auditor'::app_role))
with check (not public.has_role(auth.uid(), 'auditor'::app_role));

create or replace trigger pm_invoice_intake_set_updated_at
  before update on public.pm_invoice_intake
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Storage for the invoice document
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('pm-invoices', 'pm-invoices', false)
on conflict (id) do nothing;

-- Path convention: {entity_id}/{intake_id}/{filename}
drop policy if exists pm_invoices_entity_write on storage.objects;
create policy pm_invoices_entity_write
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'pm-invoices'
  and exists (
    select 1 from public.business_entity_members m
    where m.user_id = auth.uid() and m.active and m.role in ('owner','admin')
      and m.entity_id::text = (storage.foldername(storage.objects.name))[1]
  )
);

-- Read gate. This is DELIBERATELY weaker than the intake-uploads quarantine
-- (20260805100000) and the difference is the threat model, not an oversight:
--   intake-uploads holds files submitted by anonymous external parties and read by our staff,
--   so an unscanned object must fail closed.
--   pm-invoices holds a file an authenticated business user attached from their own machine and
--   is read back by that same business. Failing closed on 'no verdict yet' would make the feature
--   unusable the entire time AV_PROVIDER is unset (every file parks at 'error'), which is a
--   quarantine nobody can operate and would be worked around rather than respected.
-- A confirmed 'infected' verdict blocks everyone, always. Email-sourced files — genuinely
-- untrusted senders — must be clean, matching the intake-uploads rule.
drop policy if exists pm_invoices_entity_read on storage.objects;
create policy pm_invoices_entity_read
on storage.objects
for select
to authenticated
using (
  bucket_id = 'pm-invoices'
  and exists (
    select 1 from public.business_entity_members m
    where m.user_id = auth.uid() and m.active and m.role in ('owner','admin')
      and m.entity_id::text = (storage.foldername(storage.objects.name))[1]
  )
  and not exists (
    select 1 from public.upload_scans us
    where us.bucket = 'pm-invoices' and us.path = storage.objects.name
      and us.scan_status = 'infected'
  )
  and not exists (
    select 1 from public.pm_invoice_intake pi
    where pi.file_bucket = 'pm-invoices' and pi.file_path = storage.objects.name
      and pi.source = 'email'
      and not exists (
        select 1 from public.upload_scans us2
        where us2.bucket = 'pm-invoices' and us2.path = storage.objects.name
          and us2.scan_status = 'clean'
      )
  )
);

comment on policy pm_invoices_entity_read on storage.objects is
  'Entity admins read their own uploaded provider invoices. Confirmed-infected always blocked; email-sourced files additionally require a clean verdict because the sender is untrusted. Uploads are not fail-closed on a missing verdict — see the migration comment for why.';

-- ---------------------------------------------------------------------------
-- Generalised review enrolment
-- ---------------------------------------------------------------------------
-- Resolve the participant an invoice is FOR, whatever produced it.
create or replace function public.resolve_invoice_participant(_invoice_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    -- one of our own completed shifts
    (select cs.client_id from public.invoices i
       join public.client_shifts cs on cs.id = i.source_id
      where i.id = _invoice_id and i.source_type = 'client_shift'),
    -- a third-party invoice received through intake
    (select pi.participant_id from public.pm_invoice_intake pi where pi.invoice_id = _invoice_id),
    -- keyed by hand against a participant contact
    (select c.id from public.invoices i
       join public.clients c on c.id = i.contact_id
      where i.id = _invoice_id and c.deleted_at is null)
  );
$$;

comment on function public.resolve_invoice_participant(uuid) is
  'The participant an invoice relates to, resolved from a shift, a PM intake record, or the invoice contact. Used to enrol invoices in PM review regardless of how they were created.';

-- Provider resolution gains the same treatment: an intake row already knows the provider.
create or replace function public.resolve_invoice_provider(_invoice_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    (select e.provider_id
       from public.invoices i
       join public.client_shifts cs on cs.id = i.source_id
       join public.employees e on e.id = cs.employee_id
      where i.id = _invoice_id and i.source_type = 'client_shift'),
    (select pi.matched_provider_id from public.pm_invoice_intake pi where pi.invoice_id = _invoice_id)
  );
$$;

create or replace function public.ensure_pm_invoice_review(_invoice_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_tenant uuid; v_participant uuid; v_entity uuid; v_provider uuid;
  v_affiliated boolean; v_id uuid;
begin
  select id into v_id from public.pm_invoice_reviews where invoice_id = _invoice_id;
  if v_id is not null then return v_id; end if;

  select i.tenant_id into v_tenant from public.invoices i where i.id = _invoice_id;
  if v_tenant is null then return null; end if;

  v_participant := public.resolve_invoice_participant(_invoice_id);
  if v_participant is null then return null; end if;

  -- Only plan-managed participants have a review step; agency- and self-managed do not.
  select pe.entity_id into v_entity
  from public.participant_engagements pe
  where pe.participant_id = v_participant and pe.service_kind = 'pm' and pe.status = 'active'
  limit 1;
  if v_entity is null then return null; end if;

  v_provider := public.resolve_invoice_provider(_invoice_id);
  v_affiliated := coalesce(public.is_provider_affiliated(v_provider), false);

  insert into public.pm_invoice_reviews
    (tenant_id, invoice_id, participant_id, entity_id, provider_id, provider_affiliated)
  values (v_tenant, _invoice_id, v_participant, v_entity, v_provider, v_affiliated)
  on conflict (invoice_id) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from public.pm_invoice_reviews where invoice_id = _invoice_id;
  end if;
  return v_id;
end; $$;

comment on function public.ensure_pm_invoice_review(uuid) is
  'Enrol an invoice in plan-manager review if its participant is plan-managed. Source-agnostic: works for our own shift invoices, invoices received from third-party providers via pm_invoice_intake, and invoices keyed by hand against a participant.';

-- ---------------------------------------------------------------------------
-- Intake operations
-- ---------------------------------------------------------------------------
create or replace function public.create_pm_invoice_intake(
  _entity_id uuid,
  _source text default 'upload',
  _file_path text default null,
  _file_mime text default null,
  _file_size_bytes integer default null,
  _participant_id uuid default null,
  _sender_email text default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_tenant uuid; v_id uuid;
begin
  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity'
      using errcode = '42501';
  end if;

  select tenant_id into v_tenant from public.business_entities where id = _entity_id;

  insert into public.pm_invoice_intake
    (tenant_id, entity_id, participant_id, source, file_bucket, file_path,
     file_mime, file_size_bytes, sender_email, created_by)
  values
    (v_tenant, _entity_id, _participant_id, coalesce(_source,'upload'),
     case when _file_path is null then null else 'pm-invoices' end, _file_path,
     _file_mime, _file_size_bytes, _sender_email, auth.uid())
  returning id into v_id;

  -- Record the object as awaiting a verdict so a configured scanner picks it up and the
  -- storage read policy has a row to consult.
  if _file_path is not null then
    insert into public.upload_scans (bucket, path, tenant_id, declared_type, size_bytes, scan_status)
    values ('pm-invoices', _file_path, v_tenant, _file_mime, _file_size_bytes, 'pending')
    on conflict do nothing;
  end if;

  return v_id;
end; $$;

comment on function public.create_pm_invoice_intake(uuid,text,text,text,integer,uuid,text) is
  'Register a received provider invoice for a plan manager. Creates the staging row and an upload_scans entry for the attached document.';

-- Save what a model read off the document. Never trusted as final: the operator confirms.
create or replace function public.save_pm_intake_extraction(
  _intake_id uuid,
  _status text,
  _extraction jsonb default null,
  _error text default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_entity uuid;
begin
  select entity_id into v_entity from public.pm_invoice_intake where id = _intake_id;
  if v_entity is null then raise exception 'Intake record not found'; end if;
  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_entity and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;
  if _status not in ('pending','ok','unavailable','failed') then
    raise exception 'Invalid extraction status %', _status;
  end if;

  update public.pm_invoice_intake set
    extraction_status = _status,
    extraction = coalesce(_extraction, extraction),
    extraction_error = _error,
    -- Only advance the workflow on a successful read; a failure leaves it for manual keying.
    status = case when _status = 'ok' and status = 'received' then 'extracted' else status end,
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
end; $$;

-- Operator confirms the details and turns the staged document into a real invoice, which then
-- enters the existing review queue through the generalised enrolment above.
create or replace function public.convert_pm_intake_to_invoice(
  _intake_id uuid,
  _participant_id uuid,
  _provider_name text,
  _provider_abn text,
  _invoice_number text,
  _invoice_date date,
  _total numeric,
  _tax_amount numeric default 0,
  _support_item_number text default null,
  _due_date date default null,
  _matched_provider_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_intake public.pm_invoice_intake;
  v_invoice_id uuid; v_review_id uuid; v_subtotal numeric;
begin
  select * into v_intake from public.pm_invoice_intake where id = _intake_id for update;
  if v_intake.id is null then raise exception 'Intake record not found'; end if;

  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_intake.entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;

  if v_intake.status = 'converted' then
    raise exception 'This invoice has already been entered (invoice %)',
      coalesce(v_intake.invoice_id::text, 'unknown');
  end if;
  if v_intake.status = 'rejected' then
    raise exception 'This intake was rejected and cannot be converted';
  end if;

  -- The plan manager may only enter invoices for participants who have actually engaged them.
  if not exists (
    select 1 from public.participant_engagements pe
    where pe.participant_id = _participant_id and pe.entity_id = v_intake.entity_id
      and pe.service_kind = 'pm' and pe.status = 'active'
  ) then
    raise exception 'This participant has not engaged you as their plan manager'
      using errcode = '42501';
  end if;

  if coalesce(_total, 0) <= 0 then
    raise exception 'Invoice total must be greater than zero';
  end if;

  -- Second duplicate gate, on the real invoice table this time. The unique index on the intake
  -- catches a re-upload; this catches the same invoice arriving by a different route.
  if exists (
    select 1 from public.invoices i
    join public.pm_invoice_intake pi on pi.invoice_id = i.id
    where pi.entity_id = v_intake.entity_id
      and lower(pi.invoice_number) = lower(_invoice_number)
      and lower(coalesce(pi.provider_abn,'')) = lower(coalesce(_provider_abn,''))
      and i.deleted_at is null
  ) then
    raise exception 'Invoice % from ABN % has already been entered', _invoice_number, _provider_abn;
  end if;

  v_subtotal := round(coalesce(_total,0) - coalesce(_tax_amount,0), 2);

  insert into public.invoices
    (tenant_id, invoice_number, status, subtotal, tax_amount, total,
     issued_date, due_date, contact_id, invoice_type, source_type, source_id,
     funding_source, reference, notes, created_by)
  values
    (v_intake.tenant_id,
     _invoice_number,
     'draft'::invoice_status,
     v_subtotal,
     coalesce(_tax_amount, 0),
     _total,
     coalesce(_invoice_date, current_date),
     _due_date,
     _participant_id,
     'payable',
     'pm_intake',
     _intake_id,
     'ndis',
     nullif(_provider_name, ''),
     'Received from ' || coalesce(nullif(_provider_name,''), 'provider')
       || case when _provider_abn is null or _provider_abn = '' then '' else ' (ABN ' || _provider_abn || ')' end,
     auth.uid())
  returning id into v_invoice_id;

  if _support_item_number is not null and _support_item_number <> '' then
    insert into public.invoice_line_items
      (invoice_id, tenant_id, description, quantity, unit_price, tax_rate,
       service_date, support_item_number, sort_order)
    values
      (v_invoice_id, v_intake.tenant_id,
       coalesce(nullif(_provider_name,''), 'Provider service'),
       1, v_subtotal, case when coalesce(_tax_amount,0) > 0 then 10 else 0 end,
       _invoice_date, _support_item_number, 0);
  end if;

  update public.pm_invoice_intake set
    status = 'converted',
    invoice_id = v_invoice_id,
    participant_id = _participant_id,
    provider_name = _provider_name,
    provider_abn = _provider_abn,
    matched_provider_id = coalesce(_matched_provider_id, matched_provider_id),
    invoice_number = _invoice_number,
    invoice_date = _invoice_date,
    due_date = _due_date,
    tax_amount = _tax_amount,
    total = _total,
    support_item_number = _support_item_number
  where id = _intake_id;

  v_review_id := public.ensure_pm_invoice_review(v_invoice_id);

  return jsonb_build_object(
    'invoice_id', v_invoice_id,
    'review_id', v_review_id,
    -- Surfaced so the UI never implies an invoice is queued when it is not.
    'queued_for_review', v_review_id is not null
  );
end; $$;

comment on function public.convert_pm_intake_to_invoice is
  'Confirm a staged provider invoice and create the payable invoice, then enrol it in PM review. Duplicate-guarded on (entity, provider ABN, invoice number) and gated on an active pm engagement.';

create or replace function public.reject_pm_invoice_intake(_intake_id uuid, _reason text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_entity uuid; v_status text;
begin
  select entity_id, status into v_entity, v_status
  from public.pm_invoice_intake where id = _intake_id;
  if v_entity is null then raise exception 'Intake record not found'; end if;
  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_entity and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;
  if v_status = 'converted' then
    raise exception 'Cannot reject an invoice that has already been entered';
  end if;
  if coalesce(trim(_reason), '') = '' then
    raise exception 'A reason is required to reject an invoice';
  end if;

  update public.pm_invoice_intake
  set status = 'rejected', rejected_reason = _reason
  where id = _intake_id;
end; $$;

create or replace function public.get_pm_intake_queue(_entity_id uuid default null)
returns table (
  id uuid, status text, source text, created_at timestamptz,
  file_path text, file_mime text,
  extraction_status text, extraction_error text,
  provider_name text, provider_abn text,
  invoice_number text, invoice_date date, due_date date,
  total numeric, tax_amount numeric, support_item_number text,
  participant_id uuid, participant_name text,
  matched_provider_id uuid, invoice_id uuid, rejected_reason text,
  scan_status text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select pi.id, pi.status, pi.source, pi.created_at,
         pi.file_path, pi.file_mime,
         pi.extraction_status, pi.extraction_error,
         pi.provider_name, pi.provider_abn,
         pi.invoice_number, pi.invoice_date, pi.due_date,
         pi.total, pi.tax_amount, pi.support_item_number,
         pi.participant_id, c.name,
         pi.matched_provider_id, pi.invoice_id, pi.rejected_reason,
         us.scan_status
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
  'Received provider invoices awaiting a plan manager, newest unresolved first. Includes the AV verdict so the UI can say why a document will not open.';

revoke all on function public.create_pm_invoice_intake(uuid,text,text,text,integer,uuid,text) from public, anon;
revoke all on function public.save_pm_intake_extraction(uuid,text,jsonb,text) from public, anon;
revoke all on function public.convert_pm_intake_to_invoice(uuid,uuid,text,text,text,date,numeric,numeric,text,date,uuid) from public, anon;
revoke all on function public.reject_pm_invoice_intake(uuid,text) from public, anon;
revoke all on function public.get_pm_intake_queue(uuid) from public, anon;
revoke all on function public.resolve_invoice_participant(uuid) from public, anon;

grant execute on function public.create_pm_invoice_intake(uuid,text,text,text,integer,uuid,text) to authenticated;
grant execute on function public.save_pm_intake_extraction(uuid,text,jsonb,text) to authenticated;
grant execute on function public.convert_pm_intake_to_invoice(uuid,uuid,text,text,text,date,numeric,numeric,text,date,uuid) to authenticated;
grant execute on function public.reject_pm_invoice_intake(uuid,text) to authenticated;
grant execute on function public.get_pm_intake_queue(uuid) to authenticated;
grant execute on function public.resolve_invoice_participant(uuid) to authenticated;
