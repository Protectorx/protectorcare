-- SUBCONTRACTOR WORKSPACE to the Desktop design (role "sub" — e.g. GreenLeaf Gardens, a PRTCAS
-- subcontractor). What the design shows that the platform could not yet do:
--
--   1. Invoices to PRTCAS. A completed visit for one of the subcontractor's (mirror) clients is staged
--      as a DRAFT line on that month's auto-built invoice (INV-SC-nnn). Only visits whose check-in
--      was geofence-verified are billable; the subcontractor submits the invoice to PRTCAS, which is
--      when its lines enter PRTCAS's review queue (get_subcontractor_review_claims reads
--      'pending_review'). PRTCAS retains the flat 18% (umbrella_fee_fraction) and remits the rest.
--      Unverified visits stay on a draft for the month and never reach PRTCAS.
--   2. Geofence on mirrors. Mirror clients now carry the participant's coordinates and radius, so
--      the worker app's check-in applies the geofence for subcontracted visits too — without them
--      no subcontracted visit could ever be verified.
--   3. Shifts & schedule: per visit — check-in/out, geofence result and the invoice line it became.
--   4. Remittance account (masked) for the Remittance header.
--   5. Onboard client: the subcontractor sends a client's details + care plan / service agreement;
--      PRTCAS verifies funding and activates (creating or linking the participant and allocating
--      them to the subcontractor, which creates the mirror). Client isolation holds: a subcontractor
--      only ever sees clients allocated to it.
--   6. Messages: one thread list across the subcontractor's own tenant (workers, clients) and
--      PRTCAS operations. A conversation with PRTCAS lives in the PRTCAS tenant, so PRTCAS staff
--      read and answer it in their own messaging centre.

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 0. Who is asking — the subcontractor entity the caller manages.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- An active owner/admin member of a provider entity with its own tenant, or a manager/admin of that
-- tenant (the workspace runs in the subcontractor's own tenant).
create or replace function public._my_subcontractor_entity()
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select b.id
    from public.business_entities b
   where b.entity_type = 'provider' and b.own_tenant_id is not null
     and (exists (select 1 from public.business_entity_members m
                   where m.entity_id = b.id and m.user_id = auth.uid() and m.active and m.role in ('owner', 'admin'))
          or (b.own_tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role))))
   order by (exists (select 1 from public.business_entity_members m
                      where m.entity_id = b.id and m.user_id = auth.uid() and m.active)) desc, b.created_at
   limit 1;
$$;
revoke all on function public._my_subcontractor_entity() from public, anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 2. Mirrors carry the participant's location so check-in geofencing applies.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.ensure_mirror_client(_participant_id uuid, _own_tenant uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_src record; v_id uuid;
begin
  if _own_tenant is null or _participant_id is null then return null; end if;
  select name, segment, ndis_number_mask, date_of_birth, city, state, primary_disability,
         latitude, longitude, geofence_radius_meters
    into v_src from public.clients where id = _participant_id and deleted_at is null;
  if not found then return null; end if;

  insert into public.clients (tenant_id, name, segment, status, source_participant_id,
                              ndis_number_mask, date_of_birth, city, state, primary_disability,
                              latitude, longitude, geofence_radius_meters)
  values (_own_tenant, v_src.name, coalesce(v_src.segment, 'ndis'), 'active', _participant_id,
          v_src.ndis_number_mask, v_src.date_of_birth, v_src.city, v_src.state, v_src.primary_disability,
          v_src.latitude, v_src.longitude, v_src.geofence_radius_meters)
  on conflict (tenant_id, source_participant_id) where source_participant_id is not null
  do update set status = 'active', name = excluded.name, ndis_number_mask = excluded.ndis_number_mask,
                date_of_birth = excluded.date_of_birth, city = excluded.city, state = excluded.state,
                latitude = excluded.latitude, longitude = excluded.longitude,
                geofence_radius_meters = excluded.geofence_radius_meters,
                deleted_at = null, updated_at = now()
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.ensure_mirror_client(uuid, uuid) from public, anon, authenticated;

update public.clients m
   set latitude = p.latitude, longitude = p.longitude, geofence_radius_meters = p.geofence_radius_meters, updated_at = now()
  from public.clients p
 where m.source_participant_id = p.id and m.deleted_at is null
   and (m.latitude is distinct from p.latitude or m.longitude is distinct from p.longitude
        or m.geofence_radius_meters is distinct from p.geofence_radius_meters);

-- A participant's location changing keeps its mirrors in step.
create or replace function public.tg_sync_mirror_location()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.latitude is distinct from old.latitude or new.longitude is distinct from old.longitude
     or new.geofence_radius_meters is distinct from old.geofence_radius_meters then
    update public.clients set latitude = new.latitude, longitude = new.longitude,
           geofence_radius_meters = new.geofence_radius_meters, updated_at = now()
     where source_participant_id = new.id and deleted_at is null;
  end if;
  return new;
end; $$;
revoke all on function public.tg_sync_mirror_location() from public, anon, authenticated;
drop trigger if exists sync_mirror_location on public.clients;
create trigger sync_mirror_location after update of latitude, longitude, geofence_radius_meters on public.clients
  for each row when (new.source_participant_id is null) execute function public.tg_sync_mirror_location();

