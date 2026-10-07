-- Knowledge Base (module `knowledge`, Business+): the provider's own SOPs, policies and how-tos for its
-- team, with "read and understood" sign-off — the catalogue's "SOPs, training resources, compliance
-- documentation, and policy wiki", which was a placeholder route.
--
-- Separate from public.knowledge_articles, which is PRTCAS's public SEO Knowledge Hub (anon-readable
-- when is_public); internal procedures must never be able to leak onto the public site.
--
--   kb_articles          one article. status draft | published | archived. audience team (everyone on
--                        the team) | managers. requires_ack asks readers to confirm they have read it;
--                        editing a published article's title or body bumps `version`, so everyone is
--                        asked again.
--   kb_acknowledgements  who confirmed which version, when. Kept for audit (never deleted by the app).
--
-- Readers: the tenant's employees, viewers, managers and admins (never auditors, participants, family,
-- partners or providers) — published articles for their audience only. Managers / admins see and edit
-- everything. All writes via RPC; auditor write block attached.

create table if not exists public.kb_articles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  title text not null,
  body text not null default '',
  category text not null default 'General',
  audience text not null default 'team',
  status text not null default 'draft',
  requires_ack boolean not null default false,
  version int not null default 1,
  published_at timestamptz,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint kb_articles_title_len check (length(btrim(title)) between 3 and 200),
  constraint kb_articles_body_len check (length(body) <= 50000),
  constraint kb_articles_category_len check (length(btrim(category)) between 1 and 60),
  constraint kb_articles_audience_chk check (audience in ('team','managers')),
  constraint kb_articles_status_chk check (status in ('draft','published','archived'))
);
create index if not exists kb_articles_tenant_idx on public.kb_articles (tenant_id, status, category);

create table if not exists public.kb_acknowledgements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  article_id uuid not null references public.kb_articles(id) on delete cascade,
  version int not null,
  user_id uuid not null,
  acknowledged_at timestamptz not null default now(),
  unique (article_id, version, user_id)
);
create index if not exists kb_ack_user_idx on public.kb_acknowledgements (user_id);

alter table public.kb_articles enable row level security;
alter table public.kb_acknowledgements enable row level security;

create or replace function public._kb_is_reader(_uid uuid, _tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select _uid is not null and _tenant is not null
     and public.get_user_tenant_id(_uid) = _tenant
     and exists (select 1 from public.user_roles ur where ur.user_id = _uid
                  and ur.role in ('employee','viewer','manager','company_admin','platform_admin'))
     and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role = 'auditor')
$$;
revoke all on function public._kb_is_reader(uuid, uuid) from public, anon, authenticated;

create or replace function public._kb_is_editor(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select public._kb_is_reader(auth.uid(), _tenant) and public.is_tenant_staff(auth.uid())
$$;
revoke all on function public._kb_is_editor(uuid) from public, anon;
grant execute on function public._kb_is_editor(uuid) to authenticated;

create or replace function public._kb_can_read_article(_tenant uuid, _status text, _audience text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select public._kb_is_editor(_tenant)
      or (public._kb_is_reader(auth.uid(), _tenant) and _status = 'published' and _audience = 'team')
$$;
revoke all on function public._kb_can_read_article(uuid, text, text) from public, anon;
grant execute on function public._kb_can_read_article(uuid, text, text) to authenticated;

drop policy if exists kb_articles_read on public.kb_articles;
create policy kb_articles_read on public.kb_articles for select to authenticated
  using (public._kb_can_read_article(tenant_id, status, audience));

drop policy if exists kb_ack_read on public.kb_acknowledgements;
create policy kb_ack_read on public.kb_acknowledgements for select to authenticated
  using (user_id = auth.uid() or public._kb_is_editor(tenant_id));

revoke insert, update, delete on public.kb_articles, public.kb_acknowledgements from anon, authenticated;
grant select on public.kb_articles, public.kb_acknowledgements to authenticated;

select public._attach_auditor_write_block();

create or replace function public._kb_tenant(_editor boolean)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if not public._kb_is_reader(v_uid, v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  if _editor and not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  if not exists (select 1 from public.tenant_modules m where m.tenant_id = v_tenant and m.module_id = 'knowledge' and m.is_enabled) then
    raise exception 'knowledge_not_enabled' using errcode = '42501';
  end if;
  return v_tenant;
end;
$$;
revoke all on function public._kb_tenant(boolean) from public, anon, authenticated;

create or replace function public.kb_library()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._kb_tenant(false); v_editor boolean := public.is_tenant_staff(auth.uid());
begin
  return jsonb_build_object(
    'can_edit', v_editor,
    'articles', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id, 'title', a.title, 'body', a.body, 'category', a.category, 'audience', a.audience,
               'status', a.status, 'requires_ack', a.requires_ack, 'version', a.version,
               'published_at', a.published_at, 'updated_at', a.updated_at,
               'updated_by_name', (select p.full_name from public.profiles p where p.id = a.updated_by),
               'my_ack_at', (select k.acknowledged_at from public.kb_acknowledgements k
                              where k.article_id = a.id and k.version = a.version and k.user_id = auth.uid()))
             order by a.category, a.title)
        from public.kb_articles a
       where a.tenant_id = v_tenant
         and (v_editor or (a.status = 'published' and a.audience = 'team'))), '[]'::jsonb));
