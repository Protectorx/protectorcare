-- G11: Email Campaigns actually send (feat/tenant-email-domains).
--
-- A campaign goes out through public.enqueue_email('transactional_emails', …) with
-- email_category = 'crm', so process-email-queue applies everything PR #48 built for tenant mail:
-- the tenant's verified sending domain (or the platform sender), the reputation guard (a paused domain
-- HOLDS crm mail in email_held_messages for a platform admin to release or discard), the suppression
-- list, idempotency, and List-Unsubscribe headers. Every recipient gets a one-click unsubscribe link
-- in the body that goes through the existing /unsubscribe page → handle-email-unsubscribe (the same
-- per-address token table, so the header and the body link are the same token).
--
-- Audience: the tenant's own active clients, partners and leads with an email address, de-duplicated
-- by address, minus suppressed addresses (bounce / complaint / unsubscribe) and addresses whose
-- unsubscribe token has been used. Only the tenant's company admins and managers may see, edit,
-- schedule, test or send campaigns; auditors are read-only everywhere and never send.
--
-- Send log: public.email_campaign_recipients holds one row per address the campaign was handed to
-- (or skipped because it is suppressed), with the message_id the queue logs under. Delivery state
-- is read from email_send_log (latest row per message_id; bounces / complaints via the SES message
-- id on the 'sent' row), so the counts are what actually happened, not what we hoped.
--
-- Scheduling: a scheduled campaign is dispatched by public.dispatch_due_email_campaigns() (pg_cron,
-- every 5 minutes) on behalf of the person who scheduled it; if that person can no longer send
-- (left the organisation, lost the admin / manager role) the campaign is marked failed with the reason
-- instead of going out.
--
-- The SMS Marketing page stores its drafts in this table under names starting "[SMS]"; those rows
-- are never sent as email (refused by every send path) and are not listed on the email page.

-- ─────────────────────────────── schema ───────────────────────────────
alter table public.email_campaigns add column if not exists audiences text[] not null default '{}';
alter table public.email_campaigns add column if not exists scheduled_by uuid;
alter table public.email_campaigns add column if not exists sent_by uuid;
alter table public.email_campaigns add column if not exists recipient_count int not null default 0;
alter table public.email_campaigns add column if not exists suppressed_count int not null default 0;
alter table public.email_campaigns add column if not exists last_error text;
alter table public.email_campaigns add column if not exists test_sent_at timestamptz;
alter table public.email_campaigns add column if not exists test_sent_to text;

-- Statuses: draft → scheduled → sent (handed to the queue), or cancelled / failed.
update public.email_campaigns set status = 'draft'
 where status not in ('draft', 'scheduled', 'sent', 'cancelled', 'failed');
alter table public.email_campaigns drop constraint if exists email_campaigns_status_check;
alter table public.email_campaigns add constraint email_campaigns_status_check
  check (status in ('draft', 'scheduled', 'sent', 'cancelled', 'failed'));
alter table public.email_campaigns drop constraint if exists email_campaigns_audiences_check;
alter table public.email_campaigns add constraint email_campaigns_audiences_check
  check (audiences <@ array['clients', 'partners', 'leads']::text[]);
create index if not exists email_campaigns_due_idx on public.email_campaigns (scheduled_at)
  where status = 'scheduled' and deleted_at is null;

create table if not exists public.email_campaign_recipients (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  campaign_id uuid not null references public.email_campaigns(id) on delete cascade,
  email       text not null,
  source      text not null check (source in ('client', 'partner', 'lead', 'test')),
  source_id   uuid,
  outcome     text not null check (outcome in ('queued', 'suppressed')),
  message_id  text,
  is_test     boolean not null default false,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  constraint email_campaign_recipients_queued_has_message check (outcome <> 'queued' or message_id is not null)
);
create unique index if not exists email_campaign_recipients_once
  on public.email_campaign_recipients (campaign_id, email) where not is_test;
create unique index if not exists email_campaign_recipients_message
  on public.email_campaign_recipients (message_id) where message_id is not null;
create index if not exists email_campaign_recipients_campaign on public.email_campaign_recipients (campaign_id, created_at);
alter table public.email_campaign_recipients enable row level security;
revoke all on public.email_campaign_recipients from anon, authenticated;
grant all on public.email_campaign_recipients to service_role;
-- No authenticated policies: read through email_campaign_report() (admins / managers only).

