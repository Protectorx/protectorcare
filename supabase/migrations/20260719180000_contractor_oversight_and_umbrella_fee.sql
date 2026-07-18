-- Umbrella platform fee is now a configurable column (17% for umbrella contractors),
-- read by the billing engine (clientmgmt-finance onClientShiftCompleted) instead of a hardcode.
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS umbrella_fee_percent numeric NOT NULL DEFAULT 0.17;

-- Contractor oversight aggregation (registration shield: demonstrate genuine oversight of
-- each subcontractor). Called via the ndis-admin edge function (service role, which gates
-- platform_admin); the ndis schema is service-role-only, so no anon/authenticated grant.
CREATE OR REPLACE FUNCTION public.ndis_contractor_oversight()
RETURNS TABLE(
  provider_id uuid, entity_name text, status text,
  worker_count int, active_participants int,
  blocking_compliance_gaps int, open_incidents int,
  shifts_30d int, shifts_missing_notes_30d int, liability_shifts int
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  RETURN QUERY
  SELECT p.id, p.entity_name, p.status::text,
    (SELECT count(*)::int FROM public.employees e
       WHERE e.provider_id = p.id AND e.is_active AND e.deleted_at IS NULL),
    (SELECT count(*)::int FROM ndis.provider_allocations a
       WHERE a.provider_id = p.id AND a.status::text = 'active'),
    (SELECT count(DISTINCT dc.employee_id)::int FROM public.document_compliance dc
       JOIN public.employees e ON e.id = dc.employee_id
       WHERE e.provider_id = p.id AND dc.blocks_shifts
         AND (dc.expiry_date < CURRENT_DATE OR dc.status NOT IN ('valid','verified','approved'))),
    (SELECT count(*)::int FROM public.incidents i
       JOIN public.employees e ON e.id = i.employee_id
       WHERE e.provider_id = p.id AND i.status NOT IN ('resolved','closed')
         AND i.occurred_at > now() - interval '90 days'),
    (SELECT count(*)::int FROM public.client_shifts s
       JOIN public.employees e ON e.id = s.employee_id
       WHERE e.provider_id = p.id AND s.shift_date > CURRENT_DATE - 30),
    (SELECT count(*)::int FROM public.client_shifts s
       JOIN public.employees e ON e.id = s.employee_id
       WHERE e.provider_id = p.id AND s.shift_date > CURRENT_DATE - 30
         AND s.status = 'completed' AND (s.notes IS NULL OR length(trim(s.notes)) < 10)),
    (SELECT count(*)::int FROM public.client_shifts s
       JOIN public.employees e ON e.id = s.employee_id
       WHERE e.provider_id = p.id AND s.subcontractor_liability = true)
  FROM ndis.providers p
  ORDER BY p.entity_name;
END; $$;

REVOKE ALL ON FUNCTION public.ndis_contractor_oversight() FROM public;
REVOKE ALL ON FUNCTION public.ndis_contractor_oversight() FROM anon;
REVOKE ALL ON FUNCTION public.ndis_contractor_oversight() FROM authenticated;