-- Geofence result for a visit: 'verified' (checked in within the client's radius), 'outside',
-- 'no_location' (no coordinates to check against) or 'no_check_in'.
create or replace function public._sub_visit_geofence(_shift_id uuid)
returns text language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare a record; c record; v_dist double precision;
begin
  select att.check_in, att.check_in_lat, att.check_in_lng into a
    from public.client_attendance att
   where att.shift_id = _shift_id and att.check_in is not null
   order by att.check_in desc limit 1;
  if a.check_in is null then return 'no_check_in'; end if;
  -- Always measured from the recorded coordinates: is_within_geofence is writable by the
  -- subcontractor's own staff, so it is never trusted for billing.
  select cl.latitude, cl.longitude, coalesce(cl.geofence_radius_meters, 100) as radius into c
    from public.client_shifts s join public.clients cl on cl.id = s.client_id where s.id = _shift_id;
  if c.latitude is null or c.longitude is null or a.check_in_lat is null or a.check_in_lng is null then
    return 'no_location';
  end if;
  v_dist := 6371000 * 2 * asin(sqrt(
              power(sin(radians(a.check_in_lat - c.latitude) / 2), 2)
              + cos(radians(c.latitude)) * cos(radians(a.check_in_lat)) * power(sin(radians(a.check_in_lng - c.longitude) / 2), 2)));
  return case when v_dist <= c.radius then 'verified' else 'outside' end;
end; $$;
revoke all on function public._sub_visit_geofence(uuid) from public, anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 1. Invoices to PRTCAS.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists public.subcontractor_invoices (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null references public.tenants(id) on delete cascade,   -- PRTCAS (umbrella)
  entity_id               uuid not null references public.business_entities(id) on delete cascade,
  subcontractor_tenant_id uuid not null,
  invoice_number          text not null,
  period_month            date not null check (period_month = date_trunc('month', period_month)::date),
  status                  text not null default 'draft' check (status in ('draft', 'submitted')),
  submitted_at            timestamptz,
  submitted_by            uuid,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint subinv_number_uq unique (entity_id, invoice_number),
  constraint subinv_submitted check (status = 'draft' or submitted_at is not null)
);
create unique index if not exists subinv_one_draft_uq on public.subcontractor_invoices (entity_id, period_month) where status = 'draft';
create index if not exists subinv_tenant_idx on public.subcontractor_invoices (tenant_id, status);

alter table public.subcontractor_invoices enable row level security;
drop policy if exists subinv_read on public.subcontractor_invoices;
create policy subinv_read on public.subcontractor_invoices for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = subcontractor_invoices.entity_id and m.user_id = auth.uid() and m.active)
         or ((tenant_id = public.get_user_tenant_id(auth.uid()) or subcontractor_tenant_id = public.get_user_tenant_id(auth.uid()))
             and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role))));
revoke insert, update, delete on public.subcontractor_invoices from anon, authenticated;
revoke all on public.subcontractor_invoices from anon;
grant select on public.subcontractor_invoices to authenticated;
do $$ begin
  create policy auditor_no_insert on public.subcontractor_invoices as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.subcontractor_invoices as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.subcontractor_invoices as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

alter table public.subcontractor_shift_claims
  add column if not exists sub_invoice_id uuid references public.subcontractor_invoices(id) on delete set null,
  add column if not exists est_amount numeric;
create index if not exists ssc_sub_invoice_idx on public.subcontractor_shift_claims (sub_invoice_id);

-- The month's open (draft) invoice for an entity, created with the next INV-SC number.
create or replace function public._sub_draft_invoice(_entity_id uuid, _month date)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_id uuid; v_ent record; v_n int; v_month date := date_trunc('month', _month)::date;
begin
  select si.id into v_id from public.subcontractor_invoices si
   where si.entity_id = _entity_id and si.period_month = v_month and si.status = 'draft';
  if v_id is not null then return v_id; end if;
  -- serialise numbering per subcontractor
  select b.tenant_id, b.own_tenant_id into v_ent from public.business_entities b where b.id = _entity_id for update;
  select si.id into v_id from public.subcontractor_invoices si
   where si.entity_id = _entity_id and si.period_month = v_month and si.status = 'draft';
  if v_id is not null then return v_id; end if;
  select count(*) + 1 into v_n from public.subcontractor_invoices si where si.entity_id = _entity_id;
  insert into public.subcontractor_invoices (tenant_id, entity_id, subcontractor_tenant_id, invoice_number, period_month)
  values (v_ent.tenant_id, _entity_id, v_ent.own_tenant_id, 'INV-SC-' || lpad(v_n::text, 3, '0'), v_month)
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public._sub_draft_invoice(uuid, date) from public, anon, authenticated;

-- Completing a subcontracted visit stages a DRAFT line on the month's invoice (it reaches PRTCAS
-- only when the subcontractor submits the invoice). The line carries the roster-time revenue
-- estimate; PRTCAS prices it against the payer when it authorises.
create or replace function public.tg_stage_subcontractor_claim()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_mirror record; v_entity record; v_umbrella uuid; v_claim uuid; v_hours numeric; v_est numeric;
begin
  if new.client_id is null or new.status <> 'completed' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'completed' then return new; end if;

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
revoke all on function public.tg_stage_subcontractor_claim() from public, anon, authenticated;

-- Claims staged before invoices existed were already in PRTCAS's queue: file them on submitted
-- invoices by month so the subcontractor sees them.
do $$
declare r record; v_inv uuid; v_n int; v_ent record;
begin
  for r in select distinct c.entity_id, date_trunc('month', coalesce(c.shift_date, c.created_at::date))::date as m
             from public.subcontractor_shift_claims c where c.sub_invoice_id is null
  loop
    select b.tenant_id, b.own_tenant_id into v_ent from public.business_entities b where b.id = r.entity_id;
    if v_ent.tenant_id is null or v_ent.own_tenant_id is null then continue; end if;
    select count(*) + 1 into v_n from public.subcontractor_invoices si where si.entity_id = r.entity_id;
    insert into public.subcontractor_invoices (tenant_id, entity_id, subcontractor_tenant_id, invoice_number, period_month, status, submitted_at)
    values (v_ent.tenant_id, r.entity_id, v_ent.own_tenant_id, 'INV-SC-' || lpad(v_n::text, 3, '0'), r.m, 'submitted', now())
    returning id into v_inv;
    update public.subcontractor_shift_claims c set sub_invoice_id = v_inv
     where c.entity_id = r.entity_id and c.sub_invoice_id is null
       and date_trunc('month', coalesce(c.shift_date, c.created_at::date))::date = r.m;
  end loop;
