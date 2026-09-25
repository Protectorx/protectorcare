-- PLAN MANAGER VALIDATION — Desktop design → Plan Manager → Validation. Every line of every invoice
-- under review, checked against the NDIS Pricing Arrangements (ndis.papl_catalogue via ndis_price_cap)
-- in force on the service date, BEFORE the invoice is approved or drafted as an NDIA claim — the
-- claim drafting gate (pm_draft_ndia_claims) refuses over-cap lines; this shows them early.
--
-- Results: pass · over_cap · unknown_item (not in the catalogue on that date) · no_item (line has no
-- support item number) · no_cap (item is quotable / has no cap).

create or replace function public.get_pm_validation(_entity_id uuid, _geography text default 'national')
returns table(invoice_id uuid, invoice_number text, participant_name text, provider_name text, decision text,
              line_id uuid, description text, support_item_number text, service_date date, quantity numeric,
              unit_price numeric, price_cap numeric, result text)
language plpgsql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  if not exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                  where m.entity_id = _entity_id and m.user_id = v_uid and m.active and b.entity_type = 'plan_management') then
    return;
  end if;
  return query
  with lines as (
    select r.invoice_id, i.invoice_number, c.name as participant_name, p.entity_name as provider_name, r.decision,
           l.id as line_id, l.description, nullif(btrim(l.support_item_number), '') as item,
           coalesce(l.service_date, i.issued_date, r.created_at::date) as sdate, l.quantity, l.unit_price
      from public.pm_invoice_reviews r
      join public.invoices i on i.id = r.invoice_id
      join public.invoice_line_items l on l.invoice_id = r.invoice_id
      left join public.clients c on c.id = r.participant_id
      left join ndis.providers p on p.id = r.provider_id
     where r.entity_id = _entity_id
       and exists (select 1 from public.participant_engagements pe where pe.entity_id = r.entity_id
                    and pe.participant_id = r.participant_id and pe.status = 'active')
       and (r.decision = 'pending' or r.decided_at > now() - interval '30 days')
  ), priced as (
    select l.*,
           (select exists (select 1 from ndis.papl_catalogue k where k.item_number = l.item and k.effective_from <= l.sdate
                             and (k.effective_to is null or k.effective_to >= l.sdate))) as known,
           public.ndis_price_cap(l.item, _geography, l.sdate) as cap
      from lines l
  )
  select p.invoice_id, p.invoice_number, p.participant_name, p.provider_name, p.decision, p.line_id, p.description,
         p.item, p.sdate, p.quantity, p.unit_price, p.cap,
         case when p.item is null then 'no_item'
              when not p.known then 'unknown_item'
              when p.cap is null then 'no_cap'
              when p.unit_price > p.cap then 'over_cap'
              else 'pass' end
    from priced p
   order by (p.decision = 'pending') desc, p.invoice_number, p.line_id
   limit 1000;
end; $$;
revoke all on function public.get_pm_validation(uuid, text) from public, anon;
grant execute on function public.get_pm_validation(uuid, text) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- ONBOARD CLIENT — Desktop design → Plan Manager → Onboard client.
-- Participant records belong to the provider tenant (PRTCAS), never to the plan-management firm, so a
-- PM "onboards" by sending a request: the person's details plus their NDIS plan document. Provider
-- managers confirm it, which creates (or links) the client record and records the PM engagement; the
-- plan budgets are then loaded from the attached plan through the usual care-plan upload.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists public.pm_onboarding_requests (
  id               uuid primary key default gen_random_uuid(),
  entity_id        uuid not null references public.business_entities(id) on delete cascade,
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  participant_name text not null check (length(btrim(participant_name)) between 2 and 120),
  email            text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone            text check (phone is null or length(phone) <= 30),
  date_of_birth    date,
  plan_start       date,
  plan_end         date,
  plan_file_path   text,
  notes            text check (notes is null or length(notes) <= 4000),
  status           text not null default 'submitted' check (status in ('submitted','confirmed','declined','withdrawn')),
  client_id        uuid references public.clients(id) on delete set null,
  decided_by       uuid,
  decided_at       timestamptz,
  decision_notes   text,
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint pmo_plan_dates check (plan_end is null or plan_start is null or plan_end >= plan_start),
  constraint pmo_decline_reason check (status <> 'declined' or nullif(btrim(decision_notes), '') is not null)
);
create index if not exists pmo_tenant_status_idx on public.pm_onboarding_requests (tenant_id, status);
create index if not exists pmo_entity_idx on public.pm_onboarding_requests (entity_id, created_at desc);

