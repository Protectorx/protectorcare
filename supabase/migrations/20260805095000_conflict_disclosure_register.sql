-- Readable conflict-of-interest disclosure register.
--
-- record_participant_provider_choice() now writes a conflict_disclosures row every time a
-- participant selects a provider Protector & Care is related to, and record_conflict_disclosure()
-- has always existed for ad-hoc disclosures. Nothing ever displayed them. An acknowledgement trail
-- that can be written but not read is not evidence — it is a table.
--
-- Returns the joined names (participant, provider) so the register reads as a document rather than a
-- list of UUIDs, which is the point: this is what gets shown to an NDIS auditor.
--
-- WHO CAN READ: tenant staff (manager/company_admin/platform_admin) and — deliberately — an ACTIVE
-- auditor. The auditor's whole purpose is to inspect this, and they reach it read-only: the
-- auditor_no_* restrictive policies block every write to conflict_disclosures, so exposing the read
-- costs nothing and withholding it would defeat the audit.
create or replace function public.get_conflict_disclosure_register(
  _participant_id uuid default null,
  _limit integer default 200
)
returns table(
  disclosure_id uuid,
  participant_id uuid,
  participant_name text,
  disclosure_type text,
  provider_id uuid,
  provider_name text,
  provider_affiliated boolean,
  context_ref uuid,
  disclosure_text text,
  shown_at timestamp with time zone,
  acknowledged_at timestamp with time zone,
  acknowledged_via text,
  created_by_name text
)
language sql
stable
security definer
set search_path to 'public', 'ndis'
as $function$
  SELECT d.id, d.participant_id, c.name, d.disclosure_type, d.provider_id, p.entity_name,
         CASE WHEN d.provider_id IS NULL THEN NULL
              ELSE public.is_provider_affiliated(d.provider_id) END,
         d.context_ref, d.disclosure_text, d.shown_at, d.acknowledged_at, d.acknowledged_via,
         pr.full_name
  FROM public.conflict_disclosures d
  LEFT JOIN public.clients c   ON c.id = d.participant_id
  LEFT JOIN ndis.providers p   ON p.id = d.provider_id
  LEFT JOIN public.profiles pr ON pr.id = d.created_by
  WHERE (_participant_id IS NULL OR d.participant_id = _participant_id)
    AND (
      public.has_role(auth.uid(), 'platform_admin'::app_role)
      OR (
        d.tenant_id = public.get_user_tenant_id(auth.uid())
        AND (
          public.has_role(auth.uid(), 'company_admin'::app_role)
          OR public.has_role(auth.uid(), 'manager'::app_role)
          -- An auditor is here to read exactly this; writes stay blocked by auditor_no_*.
          OR public.current_user_is_auditor()
        )
      )
    )
  ORDER BY COALESCE(d.acknowledged_at, d.shown_at) DESC NULLS LAST
  LIMIT GREATEST(1, LEAST(COALESCE(_limit, 200), 1000));
$function$;

comment on function public.get_conflict_disclosure_register(uuid, integer) is
  'Conflict-of-interest disclosure register with joined participant/provider names — the document an NDIS auditor is shown. Readable by tenant staff and by an ACTIVE auditor (read-only; auditor_no_* blocks their writes). Optionally filtered to one participant.';

revoke all on function public.get_conflict_disclosure_register(uuid, integer) from public;
revoke all on function public.get_conflict_disclosure_register(uuid, integer) from anon;
grant execute on function public.get_conflict_disclosure_register(uuid, integer) to authenticated;
