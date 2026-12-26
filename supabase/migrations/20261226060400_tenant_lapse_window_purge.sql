-- An expired organisation's read-only window: notices, then a purge of its data and files (board task SEC6, owner
-- decision 25 Dec 2026: "they chose to download their data within 30days and lose data").
--
-- SEC6 (20261226060300) gives an expired organisation read-only access while its window in tenant_lapse_windows runs
-- (tenant_access_state read_only) and stops all access once it has closed (closed). This migration runs the window:
--
--   1. public.run_tenant_lapse_notices() (pg_cron 'tenant-lapse-notices', hourly at :40):
--      a. an organisation that is no longer expired (it renewed) loses its window, so a later lapse starts afresh;
--      b. an expired organisation with no window gets one: 30 days from now, ending at midnight in its time zone. An
--         organisation that was already expired when this was applied gets the full 30 days from the first run;
--      c. its company administrators are told when the window opens, 7 days before it closes and 1 day before it
--         closes: in the app and by email, with the last day, what read-only means, and that the organisation's data
--         and files are deleted after it unless they renew or download them. A notice that goes out late (the job did
--         not run) moves the close so that what it says holds: at least 7 days after the 7-day notice, at least 1 day
--         after the last one. Each notice is recorded per administrator and channel in tenant_lapse_notices.
--
--   2. public.purge_lapsed_tenant(tenant, dry_run default true), service role only: deletes everything the
--      organisation holds, in one transaction, and records one row in tenant_data_purges with counts per table and
--      no personal data. It refuses (and records why) unless:
--        - the organisation is closed (expired, and its window has ended) and is not the platform organisation;
--        - all three notices went out for this window, and at least one company admin was told the last one in the
--          app and by email;
--        - no legal hold is active for the organisation (legal_holds);
--        - its Stripe subscription, if it has one, has ended (otherwise Stripe would keep collecting);
--        - no row of another organisation would be deleted with it, or would block it: a foreign key from another
--          organisation's row (or a row outside public) to one of its rows, a row with no tenant_id that cascades
--          from one of its rows but also names another organisation's row, or another organisation's row under a row
--          that goes with its own (members of an organisation group it owns). A link that is only cleared is counted;
--        - no row names the organisation in a column that cannot be cleared (linked_record);
--        - for a real run, tenant_purge_setting.live is on. It ships off: every run is a dry run until the owner has
--          seen the counts and switches it on (update public.tenant_purge_setting set live = true;).
--      A dry run does exactly what a real run does and then undoes it, so its counts and its refusals are the real
--      run's. What a run does, with the organisation's row and its subscription rows locked (a renewal, a payment
--      or a new legal hold waits for it):
--        a. lists its stored files (every bucket: paths with the organisation's id as a folder, and its business
--           entities' folders and signed agreements) into tenant_purge_files;
--        b. takes its logins out of the organisation (profiles.tenant_id cleared, its staff roles removed) and, at the
--           end, deletes those left with no access anywhere else (_login_has_other_access); a platform admin or an
--           auditor is never deleted, nor a login that any other row still names (_login_still_named: deleting it
--           would clear or delete that row);
--        c. switches off the user triggers of every table it touches for the length of the transaction (guards such as
--           the audit log's and the statutory retention ones, and business triggers that would otherwise react to the
--           deletion) and restores each one exactly before it ends; foreign keys and their cascades stay in force;
--        d. deletes the organisation's rows from every table with a tenant_id column, children before parents,
--           clears other rows' links to the organisation (for example a business entity's own_tenant_id), deletes
--           the organisation's row, and checks that no row with its tenant_id is left anywhere;
--      Its rows go in one transaction, with lock_timeout 5s; one purge runs at a time. While it runs, writes to the
--      tables it touches wait (switching their triggers off takes a SHARE ROW EXCLUSIVE lock until it commits).
--
--   3. public.run_tenant_purges() (pg_cron 'tenant-data-purge', every 15 minutes from 16:00 to 18:45 UTC, about 03:00
--      to 05:45 in Sydney): one closed organisation a run (tenant_purge_setting.batch_size), the one tried longest ago
--      first: a dry run once per closed window while live is off, a real purge once it is on. A refusal is tried
--      again a week later, or at the next run after a lock timeout. Files listed by real purges are then removed through the Storage API
--      by the billing/purge-files edge route (called through pg_net), which records what it removed; a purge's row
--      reaches status purged when its last file has gone.
--
--   4. The organisation's own export, for its administrators while open or read-only: tenant_export_tables,
--      tenant_export_rows (every row of its tables and of the tables that hang off them, page by page, credentials
--      left out, encrypted values decrypted but a tax file number's left masked, every decrypting call audited) and
--      tenant_export_files (its stored files, page by page); the app's
--      "Download all your data" and "Download your files" zip them.
--
-- Renewing at any time before the purge makes the organisation open again (SEC6), and the next run of 1a removes its
-- window. Reading the counts: select * from public.tenant_data_purges order by created_at desc;

-- ── 0. helpers ────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public._tenant_lapse_midnight_after(_t timestamptz, _tz text)
returns timestamptz
language sql stable
set search_path to 'pg_catalog'
as $$ select (((_t at time zone coalesce(_tz, 'Australia/Sydney'))::date + 1)::timestamp) at time zone coalesce(_tz, 'Australia/Sydney') $$;
revoke all on function public._tenant_lapse_midnight_after(timestamptz, text) from public, anon, authenticated;
grant execute on function public._tenant_lapse_midnight_after(timestamptz, text) to service_role;

-- schema.table, whatever the search path (report keys and refusal texts)
create or replace function public._tenant_purge_qualname(_rel oid)
returns text
language sql stable
set search_path to 'pg_catalog'
as $$ select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.oid = _rel $$;
revoke all on function public._tenant_purge_qualname(oid) from public, anon, authenticated, service_role;

-- The organisation's stored files, every bucket: paths with its id as a folder (its own uploads, client documents,
-- compliance, worker and qualification documents), and the folders and signed agreements of the business entities it
-- holds (plan-manager and support-coordination firms; care-provider subcontractors are held by PRTCAS). Used by the
-- purge and by the organisation's own export.
create or replace function public._tenant_storage_objects(_tenant_id uuid)
returns table (bucket_id text, name text, size bigint)
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_keys text[]; v_agreements text[];
begin
  if to_regclass('storage.objects') is null or to_regprocedure('storage.foldername(text)') is null then return; end if;
  select coalesce(array_agg(be.id::text), '{}'),
         coalesce(array_agg('agreements/' || be.id::text || '-%'), '{}')
    into v_keys, v_agreements
    from public.business_entities be where be.tenant_id = _tenant_id;
  -- one pass over the objects: a folder that is the organisation's id (at any depth), a first folder that is one of
  -- its entities' ids, or one of its entities' signed agreements
  return query execute $q$
    select o.bucket_id::text, o.name::text, nullif(o.metadata ->> 'size', '')::bigint
      from storage.objects o
     where $3 = any (storage.foldername(o.name))
        or (storage.foldername(o.name))[1] = any ($1)
        or (o.bucket_id = 'files' and o.name like any ($2))
     order by 1, 2 $q$ using v_keys, v_agreements, _tenant_id::text;
end $$;
revoke all on function public._tenant_storage_objects(uuid) from public, anon, authenticated, service_role;

-- ── 1. notices ────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.tenant_lapse_notices (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  window_opened_at   timestamptz not null,
  stage              text not null check (stage in ('opened', '7_days', '1_day')),
  channel            text not null check (channel in ('in_app', 'email')),
  recipient_user_id  uuid,
  recipient          text,
  status             text not null check (status in ('sent', 'queued', 'failed', 'no_contact')),
  message_id         text,
  detail             text,
  created_at         timestamptz not null default now()
);
comment on table public.tenant_lapse_notices is
  'SEC6: the read-only window notices (opened / 7 days / 1 day before it closes) per company admin and channel. Written by run_tenant_lapse_notices only.';