end $$;

-- The subcontractor's invoices with their money. Draft: only geofence-verified lines are billable
-- and valued at the roster estimate. Submitted: every line not rejected, at PRTCAS's authorised
-- gross once reviewed. Retained is the flat umbrella fee.
create or replace function public.get_my_subcontractor_invoices()
returns table(id uuid, invoice_number text, period_month date, status text, lines integer, billable_lines integer,
              unverified_lines integer, in_review integer, authorised integer, rejected integer, paid_lines integer,
              value numeric, retained numeric, receive numeric, value_is_estimate boolean, unpriced_lines integer,
              submitted_at timestamptz, paid_at timestamptz, paid_amount numeric)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity(); v_frac numeric := public.umbrella_fee_fraction();
begin
  if v_entity is null then return; end if;
  return query
  with l as (
    select c.sub_invoice_id as inv_id, c.status as cst,
           (c.status = 'draft' and public._sub_visit_geofence(c.shift_id) = 'verified') as verified_draft,
           pr.gross_amount, pr.platform_fee_amount, pr.remittance_amount, pr.status as pst, pr.paid_at as ppaid,
           c.est_amount
      from public.subcontractor_shift_claims c
      left join public.provider_remittances pr on pr.id = c.remittance_id
     where c.entity_id = v_entity and c.sub_invoice_id is not null
  ), b as (
    select l.*, case when l.cst = 'draft' then l.verified_draft else l.cst <> 'rejected' end as billable from l
  )
  select si.id, si.invoice_number, si.period_month, si.status,
         count(b.inv_id)::int,
         count(*) filter (where b.billable)::int,
         count(*) filter (where b.cst = 'draft' and not b.verified_draft)::int,
         count(*) filter (where b.cst = 'pending_review')::int,
         count(*) filter (where b.cst = 'authorized')::int,
         count(*) filter (where b.cst = 'rejected')::int,
         count(*) filter (where b.billable and b.pst = 'paid')::int,
         sum(coalesce(b.gross_amount, b.est_amount)) filter (where b.billable),
         sum(coalesce(b.platform_fee_amount, round(b.est_amount * v_frac, 2))) filter (where b.billable),
         sum(coalesce(b.remittance_amount, b.est_amount - round(b.est_amount * v_frac, 2))) filter (where b.billable),
         coalesce(bool_or(b.gross_amount is null) filter (where b.billable), false),
         count(*) filter (where b.billable and b.gross_amount is null and b.est_amount is null)::int,
         si.submitted_at,
         case when count(*) filter (where b.billable) > 0
                   and count(*) filter (where b.billable) = count(*) filter (where b.billable and b.pst = 'paid')
              then max(b.ppaid) filter (where b.billable) end,
         sum(b.remittance_amount) filter (where b.billable and b.pst = 'paid')
    from public.subcontractor_invoices si
    left join b on b.inv_id = si.id
   where si.entity_id = v_entity
   group by si.id
   order by si.period_month desc, si.invoice_number desc;
end; $$;
revoke all on function public.get_my_subcontractor_invoices() from public, anon;
grant execute on function public.get_my_subcontractor_invoices() to authenticated;

-- Submit a draft invoice: its geofence-verified lines go to PRTCAS for review; visits without a
-- verified check-in move to the month's new draft and are never billed as they stand.
create or replace function public.submit_subcontractor_invoice(_invoice_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); inv public.subcontractor_invoices;
        v_verified uuid[]; v_other uuid[]; v_next uuid; v_value numeric; v_name text; v_frac numeric := public.umbrella_fee_fraction();
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into inv from public.subcontractor_invoices where id = _invoice_id for update;
  if inv.id is null or v_entity is null or inv.entity_id <> v_entity then raise exception 'not_authorised'; end if;
  if inv.status <> 'draft' then raise exception 'already_submitted'; end if;

  select coalesce(array_agg(c.id) filter (where public._sub_visit_geofence(c.shift_id) = 'verified'), '{}'),
         coalesce(array_agg(c.id) filter (where public._sub_visit_geofence(c.shift_id) <> 'verified'), '{}')
    into v_verified, v_other
    from public.subcontractor_shift_claims c where c.sub_invoice_id = inv.id and c.status = 'draft';
  if cardinality(v_verified) = 0 then raise exception 'no_verified_visits'; end if;

  update public.subcontractor_invoices set status = 'submitted', submitted_at = now(), submitted_by = v_uid, updated_at = now()
   where id = inv.id;
  update public.subcontractor_shift_claims set status = 'pending_review', updated_at = now() where id = any(v_verified);
  if cardinality(v_other) > 0 then
    v_next := public._sub_draft_invoice(inv.entity_id, inv.period_month);
    update public.subcontractor_shift_claims set sub_invoice_id = v_next, updated_at = now() where id = any(v_other);
  end if;

  select sum(c.est_amount) into v_value from public.subcontractor_shift_claims c where c.id = any(v_verified);
  select coalesce(b.trading_name, b.legal_name) into v_name from public.business_entities b where b.id = inv.entity_id;
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select distinct inv.tenant_id, ur.user_id, 'Subcontractor invoice submitted',
         format('%s submitted %s (%s %s) for review.', coalesce(v_name, 'A subcontractor'), inv.invoice_number,
                cardinality(v_verified), case when cardinality(v_verified) = 1 then 'visit' else 'visits' end),
         'info', '/admin/subcontractor-claims'
    from public.user_roles ur join public.profiles p on p.id = ur.user_id
   where p.tenant_id = inv.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role);

  return jsonb_build_object('invoice_number', inv.invoice_number, 'lines', cardinality(v_verified),
    'held', cardinality(v_other), 'value', v_value,
    'retained', case when v_value is null then null else round(v_value * v_frac, 2) end,
    'receive', case when v_value is null then null else v_value - round(v_value * v_frac, 2) end);
