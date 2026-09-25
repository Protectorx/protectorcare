-- Adds the 8th persona to the PRTCAS test-account set (see 20260725120000): a FAMILY member /
-- guardian of the participant (Pat Participant). Password from the app.test_account_password GUC (never committed; the value once committed here was removed 2026-09-25 and every @prtcas.test account deleted from prod). Idempotent.
--
-- Family portal model: family_portal_users links a family member (by email) to a client_id.
-- claim_family_access() matches on email at login, binds user_id, and grants the 'family' role;
-- the /family route is public (token OR JWT access), so there is no role-before-portal deadlock.
-- We pre-grant the 'family' role and pre-link the row so login routes straight to /family (a
-- family user with the role and no staff tenant is sent to /family by ProtectedRoute).

DO $$
DECLARE
  v_platform uuid := '3db2f3f3-58b7-444b-a559-8bce95368eec';
  v_pw       text := nullif(current_setting('app.test_account_password', true), '');
  v_uid      uuid;
  v_client   uuid;
BEGIN
  IF v_pw IS NULL OR length(v_pw) < 12 OR v_pw = 'Prtcas' || 'Test!2026' THEN
    RAISE NOTICE 'Skipping test-account seed: set app.test_account_password (>=12 chars, not the retired value).';
    RETURN;
  END IF;
  -- Participant this family member is attached to.
  SELECT c.id INTO v_client FROM public.clients c
    JOIN auth.users u ON u.id = c.user_id WHERE u.email = 'participant@prtcas.test' LIMIT 1;

  -- The participant persona is seeded by the password-guarded 20260725120000 seed, which is SKIPPED
  -- when app.test_account_password is unset (e.g. a fresh CI build / db reset). Without a participant
  -- there is nothing to attach this family member to, and family_portal_users requires a subject
  -- (client_id / guardian_id) — so skip this dependent seed rather than violate that CHECK.
  IF v_client IS NULL THEN
    RAISE NOTICE 'Skipping family test-account seed: participant@prtcas.test not present.';
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE email = 'family@prtcas.test') THEN
    v_uid := gen_random_uuid();
    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change, email_change_token_new,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    ) VALUES (
      '00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated',
      'family@prtcas.test', crypt(v_pw, gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', 'Fran Family'),
      now(), now(), '', '', '', '', '', '', '', ''
    );
    INSERT INTO auth.identities (
      provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at, id
    ) VALUES (
      v_uid::text, v_uid,
      jsonb_build_object('sub', v_uid::text, 'email', 'family@prtcas.test', 'email_verified', true),
      'email', now(), now(), now(), gen_random_uuid()
    );
  ELSE
    SELECT id INTO v_uid FROM auth.users WHERE email = 'family@prtcas.test';
  END IF;

  -- Family portal link (approved + verified so the login works immediately).
  IF NOT EXISTS (SELECT 1 FROM public.family_portal_users WHERE lower(email) = 'family@prtcas.test') THEN
    INSERT INTO public.family_portal_users (
      tenant_id, client_id, email, name, relationship, user_id, is_active,
      approval_status, approved_at, verified_at, verification_method
    ) VALUES (
      v_platform, v_client, 'family@prtcas.test', 'Fran Family', 'parent', v_uid, true,
      'approved', now(), now(), 'seed'
    );
  ELSE
    UPDATE public.family_portal_users
       SET user_id = v_uid, client_id = COALESCE(client_id, v_client), is_active = true,
           approval_status = 'approved', revoked_at = NULL, verified_at = COALESCE(verified_at, now())
     WHERE lower(email) = 'family@prtcas.test';
  END IF;

  -- Pre-grant the family role (mirrors the participant/client seed) so login routes to /family.
  INSERT INTO public.user_roles (user_id, role) VALUES (v_uid, 'family') ON CONFLICT (user_id, role) DO NOTHING;
END $$;

-- Backstop: GoTrue token columns must be '' not NULL or password login 500s.
UPDATE auth.users SET
  confirmation_token         = COALESCE(confirmation_token, ''),
  recovery_token             = COALESCE(recovery_token, ''),
  email_change               = COALESCE(email_change, ''),
  email_change_token_new     = COALESCE(email_change_token_new, ''),
  email_change_token_current = COALESCE(email_change_token_current, ''),
  phone_change               = COALESCE(phone_change, ''),
  phone_change_token         = COALESCE(phone_change_token, ''),
  reauthentication_token     = COALESCE(reauthentication_token, '')
WHERE email = 'family@prtcas.test';
