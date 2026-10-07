-- BR-1 space rework, step 4: claims, invoices to PRTCAS, remittance and accounting keyed by the subcontractor.
--
-- Claims: tg_stage_subcontractor_claim stages a completed space visit (PRTCAS-tenant shift in the subcontractor's
-- partition) exactly like a legacy one — same draft invoice to PRTCAS, same review, same remittance. The
-- subcontractor_tenant_id columns become optional (a space has no tenant); mirror_client_id is the PRTCAS client.
--
-- Accounting: a space connects its own Xero / QuickBooks / MYOB. Connections, OAuth states and account mappings
-- can be owned by a subcontractor entity instead of a tenant (exactly one of the two); the service-role queue and
-- recorder functions accept that owner in their _tenant_id argument (a space entity id), and the edge functions
-- resolve the caller's owner (same commit). PRTCAS's own connection is never matched by a space and vice versa.

alter table public.subcontractor_shift_claims alter column subcontractor_tenant_id drop not null;
alter table public.subcontractor_invoices alter column subcontractor_tenant_id drop not null;

create or replace function public.tg_stage_subcontractor_claim()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_mirror record; v_entity record; v_umbrella uuid; v_claim uuid; v_hours numeric; v_est numeric;
begin
  if new.client_id is null or new.status <> 'completed' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'completed' then return new; end if;

  -- BR-1 space: the visit is a PRTCAS-tenant shift in the subcontractor's partition, for the PRTCAS client itself.
  if new.subcontractor_entity_id is not null then
    select b.id as entity_id, b.provider_id into v_entity from public.business_entities b where b.id = new.subcontractor_entity_id;
    if v_entity.entity_id is null or v_entity.provider_id is null then return new; end if;
    v_hours := case when new.start_time is not null and new.end_time is not null
                    then round((extract(epoch from (new.end_time - new.start_time)) / 3600.0
                                + case when new.end_time < new.start_time then 24 else 0 end)::numeric, 2) end;
    select sce.est_revenue into v_est from public.shift_cost_estimates sce where sce.shift_id = new.id;
    if v_est is null and new.unit_price is not null and v_hours is not null then v_est := round(new.unit_price * v_hours, 2); end if;
    insert into public.subcontractor_shift_claims (
      tenant_id, participant_id, entity_id, provider_id, shift_id, subcontractor_tenant_id,
      mirror_client_id, shift_date, hours, service_type, notes, status, est_amount)
    values (new.tenant_id, new.client_id, v_entity.entity_id, v_entity.provider_id, new.id, null,
      new.client_id, new.shift_date, v_hours, coalesce(new.service_type, new.ndis_support_item_number), new.notes, 'draft', v_est)
    on conflict (shift_id) do nothing
    returning id into v_claim;
    if v_claim is not null then
      update public.subcontractor_shift_claims
         set sub_invoice_id = public._sub_draft_invoice(v_entity.entity_id, coalesce(new.shift_date, current_date))
       where id = v_claim;
    end if;
    return new;
  end if;

  select source_participant_id into v_mirror from public.clients
    where id = new.client_id and source_participant_id is not null;
  if v_mirror.source_participant_id is null then return new; end if;

  select b.id as entity_id, b.provider_id into v_entity
    from public.business_entities b where b.own_tenant_id = new.tenant_id limit 1;
  if v_entity.entity_id is null or v_entity.provider_id is null then return new; end if;

  select tenant_id into v_umbrella from public.clients where id = v_mirror.source_participant_id;
  if v_umbrella is null then return new; end if;

  v_hours := case when new.start_time is not null and new.end_time is not null
                  then round((extract(epoch from (new.end_time - new.start_time)) / 3600.0
                              + case when new.end_time < new.start_time then 24 else 0 end)::numeric, 2) end;
  select sce.est_revenue into v_est from public.shift_cost_estimates sce where sce.shift_id = new.id;
  if v_est is null and new.unit_price is not null and v_hours is not null then v_est := round(new.unit_price * v_hours, 2); end if;

  insert into public.subcontractor_shift_claims (
    tenant_id, participant_id, entity_id, provider_id, shift_id, subcontractor_tenant_id,
    mirror_client_id, shift_date, hours, service_type, notes, status, est_amount)
  values (v_umbrella, v_mirror.source_participant_id, v_entity.entity_id, v_entity.provider_id, new.id, new.tenant_id,
    new.client_id, new.shift_date, v_hours, coalesce(new.service_type, new.ndis_support_item_number), new.notes,
    'draft', v_est)
  on conflict (shift_id) do nothing
  returning id into v_claim;

  if v_claim is not null then
    update public.subcontractor_shift_claims
       set sub_invoice_id = public._sub_draft_invoice(v_entity.entity_id, coalesce(new.shift_date, current_date))
     where id = v_claim;
  end if;
  return new;
