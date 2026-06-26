-- ─────────────────────────────────────────────────────────────────────
-- Validate the invoices_source_required CHECK constraint
-- ─────────────────────────────────────────────────────────────────────
-- The constraint was added NOT VALID in 20260427073415, which means:
--   * new INSERTs respect it (good)
--   * existing rows are NOT checked (bad)
--   * an UPDATE that nulls source_id on a row whose status is not in
--     (cancelled, draft, paid) silently corrupts billing (very bad)
--
-- This migration:
--   1. Cancels any remaining orphan invoices (status not in the allowed
--      list AND source_id is null) — same shape as the runbook recipe,
--      with an audit note preserved in the row.
--   2. Marks the constraint VALID. If step 1 missed something the
--      ALTER will fail and the migration aborts cleanly; no partial
--      state.
-- ─────────────────────────────────────────────────────────────────────

UPDATE public.invoices
SET
  status = 'cancelled',
  notes = COALESCE(notes, '')
          || E'\n[Auto-cancelled by 20260628000100_validate_invoices_source_required: '
          || 'missing source reference at ' || now()::text || ']'
WHERE
  source_id IS NULL
  AND status NOT IN ('cancelled', 'draft', 'paid');

-- The CHECK was created with NOT VALID; VALIDATE makes it enforced
-- against every existing row going forward.
ALTER TABLE public.invoices
  VALIDATE CONSTRAINT invoices_source_required;

-- Sanity check: the validation should leave zero orphans behind.
DO $$
DECLARE
  remaining int;
BEGIN
  SELECT COUNT(*) INTO remaining
  FROM public.invoices
  WHERE source_id IS NULL
    AND status NOT IN ('cancelled', 'draft', 'paid');

  IF remaining > 0 THEN
    RAISE EXCEPTION
      'invoices_source_required validation incomplete: % orphan rows remain',
      remaining;
  END IF;
END $$;