end; $$;
revoke all on function public.submit_subcontractor_invoice(uuid) from public, anon;
grant execute on function public.submit_subcontractor_invoice(uuid) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 3. Shifts & schedule: each visit's attendance, geofence result and invoice line.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.get_my_subcontractor_visits()
returns table(shift_id uuid, checked_in_at timestamptz, checked_out_at timestamptz, geofence text,
              claim_status text, invoice_number text, invoice_status text, amount numeric, amount_is_estimate boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity(); v_tenant uuid;
begin
  if v_entity is null then return; end if;
  select b.own_tenant_id into v_tenant from public.business_entities b where b.id = v_entity;
  return query
  select s.id,
         att.check_in, att.check_out,
         case when att.check_in is null and s.status <> 'completed' then null else public._sub_visit_geofence(s.id) end,
         c.status, si.invoice_number, si.status,
         coalesce(pr.gross_amount, c.est_amount),
         (pr.gross_amount is null)
    from public.client_shifts s
    join public.clients cl on cl.id = s.client_id and cl.source_participant_id is not null
    left join lateral (select a.check_in, a.check_out from public.client_attendance a
                        where a.shift_id = s.id and a.check_in is not null order by a.check_in desc limit 1) att on true
    left join public.subcontractor_shift_claims c on c.shift_id = s.id
    left join public.subcontractor_invoices si on si.id = c.sub_invoice_id
    left join public.provider_remittances pr on pr.id = c.remittance_id
   where s.tenant_id = v_tenant and s.shift_date >= current_date - 60
   order by s.shift_date desc
   limit 500;
end; $$;
revoke all on function public.get_my_subcontractor_visits() from public, anon;
grant execute on function public.get_my_subcontractor_visits() to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 4. Remittance account (masked) — "Payments from PRTCAS to <you> · <bank> ····4471".
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.get_my_subcontractor_payee()
returns table(entity_name text, account_name text, bsb text, account_last4 text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select coalesce(b.trading_name, b.legal_name), b.bank_account_name, b.bank_bsb,
         case when b.bank_account_number_enc is not null
              then right(pgp_sym_decrypt(b.bank_account_number_enc, public._pii_key()), 4) end
    from public.business_entities b where b.id = v_entity;
end; $$;
revoke all on function public.get_my_subcontractor_payee() from public, anon;
grant execute on function public.get_my_subcontractor_payee() to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 5. Onboard client — the subcontractor brings a client; PRTCAS verifies funding and activates.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists public.sub_client_onboarding_requests (
  id             uuid primary key default gen_random_uuid(),
  entity_id      uuid not null references public.business_entities(id) on delete cascade,
  tenant_id      uuid not null references public.tenants(id) on delete cascade,   -- PRTCAS (umbrella)
  client_name    text not null check (length(btrim(client_name)) between 2 and 120),
  email          text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone          text check (phone is null or length(phone) <= 30),
  date_of_birth  date,
  address        text check (address is null or length(address) <= 300),
  funding        text not null check (funding in ('ndis', 'hcp', 'sah', 'chsp', 'other')),
  funding_detail text check (funding_detail is null or length(funding_detail) <= 120),
  service        text not null check (length(btrim(service)) between 2 and 200),
  schedule       text check (schedule is null or length(schedule) <= 120),
  document_path  text,
  notes          text check (notes is null or length(notes) <= 4000),
  status         text not null default 'submitted' check (status in ('submitted', 'activated', 'declined', 'withdrawn')),
  client_id      uuid references public.clients(id) on delete set null,
  decided_by     uuid,
  decided_at     timestamptz,
  decision_notes text,
  created_by     uuid not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint scor_decline_reason check (status <> 'declined' or nullif(btrim(decision_notes), '') is not null)
);
create index if not exists scor_tenant_status_idx on public.sub_client_onboarding_requests (tenant_id, status);
create index if not exists scor_entity_idx on public.sub_client_onboarding_requests (entity_id, created_at desc);

alter table public.sub_client_onboarding_requests enable row level security;
drop policy if exists scor_read on public.sub_client_onboarding_requests;
create policy scor_read on public.sub_client_onboarding_requests for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = sub_client_onboarding_requests.entity_id and m.user_id = auth.uid() and m.active)
         or exists (select 1 from public.business_entities b where b.id = sub_client_onboarding_requests.entity_id
                     and b.own_tenant_id = public.get_user_tenant_id(auth.uid())
                     and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)))
         or (tenant_id = public.get_user_tenant_id(auth.uid())
             and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role))));
revoke insert, update, delete on public.sub_client_onboarding_requests from anon, authenticated;
revoke all on public.sub_client_onboarding_requests from anon;
grant select on public.sub_client_onboarding_requests to authenticated;
do $$ begin
  create policy auditor_no_insert on public.sub_client_onboarding_requests as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.sub_client_onboarding_requests as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.sub_client_onboarding_requests as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

-- Care plan / service agreement: {entity_id}/{request_id}/{filename}. The subcontractor's managers
-- upload and read their own; PRTCAS managers read a file once it is attached to a request to them.
insert into storage.buckets (id, name, public) values ('sub-onboarding', 'sub-onboarding', false) on conflict (id) do nothing;
drop policy if exists sub_onboarding_write on storage.objects;
create policy sub_onboarding_write on storage.objects for insert to authenticated
with check (
  bucket_id = 'sub-onboarding'
  and public._my_subcontractor_entity()::text = (storage.foldername(storage.objects.name))[1]
);
drop policy if exists sub_onboarding_read on storage.objects;
create policy sub_onboarding_read on storage.objects for select to authenticated
using (
  bucket_id = 'sub-onboarding'
  and not exists (select 1 from public.upload_scans us where us.bucket = 'sub-onboarding' and us.path = storage.objects.name and us.scan_status = 'infected')
  and (
    public._my_subcontractor_entity()::text = (storage.foldername(storage.objects.name))[1]
    or exists (select 1 from public.sub_client_onboarding_requests r
                where r.document_path = storage.objects.name
                  and r.tenant_id = public.get_user_tenant_id(auth.uid())
                  and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role)))
  )
);
grant execute on function public._my_subcontractor_entity() to authenticated;

