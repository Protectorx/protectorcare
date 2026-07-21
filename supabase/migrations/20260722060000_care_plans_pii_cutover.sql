-- Harden care_plans.ndis_number the same way as clients (see [[clients-pii-cutover]] /
-- docs/PII_CUTOVER_RUNBOOK.md): care_plans carries a denormalised plaintext copy of the participant's
-- NDIS number (from the uploaded plan, before/independent of client matching). Encrypt it at rest,
-- add a masked display shadow, NULL the plaintext. Plaintext column NULLed, NOT dropped (reversible).
--
-- Reuses public._pii_key() (Vault) and public._pii_mask(text). Same no-wipe trigger contract as the
-- clients/bank triggers: only ACT on a NON-NULL plaintext write (encrypt + mask + null); a NULL
-- plaintext is a no-op, so the backfill's own "SET ndis_number = NULL" can't destroy the ciphertext.

ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS ndis_number_enc bytea;
ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS ndis_number_mask text;

CREATE OR REPLACE FUNCTION public.tg_care_plans_encrypt_pii()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE k text;
BEGIN
  IF NEW.ndis_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    k := public._pii_key();
    NEW.ndis_number_enc  := pgp_sym_encrypt(NEW.ndis_number, k);
    NEW.ndis_number_mask := public._pii_mask(NEW.ndis_number);
    NEW.ndis_number      := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.tg_care_plans_encrypt_pii() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS care_plans_encrypt_pii ON public.care_plans;
CREATE TRIGGER care_plans_encrypt_pii BEFORE INSERT OR UPDATE ON public.care_plans
  FOR EACH ROW EXECUTE FUNCTION public.tg_care_plans_encrypt_pii();

-- Backfill: encrypt + mask existing rows, then NULL their plaintext. (SET ndis_number = NULL is a no-op
-- in the trigger, so the ciphertext we just wrote survives.)
UPDATE public.care_plans SET
  ndis_number_enc  = COALESCE(ndis_number_enc, CASE WHEN ndis_number IS NOT NULL THEN pgp_sym_encrypt(ndis_number, public._pii_key()) END),
  ndis_number_mask = CASE
                       WHEN ndis_number IS NOT NULL THEN public._pii_mask(ndis_number)
                       WHEN ndis_number_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(ndis_number_enc, public._pii_key()))
                     END,
  ndis_number = NULL
WHERE ndis_number IS NOT NULL OR ndis_number_enc IS NOT NULL;

-- Staff decrypt for the care-plan edit form (pre-fill) — tenant-scoped, role-gated, audit-logged.
CREATE OR REPLACE FUNCTION public.decrypt_care_plan_ndis(_care_plan_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); r record;
BEGIN
  IF NOT (public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)
          OR public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'employee'::app_role)) THEN
    RETURN NULL;
  END IF;
  SELECT tenant_id, ndis_number_enc INTO r FROM public.care_plans WHERE id = _care_plan_id;
  IF NOT FOUND OR v_tenant IS NULL OR r.tenant_id IS DISTINCT FROM v_tenant THEN RETURN NULL; END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'care_plan_ndis_decrypt', 'care_plans', jsonb_build_object('care_plan_id', _care_plan_id));
  RETURN CASE WHEN r.ndis_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.ndis_number_enc, public._pii_key()) END;
END; $$;
REVOKE ALL ON FUNCTION public.decrypt_care_plan_ndis(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decrypt_care_plan_ndis(uuid) TO authenticated;
