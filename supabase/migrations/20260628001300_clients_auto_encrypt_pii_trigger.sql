-- ─────────────────────────────────────────────────────────────────────
-- Auto-encrypt PII columns on write (clients.ndis_number + aged_care_number)
-- ─────────────────────────────────────────────────────────────────────
-- Companion to 20260628001200_pii_encryption_infrastructure.sql.
--
-- That migration set up vault key + _enc columns + helpers but
-- deliberately didn't change writer behaviour, to avoid surprising
-- the running app. This migration adds a BEFORE INSERT/UPDATE
-- trigger that transparently populates the _enc columns when the
-- corresponding plaintext column is supplied, so as new client rows
-- arrive both forms are kept in sync. The plaintext columns are
-- still readable — the trigger does NOT null them. A subsequent,
-- supervised migration will do that once app reads have moved to
-- decrypt_client_pii().
--
-- Safety properties:
--   * BEFORE trigger, so the encryption happens before the row hits
--     disk; no risk of half-written state.
--   * Only writes _enc when the plaintext column actually changes
--     (or is set on INSERT). UPDATEs that touch other columns don't
--     re-encrypt — preserves any future case where a separate
--     re-encryption migration sets _enc directly.
--   * If vault key fetch fails (mis-configured prod) the trigger
--     raises EXCEPTION rather than silently leaving _enc null. We'd
--     rather an INSERT fail than have PII land plaintext-only on a
--     project that thinks it's encrypted.
-- ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.tg_clients_encrypt_pii()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  k text;
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.ndis_number IS NULL AND NEW.aged_care_number IS NULL)
     OR (TG_OP = 'UPDATE'
         AND NEW.ndis_number      IS NOT DISTINCT FROM OLD.ndis_number
         AND NEW.aged_care_number IS NOT DISTINCT FROM OLD.aged_care_number)
  THEN
    RETURN NEW;
  END IF;

  k := public._pii_key();

  IF (TG_OP = 'INSERT' AND NEW.ndis_number IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    NEW.ndis_number_enc := CASE
      WHEN NEW.ndis_number IS NOT NULL THEN pgp_sym_encrypt(NEW.ndis_number, k)
      ELSE NULL
    END;
  END IF;

  IF (TG_OP = 'INSERT' AND NEW.aged_care_number IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.aged_care_number IS DISTINCT FROM OLD.aged_care_number)
  THEN
    NEW.aged_care_number_enc := CASE
      WHEN NEW.aged_care_number IS NOT NULL THEN pgp_sym_encrypt(NEW.aged_care_number, k)
      ELSE NULL
    END;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tg_clients_encrypt_pii ON public.clients;
CREATE TRIGGER tg_clients_encrypt_pii
  BEFORE INSERT OR UPDATE OF ndis_number, aged_care_number
  ON public.clients
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_clients_encrypt_pii();
