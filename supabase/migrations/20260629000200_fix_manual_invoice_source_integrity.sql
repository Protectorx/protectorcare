-- Fix Create Invoice crash (QA #2): manual invoices are blocked by the
-- enforce_invoice_source_integrity() BEFORE INSERT trigger.
--
-- The trigger was added to guarantee provenance for invoices DERIVED from a
-- source row (sales_order, ndis_claim, client_shift). As written it required
-- BOTH source_type AND source_id to be non-null on EVERY insert, so the manual
-- "Create Invoice" dialog -- which sets neither -- had every insert rejected
-- (ERRCODE check_violation). The frontend mutation helper swallowed the error
-- and returned null, so the dialog then threw on `inv.id` before saving.
--
-- Fix: keep provenance enforcement for derived invoices, but treat a missing
-- source_type as a first-class 'manual' invoice (no source_id required).
-- Manual invoices are the normal user-created path and Finance.tsx already
-- renders any non-derived invoice as "Manual".
--
-- Idempotent: CREATE OR REPLACE of the trigger function only (trigger binding
-- is unchanged and already exists).

CREATE OR REPLACE FUNCTION public.enforce_invoice_source_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Manual invoices: no source row. Normalise to an explicit 'manual' marker.
  IF NEW.source_type IS NULL OR length(trim(NEW.source_type)) = 0 THEN
    NEW.source_type := 'manual';
  END IF;

  -- Derived invoices must carry the id of the row they were generated from.
  IF NEW.source_type <> 'manual' AND NEW.source_id IS NULL THEN
    RAISE EXCEPTION 'INVOICE_SOURCE_REQUIRED: source_id must be set for % invoices', NEW.source_type
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$;
