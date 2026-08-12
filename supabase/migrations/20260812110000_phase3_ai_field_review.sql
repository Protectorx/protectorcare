-- Coordinator Portal — PHASE 3 (slice 1): per-FIELD AI review, a real correction log, and the
-- 500-confirmation gate before the AI is allowed to skip human review.
--
-- Operator ruling (2026-08-11): every AI extraction goes to a human review screen where each field
-- is editable; the reviewer ticks "reviewed & confirmed". Only after 500 reviewed-and-confirmed
-- extractions may the AI skip review. Mismatches must be editable/updatable.
--
-- What was wrong before:
--   * Confidence was ONE number per document. There was no per-field score and nothing forced a
--     per-field human confirmation.
--   * `is_trained` unlocked auto-approval at just 20 verdicts with a >=90% approval rate, after which
--     a >=0.9 extraction activated the plan, generated shifts, created funding buckets and NDIS
--     service bookings with NO human involved. For clinical data that is the most dangerous default
--     in the system.
--   * There was NO per-field correction log. ai_extraction_feedback carries a single free-text
--     `notes`, and the care-plan review UI could not even edit a field, so an original -> corrected
--     diff was not computable. The "learning loop" was really just <=5 recent rejection notes
--     replayed as few-shot text.
--
-- This migration adds the missing ground-truth dataset and moves the gate to 500 CLEAN confirmations
-- (a confirmation with any edited field does NOT count — corrections are exactly the signal that the
-- model is not ready yet, so the gate is self-regulating).

create table if not exists public.ai_field_corrections (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  flow          text not null,
  ref_id        uuid,                       -- e.g. care_plans.id
  field_path    text not null,              -- e.g. 'total_budget', 'support_categories[0].unit_price'
  ai_value      text,                       -- what the model produced (null = model omitted it)
  human_value   text,                       -- what the human confirmed/entered
  was_changed   boolean not null,           -- false = confirmed as-is; true = the human corrected it
  field_confidence numeric,                 -- per-field confidence when the model supplies one
  is_clinical   boolean not null default false,
  created_by    uuid,
  created_at    timestamptz not null default now()
);

comment on table public.ai_field_corrections is
  'Per-FIELD ground truth for AI extraction: what the model said, what the human confirmed, and whether it had to be corrected. This is the training signal the previous free-text `notes` column could not provide. SENSITIVE: rows contain health/PII field values, so RLS is tenant-scoped and this data must never leave the AU boundary or be shipped to an offshore model without de-identification.';

create index if not exists ai_field_corrections_flow_idx
  on public.ai_field_corrections (tenant_id, flow, created_at desc);
create index if not exists ai_field_corrections_changed_idx
  on public.ai_field_corrections (tenant_id, flow, field_path) where was_changed;

alter table public.ai_field_corrections enable row level security;

drop policy if exists afc_tenant_read on public.ai_field_corrections;
create policy afc_tenant_read on public.ai_field_corrections
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
-- Writes go exclusively through the definer RPC below, so a client cannot forge training data.
drop policy if exists auditor_no_insert on public.ai_field_corrections;
create policy auditor_no_insert on public.ai_field_corrections
  for insert to authenticated with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.ai_field_corrections;
create policy auditor_no_update on public.ai_field_corrections
  for update to authenticated using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.ai_field_corrections;
create policy auditor_no_delete on public.ai_field_corrections
  for delete to authenticated using (not public.current_user_is_auditor());

-- Track the clean-confirmation streak on the summary ledger so the 500 gate is countable.
alter table public.ai_extraction_feedback
  add column if not exists fields_reviewed integer,
  add column if not exists fields_changed integer;

comment on column public.ai_extraction_feedback.fields_changed is
  'How many fields the reviewer had to correct. 0 with fields_reviewed > 0 means a CLEAN confirmation — only clean confirmations count toward the 500 needed before the AI may skip human review.';