end; $$;


-- ── accounting owned by a subcontractor entity ───────────────────────────────────────────────────
alter table public.accounting_connections add column if not exists subcontractor_entity_id uuid references public.business_entities(id) on delete cascade;
alter table public.accounting_connections alter column tenant_id drop not null;
alter table public.accounting_connections drop constraint if exists accounting_connections_one_owner;
alter table public.accounting_connections add constraint accounting_connections_one_owner
  check ((tenant_id is null) <> (subcontractor_entity_id is null));
create unique index if not exists accounting_connections_entity_provider_uidx
  on public.accounting_connections (subcontractor_entity_id, provider) where subcontractor_entity_id is not null;

alter table public.accounting_oauth_states add column if not exists subcontractor_entity_id uuid;
alter table public.accounting_oauth_states alter column tenant_id drop not null;
alter table public.accounting_oauth_states drop constraint if exists accounting_oauth_states_one_owner;
alter table public.accounting_oauth_states add constraint accounting_oauth_states_one_owner
  check ((tenant_id is null) <> (subcontractor_entity_id is null));

create table if not exists public.subcontractor_account_mappings (
  entity_id         uuid not null references public.business_entities(id) on delete cascade,
  provider          text not null check (provider in ('xero', 'quickbooks', 'myob')),
  bank_account      text check (bank_account is null or length(btrim(bank_account)) between 1 and 80),
  retention_account text check (retention_account is null or length(btrim(retention_account)) between 1 and 80),
  updated_by        uuid,
  updated_at        timestamptz not null default now(),
  primary key (entity_id, provider)
);
alter table public.subcontractor_account_mappings enable row level security;
revoke all on public.subcontractor_account_mappings from anon, authenticated;   -- definer functions only
comment on table public.subcontractor_account_mappings is
  'BR-1 space: the bank and retention accounts a PRTCAS subcontractor space maps per accounting provider (a tenant uses accounting_account_mappings).';
select public._attach_auditor_write_block();

create or replace function public.accounting_connection_status()
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select coalesce(
    (select jsonb_agg(jsonb_build_object(
        'provider', c.provider, 'connected', c.status = 'connected', 'status', c.status, 'org_name', c.org_name,
        'token_expires_at', c.token_expires_at, 'last_sync_at', c.last_sync_at, 'last_sync_summary', c.last_sync_summary,
        'last_error', c.last_error, 'connected_at', c.connected_at) order by c.provider)
       from public.accounting_connections c
      where (c.tenant_id is not null and c.tenant_id = public.get_user_tenant_id(auth.uid()))
         or (c.subcontractor_entity_id is not null and c.subcontractor_entity_id = public._my_space_entity())),
    '[]'::jsonb);
$$;

create or replace function public.set_accounting_account_mapping(_provider text, _bank_account text, _retention_account text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_space uuid := public._my_space_entity();
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if _provider not in ('xero', 'quickbooks', 'myob') then raise exception 'unknown_provider'; end if;
  if length(btrim(coalesce(_bank_account, ''))) > 80 or length(btrim(coalesce(_retention_account, ''))) > 80 then
    raise exception 'account_too_long';
  end if;
  if v_space is not null and v_tenant is null then
    insert into public.subcontractor_account_mappings (entity_id, provider, bank_account, retention_account, updated_by, updated_at)
    values (v_space, _provider, nullif(btrim(_bank_account), ''), nullif(btrim(_retention_account), ''), v_uid, now())
    on conflict (entity_id, provider) do update
      set bank_account = excluded.bank_account, retention_account = excluded.retention_account, updated_by = excluded.updated_by, updated_at = now();
    update public.subcontractor_remittance_syncs s set status = 'pending', last_error = null, updated_at = now()
     where s.provider = _provider and s.status = 'needs_mapping'
       and exists (select 1 from public.subcontractor_shift_claims c join public.subcontractor_invoices si on si.id = c.sub_invoice_id
                    where c.remittance_id = s.remittance_id and si.entity_id = v_space);
    return;
  end if;
  if v_tenant is null or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  insert into public.accounting_account_mappings (tenant_id, provider, bank_account, retention_account, updated_by, updated_at)
  values (v_tenant, _provider, nullif(btrim(_bank_account), ''), nullif(btrim(_retention_account), ''), v_uid, now())
  on conflict (tenant_id, provider) do update
    set bank_account = excluded.bank_account, retention_account = excluded.retention_account,
        updated_by = excluded.updated_by, updated_at = now();
  update public.subcontractor_remittance_syncs s set status = 'pending', last_error = null, updated_at = now()
   where s.tenant_id = v_tenant and s.provider = _provider and s.status = 'needs_mapping';
end; $$;

create or replace function public.get_my_accounting_account_mapping(_provider text)
returns table(bank_account text, retention_account text, updated_at timestamptz)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select m.bank_account, m.retention_account, m.updated_at
    from public.accounting_account_mappings m
   where m.tenant_id = public.get_user_tenant_id(auth.uid()) and m.provider = _provider
     and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role))
  union all
  select sm.bank_account, sm.retention_account, sm.updated_at
    from public.subcontractor_account_mappings sm
   where sm.entity_id = public._my_space_entity() and sm.provider = _provider and public.get_user_tenant_id(auth.uid()) is null;
