-- Help assistant: the questions it couldn't answer (help assistant upgrade, PR B).
--
-- Two moments are recorded, so new guides follow what people actually ask rather than a guess:
--   'no_answer'     — no guide matched and no verified written answer could be given (off-topic, no matching
--                    screen, or every step the AI wrote failed validation);
--   'not_answered'  — an answer was shown, and the person said "No" to "Did that answer your question?".
-- Same shape and rules as help_guide_feedback (20261001020000): nobody reads or writes the table directly,
-- submit_help_guide_miss is the only writer (auditors refused), the question is redacted again on the
-- server (e-mail addresses, phone and ID numbers), and only PRTCAS operators read the summary.

create table if not exists public.help_guide_misses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete cascade,
  user_id uuid not null,
  reason text not null,
  query text not null,
  guide_ids text[] not null default '{}',   -- guide or screen ids shown, when there were any
  library_version int not null,
  surface text not null default 'desktop',
  created_at timestamptz not null default now(),
  constraint help_guide_misses_reason_chk check (reason in ('no_answer', 'not_answered')),
  constraint help_guide_misses_query_len check (length(query) between 2 and 200),
  constraint help_guide_misses_guides_chk check (cardinality(guide_ids) <= 5),
  constraint help_guide_misses_version_chk check (library_version between 1 and 10000),
  constraint help_guide_misses_surface_chk check (surface in ('desktop', 'mobile'))
);
create index if not exists help_guide_misses_created_idx on public.help_guide_misses (created_at desc);
alter table public.help_guide_misses enable row level security;
-- No policies: the two functions below are the only paths.
revoke all on public.help_guide_misses from anon, authenticated;

create or replace function public.submit_help_guide_miss(
  _reason text, _query text, _guide_ids text[] default '{}', _library_version int default 1,
  _surface text default 'desktop')
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_query text;
  v_ids text[];
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if exists (select 1 from public.user_roles where user_id = v_uid and role = 'auditor') then
    raise exception 'auditor_read_only' using errcode = '42501';
  end if;
  if _reason is null or _reason not in ('no_answer', 'not_answered') then
    raise exception 'invalid_reason' using errcode = '22023';
  end if;
  -- Belt and braces on top of the client-side redaction (same rules as submit_help_guide_feedback).
  v_query := btrim(left(coalesce(_query, ''), 200));
  v_query := regexp_replace(v_query, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g');
  v_query := regexp_replace(v_query, '\+?\d[\d\s()-]{6,}\d', '[number]', 'g');
  if length(v_query) < 2 then raise exception 'invalid_question' using errcode = '22023'; end if;
  -- Guide ids are the library's own (same pattern as help_guide_feedback_guide_chk); anything else is dropped.
  select coalesce(array_agg(distinct g), '{}') into v_ids
    from unnest(coalesce(_guide_ids, '{}')) g
   where g ~ '^[a-z0-9][a-z0-9-]{1,79}$';
  if cardinality(v_ids) > 5 then v_ids := v_ids[1:5]; end if;

  insert into public.help_guide_misses (tenant_id, user_id, reason, query, guide_ids, library_version, surface)
  values (public.get_user_tenant_id(v_uid), v_uid, _reason, v_query, v_ids,
          greatest(1, least(coalesce(_library_version, 1), 10000)), coalesce(nullif(_surface, ''), 'desktop'));

  return jsonb_build_object('recorded', true, 'reason', _reason);
end;
$$;
revoke all on function public.submit_help_guide_miss(text, text, text[], int, text) from public, anon;
grant execute on function public.submit_help_guide_miss(text, text, text[], int, text) to authenticated;

-- PRTCAS operators: the most-asked unanswered questions, newest first within each reason.
create or replace function public.help_guide_misses_summary(_days int default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  perform public._require_prtcas();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'reason', m.reason, 'query', m.query, 'times', m.times, 'guide_ids', m.guide_ids, 'last_asked', m.last_asked)
           order by m.times desc, m.last_asked desc)
      from (
        select reason, lower(query) as query, count(*) as times, max(created_at) as last_asked,
               (array_agg(guide_ids order by created_at desc))[1] as guide_ids
          from public.help_guide_misses
         where created_at > now() - make_interval(days => greatest(1, least(coalesce(_days, 30), 365)))
         group by reason, lower(query)
         order by count(*) desc, max(created_at) desc
         limit 200) m), '[]'::jsonb);
end;
$$;
revoke all on function public.help_guide_misses_summary(int) from public, anon;
grant execute on function public.help_guide_misses_summary(int) to authenticated;

select public._attach_auditor_write_block();