create unique index if not exists tenant_lapse_notices_uq
  on public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel,
                                  coalesce(recipient_user_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.tenant_lapse_notices enable row level security;
revoke all on public.tenant_lapse_notices from public, anon, authenticated;
grant all on public.tenant_lapse_notices to service_role;
select public.apply_tenant_access_gate('public.tenant_lapse_notices');

-- One stage's notice to every company admin of the organisation: in-app, and an email queued for process-email-queue.
create or replace function public._tenant_lapse_notify(_tenant_id uuid, _window_opened_at timestamptz, _stage text,
                                                       _last_day text)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  c_domain constant text := 'notify.prtcas.com.au';
  a record; v_title text; v_msg text; v_email text; v_msg_id text; v_live boolean;
  v_admins int := 0; v_emails int := 0; v_no_contact int := 0;
begin
  -- While the purge is dry-run only (tenant_purge_setting.live off), the notices say the data will be deleted after
  -- 30 days unless the organisation renews; once it is live they give the day it goes.
  select coalesce(ps.live, false) into v_live from public.tenant_purge_setting ps where ps.id;
  v_live := coalesce(v_live, false);
  v_title := case _stage
    when 'opened' then format('Your subscription has ended: your records are read-only until %s', _last_day)
    when '7_days' then format('7 days left: renew or download your records by %s', _last_day)
    when '1_day' then case when v_live then format('Last day: your records will be deleted after %s', _last_day)
                           else format('Last day: access to your records stops after %s', _last_day) end
  end;
  v_msg := case
    when _stage = 'opened' and v_live then format(
      'Your organisation''s ProtectorCare subscription has ended. Until the end of %s you can still sign in, view your '
      'records and download all of them (Settings > Subscription: Download all your data, and Download your files; '
      'downloading needs two-factor sign-in), but nothing can be created or changed, and paid modules have stopped. '
      'After %s access stops, and your organisation''s data and files will then be deleted. Renew in Settings > '
      'Subscription to keep using ProtectorCare: renewing before the deletion restores everything. If you must keep '
      'records (for example under NDIS or aged care rules), download them before then.', _last_day, _last_day)
    when _stage = 'opened' then format(
      'Your organisation''s ProtectorCare subscription has ended, and its data and files will be deleted after 30 days '
      'unless you renew. Until the end of %s you can still sign in, view your records and download all of them '
      '(Settings > Subscription: Download all your data, and Download your files; downloading needs two-factor '
      'sign-in), but nothing can be created or changed, and paid modules have stopped. Renew in Settings > '
      'Subscription to keep using ProtectorCare: renewing restores everything. If you must keep records (for example '
      'under NDIS or aged care rules), download them before the end of %s.', _last_day, _last_day)
    when _stage = '7_days' and v_live then format(
      'Your organisation''s data and files will be deleted after %s unless its subscription is renewed. Renew in '
      'Settings > Subscription, or download what you need to keep there (Download all your data, Download your '
      'files) before then.', _last_day)
    when _stage = '7_days' then format(
      'Access to your organisation''s records stops at the end of %s, and its data and files will be deleted once '
      'the 30 days are up unless you renew. Renew in Settings > Subscription, or download what you need to keep there '
      '(Download all your data, Download your files) before then.', _last_day)
    when v_live then format(
      'Access to your organisation''s records stops at the end of %s, and its data and files will then be deleted. '
      'Renew now in Settings > Subscription, or download what you need to keep there today (Download all your '
      'data, Download your files).', _last_day)
    else format(
      'Access to your organisation''s records stops at the end of %s, and its data and files will be deleted once '
      'the 30 days are up unless you renew. Renew now in Settings > Subscription, or download what you need to keep '
      'there today (Download all your data, Download your files).', _last_day)
  end;

  for a in
    select distinct ur.user_id, u.email as auth_email
      from public.user_roles ur
      join public.profiles p on p.id = ur.user_id
      left join auth.users u on u.id = ur.user_id
     where p.tenant_id = _tenant_id and ur.role = 'company_admin'::app_role
  loop
    v_admins := v_admins + 1;
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (_tenant_id, a.user_id, v_title, v_msg, case when _stage = 'opened' then 'warning' else 'error' end,
            '/settings/subscription');
    insert into public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel, recipient_user_id, status)
    values (_tenant_id, _window_opened_at, _stage, 'in_app', a.user_id, 'sent')
    on conflict do nothing;

    v_email := coalesce(nullif(btrim(a.auth_email), ''),
                        (select nullif(btrim(e.email), '') from public.employees e
                          where e.user_id = a.user_id and e.tenant_id = _tenant_id and nullif(btrim(e.email), '') is not null
                          limit 1));
    if v_email is not null and v_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
      v_msg_id := format('tenant-lapse-%s-%s-%s-%s', _tenant_id, extract(epoch from _window_opened_at)::bigint, _stage, a.user_id);
      begin
        perform public.enqueue_email('transactional_emails', jsonb_build_object(
          'message_id', v_msg_id,
          'to', v_email,
          'from', 'ProtectorCare <noreply@' || c_domain || '>',
          'sender_domain', c_domain,
          'subject', v_title,
          'html', '<p>' || public._html_escape(v_msg) || '</p>',
          'text', v_msg,
          'purpose', 'transactional',
          'label', 'tenant_lapse_' || _stage,
          'tenant_id', _tenant_id,
          'queued_at', now()));
        insert into public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel, recipient_user_id, recipient, status, message_id)
        values (_tenant_id, _window_opened_at, _stage, 'email', a.user_id, v_email, 'queued', v_msg_id)
        on conflict do nothing;
        v_emails := v_emails + 1;
      exception when others then
        insert into public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel, recipient_user_id, recipient, status, detail)
        values (_tenant_id, _window_opened_at, _stage, 'email', a.user_id, v_email, 'failed', left(sqlerrm, 300))
        on conflict do nothing;
      end;
    else
      insert into public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel, recipient_user_id, status, detail)
      values (_tenant_id, _window_opened_at, _stage, 'email', a.user_id, 'no_contact', 'no email address for this admin')
      on conflict do nothing;
      v_no_contact := v_no_contact + 1;
    end if;
  end loop;

  if v_admins = 0 then
    -- Nobody to tell: recorded, so it is visible, and the purge refuses this organisation (no administrator told).
    insert into public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel, status, detail)
    values (_tenant_id, _window_opened_at, _stage, 'in_app', 'no_contact', 'the organisation has no company admin')
    on conflict do nothing;
    v_no_contact := v_no_contact + 1;
    raise warning '[run_tenant_lapse_notices] organisation % has no company admin to tell (stage %)', _tenant_id, _stage;
  end if;
  return jsonb_build_object('admins', v_admins, 'emails_queued', v_emails, 'no_contact', v_no_contact);
end $$;
revoke all on function public._tenant_lapse_notify(uuid, timestamptz, text, text) from public, anon, authenticated, service_role;

create or replace function public.run_tenant_lapse_notices()
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r record; w public.tenant_lapse_windows; v_stage text; v_tz text; v_closes timestamptz; v_last_day text;
  v_renewed int := 0; v_opened int := 0; v_notices jsonb := '{}'::jsonb;
begin
  -- a. renewed: the window goes, so a later lapse starts a new one; a window left from an earlier lapse (the
  --    organisation renewed and lapsed again before this ran) goes too, and the new lapse gets its own window below
  with gone as (
    delete from public.tenant_lapse_windows lw
     where public.tenant_access_state(lw.tenant_id) = 'open'
        or lw.opened_at < public._tenant_expired_since(lw.tenant_id)
    returning 1)
  select count(*) into v_renewed from gone;

  -- b. newly expired: a window of 30 days, ending at midnight in the organisation's time zone
  for r in
    select t.id from public.tenants t
     where not coalesce(t.is_platform, false)
       and not exists (select 1 from public.tenant_lapse_windows lw where lw.tenant_id = t.id)
       -- expired, and not exempt (a subcontractor workspace keeps full access): read-only with no window yet
       and public.tenant_access_state(t.id) = 'read_only'
  loop
    insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at)
    values (r.id, public.tenant_trial_status(r.id) ->> 'lock_reason', now(),
            public._tenant_lapse_midnight_after(now() + public.tenant_lapse_window_period(), public.tenant_tz(r.id)))
    on conflict (tenant_id) do nothing;
    v_opened := v_opened + 1;
  end loop;

  -- c. the notice each window is due, one stage a run
  for w in select * from public.tenant_lapse_windows order by opened_at for update skip locked loop
    v_stage := case
      when w.notice_opened_at is null then 'opened'
      when w.notice_7d_at is null and now() >= w.closes_at - interval '7 days' then '7_days'
      when w.notice_7d_at is not null and w.notice_1d_at is null and now() >= w.closes_at - interval '1 day' then '1_day'
    end;
    continue when v_stage is null;
    v_tz := public.tenant_tz(w.tenant_id);
    v_closes := w.closes_at;
    -- A late notice (the job did not run on time) moves the close so that what it says holds.
    if v_stage = '7_days' and v_closes < now() + interval '7 days' - interval '2 hours' then
      v_closes := public._tenant_lapse_midnight_after(now() + interval '7 days', v_tz);
    elsif v_stage = '1_day' and v_closes < now() + interval '1 day' - interval '2 hours' then
      v_closes := public._tenant_lapse_midnight_after(now() + interval '1 day', v_tz);
    end if;
    v_last_day := to_char(((v_closes at time zone coalesce(v_tz, 'Australia/Sydney')) - interval '1 second')::date, 'FMDD Mon YYYY');
    perform public._tenant_lapse_notify(w.tenant_id, w.opened_at, v_stage, v_last_day);
    update public.tenant_lapse_windows
       set closes_at = v_closes,
           notice_opened_at = case when v_stage = 'opened' then now() else notice_opened_at end,
           notice_7d_at = case when v_stage = '7_days' then now() else notice_7d_at end,
           notice_1d_at = case when v_stage = '1_day' then now() else notice_1d_at end,
           updated_at = now()
     where tenant_id = w.tenant_id;
    v_notices := jsonb_set(v_notices, array[v_stage], to_jsonb(coalesce((v_notices ->> v_stage)::int, 0) + 1));
  end loop;

  return jsonb_build_object('renewed', v_renewed, 'opened', v_opened, 'notices', v_notices, 'run_at', now());
end $$;
revoke all on function public.run_tenant_lapse_notices() from public, anon, authenticated;
grant execute on function public.run_tenant_lapse_notices() to service_role;
comment on function public.run_tenant_lapse_notices() is
  'SEC6: opens, closes out and announces expired organisations'' read-only windows (hourly).';

-- ── 2. the purge ──────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.tenant_purge_setting (
  id          boolean primary key default true check (id),
  live        boolean not null default false,
  batch_size  integer not null default 1 check (batch_size between 1 and 50),
  updated_at  timestamptz not null default now()
);
comment on table public.tenant_purge_setting is
  'SEC6: while live is false (as shipped) the daily purge only dry-runs and records the counts in tenant_data_purges. The owner sets live = true (SQL editor) after reviewing them.';
