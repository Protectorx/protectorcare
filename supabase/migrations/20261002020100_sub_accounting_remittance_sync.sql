-- G6 — Subcontractor accounting sync: remittances and the 18% retention.
--
-- Before: accounting-sync pushed a subcontractor's invoices to PRTCAS (as sales invoices, customer
-- PRTCAS) but never what happened next. When PRTCAS paid, the invoice stayed open in the
-- subcontractor's books and the page told them to "record it from your bank feed".
--
-- Now, for each PAID remittance (one provider_remittances row per visit, entry_kind 'original')
-- whose invoice is already in the same accounting system:
--   * the amount PRTCAS paid (remittance_amount) posts as a PAYMENT against that invoice into the
--     bank account the subcontractor mapped, and
--   * the retention PRTCAS kept (platform_fee_amount, the flat 18%) posts as a credit applied to the
--     same invoice, coded to the fee/expense account the subcontractor mapped,
-- so the invoice closes at its full value and the books show the fee as an expense.
--
-- Idempotency: one row per (remittance, provider) in subcontractor_remittance_syncs carries a stable
-- idempotency key (sent to Xero as Idempotency-Key, to QuickBooks as requestid, to MYOB as the
-- payment memo it is looked up by) and the external ids of each half once posted, so a retry never
-- posts the payment or the fee twice. Nothing posts until both accounts are mapped — the item shows
-- 'needs_mapping' rather than guessing an account. A remittance that was later adjusted (a reversal
-- or rebill exists for the visit) is not posted automatically: it shows 'needs_manual'.

-- ───────────────────────────── 1. account mapping (per tenant + provider) ─────────────────────────────
create table if not exists public.accounting_account_mappings (
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  provider          text not null check (provider in ('xero', 'quickbooks', 'myob')),
  bank_account      text check (bank_account is null or length(btrim(bank_account)) between 1 and 80),
  retention_account text check (retention_account is null or length(btrim(retention_account)) between 1 and 80),
  updated_by        uuid,
  updated_at        timestamptz not null default now(),
  primary key (tenant_id, provider)
);
alter table public.accounting_account_mappings enable row level security;
revoke all on public.accounting_account_mappings from anon;
revoke insert, update, delete on public.accounting_account_mappings from authenticated;
grant select on public.accounting_account_mappings to authenticated;
drop policy if exists aam_read on public.accounting_account_mappings;
create policy aam_read on public.accounting_account_mappings for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)));

create or replace function public.set_accounting_account_mapping(_provider text, _bank_account text, _retention_account text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_tenant is null or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if _provider not in ('xero', 'quickbooks', 'myob') then raise exception 'unknown_provider'; end if;
  if length(btrim(coalesce(_bank_account, ''))) > 80 or length(btrim(coalesce(_retention_account, ''))) > 80 then
    raise exception 'account_too_long';
  end if;
  insert into public.accounting_account_mappings (tenant_id, provider, bank_account, retention_account, updated_by, updated_at)
  values (v_tenant, _provider, nullif(btrim(_bank_account), ''), nullif(btrim(_retention_account), ''), v_uid, now())
  on conflict (tenant_id, provider) do update
    set bank_account = excluded.bank_account, retention_account = excluded.retention_account,
        updated_by = excluded.updated_by, updated_at = now();
  -- A mapping change lets items that were waiting for it try again on the next sync.
  update public.subcontractor_remittance_syncs s set status = 'pending', last_error = null, updated_at = now()
   where s.tenant_id = v_tenant and s.provider = _provider and s.status = 'needs_mapping';
end; $$;

-- ───────────────────────────── 2. per-remittance sync status ─────────────────────────────
create table if not exists public.subcontractor_remittance_syncs (
  id                     uuid primary key default gen_random_uuid(),
  tenant_id              uuid not null references public.tenants(id) on delete cascade,   -- the subcontractor's tenant
  remittance_id          uuid not null references public.provider_remittances(id) on delete cascade,
  provider               text not null check (provider in ('xero', 'quickbooks', 'myob')),
  idempotency_key        text not null,
  status                 text not null default 'pending'
                           check (status in ('pending', 'posted', 'failed', 'needs_mapping', 'needs_manual')),
  payment_external_id    text,
  retention_external_id  text,
  retention_applied      boolean not null default false,
  attempts               integer not null default 0,
  last_error             text,
  last_attempt_at        timestamptz,
  posted_at              timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint srs_one_per_provider unique (remittance_id, provider),
  constraint srs_key_uq unique (idempotency_key)
);
create index if not exists srs_tenant_idx on public.subcontractor_remittance_syncs (tenant_id, provider, status);
alter table public.subcontractor_remittance_syncs enable row level security;
revoke all on public.subcontractor_remittance_syncs from anon;
revoke insert, update, delete on public.subcontractor_remittance_syncs from authenticated;
grant select on public.subcontractor_remittance_syncs to authenticated;
drop policy if exists srs_read on public.subcontractor_remittance_syncs;
create policy srs_read on public.subcontractor_remittance_syncs for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)));