end;
$$;
revoke all on function public.kb_library() from public, anon;
grant execute on function public.kb_library() to authenticated;

create or replace function public.kb_save(_article_id uuid, _title text, _body text, _category text default 'General',
                                          _audience text default 'team', _requires_ack boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._kb_tenant(true); a public.kb_articles; n public.kb_articles; v_bump boolean := false;
begin
  if _title is null or length(btrim(_title)) < 3 or length(btrim(_title)) > 200 then raise exception 'invalid_title' using errcode = '22023', hint = 'Use 3–200 characters.'; end if;
  if length(coalesce(_body, '')) > 50000 then raise exception 'body_too_long' using errcode = '22023'; end if;
  if _category is null or length(btrim(_category)) = 0 or length(btrim(_category)) > 60 then raise exception 'invalid_category' using errcode = '22023'; end if;
  if _audience is null or _audience not in ('team','managers') then raise exception 'invalid_audience' using errcode = '22023'; end if;
  if _article_id is null then
    insert into public.kb_articles (tenant_id, title, body, category, audience, requires_ack, created_by, updated_by)
    values (v_tenant, btrim(_title), coalesce(_body, ''), btrim(_category), _audience, coalesce(_requires_ack, false), auth.uid(), auth.uid())
    returning * into n;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, auth.uid(), 'kb_article_created', 'kb_articles', n.id, jsonb_build_object('title', n.title));
  else
    select * into a from public.kb_articles where id = _article_id and tenant_id = v_tenant for update;
    if a.id is null then raise exception 'article_not_found' using errcode = '42501'; end if;
    v_bump := a.status = 'published' and (a.title <> btrim(_title) or a.body <> coalesce(_body, ''));
    update public.kb_articles
       set title = btrim(_title), body = coalesce(_body, ''), category = btrim(_category), audience = _audience,
           requires_ack = coalesce(_requires_ack, false), version = version + case when v_bump then 1 else 0 end,
           published_at = case when v_bump then now() else published_at end,
           updated_by = auth.uid(), updated_at = now()
     where id = a.id
    returning * into n;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (v_tenant, auth.uid(), 'kb_article_updated', 'kb_articles', n.id,
            jsonb_build_object('title', a.title, 'version', a.version, 'audience', a.audience, 'requires_ack', a.requires_ack),
            jsonb_build_object('title', n.title, 'version', n.version, 'audience', n.audience, 'requires_ack', n.requires_ack));
    if v_bump and n.requires_ack then
      perform public._kb_notify_readers(n, 'Updated: ' || n.title, 'A procedure you follow has changed — please read it and confirm.');
    end if;
  end if;
  return jsonb_build_object('id', n.id, 'version', n.version, 'status', n.status, 'new_version', v_bump);
end;
$$;

