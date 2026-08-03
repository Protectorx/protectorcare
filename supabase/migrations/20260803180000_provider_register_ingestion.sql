-- Automated ingestion of the official provider registers into public.provider_register.
-- The refresh-provider-register edge function pulls each active source below (browser UA),
-- parses CSV/XLSX by header, and replaces that program+source's rows, then re-runs
-- auto_validate_provider_registrations(). A quarterly cron drives it (matching the registers'
-- publish cadence). Sources are config so URLs can be updated without a deploy as the files
-- rotate. Seeded inactive with honest notes: the regulators publish these as browser-download
-- files / search tools that block bots, so an operator sets a fetchable URL (a data.gov.au
-- resource, or the exported file re-hosted on Supabase Storage) and flips is_active.

CREATE TABLE IF NOT EXISTS public.provider_register_sources (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program      text NOT NULL CHECK (program IN ('ndis','aged_care')),
  source_label text NOT NULL,
  url          text NOT NULL DEFAULT '',
  format       text NOT NULL DEFAULT 'csv' CHECK (format IN ('csv','xlsx')),
  is_active    boolean NOT NULL DEFAULT false,
  last_run_at  timestamptz,
  last_status  text,
  last_error   text,
  last_rows    integer,
  notes        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (program, source_label)
);
ALTER TABLE public.provider_register_sources ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS provider_register_sources_admin ON public.provider_register_sources;
CREATE POLICY provider_register_sources_admin ON public.provider_register_sources FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'platform_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'platform_admin'::app_role));

INSERT INTO public.provider_register_sources (program, source_label, url, format, is_active, notes) VALUES
('ndis', 'NDIS Commission Provider Register', '', 'csv', false,
 'The NDIS registered-provider list (names + registration numbers + status) is published via the Commission''s "Find a registered provider" search tool, not a clean bulk file, and the site blocks non-browser fetches. To automate: put a fetchable file URL here (a data.gov.au CKAN resource, or the browser-exported register re-hosted on a Supabase Storage public URL) and set is_active=true. Columns are auto-mapped by header; a registration-number column is required.'),
('aged_care', 'ACQSC / GEN Aged Care Provider Register', '', 'xlsx', false,
 'Aged-care provider list is published by ACQSC (Provider Register, from Nov 2025) and GEN (gen-agedcaredata.gov.au, Excel). Same as NDIS: set a fetchable URL + is_active=true. Columns auto-mapped by header.')
ON CONFLICT (program, source_label) DO NOTHING;

-- Quarterly refresh (01:00 UTC on the 1st of Jan/Apr/Jul/Oct). No-op while all sources inactive.
SELECT cron.schedule('refresh-provider-register-quarterly', '0 4 1 1,4,7,10 *', $$
  SELECT net.http_post(
    url := COALESCE((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='supabase_url' LIMIT 1),
                    'https://vdvjthiuabourrnhmgjr.supabase.co') || '/functions/v1/refresh-provider-register',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer ' || COALESCE((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='service_role_key' LIMIT 1), '')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
