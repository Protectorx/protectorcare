-- Harden employees.bank_account_number at rest, mirroring business_entities (20260722020000) and the
-- clients/care_plans cutovers. Encrypt the account number, add a masked display shadow, NULL the
-- plaintext. BSB + account name stay plaintext (non-sensitive, per the business_entities decision);
-- super_* fields are display/staging-only with no machine reader and stay plaintext (candidate for a
-- later pass). No TFN column exists on employees.
--
-- Inventory: NO machine reader of employees.bank_account_number (no ABA/bank-file generator, no
-- payslip/super/STP reader) and NO write-back path (worker edits stage into
-- profile_change_requests jsonb, never applied to the column). So nulling the plaintext is safe; the
-- only readers are DISPLAY (worker portal + admin onboarding review) which move to the mask, plus a
-- gated decrypt for the admin review drawer (verify against the bank doc). Reuses _pii_key + _pii_mask.

ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS bank_account_number_enc bytea;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS bank_account_number_mask text;

-- No-wipe encrypt trigger: only ACT on a non-null write (encrypt + mask + null); NULL plaintext is a
-- no-op so the backfill can't destroy the ciphertext. Mirrors tg_encrypt_entity_bank.
CREATE OR REPLACE FUNCTION public.tg_employees_encrypt_pii()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE k text;
BEGIN
  IF NEW.bank_account_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.bank_account_number IS DISTINCT FROM OLD.bank_account_number)
  THEN
    k := public._pii_key();
    NEW.bank_account_number_enc  := pgp_sym_encrypt(NEW.bank_account_number, k);
    NEW.bank_account_number_mask := public._pii_mask(NEW.bank_account_number);
    NEW.bank_account_number      := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.tg_employees_encrypt_pii() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS employees_encrypt_pii ON public.employees;
CREATE TRIGGER employees_encrypt_pii BEFORE INSERT OR UPDATE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.tg_employees_encrypt_pii();

-- Backfill (currently 0 populated rows, but correct for any that exist).
UPDATE public.employees SET
  bank_account_number_enc  = COALESCE(bank_account_number_enc, CASE WHEN bank_account_number IS NOT NULL THEN pgp_sym_encrypt(bank_account_number, public._pii_key()) END),
  bank_account_number_mask = CASE
                               WHEN bank_account_number IS NOT NULL THEN public._pii_mask(bank_account_number)
                               WHEN bank_account_number_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(bank_account_number_enc, public._pii_key()))
                             END,
  bank_account_number = NULL
WHERE bank_account_number IS NOT NULL OR bank_account_number_enc IS NOT NULL;

-- Staff decrypt for the admin onboarding-review drawer (verify against the bank document).
CREATE OR REPLACE FUNCTION public.decrypt_employee_bank(_employee_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); r record;
BEGIN
  IF NOT (public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role) OR public.has_role(v_uid,'manager'::app_role)) THEN
    RETURN NULL;
  END IF;
  SELECT tenant_id, bank_account_number_enc INTO r FROM public.employees WHERE id = _employee_id;
  IF NOT FOUND OR v_tenant IS NULL OR r.tenant_id IS DISTINCT FROM v_tenant THEN RETURN NULL; END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'employee_bank_decrypt', 'employees', jsonb_build_object('employee_id', _employee_id));
  RETURN CASE WHEN r.bank_account_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.bank_account_number_enc, public._pii_key()) END;
END; $$;
REVOKE ALL ON FUNCTION public.decrypt_employee_bank(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decrypt_employee_bank(uuid) TO authenticated;