-- ─────────────────────────────── who may run campaigns ───────────────────────────────
create or replace function public._email_campaign_can_manage(p_uid uuid, p_tenant uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select p_uid is not null and p_tenant is not null
     and public.get_user_tenant_id(p_uid) = p_tenant
     and (public.has_role(p_uid, 'company_admin') or public.has_role(p_uid, 'manager'))
     and not exists (select 1 from public.user_roles ur where ur.user_id = p_uid and ur.role::text = 'auditor');
$$;
revoke all on function public._email_campaign_can_manage(uuid, uuid) from public, anon, authenticated;
grant execute on function public._email_campaign_can_manage(uuid, uuid) to service_role;

-- Policy helper: may the CALLER run campaigns for this tenant (no uid argument, so it can't be used
-- to probe other users' roles).
create or replace function public._email_campaign_caller_can_manage(p_tenant uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$ select public._email_campaign_can_manage(auth.uid(), p_tenant) $$;
revoke all on function public._email_campaign_caller_can_manage(uuid) from public, anon;
grant execute on function public._email_campaign_caller_can_manage(uuid) to authenticated;

-- The caller's tenant, or an error when the caller may not run campaigns.
create or replace function public._email_campaign_caller_tenant()
returns uuid
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if auth.uid() is null or v_tenant is null or not public._email_campaign_can_manage(auth.uid(), v_tenant) then
    raise exception 'not_authorised: only your organisation''s admins and managers can run email campaigns'
      using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public._email_campaign_caller_tenant() from public, anon;
grant execute on function public._email_campaign_caller_tenant() to authenticated;

-- ─────────────────────────────── table access ───────────────────────────────
-- Was: every user of the tenant could read and write every campaign. Now: admins / managers only, and
-- the send state (status, schedule, counts, sender) changes only through the functions below.
drop policy if exists "Tenant isolation" on public.email_campaigns;
drop policy if exists email_campaigns_read on public.email_campaigns;
drop policy if exists email_campaigns_insert on public.email_campaigns;
drop policy if exists email_campaigns_update on public.email_campaigns;
drop policy if exists email_campaigns_delete on public.email_campaigns;
create policy email_campaigns_read on public.email_campaigns for select to authenticated
  using (public._email_campaign_caller_can_manage(tenant_id));
create policy email_campaigns_insert on public.email_campaigns for insert to authenticated
  with check (public._email_campaign_caller_can_manage(tenant_id));
create policy email_campaigns_update on public.email_campaigns for update to authenticated
  using (public._email_campaign_caller_can_manage(tenant_id))
  with check (public._email_campaign_caller_can_manage(tenant_id));
create policy email_campaigns_delete on public.email_campaigns for delete to authenticated
  using (public._email_campaign_caller_can_manage(tenant_id) and status <> 'sent');

-- Direct writes (SMS drafts, recycle-bin restore) may not forge send state. The functions below set
-- app.email_campaign_rpc for their own statements.
create or replace function public.tg_email_campaign_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if coalesce(current_setting('app.email_campaign_rpc', true), '') = 'on' or auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' or coalesce(new.sent_count, 0) <> 0 or new.sent_at is not null
       or new.scheduled_at is not null or new.recipient_count <> 0 or new.sent_by is not null then
      raise exception 'campaign_state_protected: create a draft; schedule and send from Email Campaigns' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.status is distinct from old.status or new.sent_count is distinct from old.sent_count
     or new.sent_at is distinct from old.sent_at or new.scheduled_at is distinct from old.scheduled_at
     or new.scheduled_by is distinct from old.scheduled_by or new.sent_by is distinct from old.sent_by
     or new.recipient_count is distinct from old.recipient_count or new.suppressed_count is distinct from old.suppressed_count
     or new.tenant_id is distinct from old.tenant_id or new.test_sent_at is distinct from old.test_sent_at then
    raise exception 'campaign_state_protected: schedule and send from Email Campaigns' using errcode = '42501';
  end if;
  if old.status in ('sent', 'scheduled') and (new.subject is distinct from old.subject or new.body_html is distinct from old.body_html
     or new.audiences is distinct from old.audiences) then
    raise exception 'campaign_locked: a sent or scheduled campaign cannot be edited' using errcode = '55000';
  end if;
  return new;
end $$;
drop trigger if exists trg_email_campaign_guard on public.email_campaigns;
create trigger trg_email_campaign_guard before insert or update on public.email_campaigns
  for each row execute function public.tg_email_campaign_guard();

-- ─────────────────────────────── audience ───────────────────────────────
create or replace function public._email_campaign_valid_email(p text)
returns boolean
language sql immutable
set search_path to 'pg_catalog'
as $$ select p ~* '^[^@\s<>",;]+@[^@\s<>",;]+\.[a-z]{2,}$' $$;

-- Candidate recipients, one row per address (first source wins: client, partner, lead).
create or replace function public._email_campaign_audience_rows(p_tenant uuid, p_audiences text[])
returns table (email text, source text, source_id uuid, suppressed boolean)
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  with raw as (
    select lower(trim(c.email)) as email, 'client'::text as source, c.id as source_id, 1 as rank
      from public.clients c
     where 'clients' = any(p_audiences) and c.tenant_id = p_tenant and c.deleted_at is null and c.status = 'active'
       and c.email is not null
    union all
    select lower(trim(p.email)), 'partner', p.id, 2
      from public.partners p
     where 'partners' = any(p_audiences) and p.tenant_id = p_tenant and p.deleted_at is null and p.email is not null
    union all
    select lower(trim(l.email)), 'lead', l.id, 3
      from public.leads l
     where 'leads' = any(p_audiences) and l.tenant_id = p_tenant and l.deleted_at is null and l.email is not null
  ), one as (
    select distinct on (r.email) r.email, r.source, r.source_id
      from raw r
     where public._email_campaign_valid_email(r.email)
     order by r.email, r.rank, r.source_id
  )
  select o.email, o.source, o.source_id,
         exists (select 1 from public.suppressed_emails s where s.email = o.email)
         or exists (select 1 from public.email_unsubscribe_tokens t where t.email = o.email and t.used_at is not null)
    from one o;
$$;
revoke all on function public._email_campaign_audience_rows(uuid, text[]) from public, anon, authenticated;
grant execute on function public._email_campaign_audience_rows(uuid, text[]) to service_role;

create or replace function public._email_campaign_clean_audiences(p text[])
returns text[]
language plpgsql immutable
set search_path to 'pg_catalog'
as $$
declare v text[];
begin
  select coalesce(array_agg(distinct a order by a), '{}') into v from unnest(coalesce(p, '{}')) a where a is not null;
  if not v <@ array['clients', 'partners', 'leads']::text[] then
    raise exception 'invalid_audience: choose from clients, partners and leads' using errcode = '22023';
  end if;
  return v;
end $$;

-- How many people a choice of audiences reaches (and how many are skipped as suppressed).
create or replace function public.email_campaign_audience(p_audiences text[])
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant(); v_aud text[] := public._email_campaign_clean_audiences(p_audiences);
  r jsonb;
begin
  select jsonb_build_object(
           'clients',     count(*) filter (where source = 'client'),
           'partners',    count(*) filter (where source = 'partner'),
           'leads',       count(*) filter (where source = 'lead'),
           'unique',      count(*),
           'suppressed',  count(*) filter (where suppressed),
           'deliverable', count(*) filter (where not suppressed))
    into r from public._email_campaign_audience_rows(v_tenant, v_aud);
  return r;
end $$;
revoke all on function public.email_campaign_audience(text[]) from public, anon;
grant execute on function public.email_campaign_audience(text[]) to authenticated;

-- ─────────────────────────────── edit ───────────────────────────────
create or replace function public.email_campaign_save(
  p_id uuid, p_name text, p_subject text, p_body_html text, p_audiences text[])
returns uuid
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant(); c public.email_campaigns%rowtype; v_id uuid;
  v_aud text[] := public._email_campaign_clean_audiences(p_audiences);
begin
  if nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'name_required' using errcode = '22023'; end if;
  if trim(p_name) ilike '[SMS]%' then raise exception 'reserved_name: names starting [SMS] belong to SMS Marketing' using errcode = '22023'; end if;
  perform set_config('app.email_campaign_rpc', 'on', true);
  if p_id is null then
    insert into public.email_campaigns (tenant_id, name, subject, body_html, audiences, status, created_by)
    values (v_tenant, trim(p_name), nullif(trim(coalesce(p_subject, '')), ''), p_body_html, v_aud, 'draft', auth.uid())
    returning id into v_id;
  else
    select * into c from public.email_campaigns where id = p_id and tenant_id = v_tenant and deleted_at is null for update;
    if not found or c.name ilike '[SMS]%' then raise exception 'campaign_not_found' using errcode = 'P0002'; end if;
    if c.status not in ('draft', 'failed', 'cancelled') then
      raise exception 'campaign_locked: only a draft can be edited (unschedule it first)' using errcode = '55000';
    end if;
    update public.email_campaigns
       set name = trim(p_name), subject = nullif(trim(coalesce(p_subject, '')), ''), body_html = p_body_html,
           audiences = v_aud, status = 'draft', last_error = null, updated_at = now()
     where id = p_id returning id into v_id;
  end if;
  perform set_config('app.email_campaign_rpc', '', true);
  return v_id;
end $$;
revoke all on function public.email_campaign_save(uuid, text, text, text, text[]) from public, anon;
grant execute on function public.email_campaign_save(uuid, text, text, text, text[]) to authenticated;

create or replace function public.email_campaign_delete(p_id uuid)
returns void
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant(); c public.email_campaigns%rowtype;
begin
  select * into c from public.email_campaigns where id = p_id and tenant_id = v_tenant and deleted_at is null for update;
  if not found or c.name ilike '[SMS]%' then raise exception 'campaign_not_found' using errcode = 'P0002'; end if;
  perform set_config('app.email_campaign_rpc', 'on', true);
  -- A scheduled campaign is cancelled as it is binned, so a later restore cannot send it by surprise.
  update public.email_campaigns
     set deleted_at = now(), updated_at = now(),
         status = case when status = 'scheduled' then 'cancelled' else status end
   where id = p_id;
  perform set_config('app.email_campaign_rpc', '', true);
end $$;
revoke all on function public.email_campaign_delete(uuid) from public, anon;
grant execute on function public.email_campaign_delete(uuid) to authenticated;

-- ─────────────────────────────── dispatch ───────────────────────────────
create or replace function public._email_campaign_check_ready(c public.email_campaigns)
returns void
language plpgsql stable
set search_path to 'public', 'pg_catalog'
as $$
begin
  if c.name ilike '[SMS]%' then raise exception 'not_an_email_campaign' using errcode = '22023'; end if;
  if nullif(trim(coalesce(c.subject, '')), '') is null then raise exception 'subject_required: add a subject before sending' using errcode = '22023'; end if;
  if nullif(trim(coalesce(c.body_html, '')), '') is null then raise exception 'body_required: add the email body before sending' using errcode = '22023'; end if;
  if coalesce(cardinality(c.audiences), 0) = 0 then raise exception 'audience_required: choose who receives it' using errcode = '22023'; end if;
end $$;
revoke all on function public._email_campaign_check_ready(public.email_campaigns) from public, anon, authenticated;

-- Per-address unsubscribe token (one per address, shared with send-transactional-email /
-- process-email-queue). Null when the address has already unsubscribed.
create or replace function public._email_unsubscribe_token(p_email text)
returns text
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_email text := lower(trim(p_email)); t record;
begin
  insert into public.email_unsubscribe_tokens (token, email)
  values (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), v_email)
  on conflict (email) do nothing;
  select token, used_at into t from public.email_unsubscribe_tokens where email = v_email;
  if t.used_at is not null then return null; end if;
  return t.token;
end $$;
revoke all on function public._email_unsubscribe_token(text) from public, anon, authenticated;
grant execute on function public._email_unsubscribe_token(text) to service_role;

-- The email body as sent: the campaign HTML plus the sender identification and a working unsubscribe
-- link (Spam Act 2003: identify the sender, functional unsubscribe).
create or replace function public._email_campaign_html(p_body text, p_tenant_name text, p_token text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select p_body
    || '<hr style="border:none;border-top:1px solid #e5e7eb;margin:32px 0 12px">'
    || '<p style="font-size:12px;color:#6b7280;line-height:1.5">You are receiving this email from '
    || replace(replace(replace(replace(coalesce(p_tenant_name, 'your care provider'), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;')
    || '. '
    || case when p_token is null then ''
            else '<a href="https://prtcas.com.au/unsubscribe?token=' || p_token || '" style="color:#6b7280">Unsubscribe</a> from these emails.'
       end
    || '</p>';
$$;

create or replace function public._email_campaign_text(p_body text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select trim(regexp_replace(regexp_replace(regexp_replace(coalesce(p_body, ''),
           '<(br|/p|/div|/h[1-6]|/li)[^>]*>', E'\n', 'gi'), '<[^>]+>', '', 'g'), E'\n{3,}', E'\n\n', 'g'));
$$;

-- Hand one message to the queue, logging 'pending' first (as send-transactional-email does).
create or replace function public._email_campaign_enqueue(
  p_tenant uuid, p_campaign uuid, p_to text, p_subject text, p_html text, p_token text, p_key text, p_label text)
returns text
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_msg text := gen_random_uuid()::text;
begin
  insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, tenant_id, metadata)
  values (v_msg, p_label, p_to, 'pending', p_key, p_tenant, jsonb_build_object('campaign_id', p_campaign));
  perform public.enqueue_email('transactional_emails', jsonb_build_object(
    'message_id', v_msg,
    'to', p_to,
    'from', 'ProtectorCare <noreply@notify.prtcas.com.au>',
    'subject', p_subject,
    'html', p_html,
    'text', public._email_campaign_text(p_html),
    'purpose', 'crm',
    'label', p_label,
    'idempotency_key', p_key,
    'unsubscribe_token', p_token,
    'tenant_id', p_tenant,
    'email_category', 'crm',
    'campaign_id', p_campaign,
    'queued_at', now()));
  return v_msg;
end $$;
revoke all on function public._email_campaign_enqueue(uuid, uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public._email_campaign_enqueue(uuid, uuid, text, text, text, text, text, text) to service_role;

-- Maximum recipients per campaign (one transaction; larger lists should be split).
create or replace function public._email_campaign_max_recipients()
returns int language sql immutable set search_path to 'pg_catalog' as $$ select 5000 $$;

-- Dispatch one campaign as p_actor. Locks the row; all-or-nothing.
create or replace function public._email_campaign_dispatch(p_id uuid, p_actor uuid)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare c public.email_campaigns%rowtype; r record; v_tenant_name text; v_token text; v_msg text;
  v_queued int := 0; v_suppressed int := 0; v_total int;
begin
  select * into c from public.email_campaigns where id = p_id and deleted_at is null for update;
  if not found then raise exception 'campaign_not_found' using errcode = 'P0002'; end if;
  if c.status not in ('draft', 'scheduled', 'failed') then
    raise exception 'campaign_not_sendable: this campaign is %', c.status using errcode = '55000';
  end if;
  if not public._email_campaign_can_manage(p_actor, c.tenant_id) then
    raise exception 'not_authorised: only your organisation''s admins and managers can send email campaigns' using errcode = '42501';
  end if;
  perform public._email_campaign_check_ready(c);
  select count(*) into v_total from public._email_campaign_audience_rows(c.tenant_id, c.audiences) a where not a.suppressed;
  if v_total = 0 then raise exception 'audience_empty: nobody in the chosen audiences can receive email' using errcode = '22023'; end if;
  if v_total > public._email_campaign_max_recipients() then
    raise exception 'audience_too_large: % recipients (the limit is % per campaign)', v_total, public._email_campaign_max_recipients()
      using errcode = '22023';
  end if;
  select name into v_tenant_name from public.tenants where id = c.tenant_id;

  for r in select * from public._email_campaign_audience_rows(c.tenant_id, c.audiences) loop
    if r.suppressed then
      insert into public.email_campaign_recipients (tenant_id, campaign_id, email, source, source_id, outcome, created_by)
      values (c.tenant_id, c.id, r.email, r.source, r.source_id, 'suppressed', p_actor)
      on conflict do nothing;
      v_suppressed := v_suppressed + 1;
      continue;
    end if;
    v_token := public._email_unsubscribe_token(r.email);
    if v_token is null then  -- unsubscribed between the audience read and now
      insert into public.email_campaign_recipients (tenant_id, campaign_id, email, source, source_id, outcome, created_by)
      values (c.tenant_id, c.id, r.email, r.source, r.source_id, 'suppressed', p_actor)
      on conflict do nothing;
      v_suppressed := v_suppressed + 1;
      continue;
    end if;
    -- A retry of a failed campaign never sends twice to an address it already reached.
    continue when exists (select 1 from public.email_campaign_recipients x
                           where x.campaign_id = c.id and x.email = r.email and not x.is_test);
    v_msg := public._email_campaign_enqueue(c.tenant_id, c.id, r.email, c.subject,
               public._email_campaign_html(c.body_html, v_tenant_name, v_token), v_token,
               'campaign:' || c.id || ':' || r.email, 'email_campaign');
    insert into public.email_campaign_recipients (tenant_id, campaign_id, email, source, source_id, outcome, message_id, created_by)
    values (c.tenant_id, c.id, r.email, r.source, r.source_id, 'queued', v_msg, p_actor);
    v_queued := v_queued + 1;
  end loop;

  perform set_config('app.email_campaign_rpc', 'on', true);
  update public.email_campaigns
     set status = 'sent', sent_at = now(), sent_by = p_actor,
         recipient_count = (select count(*) from public.email_campaign_recipients x where x.campaign_id = c.id and not x.is_test and x.outcome = 'queued'),
         suppressed_count = (select count(*) from public.email_campaign_recipients x where x.campaign_id = c.id and not x.is_test and x.outcome = 'suppressed'),
         sent_count = (select count(*) from public.email_campaign_recipients x where x.campaign_id = c.id and not x.is_test and x.outcome = 'queued'),
         last_error = null, updated_at = now()
   where id = c.id;
  perform set_config('app.email_campaign_rpc', '', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (c.tenant_id, p_actor, 'email_campaign_sent', 'email_campaign', c.id,
          jsonb_build_object('queued', v_queued, 'suppressed', v_suppressed, 'audiences', c.audiences,
                             'scheduled', c.status = 'scheduled'));
  return jsonb_build_object('queued', v_queued, 'suppressed', v_suppressed);
end $$;
revoke all on function public._email_campaign_dispatch(uuid, uuid) from public, anon, authenticated;
grant execute on function public._email_campaign_dispatch(uuid, uuid) to service_role;

create or replace function public.email_campaign_send_now(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant();
begin
  if not exists (select 1 from public.email_campaigns where id = p_id and tenant_id = v_tenant and deleted_at is null) then
    raise exception 'campaign_not_found' using errcode = 'P0002';
  end if;
  return public._email_campaign_dispatch(p_id, auth.uid());
end $$;
revoke all on function public.email_campaign_send_now(uuid) from public, anon;
grant execute on function public.email_campaign_send_now(uuid) to authenticated;

create or replace function public.email_campaign_schedule(p_id uuid, p_send_at timestamptz)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant(); c public.email_campaigns%rowtype;
begin
  select * into c from public.email_campaigns where id = p_id and tenant_id = v_tenant and deleted_at is null for update;
  if not found then raise exception 'campaign_not_found' using errcode = 'P0002'; end if;
  if c.status not in ('draft', 'scheduled', 'failed', 'cancelled') then
    raise exception 'campaign_not_sendable: this campaign is %', c.status using errcode = '55000';
  end if;
  if p_send_at is null or p_send_at < now() + interval '5 minutes' then
    raise exception 'schedule_too_soon: pick a time at least 5 minutes from now, or send now' using errcode = '22023';
  end if;
  if p_send_at > now() + interval '1 year' then raise exception 'schedule_too_far: pick a time within a year' using errcode = '22023'; end if;
  perform public._email_campaign_check_ready(c);
  perform set_config('app.email_campaign_rpc', 'on', true);
  update public.email_campaigns
     set status = 'scheduled', scheduled_at = p_send_at, scheduled_by = auth.uid(), last_error = null, updated_at = now()
   where id = p_id;
  perform set_config('app.email_campaign_rpc', '', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, auth.uid(), 'email_campaign_scheduled', 'email_campaign', p_id, jsonb_build_object('send_at', p_send_at));
  return jsonb_build_object('scheduled_at', p_send_at);
end $$;
revoke all on function public.email_campaign_schedule(uuid, timestamptz) from public, anon;
grant execute on function public.email_campaign_schedule(uuid, timestamptz) to authenticated;

create or replace function public.email_campaign_unschedule(p_id uuid)
returns void
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant(); c public.email_campaigns%rowtype;
begin
  select * into c from public.email_campaigns where id = p_id and tenant_id = v_tenant and deleted_at is null for update;
  if not found then raise exception 'campaign_not_found' using errcode = 'P0002'; end if;
  if c.status <> 'scheduled' then raise exception 'not_scheduled' using errcode = '55000'; end if;
  perform set_config('app.email_campaign_rpc', 'on', true);
  update public.email_campaigns set status = 'draft', scheduled_at = null, scheduled_by = null, updated_at = now() where id = p_id;
  perform set_config('app.email_campaign_rpc', '', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, auth.uid(), 'email_campaign_unscheduled', 'email_campaign', p_id, '{}'::jsonb);
end $$;
revoke all on function public.email_campaign_unschedule(uuid) from public, anon;
grant execute on function public.email_campaign_unschedule(uuid) to authenticated;

-- A test copy to the caller's own login address only (never to an arbitrary address).
create or replace function public.email_campaign_send_test(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant(); c public.email_campaigns%rowtype; v_to text;
  v_token text; v_msg text; v_tenant_name text;
begin
  select * into c from public.email_campaigns where id = p_id and tenant_id = v_tenant and deleted_at is null;
  if not found then raise exception 'campaign_not_found' using errcode = 'P0002'; end if;
  if c.name ilike '[SMS]%' then raise exception 'not_an_email_campaign' using errcode = '22023'; end if;
  if nullif(trim(coalesce(c.subject, '')), '') is null or nullif(trim(coalesce(c.body_html, '')), '') is null then
    raise exception 'content_required: add a subject and body first' using errcode = '22023';
  end if;
  select lower(trim(u.email)) into v_to from auth.users u where u.id = auth.uid();
  if v_to is null or not public._email_campaign_valid_email(v_to) then
    raise exception 'no_login_email: your account has no email address to send a test to' using errcode = '22023';
  end if;
  if exists (select 1 from public.suppressed_emails s where s.email = v_to) then
    raise exception 'test_address_suppressed: % is on the suppression list (unsubscribed, bounced or complained), so it cannot receive a test', v_to
      using errcode = '22023';
  end if;
  if exists (select 1 from public.email_campaign_recipients x
              where x.campaign_id = c.id and x.is_test and x.created_at > now() - interval '1 minute') then
    raise exception 'test_rate_limited: wait a minute between test sends' using errcode = '22023';
  end if;
  select name into v_tenant_name from public.tenants where id = v_tenant;
  v_token := public._email_unsubscribe_token(v_to);
  v_msg := public._email_campaign_enqueue(v_tenant, c.id, v_to, '[Test] ' || c.subject,
             public._email_campaign_html(c.body_html, v_tenant_name, v_token), v_token,
             'campaign-test:' || c.id || ':' || gen_random_uuid(), 'email_campaign_test');
  insert into public.email_campaign_recipients (tenant_id, campaign_id, email, source, outcome, message_id, is_test, created_by)
  values (v_tenant, c.id, v_to, 'test', 'queued', v_msg, true, auth.uid());
  perform set_config('app.email_campaign_rpc', 'on', true);
  update public.email_campaigns set test_sent_at = now(), test_sent_to = v_to where id = c.id;
  perform set_config('app.email_campaign_rpc', '', true);
  return jsonb_build_object('to', v_to, 'message_id', v_msg);
end $$;
revoke all on function public.email_campaign_send_test(uuid) from public, anon;
grant execute on function public.email_campaign_send_test(uuid) to authenticated;

-- ─────────────────────────────── delivery state ───────────────────────────────
-- Latest state of one queued message: pending / sent / held / failed / suppressed / duplicate,
-- or bounced / complained when SES reported it against the message we sent.
create or replace function public._email_message_state(p_message_id text)
returns table (state text, detail text, at timestamptz)
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  with latest as (
    select l.status, l.error_message, l.created_at, l.provider_message_id, l.recipient_email
      from public.email_send_log l where l.message_id = p_message_id
     -- Same-timestamp rows (one transaction): a pending row is never the latest word.
     order by l.created_at desc, (l.status = 'pending'), l.id desc limit 1
  ), sent as (
    select l.provider_message_id, l.recipient_email from public.email_send_log l
     where l.message_id = p_message_id and l.status = 'sent' and l.provider_message_id is not null limit 1
  ), fb as (
    select f.status, f.created_at from public.email_send_log f, sent s
     where f.provider_message_id = s.provider_message_id and f.recipient_email = s.recipient_email
       and f.status in ('bounced', 'complained')
     order by f.created_at desc limit 1
  )
  select coalesce(fb.status,
                  case latest.status when 'dlq' then 'failed' when 'rate_limited' then 'pending' else latest.status end,
                  'pending'),
         case when fb.status is null then latest.error_message end,
         coalesce(fb.created_at, latest.created_at)
    from (select 1) one left join latest on true left join fb on true;
$$;
revoke all on function public._email_message_state(text) from public, anon, authenticated;
grant execute on function public._email_message_state(text) to service_role;

create or replace function public._email_campaign_counts(p_campaign uuid)
returns jsonb
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select jsonb_build_object(
           'queued',      count(*) filter (where x.outcome = 'queued'),
           'skipped_suppressed', count(*) filter (where x.outcome = 'suppressed'),
           'pending',     count(*) filter (where s.state = 'pending'),
           'sent',        count(*) filter (where s.state = 'sent'),
           'held',        count(*) filter (where s.state = 'held'),
           'failed',      count(*) filter (where s.state = 'failed'),
           'bounced',     count(*) filter (where s.state = 'bounced'),
           'complained',  count(*) filter (where s.state = 'complained'),
           'suppressed_at_send', count(*) filter (where s.state = 'suppressed'),
           'duplicate',   count(*) filter (where s.state = 'duplicate'))
    from public.email_campaign_recipients x
    left join lateral public._email_message_state(x.message_id) s on x.message_id is not null
   where x.campaign_id = p_campaign and not x.is_test;
$$;
revoke all on function public._email_campaign_counts(uuid) from public, anon, authenticated;
grant execute on function public._email_campaign_counts(uuid) to service_role;

create or replace function public.email_campaign_list()
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', c.id, 'name', c.name, 'subject', c.subject, 'body_html', c.body_html, 'status', c.status,
             'audiences', to_jsonb(c.audiences), 'scheduled_at', c.scheduled_at, 'sent_at', c.sent_at,
             'recipient_count', c.recipient_count, 'suppressed_count', c.suppressed_count, 'last_error', c.last_error,
             'test_sent_at', c.test_sent_at, 'test_sent_to', c.test_sent_to, 'created_at', c.created_at,
             'delivery', case when c.status = 'sent' or exists (select 1 from public.email_campaign_recipients x where x.campaign_id = c.id and not x.is_test)
                              then public._email_campaign_counts(c.id) end)
           order by c.created_at desc)
      from public.email_campaigns c
     where c.tenant_id = v_tenant and c.deleted_at is null and c.name not ilike '[SMS]%'), '[]'::jsonb);
end $$;
revoke all on function public.email_campaign_list() from public, anon;
grant execute on function public.email_campaign_list() to authenticated;

-- Per-recipient send log for one campaign (latest first; up to p_limit rows).
create or replace function public.email_campaign_report(p_id uuid, p_limit int default 500)
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._email_campaign_caller_tenant(); c public.email_campaigns%rowtype;
begin
  select * into c from public.email_campaigns where id = p_id and tenant_id = v_tenant and deleted_at is null;
  if not found then raise exception 'campaign_not_found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'counts', public._email_campaign_counts(c.id),
    'total', (select count(*) from public.email_campaign_recipients x where x.campaign_id = c.id),
    'recipients', coalesce((
      select jsonb_agg(row order by (row->>'created_at') desc) from (
        select jsonb_build_object(
                 'email', x.email, 'source', x.source, 'is_test', x.is_test, 'outcome', x.outcome,
                 'state', case when x.outcome = 'suppressed' then 'skipped_suppressed' else s.state end,
                 'detail', s.detail, 'updated_at', s.at, 'created_at', x.created_at) as row
          from public.email_campaign_recipients x
          left join lateral public._email_message_state(x.message_id) s on x.message_id is not null
         where x.campaign_id = c.id
         order by x.created_at desc
         limit greatest(1, least(coalesce(p_limit, 500), 2000))) q), '[]'::jsonb));
end $$;
revoke all on function public.email_campaign_report(uuid, int) from public, anon;
grant execute on function public.email_campaign_report(uuid, int) to authenticated;

-- ─────────────────────────────── scheduled dispatch ───────────────────────────────
create or replace function public.dispatch_due_email_campaigns(p_limit int default 20)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r record; v_sent int := 0; v_failed int := 0; v_msg text;
begin
  for r in select id, tenant_id, scheduled_by from public.email_campaigns
            where status = 'scheduled' and deleted_at is null and scheduled_at <= now()
            order by scheduled_at limit greatest(1, coalesce(p_limit, 20))
            for update skip locked loop
    begin
      perform public._email_campaign_dispatch(r.id, r.scheduled_by);
      v_sent := v_sent + 1;
    exception when others then
      v_msg := sqlerrm;
      perform set_config('app.email_campaign_rpc', 'on', true);
      update public.email_campaigns set status = 'failed', last_error = left(v_msg, 500), updated_at = now() where id = r.id;
      perform set_config('app.email_campaign_rpc', '', true);
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (r.tenant_id, r.scheduled_by, 'email_campaign_failed', 'email_campaign', r.id, jsonb_build_object('error', left(v_msg, 500)));
      v_failed := v_failed + 1;
    end;
  end loop;
  return jsonb_build_object('sent', v_sent, 'failed', v_failed);
end $$;
revoke all on function public.dispatch_due_email_campaigns(int) from public, anon, authenticated;
grant execute on function public.dispatch_due_email_campaigns(int) to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'dispatch-due-email-campaigns') then
      perform cron.unschedule('dispatch-due-email-campaigns');
    end if;
    perform cron.schedule('dispatch-due-email-campaigns', '*/5 * * * *', 'select public.dispatch_due_email_campaigns();');
  end if;
end $$;

select public._attach_auditor_write_block();
