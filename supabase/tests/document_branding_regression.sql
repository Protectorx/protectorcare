-- G14 printed-document white-label (20261002050100). Runs in CI against a database built from
-- migrations; rolled back.
--   B1 an unverified organisation's logo is not offered for printing; once verified it is
--   B2 a non-https logo is never offered
--   B3 a firm member gets the firm's name and its own verified organisation's logo
--   B4 a firm without its own organisation prints name only; a non-member is refused

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_firm_t uuid; v_u uuid; v_m uuid; v_out uuid; v_e uuid; v_e2 uuid; j jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('Brand Org', 'bo-' || substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('Firm Org', 'fo-' || substr(md5(random()::text),1,8)) returning id into v_firm_t;
  v_u := gen_random_uuid(); v_m := gen_random_uuid(); v_out := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'db-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_u, v_m, v_out]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_u, v_t, 'Staff'), (v_m, v_t, 'Firm Member'), (v_out, v_t, 'Outsider')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.invoice_settings (tenant_id, logo_url) values (v_t, 'https://cdn.example.test/brand.png')
    on conflict (tenant_id) do update set logo_url = excluded.logo_url;
  insert into public.invoice_settings (tenant_id, logo_url) values (v_firm_t, 'https://cdn.example.test/firm.png')
    on conflict (tenant_id) do update set logo_url = excluded.logo_url;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_firm_t, 'ndis', 'registered', now());
  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, status, own_tenant_id)
  values (v_t, 'plan_management', 'Firm Pty Ltd', 'Firm PM', 'active', v_firm_t) returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status)
  values (v_t, 'plan_management', 'Loose Firm Pty Ltd', 'active') returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role) values (v_e, v_m, 'member'), (v_e2, v_m, 'member');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_u, 'role', 'authenticated')::text, true);
  j := public.get_document_branding(null);
  if (j->>'show_logo')::boolean or j->>'name' <> 'Brand Org' then fails := fails || '[B1a unverified logo offered: ' || j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  perform set_config('role', 'authenticated', true);
  j := public.get_document_branding(null);
  if not (j->>'show_logo')::boolean or j->>'logo_url' <> 'https://cdn.example.test/brand.png' then fails := fails || '[B1b verified logo missing: ' || j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  update public.invoice_settings set logo_url = 'javascript:alert(1)' where tenant_id = v_t;
  perform set_config('role', 'authenticated', true);
  j := public.get_document_branding(null);
  if (j->>'show_logo')::boolean or j->>'logo_url' is not null then fails := fails || '[B2 non-https logo offered] '; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_m, 'role', 'authenticated')::text, true);
  j := public.get_document_branding(v_e);
  if j->>'name' <> 'Firm PM' or j->>'logo_url' <> 'https://cdn.example.test/firm.png' then fails := fails || '[B3 firm branding: ' || j::text || '] '; end if;
  j := public.get_document_branding(v_e2);
  if j->>'name' <> 'Loose Firm Pty Ltd' or (j->>'show_logo')::boolean or j->>'logo_url' is not null then fails := fails || '[B4a loose firm: ' || j::text || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_out, 'role', 'authenticated')::text, true);
  begin perform public.get_document_branding(v_e); fails := fails || '[B4b non-member got firm branding] ';
  exception when others then if sqlerrm <> 'not_found' then fails := fails || '[B4b ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails <> '' then raise exception 'FAIL document branding: %', fails; end if;
  raise notice 'PASS document branding (B1-B4)';
end $$;

rollback;
