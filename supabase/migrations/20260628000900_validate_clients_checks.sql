-- ─────────────────────────────────────────────────────────────────────
-- Validate the three CHECKs added NOT VALID in 20260505144728
-- ─────────────────────────────────────────────────────────────────────
-- clients_ndis_number_format, clients_postcode_format,
-- clients_name_no_html were added with NOT VALID so the earlier
-- migration wouldn't fail on legacy bad rows. Live state has been
-- verified clean (zero offenders for each), so we can now mark them
-- VALID — the constraints will then be enforced against UPDATEs that
-- would otherwise sneak in bad data.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.clients VALIDATE CONSTRAINT clients_ndis_number_format;
ALTER TABLE public.clients VALIDATE CONSTRAINT clients_postcode_format;
ALTER TABLE public.clients VALIDATE CONSTRAINT clients_name_no_html;

DO $$
DECLARE
  unvalidated_count int;
BEGIN
  SELECT COUNT(*) INTO unvalidated_count
  FROM pg_constraint
  WHERE conrelid = 'public.clients'::regclass
    AND conname IN ('clients_ndis_number_format','clients_postcode_format','clients_name_no_html')
    AND NOT convalidated;
  IF unvalidated_count > 0 THEN
    RAISE EXCEPTION 'Expected all 3 clients CHECKs validated, % still NOT VALID', unvalidated_count;
  END IF;
END $$;