create or replace function public._kb_notify_readers(_a public.kb_articles, _title text, _msg text)
returns int
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare u record; n int := 0;
begin
  for u in
    select p.id from public.profiles p
     where p.tenant_id = _a.tenant_id and p.id <> coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid)
       and public._kb_is_reader(p.id, _a.tenant_id)
       and (_a.audience = 'team' or public.is_tenant_staff(p.id))
  loop
    perform public._notify_user(_a.tenant_id, u.id, _title, _msg, 'info', '/knowledge-base?article=' || _a.id::text);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public._kb_notify_readers(public.kb_articles, text, text) from public, anon, authenticated;
revoke all on function public.kb_save(uuid, text, text, text, text, boolean) from public, anon;
grant execute on function public.kb_save(uuid, text, text, text, text, boolean) to authenticated;

create or replace function public.kb_set_status(_article_id uuid, _status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._kb_tenant(true); a public.kb_articles; n public.kb_articles; v_notified int := 0;
begin
  if _status is null or _status not in ('draft','published','archived') then raise exception 'invalid_status' using errcode = '22023'; end if;
  select * into a from public.kb_articles where id = _article_id and tenant_id = v_tenant for update;
  if a.id is null then raise exception 'article_not_found' using errcode = '42501'; end if;
  if _status = 'published' and length(btrim(a.body)) = 0 then raise exception 'empty_article' using errcode = '22023', hint = 'Write the article before publishing it.'; end if;
  update public.kb_articles
     set status = _status,
         published_at = case when _status = 'published' and a.status <> 'published' then now() else published_at end,
         updated_by = auth.uid(), updated_at = now()
   where id = a.id
  returning * into n;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), 'kb_article_' || _status, 'kb_articles', a.id,
          jsonb_build_object('status', a.status), jsonb_build_object('status', n.status, 'version', n.version));
  if _status = 'published' and a.status <> 'published' and n.requires_ack then
    v_notified := public._kb_notify_readers(n, 'Please read: ' || n.title, 'Read this procedure and confirm you have understood it.');
  end if;
  return jsonb_build_object('id', n.id, 'status', n.status, 'notified', v_notified);
end;
$$;
revoke all on function public.kb_set_status(uuid, text) from public, anon;
grant execute on function public.kb_set_status(uuid, text) to authenticated;

create or replace function public.kb_acknowledge(_article_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._kb_tenant(false); a public.kb_articles;
begin
  select * into a from public.kb_articles where id = _article_id and tenant_id = v_tenant;
  if a.id is null or not public._kb_can_read_article(a.tenant_id, a.status, a.audience) then
    raise exception 'article_not_found' using errcode = '42501';
  end if;
  if a.status <> 'published' then raise exception 'article_not_published' using errcode = '22023'; end if;
  insert into public.kb_acknowledgements (tenant_id, article_id, version, user_id)
  values (v_tenant, a.id, a.version, auth.uid())
  on conflict (article_id, version, user_id) do nothing;
  return jsonb_build_object('ok', true, 'version', a.version,
    'acknowledged_at', (select acknowledged_at from public.kb_acknowledgements where article_id = a.id and version = a.version and user_id = auth.uid()));
end;
$$;
revoke all on function public.kb_acknowledge(uuid) from public, anon;
grant execute on function public.kb_acknowledge(uuid) to authenticated;

-- Managers: who has confirmed the current version.
create or replace function public.kb_ack_report(_article_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._kb_tenant(true); a public.kb_articles;
begin
  select * into a from public.kb_articles where id = _article_id and tenant_id = v_tenant;
  if a.id is null then raise exception 'article_not_found' using errcode = '42501'; end if;
  return jsonb_build_object(
    'version', a.version,
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', p.id, 'name', coalesce(p.full_name, 'Unnamed'),
               'acknowledged_at', (select k.acknowledged_at from public.kb_acknowledgements k where k.article_id = a.id and k.version = a.version and k.user_id = p.id),
               'earlier_version_at', (select max(k.acknowledged_at) from public.kb_acknowledgements k where k.article_id = a.id and k.version < a.version and k.user_id = p.id))
             order by p.full_name)
        from public.profiles p
       where p.tenant_id = v_tenant and public._kb_is_reader(p.id, v_tenant)
         and (a.audience = 'team' or public.is_tenant_staff(p.id))), '[]'::jsonb));
end;
$$;
revoke all on function public.kb_ack_report(uuid) from public, anon;
grant execute on function public.kb_ack_report(uuid) to authenticated;