insert into public.tenant_purge_setting (id) values (true) on conflict (id) do nothing;
alter table public.tenant_purge_setting enable row level security;
revoke all on public.tenant_purge_setting from public, anon, authenticated, service_role;
grant select on public.tenant_purge_setting to service_role;

-- One row per run that matters: the real purge of an organisation (status files_pending, then purged), and the latest
-- dry run or refusal of an organisation that has not been purged. Counts and table names only: no personal data.
create table if not exists public.tenant_data_purges (
  id                uuid primary key default gen_random_uuid(),
  purged_tenant_id  uuid not null,
  dry_run           boolean not null,
  status            text not null check (status in ('dry_run', 'refused', 'files_pending', 'purged')),
  lock_reason       text,
  window_opened_at  timestamptz,
  window_closed_at  timestamptz,
  rows_total        bigint not null default 0,
  row_counts        jsonb not null default '{}'::jsonb,
  links_cleared     jsonb not null default '{}'::jsonb,
  logins_detached   integer not null default 0,
  logins_deleted    integer not null default 0,
  logins_kept       integer not null default 0,
  files_total       integer not null default 0,
  files_deleted     integer not null default 0,
  refusal           text,
  created_at        timestamptz not null default now(),
  finished_at       timestamptz
);
comment on table public.tenant_data_purges is
  'SEC6: one audit row per purged organisation (counts per table, no personal data), and the latest dry run or refusal of each organisation still waiting. purged_tenant_id has no foreign key: the organisation is gone after a real purge.';
comment on column public.tenant_data_purges.row_counts is
  'Rows of the organisation per table (tables with a tenant_id column), and rows of other tables removed with the organisation''s row (table.column).';
comment on column public.tenant_data_purges.links_cleared is
  'Other rows whose link to the organisation (or to one of its rows) was cleared, per table.column.';
create unique index if not exists tenant_data_purges_one_real
  on public.tenant_data_purges (purged_tenant_id) where status in ('files_pending', 'purged');
create index if not exists tenant_data_purges_tenant on public.tenant_data_purges (purged_tenant_id, created_at desc);
alter table public.tenant_data_purges enable row level security;
revoke all on public.tenant_data_purges from public, anon, authenticated, service_role;
grant select on public.tenant_data_purges to service_role;

-- A real purge's stored files, until billing/purge-files has removed them through the Storage API.
create table if not exists public.tenant_purge_files (
  purge_id    uuid not null references public.tenant_data_purges(id) on delete cascade,
  bucket_id   text not null,
  name        text not null,
  attempts    integer not null default 0,
  last_error  text,
  primary key (bucket_id, name)
);
comment on table public.tenant_purge_files is
  'SEC6: stored files of purged organisations still to be removed through the Storage API (billing/purge-files). Rows go as their files go.';
create index if not exists tenant_purge_files_purge on public.tenant_purge_files (purge_id);
alter table public.tenant_purge_files enable row level security;
revoke all on public.tenant_purge_files from public, anon, authenticated, service_role;

-- Logins after a purge (owner decision, 26 Dec 2026: "delete logins after purge"). A purged organisation's logins
-- are deleted unless they are protected or still have access somewhere else; a login still linked elsewhere only
-- leaves this organisation.
--   protected: a platform admin or an auditor (never deleted);
--   other access: an organisation (profiles.tenant_id), an active worker record, an active membership of a business
--   entity (a subcontractor space or a plan-manager firm), an active family portal login, a participant portal link,
--   or an active auditor assignment.
-- Checked after the organisation's own rows are gone, so only other organisations' rows count. MPW1 (one worker,
-- several providers) extends _login_has_other_access with its tenant_memberships.
create or replace function public._login_is_protected(_uid uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role in ('platform_admin'::app_role, 'auditor'::app_role))
      or exists (select 1 from public.auditor_accounts aa where aa.user_id = _uid);
$$;
revoke all on function public._login_is_protected(uuid) from public, anon, authenticated, service_role;

create or replace function public._login_has_other_access(_uid uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.profiles p where p.id = _uid and p.tenant_id is not null)
      or exists (select 1 from public.employees e where e.user_id = _uid and e.deleted_at is null)
      or exists (select 1 from public.business_entity_members m where m.user_id = _uid and m.active)
      or exists (select 1 from public.family_portal_users f where f.user_id = _uid and coalesce(f.is_active, true) and f.revoked_at is null)
      or exists (select 1 from public.clients c where c.user_id = _uid)
      or exists (select 1 from public.auditor_assignments a where a.auditor_user_id = _uid and a.status = 'active')
      or (to_regclass('ndis.provider_users') is not null
          and exists (select 1 from ndis.provider_users pu where pu.user_id = _uid));
$$;
revoke all on function public._login_has_other_access(uuid) from public, anon, authenticated, service_role;
-- Whether any row still names the login, other than its own rows and its remaining roles. Its own rows are the
-- tables keyed by the login: a table whose single-column primary key is a foreign key to auth.users, or to another
-- such table (its profile, its MFA settings). Deleting the login deletes those, and with them goes every row that
-- names them, so a row names the login through a foreign key to auth.users or to one of its own tables (SEC6D: an
-- enrolment or a print job names the profile, not auth.users). An own table's other keys count too (a profile naming
-- another login's profile), except on the login's own row; a key of several columns keeps every login.
-- Most of those keys clear or delete the row when the login goes (created_by, reviewed_by, a coordinator's
-- assignments, an enrolment): deleting the login would change other organisations' records, so such a login is kept.
create or replace function public._login_still_named(_uid uuid)
returns boolean
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r record; v_has boolean; v_own oid[]; v_sql text;
begin
  with recursive own(rel) as (
    select 'auth.users'::regclass::oid
    union
    -- a table whose primary key is a foreign key to an own table's primary key: its key is the login's id too
    select con.conrelid from pg_constraint con
      join own o on o.rel = con.confrelid
      join pg_index i on i.indrelid = con.conrelid and i.indisprimary and i.indnatts = 1 and i.indkey[0] = con.conkey[1]
      join pg_index pi on pi.indrelid = con.confrelid and pi.indisprimary and pi.indnatts = 1 and pi.indkey[0] = con.confkey[1]
     where con.contype = 'f' and array_length(con.conkey, 1) = 1
  )
  select array_agg(rel) into v_own from own;
  -- a key of several columns to one of them is not checked row by row: the login is kept (fails closed)
  if exists (select 1 from pg_constraint con join pg_class c on c.oid = con.conrelid
              where con.contype = 'f' and array_length(con.conkey, 1) > 1 and con.confrelid = any (v_own)
                and c.relnamespace not in ('auth'::regnamespace, 'storage'::regnamespace)) then
    return true;
  end if;
  for r in
    select con.conrelid, a.attname, con.confrelid, ra.attname as refcol, pka.attname as pkcol, spk.attname as selfpk
      from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
      join pg_attribute ra on ra.attrelid = con.confrelid and ra.attnum = con.confkey[1]
      join pg_class c on c.oid = con.conrelid
      join pg_index pi on pi.indrelid = con.confrelid and pi.indisprimary and pi.indnatts = 1
      join pg_attribute pka on pka.attrelid = con.confrelid and pka.attnum = pi.indkey[0]
      -- for a key from an own table (a profile naming another profile), that table's primary key: its own row is
      -- the login's, not a reference
      left join pg_index si on con.conrelid = any (v_own) and si.indrelid = con.conrelid and si.indisprimary and si.indnatts = 1
      left join pg_attribute spk on spk.attrelid = con.conrelid and spk.attnum = si.indkey[0]
     where con.contype = 'f' and array_length(con.conkey, 1) = 1 and con.confrelid = any (v_own)
       and c.relnamespace not in ('auth'::regnamespace, 'storage'::regnamespace)
       and con.conrelid <> 'public.user_roles'::regclass
       -- the key that makes a table one of the login's own (its primary key) is not a reference
       and not (con.conrelid = any (v_own) and si.indkey[0] = con.conkey[1])
  loop
    if r.refcol = r.pkcol then
      v_sql := format('select exists (select 1 from %s x where x.%I = $1', r.conrelid::regclass, r.attname);
    else
      -- a key to another of the own table's columns: match that column's value for the login's row
      v_sql := format('select exists (select 1 from %s x join %s y on x.%I = y.%I where y.%I = $1',
                      r.conrelid::regclass, r.confrelid::regclass, r.attname, r.refcol, r.pkcol);
    end if;
    if r.selfpk is not null then v_sql := v_sql || format(' and x.%I <> $1', r.selfpk); end if;
    execute v_sql || ')' into v_has using _uid;
    if v_has then return true; end if;
  end loop;
  return false;
end $$;
revoke all on function public._login_still_named(uuid) from public, anon, authenticated, service_role;

comment on function public._login_has_other_access(uuid) is
  'SEC6: true while a login still has access other than the organisation being purged (checked after its rows are gone). MPW1 adds tenant_memberships here.';

