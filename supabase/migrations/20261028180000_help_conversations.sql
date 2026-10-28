-- Help assistant: conversations and their history ("Your questions"), help assistant upgrade PR C.
--
-- Every question and answer in the help assistant is kept for the person who asked, so they can reopen a
-- conversation and carry on (follow-ups use its last turns as context). Same rules as help_guide_feedback
-- and help_guide_misses: nobody reads or writes the tables directly — the functions below are the only
-- paths, each one limited to the caller's OWN conversations; questions are redacted again here (e-mail
-- addresses, phone and ID numbers); read-only auditors can't write. A conversation belongs to a person,
-- not an organisation: plan managers, support coordinators and providers have no tenant, so tenant_id is
-- informational and nullable. Conversations untouched for 180 days are deleted by a daily job.

create table if not exists public.help_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  tenant_id uuid references public.tenants(id) on delete cascade,
  persona text not null,
  title text not null,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint help_conversations_persona_chk
    check (persona in ('staff_admin', 'staff_employee', 'plan_manager', 'support_coordinator', 'provider', 'worker')),
  constraint help_conversations_title_len check (length(title) between 2 and 120),
  constraint help_conversations_status_chk check (status in ('open', 'answered', 'unanswered'))
);
create index if not exists help_conversations_user_idx on public.help_conversations (user_id, updated_at desc);
create index if not exists help_conversations_updated_idx on public.help_conversations (updated_at);

create table if not exists public.help_conversation_turns (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.help_conversations(id) on delete cascade,
  user_id uuid not null,
  seq int not null,
  kind text not null,
  text text,
  guide_ids text[] not null default '{}',
  screen_ids text[] not null default '{}',
  answer jsonb,
  verdict boolean,
  created_at timestamptz not null default now(),
  unique (conversation_id, seq),
  constraint help_conversation_turns_kind_chk check (kind in ('question', 'guides', 'written', 'none', 'off_topic')),
  constraint help_conversation_turns_text_len check (text is null or length(text) <= 400),
  constraint help_conversation_turns_ids_chk check (cardinality(guide_ids) <= 8 and cardinality(screen_ids) <= 8),
  constraint help_conversation_turns_answer_chk check (answer is null or (kind = 'written' and length(answer::text) <= 12000))
);

alter table public.help_conversations enable row level security;
alter table public.help_conversation_turns enable row level security;
-- No policies: the functions below are the only paths.
revoke all on public.help_conversations from anon, authenticated;
revoke all on public.help_conversation_turns from anon, authenticated;

-- Shared by the writers: e-mail addresses and phone / ID numbers out of any free text.
create or replace function public._help_redact(_text text)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select regexp_replace(
           regexp_replace(btrim(coalesce(_text, '')), '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g'),
           '\+?\d[\d\s()-]{6,}\d', '[number]', 'g');
$$;
revoke all on function public._help_redact(text) from public, anon, authenticated;

create or replace function public._help_clean_ids(_ids text[])
returns text[]
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select (coalesce((select array_agg(i order by ord) from (
            select distinct on (i) i, ord from unnest(coalesce(_ids, '{}'::text[])) with ordinality as t(i, ord)
             where i ~ '^[a-z0-9][a-z0-9-]{1,79}$' order by i, ord) d), '{}'::text[]))[1:8];
$$;
revoke all on function public._help_clean_ids(text[]) from public, anon, authenticated;

create or replace function public._help_require_writer()
returns uuid
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if exists (select 1 from public.user_roles where user_id = v_uid and role = 'auditor') then
    raise exception 'auditor_read_only' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;
revoke all on function public._help_require_writer() from public, anon, authenticated;

create or replace function public.help_conversation_start(_persona text, _question text)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._help_require_writer();
  v_title text := left(public._help_redact(_question), 120);
  v_id uuid;
begin
  if _persona is null or _persona not in ('staff_admin', 'staff_employee', 'plan_manager', 'support_coordinator', 'provider', 'worker') then
    raise exception 'invalid_persona' using errcode = '22023';
  end if;
  if length(v_title) < 2 then raise exception 'invalid_question' using errcode = '22023'; end if;
  insert into public.help_conversations (user_id, tenant_id, persona, title)
  values (v_uid, public.get_user_tenant_id(v_uid), _persona, v_title)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.help_conversation_start(text, text) from public, anon;
grant execute on function public.help_conversation_start(text, text) to authenticated;

