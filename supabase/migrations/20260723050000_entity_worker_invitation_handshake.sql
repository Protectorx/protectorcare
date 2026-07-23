-- Care Sentinel 2026-07-23 — F1 complete fix: accept-invite handshake for subcontractor workers.
-- Existing accounts are no longer auto-grafted; they receive a pending invitation and must accept.
-- Provisioning logic is centralised in _provision_entity_worker (called by the edge fn for brand-new
-- accounts, and by accept_entity_worker_invitation for existing accounts on consent).

CREATE TABLE IF NOT EXISTS public.entity_worker_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id uuid NOT NULL REFERENCES public.business_entities(id) ON DELETE CASCADE,
  workspace_tenant_id uuid,
  email text NOT NULL,
  full_name text,
  worker_role text,
  invitee_user_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','revoked','expired')),
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '14 days'),
  responded_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS ewi_one_pending ON public.entity_worker_invitations (entity_id, lower(email)) WHERE status='pending';
CREATE INDEX IF NOT EXISTS ewi_invitee_pending_idx ON public.entity_worker_invitations (invitee_user_id) WHERE status='pending';
-- Deny-all RLS: all access via the definer RPCs below; the edge fn (service_role) bypasses RLS to insert.
ALTER TABLE public.entity_worker_invitations ENABLE ROW LEVEL SECURITY;

-- Central provisioning: create the employee + roles + entity membership + workspace relocation for a
-- worker. Internal — service_role (edge fn) + definer callers (accept RPC) only; never anon/authenticated.
CREATE OR REPLACE FUNCTION public._provision_entity_worker(_entity_id uuid, _user_id uuid, _full_name text, _email text, _worker_role text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_ent public.business_entities; v_ws uuid; v_kind text; v_role text; v_emp uuid; v_dept text;
BEGIN
  SELECT * INTO v_ent FROM public.business_entities WHERE id=_entity_id;
  IF v_ent.id IS NULL THEN RAISE EXCEPTION 'entity_not_found'; END IF;
  v_ws := v_ent.own_tenant_id;
  IF v_ws IS NULL THEN RAISE EXCEPTION 'workspace_not_ready'; END IF;

  IF v_ent.entity_type = 'provider' THEN
    IF v_ent.provider_id IS NULL THEN RAISE EXCEPTION 'provider_not_linked'; END IF;
    v_kind := 'employee';
    SELECT id INTO v_emp FROM public.employees WHERE tenant_id=v_ws AND lower(email)=lower(_email) AND deleted_at IS NULL LIMIT 1;
    IF v_emp IS NOT NULL THEN
      UPDATE public.employees SET provider_id=v_ent.provider_id, user_id=_user_id, is_active=true, updated_at=now() WHERE id=v_emp;
    ELSE
      INSERT INTO public.employees (tenant_id, provider_id, user_id, full_name, email, department, is_active)
      VALUES (v_ws, v_ent.provider_id, _user_id, COALESCE(NULLIF(_full_name,''),_email), _email, 'Support worker', true);
    END IF;
    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee') ON CONFLICT (user_id, role) DO NOTHING;
    UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;
    INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
    VALUES (_entity_id, _user_id, 'provider_worker', true)
    ON CONFLICT (entity_id, user_id) DO UPDATE SET active=true, role=EXCLUDED.role;
  ELSE
    v_kind := 'member';
    v_role := COALESCE(NULLIF(_worker_role,''), CASE WHEN v_ent.entity_type='plan_management' THEN 'pm_worker' ELSE 'sc_worker' END);
    v_dept := CASE WHEN v_ent.entity_type='plan_management' THEN 'Plan management' ELSE 'Support coordination' END;
    INSERT INTO public.business_entity_members (entity_id, user_id, role, active)
    VALUES (_entity_id, _user_id, v_role, true)
    ON CONFLICT (entity_id, user_id) DO UPDATE SET active=true, role=EXCLUDED.role;
    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'partner') ON CONFLICT (user_id, role) DO NOTHING;
    SELECT id INTO v_emp FROM public.employees WHERE tenant_id=v_ws AND lower(email)=lower(_email) AND deleted_at IS NULL LIMIT 1;
    IF v_emp IS NOT NULL THEN
      UPDATE public.employees SET user_id=_user_id, is_active=true, updated_at=now() WHERE id=v_emp;
    ELSE
      INSERT INTO public.employees (tenant_id, user_id, full_name, email, department, is_active)
      VALUES (v_ws, _user_id, COALESCE(NULLIF(_full_name,''),_email), _email, v_dept, true);
    END IF;
    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee') ON CONFLICT (user_id, role) DO NOTHING;
    UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;
  END IF;

  IF _full_name IS NOT NULL AND _full_name <> '' THEN
    UPDATE public.profiles SET full_name=_full_name, updated_at=now() WHERE id=_user_id;
  END IF;
  RETURN v_kind;
