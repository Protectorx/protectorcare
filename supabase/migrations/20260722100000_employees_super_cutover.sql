-- Fold the superannuation identifiers into the employees PII cutover: encrypt super_member_number
-- (the member's personal identifier) and super_usi (fund/product identifier — public, included for
-- completeness at the operator's request) at rest, mask, NULL the plaintext. super_fund_name stays
-- plaintext (a name, like bank_account_name).
--
-- Extends tg_employees_encrypt_pii (added 20260722070000 for bank_account_number) to cover all three
-- fields with the same no-wipe contract. The existing employees_encrypt_pii trigger binds by function
-- name, so CREATE OR REPLACE updates it in place. Display-only readers (WorkerPortal / onboarding
-- review) move to the masks; no decrypt seam — super identifiers are low-stakes and never need a
-- full-value reveal (unlike bank, which the admin review drawer decrypts to verify).

ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS super_member_number_enc bytea;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS super_member_number_mask text;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS super_usi_enc bytea;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS super_usi_mask text;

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
    NEW.bank_account_number      := NULL;
  END IF;

  IF NEW.super_member_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.super_member_number IS DISTINCT FROM OLD.super_member_number)
  THEN
    IF k IS NULL THEN k := public._pii_key(); END IF;
    NEW.super_member_number_enc  := pgp_sym_encrypt(NEW.super_member_number, k);
    NEW.super_member_number_mask := public._pii_mask(NEW.super_member_number);
    NEW.super_member_number      := NULL;
  END IF;

  IF NEW.super_usi IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.super_usi IS DISTINCT FROM OLD.super_usi)
  THEN
    IF k IS NULL THEN k := public._pii_key(); END IF;
    NEW.super_usi_enc  := pgp_sym_encrypt(NEW.super_usi, k);
    NEW.super_usi_mask := public._pii_mask(NEW.super_usi);
    NEW.super_usi      := NULL;
  END IF;

  RETURN NEW;
END;
$$;

-- Backfill (currently 0 populated rows).
UPDATE public.employees SET
  super_member_number_enc  = COALESCE(super_member_number_enc, CASE WHEN super_member_number IS NOT NULL THEN pgp_sym_encrypt(super_member_number, public._pii_key()) END),
  super_member_number_mask = CASE
                               WHEN super_member_number IS NOT NULL THEN public._pii_mask(super_member_number)
                               WHEN super_member_number_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(super_member_number_enc, public._pii_key()))
                             END,
  super_member_number = NULL,
  super_usi_enc  = COALESCE(super_usi_enc, CASE WHEN super_usi IS NOT NULL THEN pgp_sym_encrypt(super_usi, public._pii_key()) END),
  super_usi_mask = CASE
                     WHEN super_usi IS NOT NULL THEN public._pii_mask(super_usi)
                     WHEN super_usi_enc IS NOT NULL THEN public._pii_mask(pgp_sym_decrypt(super_usi_enc, public._pii_key()))
                   END,
  super_usi = NULL
WHERE super_member_number IS NOT NULL OR super_member_number_enc IS NOT NULL
   OR super_usi IS NOT NULL OR super_usi_enc IS NOT NULL;