create or replace function public.help_conversation_add_turn(
  _conversation_id uuid, _kind text, _text text default null, _guide_ids text[] default '{}',
  _screen_ids text[] default '{}', _answer jsonb default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._help_require_writer();
  v_conv public.help_conversations;
  v_seq int;
  v_answer jsonb;
  v_id uuid;
begin
  select * into v_conv from public.help_conversations where id = _conversation_id for update;
  if v_conv.id is null or v_conv.user_id <> v_uid then raise exception 'not_found' using errcode = '42704'; end if;
  if _kind is null or _kind not in ('question', 'guides', 'written', 'none', 'off_topic') then
    raise exception 'invalid_kind' using errcode = '22023';
  end if;
  if _answer is not null then
    if _kind <> 'written' or jsonb_typeof(_answer) <> 'object' then raise exception 'invalid_answer' using errcode = '22023'; end if;
    if length(_answer::text) > 12000 then raise exception 'answer_too_large' using errcode = '22023'; end if;
    begin
      v_answer := public._help_redact(_answer::text)::jsonb;
    exception when others then
      raise exception 'invalid_answer' using errcode = '22023';
    end;
  end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.help_conversation_turns where conversation_id = v_conv.id;
  if v_seq > 200 then raise exception 'conversation_full' using errcode = '22023'; end if;

  insert into public.help_conversation_turns (conversation_id, user_id, seq, kind, text, guide_ids, screen_ids, answer)
  values (v_conv.id, v_uid, v_seq, _kind, nullif(left(public._help_redact(_text), 400), ''),
          public._help_clean_ids(_guide_ids), public._help_clean_ids(_screen_ids), v_answer)
  returning id into v_id;

  update public.help_conversations
     set updated_at = now(),
         status = case when _kind in ('guides', 'written') then 'answered'
                       when _kind in ('none', 'off_topic') then 'unanswered'
                       else status end
   where id = v_conv.id;

  return jsonb_build_object('id', v_id, 'seq', v_seq);
end;
$$;
revoke all on function public.help_conversation_add_turn(uuid, text, text, text[], text[], jsonb) from public, anon;
grant execute on function public.help_conversation_add_turn(uuid, text, text, text[], text[], jsonb) to authenticated;

create or replace function public.help_conversation_verdict(_turn_id uuid, _helpful boolean)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := public._help_require_writer();
begin
  if _helpful is null then raise exception 'invalid_verdict' using errcode = '22023'; end if;
  update public.help_conversation_turns
     set verdict = _helpful
   where id = _turn_id and user_id = v_uid and kind in ('guides', 'written');
  if not found then raise exception 'not_found' using errcode = '42704'; end if;
end;
$$;
revoke all on function public.help_conversation_verdict(uuid, boolean) from public, anon;
grant execute on function public.help_conversation_verdict(uuid, boolean) to authenticated;

-- The caller's own conversations, newest first ("Your questions").
create or replace function public.help_conversations_mine(_limit int default 30)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'title', c.title, 'status', c.status, 'persona', c.persona, 'updated_at', c.updated_at)
           order by c.updated_at desc), '[]'::jsonb)
    from (select * from public.help_conversations
           where user_id = auth.uid()
           order by updated_at desc
           limit greatest(1, least(coalesce(_limit, 30), 100))) c;
$$;
revoke all on function public.help_conversations_mine(int) from public, anon;
grant execute on function public.help_conversations_mine(int) to authenticated;

-- One of the caller's own conversations with its turns; someone else's reads as not found.
create or replace function public.help_conversation_get(_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_conv public.help_conversations;
begin
  select * into v_conv from public.help_conversations where id = _id and user_id = auth.uid();
  if v_conv.id is null then raise exception 'not_found' using errcode = '42704'; end if;
  return jsonb_build_object(
    'id', v_conv.id, 'title', v_conv.title, 'status', v_conv.status, 'persona', v_conv.persona, 'updated_at', v_conv.updated_at,
    'turns', coalesce((select jsonb_agg(jsonb_build_object(
                         'id', t.id, 'seq', t.seq, 'kind', t.kind, 'text', t.text, 'guide_ids', t.guide_ids,
                         'screen_ids', t.screen_ids, 'answer', t.answer, 'verdict', t.verdict) order by t.seq)
                         from public.help_conversation_turns t where t.conversation_id = v_conv.id), '[]'::jsonb));
end;
$$;
revoke all on function public.help_conversation_get(uuid) from public, anon;
grant execute on function public.help_conversation_get(uuid) to authenticated;

-- Retention: conversations nobody has touched for 180 days are deleted (turns cascade).
create or replace function public.help_conversations_retention()
returns int
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_n int;
begin
  delete from public.help_conversations where updated_at < now() - interval '180 days';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.help_conversations_retention() from public, anon, authenticated;
grant execute on function public.help_conversations_retention() to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'help-conversations-retention') then
      perform cron.unschedule('help-conversations-retention');
    end if;
    perform cron.schedule('help-conversations-retention', '25 3 * * *', 'select public.help_conversations_retention();');
  end if;
end $$;

select public._attach_auditor_write_block();
