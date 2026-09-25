-- Adds the 7th persona to the PRTCAS test-account set (see 20260725120000_seed_prtcas_test_accounts):
-- an external COMPLIANCE AUDITOR. Password from the app.test_account_password GUC (never committed; the value once committed here was removed 2026-09-25 and every @prtcas.test account deleted from prod). Idempotent — re-running skips.
--
-- Auditor lifecycle in real use: a tenant raises a 'requested' auditor_assignment and ONLY PRTCAS
-- (platform_admin, the main tenant) approves it to 'active'; auditor_begin_session() then mints the
-- 'auditor' role on first deliberate entry to /auditor and enforces a 48h-from-first-sign-in
-- read-only window. This seed PRE-APPROVES the assignment ('active') so the test login works
-- immediately.
--   NOTE: because of that 48h window, the test auditor's access lapses 48h after its FIRST sign-in.
--   To revive it: UPDATE public.auditor_assignments SET status='active', first_signed_in_at=NULL
--   WHERE auditor_user_id = (SELECT id FROM auth.users WHERE email='auditor@prtcas.test');
--   (Re-approving via Admin ▸ Auditors alone is not enough — first_signed_in_at must be cleared so
--    the window restarts.)

DO $$
DECLARE
  v_platform uuid := '3db2f3f3-58b7-444b-a559-8bce95368eec';
  v_pw       text := nullif(current_setting('app.test_account_password', true), '');
  v_uid      uuid;
  v_admin    uuid;
BEGIN
  IF v_pw IS NULL OR length(v_pw) < 12 OR v_pw = 'Prtcas' || 'Test!2026' THEN
    RAISE NOTICE 'Skipping test-account seed: set app.test_account_password (>=12 chars, not the retired value).';
    RETURN;
  END IF;
  -- Only seed test personas when test-account seeding is enabled (app.test_account_password set),
  -- consistent with the password-guarded 20260725120000 seed. On a fresh CI build / db reset the GUC
  -- is unset, so this skips — leaving no @prtcas.test accounts for the 20260726180000 rotation to
  -- have to protect.
  IF nullif(current_setting('app.test_account_password', true), '') IS NULL THEN
    RAISE NOTICE 'Skipping auditor test-account seed: app.test_account_password not set.';
    RETURN;
  END IF;

  SELECT id INTO v_admin FROM auth.users WHERE email = 'admin@prtcas.test';

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE email = 'auditor@prtcas.test') THEN
    v_uid := gen_random_uuid();
    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change, email_change_token_new,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    ) VALUES (
      '00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated',
      'auditor@prtcas.test', crypt(v_pw, gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', 'Alex Auditor'),
      now(), now(),
      '', '', '', '', '', '', '', ''
    );
    INSERT INTO auth.identities (
      provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at, id
    ) VALUES (
      v_uid::text, v_uid,
      jsonb_build_object('sub', v_uid::text, 'email', 'auditor@prtcas.test', 'email_verified', true),
      'email', now(), now(), now(), gen_random_uuid()
    );
  ELSE
    SELECT id INTO v_uid FROM auth.users WHERE email = 'auditor@prtcas.test';
  END IF;

  -- The auditor's profile sits on the platform tenant (the tenant under audit).
  UPDATE public.profiles SET tenant_id = v_platform, full_name = 'Alex Auditor', updated_at = now()
    WHERE id = v_uid;

  -- Pre-approved ACTIVE assignment so the demo login works immediately (real flow: tenant raises
  -- 'requested' → PRTCAS approves). Guarded so a live requested/active row is never duplicated or reset.
  IF NOT EXISTS (
    SELECT 1 FROM public.auditor_assignments
     WHERE auditor_user_id = v_uid AND tenant_id = v_platform AND status IN ('requested','active')
  ) THEN
    INSERT INTO public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, approved_by, approved_at, status)
    VALUES (v_uid, v_platform, v_admin, v_admin, now(), 'active');
  END IF;
  -- The 'auditor' role is intentionally NOT granted here — auditor_begin_session() mints it on first
  -- entry to /auditor, matching production behaviour (role provisioned on deliberate portal entry).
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
WHERE email = 'auditor@prtcas.test';
