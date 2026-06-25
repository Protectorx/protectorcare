
-- Allow authenticated users to create a tenant (for onboarding)
CREATE POLICY "Authenticated users can create a tenant"
  ON public.tenants FOR INSERT
  TO authenticated
  WITH CHECK (true);