-- Invoice-level push failures are recorded too, so the page can say why an invoice did not post.
alter table public.subcontractor_invoices
  add column if not exists sync_error text,
  add column if not exists sync_attempted_at timestamptz;

select public._attach_auditor_write_block();

create or replace function public._sub_remittance_key(_remittance_id uuid, _provider text)
returns text language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select 'prtcas-rem-' || replace(_remittance_id::text, '-', '') || '-' || _provider;
$$;

-- ───────────────────────────── 3. service-role queue + recorder (accounting-sync) ─────────────────────────────
create or replace function public.accounting_subcontractor_remittances_to_post(_tenant_id uuid, _provider text, _limit integer default 25)
returns table(remittance_id uuid, idempotency_key text, invoice_number text, invoice_external_id text, contact_name text,
              paid_on date, gross_amount numeric, paid_amount numeric, retention_amount numeric,
              payment_external_id text, retention_external_id text, retention_applied boolean, adjusted boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  return query
  select pr.id, public._sub_remittance_key(pr.id, _provider), si.invoice_number, si.external_id, ut.name,
         coalesce(pr.paid_at, pr.updated_at)::date, pr.gross_amount, pr.remittance_amount, pr.platform_fee_amount,
         s.payment_external_id, s.retention_external_id, coalesce(s.retention_applied, false),
         exists (select 1 from public.provider_remittances x
                  where x.shift_id = pr.shift_id and x.entry_kind <> 'original')
    from public.subcontractor_shift_claims c
    join public.subcontractor_invoices si on si.id = c.sub_invoice_id
    join public.tenants ut on ut.id = si.tenant_id
    join public.provider_remittances pr on pr.id = c.remittance_id
    left join public.subcontractor_remittance_syncs s on s.remittance_id = pr.id and s.provider = _provider
   where si.subcontractor_tenant_id = _tenant_id
     and si.external_id is not null and si.external_provider = _provider
     and pr.status = 'paid' and pr.entry_kind = 'original'
     and coalesce(s.status, 'pending') in ('pending', 'failed', 'needs_mapping')
   order by coalesce(pr.paid_at, pr.updated_at), pr.id
   limit greatest(1, least(coalesce(_limit, 25), 100));
end; $$;
revoke all on function public.accounting_subcontractor_remittances_to_post(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.accounting_subcontractor_remittances_to_post(uuid, text, integer) to service_role;

-- Record the outcome of one attempt. External ids are only ever ADDED (a later failure never wipes
-- the id of a half that already posted), and a posted item never goes back.
create or replace function public.record_subcontractor_remittance_sync(
  _tenant_id uuid, _remittance_id uuid, _provider text, _status text,
  _payment_external_id text default null, _retention_external_id text default null,
  _retention_applied boolean default null, _error text default null)
returns text language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_status text;
begin
  if _status not in ('pending', 'posted', 'failed', 'needs_mapping', 'needs_manual') then raise exception 'invalid_status'; end if;
  -- the remittance must belong to this subcontractor tenant
  if not exists (select 1 from public.subcontractor_shift_claims c
                   join public.subcontractor_invoices si on si.id = c.sub_invoice_id
                  where c.remittance_id = _remittance_id and si.subcontractor_tenant_id = _tenant_id) then
    raise exception 'not_found';
  end if;
  if _status = 'posted' and _payment_external_id is null
     and not exists (select 1 from public.subcontractor_remittance_syncs s
                      where s.remittance_id = _remittance_id and s.provider = _provider and s.payment_external_id is not null) then
    raise exception 'posted_without_payment';
  end if;
  insert into public.subcontractor_remittance_syncs as s
         (tenant_id, remittance_id, provider, idempotency_key, status, payment_external_id, retention_external_id,
          retention_applied, attempts, last_error, last_attempt_at, posted_at)
  values (_tenant_id, _remittance_id, _provider, public._sub_remittance_key(_remittance_id, _provider), _status,
          _payment_external_id, _retention_external_id, coalesce(_retention_applied, false),
          case when _status in ('posted', 'failed') then 1 else 0 end,
          left(_error, 500), now(), case when _status = 'posted' then now() end)
  on conflict (remittance_id, provider) do update
    set status = case when s.status = 'posted' then 'posted' else excluded.status end,
        payment_external_id = coalesce(s.payment_external_id, excluded.payment_external_id),
        retention_external_id = coalesce(s.retention_external_id, excluded.retention_external_id),
        retention_applied = s.retention_applied or excluded.retention_applied,
        attempts = s.attempts + case when excluded.status in ('posted', 'failed') then 1 else 0 end,
        last_error = case when excluded.status = 'posted' then null else left(_error, 500) end,
        last_attempt_at = now(),
        posted_at = coalesce(s.posted_at, excluded.posted_at),
        updated_at = now()
  returning s.status into v_status;
  return v_status;
end; $$;
revoke all on function public.record_subcontractor_remittance_sync(uuid, uuid, text, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.record_subcontractor_remittance_sync(uuid, uuid, text, text, text, text, boolean, text) to service_role;

create or replace function public.record_subcontractor_invoice_sync_error(_invoice_id uuid, _error text)
returns void language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  update public.subcontractor_invoices set sync_error = left(_error, 500), sync_attempted_at = now(), updated_at = now()
   where id = _invoice_id and external_id is null;
$$;
revoke all on function public.record_subcontractor_invoice_sync_error(uuid, text) from public, anon, authenticated;
grant execute on function public.record_subcontractor_invoice_sync_error(uuid, text) to service_role;

create or replace function public.mark_subcontractor_invoice_synced(_invoice_id uuid, _external_id text, _provider text)
returns void language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  update public.subcontractor_invoices si set external_id = _external_id, external_provider = _provider,
         sync_error = null, sync_attempted_at = now(), updated_at = now()
   where si.id = _invoice_id and si.external_id is null;
$$;
revoke all on function public.mark_subcontractor_invoice_synced(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_subcontractor_invoice_synced(uuid, text, text) to service_role;

-- Invoice lines: a per-hour rate that does not divide the priced amount exactly (e.g. $100 over 3h)
-- used to post as 3 × $33.33 = $99.99, so the payment + retention ($100) would overpay the invoice.
-- Such a line now posts as 1 × the exact amount, with the hours in its description.
create or replace function public.accounting_subcontractor_invoices_to_push(_tenant_id uuid, _limit integer default 25)
returns table(id uuid, invoice_number text, contact_name text, issued_date date, due_date date, lines jsonb)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  return query
  select si.id, si.invoice_number, ut.name, si.submitted_at::date, (si.submitted_at::date + 14),
         jsonb_agg(
           case when round(pr.gross_amount / coalesce(nullif(c.hours, 0), 1), 2) * coalesce(nullif(c.hours, 0), 1) = pr.gross_amount
                then jsonb_build_object(
                  'description', format('%s · %s · %s', coalesce(c.service_type, 'Service'), coalesce(mc.name, 'Client'), to_char(c.shift_date, 'DD Mon YYYY')),
                  'quantity', coalesce(nullif(c.hours, 0), 1),
                  'unit_price', round(pr.gross_amount / coalesce(nullif(c.hours, 0), 1), 2),
                  'gst_treatment', null)
                else jsonb_build_object(
                  'description', format('%s · %s · %s · %s h', coalesce(c.service_type, 'Service'), coalesce(mc.name, 'Client'), to_char(c.shift_date, 'DD Mon YYYY'), c.hours),
                  'quantity', 1,
                  'unit_price', pr.gross_amount,
                  'gst_treatment', null)
           end order by c.shift_date, c.created_at)
    from public.subcontractor_invoices si
    join public.tenants ut on ut.id = si.tenant_id
    join public.subcontractor_shift_claims c on c.sub_invoice_id = si.id and c.status = 'authorized'
    join public.provider_remittances pr on pr.id = c.remittance_id
    left join public.clients mc on mc.id = c.mirror_client_id
   where si.subcontractor_tenant_id = _tenant_id and si.status = 'submitted' and si.external_id is null
     and not exists (select 1 from public.subcontractor_shift_claims x where x.sub_invoice_id = si.id and x.status = 'pending_review')
   group by si.id, si.invoice_number, ut.name, si.submitted_at
   order by si.submitted_at
   limit greatest(1, least(coalesce(_limit, 25), 100));
end; $$;
revoke all on function public.accounting_subcontractor_invoices_to_push(uuid, integer) from public, anon, authenticated;
grant execute on function public.accounting_subcontractor_invoices_to_push(uuid, integer) to service_role;

-- ───────────────────────────── 4. what the subcontractor's page reads ─────────────────────────────
-- One row per invoice to PRTCAS and per paid remittance, with where it stands in THIS provider.
create or replace function public.get_my_accounting_sync_items(_provider text)
returns table(kind text, item_id uuid, reference text, item_date date, amount numeric, retention numeric,
              status text, detail text, external_id text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  with inv as (
    select si.id, si.invoice_number, si.submitted_at, si.external_id, si.external_provider, si.sync_error,
           count(c.id) filter (where c.status = 'pending_review') as in_review,
           count(c.id) filter (where c.status = 'authorized') as authorised,
           sum(pr.gross_amount) filter (where c.status = 'authorized') as gross
      from public.subcontractor_invoices si
      left join public.subcontractor_shift_claims c on c.sub_invoice_id = si.id
      left join public.provider_remittances pr on pr.id = c.remittance_id
     where si.entity_id = v_entity and si.status = 'submitted'
     group by si.id
  )
  select 'invoice'::text, inv.id, inv.invoice_number, inv.submitted_at::date, inv.gross, null::numeric,
         case when inv.external_id is not null and inv.external_provider = _provider then 'synced'
              when inv.external_id is not null then 'other_provider'
              when inv.in_review > 0 or inv.authorised = 0 then 'waiting_pricing'
              when inv.sync_error is not null then 'failed'
              else 'pending' end,
         case when inv.external_id is not null and inv.external_provider <> _provider then 'Posted to ' || inv.external_provider
              when inv.external_id is null and (inv.in_review > 0 or inv.authorised = 0) then 'Posts once PRTCAS has priced every visit on it'
              when inv.external_id is null then inv.sync_error end,
         case when inv.external_provider = _provider then inv.external_id end
    from inv
  union all
  select 'remittance'::text, pr.id, si.invoice_number, coalesce(pr.paid_at, pr.updated_at)::date, pr.remittance_amount, pr.platform_fee_amount,
         case when s.status is not null then s.status
              when si.external_id is null or si.external_provider is distinct from _provider then 'waiting_invoice'
              when exists (select 1 from public.provider_remittances x where x.shift_id = pr.shift_id and x.entry_kind <> 'original') then 'needs_manual'
              else 'pending' end,
         case when s.status = 'needs_manual' or (s.status is null and si.external_id is not null and si.external_provider = _provider
                   and exists (select 1 from public.provider_remittances x where x.shift_id = pr.shift_id and x.entry_kind <> 'original'))
                then 'This visit was adjusted after payment — record it in your books by hand'
              when s.status = 'needs_mapping' then 'Choose the bank and retention accounts to post it'
              when s.status is null and (si.external_id is null or si.external_provider is distinct from _provider) then 'Posts after its invoice ' || si.invoice_number
              else s.last_error end,
         s.payment_external_id
    from public.subcontractor_shift_claims c
    join public.subcontractor_invoices si on si.id = c.sub_invoice_id
    join public.provider_remittances pr on pr.id = c.remittance_id
    left join public.subcontractor_remittance_syncs s on s.remittance_id = pr.id and s.provider = _provider
   where si.entity_id = v_entity and pr.status = 'paid' and pr.entry_kind = 'original'
   order by 4 desc nulls last, 1, 3;
end; $$;
revoke all on function public.get_my_accounting_sync_items(text) from public, anon;
grant execute on function public.get_my_accounting_sync_items(text) to authenticated;

create or replace function public.get_my_accounting_account_mapping(_provider text)
returns table(bank_account text, retention_account text, updated_at timestamptz)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select m.bank_account, m.retention_account, m.updated_at
    from public.accounting_account_mappings m
   where m.tenant_id = public.get_user_tenant_id(auth.uid()) and m.provider = _provider
     and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role));
$$;
revoke all on function public.get_my_accounting_account_mapping(text) from public, anon;
grant execute on function public.get_my_accounting_account_mapping(text) to authenticated;
revoke all on function public.set_accounting_account_mapping(text, text, text) from public, anon;
grant execute on function public.set_accounting_account_mapping(text, text, text) to authenticated;
revoke all on function public._sub_remittance_key(uuid, text) from public, anon, authenticated;
