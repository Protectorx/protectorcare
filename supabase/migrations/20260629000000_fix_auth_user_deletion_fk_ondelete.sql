-- Fix user deletion: add ON DELETE rules to FKs referencing auth.users(id)
-- that currently default to NO ACTION (which blocks DELETE on auth.users).
--
-- Scope: only public-schema FKs that were NO ACTION. auth.* internal FKs and
-- already-ruled FKs (profiles, user_roles, employees, etc.) are intentionally
-- untouched.
--
-- Idempotent: every change is DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT, so
-- re-running re-establishes the desired rule. Wrapped in a single transaction.
--
-- All referenced columns confirmed to be auth.users(id).
-- The two NOT NULL columns use Option A: drop NOT NULL + SET NULL, so audit and
-- assignment records are retained on user deletion (attribution becomes NULL).

BEGIN;

-- ============================================================================
-- NULLABLE columns -> ON DELETE SET NULL  (13 constraints, safe to apply)
-- ============================================================================

ALTER TABLE public.agent_approvals DROP CONSTRAINT IF EXISTS agent_approvals_reviewed_by_fkey;
ALTER TABLE public.agent_approvals
  ADD CONSTRAINT agent_approvals_reviewed_by_fkey
  FOREIGN KEY (reviewed_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.agents DROP CONSTRAINT IF EXISTS agents_created_by_fkey;
ALTER TABLE public.agents
  ADD CONSTRAINT agents_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.audit_section_reviews DROP CONSTRAINT IF EXISTS audit_section_reviews_created_by_fkey;
ALTER TABLE public.audit_section_reviews
  ADD CONSTRAINT audit_section_reviews_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.crm_activities DROP CONSTRAINT IF EXISTS crm_activities_created_by_fkey;
ALTER TABLE public.crm_activities
  ADD CONSTRAINT crm_activities_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.crm_contacts DROP CONSTRAINT IF EXISTS crm_contacts_created_by_fkey;
ALTER TABLE public.crm_contacts
  ADD CONSTRAINT crm_contacts_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.crm_deals DROP CONSTRAINT IF EXISTS crm_deals_assigned_to_fkey;
ALTER TABLE public.crm_deals
  ADD CONSTRAINT crm_deals_assigned_to_fkey
  FOREIGN KEY (assigned_to) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.leave_requests DROP CONSTRAINT IF EXISTS leave_requests_reviewed_by_fkey;
ALTER TABLE public.leave_requests
  ADD CONSTRAINT leave_requests_reviewed_by_fkey
  FOREIGN KEY (reviewed_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_created_by_fkey;
ALTER TABLE public.projects
  ADD CONSTRAINT projects_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.sales_orders DROP CONSTRAINT IF EXISTS sales_orders_created_by_fkey;
ALTER TABLE public.sales_orders
  ADD CONSTRAINT sales_orders_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.stock_movements DROP CONSTRAINT IF EXISTS stock_movements_created_by_fkey;
ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_assigned_to_fkey;
ALTER TABLE public.tasks
  ADD CONSTRAINT tasks_assigned_to_fkey
  FOREIGN KEY (assigned_to) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS tasks_created_by_fkey;
ALTER TABLE public.tasks
  ADD CONSTRAINT tasks_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.workflows DROP CONSTRAINT IF EXISTS workflows_created_by_fkey;
ALTER TABLE public.workflows
  ADD CONSTRAINT workflows_created_by_fkey
  FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL;

-- ============================================================================
-- NOT NULL columns -> Option A applied: drop NOT NULL + ON DELETE SET NULL
-- (2 constraints). Chosen so audit/assignment records are RETAINED when the
-- referenced user is deleted; only the user attribution becomes NULL.
-- DROP NOT NULL is a no-op if already nullable, so this stays idempotent.
-- ============================================================================

-- ---- audit_results.auditor_user_id ----
ALTER TABLE public.audit_results ALTER COLUMN auditor_user_id DROP NOT NULL;
ALTER TABLE public.audit_results DROP CONSTRAINT IF EXISTS audit_results_auditor_user_id_fkey;
ALTER TABLE public.audit_results
  ADD CONSTRAINT audit_results_auditor_user_id_fkey
  FOREIGN KEY (auditor_user_id) REFERENCES auth.users (id) ON DELETE SET NULL;

-- ---- auditor_assignments.assigned_by ----
ALTER TABLE public.auditor_assignments ALTER COLUMN assigned_by DROP NOT NULL;
ALTER TABLE public.auditor_assignments DROP CONSTRAINT IF EXISTS auditor_assignments_assigned_by_fkey;
ALTER TABLE public.auditor_assignments
  ADD CONSTRAINT auditor_assignments_assigned_by_fkey
  FOREIGN KEY (assigned_by) REFERENCES auth.users (id) ON DELETE SET NULL;

COMMIT;
