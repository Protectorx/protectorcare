-- Auto-grant the 'provider' routing role whenever a user is linked to a provider via
-- ndis.provider_users, so ProtectedRoute/Login can send them straight to /provider-portal and they
-- never reach the onboarding wizard (which spawns a tenant + company_admin — a self-promotion trap
-- that had been polluting prod with junk tenants). Idempotent; backfills existing provider users.
CREATE OR REPLACE FUNCTION public.grant_provider_role()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.user_id, 'provider') ON CONFLICT DO NOTHING;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.grant_provider_role() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS grant_provider_role ON ndis.provider_users;
CREATE TRIGGER grant_provider_role AFTER INSERT ON ndis.provider_users
  FOR EACH ROW EXECUTE FUNCTION public.grant_provider_role();

INSERT INTO public.user_roles (user_id, role)
SELECT user_id, 'provider'::app_role FROM ndis.provider_users
ON CONFLICT DO NOTHING;