create or replace function public.submit_sub_client_onboarding(
  _client_name text, _funding text, _service text, _schedule text default null, _funding_detail text default null,
  _email text default null, _phone text default null, _date_of_birth date default null, _address text default null,
  _document_path text default null, _notes text default null, _request_id uuid default null
) returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_tenant uuid; v_status text;
        v_id uuid := coalesce(_request_id, gen_random_uuid()); v_name text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  select b.tenant_id, b.status, coalesce(b.trading_name, b.legal_name) into v_tenant, v_status, v_name
    from public.business_entities b where b.id = v_entity;
  if v_status <> 'active' then raise exception 'subcontractor_not_active'; end if;
  if _document_path is not null and _document_path not like v_entity::text || '/' || v_id::text || '/%' then
    raise exception 'invalid_file_path';
  end if;
  insert into public.sub_client_onboarding_requests (id, entity_id, tenant_id, client_name, email, phone, date_of_birth, address,
    funding, funding_detail, service, schedule, document_path, notes, created_by)
  values (v_id, v_entity, v_tenant, btrim(_client_name), nullif(lower(btrim(_email)), ''), nullif(btrim(_phone), ''), _date_of_birth,
    nullif(btrim(_address), ''), _funding, nullif(btrim(_funding_detail), ''), btrim(_service), nullif(btrim(_schedule), ''),
    _document_path, nullif(btrim(_notes), ''), v_uid);

  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select distinct v_tenant, ur.user_id, 'Subcontractor client to activate',
         format('%s asked to onboard %s — verify funding and activate.', coalesce(v_name, 'A subcontractor'), btrim(_client_name)),
         'info', '/portals?tab=sub'
    from public.user_roles ur join public.profiles p on p.id = ur.user_id
   where p.tenant_id = v_tenant and ur.role in ('manager'::app_role, 'company_admin'::app_role);
  return v_id;
end; $$;
revoke all on function public.submit_sub_client_onboarding(text, text, text, text, text, text, text, date, text, text, text, uuid) from public, anon;
grant execute on function public.submit_sub_client_onboarding(text, text, text, text, text, text, text, date, text, text, text, uuid) to authenticated;

create or replace function public.withdraw_sub_client_onboarding(_request_id uuid)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  update public.sub_client_onboarding_requests r set status = 'withdrawn', updated_at = now()
   where r.id = _request_id and r.status = 'submitted' and r.entity_id = public._my_subcontractor_entity();
  if not found then raise exception 'not_authorised'; end if;
end; $$;
revoke all on function public.withdraw_sub_client_onboarding(uuid) from public, anon;
grant execute on function public.withdraw_sub_client_onboarding(uuid) to authenticated;

-- PRTCAS decision. Activate creates the participant (or links an existing one, _client_id) and
-- allocates them to the subcontractor — the mirror client appears in the subcontractor's tenant.
-- PRTCAS may pin the service location at the same time (the check-in geofence billing relies on).
create or replace function public.decide_sub_client_onboarding(_request_id uuid, _activate boolean, _client_id uuid default null, _notes text default null,
  _latitude double precision default null, _longitude double precision default null, _radius integer default null)
returns uuid language plpgsql security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.sub_client_onboarding_requests%rowtype; v_client uuid; v_provider uuid; v_estatus text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.sub_client_onboarding_requests where id = _request_id for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if r.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if r.status <> 'submitted' then raise exception 'already_decided'; end if;

  if not _activate then
    if nullif(btrim(_notes), '') is null then raise exception 'reason_required'; end if;
    update public.sub_client_onboarding_requests set status = 'declined', decided_by = v_uid, decided_at = now(),
           decision_notes = btrim(_notes), updated_at = now() where id = _request_id;
    perform public._notify_entity_members(r.entity_id, 'Client not activated',
      format('PRTCAS did not activate %s: %s', r.client_name, btrim(_notes)), 'warning', '/provider-portal/clients', true);
    return null;
  end if;

  select b.provider_id, b.status into v_provider, v_estatus from public.business_entities b where b.id = r.entity_id;
  if v_provider is null or v_estatus <> 'active' then raise exception 'subcontractor_not_active'; end if;
  if (_latitude is null) <> (_longitude is null)
     or _latitude not between -90 and 90 or _longitude not between -180 and 180
     or (_radius is not null and _radius not between 25 and 2000) then
    raise exception 'invalid_location';
  end if;

  if _client_id is not null then
    select c.id into v_client from public.clients c where c.id = _client_id and c.tenant_id = r.tenant_id and c.deleted_at is null;
    if v_client is null then raise exception 'client_not_found'; end if;
  else
    insert into public.clients (tenant_id, name, email, phone, date_of_birth, address, segment, status)
    values (r.tenant_id, r.client_name, r.email, r.phone, r.date_of_birth, r.address,
            case when r.funding in ('hcp', 'sah', 'chsp') then 'aged_care' else 'ndis' end, 'active')
    returning id into v_client;
  end if;

  -- before the allocation, so the mirror it creates carries the location
  if _latitude is not null then
    update public.clients c set latitude = _latitude, longitude = _longitude,
           geofence_radius_meters = coalesce(_radius, c.geofence_radius_meters, 100), updated_at = now()
     where c.id = v_client;
  end if;

  insert into ndis.provider_allocations (provider_id, participant_id, allocated_by, status, notes)
  values (v_provider, v_client, v_uid, 'active', 'Onboarded by subcontractor — request ' || r.id)
  on conflict (provider_id, participant_id) where (status = 'active') do nothing;

  update public.sub_client_onboarding_requests set status = 'activated', client_id = v_client, decided_by = v_uid,
         decided_at = now(), decision_notes = nullif(btrim(_notes), ''), updated_at = now() where id = _request_id;
  perform public._notify_entity_members(r.entity_id, 'Client activated',
    format('PRTCAS activated %s — they are now in My clients.', r.client_name), 'success', '/provider-portal/clients', false);
  return v_client;