-- Why an organisation may not be purged now, or null.
create or replace function public._tenant_purge_refusal(_tenant_id uuid)
returns text
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare t public.tenants; w public.tenant_lapse_windows; v_state text;
begin
  select * into t from public.tenants where id = _tenant_id;
  if t.id is null then return 'no_such_organisation'; end if;
  if coalesce(t.is_platform, false) then return 'platform_organisation'; end if;
  v_state := public.tenant_access_state(_tenant_id);
  if v_state <> 'closed' then return 'not_closed: the organisation is ' || v_state; end if;
  select * into w from public.tenant_lapse_windows where tenant_id = _tenant_id;
  if w.notice_opened_at is null or w.notice_7d_at is null or w.notice_1d_at is null then
    return 'notices_incomplete: not every notice of this window has gone out';
  end if;
  if not exists (select 1 from public.tenant_lapse_notices n
                  where n.tenant_id = _tenant_id and n.window_opened_at = w.opened_at and n.stage = '1_day'
                    and n.recipient_user_id is not null and n.status in ('sent', 'queued')) then
    return 'no_administrator_told: no company admin received the last notice';
  end if;
  -- an in-app notice reaches an admin only if they sign in: the last notice must also have been emailed to one
  if not exists (select 1 from public.tenant_lapse_notices n
                  where n.tenant_id = _tenant_id and n.window_opened_at = w.opened_at and n.stage = '1_day'
                    and n.channel = 'email' and n.recipient_user_id is not null and n.status = 'queued') then
    return 'no_administrator_emailed: no company admin was emailed the last notice';
  end if;
  -- Stripe would keep collecting for an organisation that no longer exists: its subscription must have ended there
  if exists (select 1 from public.subscriptions sb
              where sb.tenant_id = _tenant_id and sb.is_platform_billing and sb.stripe_subscription_id is not null
                and coalesce(sb.status, '') in ('active', 'trialing', 'past_due', 'unpaid', 'incomplete')) then
    return 'stripe_subscription_open: cancel the organisation''s Stripe subscription first';
  end if;
  if exists (select 1 from public.legal_holds lh where lh.tenant_id = _tenant_id and lh.released_at is null) then
    return 'legal_hold: a legal hold is active for this organisation';
  end if;
  return null;
end $$;
revoke all on function public._tenant_purge_refusal(uuid) from public, anon, authenticated, service_role;

