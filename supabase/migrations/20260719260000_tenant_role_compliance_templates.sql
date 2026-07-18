-- Per-tenant override of the NDIS Worker Compliance Hub role -> required-doc templates.
-- Shape: { "support_worker": ["worker_screening","police_check",...], "registered_nurse": [...], ... }
-- Absent roles/keys fall back to the code defaults in src/lib/compliance-docs.ts ROLE_TEMPLATES.
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS role_compliance_templates jsonb;