alter table public.pm_onboarding_requests enable row level security;
drop policy if exists pmo_read on public.pm_onboarding_requests;
create policy pmo_read on public.pm_onboarding_requests for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = pm_onboarding_requests.entity_id and m.user_id = auth.uid() and m.active)
         or (tenant_id = public.get_user_tenant_id(auth.uid())
             and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role))));
revoke insert, update, delete on public.pm_onboarding_requests from anon, authenticated;
revoke all on public.pm_onboarding_requests from anon;
do $$ begin
  create policy auditor_no_insert on public.pm_onboarding_requests as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.pm_onboarding_requests as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.pm_onboarding_requests as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

-- Plan documents: {entity_id}/{request_id}/{filename}. The firm's owners/admins upload and read their
-- own; provider managers read a file only once it is attached to a request sent to their tenant.
insert into storage.buckets (id, name, public) values ('pm-onboarding', 'pm-onboarding', false) on conflict (id) do nothing;
drop policy if exists pm_onboarding_entity_write on storage.objects;
create policy pm_onboarding_entity_write on storage.objects for insert to authenticated
with check (
  bucket_id = 'pm-onboarding'
  and exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
               where m.user_id = auth.uid() and m.active and m.role in ('owner','admin') and b.entity_type = 'plan_management'
                 and m.entity_id::text = (storage.foldername(storage.objects.name))[1])
);
drop policy if exists pm_onboarding_read on storage.objects;
create policy pm_onboarding_read on storage.objects for select to authenticated
using (
  bucket_id = 'pm-onboarding'
  and not exists (select 1 from public.upload_scans us where us.bucket = 'pm-onboarding' and us.path = storage.objects.name and us.scan_status = 'infected')
  and (
    exists (select 1 from public.business_entity_members m
             where m.user_id = auth.uid() and m.active and m.role in ('owner','admin')
               and m.entity_id::text = (storage.foldername(storage.objects.name))[1])
    or exists (select 1 from public.pm_onboarding_requests r
                where r.plan_file_path = storage.objects.name
                  and r.tenant_id = public.get_user_tenant_id(auth.uid())
                  and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role)))
  )
);

create or replace function public.submit_pm_onboarding(
  _entity_id uuid, _participant_name text, _email text default null, _phone text default null, _date_of_birth date default null,
  _plan_start date default null, _plan_end date default null, _plan_file_path text default null, _notes text default null,
  _request_id uuid default null
) returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid := coalesce(_request_id, gen_random_uuid());
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select b.tenant_id into v_tenant from public.business_entities b
    join public.business_entity_members m on m.entity_id = b.id and m.user_id = v_uid and m.active and m.role in ('owner','admin')
   where b.id = _entity_id and b.entity_type = 'plan_management' and b.status = 'active';
  if v_tenant is null then raise exception 'not_authorised'; end if;
  -- the plan file must sit under this request's own folder
  if _plan_file_path is not null and _plan_file_path not like _entity_id::text || '/' || v_id::text || '/%' then
    raise exception 'invalid_file_path';
  end if;
  insert into public.pm_onboarding_requests (id, entity_id, tenant_id, participant_name, email, phone, date_of_birth,
                                             plan_start, plan_end, plan_file_path, notes, created_by)
  values (v_id, _entity_id, v_tenant, btrim(_participant_name), nullif(lower(btrim(_email)), ''), nullif(btrim(_phone), ''),
          _date_of_birth, _plan_start, _plan_end, _plan_file_path, nullif(btrim(_notes), ''), v_uid);
  return v_id;
