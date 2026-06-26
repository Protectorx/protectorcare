-- ─────────────────────────────────────────────────────────────────────
-- Tamper-evident DB-level audit triggers + hot-path composite indexes
-- ─────────────────────────────────────────────────────────────────────
-- Today `audit_logs` is only written when application code remembers
-- to call logAudit(). The NDIS auditor's job 12 months from now is to
-- answer "who modified participant X's care plan / funding on day Y"
-- and have a row to show for it. A missed app-side call leaves a
-- silent gap; a service-role insert that bypasses app code (common
-- for edge functions and the seed data path) leaves no trace at all.
--
-- This migration:
--   1. Defines a generic SECURITY DEFINER trigger that captures
--      INSERT/UPDATE/DELETE on a configurable table and writes a row
--      to audit_logs with tenant_id, actor (auth.uid()), action,
--      entity_type, entity_id and old/new payloads.
--   2. Attaches it to the high-value PII / billing tables: clients,
--      care_plans, invoices, payments, employees.
--   3. Adds the composite indexes recommended in the production
--      readiness audit so the hot-path queries don't degrade under
--      load.
-- ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.tg_audit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _tenant_id uuid;
  _entity_id uuid;
  _old jsonb := NULL;
  _new jsonb := NULL;
  _action text;
BEGIN
  -- tenant_id and id are by convention on every multi-tenant table.
  -- If the table doesn't have them, the trigger silently no-ops
  -- (better than aborting the user's write).
  IF TG_OP = 'DELETE' THEN
    _action := 'deleted';
    _old := to_jsonb(OLD);
    BEGIN _tenant_id := (OLD).tenant_id; EXCEPTION WHEN OTHERS THEN RETURN OLD; END;
    BEGIN _entity_id := (OLD).id;        EXCEPTION WHEN OTHERS THEN _entity_id := NULL; END;
  ELSIF TG_OP = 'UPDATE' THEN
    _action := 'updated';
    _old := to_jsonb(OLD);
    _new := to_jsonb(NEW);
    BEGIN _tenant_id := (NEW).tenant_id; EXCEPTION WHEN OTHERS THEN RETURN NEW; END;
    BEGIN _entity_id := (NEW).id;        EXCEPTION WHEN OTHERS THEN _entity_id := NULL; END;
  ELSE -- INSERT
    _action := 'created';
    _new := to_jsonb(NEW);
    BEGIN _tenant_id := (NEW).tenant_id; EXCEPTION WHEN OTHERS THEN RETURN NEW; END;
    BEGIN _entity_id := (NEW).id;        EXCEPTION WHEN OTHERS THEN _entity_id := NULL; END;
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, entity_type, entity_id, old_data, new_data
  ) VALUES (
    _tenant_id,
    auth.uid(),           -- null when triggered by a service-role write
    _action,
    TG_TABLE_NAME,
    _entity_id,
    _old,
    _new
  );

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.tg_audit_row IS
  'Generic row-level audit trigger. Captures tenant_id, actor, action, entity, before/after payloads.';

-- Attach to PII + billing tables. Idempotent: drop-then-create.
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT unnest(ARRAY[
      'clients',
      'care_plans',
      'invoices',
      'payments',
      'employees'
    ])
  LOOP
    -- Skip tables that don't exist in this DB (defensive — care_plans
    -- and employees are added by later migrations and the table list
    -- may evolve).
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = t
    ) THEN
      RAISE NOTICE 'tg_audit_row: skipping missing table %', t;
      CONTINUE;
    END IF;

    EXECUTE format('DROP TRIGGER IF EXISTS audit_row_trigger ON public.%I;', t);
    EXECUTE format(
      'CREATE TRIGGER audit_row_trigger
         AFTER INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.tg_audit_row();',
      t
    );
  END LOOP;
END $$;

-- ─── Composite indexes for hot paths ─────────────────────────────────

-- Event-bus queue scan: pending events ordered by creation time.
CREATE INDEX IF NOT EXISTS idx_system_events_status_created
  ON public.system_events (status, created_at)
  WHERE status IN ('pending', 'processing');

-- Tenant-scoped invoice listings (overdue, by status, recent).
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_status_created
  ON public.invoices (tenant_id, status, created_at DESC)
  WHERE deleted_at IS NULL;

-- DLQ scanner: pick up retryable items in order.
CREATE INDEX IF NOT EXISTS idx_dlq_status_next_retry
  ON public.dead_letter_events (status, next_retry_at)
  WHERE status IN ('pending', 'retrying');
