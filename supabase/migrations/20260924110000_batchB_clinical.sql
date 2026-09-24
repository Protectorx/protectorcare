-- Batch B — clinical: who gave the medication, and what was overridden to give it.
--
-- WHAT WAS WRONG.
--
-- 1. An eMAR entry recorded WHAT was given and WHEN, but never WHO gave it. `emar_records` carried
--    `employee_id` (nullable, and the UI always wrote NULL) and `witness_employee_id`, and nothing
--    else. A medication chart that cannot answer "who administered this dose?" is not a medication
--    chart — it is the single question every coroner, ACQSC assessor and NDIS reportable-incident
--    review asks first. `administered_by` records the authenticated user who made the entry; it is
--    set EXPLICITLY by the client rather than defaulted to auth.uid(), so the value is an assertion
--    the application makes and can be reasoned about, not an invisible database side effect.
--    `employee_id` continues to carry the staff record where one is linked.
--
-- 2. The eMAR never cross-checked the person's recorded allergies. A participant with a recorded
--    penicillin allergy could be prescribed "Penicillin 500mg" and have an administration recorded
--    against it, silently. src/lib/medication-safety.ts now performs that check in the UI and
--    demands an explicit acknowledgement that a prescriber confirmed the drug anyway. That
--    acknowledgement is the clinically significant fact, so it gets its own columns rather than
--    being buried in free text: a query must be able to find every override, on both the
--    prescription and each administration made under it.
--
-- Additive only: every column is nullable or defaulted, so existing rows and the existing insert
-- paths keep working. No RLS change — both tables already carry tenant-isolation policies.

-- ---------------------------------------------------------------------------
-- 1. Who administered
-- ---------------------------------------------------------------------------
alter table public.emar_records
  add column if not exists administered_by uuid references auth.users(id);

comment on column public.emar_records.administered_by is
  'The authenticated user who recorded this administration. Set explicitly by the application (NOT '
  'a column default) so the attribution is something the app asserts and an auditor can trace to a '
  'session. Use with employee_id, which carries the linked staff record when the user has one.';

-- The audit question is "everything this person recorded"; without this it is a seq scan per query.
create index if not exists emar_records_administered_by_idx
  on public.emar_records (administered_by, created_at desc)
  where administered_by is not null;

-- ---------------------------------------------------------------------------
-- 2. The allergy override, on the prescription and on each administration
-- ---------------------------------------------------------------------------
alter table public.medications
  add column if not exists allergy_override_ack boolean not null default false,
  add column if not exists allergy_override_detail text;

alter table public.emar_records
  add column if not exists allergy_override_ack boolean not null default false,
  add column if not exists allergy_override_detail text;

comment on column public.medications.allergy_override_ack is
  'True when this medication was added despite conflicting with an allergy on the client''s clinical '
  'record, and the person adding it confirmed a prescriber had authorised it regardless.';
comment on column public.medications.allergy_override_detail is
  'The allergy that was overridden and on what basis (same drug / same class / cross-reactivity), '
  'written by src/lib/medication-safety.ts acknowledgementNote() so it still reads as evidence years later.';
comment on column public.emar_records.allergy_override_ack is
  'True when THIS administration was recorded despite a conflicting allergy. Deliberately separate '
  'from medications.allergy_override_ack: a standing prescription override is not consent for every '
  'subsequent dose — each administration carries its own acknowledgement.';
comment on column public.emar_records.allergy_override_detail is
  'The allergy overridden for this administration, and on what basis.';

-- Finding every override is a compliance question asked across the whole tenant, not per client.
create index if not exists emar_records_allergy_override_idx
  on public.emar_records (tenant_id, created_at desc)
  where allergy_override_ack;
create index if not exists medications_allergy_override_idx
  on public.medications (tenant_id, created_at desc)
  where allergy_override_ack;

-- ---------------------------------------------------------------------------
-- 3. Assertions — fail the migration rather than ship a half-applied schema
-- ---------------------------------------------------------------------------
do $$
declare
  missing text;
begin
  select string_agg(want.tbl || '.' || want.col, ', ')
    into missing
    from (values
      ('emar_records', 'administered_by'),
      ('emar_records', 'allergy_override_ack'),
      ('emar_records', 'allergy_override_detail'),
      ('medications',  'allergy_override_ack'),
      ('medications',  'allergy_override_detail')
    ) as want(tbl, col)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = want.tbl and c.column_name = want.col);

  if missing is not null then
    raise exception 'batchB_clinical did not apply: missing %', missing;
  end if;

  -- A default of auth.uid() would make attribution invisible and untestable — assert it is absent.
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'emar_records'
       and column_name = 'administered_by' and column_default is not null) then
    raise exception 'emar_records.administered_by must have no default — the application sets it explicitly';
  end if;
end $$;
