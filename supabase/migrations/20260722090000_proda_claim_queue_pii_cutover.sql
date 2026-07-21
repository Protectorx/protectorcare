-- Harden proda_claim_queue.ndis_number at rest — the last plaintext NDIS-number copy. This is the
-- PRODA submission queue: submit-proda-claims (service-role) reads it into the NDIA bulk-payment
-- payload. Live submission is currently gated (vendor_registration_required) so the payload is built
-- but never sent; wiring decryption now means it resolves correctly when submission goes live.
--
-- The queue has NO in-repo/DB writer today and NO UI that displays the number (submit-proda-claims is
-- the only reader). So: encrypt-on-write trigger (future-proofs whatever populates it), a masked shadow
-- for pattern consistency, NULL the plaintext, and a SERVICE-ROLE batch decrypt seam for the edge fn.
-- No authenticated/staff decrypt seam is needed (nothing in the UI reads this column).

ALTER TABLE public.proda_claim_queue ADD COLUMN IF NOT EXISTS ndis_number_enc bytea;
ALTER TABLE public.proda_claim_queue ADD COLUMN IF NOT EXISTS ndis_number_mask text;

CREATE OR REPLACE FUNCTION public.tg_proda_claim_queue_encrypt_pii()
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
REVOKE ALL ON FUNCTION public.tg_proda_claim_queue_encrypt_pii() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS proda_claim_queue_encrypt_pii ON public.proda_claim_queue;
CREATE TRIGGER proda_claim_queue_encrypt_pii BEFORE INSERT OR UPDATE ON public.proda_claim_queue
  FOR EACH ROW EXECUTE FUNCTION public.tg_proda_claim_queue_encrypt_pii();

-- Backfill (currently 0 rows).
UPDATE public.proda_claim_queue SET
  ndis_number_enc  = COALESCE(ndis_number_enc, CASE WHEN ndis_number IS NOT NULL THEN pgp_sym_encrypt(ndis_number, public._pii_key()) END),
  ndis_number_mask = CASE
                       WHEN ndis_number IS NOT NULL THEN public._pii_mask(ndis_number)
                       WHEN ndis_number_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(ndis_number_enc, public._pii_key()))
                     END,
  ndis_number = NULL
WHERE ndis_number IS NOT NULL OR ndis_number_enc IS NOT NULL;

-- Service-role batch decrypt — for submit-proda-claims to resolve the real numbers when building the
-- PRODA payload. Service-role only; never reachable from the browser.
CREATE OR REPLACE FUNCTION public.svc_proda_claim_ndis(_ids uuid[])
RETURNS TABLE(id uuid, ndis_number text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE k text := public._pii_key();
BEGIN
  RETURN QUERY
  SELECT q.id,
         CASE WHEN q.ndis_number_enc IS NOT NULL THEN pgp_sym_decrypt(q.ndis_number_enc, k) ELSE q.ndis_number END
  FROM public.proda_claim_queue q
  WHERE q.id = ANY(_ids);
END; $$;
REVOKE ALL ON FUNCTION public.svc_proda_claim_ndis(uuid[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.svc_proda_claim_ndis(uuid[]) TO service_role;
