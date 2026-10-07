-- Pay slips carry the provider's logo once the provider is verified (G10).
--
-- get_tenant_branding (20260928130000) answers for the signed-in user's own tenant, so the pay slip
-- functions — which run as the service role, for the phone's PIN session and for pay-day email —
-- can't call it. The body moves into _tenant_branding(_tenant), which only the service role may
-- call; get_tenant_branding returns exactly what it did before, through it.

create or replace function public._tenant_branding(_tenant uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select jsonb_build_object(
      'name', t.name, 'legal_name', t.legal_name,
      'registration_number', (select r.registration_number from public.tenant_registrations r
                               where r.tenant_id = t.id and r.registration_number is not null
                               order by (r.program = 'ndis') desc, r.created_at limit 1),
      'logo_url', (select nullif(btrim(s.logo_url), '') from public.invoice_settings s where s.tenant_id = t.id),
      'brand_color', (select nullif(btrim(s.brand_color), '') from public.invoice_settings s where s.tenant_id = t.id),
      'verified', exists (select 1 from public.tenant_registrations r
                           where r.tenant_id = t.id and r.status = 'registered' and r.verified_at is not null)
                  or coalesce(t.is_platform, false))
    from public.tenants t where t.id = _tenant;
$$;
revoke all on function public._tenant_branding(uuid) from public, anon, authenticated;
grant execute on function public._tenant_branding(uuid) to service_role;

create or replace function public.get_tenant_branding()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  return public._tenant_branding(public.get_user_tenant_id(v_uid));
end; $$;
revoke all on function public.get_tenant_branding() from public, anon;
grant execute on function public.get_tenant_branding() to authenticated;