END; $$;
REVOKE ALL ON FUNCTION public._provision_entity_worker(uuid,uuid,text,text,text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._provision_entity_worker(uuid,uuid,text,text,text) TO service_role;

-- Invitee accepts → provision + mark accepted. Only the addressed user, only while pending + unexpired.
CREATE OR REPLACE FUNCTION public.accept_entity_worker_invitation(_invitation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); inv public.entity_worker_invitations; v_kind text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO inv FROM public.entity_worker_invitations WHERE id=_invitation_id FOR UPDATE;
  IF inv.id IS NULL THEN RAISE EXCEPTION 'invitation_not_found'; END IF;
  IF inv.invitee_user_id IS DISTINCT FROM v_uid THEN RAISE EXCEPTION 'not_your_invitation'; END IF;
  IF inv.status <> 'pending' THEN RAISE EXCEPTION 'invitation_not_pending'; END IF;
  IF inv.expires_at < now() THEN
    UPDATE public.entity_worker_invitations SET status='expired' WHERE id=_invitation_id;
    RAISE EXCEPTION 'invitation_expired';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.business_entities b WHERE b.id=inv.entity_id AND b.onboarding_status='active') THEN
    RAISE EXCEPTION 'entity_inactive';
  END IF;
  v_kind := public._provision_entity_worker(inv.entity_id, v_uid, inv.full_name, inv.email, inv.worker_role);
  UPDATE public.entity_worker_invitations SET status='accepted', responded_at=now() WHERE id=_invitation_id;
  RETURN jsonb_build_object('status','accepted','worker_kind',v_kind);
END; $$;
REVOKE ALL ON FUNCTION public.accept_entity_worker_invitation(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.accept_entity_worker_invitation(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.decline_entity_worker_invitation(_invitation_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  UPDATE public.entity_worker_invitations SET status='declined', responded_at=now()
   WHERE id=_invitation_id AND invitee_user_id=v_uid AND status='pending';
END; $$;
REVOKE ALL ON FUNCTION public.decline_entity_worker_invitation(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decline_entity_worker_invitation(uuid) TO authenticated;

-- Owner/admin revokes a pending invite for their entity.
CREATE OR REPLACE FUNCTION public.revoke_entity_worker_invitation(_invitation_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  UPDATE public.entity_worker_invitations e SET status='revoked', responded_at=now()
   WHERE e.id=_invitation_id AND e.status='pending'
     AND EXISTS (SELECT 1 FROM public.business_entity_members m
                 WHERE m.entity_id=e.entity_id AND m.user_id=v_uid AND m.active AND m.role IN ('owner','admin'));
END; $$;
REVOKE ALL ON FUNCTION public.revoke_entity_worker_invitation(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.revoke_entity_worker_invitation(uuid) TO authenticated;

-- Invitee lists their pending invitations.
CREATE OR REPLACE FUNCTION public.get_my_worker_invitations()
RETURNS TABLE(id uuid, entity_id uuid, entity_name text, entity_type text, worker_role text, invited_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT e.id, e.entity_id, COALESCE(NULLIF(btrim(b.trading_name),''), b.legal_name), b.entity_type, e.worker_role, e.created_at, e.expires_at
  FROM public.entity_worker_invitations e JOIN public.business_entities b ON b.id=e.entity_id
  WHERE e.invitee_user_id=v_uid AND e.status='pending' AND e.expires_at>now()
  ORDER BY e.created_at DESC;
END; $$;
REVOKE ALL ON FUNCTION public.get_my_worker_invitations() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_worker_invitations() TO authenticated;

-- Owner/admin lists their entity's invitations (pending + recent history).
CREATE OR REPLACE FUNCTION public.get_entity_worker_invitations(_entity_id uuid)
RETURNS TABLE(id uuid, email text, full_name text, worker_role text, status text, invited_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.business_entity_members m
                 WHERE m.entity_id=_entity_id AND m.user_id=v_uid AND m.active AND m.role IN ('owner','admin')) THEN RETURN; END IF;
  RETURN QUERY
  SELECT e.id, e.email, e.full_name, e.worker_role, e.status, e.created_at, e.expires_at
  FROM public.entity_worker_invitations e
  WHERE e.entity_id=_entity_id AND (e.status='pending' OR e.responded_at > now() - interval '30 days')
  ORDER BY (e.status='pending') DESC, e.created_at DESC;
END; $$;
REVOKE ALL ON FUNCTION public.get_entity_worker_invitations(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_entity_worker_invitations(uuid) TO authenticated;
