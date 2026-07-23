-- Module 6 Part A. employees had only a tenant-wide permissive policy — any tenant member (incl. a
-- line worker) could read/write EVERY employee row (bank/super/salary). Two hardenings:
--   1) worker_self_scope: a worker may only touch their OWN row (closes cross-worker access).
--   2) a field guard: a worker may self-edit ONLY contact fields — bank/super/employment changes are
--      forced through a manager / change request (this also closes the Part-B safeguard bypass).
-- Plus an audit trigger for contact-detail changes.

CREATE POLICY worker_self_scope ON public.employees AS RESTRICTIVE FOR ALL TO authenticated
  USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR id = public.my_employee_id())
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR id = public.my_employee_id());
CREATE POLICY worker_no_delete ON public.employees AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL);

-- A worker may change ONLY contact fields on their own row; anything else (bank/super/employment) is blocked.
CREATE OR REPLACE FUNCTION public.employees_worker_field_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id();
        safe text[] := ARRAY['phone','email','address','emergency_contact_name','emergency_contact_phone','emergency_contact_relationship','updated_at'];
BEGIN
  IF v_emp IS NULL OR v_emp <> NEW.id OR public.is_tenant_staff(auth.uid()) THEN RETURN NEW; END IF;
  IF (to_jsonb(OLD) - safe) IS DISTINCT FROM (to_jsonb(NEW) - safe) THEN
    RAISE EXCEPTION 'workers can self-edit only contact details; bank, super and employment changes need a manager or a change request';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS employees_worker_field_guard ON public.employees;
CREATE TRIGGER employees_worker_field_guard BEFORE UPDATE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.employees_worker_field_guard();

-- Audit contact-detail changes (by anyone).
CREATE OR REPLACE FUNCTION public.employees_audit_contact_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE changed jsonb := '{}'::jsonb;
BEGIN
  IF NEW.phone IS DISTINCT FROM OLD.phone THEN changed := changed || jsonb_build_object('phone', NEW.phone); END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN changed := changed || jsonb_build_object('email', NEW.email); END IF;
  IF NEW.address IS DISTINCT FROM OLD.address THEN changed := changed || jsonb_build_object('address', NEW.address); END IF;
  IF NEW.emergency_contact_name IS DISTINCT FROM OLD.emergency_contact_name
     OR NEW.emergency_contact_phone IS DISTINCT FROM OLD.emergency_contact_phone
     OR NEW.emergency_contact_relationship IS DISTINCT FROM OLD.emergency_contact_relationship THEN
    changed := changed || jsonb_build_object('emergency_contact',
      jsonb_build_object('name', NEW.emergency_contact_name, 'phone', NEW.emergency_contact_phone, 'relationship', NEW.emergency_contact_relationship));
  END IF;
  IF changed <> '{}'::jsonb THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      VALUES (NEW.tenant_id, auth.uid(), 'employee_details_updated', 'employee', NEW.id, changed);
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS employees_audit_contact_change ON public.employees;
CREATE TRIGGER employees_audit_contact_change AFTER UPDATE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.employees_audit_contact_change();
