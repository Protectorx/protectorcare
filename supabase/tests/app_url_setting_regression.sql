-- The app's own address for links the database builds (20261225022500, board task CFG2). CI, rolled back.
--
-- Invariants:
--   N  no setting: public.app_url() raises app_url_not_configured, and so does the campaign footer, with or without
--      a token. There is no fallback, least of all the marketing site. The error is PT409 (PostgREST answers 409: not
--      a 5xx, which monitoring counts as a fault and PostgREST takes for a lost connection), with exactly the plain
--      message, no hint and no detail: a SECURITY DEFINER caller passes it to the organisation's staff (Q51,
--      20261226060900). The operator's instruction is in the server log line and the function's comment.
--   R  the setting refuses the marketing site (prtcas.com.au, www, any scheme or port), anything that is not an
--      origin (a path, a trailing slash, a query, no scheme, an upper-case host, plain http off a local host), and
--      a second row.
--   K  it keeps an app domain (https://app.protectorcare.com.au, https://app.prtcas.com.au) or a local host
--      (https://localhost:8080, http://localhost:54321), and app_url() returns it.
--   L  the campaign footer links to <app>/unsubscribe?token=<token>; no token, no link; the organisation name is
--      still escaped; no function links to the marketing site's unsubscribe page.
--   V  hygiene: RLS on; anon and authenticated cannot read the setting or call app_url(); the service role can
--      read it but not change it; app_url() is SECURITY INVOKER, STABLE, with search_path pinned; the auditor write block is on.

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := '';
  v_raised boolean; v_state text; v_s text; v_bad text; v_hint text; v_detail text;
begin
  delete from public.app_url_setting;

  -- ─── N: no setting ───
  v_raised := false;
  begin perform public.app_url();
  exception when others then
    v_raised := true;
    get stacked diagnostics v_state = returned_sqlstate, v_s = message_text, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  end;
  if not v_raised then fails := fails || coalesce('[N1 app_url() returned an address with no setting] ', '[app_url_setting_regression.sql:30 failure (message had a NULL part)]');
  elsif v_state is distinct from 'PT409' or v_s not like 'app_url_not_configured%' then
    fails := fails || coalesce(format('[N2 app_url() raised %s %s] ', v_state, v_s), '[app_url_setting_regression.sql:32 failure (message had a NULL part)]');
  end if;
  if v_raised and (coalesce(v_hint, '') <> '' or coalesce(v_detail, '') <> ''
                   or coalesce(v_s, '') is distinct from 'app_url_not_configured: email links can''t be built yet because the app''s address isn''t set up') then
    fails := fails || coalesce(format('[N2b the error a caller sees carries operator detail: message %s, hint %s, detail %s] ', v_s, v_hint, v_detail), '[app_url_setting_regression.sql:41 failure (message had a NULL part)]');
  end if;
  -- The operator's instruction stays, in a LOG line (server log only) and the comment; the raise has no hint or
  -- detail (comments in the body are left out of that check).
  select regexp_replace(prosrc, '--[^\n]*', '', 'g') into v_s from pg_proc where oid = 'public.app_url()'::regprocedure;
  -- the LOG line sits in the no-setting branch, right before the raise (not after it, as dead code, or outside it)
  if v_s !~ 'if v is null then\s*raise log ''app_url_not_configured: [^\n]*insert into public\.app_url_setting \(app_url\) values [^\n]*on conflict \(singleton\)[^\n]*\n\s*raise exception ''app_url_not_configured'
     or v_s !~ 'RUNBOOK\.md 1\.6b'
     or coalesce(obj_description('public.app_url()'::regprocedure, 'pg_proc'), '') !~ 'insert into public\.app_url_setting \(app_url\) values' then
    fails := fails || coalesce('[N2c app_url() no longer logs the operator''s instruction] ', '[app_url_setting_regression.sql:47 failure (message had a NULL part)]');
  end if;
  if v_s ~* 'using[^;]*(hint|detail|message)' or v_s ~* 'raise (notice|warning|info)' then
    fails := fails || coalesce('[N2d app_url() raises with a hint, detail or message option, or tells the client at notice level] ', '[app_url_setting_regression.sql:50 failure (message had a NULL part)]');
  end if;
  v_raised := false;
  begin perform public._email_campaign_html('<p>x</p>', 'Org', 'tok123');
  exception when others then v_raised := (sqlerrm like 'app_url_not_configured%'); end;
  if not v_raised then fails := fails || coalesce('[N3 a campaign footer with a token was built with no setting] ', '[app_url_setting_regression.sql:37 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin perform public._email_campaign_html('<p>x</p>', 'Org', null);
  exception when others then v_raised := (sqlerrm like 'app_url_not_configured%'); end;
  if not v_raised then fails := fails || coalesce('[N4 a campaign footer without a token was built with no setting] ', '[app_url_setting_regression.sql:41 failure (message had a NULL part)]'); end if;

  -- ─── R: refused values ───
  foreach v_bad in array array[
    'https://prtcas.com.au', 'https://www.prtcas.com.au', 'http://prtcas.com.au', 'https://prtcas.com.au:443',
    'https://app.prtcas.com.au/', 'https://app.prtcas.com.au/unsubscribe', 'https://app.prtcas.com.au?x=1',
    'app.prtcas.com.au', 'https://App.Prtcas.com.au', 'http://app.prtcas.com.au', 'https://', 'https://.',
    'javascript://x', ' https://app.prtcas.com.au', 'https://app.prtcas.com.au ', ''
  ] loop
    v_raised := false;
    begin
      insert into public.app_url_setting (app_url) values (v_bad);
    exception when check_violation then v_raised := true; end;
    if not v_raised then fails := fails || coalesce(format('[R1 the setting accepted %L] ', v_bad), '[app_url_setting_regression.sql:54 failure (message had a NULL part)]'); end if;
    delete from public.app_url_setting;
  end loop;
  v_raised := false;
  begin insert into public.app_url_setting (singleton, app_url) values (false, 'https://app.prtcas.com.au');
  exception when check_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[R2 a second (non-singleton) row was accepted] ', '[app_url_setting_regression.sql:60 failure (message had a NULL part)]'); end if;
  delete from public.app_url_setting;
  insert into public.app_url_setting (app_url) values ('https://app.prtcas.com.au');
  v_raised := false;
  begin insert into public.app_url_setting (app_url) values ('https://app.protectorcare.com.au');
  exception when unique_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[R3 two rows were accepted] ', '[app_url_setting_regression.sql:66 failure (message had a NULL part)]'); end if;
  v_raised := false;
  begin update public.app_url_setting set app_url = 'https://prtcas.com.au';
  exception when check_violation then v_raised := true; end;
  if not v_raised then fails := fails || coalesce('[R4 the setting was changed to the marketing site] ', '[app_url_setting_regression.sql:70 failure (message had a NULL part)]'); end if;

  -- ─── K: kept values ───
  foreach v_bad in array array['https://app.protectorcare.com.au', 'https://localhost:8080', 'http://localhost:54321', 'http://127.0.0.1:8080', 'https://app.prtcas.com.au'] loop
    delete from public.app_url_setting;
    begin
      insert into public.app_url_setting (app_url) values (v_bad);
      if public.app_url() is distinct from v_bad then
        fails := fails || coalesce(format('[K1 app_url() returned %s for %s] ', public.app_url(), v_bad), '[app_url_setting_regression.sql:78 failure (message had a NULL part)]');
      end if;
    exception when others then
      fails := fails || coalesce(format('[K2 the setting refused %L: %s] ', v_bad, sqlerrm), '[app_url_setting_regression.sql:81 failure (message had a NULL part)]');
    end;
  end loop;

  -- ─── L: the campaign footer (setting is https://app.prtcas.com.au from the last K row) ───
  v_s := public._email_campaign_html('<p>Body</p>', 'Org <A> & "Co"', 'abc123');
  if coalesce(position('<a href="https://app.prtcas.com.au/unsubscribe?token=abc123"' in v_s), 0) = 0 then
    fails := fails || coalesce(format('[L1 footer does not link to the app''s unsubscribe page: %s] ', v_s), '[app_url_setting_regression.sql:88 failure (message had a NULL part)]'); end if;
  if coalesce(position('Org &lt;A&gt; &amp; &quot;Co&quot;' in v_s), 0) = 0 or v_s not like '<p>Body</p>%' then
    fails := fails || coalesce(format('[L3 footer lost the body or the escaped organisation name: %s] ', v_s), '[app_url_setting_regression.sql:90 failure (message had a NULL part)]'); end if;
  update public.app_url_setting set app_url = 'https://app.protectorcare.com.au';
  v_s := public._email_campaign_html('<p>Body</p>', 'Org', 'abc123');
  if coalesce(position('<a href="https://app.protectorcare.com.au/unsubscribe?token=abc123"' in v_s), 0) = 0 or v_s like '%prtcas%' then
    fails := fails || coalesce(format('[L2 footer does not follow the setting to the other app domain: %s] ', v_s), '[app_url_setting_regression.sql:94 failure (message had a NULL part)]'); end if;
  update public.app_url_setting set app_url = 'https://app.prtcas.com.au';
  v_s := public._email_campaign_html('<p>Body</p>', null, null);
  if v_s like '%unsubscribe%' or coalesce(position('your care provider' in v_s), 0) = 0 then
    fails := fails || coalesce(format('[L4 footer without a token: %s] ', v_s), '[app_url_setting_regression.sql:98 failure (message had a NULL part)]'); end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.prosrc ~ 'https?://(www\.)?prtcas\.com\.au/unsubscribe') then
    fails := fails || coalesce('[L5 a function still links to the marketing site''s unsubscribe page] ', '[app_url_setting_regression.sql:101 failure (message had a NULL part)]'); end if;

  -- ─── V: hygiene ───
  if not (select relrowsecurity from pg_class where oid = 'public.app_url_setting'::regclass) then
    fails := fails || coalesce('[V1 RLS is off on app_url_setting] ', '[app_url_setting_regression.sql:105 failure (message had a NULL part)]'); end if;
  if has_table_privilege('anon', 'public.app_url_setting', 'select') or has_table_privilege('authenticated', 'public.app_url_setting', 'select')
     or has_table_privilege('authenticated', 'public.app_url_setting', 'insert') or has_table_privilege('authenticated', 'public.app_url_setting', 'update') then
    fails := fails || coalesce('[V2 anon or authenticated can read or write the setting] ', '[app_url_setting_regression.sql:108 failure (message had a NULL part)]'); end if;
  if not has_table_privilege('service_role', 'public.app_url_setting', 'select')
     or has_table_privilege('service_role', 'public.app_url_setting', 'insert') or has_table_privilege('service_role', 'public.app_url_setting', 'update')
     or has_table_privilege('service_role', 'public.app_url_setting', 'delete') or has_table_privilege('service_role', 'public.app_url_setting', 'truncate') then
    fails := fails || coalesce('[V3 the service role cannot read the setting, or can change it] ', '[app_url_setting_regression.sql:112 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.app_url()', 'execute') or has_function_privilege('authenticated', 'public.app_url()', 'execute') then
    fails := fails || coalesce('[V4 anon or authenticated can call app_url()] ', '[app_url_setting_regression.sql:114 failure (message had a NULL part)]'); end if;
  if exists (select 1 from pg_proc where oid = 'public.app_url()'::regprocedure
              and (prosecdef or provolatile <> 's' or not coalesce(proconfig, '{}') @> array['search_path=pg_catalog'])) then
    fails := fails || coalesce('[V5 app_url() is not an invoker STABLE function with search_path pinned] ', '[app_url_setting_regression.sql:117 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  v_raised := false;
  -- refused for the function itself, before any table read
  begin perform public.app_url(); exception when insufficient_privilege then v_raised := (sqlerrm like 'permission denied for function app_url%'); end;
  perform set_config('role', 'postgres', true); reset role;
  if not v_raised then fails := fails || coalesce('[V6 an authenticated session called app_url()] ', '[app_url_setting_regression.sql:123 failure (message had a NULL part)]'); end if;

  if not exists (select 1 from pg_trigger where tgrelid = 'public.app_url_setting'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[V7 missing auditor write block] ', '[app_url_setting_regression.sql:126 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'APP URL SETTING REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'app url setting regression: all checks passed';
end $$;

rollback;
