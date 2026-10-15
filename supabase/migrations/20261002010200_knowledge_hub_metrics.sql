-- G12 — Knowledge Hub (SEO) metrics, to the Desktop design ("search performance tracked": views (30 d),
-- organic visits, referral enquiries from articles, SEO score).
--
--  * knowledge_article_views: per-article per-day view counts (all views + those arriving from a search
--    engine, as reported by the page's document.referrer). Read only through knowledge_hub_metrics().
--  * knowledge_article_record_view(_slug, _organic): anon-callable, fired once per page load from
--    /knowledge/:slug. Counts a view only for a PUBLISHED public article, and rate-limits by client IP
--    (one counted view per IP per article per 30 min; 120 per IP per hour overall) using the existing
--    rate_limit_log. Returns whether the view was counted. Also bumps knowledge_articles.views.
--  * form_submissions.source_article_slug: the Knowledge Hub article a visitor read before submitting
--    a referral / intake / enquiry (set server-side by submit-form only for a published article).
--  * knowledge_hub_metrics(): PRTCAS-only. Views and organic views for the last 30 days (and the 30
--    before, for the trend), referral enquiries attributed to articles this month, and per-article
--    views / referrals. The SEO score is computed in the admin screen from the article's own fields.

create table if not exists public.knowledge_article_views (
  article_id    uuid not null references public.knowledge_articles(id) on delete cascade,
  day           date not null,
  views         integer not null default 0 check (views >= 0),
  organic_views integer not null default 0 check (organic_views >= 0),
  primary key (article_id, day)
);
alter table public.knowledge_article_views enable row level security;
alter table public.knowledge_article_views force row level security;
revoke all on public.knowledge_article_views from anon, authenticated;

alter table public.form_submissions add column if not exists source_article_slug text;
do $$ begin
  alter table public.form_submissions add constraint form_submissions_source_article_chk
    check (source_article_slug is null or source_article_slug ~ '^[a-z0-9][a-z0-9-]{0,159}$');
exception when duplicate_object then null; end $$;
create index if not exists form_submissions_source_article_idx on public.form_submissions (source_article_slug, submitted_at desc)
  where source_article_slug is not null;

create or replace function public.knowledge_article_record_view(_slug text, _organic boolean default false)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_id uuid; v_ip text; v_headers jsonb; v_day date := (now() at time zone 'Australia/Sydney')::date;
begin
  if _slug is null or _slug !~ '^[a-z0-9][a-z0-9-]{0,159}$' then return false; end if;
  select a.id into v_id from public.knowledge_articles a
   where a.slug = _slug and a.is_public and a.is_published and a.deleted_at is null limit 1;
  if v_id is null then return false; end if;
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then v_headers := null; end;
  v_ip := nullif(btrim(split_part(coalesce(v_headers->>'cf-connecting-ip', v_headers->>'x-forwarded-for', v_headers->>'x-real-ip', ''), ',', 1)), '');
  v_ip := coalesce(left(v_ip, 64), 'unknown');
  if not public.check_rate_limit_window(v_ip, 'kh-view:ip', 120, 3600) then return false; end if;
  if not public.check_rate_limit_window(v_ip, 'kh-view:' || _slug, 1, 1800) then return false; end if;
  insert into public.knowledge_article_views as v (article_id, day, views, organic_views)
  values (v_id, v_day, 1, case when coalesce(_organic, false) then 1 else 0 end)
  on conflict (article_id, day) do update
    set views = v.views + 1, organic_views = v.organic_views + excluded.organic_views;
  update public.knowledge_articles set views = coalesce(views, 0) + 1 where id = v_id;
  return true;
end;
$$;
revoke all on function public.knowledge_article_record_view(text, boolean) from public;
grant execute on function public.knowledge_article_record_view(text, boolean) to anon, authenticated;

create or replace function public.knowledge_hub_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_today date := (now() at time zone 'Australia/Sydney')::date;
        v_month timestamptz := date_trunc('month', now() at time zone 'Australia/Sydney') at time zone 'Australia/Sydney';
begin
  perform public._require_prtcas();
  return jsonb_build_object(
    'views_30d', (select coalesce(sum(v.views), 0) from public.knowledge_article_views v where v.day > v_today - 30),
    'organic_30d', (select coalesce(sum(v.organic_views), 0) from public.knowledge_article_views v where v.day > v_today - 30),
    'views_prev_30d', (select coalesce(sum(v.views), 0) from public.knowledge_article_views v where v.day > v_today - 60 and v.day <= v_today - 30),
    'referrals_month', (select count(*) from public.form_submissions s
                         where s.source_article_slug is not null and s.submitted_at >= v_month
                           and s.form_type::text in ('participant_referral','ndis_intake','enquiry')),
    'articles', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id,
               'views_30d', (select coalesce(sum(v.views), 0) from public.knowledge_article_views v where v.article_id = a.id and v.day > v_today - 30),
               'organic_30d', (select coalesce(sum(v.organic_views), 0) from public.knowledge_article_views v where v.article_id = a.id and v.day > v_today - 30),
               'referrals_30d', (select count(*) from public.form_submissions s
                                  where s.source_article_slug = a.slug and s.submitted_at > now() - interval '30 days'
                                    and s.form_type::text in ('participant_referral','ndis_intake','enquiry'))))
        from public.knowledge_articles a
       where a.is_public and a.deleted_at is null and a.slug is not null), '[]'::jsonb));
end;
$$;
revoke all on function public.knowledge_hub_metrics() from public, anon;
grant execute on function public.knowledge_hub_metrics() to authenticated;

select public._attach_auditor_write_block();
