-- G14: white-label on printed documents.
--
-- get_document_branding(_entity_id) is what a printed document puts in its header:
--   * no entity: the caller's own organisation (same fields as get_tenant_branding()).
--   * an entity (a plan-management or coordination firm the caller is an active member of): that firm's
--     name, and its logo only when the firm runs its own verified ProtectorCare organisation
--     (business_entities.own_tenant_id). A member of a firm never gets another organisation's logo.
-- show_logo is true only when the organisation is verified AND has an https logo — the White-label page
-- says branding reaches workers and clients only once the provider is verified.

create or replace function public._branding_for_tenant(_tenant uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select jsonb_build_object(
      'name', t.name,
      'logo_url', l.logo_url,
      'verified', v.verified,
      'show_logo', v.verified and l.logo_url is not null)
    from public.tenants t
    cross join lateral (select (select nullif(btrim(s.logo_url), '') from public.invoice_settings s where s.tenant_id = t.id) as raw) r
    cross join lateral (select case when r.raw ~ '^https://' then r.raw end as logo_url) l
    cross join lateral (select (exists (select 1 from public.tenant_registrations x
                                         where x.tenant_id = t.id and x.status = 'registered' and x.verified_at is not null)
                                or coalesce(t.is_platform, false)) as verified) v
   where t.id = _tenant;
$$;
revoke all on function public._branding_for_tenant(uuid) from public, anon, authenticated;

create or replace function public.get_document_branding(_entity_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); b public.business_entities; v jsonb;
begin
  if v_uid is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  if _entity_id is null then
    v := public._branding_for_tenant(public.get_user_tenant_id(v_uid));
    if v is null then raise exception 'no_tenant'; end if;
    return v;
  end if;
  select * into b from public.business_entities e where e.id = _entity_id;
  if b.id is null or not exists (select 1 from public.business_entity_members m
                                  where m.entity_id = b.id and m.user_id = v_uid and m.active) then
    raise exception 'not_found';
  end if;
  v := case when b.own_tenant_id is not null then public._branding_for_tenant(b.own_tenant_id) end;
  return jsonb_build_object(
    'name', coalesce(nullif(btrim(b.trading_name), ''), b.legal_name),
    'logo_url', case when coalesce((v->>'show_logo')::boolean, false) then v->>'logo_url' end,
    'verified', coalesce((v->>'verified')::boolean, false),
    'show_logo', coalesce((v->>'show_logo')::boolean, false));
end; $$;
revoke all on function public.get_document_branding(uuid) from public, anon;
grant execute on function public.get_document_branding(uuid) to authenticated;