end; $$;
revoke all on function public.submit_pm_onboarding(uuid, text, text, text, date, date, date, text, text, uuid) from public, anon;
grant execute on function public.submit_pm_onboarding(uuid, text, text, text, date, date, date, text, text, uuid) to authenticated;

-- Provider manager decision. Confirm with _client_id to link an existing client (same person already
-- on the books), or without it to create the client record.
create or replace function public.decide_pm_onboarding(_request_id uuid, _confirm boolean, _client_id uuid default null, _notes text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.pm_onboarding_requests%rowtype; v_client uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.pm_onboarding_requests where id = _request_id for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if r.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if r.status <> 'submitted' then raise exception 'already_decided'; end if;

  if not _confirm then
    if nullif(btrim(_notes), '') is null then raise exception 'reason_required'; end if;
    update public.pm_onboarding_requests set status = 'declined', decided_by = v_uid, decided_at = now(),
           decision_notes = btrim(_notes), updated_at = now() where id = _request_id;
    return null;
  end if;

  if _client_id is not null then
    select id into v_client from public.clients where id = _client_id and tenant_id = r.tenant_id and deleted_at is null;
    if v_client is null then raise exception 'client_not_found'; end if;
    update public.clients set plan_management_type = 'plan_managed' where id = v_client;
  else
    insert into public.clients (tenant_id, name, email, phone, date_of_birth, segment, status, plan_management_type)
    values (r.tenant_id, r.participant_name, r.email, r.phone, r.date_of_birth, 'ndis', 'active', 'plan_managed')
    returning id into v_client;
  end if;

  update public.participant_engagements set status = 'ended', ended_at = now()
   where participant_id = v_client and service_kind = 'pm' and status = 'active' and entity_id <> r.entity_id;
  if not exists (select 1 from public.participant_engagements where participant_id = v_client and service_kind = 'pm'
                  and status = 'active' and entity_id = r.entity_id) then
    insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status, chosen_by)
    values (r.tenant_id, v_client, r.entity_id, 'pm', 'active', v_uid);
  end if;

  update public.pm_onboarding_requests set status = 'confirmed', client_id = v_client, decided_by = v_uid, decided_at = now(),
         decision_notes = nullif(btrim(_notes), ''), updated_at = now() where id = _request_id;
  return v_client;
end; $$;
revoke all on function public.decide_pm_onboarding(uuid, boolean, uuid, text) from public, anon;
grant execute on function public.decide_pm_onboarding(uuid, boolean, uuid, text) to authenticated;

