-- Scoped PM/SC portal — data firewall.
--
-- Entity members ("partner" role) are intentionally TENANT-LESS: handle_new_user() gives every new
-- auth user a profile with a NULL tenant_id, so get_user_tenant_id() returns null and the
-- tenant-scoped clients/care_plans/invoices RLS denies them everything. Their ONLY window onto data
-- is these two SECURITY DEFINER RPCs, each strictly scoped to the participants ENGAGED with an entity
-- the caller is an active member of, returning only the minimum fields PM/SC need to identify their
-- participant. This is the "affiliation-blind RPC over broad grants" firewall — no table grants, no
-- RESTRICTIVE-policy footguns; the definer function is the whole boundary.

-- App-level routing role for entity members. Not referenced in any RLS policy (data access is gated
-- by business_entity_members membership inside the RPCs, never by this role), so adding the value and
-- creating the functions in one migration is safe — the literal is never evaluated here.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'partner';

-- Entities the caller is an active member of (who am I, in the portal).
CREATE OR REPLACE FUNCTION public.get_my_entities()
RETURNS TABLE (entity_id uuid, entity_type text, legal_name text, trading_name text, status text, member_role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT b.id, b.entity_type, b.legal_name, b.trading_name, b.status, m.role
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  WHERE m.user_id = auth.uid() AND m.active;
$$;
REVOKE ALL ON FUNCTION public.get_my_entities() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_entities() TO authenticated;

-- Participants ENGAGED with the caller's entities — the scoped roster. Minimum fields only.
CREATE OR REPLACE FUNCTION public.get_entity_participants()
RETURNS TABLE (participant_id uuid, participant_name text, service_kind text, entity_id uuid, entity_name text, engaged_since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT c.id, c.name, pe.service_kind, b.id, COALESCE(b.trading_name, b.legal_name), pe.chosen_at
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'
  JOIN public.clients c ON c.id = pe.participant_id
  WHERE m.user_id = auth.uid() AND m.active
  ORDER BY c.name;
$$;
REVOKE ALL ON FUNCTION public.get_entity_participants() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_entity_participants() TO authenticated;