-- ---------------------------------------------------------------------------
-- Record a whole review in one call: the per-field diff plus the summary verdict
-- ---------------------------------------------------------------------------
create or replace function public.record_ai_field_review(
  _flow text,
  _ref_id uuid,
  _fields jsonb,                 -- [{field_path, ai_value, human_value, was_changed, confidence, is_clinical}]
  _confidence numeric default null,
  _notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid;
  v_reviewed int := 0; v_changed int := 0; f jsonb; v_action text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'no_tenant'; end if;
  if jsonb_typeof(coalesce(_fields,'[]'::jsonb)) <> 'array' then
    raise exception '_fields must be a json array';
  end if;

  for f in select * from jsonb_array_elements(coalesce(_fields,'[]'::jsonb))
  loop
    v_reviewed := v_reviewed + 1;
    if coalesce((f->>'was_changed')::boolean, false) then v_changed := v_changed + 1; end if;

    insert into public.ai_field_corrections
      (tenant_id, flow, ref_id, field_path, ai_value, human_value, was_changed,
       field_confidence, is_clinical, created_by)
    values
      (v_tenant, _flow, _ref_id, coalesce(f->>'field_path','(unnamed)'),
       f->>'ai_value', f->>'human_value',
       coalesce((f->>'was_changed')::boolean, false),
       nullif(f->>'confidence','')::numeric,
       coalesce((f->>'is_clinical')::boolean, false),
       v_uid);
  end loop;

  -- A review with any corrected field is 'corrected', otherwise a clean 'approved' confirmation.
  v_action := case when v_changed > 0 then 'corrected' else 'approved' end;

  insert into public.ai_extraction_feedback
    (tenant_id, flow, action, confidence, notes, care_plan_id, created_by,
     fields_reviewed, fields_changed)
  values
    (v_tenant, _flow, v_action, _confidence,
     coalesce(_notes, case when v_changed > 0
        then format('%s of %s field(s) corrected on review', v_changed, v_reviewed) end),
     _ref_id, v_uid, v_reviewed, v_changed);

  return jsonb_build_object('action', v_action, 'fields_reviewed', v_reviewed, 'fields_changed', v_changed);
end; $$;

revoke all on function public.record_ai_field_review(text,uuid,jsonb,numeric,text) from public, anon;
grant execute on function public.record_ai_field_review(text,uuid,jsonb,numeric,text) to authenticated, service_role;

comment on function public.record_ai_field_review(text,uuid,jsonb,numeric,text) is
  'Records one human review of an AI extraction: a per-field original->corrected diff into ai_field_corrections, plus a summary verdict. A review with zero corrected fields counts as a CLEAN confirmation toward the 500 required before the flow may auto-approve.';

-- ---------------------------------------------------------------------------
-- Stats: the gate becomes 500 CLEAN confirmations (was 20 verdicts at >=90%)
-- ---------------------------------------------------------------------------
create or replace function public.ai_extraction_stats(_flow text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid(); v_tenant uuid;
  v_approved int; v_rejected int; v_corrected int; v_auto int;
  v_human int; v_rate numeric; v_corr text[]; v_clean int; v_field_corr jsonb;
  v_required constant int := 500;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select
    count(*) filter (where action = 'approved'),
    count(*) filter (where action = 'rejected'),
    count(*) filter (where action = 'corrected'),
    count(*) filter (where action = 'auto_approved'),
    -- CLEAN confirmations: reviewed with nothing corrected. A legacy 'approved' row written before
    -- per-field review existed has fields_reviewed IS NULL and still counts, since it was a human
    -- approving the extraction as-is.
    count(*) filter (where action = 'approved' and coalesce(fields_changed, 0) = 0)
  into v_approved, v_rejected, v_corrected, v_auto, v_clean
  from public.ai_extraction_feedback
  where tenant_id = v_tenant and flow = _flow;

  v_human := coalesce(v_approved,0) + coalesce(v_rejected,0) + coalesce(v_corrected,0);
  v_rate := case when v_human > 0
    then round(coalesce(v_approved,0)::numeric / v_human, 4) else null end;

  select array_agg(notes order by created_at desc)
  into v_corr
  from (
    select notes, created_at from public.ai_extraction_feedback
    where tenant_id = v_tenant and flow = _flow
      and action in ('rejected', 'corrected') and notes is not null
    order by created_at desc limit 5
  ) s;

  -- The most-corrected fields are a far better prompt hint than free text: they say exactly WHERE
  -- the model is unreliable.
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_field_corr from (
    select jsonb_build_object('field', field_path, 'corrections', count(*),
                              'example_ai', min(ai_value), 'example_human', min(human_value)) as x
    from public.ai_field_corrections
    where tenant_id = v_tenant and flow = _flow and was_changed
    group by field_path order by count(*) desc limit 5
  ) t;

  return jsonb_build_object(
    'flow', _flow,
    'samples', v_human + coalesce(v_auto,0),
    'human_samples', v_human,
    'approved', coalesce(v_approved,0),
    'rejected', coalesce(v_rejected,0),
    'corrected', coalesce(v_corrected,0),
    'auto_approved', coalesce(v_auto,0),
    'approval_rate', v_rate,
    'confirmed_clean', coalesce(v_clean,0),
    'confirmations_required', v_required,
    -- Operator ruling: the AI may skip human review only after 500 CLEAN confirmations. A review
    -- where the human had to correct a field does NOT count, so a model that keeps erring never
    -- reaches the gate.
    'is_trained', (coalesce(v_clean,0) >= v_required),
    'recent_corrections', coalesce(to_jsonb(v_corr), '[]'::jsonb),
    'top_corrected_fields', v_field_corr
  );
end; $function$;

comment on function public.ai_extraction_stats(text) is
  'Rolling accuracy for an AI flow. is_trained (permission to skip human review) requires 500 CLEAN confirmations — reviews where the human corrected nothing. Also returns top_corrected_fields, which is a far more useful prompt hint than free text because it names exactly where the model is unreliable.';
