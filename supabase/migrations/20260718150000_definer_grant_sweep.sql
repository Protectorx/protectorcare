-- SECURITY DEFINER grant sweep (remediation directive BLOCKER 2).
-- Categorisation + call-site verification: docs/security/security-definer-triage.md.
-- Supersedes the earlier draft 20260718123000 (which over-revoked the mobile surface).
--
-- Safe because call-sites were verified:
--   * EDGE-WRAP fns are reached ONLY via service-role edge functions.
--   * REVOKE-ANON fns are called only from authenticated desktop contexts.
--   * The worker-mobile token-auth RPCs (validate_session/get_self/get_today_shifts/
--     list_qualifications) are DELIBERATELY LEFT anon-executable — the mobile app calls
--     them directly with the anon key (custom session-token auth). See KEEP-ANON below.
--   * has_role / get_user_tenant_id / is_childcare_manager are LEFT anon-executable —
--     they are referenced by {public} RLS policies; revoking anon would make those
--     policies error instead of cleanly denying for anon.

BEGIN;

-- ── EDGE-WRAP: service-role only (revoke PUBLIC, anon, authenticated) ─────────
REVOKE EXECUTE ON FUNCTION public.worker_mobile_verify_pin(_employee_id uuid, _pin_hash text)                          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.worker_mobile_validate_invite(_token text)                                          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.worker_mobile_complete_setup(_token text, _pin_hash text, _device_info jsonb)       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.worker_mobile_get_qualification_meta(_session_token text, _qualification_id uuid)   FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.worker_mobile_set_qualification_document_url(_session_token text, _qualification_id uuid, _document_url text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.family_portal_user_from_token(_token text)                                          FROM PUBLIC, anon, authenticated;

-- ── REVOKE-ANON: keep authenticated (revoke PUBLIC, anon) ─────────────────────
REVOKE EXECUTE ON FUNCTION public.current_user_is_auditor()                                                           FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.tenant_has_capability(_tenant_id uuid, _capability text)                            FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_tenant_plan(_tenant_id uuid)                                                    FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.sah_price_cap(_tenant_id uuid, _service_code text, _on_date date)                   FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_roster_educator(_employee_id uuid, _shift_start timestamp with time zone)       FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.childcare_room_ratio_status(_room_id uuid, _date date)                              FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_employee_qualification(_employee_id uuid, _qualification_type qualification_type_enum, _qualification_number text, _issuing_state text, _issue_date date, _expiry_date date, _notes text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.delete_employee_qualification(_qualification_id uuid)                               FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_qualification_document_url(_qualification_id uuid, _document_url text)           FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.list_employee_qualifications(_employee_id uuid)                                     FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_qualification_document_path(_qualification_id uuid)                             FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.auditor_begin_session()                                                            FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.migration_find_duplicate(_tenant_id uuid, _entity text, _candidate jsonb)           FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.migration_resolve_client(_tenant_id uuid, _client_name text)                        FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.notify_managers_of_audit(_audit_result_id uuid)                                     FROM PUBLIC, anon;

-- Re-affirm authenticated EXECUTE (idempotent; guards PUBLIC-only originals).
GRANT EXECUTE ON FUNCTION public.current_user_is_auditor()                                                            TO authenticated;
GRANT EXECUTE ON FUNCTION public.tenant_has_capability(_tenant_id uuid, _capability text)                             TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_tenant_plan(_tenant_id uuid)                                                     TO authenticated;
GRANT EXECUTE ON FUNCTION public.sah_price_cap(_tenant_id uuid, _service_code text, _on_date date)                    TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_roster_educator(_employee_id uuid, _shift_start timestamp with time zone)        TO authenticated;
GRANT EXECUTE ON FUNCTION public.childcare_room_ratio_status(_room_id uuid, _date date)                               TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_employee_qualification(_employee_id uuid, _qualification_type qualification_type_enum, _qualification_number text, _issuing_state text, _issue_date date, _expiry_date date, _notes text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_employee_qualification(_qualification_id uuid)                                TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_qualification_document_url(_qualification_id uuid, _document_url text)            TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_employee_qualifications(_employee_id uuid)                                      TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_qualification_document_path(_qualification_id uuid)                              TO authenticated;
GRANT EXECUTE ON FUNCTION public.auditor_begin_session()                                                             TO authenticated;
GRANT EXECUTE ON FUNCTION public.migration_find_duplicate(_tenant_id uuid, _entity text, _candidate jsonb)            TO authenticated;
GRANT EXECUTE ON FUNCTION public.migration_resolve_client(_tenant_id uuid, _client_name text)                         TO authenticated;
GRANT EXECUTE ON FUNCTION public.notify_managers_of_audit(_audit_result_id uuid)                                      TO authenticated;

-- ── TRIGGER-LOCK: trigger/event-trigger fns, never RPC-callable ──────────────
-- (the 10 currently anon-executable; owner context still fires the triggers)
REVOKE EXECUTE ON FUNCTION public.enforce_childcare_capability()          FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_invoice_source_integrity()      FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.process_childcare_attendance_billing()  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.auto_expire_educator_qualification()    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ccs_profile_set_band()                  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.client_shifts_regulatory_check()        FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable()                       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.seed_nqf_areas_for_centre()             FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.tenant_plan_sync_modules()              FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.tg_auto_subscribe_rate_sources()        FROM PUBLIC, anon, authenticated;

COMMIT;

-- FOLLOW-UP (separate change, not a grant): add_employee_qualification and
-- delete_employee_qualification still lack an internal role check — any authenticated
-- tenant member can mutate any employee's qualifications. Add a manager/admin gate.
--
-- DELIBERATELY LEFT anon-executable (KEEP-ANON — token-secured mobile surface; do NOT
-- add to this sweep): worker_mobile_validate_session, worker_mobile_get_self,
-- worker_mobile_get_today_shifts, worker_mobile_list_qualifications,
-- family_portal_update_health_record (pending anon-vs-JWT confirm), plus RLS helpers
-- has_role / get_user_tenant_id / is_childcare_manager.
--
-- Post-apply verification — only the KEEP-ANON allowlist should remain anon-exec:
--   select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--   where n.nspname='public' and p.prosecdef and has_function_privilege('anon', p.oid, 'EXECUTE')
--   order by 1;
