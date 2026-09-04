-- Phase A4 — SECURITY DEFINER surface hardening (prod-drift review, 3 Sep 2026).
--
-- The July remediation (definer triage + grant sweep + CI gate) was sound, but
-- prod drifted past it because Postgres grants EXECUTE to PUBLIC by default on
-- every new function. Findings from reviewing the live surface:
--
--   1. 13 trigger functions created after the July TRIGGER-LOCK sweep were
--      executable by anon/authenticated. Triggers run as the table owner and
--      never need caller EXECUTE — pure default-grant regression.
--   2. adjust_stock() trusted a caller-supplied _tenant_id: any authenticated
--      user could move ANOTHER tenant's stock (IDOR). Browser (Inventory.tsx)
--      is a legitimate caller, so the fix is an in-body tenant guard.
--   3. migration_find_duplicate() decrypts NDIS numbers to compare against a
--      caller-supplied candidate under a caller-supplied tenant id — a
--      cross-tenant PII existence oracle. migration_resolve_client() likewise
--      resolves client names under any tenant id. Browser (DataMigration.tsx)
--      is legitimate → in-body tenant guards.
--   4. claim_gates_for() exposed any tenant's claim-gate config → guard.
--   5. Functions with NO client callers held authenticated (and one anon)
--      grants: worker_mobile_lookup_by_email (email→employee oracle; only the
--      worker-mobile-pin-verify edge fn calls it, service-role),
--      mark_overdue_regulatory_notifications (cron), recompute_entity_onboarding
--      (SQL-internal), lodge_privacy_complaint (no caller anywhere — the public
--      complaint path goes submit-form → form_submissions → bridge trigger),
--      unattributed_upload_scans (was service-role only by design; an
--      authenticated grant crept back).
--   6. The ROOT CAUSE gets closed: default EXECUTE on future public functions
--      is revoked, so a new RPC is callable only once its migration grants it
--      explicitly — which is already the house style, and the failure mode is
--      a loud permission error, never a silent exposure.
--
-- Deliberately KEPT anon-executable (with the CI-gate allowlist updated):
-- tenant_tz and upload_read_allowed — helpers evaluated inside storage/RLS
-- policy contexts; the existing token-auth worker-mobile surface; the public
-- knowledge-hub feeds; and the RLS helpers referenced by {public} policies.

-- ---------------------------------------------------------------------------
-- 1. Trigger functions: no client role may EXECUTE any of them, ever.
-- ---------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Close the root cause: new functions are not client-callable by default.
--    (Applies to functions created by the migration role from now on. Every
--    new RPC must carry an explicit GRANT EXECUTE — already the house style.)
-- ---------------------------------------------------------------------------
alter default privileges in schema public revoke execute on functions from public;

