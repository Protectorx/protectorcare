-- Attach enforce_childcare_capability() to every tenant-scoped childcare
-- table. Static audit found the function defined but unbound.
DO $$
DECLARE
  _table text;
  _tables text[] := ARRAY[
    'childcare_centres',
    'childcare_rooms',
    'childcare_enrolments',
    'childcare_bookings',
    'childcare_attendance',
    'childcare_kiosk_devices',
    'childcare_guardians',
    'childcare_family_ccs_profiles',
    'childcare_daily_reports',
    'childcare_ccs_claim_queue',
    'childcare_parent_dd_authorisations',
    'childcare_nqf_quality_areas',
    'childcare_qip_actions',
    'childcare_child_health_records',
    'childcare_acecqa_assessments',
    'childcare_educator_qualifications',
    'childcare_rostering_overrides'
  ];
BEGIN
  FOREACH _table IN ARRAY _tables LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = _table
    ) THEN
      RAISE NOTICE 'Skipping % — table does not exist', _table;
      CONTINUE;
    END IF;

    EXECUTE format(
      'DROP TRIGGER IF EXISTS trg_%I_capability_gate ON public.%I',
      _table, _table
    );
    EXECUTE format(
      'CREATE TRIGGER trg_%I_capability_gate
         BEFORE INSERT OR UPDATE OR DELETE ON public.%I
         FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability()',
      _table, _table
    );
  END LOOP;
END;
$$;

-- Audit row per tenant noting the retroactive wiring.
INSERT INTO public.audit_logs (
  tenant_id, user_id, action, entity_type, new_data
)
SELECT
  t.id,
  NULL,
  'capability_gate_triggers_wired',
  'system',
  jsonb_build_object(
    'tables_gated', 17,
    'note', 'Retroactively attached enforce_childcare_capability triggers to all childcare-prefixed tenant-scoped tables. Prior to this migration, the gate function existed but was unbound.'
  )
FROM public.tenants t;