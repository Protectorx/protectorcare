-- get_entity_participant_budget returned category balances with no identity, so a caller could
-- display a participant's budget but never reference a specific category. The PM payment run has
-- to name the exact funding bucket a payment is charged to (charging the wrong one silently
-- corrupts the balance), so the row now carries its id.
--
-- Additive: existing callers read fields by name and are unaffected. A return-type change needs a
-- drop rather than a replace.
drop function if exists public.get_entity_participant_budget(uuid);

create function public.get_entity_participant_budget(_participant_id uuid)
returns table (
  bucket_id uuid,
  category_name text,
  category_code text,
  allocated numeric,
  spent numeric,
  committed numeric,
  remaining numeric
)
language sql
stable
security definer
set search_path to 'public'
as $$
  SELECT b.id, b.category_name, b.category_code,
         b.allocated_amount, COALESCE(b.spent_amount,0), COALESCE(b.committed_amount,0),
         b.allocated_amount - COALESCE(b.spent_amount,0) - COALESCE(b.committed_amount,0)
  FROM public.funding_buckets b
  WHERE b.client_id = _participant_id AND COALESCE(b.is_active, true)
    AND EXISTS (
      SELECT 1 FROM public.business_entity_members m
      JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id AND pe.status = 'active'
      WHERE m.user_id = auth.uid() AND m.active AND pe.participant_id = _participant_id)
  ORDER BY b.category_name;
$$;

comment on function public.get_entity_participant_budget(uuid) is
  'Funding category balances for a participant an engaged entity may see. Includes bucket_id so a payment can be charged to a specific category.';

revoke all on function public.get_entity_participant_budget(uuid) from public, anon;
grant execute on function public.get_entity_participant_budget(uuid) to authenticated;