create or replace function public.withdraw_pm_onboarding(_request_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  update public.pm_onboarding_requests r set status = 'withdrawn', updated_at = now()
   where r.id = _request_id and r.status = 'submitted'
     and exists (select 1 from public.business_entity_members m where m.entity_id = r.entity_id and m.user_id = v_uid
                  and m.active and m.role in ('owner','admin'));
  if not found then raise exception 'not_authorised'; end if;
end; $$;
revoke all on function public.withdraw_pm_onboarding(uuid) from public, anon;
grant execute on function public.withdraw_pm_onboarding(uuid) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- NOTIFICATIONS for partner (PM / SC) firms and the provider managers they work with. Partner members
-- are usually tenant-less; their notifications carry the entity's tenant (the bell reads by user_id).
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public._notify_entity_members(_entity_id uuid, _title text, _msg text, _type text, _link text, _admins_only boolean default false)
returns integer language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid; n int;
begin
  select coalesce(b.tenant_id, b.own_tenant_id) into v_tenant from public.business_entities b where b.id = _entity_id;
  if v_tenant is null then return 0; end if;
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select v_tenant, m.user_id, _title, _msg, coalesce(_type, 'info'), _link
    from public.business_entity_members m
   where m.entity_id = _entity_id and m.active and (not _admins_only or m.role in ('owner','admin'));
  get diagnostics n = row_count;
  return n;
end; $$;
revoke all on function public._notify_entity_members(uuid, text, text, text, text, boolean) from public, anon, authenticated;

-- PM: a new invoice to review; an NDIA claim line rejected.
create or replace function public.tg_pm_review_notify() returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_no text;
begin
  if new.entity_id is null or new.decision <> 'pending' then return new; end if;
  select invoice_number into v_no from public.invoices where id = new.invoice_id;
  perform public._notify_entity_members(new.entity_id, 'New invoice to review',
    coalesce('Invoice ' || v_no, 'An invoice') || ' is waiting for your decision.', 'info', '/entity?s=claims', true);
  return new;
end; $$;
drop trigger if exists pm_review_notify on public.pm_invoice_reviews;
create trigger pm_review_notify after insert on public.pm_invoice_reviews for each row execute function public.tg_pm_review_notify();

create or replace function public.tg_pm_claim_rejected_notify() returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.status = 'rejected' and old.status is distinct from 'rejected' then
    perform public._notify_entity_members(new.entity_id, 'NDIA claim rejected',
      new.claim_reference || coalesce(' — ' || new.reject_code, '') || coalesce(': ' || new.reject_reason, ''), 'warning', '/entity?s=rejections', true);
  end if;
  return new;
end; $$;
drop trigger if exists pm_claim_rejected_notify on public.pm_ndia_claims;
create trigger pm_claim_rejected_notify after update of status on public.pm_ndia_claims for each row execute function public.tg_pm_claim_rejected_notify();

-- PM onboarding: provider managers hear about a new request; the firm hears the decision.
create or replace function public.tg_pm_onboarding_notify() returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_firm text;
begin
  select coalesce(trading_name, legal_name) into v_firm from public.business_entities where id = new.entity_id;
  if tg_op = 'INSERT' then
    perform public._notify_tenant_managers(new.tenant_id, 'Plan-managed client to onboard',
      coalesce(v_firm, 'A plan manager') || ' asked you to onboard ' || new.participant_name || '.', 'info', '/portals?tab=pm');
  elsif new.status in ('confirmed','declined') and old.status = 'submitted' then
    perform public._notify_entity_members(new.entity_id,
      case new.status when 'confirmed' then 'Client onboarded' else 'Onboarding declined' end,
      new.participant_name || case new.status when 'confirmed' then ' is now on your caseload.' else coalesce(' — ' || new.decision_notes, '') end,
      case new.status when 'confirmed' then 'success' else 'warning' end, '/entity?s=pmonboard', true);
  end if;
  return new;
end; $$;
drop trigger if exists pm_onboarding_notify on public.pm_onboarding_requests;
create trigger pm_onboarding_notify after insert or update of status on public.pm_onboarding_requests for each row execute function public.tg_pm_onboarding_notify();

-- SC: a provider referral lands in the firm's inbox; the provider hears the decision.
create or replace function public.tg_sc_request_notify() returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_firm text;
begin
  if tg_op = 'INSERT' then
    if new.source = 'tenant_referral' then
      perform public._notify_entity_members(new.entity_id, 'New referral', new.participant_name || ' was referred to you for support coordination.', 'info', '/entity?s=rfs', false);
    end if;
  elsif new.status in ('accepted','declined') and old.status = 'new' and new.tenant_id is not null then
    select coalesce(trading_name, legal_name) into v_firm from public.business_entities where id = new.entity_id;
    perform public._notify_tenant_managers(new.tenant_id,
      case new.status when 'accepted' then 'Referral accepted' else 'Referral declined' end,
      coalesce(v_firm, 'The coordinator') || case new.status when 'accepted' then ' accepted ' || new.participant_name || '.'
                                              else ' declined ' || new.participant_name || coalesce(' — ' || new.decision_notes, '') end,
      case new.status when 'accepted' then 'success' else 'warning' end, '/client-management');
  end if;
  return new;
end; $$;
drop trigger if exists sc_request_notify on public.sc_service_requests;
create trigger sc_request_notify after insert or update of status on public.sc_service_requests for each row execute function public.tg_sc_request_notify();

revoke all on function public.tg_pm_review_notify() from public, anon, authenticated;
revoke all on function public.tg_pm_claim_rejected_notify() from public, anon, authenticated;
revoke all on function public.tg_pm_onboarding_notify() from public, anon, authenticated;
revoke all on function public.tg_sc_request_notify() from public, anon, authenticated;