end; $$;
revoke all on function public.decide_sub_client_onboarding(uuid, boolean, uuid, text, double precision, double precision, integer) from public, anon;
grant execute on function public.decide_sub_client_onboarding(uuid, boolean, uuid, text, double precision, double precision, integer) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 6. Messages — workers and clients (own tenant) and PRTCAS operations in one list.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.get_my_subcontractor_threads()
returns table(id uuid, from_name text, from_kind text, last_message text, last_at timestamptz, unread integer, awaiting_reply boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_umbrella uuid; v_own uuid;
begin
  if v_uid is null or v_entity is null then return; end if;
  select b.tenant_id, b.own_tenant_id into v_umbrella, v_own from public.business_entities b where b.id = v_entity;
  return query
  with t as (
    select mt.id as tid, mt.tenant_id as ttenant, mt.title, mt.created_at as tcreated, p.last_read_at
      from public.thread_participants p
      join public.message_threads mt on mt.id = p.thread_id
     where p.user_id = v_uid and mt.tenant_id in (v_umbrella, v_own)
  ), oth as (
    select t.tid, o.user_id,
           case when exists (select 1 from public.employees e where e.user_id = o.user_id and e.tenant_id = v_own) then 'worker'
                when exists (select 1 from public.clients c where c.user_id = o.user_id and c.tenant_id = v_own) then 'client'
                else 'team' end as kind
      from t join public.thread_participants o on o.thread_id = t.tid and o.user_id <> v_uid
  ), lastm as (
    select distinct on (m.thread_id) m.thread_id, m.sender_id, m.encrypted_content, m.created_at
      from public.secure_messages m where m.thread_id in (select t.tid from t)
     order by m.thread_id, m.created_at desc
  )
  select t.tid,
         case when t.ttenant = v_umbrella and v_umbrella <> v_own then 'PRTCAS operations'
              else coalesce((select string_agg(coalesce(pr.full_name, 'Team member'), ', ' order by pr.full_name)
                               from oth o left join public.profiles pr on pr.id = o.user_id where o.tid = t.tid), t.title, 'Conversation') end,
         case when t.ttenant = v_umbrella and v_umbrella <> v_own then 'prtcas'
              else coalesce((select min(o.kind) from oth o where o.tid = t.tid and o.kind <> 'team'), 'team') end,
         public._msg_decode(l.encrypted_content),
         coalesce(l.created_at, t.tcreated),
         (select count(*)::int from public.secure_messages m where m.thread_id = t.tid and m.sender_id <> v_uid
             and m.created_at > coalesce(t.last_read_at, 'epoch'::timestamptz)),
         coalesce(l.sender_id <> v_uid, false)
    from t left join lastm l on l.thread_id = t.tid
   order by 5 desc
   limit 100;
end; $$;
revoke all on function public.get_my_subcontractor_threads() from public, anon;
grant execute on function public.get_my_subcontractor_threads() to authenticated;

create or replace function public.get_my_subcontractor_thread_messages(_thread_id uuid)
returns table(id uuid, mine boolean, sender_name text, body text, created_at timestamptz)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity();
begin
  if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;
  if not exists (select 1 from public.thread_participants tp join public.message_threads mt on mt.id = tp.thread_id
                  join public.business_entities b on b.id = v_entity
                 where tp.thread_id = _thread_id and tp.user_id = v_uid and mt.tenant_id in (b.tenant_id, b.own_tenant_id)) then
    raise exception 'not_a_participant';
  end if;
  -- read up to the newest message (now() is fixed for the transaction, a reply may be later)
  update public.thread_participants tp
     set last_read_at = greatest(now(), coalesce((select max(m.created_at) from public.secure_messages m where m.thread_id = _thread_id), now()))
   where tp.thread_id = _thread_id and tp.user_id = v_uid;
  return query
  select m.id, m.sender_id = v_uid, coalesce(pr.full_name, 'Team'), public._msg_decode(m.encrypted_content), m.created_at
    from public.secure_messages m left join public.profiles pr on pr.id = m.sender_id
   where m.thread_id = _thread_id
   order by m.created_at asc
   limit 200;
end; $$;
revoke all on function public.get_my_subcontractor_thread_messages(uuid) from public, anon;
grant execute on function public.get_my_subcontractor_thread_messages(uuid) to authenticated;

-- Reply in a thread, or (no thread) start one with PRTCAS operations. That conversation is held in
-- the PRTCAS tenant with its managers as participants, so they see it in their messaging centre.
create or replace function public.send_subcontractor_message(_thread_id uuid, _body text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_thread uuid := _thread_id;
        v_tenant uuid; b record;
begin
  if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select be.tenant_id, be.own_tenant_id, coalesce(be.trading_name, be.legal_name) as name into b
    from public.business_entities be where be.id = v_entity;

  if v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, created_by)
    values (b.tenant_id, 'direct', b.name || ' — PRTCAS operations', v_uid)
    returning id, tenant_id into v_thread, v_tenant;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, v_uid, 'owner');
    insert into public.thread_participants (thread_id, user_id, role)
    select distinct v_thread, ur.user_id, 'member'
      from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
     where pr.tenant_id = b.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role) and ur.user_id <> v_uid;
  else
    select mt.tenant_id into v_tenant from public.message_threads mt
      join public.thread_participants tp on tp.thread_id = mt.id and tp.user_id = v_uid
     where mt.id = v_thread and mt.tenant_id in (b.tenant_id, b.own_tenant_id);
    if v_tenant is null then raise exception 'not_a_participant'; end if;
  end if;

  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type)
  values (v_tenant, v_thread, v_uid, public._msg_encode(btrim(_body)), 'text');
  update public.message_threads set updated_at = now() where id = v_thread;
  update public.thread_participants set last_read_at = now() where thread_id = v_thread and user_id = v_uid;
  return v_thread;
