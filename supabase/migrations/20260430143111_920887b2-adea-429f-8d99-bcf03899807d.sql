REVOKE EXECUTE ON FUNCTION public.route_incident_to_regulator() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.mark_overdue_regulatory_notifications() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_reportable_incident(text, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.is_reportable_incident(text, text) TO authenticated;
GRANT  EXECUTE ON FUNCTION public.mark_overdue_regulatory_notifications() TO service_role;