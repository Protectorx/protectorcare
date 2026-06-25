-- Forward-only invoice source integrity enforcement
CREATE OR REPLACE FUNCTION public.enforce_invoice_source_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.source_type IS NULL OR length(trim(NEW.source_type)) = 0 THEN
    RAISE EXCEPTION 'INVOICE_SOURCE_REQUIRED: source_type must be set on new invoices'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.source_id IS NULL THEN
    RAISE EXCEPTION 'INVOICE_SOURCE_REQUIRED: source_id must be set on new invoices'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invoices_enforce_source_integrity ON public.invoices;

CREATE TRIGGER invoices_enforce_source_integrity
BEFORE INSERT ON public.invoices
FOR EACH ROW
EXECUTE FUNCTION public.enforce_invoice_source_integrity();