end; $$;
revoke all on function public.send_subcontractor_message(uuid, text) from public, anon;
grant execute on function public.send_subcontractor_message(uuid, text) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 7. Check-in evidence for subcontracted visits is fixed once recorded. Billing reads the check-in
--    coordinates (section 2), so they cannot be rewritten afterwards from the subcontractor's side.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.tg_lock_mirror_checkin_location()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if (old.check_in_lat is not null or old.check_in_lng is not null)
     and (new.check_in_lat is distinct from old.check_in_lat or new.check_in_lng is distinct from old.check_in_lng)
     and exists (select 1 from public.clients c where c.id = old.client_id and c.source_participant_id is not null) then
    raise exception 'checkin_location_locked';
  end if;
  return new;
end; $$;
revoke all on function public.tg_lock_mirror_checkin_location() from public, anon, authenticated;
drop trigger if exists lock_mirror_checkin_location on public.client_attendance;
create trigger lock_mirror_checkin_location before update of check_in_lat, check_in_lng on public.client_attendance
  for each row execute function public.tg_lock_mirror_checkin_location();

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 8. Service scope per client — what the subcontractor was engaged to deliver: the activated
--    onboarding request, or the job-board listing it accepted. Bookings stay within it.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.get_my_subcontractor_client_scopes()
returns table(client_id uuid, service text, funding text, schedule text, hours numeric, source text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity(); v_own uuid;
begin
  if v_entity is null then return; end if;
  select b.own_tenant_id into v_own from public.business_entities b where b.id = v_entity;
  return query
  select m.id,
         coalesce(rq.service, jl.service_summary),
         case when rq.id is not null
              then coalesce(rq.funding_detail, case rq.funding when 'ndis' then 'NDIS' when 'hcp' then 'Home Care Package'
                                                               when 'sah' then 'Support at Home' when 'chsp' then 'CHSP' else 'Other' end)
              else jl.funding_note end,
         case when rq.id is not null then rq.schedule
              else case jl.frequency when 'one_off' then 'One-off' when 'weekly' then 'Weekly'
                                     when 'fortnightly' then 'Fortnightly' when 'monthly' then 'Monthly' end end,
         case when rq.id is not null then null else jl.hours_per_visit end,
         case when rq.id is not null then 'onboarding' else 'job_board' end
    from public.clients m
    left join lateral (select r.id, r.service, r.funding, r.funding_detail, r.schedule
                         from public.sub_client_onboarding_requests r
                        where r.entity_id = v_entity and r.client_id = m.source_participant_id and r.status = 'activated'
                        order by r.decided_at desc nulls last limit 1) rq on true
    left join lateral (select l.service_summary, l.funding_note, l.frequency, l.hours_per_visit
                         from public.job_board_listings l
                        where l.filled_by_entity_id = v_entity and l.participant_id = m.source_participant_id and l.status = 'filled'
                        order by l.filled_at desc limit 1) jl on true
   where m.tenant_id = v_own and m.source_participant_id is not null and m.deleted_at is null
     and (rq.id is not null or jl.service_summary is not null);
end; $$;
revoke all on function public.get_my_subcontractor_client_scopes() from public, anon;
grant execute on function public.get_my_subcontractor_client_scopes() to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 9. Service locations (PRTCAS). Visits are billable only when geofence-verified, so PRTCAS pins
--    each subcontracted participant's location; mirrors follow (tg_sync_mirror_location).
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public._is_umbrella_manager(_tenant uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select auth.uid() is not null and _tenant = public.get_user_tenant_id(auth.uid())
     and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
          or public.has_role(auth.uid(), 'platform_admin'::app_role));
$$;
revoke all on function public._is_umbrella_manager(uuid) from public, anon, authenticated;

create or replace function public.set_participant_service_location(_client_id uuid, _latitude double precision, _longitude double precision, _radius integer default null)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select c.tenant_id into v_tenant from public.clients c
   where c.id = _client_id and c.source_participant_id is null and c.deleted_at is null;
  if v_tenant is null or not public._is_umbrella_manager(v_tenant) then raise exception 'not_authorised'; end if;
  if _latitude is null or _longitude is null or _latitude not between -90 and 90 or _longitude not between -180 and 180
     or (_radius is not null and _radius not between 25 and 2000) then
    raise exception 'invalid_location';
  end if;
  update public.clients c set latitude = _latitude, longitude = _longitude,
         geofence_radius_meters = coalesce(_radius, c.geofence_radius_meters, 100), updated_at = now()
   where c.id = _client_id;
end; $$;
revoke all on function public.set_participant_service_location(uuid, double precision, double precision, integer) from public, anon;
grant execute on function public.set_participant_service_location(uuid, double precision, double precision, integer) to authenticated;

-- Participants in the caller's (PRTCAS) tenant serviced by a subcontractor but with no location,
-- so none of those visits can be verified yet.
create or replace function public.get_subcontracted_clients_missing_location()
returns table(client_id uuid, client_name text, address text, subcontractors text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if v_tenant is null or not public._is_umbrella_manager(v_tenant) then return; end if;
  return query
  select p.id, p.name, p.address,
         string_agg(distinct coalesce(b.trading_name, b.legal_name), ', ')
    from public.clients p
    join public.clients m on m.source_participant_id = p.id and m.deleted_at is null and m.status = 'active'
    join public.business_entities b on b.own_tenant_id = m.tenant_id and b.entity_type = 'provider'
   where p.tenant_id = v_tenant and p.deleted_at is null and (p.latitude is null or p.longitude is null)
   group by p.id, p.name, p.address
   order by p.name;
end; $$;
revoke all on function public.get_subcontracted_clients_missing_location() from public, anon;
grant execute on function public.get_subcontracted_clients_missing_location() to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 10. My portals — client and family portal access for the subcontractor's own clients. Those
--     accounts belong to the participant (PRTCAS tenant), not the mirror, so they are read here.
--     Family access may be suspended / reactivated for a client currently serviced by the caller.
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.get_my_subcontractor_portal_users()
returns table(kind text, ref_id uuid, client_id uuid, client_name text, user_name text, relationship text, status text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity(); v_own uuid;
begin
  if v_entity is null then return; end if;
  select b.own_tenant_id into v_own from public.business_entities b where b.id = v_entity;
  return query
  with mine as (
    select m.id as mirror_id, m.name as mname, p.id as pid, p.user_id as puser
      from public.clients m join public.clients p on p.id = m.source_participant_id and p.deleted_at is null
     where m.tenant_id = v_own and m.deleted_at is null and m.status = 'active'
  )
  select 'client'::text, mine.mirror_id, mine.mirror_id, mine.mname, mine.mname, null::text,
         case when mine.puser is null then 'none'
              when (select au.last_sign_in_at from auth.users au where au.id = mine.puser) is null then 'invited'
              else 'active' end
    from mine
  union all
  select 'family'::text, f.id, mine.mirror_id, mine.mname, coalesce(f.name, 'Family member'), f.relationship,
         case when not coalesce(f.is_active, false) then 'suspended'
              when f.approval_status = 'pending' then 'pending'
              when f.verified_at is null then 'invited'
              else 'active' end
    from mine join public.family_portal_users f on f.client_id = mine.pid and f.revoked_at is null;
end; $$;
revoke all on function public.get_my_subcontractor_portal_users() from public, anon;
grant execute on function public.get_my_subcontractor_portal_users() to authenticated;

create or replace function public.set_subcontractor_family_access(_family_id uuid, _active boolean)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity(); v_own uuid;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  select b.own_tenant_id into v_own from public.business_entities b where b.id = v_entity;
  update public.family_portal_users f set is_active = _active, updated_at = now()
   where f.id = _family_id and f.revoked_at is null
     and exists (select 1 from public.clients m
                  where m.source_participant_id = f.client_id and m.tenant_id = v_own
                    and m.deleted_at is null and m.status = 'active');
  if not found then raise exception 'not_authorised'; end if;
end; $$;
revoke all on function public.set_subcontractor_family_access(uuid, boolean) from public, anon;
grant execute on function public.set_subcontractor_family_access(uuid, boolean) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 11. Messages — start a conversation with one of the subcontractor's own workers (their login is
--     in the subcontractor's tenant, so they read and answer it in the worker app's messages).
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
create or replace function public.start_subcontractor_worker_thread(_employee_id uuid, _body text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_own uuid;
        v_worker uuid; v_name text; v_thread uuid;
begin
  if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select b.own_tenant_id into v_own from public.business_entities b where b.id = v_entity;
  select e.user_id, e.full_name into v_worker, v_name from public.employees e
   where e.id = _employee_id and e.tenant_id = v_own and e.is_active and e.deleted_at is null;
  if v_worker is null then raise exception 'worker_has_no_login'; end if;
  if v_worker = v_uid then raise exception 'not_authorised'; end if;

  -- reuse the existing one-to-one conversation with this worker
  select mt.id into v_thread from public.message_threads mt
   where mt.tenant_id = v_own and mt.thread_type = 'direct'
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_uid)
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_worker)
     and (select count(*) from public.thread_participants a where a.thread_id = mt.id) = 2
   order by mt.updated_at desc limit 1;
  if v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, created_by)
    values (v_own, 'direct', v_name, v_uid) returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, v_uid, 'owner'), (v_thread, v_worker, 'member');
  end if;
  return public.send_subcontractor_message(v_thread, _body);
