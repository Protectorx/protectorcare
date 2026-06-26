-- ─────────────────────────────────────────────────────────────────────
-- Make tg_audit_row exception-safe
-- ─────────────────────────────────────────────────────────────────────
-- The previous body wrapped tenant_id / id access in BEGIN/EXCEPTION
-- but left the actual INSERT INTO audit_logs without a guard. If
-- audit_logs is locked, full, RLS-rejects the write, or has a
-- constraint that the captured row happens to violate, the user's
-- underlying write (e.g. CREATE CLIENT) aborts with no visible reason
-- in the UI.
--
-- Safety wins over completeness here: capture and log the failure
-- via NOTICE (surfaces in Supabase function logs), never block the
-- user-facing write. The application-level logAudit() call in app
-- code remains the primary audit surface; this DB trigger is the
-- catchall, and catchalls should not break user flows.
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
  ELSE
    _action := 'created';
    _new := to_jsonb(NEW);
    BEGIN _tenant_id := (NEW).tenant_id; EXCEPTION WHEN OTHERS THEN RETURN NEW; END;
    BEGIN _entity_id := (NEW).id;        EXCEPTION WHEN OTHERS THEN _entity_id := NULL; END;
  END IF;

  BEGIN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, entity_type, entity_id, old_data, new_data
    ) VALUES (
      _tenant_id, auth.uid(), _action, TG_TABLE_NAME, _entity_id, _old, _new
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'tg_audit_row failed for table % op %: % %',
      TG_TABLE_NAME, TG_OP, SQLERRM, SQLSTATE;
  END;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
