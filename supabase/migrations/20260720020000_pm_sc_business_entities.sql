-- PM/SC firewall model: PM and SC are separate business entities under the umbrella tenant, each
-- with scoped portal access via members. Participants choose their PM + SC from the marketplace of
-- ACTIVE entities. The umbrella itself is never a business_entity, so it structurally cannot be a
-- participant's PM/SC — the conflict-of-interest firewall is inherent in the model.

CREATE TABLE IF NOT EXISTS public.business_entities (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  entity_type          text NOT NULL,
  legal_name           text NOT NULL,
  trading_name         text,
  abn                  text,
  contact_email        text,
  ndis_registration_id text,
  status               text NOT NULL DEFAULT 'invited',
  invited_by           uuid,
  effective_from       date NOT NULL DEFAULT now()::date,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.business_entities ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS be_tenant_read ON public.business_entities;
CREATE POLICY be_tenant_read ON public.business_entities FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
DROP POLICY IF EXISTS be_admin_write ON public.business_entities;
CREATE POLICY be_admin_write ON public.business_entities FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));

CREATE TABLE IF NOT EXISTS public.business_entity_members (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id   uuid NOT NULL REFERENCES public.business_entities(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  role        text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_id, user_id)
);
ALTER TABLE public.business_entity_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bem_read ON public.business_entity_members;
CREATE POLICY bem_read ON public.business_entity_members FOR SELECT TO authenticated
  USING (user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.business_entities b WHERE b.id = entity_id AND b.tenant_id = public.get_user_tenant_id(auth.uid())
       AND (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role))));
DROP POLICY IF EXISTS bem_admin_write ON public.business_entity_members;
CREATE POLICY bem_admin_write ON public.business_entity_members FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.business_entities b WHERE b.id = entity_id AND b.tenant_id = public.get_user_tenant_id(auth.uid())
       AND (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role))))
  WITH CHECK (EXISTS (SELECT 1 FROM public.business_entities b WHERE b.id = entity_id AND b.tenant_id = public.get_user_tenant_id(auth.uid())
       AND (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role))));

CREATE TABLE IF NOT EXISTS public.participant_engagements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  participant_id uuid NOT NULL,
  entity_id      uuid NOT NULL REFERENCES public.business_entities(id),
  service_kind   text NOT NULL,
  status         text NOT NULL DEFAULT 'active',
  chosen_at      timestamptz NOT NULL DEFAULT now(),
  chosen_by      uuid,
  ended_at       timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS pe_one_active_per_kind ON public.participant_engagements (participant_id, service_kind) WHERE status = 'active';
ALTER TABLE public.participant_engagements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pe_read ON public.participant_engagements;
CREATE POLICY pe_read ON public.participant_engagements FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    OR EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = participant_engagements.entity_id AND m.user_id = auth.uid() AND m.active));
DROP POLICY IF EXISTS pe_staff_write ON public.participant_engagements;
CREATE POLICY pe_staff_write ON public.participant_engagements FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
CREATE INDEX IF NOT EXISTS pe_participant_idx ON public.participant_engagements (tenant_id, participant_id) WHERE status = 'active';

CREATE OR REPLACE FUNCTION public.set_participant_engagement(_participant_id uuid, _entity_id uuid, _service_kind text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_etype text; v_estatus text; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _service_kind NOT IN ('pm','sc') THEN RAISE EXCEPTION 'invalid service_kind'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _participant_id AND c.tenant_id = v_tenant) THEN
    RAISE EXCEPTION 'participant not in tenant'; END IF;
  SELECT entity_type, status INTO v_etype, v_estatus FROM public.business_entities WHERE id = _entity_id AND tenant_id = v_tenant;
  IF v_etype IS NULL THEN RAISE EXCEPTION 'entity not found'; END IF;
  IF v_estatus <> 'active' THEN RAISE EXCEPTION 'entity not active'; END IF;
  IF (_service_kind = 'pm' AND v_etype <> 'plan_management') OR (_service_kind = 'sc' AND v_etype <> 'support_coordination') THEN
    RAISE EXCEPTION 'entity type does not match service kind';
  END IF;
  UPDATE public.participant_engagements SET status = 'ended', ended_at = now()
    WHERE participant_id = _participant_id AND service_kind = _service_kind AND status = 'active';
  INSERT INTO public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, chosen_by)
  VALUES (v_tenant, _participant_id, _entity_id, _service_kind, v_uid) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.set_participant_engagement(uuid,uuid,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_participant_engagement(uuid,uuid,text) TO authenticated;