-- ---------------------------------------------------------------------------
-- 3. In-body tenant guards for browser-called functions that trusted a
--    caller-supplied tenant id. auth.uid() IS NULL = service/cron context.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.adjust_stock(_product_id uuid, _tenant_id uuid, _type text, _quantity integer, _warehouse_id uuid DEFAULT NULL::uuid, _reference text DEFAULT NULL::text, _created_by uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_delta INTEGER;
BEGIN
  -- The tenant id is caller-supplied; without this check any authenticated
  -- user could move another tenant's stock.
  IF auth.uid() IS NOT NULL
     AND NOT public.has_role(auth.uid(), 'platform_admin')
     AND _tenant_id IS DISTINCT FROM public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'access denied for this organisation' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = _product_id AND tenant_id = _tenant_id) THEN
    RAISE EXCEPTION 'Product not found or access denied';
  END IF;
  IF _quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be positive (got %)', _quantity;
  END IF;
  v_delta := CASE _type
    WHEN 'in' THEN _quantity WHEN 'out' THEN -_quantity
    WHEN 'adjustment' THEN _quantity WHEN 'transfer' THEN -_quantity
    ELSE NULL
  END;
  IF v_delta IS NULL THEN
    RAISE EXCEPTION 'Unknown movement type: %', _type;
  END IF;
  INSERT INTO public.stock_movements (tenant_id, product_id, warehouse_id, quantity, type, reference, created_by)
  VALUES (_tenant_id, _product_id, _warehouse_id, _quantity, _type, _reference, _created_by);
  UPDATE public.products
  SET stock_qty = GREATEST(0, stock_qty + v_delta), updated_at = now()
  WHERE id = _product_id AND tenant_id = _tenant_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.migration_find_duplicate(_tenant_id uuid, _entity text, _candidate jsonb)
 RETURNS TABLE(match_id uuid, match_type text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  _natural_match uuid;
  _external_match uuid;
BEGIN
  -- This function decrypts PII (NDIS numbers) for comparison. Without the
  -- guard it was a cross-tenant existence oracle for any authenticated user.
  IF auth.uid() IS NOT NULL
     AND NOT public.has_role(auth.uid(), 'platform_admin')
     AND _tenant_id IS DISTINCT FROM public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'access denied for this organisation' USING ERRCODE = '42501';
  END IF;

  IF _entity NOT IN ('clients', 'employees', 'invoices') THEN
    RAISE EXCEPTION 'Unsupported entity for migration: %', _entity;
  END IF;

  IF _entity = 'clients' AND _candidate->>'ndis_number' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.clients
     WHERE tenant_id = _tenant_id
       AND ndis_number_enc IS NOT NULL
       AND pgp_sym_decrypt(ndis_number_enc, public._pii_key()) = _candidate->>'ndis_number'
     LIMIT 1;
  ELSIF _entity = 'employees' AND _candidate->>'email' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.employees
     WHERE tenant_id = _tenant_id AND lower(email) = lower(_candidate->>'email')
     LIMIT 1;
  ELSIF _entity = 'invoices' AND _candidate->>'invoice_number' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.invoices
     WHERE tenant_id = _tenant_id AND invoice_number = _candidate->>'invoice_number'
     LIMIT 1;
  END IF;

  IF _natural_match IS NOT NULL THEN
    RETURN QUERY SELECT _natural_match, 'natural'::text;
    RETURN;
  END IF;

  IF _candidate->>'external_id' IS NOT NULL THEN
    EXECUTE format(
      'SELECT id FROM public.%I WHERE tenant_id = $1 AND external_id = $2 LIMIT 1',
      _entity
    ) INTO _external_match
    USING _tenant_id, _candidate->>'external_id';
  END IF;

  IF _external_match IS NOT NULL THEN
    RETURN QUERY SELECT _external_match, 'external'::text;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.migration_resolve_client(_tenant_id uuid, _client_name text)
 RETURNS TABLE(client_id uuid, match_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.has_role(auth.uid(), 'platform_admin')
     AND _tenant_id IS DISTINCT FROM public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'access denied for this organisation' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH matches AS (
    SELECT id
      FROM public.clients
     WHERE tenant_id = _tenant_id
       AND lower(trim(name)) = lower(trim(_client_name))
       AND deleted_at IS NULL
  )
  SELECT
    (SELECT id FROM matches LIMIT 1),
    (SELECT count(*)::int FROM matches);
END;
$function$;

create or replace function public.claim_gates_for(_tenant uuid)
returns public.claim_gate_config
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare c public.claim_gate_config;
begin
  -- Gate config is per-tenant policy; only the tenant (or platform admin /
  -- service context) may read it.
  if auth.uid() is not null
     and not public.has_role(auth.uid(), 'platform_admin')
     and _tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'access denied for this organisation' using errcode = '42501';
  end if;
  select * into c from public.claim_gate_config where tenant_id = _tenant;
  if not found then
    -- Defaults for a tenant that has never configured anything. 'warn' honours
    -- the 2026-27 recommended-max pricing posture; window 0 means the statutory
    -- window applies with no organisational narrowing.
    c.tenant_id := _tenant;
    c.price_cap_mode := 'warn';
    c.claim_window_days := 0;
    c.require_attendance := false;
    c.remittance_days_after_funder_payment := 7;
    c.require_funder_payment_before_remittance := false;
  end if;
  return c;
end $$;

-- ---------------------------------------------------------------------------
-- 4. No-client-caller functions drop to service-role only.
-- ---------------------------------------------------------------------------
revoke execute on function public.worker_mobile_lookup_by_email(text) from public, anon, authenticated;
revoke execute on function public.mark_overdue_regulatory_notifications() from public, anon, authenticated;
revoke execute on function public.recompute_entity_onboarding(uuid) from public, anon, authenticated;
revoke execute on function public.lodge_privacy_complaint(uuid, text, text, text, text, boolean, boolean, text, date, text) from public, anon, authenticated;
revoke execute on function public.unattributed_upload_scans() from public, anon, authenticated;
grant execute on function public.worker_mobile_lookup_by_email(text) to service_role;
grant execute on function public.mark_overdue_regulatory_notifications() to service_role;
grant execute on function public.recompute_entity_onboarding(uuid) to service_role;
grant execute on function public.lodge_privacy_complaint(uuid, text, text, text, text, boolean, boolean, text, date, text) to service_role;
grant execute on function public.unattributed_upload_scans() to service_role;

-- ---------------------------------------------------------------------------
-- 5. The migration proves its own claims.
-- ---------------------------------------------------------------------------
do $$
declare v_extra text[];
        v_expected text[] := array[
          'family_portal_update_health_record','get_public_knowledge_article','get_user_tenant_id',
          'has_role','is_childcare_manager','list_public_knowledge_articles','tenant_tz',
          'upload_read_allowed','worker_mobile_clock_in','worker_mobile_clock_out',
          'worker_mobile_get_payslips','worker_mobile_get_self','worker_mobile_get_today_shifts',
          'worker_mobile_list_qualifications','worker_mobile_validate_session'];
begin
  -- Anon-executable definer surface = exactly the reviewed allowlist.
  select array_agg(p.proname order by p.proname) into v_extra
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('anon', p.oid, 'EXECUTE')
     and p.proname <> all(v_expected);
  if v_extra is not null then
    raise exception 'anon-executable definer functions outside the reviewed allowlist: %', v_extra;
  end if;

  -- No trigger function is client-executable.
  select array_agg(p.proname order by p.proname) into v_extra
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prorettype = 'trigger'::regtype
     and (has_function_privilege('anon', p.oid, 'EXECUTE')
          or has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  if v_extra is not null then
    raise exception 'client-executable trigger functions remain: %', v_extra;
  end if;

  -- The IDOR guards are present.
  if position('access denied for this organisation' in
       pg_get_functiondef('public.adjust_stock(uuid,uuid,text,integer,uuid,text,uuid)'::regprocedure)) = 0
     or position('access denied for this organisation' in
       pg_get_functiondef('public.migration_find_duplicate(uuid,text,jsonb)'::regprocedure)) = 0 then
    raise exception 'tenant guards missing from adjust_stock / migration_find_duplicate';
  end if;
end $$;