$$;

-- Mapping for the service-role sync (either owner).
create or replace function public.accounting_owner_mapping(_owner uuid, _provider text)
returns table(bank_account text, retention_account text)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select m.bank_account, m.retention_account from public.accounting_account_mappings m where m.tenant_id = _owner and m.provider = _provider
  union all
  select sm.bank_account, sm.retention_account from public.subcontractor_account_mappings sm where sm.entity_id = _owner and sm.provider = _provider;
$$;
revoke all on function public.accounting_owner_mapping(uuid, text) from public, anon, authenticated;
grant execute on function public.accounting_owner_mapping(uuid, text) to service_role;

-- Queue and recorder: _tenant_id is the owner — a tenant, or (BR-1 space) the subcontractor entity.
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
   where (si.subcontractor_tenant_id = _tenant_id or (si.subcontractor_tenant_id is null and si.entity_id = _tenant_id))
     and si.external_id is not null and si.external_provider = _provider
     and pr.status = 'paid' and pr.entry_kind = 'original'
     and coalesce(s.status, 'pending') in ('pending', 'failed', 'needs_mapping')
   order by coalesce(pr.paid_at, pr.updated_at), pr.id
   limit greatest(1, least(coalesce(_limit, 25), 100));
end; $$;

create or replace function public.record_subcontractor_remittance_sync(
  _tenant_id uuid, _remittance_id uuid, _provider text, _status text,
  _payment_external_id text default null, _retention_external_id text default null,
  _retention_applied boolean default null, _error text default null)
returns text language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_status text; v_row_tenant uuid := _tenant_id;
begin
  if _status not in ('pending', 'posted', 'failed', 'needs_mapping', 'needs_manual') then raise exception 'invalid_status'; end if;
  -- the remittance must belong to this subcontractor tenant
  if not exists (select 1 from public.subcontractor_shift_claims c
                   join public.subcontractor_invoices si on si.id = c.sub_invoice_id
                  where c.remittance_id = _remittance_id and (si.subcontractor_tenant_id = _tenant_id or (si.subcontractor_tenant_id is null and si.entity_id = _tenant_id))) then
    raise exception 'not_found';
  end if;
  -- BR-1 space: the owner is the subcontractor entity (no tenant); its sync rows are held in the PRTCAS tenant.
  select b.tenant_id into v_row_tenant from public.business_entities b where b.id = _tenant_id and b.own_tenant_id is null;
  v_row_tenant := coalesce(v_row_tenant, _tenant_id);
  if _status = 'posted' and _payment_external_id is null
     and not exists (select 1 from public.subcontractor_remittance_syncs s
                      where s.remittance_id = _remittance_id and s.provider = _provider and s.payment_external_id is not null) then
    raise exception 'posted_without_payment';
  end if;
  insert into public.subcontractor_remittance_syncs as s
         (tenant_id, remittance_id, provider, idempotency_key, status, payment_external_id, retention_external_id,
          retention_applied, attempts, last_error, last_attempt_at, posted_at)
  values (v_row_tenant, _remittance_id, _provider, public._sub_remittance_key(_remittance_id, _provider), _status,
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
   where (si.subcontractor_tenant_id = _tenant_id or (si.subcontractor_tenant_id is null and si.entity_id = _tenant_id)) and si.status = 'submitted' and si.external_id is null
     and not exists (select 1 from public.subcontractor_shift_claims x where x.sub_invoice_id = si.id and x.status = 'pending_review')
   group by si.id, si.invoice_number, ut.name, si.submitted_at
   order by si.submitted_at
   limit greatest(1, least(coalesce(_limit, 25), 100));
end; $$;

