-- Corrective migration matching the live hotfix applied during the clients-PII cutover.
--
-- The first cut of the phase-B trigger (20260722040000) had an ELSE branch that NULLed
-- ndis_number_enc / _mask whenever the plaintext transitioned to NULL. The cutover backfill sets
-- ndis_number = NULL immediately after encrypting, so that backfill UPDATE fired the trigger and the
-- trigger wiped the ciphertext it had just preserved. The 20260722040000 file has since been corrected
-- in place; this migration re-asserts the safe definition so the live DB's applied history matches the
-- repo (idempotent CREATE OR REPLACE — a no-op if the corrected trigger is already installed).
--
-- Safe contract: only ACT on a new NON-NULL plaintext (encrypt + mask + null it). NULL plaintext is a
-- no-op. Mirrors tg_encrypt_entity_bank.
CREATE OR REPLACE FUNCTION public.tg_clients_encrypt_pii()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE k text;
BEGIN
  IF NEW.ndis_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    k := public._pii_key();
    NEW.ndis_number_enc  := pgp_sym_encrypt(NEW.ndis_number, k);
    NEW.ndis_number_mask := public._pii_mask(NEW.ndis_number);
    NEW.ndis_number      := NULL;
  END IF;

  IF NEW.aged_care_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.aged_care_number IS DISTINCT FROM OLD.aged_care_number)
  THEN
    IF k IS NULL THEN k := public._pii_key(); END IF;
    NEW.aged_care_number_enc  := pgp_sym_encrypt(NEW.aged_care_number, k);
    NEW.aged_care_number_mask := public._pii_mask(NEW.aged_care_number);
    NEW.aged_care_number      := NULL;
  END IF;

  RETURN NEW;
END;
$$;
