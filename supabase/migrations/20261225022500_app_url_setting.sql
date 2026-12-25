-- The app's own address, for the links the database builds into email (board task CFG2).
--
-- The campaign email footer linked to https://prtcas.com.au/unsubscribe?token=..., the separate marketing site. The
-- link did not work there, and every token ended up in that project's logs. Under the Spam Act 2003 a commercial
-- message needs a working unsubscribe facility. The link now goes to the app's own /unsubscribe page, at the address
-- held in one setting:
--
--   public.app_url_setting  one row: app_url, the app's origin (https://app.protectorcare.com.au or
--                           https://app.prtcas.com.au, whichever the owner makes canonical). The marketing site
--                           is refused.
--   public.app_url()        the address, or the error app_url_not_configured. There is no fallback, so a
--                           campaign sent without the setting fails loudly (the send is refused, or a scheduled
--                           campaign is marked failed with that message) instead of going out with a broken link.
--
-- The owner sets it once, to the canonical app origin. It must be the same origin as the APP_URL edge secret, the
-- browser bundle's VITE_APP_URL and the Rust API's SITE_URL (and inside PUBLIC_SITE_ORIGIN / ALLOWED_ORIGINS where
-- those are set), or the unsubscribe page's call to handle-email-unsubscribe is refused by CORS:
--   insert into public.app_url_setting (app_url) values ('<canonical app origin>')
--   on conflict (singleton) do update set app_url = excluded.app_url, updated_at = now();
--
-- Edge functions read the same address from the APP_URL secret (supabase/functions/_shared/app-url.ts), the Rust
-- API from SITE_URL, and the browser bundle from VITE_APP_URL (scripts/app-url.mjs).

create table if not exists public.app_url_setting (
  singleton boolean primary key default true check (singleton),
  app_url text not null,
  updated_at timestamptz not null default now(),
  -- An origin alone: https and a lower-case host (http only for a local host), an optional port, nothing after.
  constraint app_url_setting_origin check (
    app_url ~ '^(https://([a-z0-9-]+(\.[a-z0-9-]+)+|localhost)|http://(localhost|127\.0\.0\.1))(:[0-9]{1,5})?$'
  ),
  constraint app_url_setting_not_marketing_site check (
    app_url !~ '^https?://(www\.)?prtcas\.com\.au(:[0-9]+)?$'
  )
);
comment on table public.app_url_setting is
  'The app''s own origin for links the database builds (campaign unsubscribe). One row; never the marketing site. Board task CFG2.';

-- Read only by the database's own functions (they run as the table owner) and the service role, which may read it
-- but not change it (the owner sets it as postgres).
alter table public.app_url_setting enable row level security;
revoke all on table public.app_url_setting from public, anon, authenticated, service_role;
grant select on table public.app_url_setting to service_role;

create or replace function public.app_url()
returns text
language plpgsql stable
security invoker
set search_path to 'pg_catalog'
as $$
declare v text;
begin
  select s.app_url into v from public.app_url_setting s where s.singleton;
  if v is null then
    raise exception 'app_url_not_configured: the app''s address is not set, so no link into the app can be built'
      using errcode = '55000',
            hint = 'Set it to the canonical app origin (the APP_URL edge secret): insert into public.app_url_setting (app_url) values (''<canonical app origin>'') on conflict (singleton) do update set app_url = excluded.app_url, updated_at = now();';
  end if;
  return v;
end $$;
revoke all on function public.app_url() from public, anon, authenticated;
grant execute on function public.app_url() to service_role;

-- The email body as sent: the campaign HTML plus the sender identification and a working unsubscribe link (Spam
-- Act 2003: identify the sender, functional unsubscribe). The link is the app's /unsubscribe page. The address is
-- read first, for every message with or without a token (plpgsql, so the planner cannot fold the call into the
-- token branch), so a missing setting stops the send before anything is queued.
create or replace function public._email_campaign_html(p_body text, p_tenant_name text, p_token text)
returns text
language plpgsql stable
set search_path to 'pg_catalog'
as $$
declare v_url text := public.app_url();
begin
  return p_body
    || '<hr style="border:none;border-top:1px solid #e5e7eb;margin:32px 0 12px">'
    || '<p style="font-size:12px;color:#6b7280;line-height:1.5">You are receiving this email from '
    || replace(replace(replace(replace(coalesce(p_tenant_name, 'your care provider'), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;')
    || '. '
    || case when p_token is null then ''
            else '<a href="' || v_url || '/unsubscribe?token=' || p_token || '" style="color:#6b7280">Unsubscribe</a> from these emails.'
       end
    || '</p>';
end $$;

-- A campaign cannot be scheduled (or sent) without the address either: the readiness check every send and schedule
-- runs asks for it first, so a scheduled campaign is refused now instead of failing when it comes due.
create or replace function public._email_campaign_check_ready(c public.email_campaigns)
returns void
language plpgsql stable
set search_path to 'public', 'pg_catalog'
as $$
begin
  perform public.app_url();
  if c.name ilike '[SMS]%' then raise exception 'not_an_email_campaign' using errcode = '22023'; end if;
  if nullif(trim(coalesce(c.subject, '')), '') is null then raise exception 'subject_required: add a subject before sending' using errcode = '22023'; end if;
  if nullif(trim(coalesce(c.body_html, '')), '') is null then raise exception 'body_required: add the email body before sending' using errcode = '22023'; end if;
  if coalesce(cardinality(c.audiences), 0) = 0 then raise exception 'audience_required: choose who receives it' using errcode = '22023'; end if;
end $$;

-- The new table gets the auditor write block every table has (security_catalogue_gate_regression.sql W).
select public._attach_auditor_write_block();

-- Nothing in the database links to the marketing site's unsubscribe page any more.
do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f' and p.prosrc ~ 'https?://(www\.)?prtcas\.com\.au/unsubscribe'
  ) then
    raise exception 'CFG2: a function still links to https://prtcas.com.au/unsubscribe';
  end if;
end $$;
