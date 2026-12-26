-- Q51: the error an organisation's staff see when the app's address is not set carries no operator detail.
--
-- public.app_url() (20261225022500, board task CFG2) raised app_url_not_configured with SQLSTATE 55000 and a hint
-- holding the operator's statement (an insert into public.app_url_setting). A SECURITY DEFINER caller such as
-- email_campaign_send_test passed that hint on to the manager who clicked "Send test", and PostgREST answers class
-- 55 with HTTP 500, which monitoring counts as a crash.
--
-- Now:
--   - the error says only that email links can't be built yet because the app's address isn't set up: no hint, no
--     detail;
--   - its SQLSTATE is PT409, which PostgREST answers with HTTP 409 (the request conflicts with the server's current
--     setup, as class 55 means). Not a 5xx: monitoring counts those as faults, and PostgREST treats any 503 as a lost
--     database connection and reloads its schema cache, which any manager's click would then trigger;
--   - the operator's instruction goes to the server log only, as a LOG entry next to the ERROR (RAISE LOG, which the
--     client does not receive at the default client_min_messages); it is in the function's comment (read it with
--     \df+ public.app_url, or select obj_description('public.app_url()'::regprocedure)); and it stays in
--     docs/go-live/RUNBOOK.md step 1.6b.
-- The message still starts with app_url_not_configured: the app maps that to its own words
-- (src/lib/email-campaigns.ts), and the callers that catch the error match on it.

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
    -- For the operator, in the server log only.
    raise log 'app_url_not_configured: public.app_url_setting has no row, so no link into the app can be built. Set it to the canonical app origin (the APP_URL edge secret; docs/go-live/RUNBOOK.md 1.6b): insert into public.app_url_setting (app_url) values (''<canonical app origin>'') on conflict (singleton) do update set app_url = excluded.app_url, updated_at = now();';
    raise exception 'app_url_not_configured: email links can''t be built yet because the app''s address isn''t set up'
      using errcode = 'PT409';
  end if;
  return v;
end $$;
revoke all on function public.app_url() from public, anon, authenticated;
grant execute on function public.app_url() to service_role;
comment on function public.app_url() is
  'The app''s origin, for links the database builds. With no row in public.app_url_setting it refuses with app_url_not_configured (PT409). Set it to the canonical app origin (the APP_URL edge secret; docs/go-live/RUNBOOK.md 1.6b): insert into public.app_url_setting (app_url) values (''<canonical app origin>'') on conflict (singleton) do update set app_url = excluded.app_url, updated_at = now();';
