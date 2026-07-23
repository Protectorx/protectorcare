-- SCHADS award cutover — worker classification mapping (draft for tenant sign-off).
-- The award resolver needs each worker's (stream, level, pay_point, employment_type). Employees already
-- carry level/pay_point/employment_type; the missing dimension is STREAM. This table holds a PROVISIONAL,
-- per-worker-overridable mapping that a tenant admin confirms before that tenant is cut over to award
-- rates. It is deliberately separate from the live employee record so an unconfirmed guess never drives
-- pay. status flips provisional → confirmed at sign-off; only then does a tenant become eligible for cutover.
--
-- IMPORTANT: this is NOT authority to reclassify anyone. Every row is provisional until a tenant admin
-- confirms it; ambiguous cases must be reviewed, not left on the default. The default stream is 'sacs'
-- purely because it is the only stream spanning all 8 levels (so no row is left un-resolvable) — it is a
-- placeholder, not a determination.

CREATE TABLE IF NOT EXISTS public.schads_worker_mapping (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES public.tenants(id),
  employee_id           uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  stream                text NOT NULL,
  classification_level  integer NOT NULL,
  pay_point             integer NOT NULL DEFAULT 1,
  employment_type       text NOT NULL,
  status                text NOT NULL DEFAULT 'provisional',
  basis                 text,
  confirmed_by          uuid,
  confirmed_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT swm_employee_uniq UNIQUE (employee_id),
  CONSTRAINT swm_stream_chk  CHECK (stream IN ('sacs','crisis_accommodation','family_day_care','home_care_disability','home_care_aged')),
  CONSTRAINT swm_emptype_chk CHECK (employment_type IN ('full_time_part_time','casual')),
  CONSTRAINT swm_status_chk  CHECK (status IN ('provisional','confirmed'))
);
CREATE INDEX IF NOT EXISTS idx_swm_tenant_status ON public.schads_worker_mapping(tenant_id, status);

ALTER TABLE public.schads_worker_mapping ENABLE ROW LEVEL SECURITY;

-- Tenant isolation (mirrors schads_pay_rates), tightened to staff — a worker must never see or edit
-- classification mappings (self-reclassification risk). Auditors are read-only.
CREATE POLICY "Tenant members access worker mapping" ON public.schads_worker_mapping
  FOR ALL USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY swm_staff_only ON public.schads_worker_mapping AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL)
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL);
CREATE POLICY swm_auditor_no_insert ON public.schads_worker_mapping AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (NOT public.current_user_is_auditor());
CREATE POLICY swm_auditor_no_update ON public.schads_worker_mapping AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (NOT public.current_user_is_auditor());
CREATE POLICY swm_auditor_no_delete ON public.schads_worker_mapping AS RESTRICTIVE FOR DELETE TO authenticated
  USING (NOT public.current_user_is_auditor());

-- Seed a provisional draft for every active employee: level / pay_point / employment_type carried from
-- the employee record; stream defaulted (must be confirmed).
INSERT INTO public.schads_worker_mapping
  (tenant_id, employee_id, stream, classification_level, pay_point, employment_type, status, basis)
SELECT e.tenant_id, e.id,
       'sacs',
       COALESCE(e.schads_level, 1),
       COALESCE(e.schads_pay_point, 1),
       CASE WHEN lower(COALESCE(e.schads_employment_type,'')) = 'casual' THEN 'casual' ELSE 'full_time_part_time' END,
       'provisional',
       'auto-seed: level/pay_point/employment_type from employee record; stream defaulted to sacs — confirm per worker'
FROM public.employees e
WHERE e.is_active = true
ON CONFLICT (employee_id) DO NOTHING;
