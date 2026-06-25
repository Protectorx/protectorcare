CREATE TABLE IF NOT EXISTS public.integration_status (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_key text NOT NULL UNIQUE,
  display_name text NOT NULL,
  state text NOT NULL CHECK (state IN ('live','beta','manual','planned','disabled')),
  status_message text NOT NULL,
  user_action text,
  docs_url text,
  display_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

ALTER TABLE public.integration_status ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "integration_status_read_all" ON public.integration_status;
CREATE POLICY "integration_status_read_all" ON public.integration_status
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "integration_status_admin_write" ON public.integration_status;
CREATE POLICY "integration_status_admin_write" ON public.integration_status
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'platform_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'platform_admin'));

DROP TRIGGER IF EXISTS set_integration_status_updated_at ON public.integration_status;
CREATE TRIGGER set_integration_status_updated_at
  BEFORE UPDATE ON public.integration_status
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.integration_status (integration_key, display_name, state, status_message, user_action, docs_url, display_order) VALUES
  ('proda',          'PRODA (NDIS claim submission)',         'manual', 'B2B unattended OAuth wired, but live submission requires Services Australia vendor registration. Beta customers can prepare credentials; we submit claims manually for now.', 'No action — we''ll contact you when live submission is ready', NULL, 1),
  ('ccss',           'CCSS (Childcare Subsidy submission)',   'manual', 'CCS calculations and queue work end-to-end. Live submission requires Services Australia vendor registration (months-long process). We submit your batched claims manually during beta.',          'Verify your CCS rates against the current Family Assistance Guide before relying on calculations.', NULL, 2),
  ('stripe',         'Stripe (subscription billing)',         'manual', 'Plan changes are recorded but no automated charges yet. We invoice beta customers monthly via email.',                                                        'Reply to your invoice email to confirm or update billing details.', NULL, 3),
  ('basiq',          'Basiq (parent direct debit)',           'manual', 'DD authorisations are captured with full audit trail. Actual debits are processed manually during beta.',                                                  'No action.', NULL, 4),
  ('trial_expiry',   'Trial expiry enforcement',              'manual', 'Trials don''t auto-disable workspaces yet. We''ll personally contact customers approaching trial end with options.',                                       'Watch your inbox 7 days before trial expiry.', NULL, 5),
  ('air',            'AIR (Immunisation Register)',           'manual', 'Immunisation status is captured manually from the Immunisation History Statement uploaded by parents. Live AIR API integration is on the v2 roadmap.', 'Upload the Immunisation History Statement when you enrol a child.', NULL, 6),
  ('sentry',         'Sentry (error monitoring)',             'live',   'Frontend and edge function errors are captured automatically. Our team reviews issues daily.', NULL, NULL, 7),
  ('audit_logs',     'Audit logs',                            'live',   'Every regulatory write is logged. Available for export on request.',                          NULL, NULL, 8),
  ('rostering_block','Rostering qualification hard-block',    'live',   'DB-enforced. Educators with expired WWCC, first aid, or CPR cannot be rostered without a documented company-admin override.', NULL, NULL, 9)
ON CONFLICT (integration_key) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  state = EXCLUDED.state,
  status_message = EXCLUDED.status_message,
  user_action = EXCLUDED.user_action,
  display_order = EXCLUDED.display_order,
  updated_at = now();