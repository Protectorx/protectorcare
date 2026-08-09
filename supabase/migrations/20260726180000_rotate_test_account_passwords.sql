-- Rotate the seeded PRTCAS test-account passwords OFF the value that was previously committed in
-- 20260725120000 (ISO A.8.33 — no known/committed credential on live accounts). The new password is
-- read from the app.test_account_password GUC at apply time and is NOT stored in source control.
--
-- Apply with, e.g.:
--   psql "$DATABASE_URL" -c "SET app.test_account_password='<strong-unique-value>';" \
--        -f supabase/migrations/20260726180000_rotate_test_account_passwords.sql
-- or via the Supabase SQL editor: SET app.test_account_password='...'; then run the body.
--
-- Fail-closed: if the GUC is unset or too short, this raises rather than leaving a weak/known password
-- in place. Rotating the live secret neutralises the value still present in git history for the
-- superseded seed migration. Consider enforcing MFA on these accounts as the durable control.

DO $$
DECLARE
  v_pw text := nullif(current_setting('app.test_account_password', true), '');
  v_n  int;
BEGIN
  IF v_pw IS NULL OR length(v_pw) < 12 THEN
    -- Fail CLOSED only when there is actually something to protect: if seeded test accounts exist and
    -- no new password was supplied, refuse (don't leave a known/committed password on a live account).
    -- On a fresh build / db reset the test-account seeds are all skipped (no GUC), so there are no
    -- @prtcas.test accounts to rotate — skip cleanly instead of failing the replay.
    IF EXISTS (SELECT 1 FROM auth.users WHERE email LIKE '%@prtcas.test') THEN
      RAISE EXCEPTION 'Set app.test_account_password (>=12 chars) before applying the test-account rotation';
    END IF;
    RAISE NOTICE 'Skipping test-account password rotation: no @prtcas.test accounts present and no password set.';
    RETURN;
  END IF;
  IF v_pw = 'PrtcasTest!2026' THEN
    RAISE EXCEPTION 'Refusing to rotate to the previously-committed password — choose a new value';
  END IF;

  UPDATE auth.users
     SET encrypted_password = crypt(v_pw, gen_salt('bf')),
         updated_at = now()
   WHERE email LIKE '%@prtcas.test';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE 'Rotated % test-account password(s).', v_n;
END $$;
