-- NDIS numbers: every decrypt is audit-logged, lookups normalise their input, and the lookups that
-- link a form / care plan / family member to a participant actually work.
--
-- Found:
--   * svc_client_pii (print-document), svc_proda_claim_ndis (submit-proda-claims) and
--     match_clients_by_pii (family-verify) decrypted NDIS numbers with no audit_logs entry —
--     only decrypt_client_pii logged.
--   * resolve_client_by_ndis let any 'employee' test whether a number belongs to a participant,
--     unlogged, and decrypted every client row in the tenant per call.
--   * submit-form linked forms to participants via resolve_client_by_ndis using the SERVICE
--     ROLE, where auth.uid() is NULL → no tenant → always NULL. The link never worked.
--   * Every lookup compared btrim(input) with the stored value, so "43 123 4567" or
--     "431-234-567" never matched — and rows encrypted before the write trigger began stripping
--     spaces hold "43 123 4567" themselves. Both sides are normalised now.
--   * Bulk NDIA export decrypted one client per round trip and silently fell back to '' on a
--     failed decrypt, so a file could go out with blank NDIS numbers.

-- ── 1. one normaliser for every lookup (mirrors the write trigger + client-schema.ts) ──────────
create or replace function public.normalize_ndis(_v text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case when regexp_replace(coalesce(_v, ''), '[\s\-]', '', 'g') ~ '^43\d{7}$'
              then regexp_replace(_v, '[\s\-]', '', 'g') end;
$$;
grant execute on function public.normalize_ndis(text) to authenticated, service_role;

-- ── 2. service-role decrypts are logged ─────────────────────────────────────────────────────
create or replace function public.svc_client_pii(_client_id uuid)
returns table(ndis_number text, aged_care_number text)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare k text := public._pii_key(); v_tenant uuid;
begin
  select c.tenant_id into v_tenant from public.clients c where c.id = _client_id;
  if v_tenant is null then return; end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, null, 'client_pii_decrypt', 'clients', _client_id, jsonb_build_object('via', 'svc_client_pii'));
  return query
  select case when c.ndis_number_enc is not null then pgp_sym_decrypt(c.ndis_number_enc, k) else c.ndis_number end,
         case when c.aged_care_number_enc is not null then pgp_sym_decrypt(c.aged_care_number_enc, k) else c.aged_care_number end
    from public.clients c where c.id = _client_id;
end; $$;
revoke all on function public.svc_client_pii(uuid) from public, anon, authenticated;
grant execute on function public.svc_client_pii(uuid) to service_role;

create or replace function public.svc_proda_claim_ndis(_ids uuid[])
returns table(id uuid, ndis_number text)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare k text := public._pii_key();
begin
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  select q.tenant_id, null, 'claim_ndis_decrypt', 'proda_claim_queue',
         jsonb_build_object('via', 'svc_proda_claim_ndis', 'claim_ids', jsonb_agg(q.id), 'count', count(*))
    from public.proda_claim_queue q where q.id = any(_ids) group by q.tenant_id;
  return query
  select q.id, case when q.ndis_number_enc is not null then pgp_sym_decrypt(q.ndis_number_enc, k) else q.ndis_number end
    from public.proda_claim_queue q where q.id = any(_ids);
end; $$;
revoke all on function public.svc_proda_claim_ndis(uuid[]) from public, anon, authenticated;
grant execute on function public.svc_proda_claim_ndis(uuid[]) to service_role;

-- family-verify: normalised input; each matched participant is logged (a match reveals that the
-- number belongs to them).
create or replace function public.match_clients_by_pii(_ndis text, _aged text)
returns table(id uuid, name text, date_of_birth date, address text, tenant_id uuid, segment text)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare k text := public._pii_key(); v_ndis text := public.normalize_ndis(_ndis); v_aged text := nullif(btrim(coalesce(_aged, '')), '');
begin
  if v_ndis is null and v_aged is null then return; end if;
  return query
  with m as (
    select c.id, c.name, c.date_of_birth, c.address, c.tenant_id, c.segment
      from public.clients c
     where c.status = 'active' and c.deleted_at is null
       and (v_ndis is null or (c.ndis_number_enc is not null and public.normalize_ndis(pgp_sym_decrypt(c.ndis_number_enc, k)) = v_ndis))
       and (v_aged is null or (c.aged_care_number_enc is not null and pgp_sym_decrypt(c.aged_care_number_enc, k) = v_aged))
  ), logged as (
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    select m.tenant_id, null, 'client_pii_match', 'clients', m.id, jsonb_build_object('via', 'match_clients_by_pii')
      from m
    returning 1
  )
  select m.* from m;
