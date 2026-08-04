-- M1 — Plan-manager invoice queue read-leak: align the read gate with the write gate.
--
-- get_pm_invoice_queue() gated on ONE condition: an active business_entity_members row for the
-- caller's entity. Its write sibling record_pm_invoice_decision() gates on three:
--   (a) membership role IN ('owner','admin')  — not just any active member
--   (b) an ACTIVE participant_engagements row for that entity + participant
--   (c) or, alternatively, tenant staff (manager/company_admin/platform_admin of the review's tenant)
--
-- So a plan-manager entity kept seeing a participant's invoice reviews — invoice number, total,
-- participant name, provider name, affiliation flag — after that participant DISENGAGED them, and
-- every rank-and-file member of the entity saw the queue even though only owners/admins can act on
-- it. Read and write must agree; the engagement is the participant's consent boundary and it is
-- what makes disengagement mean anything.
--
-- Fix: rebuild the queue's authorisation as the exact mirror of record_pm_invoice_decision —
-- (owner/admin membership AND active engagement) OR tenant staff. No signature change, so no
-- frontend churn (EntityPortal.tsx calls it unchanged).

create or replace function public.get_pm_invoice_queue()
returns table(
  review_id uuid,
  invoice_id uuid,
  invoice_number text,
  invoice_total numeric,
  participant_name text,
  provider_name text,
  provider_affiliated boolean,
  decision text,
  created_at timestamp with time zone
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  SELECT r.id, r.invoice_id, i.invoice_number, i.total,
         c.name, p.entity_name, r.provider_affiliated, r.decision, r.created_at
  FROM public.pm_invoice_reviews r
  JOIN public.invoices i ON i.id = r.invoice_id
  LEFT JOIN public.clients c ON c.id = r.participant_id
  LEFT JOIN ndis.providers p ON p.id = r.provider_id
  WHERE
    -- Entity side: an owner/admin of the entity, and only while the participant is still engaged.
    (
      EXISTS (
        SELECT 1 FROM public.business_entity_members m
        WHERE m.entity_id = r.entity_id
          AND m.user_id = auth.uid()
          AND m.active
          AND m.role IN ('owner', 'admin')
      )
      AND EXISTS (
        SELECT 1 FROM public.participant_engagements pe
        WHERE pe.entity_id = r.entity_id
          AND pe.participant_id = r.participant_id
          AND pe.status = 'active'
      )
    )
    -- Provider side: staff of the tenant that owns the review.
    OR (
      public.get_user_tenant_id(auth.uid()) = r.tenant_id
      AND (
        public.has_role(auth.uid(), 'manager'::app_role)
        OR public.has_role(auth.uid(), 'company_admin'::app_role)
        OR public.has_role(auth.uid(), 'platform_admin'::app_role)
      )
    )
  ORDER BY (r.decision = 'pending') DESC, r.created_at DESC;
$function$;

comment on function public.get_pm_invoice_queue() is
  'Plan-manager invoice review queue. Authorisation mirrors record_pm_invoice_decision exactly: (owner/admin entity membership AND an ACTIVE participant engagement) OR tenant staff. A disengaged participant''s reviews drop out of the queue.';

-- CREATE OR REPLACE preserves existing grants, but re-assert the least-privilege baseline so this
-- can never be the migration that reopens the anon surface (recurring lesson).
revoke all on function public.get_pm_invoice_queue() from public;
revoke all on function public.get_pm_invoice_queue() from anon;
grant execute on function public.get_pm_invoice_queue() to authenticated;
