-- Test/demo login accounts, one per persona. Emails use the RFC 6761 reserved .test TLD
-- (non-deliverable). The password is NOT committed — it is read from the app.test_account_password
-- GUC at apply time (>=12 chars, e.g. `SET app.test_account_password='...';` before push); if unset,
-- the seed is skipped. Idempotent — re-running skips existing. See 20260726180000 to rotate live pw.
--
-- GoTrue quirks handled: auth.identities.email is a GENERATED column (never insert it); the
-- token columns (confirmation_token, recovery_token, email_change*, phone_change*,
-- reauthentication_token) must be '' NOT NULL, or password login 500s with
-- "converting NULL to string is unsupported". handle_new_user() auto-creates the profiles row.
--
-- Personas: prtcas admin (platform), subcontractor provider (+ own workspace) & worker,
-- plan manager & support coordinator (partner → /entity portal), participant (client → /client).

DO $$
DECLARE
  v_platform uuid := '3db2f3f3-58b7-444b-a559-8bce95368eec';
  v_pw       text := nullif(current_setting('app.test_account_password', true), '');
  r          record;
  v_uid      uuid;
  v_prov_uid uuid; v_prov_entity uuid; v_prov_tenant uuid;
  v_pm_uid uuid; v_pm_entity uuid;
  v_sc_uid uuid; v_sc_entity uuid;
  v_worker_uid uuid; v_part_uid uuid; v_admin_uid uuid;