-- Deletes everything the organisation holds; the caller decides whether it stays (purge_lapsed_tenant).
create or replace function public._tenant_purge_apply(_tenant_id uuid, _purge_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r record; v_n bigint; v_has boolean;
  v_tenant_tables oid[] := '{}';   -- every public table with a tenant_id column
  v_rows_in oid[] := '{}';         -- the ones holding this organisation's rows
  v_counts jsonb := '{}'::jsonb; v_links jsonb := '{}'::jsonb; v_total bigint := 0;
  v_seed oid[]; v_touched oid[]; v_trigs jsonb := '[]'::jsonb; t jsonb;
  v_order oid[]; v_left oid[]; v_next oid[]; v_tbl oid; v_pass int := 0; v_progress boolean;
  v_err_tbl text; v_err_con text; v_users uuid[]; v_logins int := 0; v_files int := 0;
  v_candidates uuid[]; v_uid uuid; v_logins_deleted int := 0; v_logins_kept int := 0;
begin
  perform set_config('lock_timeout', '5s', true);
  -- deferred checks queued earlier in the transaction fire now: a table with pending trigger events cannot have its
  -- triggers switched off (step 4)
  set constraints all immediate;

  -- 1. where the organisation's rows are, and how many
  for r in
    select c.oid from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
     order by c.relname
  loop
    v_tenant_tables := v_tenant_tables || r.oid;
    continue when r.oid = 'public.profiles'::regclass;   -- logins are kept (step 6), counted as logins_detached
    execute format('select count(*) from %s where tenant_id = $1', r.oid::regclass) into v_n using _tenant_id;
    if v_n > 0 then
      v_rows_in := v_rows_in || r.oid;
      v_counts := v_counts || jsonb_build_object(public._tenant_purge_qualname(r.oid), v_n);
      v_total := v_total + v_n;
    end if;
  end loop;
  -- rows of other tables that go with the organisation's own row (an organisation group it owns)
  for r in
    select con.conrelid, a.attname from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
     where con.contype = 'f' and con.confrelid = 'public.tenants'::regclass and a.attname <> 'tenant_id'
       and con.confdeltype = 'c'
  loop
    execute format('select count(*) from %s where %I = $1', r.conrelid::regclass, r.attname) into v_n using _tenant_id;
    if v_n > 0 then
      v_counts := v_counts || jsonb_build_object(public._tenant_purge_qualname(r.conrelid) || '.' || r.attname, v_n);
      v_total := v_total + v_n;
    end if;
  end loop;

  -- rows of tables with no tenant_id that go with the organisation's rows (an invoice's lines, an order's items),
  -- each row counted once however many of its foreign keys lead to the organisation's rows
  for r in
    select con.conrelid,
           string_agg(public._tenant_purge_qualname(con.confrelid), ', ' order by public._tenant_purge_qualname(con.confrelid)) as parents,
           string_agg(format('exists (select 1 from %s p where p.%I = c.%I and p.tenant_id = $1)',
                             con.confrelid::regclass, pa.attname, ca.attname), ' or ') as cond
      from pg_constraint con
      join pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = con.conkey[1]
      join pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[1]
      join pg_class cc on cc.oid = con.conrelid
     where con.contype = 'f' and array_length(con.conkey, 1) = 1 and con.confdeltype = 'c'
       and con.confrelid = any (v_rows_in) and cc.relnamespace = 'public'::regnamespace
       and not exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped)
     group by con.conrelid
  loop
    execute format('select count(*) from %s c where %s', r.conrelid::regclass, r.cond) into v_n using _tenant_id;
    if v_n > 0 then
      v_counts := v_counts || jsonb_build_object(public._tenant_purge_qualname(r.conrelid) || ' (with ' || r.parents || ')', v_n);
      v_total := v_total + v_n;
    end if;
  end loop;

  -- links to the organisation's own row from other rows, other than tenant_id: cleared (set null) by the database, or
  -- by step 7 for a plain foreign key, which needs the column to allow null
  for r in
    select con.conrelid, a.attname, a.attnotnull, con.confdeltype from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
     where con.contype = 'f' and con.confrelid = 'public.tenants'::regclass and a.attname <> 'tenant_id'
       and con.confdeltype <> 'c'
  loop
    execute format('select count(*) from %s where %I = $1', r.conrelid::regclass, r.attname) into v_n using _tenant_id;
    continue when v_n = 0;
    if r.confdeltype in ('a', 'r') and r.attnotnull then
      raise exception using errcode = 'P0001', message = format(
        'linked_record: %s rows of %s name this organisation in %s, which cannot be cleared; a person decides what happens to them',
        v_n, public._tenant_purge_qualname(r.conrelid), r.attname);
    end if;
    v_links := v_links || jsonb_build_object(public._tenant_purge_qualname(r.conrelid) || '.' || r.attname, v_n);
  end loop;

  -- rows of other organisations under a row that goes with the organisation's own row (members of an organisation
  -- group it owns): refused like any other organisation's rows
  for r in
    select con0.conrelid as t0, a0.attname as c0, con1.conrelid as t1, ca1.attname as fk1, pa1.attname as pk1, con1.confdeltype
      from pg_constraint con0
      join pg_attribute a0 on a0.attrelid = con0.conrelid and a0.attnum = con0.conkey[1]
      join pg_constraint con1 on con1.confrelid = con0.conrelid and con1.contype = 'f' and array_length(con1.conkey, 1) = 1
      join pg_attribute ca1 on ca1.attrelid = con1.conrelid and ca1.attnum = con1.conkey[1]
      join pg_attribute pa1 on pa1.attrelid = con1.confrelid and pa1.attnum = con1.confkey[1]
     where con0.contype = 'f' and con0.confrelid = 'public.tenants'::regclass and a0.attname <> 'tenant_id'
       and con0.confdeltype = 'c'
       and exists (select 1 from pg_attribute x where x.attrelid = con1.conrelid and x.attname = 'tenant_id' and not x.attisdropped)
  loop
    execute format('select count(*) from %s c join %s p on p.%I = c.%I where p.%I = $1 and c.tenant_id is distinct from $1',
                   r.t1::regclass, r.t0::regclass, r.pk1, r.fk1, r.c0) into v_n using _tenant_id;
    continue when v_n = 0;
    if r.confdeltype in ('n', 'd') then
      v_links := v_links || jsonb_build_object(public._tenant_purge_qualname(r.t1) || '.' || r.fk1, v_n);
    else
      raise exception using errcode = 'P0001', message = format(
        'cross_tenant_link: %s rows of other organisations in %s.%s belong to this organisation''s %s; a purge would %s them',
        v_n, public._tenant_purge_qualname(r.t1), r.fk1, public._tenant_purge_qualname(r.t0),
        case r.confdeltype when 'c' then 'delete' else 'be blocked by' end);
    end if;
  end loop;

  -- 2. rows of other organisations (or of the platform, outside public) pointing at this organisation's rows: a
  --    cascade would delete them and a plain foreign key would block, so either refuses; a cleared link is counted.
  for r in
    select con.conname, con.conrelid, con.confrelid, ca.attname as fkcol, pa.attname as pkcol, con.confdeltype,
           exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped) as child_has_tenant
      from pg_constraint con
      join pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = con.conkey[1]
      join pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[1]
      join pg_class cc on cc.oid = con.conrelid
     where con.contype = 'f' and array_length(con.conkey, 1) = 1
       and con.confrelid = any (v_rows_in)
       and (exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped)
            or cc.relnamespace <> 'public'::regnamespace)
  loop
    if r.child_has_tenant then
      execute format('select count(*) from %s c join %s p on p.%I = c.%I where p.tenant_id = $1 and c.tenant_id is distinct from $1',
                     r.conrelid::regclass, r.confrelid::regclass, r.pkcol, r.fkcol) into v_n using _tenant_id;
    else
      execute format('select count(*) from %s c join %s p on p.%I = c.%I where p.tenant_id = $1',
                     r.conrelid::regclass, r.confrelid::regclass, r.pkcol, r.fkcol) into v_n using _tenant_id;
    end if;
    continue when v_n = 0;
    if r.confdeltype in ('n', 'd') then
      v_links := v_links || jsonb_build_object(public._tenant_purge_qualname(r.conrelid) || '.' || r.fkcol, v_n);
    else
      raise exception using errcode = 'P0001', message = format(
        'cross_tenant_link: %s rows of other organisations in %s.%s point at this organisation''s %s; a purge would %s them',
        v_n, public._tenant_purge_qualname(r.conrelid), r.fkcol, public._tenant_purge_qualname(r.confrelid),
        case r.confdeltype when 'c' then 'delete' else 'be blocked by' end);
    end if;
  end loop;

  -- 2b. rows with no tenant_id that a cascade from this organisation's rows would delete, but that also point,
  --     through another foreign key, at a row of another organisation (another organisation's order line naming
  --     this organisation's product): refused as well. Whose row it is cannot be told, so a person decides.
  for r in
    select con.conrelid, ca.attname as fkcol, con.confrelid, pa.attname as pkcol,
           con2.confrelid as other_parent, ca2.attname as fk2col, pa2.attname as pk2col
      from pg_constraint con
      join pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = con.conkey[1]
      join pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[1]
      join pg_class cc on cc.oid = con.conrelid
      join pg_constraint con2 on con2.conrelid = con.conrelid and con2.contype = 'f' and con2.oid <> con.oid
                              and array_length(con2.conkey, 1) = 1
      join pg_attribute ca2 on ca2.attrelid = con2.conrelid and ca2.attnum = con2.conkey[1]
      join pg_attribute pa2 on pa2.attrelid = con2.confrelid and pa2.attnum = con2.confkey[1]
     where con.contype = 'f' and array_length(con.conkey, 1) = 1 and con.confdeltype = 'c'
       and con.confrelid = any (v_rows_in) and cc.relnamespace = 'public'::regnamespace
       and not exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped)
       and exists (select 1 from pg_attribute x where x.attrelid = con2.confrelid and x.attname = 'tenant_id' and not x.attisdropped)
  loop
    execute format('select count(*) from %s c join %s p on p.%I = c.%I join %s q on q.%I = c.%I where p.tenant_id = $1 and q.tenant_id is distinct from $1',
                   r.conrelid::regclass, r.confrelid::regclass, r.pkcol, r.fkcol, r.other_parent::regclass, r.pk2col, r.fk2col)
      into v_n using _tenant_id;
    if v_n > 0 then
      raise exception using errcode = 'P0001', message = format(
        'cross_tenant_link: %s rows of %s that also point at other organisations'' rows (%s.%s) cascade from this organisation''s %s; a purge would delete them',
        v_n, public._tenant_purge_qualname(r.conrelid), public._tenant_purge_qualname(r.other_parent), r.pk2col,
        public._tenant_purge_qualname(r.confrelid));
    end if;
  end loop;

  -- 3. the tables this touches: the organisation's, logins and roles, the rows that link to the organisation's row
  --    with a column other than tenant_id, and every table whose rows go or change with those (cascades). Tables
  --    reached only through the organisation's own row hold none of its rows by the time that row goes.
  --    profiles are only updated and user_roles rows of these logins deleted (nothing cascades from either), so they
  --    are added without the tables that refer to them.
  v_seed := v_rows_in
            || coalesce((select array_agg(distinct con.conrelid) from pg_constraint con
                           join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
                          where con.contype = 'f' and con.confrelid = 'public.tenants'::regclass and a.attname <> 'tenant_id'), '{}');
  with recursive s(oid) as (
    select unnest(v_seed)
    union
    select con.conrelid from pg_constraint con join s on con.confrelid = s.oid
     where con.contype = 'f' and con.confdeltype in ('c', 'n', 'd')
  ) select array_agg(oid) || array['public.tenants'::regclass::oid, 'public.profiles'::regclass::oid, 'public.user_roles'::regclass::oid]
      into v_touched from s;

  -- 4. their user triggers off for this transaction (each restored exactly in step 8)
  for r in
    select g.tgrelid, g.tgname, g.tgenabled from pg_trigger g
     where g.tgrelid = any (v_touched) and not g.tgisinternal and g.tgenabled in ('O', 'A')
     order by g.tgrelid, g.tgname
  loop
    execute format('alter table %s disable trigger %I', r.tgrelid::regclass, r.tgname);
    v_trigs := v_trigs || jsonb_build_array(jsonb_build_object('rel', r.tgrelid::bigint, 'name', r.tgname, 'enabled', r.tgenabled));
  end loop;

  -- 5. the organisation's stored files, listed before the rows that name them go
  insert into public.tenant_purge_files (purge_id, bucket_id, name)
  select _purge_id, f.bucket_id, f.name from public._tenant_storage_objects(_tenant_id) f
  on conflict do nothing;
  get diagnostics v_files = row_count;

  -- 6. the organisation's logins: those whose profile is in it, its workers', its portal logins and its firms'
  --    members. They leave the organisation now (profile cleared, its staff roles removed);
  --    step 7b deletes the ones left with no other access.
  select coalesce(array_agg(distinct x.uid), '{}') into v_candidates from (
    select p.id as uid from public.profiles p where p.tenant_id = _tenant_id
    union select e.user_id from public.employees e where e.tenant_id = _tenant_id
    union select f.user_id from public.family_portal_users f where f.tenant_id = _tenant_id
    union select c.user_id from public.clients c where c.tenant_id = _tenant_id
    union select m.user_id from public.business_entity_members m join public.business_entities be on be.id = m.entity_id
           where be.tenant_id = _tenant_id) x
   where x.uid is not null;
  with u as (update public.profiles set tenant_id = null where tenant_id = _tenant_id returning id)
  select coalesce(array_agg(id), '{}') into v_users from u;
  v_logins := cardinality(v_users);
  -- the organisation's staff roles go; platform, auditor and portal roles (family, client, partner, provider) stay
  delete from public.user_roles where user_id = any (v_users)
     and role in ('company_admin'::app_role, 'manager'::app_role, 'employee'::app_role, 'viewer'::app_role);

  -- 7. the rows: children before the parents they would block, retried until none is left
  with recursive edges as (
    select con.conrelid as child, con.confrelid as parent from pg_constraint con
     where con.contype = 'f' and con.confdeltype in ('a', 'r') and con.conrelid <> con.confrelid
  ), d(tbl, depth) as (
    select x, 0 from unnest(v_rows_in) x
    union
    select e.parent, d.depth + 1 from d join edges e on e.child = d.tbl where d.depth < 30
  )
  select coalesce(array_agg(tbl order by mx, tbl::regclass::text), '{}') into v_order
    from (select tbl, max(depth) as mx from d where tbl = any (v_rows_in) and tbl <> 'public.profiles'::regclass group by tbl) x;
  v_left := v_order;
  loop
    v_pass := v_pass + 1;
    v_next := '{}';
    v_progress := false;
    foreach v_tbl in array v_left loop
      begin
        execute format('delete from %s where tenant_id = $1', v_tbl::regclass) using _tenant_id;
        v_progress := true;
      exception when foreign_key_violation then
        get stacked diagnostics v_err_tbl = table_name, v_err_con = constraint_name;
        v_next := v_next || v_tbl;
      end;
    end loop;
    exit when cardinality(v_next) = 0;
    if not v_progress or v_pass >= 20 then
      raise exception using errcode = 'P0001', message = format(
        'purge_blocked: rows of %s are still referenced (%s on %s)',
        (select string_agg(public._tenant_purge_qualname(x), ', ') from unnest(v_next) x), v_err_con, v_err_tbl);
    end if;
    v_left := v_next;
  end loop;

  -- links to the organisation itself from other rows (a business entity's own workspace, a referral, an umbrella
  -- registration, a transition's workspace): cleared, so the organisation's row can go
  for r in
    select con.conrelid, a.attname, a.attnotnull from pg_constraint con
      join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
     where con.contype = 'f' and con.confrelid = 'public.tenants'::regclass and a.attname <> 'tenant_id'
       and con.confdeltype in ('a', 'r')
  loop
    execute format('update %s set %I = null where %I = $1', r.conrelid::regclass, r.attname, r.attname) using _tenant_id;
  end loop;
  delete from public.tenants where id = _tenant_id;

  -- nothing of it is left
  foreach v_tbl in array v_tenant_tables loop
    execute format('select exists (select 1 from %s where tenant_id = $1)', v_tbl::regclass) into v_has using _tenant_id;
    if v_has then
      raise exception using errcode = 'P0001', message = format('purge_incomplete: %s still holds rows of the organisation', public._tenant_purge_qualname(v_tbl));
    end if;
  end loop;

  -- 7b. the logins left with no access anywhere else are deleted (their profile and roles go with them); a
  --     protected login, one still linked elsewhere, or one another organisation's records still name, stays
  foreach v_uid in array v_candidates loop
    if public._login_is_protected(v_uid) or public._login_has_other_access(v_uid) or public._login_still_named(v_uid) then
      v_logins_kept := v_logins_kept + 1;
      continue;
    end if;
    begin
      delete from auth.users where id = v_uid;
      get diagnostics v_n = row_count;
      v_logins_deleted := v_logins_deleted + v_n;
    exception when foreign_key_violation then
      v_logins_kept := v_logins_kept + 1;
    end;
  end loop;

  -- 8. every trigger back as it was
  for t in select * from jsonb_array_elements(v_trigs) loop
    execute format('alter table %s %s trigger %I', (t ->> 'rel')::oid::regclass,
                   case t ->> 'enabled' when 'A' then 'enable always' else 'enable' end, t ->> 'name');
  end loop;
  if exists (select 1 from jsonb_array_elements(v_trigs) x(e)
               join pg_trigger g on g.tgrelid = (x.e ->> 'rel')::oid and g.tgname = x.e ->> 'name'
              where g.tgenabled::text is distinct from x.e ->> 'enabled') then
    raise exception using errcode = 'P0001', message = 'purge_incomplete: a trigger was not restored';
  end if;

  return jsonb_build_object('rows_total', v_total, 'row_counts', v_counts, 'links_cleared', v_links,
                            'logins_detached', v_logins, 'logins_deleted', v_logins_deleted, 'logins_kept', v_logins_kept,
                            'files_total', v_files, 'triggers_paused', jsonb_array_length(v_trigs));
end $$;
revoke all on function public._tenant_purge_apply(uuid, uuid) from public, anon, authenticated, service_role;

-- The latest dry run or refusal replaces the one before it; a real purge's row stays.
create or replace function public._tenant_purge_record(_tenant_id uuid, _dry_run boolean, _status text,
                                                       _opened timestamptz, _closed timestamptz, _lock_reason text,
                                                       _res jsonb, _refusal text)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_id uuid;
begin
  delete from public.tenant_data_purges where purged_tenant_id = _tenant_id and status in ('dry_run', 'refused');
  insert into public.tenant_data_purges (purged_tenant_id, dry_run, status, lock_reason, window_opened_at, window_closed_at,
                                         rows_total, row_counts, links_cleared, logins_detached, logins_deleted, logins_kept,
                                         files_total, refusal, finished_at)
  values (_tenant_id, _dry_run, _status, _lock_reason, _opened, _closed,
          coalesce((_res ->> 'rows_total')::bigint, 0), coalesce(_res -> 'row_counts', '{}'::jsonb),
          coalesce(_res -> 'links_cleared', '{}'::jsonb), coalesce((_res ->> 'logins_detached')::int, 0),
          coalesce((_res ->> 'logins_deleted')::int, 0), coalesce((_res ->> 'logins_kept')::int, 0),
          coalesce((_res ->> 'files_total')::int, 0), _refusal, now())
  returning id into v_id;
  return coalesce(_res, '{}'::jsonb) || jsonb_build_object('report_id', v_id, 'tenant_id', _tenant_id, 'dry_run', _dry_run,
                                                           'status', _status, 'refusal', _refusal);
end $$;
revoke all on function public._tenant_purge_record(uuid, boolean, text, timestamptz, timestamptz, text, jsonb, text) from public, anon, authenticated, service_role;

create or replace function public.purge_lapsed_tenant(_tenant_id uuid, _dry_run boolean default true)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  w public.tenant_lapse_windows; v_refusal text; v_live boolean; v_res jsonb; v_purge uuid := gen_random_uuid();
  v_code text; v_tbl text; v_con text; v_msg text; v_status text;
begin
  if _tenant_id is null then raise exception 'purge_lapsed_tenant: no organisation given' using errcode = '22004'; end if;
  if not pg_try_advisory_xact_lock(hashtext('public.purge_lapsed_tenant')) then
    raise exception 'purge_busy: another purge is running' using errcode = '55P03';
  end if;
  select s.live into v_live from public.tenant_purge_setting s where s.id;
  -- The organisation's row and its subscription rows stay locked to the end, so a renewal, a payment or a new legal
  -- hold (whose foreign key needs the organisation's row) waits until the purge has decided, and is not lost in it.
  perform 1 from public.tenants where id = _tenant_id for update;
  perform 1 from public.subscriptions where tenant_id = _tenant_id for update;
  select * into w from public.tenant_lapse_windows where tenant_id = _tenant_id;
  v_refusal := public._tenant_purge_refusal(_tenant_id);
  if v_refusal is null and not coalesce(_dry_run, true) and not coalesce(v_live, false) then
    v_refusal := 'purge_not_live: tenant_purge_setting.live is off, so only dry runs run';
  end if;
  if v_refusal is not null then
    return public._tenant_purge_record(_tenant_id, coalesce(_dry_run, true), 'refused', w.opened_at, w.closes_at,
                                       w.lock_reason, null, v_refusal);
  end if;

  begin
    insert into public.tenant_data_purges (id, purged_tenant_id, dry_run, status, lock_reason, window_opened_at, window_closed_at)
    values (v_purge, _tenant_id, coalesce(_dry_run, true), 'files_pending', w.lock_reason, w.opened_at, w.closes_at);
    v_res := public._tenant_purge_apply(_tenant_id, v_purge);
    if coalesce(_dry_run, true) then
      raise exception 'dry run: undo everything' using errcode = 'PCDRY';
    end if;
  exception
    when sqlstate 'PCDRY' then
      null;   -- every change above is undone; v_res keeps the counts
    when others then
      get stacked diagnostics v_code = returned_sqlstate, v_tbl = table_name, v_con = constraint_name, v_msg = message_text;
      -- Our own refusals carry table names and counts only; any other error is recorded by its code and the table or
      -- constraint it names, never its message (which can hold row values).
      v_refusal := case
        when v_code = 'P0001' and v_msg ~ '^(cross_tenant_link|linked_record|purge_blocked|purge_incomplete):' then left(v_msg, 500)
        else format('error %s%s%s', v_code, coalesce(' on ' || nullif(v_tbl, ''), ''), coalesce(' (' || nullif(v_con, '') || ')', ''))
      end;
      return public._tenant_purge_record(_tenant_id, coalesce(_dry_run, true), 'refused', w.opened_at, w.closes_at,
                                         w.lock_reason, null, v_refusal);
  end;

  if coalesce(_dry_run, true) then
    return public._tenant_purge_record(_tenant_id, true, 'dry_run', w.opened_at, w.closes_at, w.lock_reason, v_res, null);
  end if;
  v_status := case when coalesce((v_res ->> 'files_total')::int, 0) > 0 then 'files_pending' else 'purged' end;
  delete from public.tenant_data_purges where purged_tenant_id = _tenant_id and status in ('dry_run', 'refused');
  update public.tenant_data_purges
     set status = v_status, rows_total = coalesce((v_res ->> 'rows_total')::bigint, 0),
         row_counts = coalesce(v_res -> 'row_counts', '{}'::jsonb), links_cleared = coalesce(v_res -> 'links_cleared', '{}'::jsonb),
         logins_detached = coalesce((v_res ->> 'logins_detached')::int, 0), logins_deleted = coalesce((v_res ->> 'logins_deleted')::int, 0),
         logins_kept = coalesce((v_res ->> 'logins_kept')::int, 0), files_total = coalesce((v_res ->> 'files_total')::int, 0),
         finished_at = case when v_status = 'purged' then now() end
   where id = v_purge;
  return v_res || jsonb_build_object('report_id', v_purge, 'tenant_id', _tenant_id, 'dry_run', false, 'status', v_status);
end $$;
revoke all on function public.purge_lapsed_tenant(uuid, boolean) from public, anon, authenticated;
grant execute on function public.purge_lapsed_tenant(uuid, boolean) to service_role;
comment on function public.purge_lapsed_tenant(uuid, boolean) is
  'SEC6: deletes a closed organisation''s data (dry run by default: does it all and undoes it). A real run needs tenant_purge_setting.live. Records one row in tenant_data_purges.';

create or replace function public.run_tenant_purges(p_limit integer default null)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare s public.tenant_purge_setting; v_tenant uuid; v_due uuid[]; v_res jsonb; v_done jsonb := '[]'::jsonb; v_pending int; v_url text;
begin
  select * into s from public.tenant_purge_setting where id;
  -- Each run takes the organisations whose last attempt is oldest (never tried first), so one that is refused every
  -- time cannot hold the others back. While live is off, a closed window gets one dry run. A refusal is tried again a
  -- week later, or at the next run if it was a lock or deadlock timeout (55P03, 40P01, 40001) or a cancelled statement
  -- (57014).
  -- The organisations are picked first: a purge switches the window table's triggers off, which a query still open
  -- on that table would forbid.
  select coalesce(array_agg(x.tenant_id order by x.ord), '{}') into v_due from (
    select w.tenant_id, row_number() over (order by last.created_at nulls first, w.closes_at) as ord
      from public.tenant_lapse_windows w
      left join lateral (select p.status, p.refusal, p.created_at from public.tenant_data_purges p
                          where p.purged_tenant_id = w.tenant_id order by p.created_at desc limit 1) last on true
     where w.closes_at <= now()
       and public.tenant_access_state(w.tenant_id) = 'closed'
       and (last.created_at is null
            or last.created_at < w.closes_at
            or (last.status = 'refused'
                and (last.created_at < now() - interval '7 days'
                     or last.refusal ~ '^error (55P03|40P01|40001|57014)'))
            or (coalesce(s.live, false) and last.status = 'dry_run'))
     order by last.created_at nulls first, w.closes_at
     limit greatest(1, coalesce(p_limit, s.batch_size, 1))) x;
  foreach v_tenant in array v_due loop
    begin
      v_res := public.purge_lapsed_tenant(v_tenant, not coalesce(s.live, false));
    exception when others then
      v_res := jsonb_build_object('status', 'error', 'code', sqlstate);
    end;
    v_done := v_done || jsonb_build_array(jsonb_build_object('tenant_id', v_tenant, 'status', v_res ->> 'status'));
  end loop;

  -- Files of real purges go through the Storage API: billing/purge-files claims and removes them.
  select count(*) into v_pending from public.tenant_purge_files where attempts < 5;
  if v_pending > 0 and exists (select 1 from pg_namespace where nspname = 'net') then
    begin
      select decrypted_secret into v_url from vault.decrypted_secrets where name = 'supabase_url' limit 1;
      if v_url is null then
        raise warning '[run_tenant_purges] no supabase_url in the vault: % files wait in tenant_purge_files', v_pending;
      else
        perform net.http_post(
          url := v_url || '/functions/v1/billing/purge-files',
          headers := jsonb_build_object('Content-Type', 'application/json',
                                        'Authorization', 'Bearer ' || coalesce(public._internal_service_jwt(), '')),
          body := jsonb_build_object('source', 'cron', 'pending', v_pending),
          timeout_milliseconds := 120000);
      end if;
    exception when others then
      raise warning '[run_tenant_purges] could not call billing/purge-files: %', sqlerrm;
    end;
  end if;
  return jsonb_build_object('live', coalesce(s.live, false), 'organisations', v_done, 'files_pending', v_pending, 'run_at', now());
end $$;
revoke all on function public.run_tenant_purges(integer) from public, anon, authenticated;
grant execute on function public.run_tenant_purges(integer) to service_role;
comment on function public.run_tenant_purges(integer) is
  'SEC6: daily. Dry-runs (once per closed window) or, with tenant_purge_setting.live, purges closed organisations, then hands their files to billing/purge-files.';

-- The edge route's side: claim files to remove, then record what the Storage API removed.
create or replace function public.tenant_purge_pending_files(_limit integer default 200)
returns table (purge_id uuid, bucket_id text, name text, attempts integer)
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  return query
  update public.tenant_purge_files f
     set attempts = f.attempts + 1
   where (f.bucket_id, f.name) in (
           select f2.bucket_id, f2.name from public.tenant_purge_files f2
            where f2.attempts < 5
            order by f2.bucket_id, f2.name
            limit greatest(1, least(coalesce(_limit, 200), 1000))
            for update skip locked)
  returning f.purge_id, f.bucket_id, f.name, f.attempts;
end $$;
revoke all on function public.tenant_purge_pending_files(integer) from public, anon, authenticated;
grant execute on function public.tenant_purge_pending_files(integer) to service_role;

create or replace function public.record_tenant_purge_files(_bucket_id text, _names text[], _removed boolean,
                                                            _error text default null)
returns integer
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_n int := 0;
begin
  if coalesce(_removed, false) then
    with gone as (
      delete from public.tenant_purge_files f where f.bucket_id = _bucket_id and f.name = any (_names) returning f.purge_id
    ), per as (select g.purge_id, count(*) as n from gone g group by g.purge_id)
    update public.tenant_data_purges p set files_deleted = p.files_deleted + per.n from per where p.id = per.purge_id;
    get diagnostics v_n = row_count;
    update public.tenant_data_purges p
       set status = 'purged', finished_at = now()
     where p.status = 'files_pending'
       and not exists (select 1 from public.tenant_purge_files f where f.purge_id = p.id);
  else
    update public.tenant_purge_files set last_error = left(coalesce(_error, 'storage error'), 300)
     where bucket_id = _bucket_id and name = any (_names);
  end if;
  return v_n;
end $$;
revoke all on function public.record_tenant_purge_files(text, text[], boolean, text) from public, anon, authenticated;
grant execute on function public.record_tenant_purge_files(text, text[], boolean, text) to service_role;

-- ── 3. the organisation's own export ──────────────────────────────────────────────────────────────────────────────
-- So that "view and download everything" holds in the read-only window: an administrator of the organisation lists
-- its tables (those with a tenant_id and the ones whose rows hang off them, such as an invoice's lines), reads every
-- row of each, page by page, and lists its stored files, page by page (the app zips them). Open or read-only only.
-- Left out: tables of credentials, sessions and per-login records (other logins' notifications and help chats), and
-- in every table the columns holding tokens, secrets, passwords, hashes or keys. Encrypted values (a client's NDIS
-- and aged care numbers, a worker's bank and super details, a firm's bank account) are given decrypted. A tax file
-- number is not: its ciphertext never leaves the database and staff see its mask only (20260930030000), so the export
-- gives tfn_mask (SEC6D). Messages encrypted in the browser stay encrypted. Each export, and every call that decrypts,
-- is written to the audit log. The caller's session must be verified with a second factor (aal2); an administrator
-- without MFA is asked to set it up first.
create or replace function public._tenant_export_caller()
returns uuid
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_t uuid := public.get_user_tenant_id(auth.uid());
begin
  if auth.uid() is null or v_t is null then
    raise exception 'not_authorised: sign in as a member of an organisation' using errcode = '42501';
  end if;
  if not (public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role))
     or public.current_user_is_auditor() then
    raise exception 'not_authorised: only the organisation''s administrators download all of its data' using errcode = '42501';
  end if;
  if not public.tenant_read_open(v_t) then
    raise exception 'organisation_closed: the organisation''s read-only period has ended' using errcode = '42501';
  end if;
  -- The export decrypts NDIS numbers and bank and super details (owner decision, 26 Dec 2026: "MFA yes"):
  -- never on a session without a second factor. One with MFA set up verifies first; one without sets it up.
  if not public._is_aal2() then
    if exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status::text = 'verified') then
      raise exception 'mfa_step_up_required: verify your second factor to download all of the organisation''s data' using errcode = '42501';
    end if;
    raise exception 'mfa_enrolment_required: set up two-factor sign-in (Settings > Security) to download all of the organisation''s data' using errcode = '42501';
  end if;
  return v_t;
end $$;
revoke all on function public._tenant_export_caller() from public, anon, authenticated, service_role;

-- The tables the export reads: every public table with a tenant_id column, and every RLS table without one whose
-- rows hang off one of those (an invoice's lines, an order's items), minus tables of credentials, sessions and
-- per-login records (other logins' notifications and help chats).
create or replace function public._tenant_export_denied()
returns text[]
language sql immutable
set search_path to 'pg_catalog'
as $$ select array[
                      'accounting_connections', 'accounting_oauth_states', 'xero_connections', 'xero_oauth_states',
                      'api_access_tokens', 'api_clients', 'api_idempotency_keys', 'idempotency_keys', 'basiq_connections',
                      'proda_token_cache', 'tenant_proda_credentials', 'tenant_ai_connections', 'webhook_endpoints',
                      'worker_mobile_credentials', 'worker_mobile_sessions', 'worker_mobile_invites', 'tenant_staff_invitations',
                      'rate_limit_counters', 'module_sessions', 'user_presence', 'agent_sessions',
                      'payroll_bank_sessions', 'notifications', 'help_conversations',
                      'help_guide_feedback', 'help_guide_misses', 'email_held_messages', 'tenant_lapse_windows',
                      'tenant_lapse_notices']::text[] $$;
revoke all on function public._tenant_export_denied() from public, anon, authenticated, service_role;

create or replace function public._tenant_export_table_ok(_rel oid)
returns boolean
language sql stable
set search_path to 'pg_catalog'
as $$
  select exists (select 1 from pg_class c
                  where c.oid = _rel and c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
                    and not (c.relname = any (public._tenant_export_denied()))
                    and (exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
                         or (c.relrowsecurity
                             and exists (select 1 from pg_constraint con
                                          where con.conrelid = c.oid and con.contype = 'f' and array_length(con.conkey, 1) = 1
                                            and con.confrelid <> c.oid
                                            and exists (select 1 from pg_attribute a where a.attrelid = con.confrelid and a.attname = 'tenant_id' and not a.attisdropped))
                             -- a table hanging off a table the export leaves out is left out too (a help chat's turns)
                             and not exists (select 1 from pg_constraint con join pg_class pc on pc.oid = con.confrelid
                                              where con.conrelid = c.oid and con.contype = 'f'
                                                and pc.relname = any (public._tenant_export_denied())))));
$$;
revoke all on function public._tenant_export_table_ok(oid) from public, anon, authenticated, service_role;

-- Which rows of a table are the organisation's, as a condition on alias t with the organisation as $1: its tenant_id,
-- or for a table without one, a row whose parents (through single-column foreign keys to tables with a tenant_id) are
-- all the organisation's, at least one of them set. A row that also names another organisation's row (a support
-- coordinator's referral naming this organisation's participant) is not this organisation's to download.
create or replace function public._tenant_export_scope(_rel oid)
returns text
language sql stable
set search_path to 'pg_catalog'
as $$
  select case
    when exists (select 1 from pg_attribute a where a.attrelid = _rel and a.attname = 'tenant_id' and not a.attisdropped)
      then 't.tenant_id = $1'
    else coalesce((
      select '((' || string_agg(format('t.%I is not null', ca.attname), ' or ' order by con.conname) || ') and '
             || string_agg(format('(t.%I is null or exists (select 1 from %s p where p.%I = t.%I and p.tenant_id = $1))',
                                  ca.attname, con.confrelid::regclass, pa.attname, ca.attname), ' and ' order by con.conname) || ')'
        from pg_constraint con
        join pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = con.conkey[1]
        join pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[1]
       where con.conrelid = _rel and con.contype = 'f' and array_length(con.conkey, 1) = 1 and con.confrelid <> _rel
         and exists (select 1 from pg_attribute a where a.attrelid = con.confrelid and a.attname = 'tenant_id' and not a.attisdropped)
    ), 'false')
  end;
$$;
revoke all on function public._tenant_export_scope(oid) from public, anon, authenticated, service_role;

-- The columns the export leaves out: tokens, secrets, passwords, hashes and keys. Encrypted columns (*_enc) are left
-- out too and given decrypted instead, under their name without _enc.
create or replace function public._tenant_export_hidden_columns(_rel oid)
returns text[]
language sql stable
set search_path to 'pg_catalog'
as $$
  select coalesce(array_agg(a.attname::text), '{}') from pg_attribute a
   where a.attrelid = _rel and a.attnum > 0 and not a.attisdropped
     and a.attname ~* '(^|_)(token|secret|password|passcode|otp|pin)(_|$)|(^|_)hash$|api_key|private_key|signing_key|code_verifier|_enc$';
$$;
revoke all on function public._tenant_export_hidden_columns(oid) from public, anon, authenticated, service_role;

create or replace function public._tenant_export_decrypt(_value bytea)
returns text
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if _value is null then return null; end if;
  return pgp_sym_decrypt(_value, public._pii_key());
exception when others then
  -- said, not hidden: an export that silently lost a number would be found out only after the purge
  return '<could not be decrypted>';
end $$;
revoke all on function public._tenant_export_decrypt(bytea) from public, anon, authenticated, service_role;

-- The organisation's tables that hold any of its rows: [{ "table_name": ... }].
create or replace function public.tenant_export_tables()
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_t uuid := public._tenant_export_caller(); r record; v_has boolean; v_out jsonb := '[]'::jsonb;
begin
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (v_t, auth.uid(), 'tenant_data_export', 'tenant', jsonb_build_object('step', 'tables'));
  for r in select c.oid, c.relname from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and public._tenant_export_table_ok(c.oid)
            order by c.relname loop
    execute format('select exists (select 1 from %s t where %s)', r.oid::regclass, public._tenant_export_scope(r.oid))
      into v_has using v_t;
    if v_has then v_out := v_out || jsonb_build_array(jsonb_build_object('table_name', r.relname)); end if;
  end loop;
  return v_out;
end $$;
revoke all on function public.tenant_export_tables() from public, anon;
grant execute on function public.tenant_export_tables() to authenticated;

-- One page of a table's rows for the caller's organisation: { rows: [...], next: <cursor or null> }. Paged by the
-- table's primary key when it has a single-column one, otherwise by the row's physical position.
create or replace function public.tenant_export_rows(_table text, _after text default null, _limit integer default 500)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_t uuid := public._tenant_export_caller();
  v_rel oid := to_regclass('public.' || quote_ident(coalesce(_table, '')));
  v_limit int := greatest(1, least(coalesce(_limit, 500), 2000));
  v_hide text[]; v_rows jsonb; v_last text; v_n int; v_extra text := ''; v_pk text; v_pktype text;
  v_key text; v_after_cond text; r record;
begin
  if v_rel is null or not public._tenant_export_table_ok(v_rel) then
    raise exception 'not_exportable: % is not one of the organisation''s tables', coalesce(_table, '<none>') using errcode = '22023';
  end if;
  v_hide := public._tenant_export_hidden_columns(v_rel);
  -- encrypted columns, decrypted (a client's NDIS and aged care numbers, a worker's bank and super details, ...)
  for r in select a.attname from pg_attribute a
            where a.attrelid = v_rel and a.attnum > 0 and not a.attisdropped and a.attname ~ '_enc$'
              and a.atttypid = 'bytea'::regtype
              -- a credential stays out even encrypted (an api_key_enc, a secret_enc)
              and regexp_replace(a.attname, '_enc$', '') !~* '(^|_)(token|secret|password|passcode|otp|pin)(_|$)|(^|_)hash$|api_key|private_key|signing_key'
              -- and so does a tax file number, wherever it is kept: its ciphertext never leaves the database and
              -- staff see the mask only (20260930030000); tfn_mask is exported (SEC6D; the owner may opt in later)
              and regexp_replace(a.attname, '_enc$', '') !~* '(^|_)(tfn|tax_file(_number)?)(_|$)'
            order by a.attnum loop
    v_extra := v_extra || format(' || jsonb_build_object(%L, public._tenant_export_decrypt(t.%I))',
                                 regexp_replace(r.attname, '_enc$', ''), r.attname);
  end loop;
  select a.attname, format_type(a.atttypid, a.atttypmod) into v_pk, v_pktype
    from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
   where i.indrelid = v_rel and i.indisprimary and i.indnatts = 1;
  if v_pk is not null then
    v_key := format('t.%I', v_pk);
    v_after_cond := format('($2::text is null or t.%I > $2::text::%s)', v_pk, v_pktype);
  else
    v_key := 't.ctid';
    v_after_cond := '($2::text is null or t.ctid > $2::text::tid)';
  end if;
  execute format(
    'with page as (select %1$s as c_, (to_jsonb(t) - $4::text[])%2$s as j from %3$s t
                    where %4$s and %5$s order by %1$s limit $3)
     select coalesce(jsonb_agg(j order by c_), ''[]''::jsonb), (array_agg(c_::text order by c_ desc))[1], count(*)::int from page',
    v_key, v_extra, v_rel::regclass, public._tenant_export_scope(v_rel), v_after_cond)
    into v_rows, v_last, v_n using v_t, _after, v_limit, v_hide;
  -- Every call that decrypts is in the audit log, whatever its cursor: a page that starts at a made-up cursor (a zero
  -- id, '(0,0)') returns decrypted rows like the first page does (SEC6D).
  if v_extra <> '' then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
    values (v_t, auth.uid(), case when v_rel = 'public.clients'::regclass then 'client_pii_decrypt' else 'tenant_data_export_decrypt' end,
            v_rel::regclass::text, jsonb_build_object('export', true, 'table', v_rel::regclass::text,
                                                      'page', case when _after is null then 'first' else 'next' end, 'rows', v_n));
  end if;
  return jsonb_build_object('rows', v_rows, 'next', case when v_n = v_limit then v_last end);
end $$;
revoke all on function public.tenant_export_rows(text, text, integer) from public, anon;
grant execute on function public.tenant_export_rows(text, text, integer) to authenticated;

-- One page of the organisation's stored files: { files: [{ bucket_id, name, size }], next: <cursor or null> }. Paged,
-- so the data API's row limit cannot cut the list short.
create or replace function public.tenant_export_files(_after text default null, _limit integer default 1000)
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_t uuid := public._tenant_export_caller(); v_limit int := greatest(1, least(coalesce(_limit, 1000), 5000));
        v_files jsonb; v_last text; v_n int;
begin
  with page as (
    select f.bucket_id, f.name, f.size from public._tenant_storage_objects(v_t) f
     where _after is null
        or (f.bucket_id collate "C", f.name collate "C") > (split_part(_after, chr(1), 1) collate "C", split_part(_after, chr(1), 2) collate "C")
     order by f.bucket_id collate "C", f.name collate "C" limit v_limit)
  select coalesce(jsonb_agg(jsonb_build_object('bucket_id', p.bucket_id, 'name', p.name, 'size', p.size)
                            order by p.bucket_id collate "C", p.name collate "C"), '[]'::jsonb),
         (array_agg(p.bucket_id || chr(1) || p.name order by p.bucket_id collate "C" desc, p.name collate "C" desc))[1], count(*)::int
    into v_files, v_last, v_n from page p;
  return jsonb_build_object('files', v_files, 'next', case when v_n = v_limit then v_last end);
end $$;
revoke all on function public.tenant_export_files(text, integer) from public, anon;
grant execute on function public.tenant_export_files(text, integer) to authenticated;

-- ── 4. schedules ──────────────────────────────────────────────────────────────────────────────────────────────────
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'tenant-lapse-notices') then
      perform cron.unschedule('tenant-lapse-notices');
    end if;
    perform cron.schedule('tenant-lapse-notices', '40 * * * *', 'select public.run_tenant_lapse_notices();');
    if exists (select 1 from cron.job where jobname = 'tenant-data-purge') then
      perform cron.unschedule('tenant-data-purge');
    end if;
    -- one organisation a run (batch_size 1), every 15 minutes from 03:00 to 05:45 Sydney summer time (16:00 to
    -- 18:45 UTC): each purge is its own transaction, so the write locks it takes last seconds, not the whole batch
    perform cron.schedule('tenant-data-purge', '*/15 16-18 * * *', 'select public.run_tenant_purges();');
  end if;
end $$;

-- ── 5. what the platform's other controls keep ────────────────────────────────────────────────────────────────────
-- _tenant_purge_apply clears profiles.tenant_id of a purged organisation's logins: it joins the reviewed writers of
-- that column (two_person_identity). Same list as 20261224235500, plus it.
create or replace function public._reviewed_profile_tenant_writers()
returns text[]
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $function$
  select array['_provision_entity_worker(uuid,uuid,text,text,text)', '_tenant_purge_apply(uuid,uuid)',
               'accept_staff_invitation(text)',
               'auditor_begin_session()', 'claim_auditor_access()',
               'complete_due_subcontractor_transitions()', 'provision_subcontractor_workspace(uuid)',
               'prtcas_confirm_audit_result(uuid)', 'prtcas_revoke_auditor(uuid)', 'svc_platform_claim(uuid,text,text)',
               'tg_tenant_modules_auditor_unstamp()']::text[];
$function$;

-- The new tables get the auditor write block, as every table does.
select public._attach_auditor_write_block();