end; $$;
revoke all on function public.match_clients_by_pii(text, text) from public, anon, authenticated;
grant execute on function public.match_clients_by_pii(text, text) to service_role;

-- ── 3. participant linking by NDIS number ───────────────────────────────────────────────────
create or replace function public._resolve_client_by_ndis(_tenant_id uuid, _ndis text)
returns uuid language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_ndis text := public.normalize_ndis(_ndis); k text; v_id uuid;
begin
  if v_ndis is null or _tenant_id is null then return null; end if;
  k := public._pii_key();
  select c.id into v_id from public.clients c
   where c.tenant_id = _tenant_id and c.deleted_at is null and c.ndis_number_enc is not null
     and public.normalize_ndis(pgp_sym_decrypt(c.ndis_number_enc, k)) = v_ndis
   order by (c.status = 'active') desc, c.created_at
   limit 1;
  return v_id;
end; $$;
revoke all on function public._resolve_client_by_ndis(uuid, text) from public, anon, authenticated;

-- Staff (care-plan upload): managers and admins only — a worker could otherwise test which
-- participant a number belongs to. Logged when it matches.
create or replace function public.resolve_client_by_ndis(_ndis text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_id uuid;
begin
  if v_tenant is null then return null; end if;
  if not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)
          or public.has_role(v_uid, 'manager'::app_role)) then
    return null;
  end if;
  v_id := public._resolve_client_by_ndis(v_tenant, _ndis);
  if v_id is not null then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'client_ndis_lookup', 'clients', v_id, jsonb_build_object('via', 'resolve_client_by_ndis'));
  end if;
  return v_id;
end; $$;
revoke all on function public.resolve_client_by_ndis(text) from public, anon;
grant execute on function public.resolve_client_by_ndis(text) to authenticated;

-- Service role (submit-form public intake): the tenant is explicit, since there is no session.
create or replace function public.svc_resolve_client_by_ndis(_tenant_id uuid, _ndis text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_id uuid := public._resolve_client_by_ndis(_tenant_id, _ndis);
begin
  if v_id is not null then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (_tenant_id, null, 'client_ndis_lookup', 'clients', v_id, jsonb_build_object('via', 'svc_resolve_client_by_ndis'));
  end if;
  return v_id;
end; $$;
revoke all on function public.svc_resolve_client_by_ndis(uuid, text) from public, anon, authenticated;
grant execute on function public.svc_resolve_client_by_ndis(uuid, text) to service_role;

-- ── 4. batched decrypt for the NDIA bulk export ──────────────────────────────────────────────
-- Same gate as decrypt_client_pii (manager+, own tenant); one audit row per participant so the
-- trail stays 1:1. Clients outside the caller's tenant are simply absent from the result.
create or replace function public.decrypt_clients_ndis(_client_ids uuid[])
returns table(client_id uuid, ndis_number text)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); k text;
begin
  if v_tenant is null or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)
                             or public.has_role(v_uid, 'manager'::app_role)) then
    return;
  end if;
  k := public._pii_key();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  select v_tenant, v_uid, 'client_pii_decrypt', 'clients', c.id, jsonb_build_object('via', 'decrypt_clients_ndis')
    from public.clients c where c.id = any(_client_ids) and c.tenant_id = v_tenant;
  return query
  -- Normalised, so a number stored with spaces (before the write trigger stripped them) exports
  -- cleanly; a stored value that isn't a valid NDIS number comes back NULL and blocks the export.
  select c.id, case when c.ndis_number_enc is not null then public.normalize_ndis(pgp_sym_decrypt(c.ndis_number_enc, k)) end
    from public.clients c where c.id = any(_client_ids) and c.tenant_id = v_tenant;
end; $$;
revoke all on function public.decrypt_clients_ndis(uuid[]) from public, anon;
grant execute on function public.decrypt_clients_ndis(uuid[]) to authenticated;
