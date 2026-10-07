-- BR-1 space rework, step 1: the /provider-portal/* workspace works for a PRTCAS-managed space.
--
-- One set of read functions serves both kinds of subcontractor:
--   * legacy: an own workspace tenant with mirror clients (unchanged behaviour);
--   * space (owner decision 2): no tenant — clients are the PRTCAS clients allocated to it, workers and shifts are
--     the PRTCAS-held rows partitioned by subcontractor_entity_id (20261002020700).
-- The frontend reads through these instead of tenant-scoped table queries, so a tenant-less space owner gets its
-- own clients / shifts / workers / notes and nothing else.

-- The subcontractor the caller manages: a legacy workspace (as before) or an approved space.
create or replace function public._my_subcontractor_entity()
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select b.id
    from public.business_entities b
   where b.entity_type = 'provider' and b.exited_at is null
     and ((b.own_tenant_id is not null
           and (exists (select 1 from public.business_entity_members m
                         where m.entity_id = b.id and m.user_id = auth.uid() and m.active and m.role in ('owner', 'admin'))
                or (b.own_tenant_id = public.get_user_tenant_id(auth.uid())
                    and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)))))
       or (b.own_tenant_id is null and b.space_activated_at is not null
           and exists (select 1 from public.business_entity_members m
                        where m.entity_id = b.id and m.user_id = auth.uid() and m.active and m.role in ('owner', 'admin'))))
   order by (exists (select 1 from public.business_entity_members m
                      where m.entity_id = b.id and m.user_id = auth.uid() and m.active)) desc, b.created_at
   limit 1;
$$;
revoke all on function public._my_subcontractor_entity() from public, anon;
grant execute on function public._my_subcontractor_entity() to authenticated;   -- storage policies evaluate it

-- What the workspace shell needs to know.
create or replace function public.get_my_subcontractor_context()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity(); e public.business_entities;
begin
  if v_entity is null then return null; end if;
  select * into e from public.business_entities where id = v_entity;
  return jsonb_build_object('entity_id', e.id, 'name', coalesce(e.trading_name, e.legal_name),
                            'mode', case when e.own_tenant_id is null then 'space' else 'tenant' end, 'status', e.status);
end; $$;
revoke all on function public.get_my_subcontractor_context() from public, anon;
grant execute on function public.get_my_subcontractor_context() to authenticated;

-- The subcontractor's clients: (id it books against, the PRTCAS participant it stands for).
create or replace function public._sub_client_pairs(_entity_id uuid)
returns table(client_id uuid, participant_id uuid)
language sql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
  select m.id, m.source_participant_id
    from public.business_entities b join public.clients m on m.tenant_id = b.own_tenant_id
   where b.id = _entity_id and b.own_tenant_id is not null and m.source_participant_id is not null and m.deleted_at is null
  union all
  select pa.participant_id, pa.participant_id
    from public.business_entities b join ndis.provider_allocations pa on pa.provider_id = b.provider_id and pa.status = 'active'
   where b.id = _entity_id and b.own_tenant_id is null;
$$;
revoke all on function public._sub_client_pairs(uuid) from public, anon, authenticated;

create or replace function public.get_my_sub_clients()
returns table(id uuid, name text, status text, segment text, suburb text, source_participant_id uuid, has_location boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select c.id, c.name, c.status::text, c.segment::text, c.city, p.participant_id, (c.latitude is not null and c.longitude is not null)
    from public._sub_client_pairs(v_entity) p join public.clients c on c.id = p.client_id and c.deleted_at is null
   order by c.name;
end; $$;
revoke all on function public.get_my_sub_clients() from public, anon;
grant execute on function public.get_my_sub_clients() to authenticated;

-- Shifts for those clients that belong to this subcontractor (legacy: its tenant; space: its partition).
create or replace function public._sub_shift_ids(_entity_id uuid)
returns setof uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select s.id from public.business_entities b join public.client_shifts s on s.tenant_id = b.own_tenant_id
   where b.id = _entity_id and b.own_tenant_id is not null
  union all
  select s.id from public.client_shifts s join public.business_entities b on b.id = s.subcontractor_entity_id
   where b.id = _entity_id and b.own_tenant_id is null;
$$;
revoke all on function public._sub_shift_ids(uuid) from public, anon, authenticated;

create or replace function public.get_my_sub_shifts(_client_ids uuid[] default null)
returns table(id uuid, client_id uuid, employee_id uuid, shift_date date, start_time text, end_time text, status text, service_type text,
              ndis_support_item_number text, segment text, is_recurring boolean, recurrence_pattern text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select s.id, s.client_id, s.employee_id, s.shift_date, s.start_time::text, s.end_time::text, s.status::text, s.service_type::text,
         s.ndis_support_item_number::text, s.segment::text, s.is_recurring, s.recurrence_pattern::text
    from public.client_shifts s
   where s.id in (select public._sub_shift_ids(v_entity))
     and s.client_id in (select p.client_id from public._sub_client_pairs(v_entity) p)
     and (_client_ids is null or s.client_id = any(_client_ids))
     and s.shift_date >= current_date - 60
   order by s.shift_date desc
   limit 500;
end; $$;
revoke all on function public.get_my_sub_shifts(uuid[]) from public, anon;
grant execute on function public.get_my_sub_shifts(uuid[]) to authenticated;

create or replace function public._sub_worker_ids(_entity_id uuid)
returns setof uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select w.id from public.business_entities b join public.employees w on w.tenant_id = b.own_tenant_id
   where b.id = _entity_id and b.own_tenant_id is not null and w.deleted_at is null
  union all
  select w.id from public.employees w join public.business_entities b on b.id = w.subcontractor_entity_id
   where b.id = _entity_id and b.own_tenant_id is null and w.deleted_at is null;
$$;
revoke all on function public._sub_worker_ids(uuid) from public, anon, authenticated;

create or replace function public.get_my_sub_workers()
returns table(id uuid, full_name text, "position" text, user_id uuid, email text, screening_state text, screening_expiry date, check_number text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select w.id, w.full_name, w.position::text, w.user_id, w.email,
         sr.state::text, sr.expiry_date, sr.check_number
    from public.employees w
    left join lateral (select r.state, r.expiry_date, r.check_number from public.screening_records r
                        where r.employee_id = w.id order by r.expiry_date desc nulls last limit 1) sr on true
   where w.id in (select public._sub_worker_ids(v_entity)) and w.is_active
   order by w.full_name;
end; $$;
revoke all on function public.get_my_sub_workers() from public, anon;
grant execute on function public.get_my_sub_workers() to authenticated;

-- Workers' app logins for My portals: pending (unused, unexpired) invites per worker.
create or replace function public.get_my_sub_worker_logins()
returns table(employee_id uuid, full_name text, user_id uuid, email text, invite_pending boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select w.id, w.full_name, w.user_id, w.email,
         exists (select 1 from public.worker_mobile_invites i where i.employee_id = w.id and i.used_at is null and i.expires_at > now())
    from public.employees w
   where w.id in (select public._sub_worker_ids(v_entity)) and w.is_active
   order by w.full_name;
end; $$;
revoke all on function public.get_my_sub_worker_logins() from public, anon;
grant execute on function public.get_my_sub_worker_logins() to authenticated;

create or replace function public.get_my_sub_care_notes(_client_ids uuid[] default null)
returns table(id uuid, shift_id uuid, client_id uuid, employee_id uuid, note_type text, content text, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select n.id, n.shift_id, n.client_id, n.employee_id, n.note_type::text, n.content, n.created_at
    from public.shift_notes n
   where n.shift_id in (select public._sub_shift_ids(v_entity))
     and (_client_ids is null or n.client_id = any(_client_ids))
   order by n.created_at desc
   limit 200;
end; $$;
revoke all on function public.get_my_sub_care_notes(uuid[]) from public, anon;
grant execute on function public.get_my_sub_care_notes(uuid[]) to authenticated;

-- Scopes and visits, now for both kinds.
create or replace function public.get_my_subcontractor_client_scopes()
returns table(client_id uuid, service text, funding text, schedule text, hours numeric, source text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select m.client_id,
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
    from public._sub_client_pairs(v_entity) m
    left join lateral (select r.id, r.service, r.funding, r.funding_detail, r.schedule
                         from public.sub_client_onboarding_requests r
                        where r.entity_id = v_entity and r.client_id = m.participant_id and r.status = 'activated'
                        order by r.decided_at desc nulls last limit 1) rq on true
    left join lateral (select l.service_summary, l.funding_note, l.frequency, l.hours_per_visit
                         from public.job_board_listings l
                        where l.filled_by_entity_id = v_entity and l.participant_id = m.participant_id and l.status = 'filled'
                        order by l.filled_at desc limit 1) jl on true
   where (rq.id is not null or jl.service_summary is not null);
end; $$;

create or replace function public.get_my_subcontractor_visits()
returns table(shift_id uuid, checked_in_at timestamptz, checked_out_at timestamptz, geofence text,
              claim_status text, invoice_number text, invoice_status text, amount numeric, amount_is_estimate boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  select s.id,
         att.check_in, att.check_out,
         case when att.check_in is null and s.status <> 'completed' then null else public._sub_visit_geofence(s.id) end,
         c.status, si.invoice_number, si.status,
         coalesce(pr.gross_amount, c.est_amount),
         (pr.gross_amount is null)
    from public.client_shifts s
    left join lateral (select a.check_in, a.check_out from public.client_attendance a
                        where a.shift_id = s.id and a.check_in is not null order by a.check_in desc limit 1) att on true
    left join public.subcontractor_shift_claims c on c.shift_id = s.id
    left join public.subcontractor_invoices si on si.id = c.sub_invoice_id
    left join public.provider_remittances pr on pr.id = c.remittance_id
   where s.id in (select public._sub_shift_ids(v_entity))
     and s.client_id in (select p.client_id from public._sub_client_pairs(v_entity) p)
     and s.shift_date >= current_date - 60
   order by s.shift_date desc
   limit 500;
end; $$;

-- Job board offers reach approved spaces as well as legacy workspaces.
CREATE OR REPLACE FUNCTION public.decide_job_listing(
  _listing_id uuid, _approve boolean, _consent_confirmed boolean DEFAULT false,
  _notes text DEFAULT NULL, _respond_days integer DEFAULT 3
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); l public.job_board_listings%ROWTYPE; v_offers integer := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT * INTO l FROM public.job_board_listings WHERE id = _listing_id FOR UPDATE;
  IF l.id IS NULL THEN RAISE EXCEPTION 'listing_not_found'; END IF;
  IF NOT public._is_participant_coordinator(l.participant_id, v_uid) THEN RAISE EXCEPTION 'not_coordinator'; END IF;
  IF l.status <> 'pending_approval' THEN RAISE EXCEPTION 'already_decided'; END IF;

  IF NOT _approve THEN
    IF coalesce(btrim(_notes), '') = '' THEN RAISE EXCEPTION 'reason_required'; END IF;
    UPDATE public.job_board_listings
       SET status = 'rejected', decided_by = v_uid, decided_at = now(), decision_notes = btrim(_notes)
     WHERE id = _listing_id;
    RETURN jsonb_build_object('status', 'rejected', 'offers', 0);
  END IF;

  IF NOT coalesce(_consent_confirmed, false) THEN RAISE EXCEPTION 'consent_required'; END IF;
  IF _respond_days IS NULL OR _respond_days NOT BETWEEN 1 AND 14 THEN RAISE EXCEPTION 'invalid_respond_days'; END IF;

  UPDATE public.job_board_listings
     SET status = 'open', decided_by = v_uid, decided_at = now(), decision_notes = nullif(btrim(_notes), ''),
         consent_confirmed_at = now(), respond_by = (now() AT TIME ZONE 'Australia/Sydney')::date + _respond_days
   WHERE id = _listing_id;

  INSERT INTO public.job_board_offers (listing_id, tenant_id, entity_id)
  SELECT l.id, l.tenant_id, b.id
    FROM public.business_entities b
   WHERE b.tenant_id = l.tenant_id AND b.entity_type = 'provider' AND b.status = 'active'
     AND b.provider_id IS NOT NULL AND (b.own_tenant_id IS NOT NULL OR b.space_activated_at IS NOT NULL) AND b.exited_at IS NULL  -- BR-1: spaces get offers too
     AND b.id IS DISTINCT FROM l.exclude_entity_id
     AND NOT EXISTS (SELECT 1 FROM ndis.provider_allocations a
                      WHERE a.provider_id = b.provider_id AND a.participant_id = l.participant_id AND a.status = 'active')
  ON CONFLICT (listing_id, entity_id) DO NOTHING;
  GET DIAGNOSTICS v_offers = ROW_COUNT;
  RETURN jsonb_build_object('status', 'open', 'offers', v_offers);
END; $$;

