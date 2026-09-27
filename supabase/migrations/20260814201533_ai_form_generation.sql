-- AI Form Generation — provenance on the EXISTING surveys table rather than a parallel one.
--
-- public.surveys already had exactly the right columns (title, description, questions jsonb,
-- is_published, status, response_count) but nothing in the application ever read or wrote them: no
-- builder, no renderer. So this defines the contract and records how a definition came to exist,
-- instead of inventing form_definitions alongside a table that already models forms.
--
-- The question schema itself is validated in TypeScript (src/lib/form-schema.ts) because generated
-- JSON is untrusted input and the repairs are nuanced — downgrade an unknown type, rename a duplicate
-- key, drop unknown properties. The database enforces only what it can state absolutely: questions
-- must be a JSON array.

alter table public.surveys add column if not exists form_kind       text not null default 'survey';
alter table public.surveys add column if not exists generated_by_ai boolean not null default false;
alter table public.surveys add column if not exists ai_prompt       text;
alter table public.surveys add column if not exists ai_model        text;
alter table public.surveys add column if not exists ai_source       text;
alter table public.surveys add column if not exists generated_at    timestamptz;
alter table public.surveys add column if not exists schema_version  integer not null default 1;
alter table public.surveys add column if not exists reviewed_by     uuid;
alter table public.surveys add column if not exists reviewed_at     timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid='public.surveys'::regclass and conname='surveys_form_kind_check') then
    alter table public.surveys add constraint surveys_form_kind_check
      check (form_kind in ('survey','intake','assessment','checklist','feedback'));
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid='public.surveys'::regclass and conname='surveys_questions_is_array') then
    -- The one structural guarantee the database can make about generated content.
    alter table public.surveys add constraint surveys_questions_is_array
      check (questions is null or jsonb_typeof(questions) = 'array');
  end if;
end $$;

comment on column public.surveys.generated_by_ai is
  'True when the definition came from a model. ai_source records WHICH connection produced it (the tenant own AI via MCP, or the platform key under fair-use), so provenance survives.';
comment on column public.surveys.reviewed_at is
  'When a human confirmed the generated definition. A generated form must never be published unreviewed - the platform stance is that AI output is always human-confirmed.';

-- A generated form may not be published until a human has reviewed it. This is the same principle as
-- the AI extraction review gate: the model proposes, a person confirms.
create or replace function public.tg_surveys_block_unreviewed_publish()
returns trigger
language plpgsql
as $$
begin
  if NEW.is_published and coalesce(NEW.generated_by_ai, false) and NEW.reviewed_at is null then
    raise exception
      'an AI-generated form must be reviewed before publishing'
      using errcode = '42501';
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_surveys_block_unreviewed_publish on public.surveys;
create trigger trg_surveys_block_unreviewed_publish
  before insert or update on public.surveys
  for each row execute function public.tg_surveys_block_unreviewed_publish();

comment on function public.tg_surveys_block_unreviewed_publish() is
  'Refuses to publish an AI-generated form that has no reviewed_at. Deliberately a plain BEFORE INSERT OR UPDATE, not UPDATE OF, because `UPDATE OF` matches the columns named in the statement rather than the ones that changed and is therefore skippable by choosing your column list.';

create index if not exists surveys_tenant_kind_idx on public.surveys (tenant_id, form_kind)
  where deleted_at is null;
