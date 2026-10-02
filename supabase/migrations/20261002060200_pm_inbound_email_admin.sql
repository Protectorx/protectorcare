-- G4: the PRTCAS admin card for plan-manager email intake (API & integrations → "Plan-manager invoice
-- email intake"). set_platform_inbound_email existed with no caller; the card reads the state through
-- get_platform_inbound_email() and changes it through set_platform_inbound_email().
--
-- Who: PRTCAS operators (is_prtcas_operator: platform admins, and company admins of the PRTCAS umbrella
-- tenant) — the same people every other PRTCAS-only admin page is for. Auditors never change it.
-- The inbound domain is an open owner decision, so nothing is seeded: intake stays off and the domain
-- empty until an operator enters it. Every change is written to the audit log (when the operator has
-- an organisation to file it under).

create or replace function public.set_platform_inbound_email(_domain text, _enabled boolean)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_domain text := nullif(lower(btrim(coalesce(_domain, ''))), '');
        v_old public.platform_inbound_email%rowtype; v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public.is_prtcas_operator(v_uid) then raise exception 'not_authorised'; end if;
  if coalesce(_enabled, false) and v_domain is null then raise exception 'domain_required'; end if;
  if v_domain is not null and v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then
    raise exception 'invalid_domain';
  end if;
  select * into v_old from public.platform_inbound_email where singleton;
  insert into public.platform_inbound_email (singleton, domain, enabled, updated_by, updated_at)
  values (true, v_domain, coalesce(_enabled, false), v_uid, now())
  on conflict (singleton) do update set domain = excluded.domain, enabled = excluded.enabled,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is not null then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (v_tenant, v_uid, 'platform_inbound_email_changed', 'platform_inbound_email', null,
            case when v_old.singleton is null then null else jsonb_build_object('domain', v_old.domain, 'enabled', v_old.enabled) end,
            jsonb_build_object('domain', v_domain, 'enabled', coalesce(_enabled, false)));
  end if;
end; $$;
revoke all on function public.set_platform_inbound_email(text, boolean) from public, anon;
grant execute on function public.set_platform_inbound_email(text, boolean) to authenticated;

-- The card's read: current switch, domain, who last changed it, and how many firms have an address.
create or replace function public.get_platform_inbound_email()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); s public.platform_inbound_email%rowtype; v_name text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if not public.is_prtcas_operator(v_uid) then raise exception 'not_authorised'; end if;
  select * into s from public.platform_inbound_email where singleton;
  if s.updated_by is not null then select full_name into v_name from public.profiles where id = s.updated_by; end if;
  return jsonb_build_object(
    'configured', s.singleton is not null,
    'domain', s.domain,
    'enabled', coalesce(s.enabled, false),
    'updated_at', case when s.singleton is null then null else s.updated_at end,
    'updated_by_name', v_name,
    'firm_mailboxes', (select count(*) from public.pm_intake_mailboxes));
end; $$;
revoke all on function public.get_platform_inbound_email() from public, anon;
grant execute on function public.get_platform_inbound_email() to authenticated;
