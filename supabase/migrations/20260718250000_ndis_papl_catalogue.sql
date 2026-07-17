-- PAPL support catalogue — GLOBAL national reference (not tenant-scoped) in the `ndis`
-- schema, versioned by effective_from for point-in-time cap validation. Loaded from the
-- official NDIS support catalogue 2026-27 (ndis.gov.au/media/8038). Separate from the
-- tenant-scoped public.ndis_price_guide (SaaS per-tenant feature) — national caps are the
-- same for everyone. v4 build step 1.

BEGIN;

CREATE TABLE IF NOT EXISTS ndis.papl_catalogue (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_number               text NOT NULL,
  item_name                 text,
  registration_group        text,
  category_number           text,
  category_name             text,
  unit                      text,
  quotable                  boolean,
  price_national            numeric,   -- NULL for quotable / unit-priced items
  price_remote              numeric,
  price_very_remote         numeric,
  effective_from            date NOT NULL,
  effective_to              date,      -- NULL = open-ended (catalogue End Date 99991231)
  non_face_to_face          boolean,
  provider_travel           boolean,
  short_notice_cancellation boolean,
  claim_type                text,
  catalogue_version         text NOT NULL DEFAULT '2026-27',
  source                    text NOT NULL DEFAULT 'NDIS support catalogue 2026-27 (media/8038)',
  loaded_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_number, effective_from)
);
CREATE INDEX IF NOT EXISTS papl_catalogue_item_idx ON ndis.papl_catalogue (item_number);

ALTER TABLE ndis.papl_catalogue ENABLE ROW LEVEL SECURITY;
ALTER TABLE ndis.papl_catalogue FORCE  ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON ndis.papl_catalogue TO service_role;

-- Point-in-time cap lookup: the cap for an item, geography, and service date — reads the
-- version effective on that date (so historical claims validate against the rate that
-- applied then, not today's). Geography: national | remote | very_remote.
CREATE OR REPLACE FUNCTION public.ndis_price_cap(_item_number text, _geography text, _service_date date)
 RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
  SELECT CASE lower(coalesce(_geography,'national'))
           WHEN 'remote'      THEN c.price_remote
           WHEN 'very_remote' THEN c.price_very_remote
           WHEN 'very remote' THEN c.price_very_remote
           ELSE c.price_national
         END
  FROM ndis.papl_catalogue c
  WHERE c.item_number = _item_number
    AND c.effective_from <= _service_date
    AND (c.effective_to IS NULL OR c.effective_to >= _service_date)
  ORDER BY c.effective_from DESC
  LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.ndis_price_cap(text, text, date) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.ndis_price_cap(text, text, date) TO authenticated, service_role;

COMMIT;
