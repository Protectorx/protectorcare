-- Support-coordination revenue visibility: let an SC see the money billed for its own hours.
--
-- GAP: coordination time is captured by useCoordinatorSession into coordinator_sessions →
-- coordinator_billing_entries (priced off the real NDIS line items 07_001/07_002/07_004), approved by
-- umbrella staff in BillingOps, and folded into an invoice + a draft ndis_claim. Every one of those
-- surfaces is staff-side, and coordinator_billing_entries carries only tenant-isolation RLS
-- (`tenant_id = get_user_tenant_id(auth.uid())`) — the same mismatch as business_entities: an
-- approved SC operates from its OWN tenant, so it can never see rows that live in the umbrella
-- tenant. Net effect: a support coordinator could see its participants and their budgets but had no
-- way to see what it had billed, whether it was approved, or whether it had been invoiced.
--
-- SCOPE — deliberately narrow. An entity sees a billing entry only when BOTH hold:
--   * the participant is ACTIVELY engaged with that entity (the participant-consent firewall), and
--   * the coordinator who logged the time is an active member of that entity.
-- So it is strictly "money my team billed for my participants". Ending an engagement stops future
-- visibility, and a coordinator leaving the team removes theirs. Nothing here exposes another
-- entity's revenue, and no participant identifiers are returned beyond the name already visible in
-- get_entity_participants.
--
-- PAYMENT SEMANTICS: we surface the INVOICE status rather than inventing a "paid to you" figure.
-- Coordination payments follow the invoice being processed, not the entry being submitted, so
-- claiming otherwise would misstate cash flow. Remittance to the entity is a separate ledger
-- (provider_remittances) that does not currently cover PM/SC — flagged, not faked.

create or replace function public.get_my_coordination_billing()
returns table(
  entry_id uuid,
  entity_id uuid,
  participant_id uuid,
  participant_name text,
  coordinator_name text,
  support_item_number text,
  description text,
  duration_minutes numeric,
  unit_price numeric,
  total_amount numeric,
  status text,
  created_at timestamp with time zone,
  invoice_id uuid,
  invoice_number text,
  invoice_status text
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  SELECT e.id,
         b.id            AS entity_id,
         e.client_id,
         c.name          AS participant_name,
         COALESCE(p.full_name, 'Coordinator') AS coordinator_name,
         e.support_item_number,
         e.description,
         e.duration_minutes,
         e.unit_price,
         e.total_amount,
         e.status,
         e.created_at,
         e.invoice_id,
         i.invoice_number,
         i.status        AS invoice_status
  FROM public.coordinator_billing_entries e
  JOIN public.business_entities b
    ON EXISTS (
      -- the participant is actively engaged with this entity
      SELECT 1 FROM public.participant_engagements pe
      WHERE pe.entity_id = b.id AND pe.participant_id = e.client_id AND pe.status = 'active'
    )
   AND EXISTS (
      -- the coordinator who logged the time belongs to this entity
      SELECT 1 FROM public.business_entity_members bm
      WHERE bm.entity_id = b.id AND bm.user_id = e.user_id AND bm.active
    )
  -- and the CALLER belongs to that same entity
  JOIN public.business_entity_members me
    ON me.entity_id = b.id AND me.user_id = auth.uid() AND me.active
  LEFT JOIN public.clients c  ON c.id = e.client_id
  LEFT JOIN public.profiles p ON p.id = e.user_id
  LEFT JOIN public.invoices i ON i.id = e.invoice_id
  ORDER BY e.created_at DESC;
$function$;

comment on function public.get_my_coordination_billing() is
  'Coordination billing entries an entity may see: participant ACTIVELY engaged with the entity AND the logging coordinator an active member AND the caller an active member. Surfaces invoice status rather than a payment figure — coordination payment follows invoice processing.';

revoke all on function public.get_my_coordination_billing() from public;
revoke all on function public.get_my_coordination_billing() from anon;
grant execute on function public.get_my_coordination_billing() to authenticated;
