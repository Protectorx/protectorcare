-- HIGH-severity SECURITY DEFINER logic fixes (remediation directive BLOCKER 3).
-- Forensic body-review found two exploitable flaws the advisor metadata scan
-- could not see. Both fixes are non-breaking for legitimate callers:
--   * create_shift_with_override — only caller (ShiftsTab.tsx) passes its own tenant.
--   * decrypt_client_pii — no live caller today (print-document TODO + tests only).
-- See docs/security/security-definer-triage.md.

BEGIN;

-- ── FIX 1: create_shift_with_override — cross-tenant write / audit forgery ────
-- Was: _tenant_id := (_shift->>'tenant_id')::uuid  (attacker-controlled payload).
-- Now: tenant is derived from the caller's session; the referenced client and
-- employee must belong to that tenant. A tenant-A admin can no longer forge
-- shifts or regulatory-override audit rows into tenant B.
CREATE OR REPLACE FUNCTION public.create_shift_with_override(_shift jsonb, _justification text, _blocked_reasons jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _user_id uuid := auth.uid();
  _tenant_id uuid;
  _employee_id uuid;
  _client_id uuid;
  _is_admin boolean;
  _shift_id uuid;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  -- Tenant is the caller's own — NEVER the payload's.
  _tenant_id := public.get_user_tenant_id(_user_id);
  IF _tenant_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no tenant';
  END IF;

  SELECT public.has_role(_user_id, 'company_admin'::app_role)
      OR public.has_role(_user_id, 'platform_admin'::app_role)
    INTO _is_admin;

  IF NOT _is_admin THEN
    RAISE EXCEPTION 'Only company_admin or platform_admin may override the rostering hard-block';
  END IF;

  IF length(coalesce(_justification, '')) < 20 THEN
    RAISE EXCEPTION 'Override justification must be at least 20 characters';
  END IF;

  _employee_id := (_shift->>'employee_id')::uuid;
  _client_id   := (_shift->>'client_id')::uuid;

  -- Referenced client + employee must belong to the caller's tenant.
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _client_id AND c.tenant_id = _tenant_id) THEN
    RAISE EXCEPTION 'client_id % is not in the caller''s tenant', _client_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = _employee_id AND e.tenant_id = _tenant_id) THEN
    RAISE EXCEPTION 'employee_id % is not in the caller''s tenant', _employee_id;
  END IF;

  -- 1. Regulatory override audit row.
  INSERT INTO public.childcare_rostering_overrides (
    tenant_id, employee_id, shift_start, shift_end,
    blocked_reasons, override_justification, overridden_by
  ) VALUES (
    _tenant_id,
    _employee_id,
    ((_shift->>'shift_date') || 'T' || (_shift->>'start_time'))::timestamptz,
    ((_shift->>'shift_date') || 'T' || (_shift->>'end_time'))::timestamptz,
    _blocked_reasons,
    _justification,
    _user_id
  );

  -- 2. General audit log entry.
  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, entity_type, new_data
  ) VALUES (
    _tenant_id,
    _user_id,
    'childcare_rostering_override',
    'client_shifts',
    jsonb_build_object(
      'employee_id', _employee_id,
      'shift_start', (_shift->>'shift_date') || 'T' || (_shift->>'start_time'),
      'blocked_reasons', _blocked_reasons,
      'justification', _justification
    )
  );

  -- 3. Insert the shift with regulatory_override = true. Trigger short-circuits.
  INSERT INTO public.client_shifts (
    tenant_id, client_id, employee_id, shift_date, start_time, end_time,
    notes, ndis_support_item_number, unit_price, created_by,
    segment, status, compliance_status, regulatory_override
  ) VALUES (
    _tenant_id,
    _client_id,
    _employee_id,
    (_shift->>'shift_date')::date,
    (_shift->>'start_time')::time,
    (_shift->>'end_time')::time,
    _shift->>'notes',
    _shift->>'ndis_support_item_number',
    coalesce((_shift->>'unit_price')::numeric, 0),
    _user_id::text,
    coalesce(_shift->>'segment', 'ndis'),
    'scheduled',
    'pending',
    true
  )
  RETURNING id INTO _shift_id;

  RETURN _shift_id;
END;
$function$;

-- ── FIX 2: decrypt_client_pii — add role gate + access logging ────────────────
-- Was: any authenticated tenant member could decrypt every client's NDIS /
-- aged-care number (tenant-scoped but not role-scoped).
-- Now: limited to company_admin / platform_admin / manager, and each decrypt is
-- logged to audit_logs (Core Module Information Management evidence). The
-- tenant fail-closed guard is retained (cross-tenant regression test still green).
-- NOTE: no live caller today — adjust the role set with product sign-off before
-- wiring the print-document PII cutover.
CREATE OR REPLACE FUNCTION public.decrypt_client_pii(_client_id uuid)
 RETURNS TABLE(ndis_number text, aged_care_number text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  k text;
  r record;
  _uid uuid := auth.uid();
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
BEGIN
  -- Role gate: PII decryption is a privileged action, not a default for every
  -- authenticated tenant member.
  IF NOT (
        public.has_role(_uid, 'company_admin'::app_role)
     OR public.has_role(_uid, 'platform_admin'::app_role)
     OR public.has_role(_uid, 'manager'::app_role)
  ) THEN
    RETURN;
  END IF;

  SELECT c.tenant_id, c.ndis_number_enc, c.aged_care_number_enc
  INTO r
  FROM public.clients c
  WHERE c.id = _client_id;

  IF NOT FOUND THEN RETURN; END IF;

  -- Fail closed on tenant.
  IF _caller_tenant IS NULL OR r.tenant_id IS DISTINCT FROM _caller_tenant THEN
    RETURN;
  END IF;

  -- Log the PII access before returning plaintext.
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (_caller_tenant, _uid, 'client_pii_decrypt', 'clients',
          jsonb_build_object('client_id', _client_id));

  k := public._pii_key();

  RETURN QUERY SELECT
    CASE WHEN r.ndis_number_enc      IS NOT NULL THEN pgp_sym_decrypt(r.ndis_number_enc,      k) END,
    CASE WHEN r.aged_care_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.aged_care_number_enc, k) END;
END;
$function$;

COMMIT;
