-- App-routing role for subcontractor provider users (mirrors 'partner'). Not referenced in any RLS
-- policy (provider data access is via ndis.provider_users + ndis_provider_portal_data); this value
-- only lets ProtectedRoute/Login route providers to /provider-portal before the onboarding guard,
-- closing the self-promotion trap. Added in its own migration so it can be USED by the next one.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'provider';
