-- Harden ndis_claims.ndis_number at rest. The NDIA bulk-CSV export (NDISClaimsManager) persists a
-- decrypted participant number onto the claim row as an audit snapshot of what was submitted — which
-- re-plants plaintext even though clients/care_plans are already ciphertext. Encrypt it on write, add
-- a masked shadow, NULL the plaintext. Same no-wipe trigger + seam pattern as clients/care_plans.
--
-- Inventory: the only writer is the export flow (auto-encrypted by the trigger). The only full-value
-- reader (openBulk) processes DRAFT claims, which never carry a persisted number (it's written at
-- export), so it already sources the number from the client PII resolver; the decrypt seam below covers
-- the edge case of a re-opened claim + any future audit read. proda_claim_queue.ndis_number is a
-- SEPARATE table with no in-repo writer — a distinct follow-up, out of scope here.

ALTER TABLE public.ndis_claims ADD COLUMN IF NOT EXISTS ndis_number_enc bytea;
ALTER TABLE public.ndis_claims ADD COLUMN IF NOT EXISTS ndis_number_mask text;

CREATE OR REPLACE FUNCTION public.tg_ndis_claims_encrypt_pii()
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
REVOKE ALL ON FUNCTION public.tg_ndis_claims_encrypt_pii() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS ndis_claims_encrypt_pii ON public.ndis_claims;
CREATE TRIGGER ndis_claims_encrypt_pii BEFORE INSERT OR UPDATE ON public.ndis_claims
  FOR EACH ROW EXECUTE FUNCTION public.tg_ndis_claims_encrypt_pii();

-- Backfill (currently 0 rows).
UPDATE public.ndis_claims SET
  ndis_number_enc  = COALESCE(ndis_number_enc, CASE WHEN ndis_number IS NOT NULL THEN pgp_sym_encrypt(ndis_number, public._pii_key()) END),
  ndis_number_mask = CASE
                       WHEN ndis_number IS NOT NULL THEN public._pii_mask(ndis_number)
                       WHEN ndis_number_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(ndis_number_enc, public._pii_key()))
                     END,
  ndis_number = NULL
WHERE ndis_number IS NOT NULL OR ndis_number_enc IS NOT NULL;

-- Staff decrypt for reading a claim's persisted (submitted) number — audit / re-export.
CREATE OR REPLACE FUNCTION public.decrypt_ndis_claim_ndis(_claim_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); r record;
BEGIN
  IF NOT (public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role) OR public.has_role(v_uid,'manager'::app_role)) THEN
    RETURN NULL;
  END IF;
  SELECT tenant_id, ndis_number_enc INTO r FROM public.ndis_claims WHERE id = _claim_id;
  IF NOT FOUND OR v_tenant IS NULL OR r.tenant_id IS DISTINCT FROM v_tenant THEN RETURN NULL; END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'ndis_claim_ndis_decrypt', 'ndis_claims', jsonb_build_object('claim_id', _claim_id));
  RETURN CASE WHEN r.ndis_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.ndis_number_enc, public._pii_key()) END;
END; $$;
REVOKE ALL ON FUNCTION public.decrypt_ndis_claim_ndis(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decrypt_ndis_claim_ndis(uuid) TO authenticated;