end; $$;
revoke all on function public.start_subcontractor_worker_thread(uuid, text) from public, anon;
grant execute on function public.start_subcontractor_worker_thread(uuid, text) to authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════════
-- 12. Accounting integrations — invoices to PRTCAS post to the subcontractor's own accounting
--     software as draft sales invoices (customer: PRTCAS) once PRTCAS has priced every visit on
--     them. Read and marked by the accounting-sync edge function (service role only).
-- ═════════════════════════════════════════════════════════════════════════════════════════════════
alter table public.subcontractor_invoices
  add column if not exists external_id text,
  add column if not exists external_provider text;

create or replace function public.accounting_subcontractor_invoices_to_push(_tenant_id uuid, _limit integer default 25)
returns table(id uuid, invoice_number text, contact_name text, issued_date date, due_date date, lines jsonb)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  return query
  select si.id, si.invoice_number, ut.name, si.submitted_at::date, (si.submitted_at::date + 14),
         jsonb_agg(jsonb_build_object(
           'description', format('%s · %s · %s', coalesce(c.service_type, 'Service'), coalesce(mc.name, 'Client'), to_char(c.shift_date, 'DD Mon YYYY')),
           'quantity', coalesce(nullif(c.hours, 0), 1),
           'unit_price', round(pr.gross_amount / coalesce(nullif(c.hours, 0), 1), 2),
           'gst_treatment', null) order by c.shift_date, c.created_at)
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

create or replace function public.mark_subcontractor_invoice_synced(_invoice_id uuid, _external_id text, _provider text)
returns void language sql security definer set search_path to 'public', 'pg_catalog' as $$
  update public.subcontractor_invoices si set external_id = _external_id, external_provider = _provider, updated_at = now()
   where si.id = _invoice_id and si.external_id is null;
$$;
revoke all on function public.mark_subcontractor_invoice_synced(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_subcontractor_invoice_synced(uuid, text, text) to service_role;