BEGIN
  -- No committed credential: seed only when an explicit strong password is supplied at apply time.
  IF v_pw IS NULL OR length(v_pw) < 12 THEN
    RAISE NOTICE 'Skipping PRTCAS test-account seed: set app.test_account_password (>=12 chars) to seed.';
    RETURN;
  END IF;
  FOR r IN
    SELECT * FROM (VALUES
      ('admin@prtcas.test',       'PRTCAS Admin'),
      ('provider@prtcas.test',    'Sunrise Supports (Provider)'),
      ('worker@prtcas.test',      'Wendy Worker'),
      ('planmanager@prtcas.test', 'Priya Plan-Manager'),
      ('coordinator@prtcas.test', 'Sam Coordinator'),
      ('participant@prtcas.test', 'Pat Participant')
    ) AS t(email, full_name)
  LOOP
    IF EXISTS (SELECT 1 FROM auth.users WHERE email = r.email) THEN CONTINUE; END IF;
    v_uid := gen_random_uuid();
    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change, email_change_token_new,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    ) VALUES (
      '00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated',
      r.email, crypt(v_pw, gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', r.full_name),
      now(), now(),
      '', '', '', '', '', '', '', ''
    );
    INSERT INTO auth.identities (
      provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at, id
    ) VALUES (
      v_uid::text, v_uid,
      jsonb_build_object('sub', v_uid::text, 'email', r.email, 'email_verified', true),
      'email', now(), now(), now(), gen_random_uuid()
    );
  END LOOP;

  SELECT id INTO v_admin_uid  FROM auth.users WHERE email = 'admin@prtcas.test';
  SELECT id INTO v_prov_uid   FROM auth.users WHERE email = 'provider@prtcas.test';
  SELECT id INTO v_worker_uid FROM auth.users WHERE email = 'worker@prtcas.test';
  SELECT id INTO v_pm_uid     FROM auth.users WHERE email = 'planmanager@prtcas.test';
  SELECT id INTO v_sc_uid     FROM auth.users WHERE email = 'coordinator@prtcas.test';
  SELECT id INTO v_part_uid   FROM auth.users WHERE email = 'participant@prtcas.test';

  -- PRTCAS admin — platform tenant, platform_admin + company_admin
  UPDATE public.profiles SET tenant_id = v_platform, updated_at = now() WHERE id = v_admin_uid;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_admin_uid, 'platform_admin') ON CONFLICT (user_id, role) DO NOTHING;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_admin_uid, 'company_admin')  ON CONFLICT (user_id, role) DO NOTHING;

  -- Subcontractor provider — entity + owner membership + provider role, then own workspace
  SELECT id INTO v_prov_entity FROM public.business_entities
    WHERE tenant_id = v_platform AND entity_type = 'provider' AND legal_name = 'Sunrise Supports Pty Ltd';
  IF v_prov_entity IS NULL THEN
    INSERT INTO public.business_entities (tenant_id, entity_type, legal_name, trading_name, status, onboarding_status, contact_email)
    VALUES (v_platform, 'provider', 'Sunrise Supports Pty Ltd', 'Sunrise Supports', 'active', 'active', 'provider@prtcas.test')
    RETURNING id INTO v_prov_entity;
  END IF;
  INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
  SELECT v_prov_entity, v_prov_uid, 'owner', true
  WHERE NOT EXISTS (SELECT 1 FROM public.business_entity_members WHERE entity_id = v_prov_entity AND user_id = v_prov_uid);
  INSERT INTO public.user_roles (user_id, role) VALUES (v_prov_uid, 'provider') ON CONFLICT (user_id, role) DO NOTHING;
  v_prov_tenant := public.provision_subcontractor_workspace(v_prov_entity);

  -- Subcontractor worker — employee in the provider's own tenant
  UPDATE public.profiles SET tenant_id = v_prov_tenant, updated_at = now() WHERE id = v_worker_uid;
  INSERT INTO public.employees (tenant_id, user_id, full_name, email, position, is_active, is_demo_data)
  SELECT v_prov_tenant, v_worker_uid, 'Wendy Worker', 'worker@prtcas.test', 'Support Worker', true, true
  WHERE NOT EXISTS (SELECT 1 FROM public.employees WHERE user_id = v_worker_uid AND tenant_id = v_prov_tenant);
  INSERT INTO public.user_roles (user_id, role) VALUES (v_worker_uid, 'employee') ON CONFLICT (user_id, role) DO NOTHING;

  -- Plan manager — plan_management entity + partner role
  SELECT id INTO v_pm_entity FROM public.business_entities
    WHERE tenant_id = v_platform AND entity_type = 'plan_management' AND legal_name = 'ClearPlan Management Pty Ltd';
  IF v_pm_entity IS NULL THEN
    INSERT INTO public.business_entities (tenant_id, entity_type, legal_name, trading_name, status, onboarding_status, contact_email)
    VALUES (v_platform, 'plan_management', 'ClearPlan Management Pty Ltd', 'ClearPlan', 'active', 'active', 'planmanager@prtcas.test')
    RETURNING id INTO v_pm_entity;
  END IF;
  INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
  SELECT v_pm_entity, v_pm_uid, 'owner', true
  WHERE NOT EXISTS (SELECT 1 FROM public.business_entity_members WHERE entity_id = v_pm_entity AND user_id = v_pm_uid);
  INSERT INTO public.user_roles (user_id, role) VALUES (v_pm_uid, 'partner') ON CONFLICT (user_id, role) DO NOTHING;

  -- Support coordinator — support_coordination entity + partner role
  SELECT id INTO v_sc_entity FROM public.business_entities
    WHERE tenant_id = v_platform AND entity_type = 'support_coordination' AND legal_name = 'Guiding Star Coordination Pty Ltd';
  IF v_sc_entity IS NULL THEN
    INSERT INTO public.business_entities (tenant_id, entity_type, legal_name, trading_name, status, onboarding_status, contact_email)
    VALUES (v_platform, 'support_coordination', 'Guiding Star Coordination Pty Ltd', 'Guiding Star', 'active', 'active', 'coordinator@prtcas.test')
    RETURNING id INTO v_sc_entity;
  END IF;
  INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
  SELECT v_sc_entity, v_sc_uid, 'owner', true
  WHERE NOT EXISTS (SELECT 1 FROM public.business_entity_members WHERE entity_id = v_sc_entity AND user_id = v_sc_uid);
  INSERT INTO public.user_roles (user_id, role) VALUES (v_sc_uid, 'partner') ON CONFLICT (user_id, role) DO NOTHING;

  -- Participant — client record on the platform tenant + client role (/client portal)
  INSERT INTO public.clients (tenant_id, name, email, user_id, segment, status, is_demo_data, plan_management_type)
  SELECT v_platform, 'Pat Participant', 'participant@prtcas.test', v_part_uid, 'ndis', 'active', true, 'plan_managed'
  WHERE NOT EXISTS (SELECT 1 FROM public.clients WHERE user_id = v_part_uid);
  INSERT INTO public.user_roles (user_id, role) VALUES (v_part_uid, 'client') ON CONFLICT (user_id, role) DO NOTHING;
END $$;

-- Backstop: any seeded row whose token columns are still NULL would break password login.
UPDATE auth.users SET
  confirmation_token         = COALESCE(confirmation_token, ''),
  recovery_token             = COALESCE(recovery_token, ''),
  email_change               = COALESCE(email_change, ''),
  email_change_token_new     = COALESCE(email_change_token_new, ''),
  email_change_token_current = COALESCE(email_change_token_current, ''),
  phone_change               = COALESCE(phone_change, ''),
  phone_change_token         = COALESCE(phone_change_token, ''),
  reauthentication_token     = COALESCE(reauthentication_token, '')
WHERE email LIKE '%@prtcas.test';
