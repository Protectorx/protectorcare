-- Consent-to-share invariants (Phase 3 slice 2). Runs in CI against a database built from migrations.
--
-- These pin the two properties that make a consent record worth having:
--   * it is EVIDENCE — nobody can edit or delete it, so it still means something later;
--   * it is SPECIFIC — it names who and what, and an unnamed category is not consented to.
--
-- Plus the one that stops the whole thing being decorative: a referrer ticking a box on a public form
-- must never satisfy the activation gate.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_tenant uuid; v_client uuid; v_user uuid; v_id uuid; n int; fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Consent Test Co', 'consent-test-' || substr(md5(random()::text), 1, 8), 'starter')
  returning id into v_tenant;

  insert into auth.users (id, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, aud, role)
  values (gen_random_uuid(), 'consent-test-' || substr(md5(random()::text),1,8) || '@example.test',
          crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated')
  returning id into v_user;

  insert into public.profiles (id, tenant_id, full_name) values (v_user, v_tenant, 'Consent Tester')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  -- user_roles has NO tenant_id column — the role is scoped by the profile's tenant, not by the
  -- role row. Naming a column that does not exist is how this suite failed its first CI run.
  insert into public.user_roles (user_id, role) values (v_user, 'company_admin')
  on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status)
  values (v_tenant, 'Consent Test Participant', 'ndis', 'active')
  returning id into v_client;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub', v_user, 'role', 'authenticated')::text, true);

  -- ---- C1: a consent can be recorded ------------------------------------
  v_id := public.grant_client_consent(
    v_client, 'share_information', array['health_information'], 'plan_manager',
    null, 'Acme Plan Management', 'invoice processing');
  if v_id is null then fails := fails || coalesce('[C1 grant_client_consent returned null] ', '[consent_regression.sql:47 failure (message had a NULL part)]'); end if;

  -- ---- C2: scope is honoured, and silence is not consent -----------------
  if not coalesce(public.has_active_consent(v_client, 'share_information', 'health_information', 'plan_manager'), false) then
    fails := fails || coalesce('[C2a a consented category reads as not consented] ', '[consent_regression.sql:51 failure (message had a NULL part)]');
  end if;
  if public.has_active_consent(v_client, 'share_information', 'financial', 'plan_manager') then
    fails := fails || coalesce('[C2b an UNNAMED category counts as consented — silence must not be consent] ', '[consent_regression.sql:54 failure (message had a NULL part)]');
  end if;
  if public.has_active_consent(v_client, 'share_information', 'health_information', 'family') then
    fails := fails || coalesce('[C2c consent leaks to a party it was not given for] ', '[consent_regression.sql:57 failure (message had a NULL part)]');
  end if;

  -- ---- C3: the record is evidence — no edits, no deletes -----------------
  update public.client_consents set purpose = 'tampered', scope = '{}' where id = v_id;
  get diagnostics n = row_count;
  if n <> 0 then fails := fails || coalesce('[C3a a consent row was EDITABLE — it is not evidence] ', '[consent_regression.sql:63 failure (message had a NULL part)]'); end if;

  delete from public.client_consents where id = v_id;
  get diagnostics n = row_count;
  if n <> 0 then fails := fails || coalesce('[C3b a consent row was DELETABLE — it is not evidence] ', '[consent_regression.sql:67 failure (message had a NULL part)]'); end if;

  -- ---- C4: withdrawal is recorded, reasoned, and one-way -----------------
  begin
    perform public.revoke_client_consent(v_id, '  ');
    fails := fails || coalesce('[C4a a withdrawal with no reason was accepted] ', '[consent_regression.sql:72 failure (message had a NULL part)]');
  exception when others then null;
  end;

  perform public.revoke_client_consent(v_id, 'Withdrawn at plan review');
  if public.has_active_consent(v_client, 'share_information', 'health_information', 'plan_manager') then
    fails := fails || coalesce('[C4b consent still active after withdrawal] ', '[consent_regression.sql:78 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.client_consents
                  where id = v_id and revoked_by = v_user and revocation_reason is not null) then
    fails := fails || coalesce('[C4c withdrawal did not record who and why] ', '[consent_regression.sql:82 failure (message had a NULL part)]');
  end if;

  begin
    perform public.revoke_client_consent(v_id, 'again');
    fails := fails || coalesce('[C4d re-withdrawing overwrote the original actor and timestamp] ', '[consent_regression.sql:87 failure (message had a NULL part)]');
  exception when others then null;
  end;

  -- ---- C5: a referrer's tick must never activate anyone -------------------
  insert into public.client_consents (tenant_id, client_id, consent_type, scope, share_with_kind,
                                      granted_by, granted_at, source)
  values (v_tenant, v_client, 'share_information', array['personal_details'], 'provider',
          v_user, now(), 'referral_attestation');
  if public.has_participant_consent(v_client) then
    fails := fails || coalesce('[C5 a REFERRER attestation satisfies the activation gate] ', '[consent_regression.sql:97 failure (message had a NULL part)]');
  end if;

  perform public.grant_client_consent(v_client, 'service_agreement', array['personal_details'], 'provider');
  if not coalesce(public.has_participant_consent(v_client), false) then
    fails := fails || coalesce('[C5b the participant''s own consent does not satisfy the gate] ', '[consent_regression.sql:102 failure (message had a NULL part)]');
  end if;

  -- ---- C6: no permissive policy may ever allow editing history -----------
  reset role;
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'client_consents'
     and permissive = 'PERMISSIVE' and cmd in ('UPDATE', 'DELETE', 'ALL');
  if n > 0 then
    fails := fails || coalesce(format('[C6 client_consents has %s permissive UPDATE/DELETE/ALL policies] ', n), '[consent_regression.sql:111 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'CONSENT REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'consent regression: all checks passed';
end $$;

rollback;
