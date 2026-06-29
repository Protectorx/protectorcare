-- Foundation for the unified role-based access model.
--
-- Adds three user roles to the app_role enum:
--   'auditor' — read-only access to everything (no mutations)
--   'family'  — family-portal login (read-only + submits update/service requests)
--   'client'  — client-portal login (requests additional hours / services)
--
-- ADD VALUE IF NOT EXISTS is idempotent. These statements only add labels and do
-- not reference them, so they are safe to run in the migration transaction.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'auditor';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'family';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'client';
