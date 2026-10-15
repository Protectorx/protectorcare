-- Per-tenant sending domains on Amazon SES (feat/tenant-email-domains).
--
-- A tenant's company admin adds their own domain (Settings → Email domain). The tenant-email-domain
-- edge function creates the SES identity (Easy DKIM, RSA 2048), a custom MAIL FROM subdomain and a
-- per-tenant configuration set, and records what SES returned here. AWS credentials live only in
-- Supabase secrets — nothing in this schema holds a secret.
--
--   1. tenant_email_domains   one ACTIVE domain per tenant (removed rows are kept as history).
--                             Readable by the tenant's company admins and platform admins; written
--                             only by the edge function (service role) and the RPCs below.
--   2. Sender selection       resolve_email_sender(tenant, category) is the single rule
--                             process-email-queue applies at SEND time (so a pause or removal takes
--                             effect on mail already queued):
--                               * no tenant, or category 'platform'      → platform sender
--                               * no active domain / not verified        → platform sender
--                               * verified, not paused                   → tenant sender
--                               * PAUSED + category 'crm'                → HOLD (not sent at all)
--                               * PAUSED + any other tenant category     → platform sender
--   3. Reputation guard       record_email_feedback() (called by ses-sns-events) attributes each
--                             permanent bounce / complaint to a tenant, and
--                             evaluate_tenant_email_reputation() pauses the tenant's domain when, over
--                             the last 7 days and at least min_sends sent messages, the hard-bounce
--                             rate exceeds 5% or the complaint rate exceeds 0.1%. Tenant admins and
--                             platform admins are notified. Only a platform admin resumes.
--   4. Claim expiry           a claim that has not verified within 7 days of being added
--                             (claim_expires_at) is removed automatically: the refresh cron's edge
--                             function deletes the SES identity and configuration set FIRST, then
--                             calls expire_tenant_email_domain() (row kept as history with expired_at,
--                             held mail discarded as on a manual removal). If SES deletion fails the
--                             claim stays active and is retried on the next run. A domain that has ever
--                             verified never expires. The tenant's company admins are notified a day
--                             before (warn_expiring_tenant_email_domains, hourly) and on expiry.
--                             Only the tenant's own company admins can add (or, after expiry or
--                             removal, re-add) a claim — platform admins cannot claim for a tenant.
--
-- DECISION (pause behaviour): a paused tenant's CRM / bulk mail is HELD, not re-routed through the
-- platform domain — moving a list that is bouncing or drawing complaints onto the shared platform
-- domain would spread the damage to every tenant's invoices and password resets. One-to-one
-- transactional mail the recipient expects (invoices, statements, payslips, notices) still goes
-- out, from the platform sender, so a reputation problem never stops a tenant billing or paying
-- people. Held mail is kept in email_held_messages; on resume the platform admin either releases it
-- (re-queued) or discards it, and every held / released / discarded message is in email_send_log.

-- ─────────────────────────────── email_send_log attribution ───────────────────────────────
alter table public.email_send_log add column if not exists tenant_id uuid;
alter table public.email_send_log add column if not exists provider_message_id text;
alter table public.email_send_log add column if not exists sender_kind text;
create index if not exists idx_email_send_log_tenant_created
  on public.email_send_log (tenant_id, created_at desc) where tenant_id is not null;
create index if not exists idx_email_send_log_provider_msg
  on public.email_send_log (provider_message_id) where provider_message_id is not null;

alter table public.email_send_log drop constraint if exists email_send_log_status_check;
alter table public.email_send_log add constraint email_send_log_status_check
  check (status in ('pending', 'sent', 'suppressed', 'failed', 'bounced', 'complained', 'dlq', 'rate_limited',
                    'duplicate', 'held'));
alter table public.email_send_log drop constraint if exists email_send_log_sender_kind_check;
alter table public.email_send_log add constraint email_send_log_sender_kind_check
  check (sender_kind is null or sender_kind in ('tenant', 'platform'));

-- ─────────────────────────────── domain validation ───────────────────────────────
-- Same list as supabase/functions/_shared/email-domain.ts (the UI and the edge function check first;
-- this is the database's own guard). Free-mail providers cannot be verified by a tenant anyway, and
-- the platform's own domains must never be claimable.
create or replace function public.email_domain_rejection(p_domain text)
returns text
language plpgsql immutable
set search_path to 'public', 'pg_catalog'
as $$
declare
  d text := lower(trim(coalesce(p_domain, '')));
  free_mail text[] := array[
    'gmail.com', 'googlemail.com', 'outlook.com', 'outlook.com.au', 'hotmail.com', 'hotmail.com.au',
    'hotmail.co.uk', 'live.com', 'live.com.au', 'msn.com', 'yahoo.com', 'yahoo.com.au', 'yahoo.co.uk',
    'ymail.com', 'rocketmail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me',
    'protonmail.com', 'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'bigpond.com',
    'bigpond.net.au', 'optusnet.com.au', 'iinet.net.au', 'tpg.com.au', 'internode.on.net', 'fastmail.com'];
  public_suffix text[] := array['com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au', 'csiro.au', 'nsw.gov.au', 'vic.gov.au', 'qld.gov.au', 'wa.gov.au', 'sa.gov.au', 'tas.gov.au', 'act.gov.au', 'nt.gov.au', 'co.nz', 'org.nz', 'net.nz', 'govt.nz', 'ac.nz', 'school.nz', 'co.uk', 'org.uk', 'me.uk', 'ltd.uk', 'plc.uk', 'ac.uk', 'gov.uk', 'nhs.uk', 'com.sg', 'com.my', 'com.ph', 'com.hk', 'co.in', 'co.za', 'com.br', 'co.jp', 'com.cn'];
  platform text[] := array['prtcas.com.au', 'protectorcare.com.au', 'amazonses.com', 'amazonaws.com', 'supabase.co'];
  x text;
begin
  if d = '' then return 'Enter a domain.'; end if;
  if length(d) > 253 then return 'That domain is too long.'; end if;
  if d !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' then
    return 'Enter a domain like example.com.au — no http://, @ or spaces.';
  end if;
  if d ~ '\.(test|example|invalid|localhost|local|internal)$' then return 'That is not a public domain.'; end if;
  if d = any(public_suffix) then return 'That is a domain ending (like com.au), not your organisation''s domain.'; end if;
  foreach x in array free_mail loop
    if d = x then return 'Free email providers (Gmail, Outlook, Yahoo, iCloud…) cannot be used. Use a domain your organisation owns.'; end if;
  end loop;
  foreach x in array platform loop
    if d = x or d like '%.' || x then return 'That domain belongs to the platform and cannot be used.'; end if;
  end loop;
  return null;
end $$;
grant execute on function public.email_domain_rejection(text) to authenticated, service_role;

-- ─────────────────────────────── 1. tenant_email_domains ───────────────────────────────
create table if not exists public.tenant_email_domains (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  domain                text not null,
  mail_from_domain      text not null,
  from_name             text,
  from_local_part       text not null default 'hello',
  reply_to              text,
  configuration_set     text,
  dkim_tokens           text[] not null default '{}',
  dkim_status           text not null default 'NOT_STARTED',
  mail_from_status      text not null default 'NOT_STARTED',
  verified_for_sending  boolean not null default false,
  status                text not null default 'pending',
  setup_error           text,
  last_checked_at       timestamptz,
  verified_at           timestamptz,
  -- Set the first time SES reports the domain verified for this tenant and never cleared (not by a
  -- later failed check, nor by removal): another organisation may not take over a domain whose DNS
  -- may still carry this tenant's DKIM records.
  ever_verified         boolean not null default false,
  -- A platform admin confirmed a change of ownership (release_email_domain_for_transfer).
  transfer_released_at  timestamptz,
  transfer_released_by  uuid,
  transfer_note         text,
  paused_at             timestamptz,
  paused_auto           boolean,
  paused_reason         text,
  paused_by             uuid,
  resumed_at            timestamptz,
  resumed_by            uuid,
  resume_note           text,
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  removed_at            timestamptz,
  removed_by            uuid,
  -- DECISION (owner, PR #48): an unverified claim expires 7 days after it is added. Cleared the
  -- moment the domain first verifies (record_tenant_email_domain_status), so a verified domain never
  -- expires — not even if a later check fails.
  claim_expires_at      timestamptz default (now() + interval '7 days'),
  expiry_warned_at      timestamptz,
  -- Set when the claim was removed by expiry (removed_by is then null); null for a manual removal.
  expired_at            timestamptz,
  constraint tenant_email_domains_status_check check (status in ('pending', 'verified', 'failed', 'removed')),
  constraint tenant_email_domains_domain_check check (public.email_domain_rejection(domain) is null),
  constraint tenant_email_domains_local_check check (from_local_part ~ '^[a-z0-9]([a-z0-9._+-]{0,62}[a-z0-9])?$' and position('..' in from_local_part) = 0),
  constraint tenant_email_domains_from_name_check check (from_name is null or (length(from_name) between 1 and 80 and from_name !~ '[\r\n<>"]')),
  constraint tenant_email_domains_reply_to_check check (reply_to is null or (length(reply_to) <= 254 and reply_to ~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$')),
  constraint tenant_email_domains_dkim_check check (dkim_status in ('NOT_STARTED', 'PENDING', 'SUCCESS', 'FAILED', 'TEMPORARY_FAILURE')),
  constraint tenant_email_domains_mailfrom_check check (mail_from_status in ('NOT_STARTED', 'PENDING', 'SUCCESS', 'FAILED', 'TEMPORARY_FAILURE')),
  constraint tenant_email_domains_removed_check check ((status = 'removed') = (removed_at is not null)),
  constraint tenant_email_domains_expiry_check check (ever_verified = (claim_expires_at is null)),
  constraint tenant_email_domains_expired_check check (expired_at is null or removed_at is not null)
);
-- One active domain per tenant; a domain can be active for one tenant at a time.
create unique index if not exists tenant_email_domains_one_active
  on public.tenant_email_domains (tenant_id) where removed_at is null;
create unique index if not exists tenant_email_domains_domain_active
  on public.tenant_email_domains (domain) where removed_at is null;
create index if not exists tenant_email_domains_tenant on public.tenant_email_domains (tenant_id, created_at desc);
create index if not exists tenant_email_domains_claim_expiry
  on public.tenant_email_domains (claim_expires_at) where removed_at is null and claim_expires_at is not null;

alter table public.tenant_email_domains enable row level security;
drop policy if exists tenant_email_domains_read on public.tenant_email_domains;
create policy tenant_email_domains_read on public.tenant_email_domains
  for select to authenticated
  using (
    public.has_role(auth.uid(), 'platform_admin')
    or (tenant_id = public.get_user_tenant_id(auth.uid()) and public.has_role(auth.uid(), 'company_admin'))
  );
-- No insert/update/delete policies: writes go through the edge function (service role) and RPCs.
revoke insert, update, delete, truncate on public.tenant_email_domains from anon, authenticated;
grant select on public.tenant_email_domains to authenticated;
grant all on public.tenant_email_domains to service_role;

-- Held CRM mail of a paused tenant. Service role only (payloads hold rendered email bodies).
create table if not exists public.email_held_messages (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  domain_id     uuid references public.tenant_email_domains(id) on delete set null,
  queue_name    text not null,
  message_id    text,
  recipient     text,
  payload       jsonb not null,
  held_at       timestamptz not null default now(),
  released_at   timestamptz,
  discarded_at  timestamptz,
  decided_by    uuid,
  constraint email_held_messages_one_outcome check (released_at is null or discarded_at is null)
);
create index if not exists email_held_messages_open
  on public.email_held_messages (tenant_id, held_at) where released_at is null and discarded_at is null;
alter table public.email_held_messages enable row level security;
revoke all on public.email_held_messages from anon, authenticated;
grant all on public.email_held_messages to service_role;

-- Reputation thresholds (single row). Edited by SQL only; read by the evaluator and the UI.
create table if not exists public.email_reputation_settings (
  id                       int primary key default 1 check (id = 1),
  window_days              int not null default 7 check (window_days between 1 and 90),
  min_sends                int not null default 200 check (min_sends >= 1),
  bounce_rate_threshold    numeric not null default 0.05 check (bounce_rate_threshold > 0 and bounce_rate_threshold < 1),
  complaint_rate_threshold numeric not null default 0.001 check (complaint_rate_threshold > 0 and complaint_rate_threshold < 1),
  updated_at               timestamptz not null default now()
);
insert into public.email_reputation_settings (id) values (1) on conflict do nothing;
alter table public.email_reputation_settings enable row level security;
drop policy if exists email_reputation_settings_read on public.email_reputation_settings;
create policy email_reputation_settings_read on public.email_reputation_settings for select to authenticated using (true);
revoke insert, update, delete, truncate on public.email_reputation_settings from anon, authenticated;
grant select on public.email_reputation_settings to authenticated;
grant all on public.email_reputation_settings to service_role;

-- ─────────────────────────────── helpers ───────────────────────────────
create or replace function public._is_tenant_email_admin(p_uid uuid, p_tenant uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select p_uid is not null and (
    public.has_role(p_uid, 'platform_admin')
    or (public.has_role(p_uid, 'company_admin') and public.get_user_tenant_id(p_uid) = p_tenant));
$$;
revoke all on function public._is_tenant_email_admin(uuid, uuid) from public, anon, authenticated;
grant execute on function public._is_tenant_email_admin(uuid, uuid) to service_role;

-- DECISION (owner, PR #48): only the tenant's OWN company admins add (or re-add) a claim. A platform
-- admin may check, remove, pause and resume, but never claims a domain on an organisation's behalf.
create or replace function public._is_tenant_company_admin(p_uid uuid, p_tenant uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select p_uid is not null and p_tenant is not null
     and public.has_role(p_uid, 'company_admin') and public.get_user_tenant_id(p_uid) = p_tenant;
$$;
revoke all on function public._is_tenant_company_admin(uuid, uuid) from public, anon, authenticated;
grant execute on function public._is_tenant_company_admin(uuid, uuid) to service_role;

-- Rolling counts for one tenant (no auth: internal). p_since narrows the window (never widens it):
-- the evaluator passes the domain's resumed_at, so the bounces and complaints a platform admin has
-- just reviewed do not re-pause the domain within the hour; only activity after the resume counts
-- (and the minimum volume applies to it afresh).
create or replace function public._tenant_email_rates(p_tenant uuid, p_since timestamptz default null)
returns table (window_days int, sent bigint, hard_bounces bigint, complaints bigint,
               bounce_rate numeric, complaint_rate numeric, min_sends int,
               bounce_rate_threshold numeric, complaint_rate_threshold numeric, over_threshold boolean)
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare s public.email_reputation_settings%rowtype; v_since timestamptz;
begin
  select * into s from public.email_reputation_settings where id = 1;
  if not found then s.window_days := 7; s.min_sends := 200; s.bounce_rate_threshold := 0.05; s.complaint_rate_threshold := 0.001; end if;
  v_since := greatest(now() - make_interval(days => s.window_days), coalesce(p_since, '-infinity'::timestamptz));
  return query
  with c as (
    select count(distinct l.message_id) filter (where l.status = 'sent') as n_sent,
           count(distinct coalesce(l.message_id, '') || '|' || l.recipient_email) filter (where l.status = 'bounced') as n_b,
           count(distinct coalesce(l.message_id, '') || '|' || l.recipient_email) filter (where l.status = 'complained') as n_c
      from public.email_send_log l
     where l.tenant_id = p_tenant and l.created_at >= v_since and l.status in ('sent', 'bounced', 'complained')
  )
  select s.window_days, c.n_sent, c.n_b, c.n_c,
         case when c.n_sent > 0 then round(c.n_b::numeric / c.n_sent, 5) end,
         case when c.n_sent > 0 then round(c.n_c::numeric / c.n_sent, 5) end,
         s.min_sends, s.bounce_rate_threshold, s.complaint_rate_threshold,
         case when c.n_sent > 0 and c.n_sent >= s.min_sends
              then (c.n_b::numeric / c.n_sent > s.bounce_rate_threshold
                    or c.n_c::numeric / c.n_sent > s.complaint_rate_threshold)
              else false end
    from c;
end $$;
revoke all on function public._tenant_email_rates(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public._tenant_email_rates(uuid, timestamptz) to service_role;

-- ─────────────────────────────── 2. sender selection ───────────────────────────────
-- Categories: 'platform' (auth, sign-up, platform billing), 'transactional' (tenant one-to-one mail:
-- invoices, statements, payslips, notices — the default for anything carrying a tenant_id),
-- 'crm' (tenant communications / campaigns / workflow messages).
create or replace function public.resolve_email_sender(p_tenant_id uuid, p_category text default 'transactional')
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare d public.tenant_email_domains%rowtype; v_cat text := coalesce(nullif(p_category, ''), 'transactional');
  v_name text;
begin
  if v_cat not in ('platform', 'transactional', 'crm') then v_cat := 'transactional'; end if;
  if p_tenant_id is null or v_cat = 'platform' then
    return jsonb_build_object('mode', 'platform', 'reason', 'platform_email', 'category', v_cat);
  end if;
  select * into d from public.tenant_email_domains where tenant_id = p_tenant_id and removed_at is null;
  if not found then
    return jsonb_build_object('mode', 'platform', 'reason', 'no_custom_domain', 'category', v_cat);
  end if;
  if d.paused_at is not null then
    if v_cat = 'crm' then
      return jsonb_build_object('mode', 'hold', 'reason', 'domain_paused', 'category', v_cat, 'domain_id', d.id,
                                'domain', d.domain);
    end if;
    return jsonb_build_object('mode', 'platform', 'reason', 'domain_paused', 'category', v_cat, 'domain_id', d.id,
                              'domain', d.domain, 'reply_to', d.reply_to);
  end if;
  if d.status <> 'verified' then
    return jsonb_build_object('mode', 'platform', 'reason', 'domain_not_verified', 'category', v_cat, 'domain_id', d.id,
                              'domain', d.domain, 'reply_to', d.reply_to);
  end if;
  select coalesce(nullif(trim(d.from_name), ''), t.name) into v_name from public.tenants t where t.id = p_tenant_id;
  return jsonb_build_object('mode', 'tenant', 'reason', 'verified', 'category', v_cat, 'domain_id', d.id,
                            'domain', d.domain, 'from_name', v_name,
                            'from_address', d.from_local_part || '@' || d.domain,
                            'reply_to', d.reply_to, 'configuration_set', d.configuration_set);
end $$;
revoke all on function public.resolve_email_sender(uuid, text) from public, anon, authenticated;
grant execute on function public.resolve_email_sender(uuid, text) to service_role;

-- Park a paused tenant's CRM message (process-email-queue, service role).
create or replace function public.hold_tenant_email(p_tenant_id uuid, p_queue text, p_payload jsonb, p_domain_id uuid default null)
returns uuid
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_id uuid;
begin
  if p_tenant_id is null or p_payload is null then raise exception 'hold_tenant_email: tenant and payload required' using errcode = '22023'; end if;
  -- The queue message is deleted after this returns; if that delete fails the message is read again.
  -- Hold it once: an open hold for the same message is returned as is.
  if p_payload->>'message_id' is not null then
    select h.id into v_id from public.email_held_messages h
     where h.tenant_id = p_tenant_id and h.message_id = p_payload->>'message_id'
       and h.released_at is null and h.discarded_at is null
     limit 1;
    if v_id is not null then return v_id; end if;
  end if;
  insert into public.email_held_messages (tenant_id, domain_id, queue_name, message_id, recipient, payload)
  values (p_tenant_id, p_domain_id, coalesce(p_queue, 'transactional_emails'), p_payload->>'message_id', p_payload->>'to', p_payload)
  returning id into v_id;
  insert into public.email_send_log (message_id, template_name, recipient_email, status, error_message, tenant_id, idempotency_key, metadata)
  values (p_payload->>'message_id', coalesce(p_payload->>'label', p_queue, 'email'), coalesce(p_payload->>'to', ''), 'held',
          'held: the organisation''s sending domain is paused for a deliverability review',
          p_tenant_id, p_payload->>'idempotency_key', jsonb_build_object('held_id', v_id, 'tenant_id', p_tenant_id));
  return v_id;
end $$;
revoke all on function public.hold_tenant_email(uuid, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.hold_tenant_email(uuid, text, jsonb, uuid) to service_role;

-- ─────────────────────────────── edge-function writers (service role) ───────────────────────────────
-- Claim a new domain for a tenant before SES is called. Raises on any rule breach.
create or replace function public.begin_tenant_email_domain(
  p_tenant_id uuid, p_domain text, p_user uuid, p_from_name text default null,
  p_from_local_part text default 'hello', p_reply_to text default null)
returns uuid
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_domain text := lower(trim(coalesce(p_domain, ''))); v_err text; v_id uuid;
begin
  if not public._is_tenant_company_admin(p_user, p_tenant_id) then
    raise exception 'not_authorised: only a company admin of this organisation can add an email domain' using errcode = '42501';
  end if;
  v_err := public.email_domain_rejection(v_domain);
  if v_err is not null then raise exception 'invalid_domain: %', v_err using errcode = '22023'; end if;
  -- Claims are serialised so two organisations cannot claim a domain and its subdomain at once (the
  -- unique index only covers the exact same domain).
  perform pg_advisory_xact_lock(hashtext('public.begin_tenant_email_domain'));
  if exists (select 1 from public.tenant_email_domains where tenant_id = p_tenant_id and removed_at is null) then
    raise exception 'domain_exists: remove the current email domain before adding another' using errcode = '23505';
  end if;
  if exists (select 1 from public.tenant_email_domains where domain = v_domain and removed_at is null) then
    raise exception 'domain_taken: that domain is already set up by another organisation' using errcode = '23505';
  end if;
  -- SES treats a subdomain of a verified domain as verified, so a parent or subdomain of a domain
  -- another organisation has VERIFIED is refused (in either direction). Pending claims do not block
  -- overlaps — otherwise one unverifiable claim (say of a short parent) would lock everyone else out;
  -- record_tenant_email_domain_status refuses to mark an overlapping domain verified instead.
  if exists (select 1 from public.tenant_email_domains o
              where o.removed_at is null and o.tenant_id <> p_tenant_id and (o.ever_verified or o.status = 'verified')
                and (v_domain like '%.' || o.domain or o.domain like '%.' || v_domain)) then
    raise exception 'domain_taken: that domain overlaps a domain another organisation has set up' using errcode = '23505';
  end if;
  -- A domain (or parent / subdomain) another organisation once verified may still carry that
  -- organisation's DKIM records, and SES can re-issue the same Easy DKIM tokens for a re-created
  -- identity in the same account — so the new claimant could verify without touching DNS. Refuse;
  -- platform support resolves a genuine change of ownership.
  if exists (select 1 from public.tenant_email_domains o
              where o.tenant_id <> p_tenant_id and o.ever_verified and o.transfer_released_at is null
                and (o.domain = v_domain or v_domain like '%.' || o.domain or o.domain like '%.' || v_domain)) then
    raise exception 'domain_previously_verified: that domain was verified by another organisation on this platform. A platform admin must confirm the new owner and release it (Tenant email domains) before it can be added' using errcode = '23505';
  end if;
  insert into public.tenant_email_domains (tenant_id, domain, mail_from_domain, from_name, from_local_part, reply_to,
                                           configuration_set, created_by)
  values (p_tenant_id, v_domain, 'mail.' || v_domain, nullif(trim(p_from_name), ''),
          lower(coalesce(nullif(trim(p_from_local_part), ''), 'hello')), nullif(lower(trim(p_reply_to)), ''),
          'pc-tenant-' || replace(p_tenant_id::text, '-', ''), p_user)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.begin_tenant_email_domain(uuid, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.begin_tenant_email_domain(uuid, text, uuid, text, text, text) to service_role;

-- Record what SES reported for the identity. Status is derived here, in one place.
create or replace function public.record_tenant_email_domain_status(
  p_domain_id uuid, p_dkim_status text, p_mail_from_status text, p_verified_for_sending boolean,
  p_dkim_tokens text[] default null, p_setup_error text default null)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare d public.tenant_email_domains%rowtype; v_dkim text := upper(coalesce(p_dkim_status, 'NOT_STARTED'));
  v_mf text := upper(coalesce(p_mail_from_status, 'NOT_STARTED')); v_status text;
begin
  if v_dkim not in ('NOT_STARTED', 'PENDING', 'SUCCESS', 'FAILED', 'TEMPORARY_FAILURE') then v_dkim := 'PENDING'; end if;
  if v_mf not in ('NOT_STARTED', 'PENDING', 'SUCCESS', 'FAILED', 'TEMPORARY_FAILURE') then v_mf := 'PENDING'; end if;
  select * into d from public.tenant_email_domains where id = p_domain_id for update;
  if not found or d.removed_at is not null then raise exception 'domain_not_found' using errcode = 'P0002'; end if;
  -- Verified = SES will sign and send for it (DKIM verified). A MAIL FROM still pending only means
  -- SPF alignment falls back to amazonses.com; DMARC still passes on DKIM. The UI shows it separately.
  v_status := case when v_dkim = 'SUCCESS' and coalesce(p_verified_for_sending, false) then 'verified'
                   when v_dkim = 'FAILED' then 'failed'
                   else 'pending' end;
  -- SES can report a domain verified because a PARENT domain is verified in the same account (or a
  -- parent claimant because of a subdomain's records). Never let one organisation's domain verify
  -- off another organisation's: if another tenant has verified an overlapping domain (and it has not
  -- been released for transfer), this one is not usable.
  if v_status = 'verified' and exists (
       select 1 from public.tenant_email_domains o
        where o.tenant_id <> d.tenant_id and (o.ever_verified or o.status = 'verified') and o.transfer_released_at is null
          and (o.domain = d.domain or d.domain like '%.' || o.domain or o.domain like '%.' || d.domain)) then
    v_status := 'failed';
    p_setup_error := 'This domain overlaps a domain another organisation on this platform has verified, so it cannot be used. Contact platform support.';
  end if;
  update public.tenant_email_domains
     set dkim_status = v_dkim, mail_from_status = v_mf,
         verified_for_sending = coalesce(p_verified_for_sending, false),
         dkim_tokens = coalesce(p_dkim_tokens, dkim_tokens),
         setup_error = p_setup_error,
         status = v_status,
         verified_at = case when v_status = 'verified' then coalesce(verified_at, now()) else null end,
         ever_verified = ever_verified or v_status = 'verified',
         -- Verified once → the claim never expires. (A claim past its expiry that verifies before the
         -- expiry sweep reaches it is kept: the sweep re-checks SES first.)
         claim_expires_at = case when ever_verified or v_status = 'verified' then null else claim_expires_at end,
         last_checked_at = now(), updated_at = now()
   where id = p_domain_id;
  return jsonb_build_object('status', v_status, 'dkim_status', v_dkim, 'mail_from_status', v_mf);
end $$;
revoke all on function public.record_tenant_email_domain_status(uuid, text, text, boolean, text[], text) from public, anon, authenticated;
grant execute on function public.record_tenant_email_domain_status(uuid, text, text, boolean, text[], text) to service_role;

-- Mark removed (history kept). Held mail of the tenant is discarded: there is no domain to resume.
create or replace function public.mark_tenant_email_domain_removed(p_domain_id uuid, p_user uuid)
returns void
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare d public.tenant_email_domains%rowtype;
begin
  select * into d from public.tenant_email_domains where id = p_domain_id for update;
  if not found or d.removed_at is not null then raise exception 'domain_not_found' using errcode = 'P0002'; end if;
  if not public._is_tenant_email_admin(p_user, d.tenant_id) then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  update public.tenant_email_domains set status = 'removed', removed_at = now(), removed_by = p_user, updated_at = now()
   where id = p_domain_id;
  perform public._decide_held_email(d.tenant_id, false, p_user, 'discarded: the sending domain was removed');
end $$;

-- Release (re-queue) or discard a tenant's open held mail. Internal.
create or replace function public._decide_held_email(p_tenant_id uuid, p_release boolean, p_user uuid, p_note text)
returns int
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare h record; n int := 0;
begin
  for h in select * from public.email_held_messages
            where tenant_id = p_tenant_id and released_at is null and discarded_at is null
            order by held_at for update
  loop
    if p_release then
      perform public.enqueue_email(h.queue_name, h.payload || jsonb_build_object('queued_at', now()));
      update public.email_held_messages set released_at = now(), decided_by = p_user where id = h.id;
      insert into public.email_send_log (message_id, template_name, recipient_email, status, error_message, tenant_id, idempotency_key, metadata)
      values (h.message_id, coalesce(h.payload->>'label', 'email'), coalesce(h.recipient, ''), 'pending', p_note,
              p_tenant_id, h.payload->>'idempotency_key', jsonb_build_object('held_id', h.id, 'released', true, 'tenant_id', p_tenant_id));
    else
      update public.email_held_messages set discarded_at = now(), decided_by = p_user where id = h.id;
      insert into public.email_send_log (message_id, template_name, recipient_email, status, error_message, tenant_id, metadata)
      values (h.message_id, coalesce(h.payload->>'label', 'email'), coalesce(h.recipient, ''), 'dlq', p_note,
              p_tenant_id, jsonb_build_object('held_id', h.id, 'discarded', true, 'tenant_id', p_tenant_id));
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public._decide_held_email(uuid, boolean, uuid, text) from public, anon, authenticated;
revoke all on function public.mark_tenant_email_domain_removed(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_tenant_email_domain_removed(uuid, uuid) to service_role;

-- ─────────────────────────────── admin RPCs (signed-in users) ───────────────────────────────
-- Default From name / local part / reply-to for the caller's own active domain.
create or replace function public.set_tenant_email_sender(p_from_name text, p_from_local_part text, p_reply_to text)
returns void
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); n int;
begin
  if v_tenant is null or not public._is_tenant_email_admin(v_uid, v_tenant) then
    raise exception 'not_authorised: only a company admin can change the sender' using errcode = '42501';
  end if;
  update public.tenant_email_domains
     set from_name = nullif(trim(p_from_name), ''),
         from_local_part = lower(coalesce(nullif(trim(p_from_local_part), ''), 'hello')),
         reply_to = nullif(lower(trim(p_reply_to)), ''),
         updated_at = now()
   where tenant_id = v_tenant and removed_at is null;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'no_domain: add an email domain first' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.set_tenant_email_sender(text, text, text) from public, anon;
grant execute on function public.set_tenant_email_sender(text, text, text) to authenticated;

-- Everything the Email domain page shows for the caller's tenant.
create or replace function public.get_tenant_email_domain()
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
  d public.tenant_email_domains%rowtype; r record; g record; v_held int;
begin
  if v_tenant is null or not public._is_tenant_email_admin(v_uid, v_tenant) then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  select * into d from public.tenant_email_domains where tenant_id = v_tenant and removed_at is null;
  select * into r from public._tenant_email_rates(v_tenant);
  -- What the reputation guard judges: the same window, but only since the last review / resume.
  select * into g from public._tenant_email_rates(v_tenant, d.resumed_at);
  select count(*) into v_held from public.email_held_messages
   where tenant_id = v_tenant and released_at is null and discarded_at is null;
  return jsonb_build_object(
    'domain', case when d.id is null then null else to_jsonb(d) end,
    'tenant_name', (select name from public.tenants where id = v_tenant),
    'sender_transactional', public.resolve_email_sender(v_tenant, 'transactional'),
    'sender_crm', public.resolve_email_sender(v_tenant, 'crm'),
    'held_count', v_held,
    -- Only the tenant's own company admins may add / re-add a domain (a platform admin may not).
    'can_claim', public._is_tenant_company_admin(v_uid, v_tenant),
    'stats', to_jsonb(r),
    'guard_stats', to_jsonb(g),
    'guard_since', case when d.resumed_at > now() - make_interval(days => r.window_days) then d.resumed_at end,
    'history', coalesce((select jsonb_agg(jsonb_build_object('domain', h.domain, 'created_at', h.created_at,
                                                             'removed_at', h.removed_at, 'status_at_removal', h.dkim_status,
                                                             'expired_at', h.expired_at)
                                          order by h.created_at desc)
                           from public.tenant_email_domains h where h.tenant_id = v_tenant and h.removed_at is not null), '[]'::jsonb));
end $$;
revoke all on function public.get_tenant_email_domain() from public, anon;
grant execute on function public.get_tenant_email_domain() to authenticated;

-- ─────────────────────────────── 3. reputation guard ───────────────────────────────
create or replace function public.evaluate_tenant_email_reputation(p_tenant_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare d public.tenant_email_domains%rowtype; r record; v_reason text; u record;
begin
  select * into d from public.tenant_email_domains where tenant_id = p_tenant_id and removed_at is null for update;
  if not found then
    select * into r from public._tenant_email_rates(p_tenant_id);
    return jsonb_build_object('paused', false, 'reason', 'no_domain', 'stats', to_jsonb(r));
  end if;
  -- After a review and resume, judge only what was sent since (see _tenant_email_rates).
  select * into r from public._tenant_email_rates(p_tenant_id, d.resumed_at);
  if d.paused_at is not null then return jsonb_build_object('paused', true, 'already', true, 'stats', to_jsonb(r)); end if;
  if not coalesce(r.over_threshold, false) then return jsonb_build_object('paused', false, 'stats', to_jsonb(r)); end if;

  v_reason := format('Automatic pause: over the last %s days%s, %s sent, hard-bounce rate %s%% (limit %s%%), complaint rate %s%% (limit %s%%).',
                     r.window_days,
                     case when d.resumed_at > now() - make_interval(days => r.window_days)
                          then ' (since the review on ' || to_char(d.resumed_at at time zone 'Australia/Sydney', 'DD Mon YYYY HH24:MI') || ')' else '' end,
                     r.sent,
                     round(coalesce(r.bounce_rate, 0) * 100, 2), round(r.bounce_rate_threshold * 100, 2),
                     round(coalesce(r.complaint_rate, 0) * 100, 3), round(r.complaint_rate_threshold * 100, 3));
  update public.tenant_email_domains
     set paused_at = now(), paused_auto = true, paused_reason = v_reason, paused_by = null,
         resumed_at = null, resumed_by = null, resume_note = null, updated_at = now()
   where id = d.id;

  -- notifications.tenant_id is NOT NULL and notifications are read by user_id, so a platform admin
  -- with no organisation of their own is notified under the paused tenant.
  for u in select distinct on (ur.user_id) ur.user_id, pr.tenant_id,
                  (ur.role = 'platform_admin') as is_platform
             from public.user_roles ur left join public.profiles pr on pr.id = ur.user_id
            where (ur.role = 'company_admin' and pr.tenant_id = p_tenant_id) or ur.role = 'platform_admin'
            order by ur.user_id, (ur.role = 'platform_admin') desc
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
    values (coalesce(u.tenant_id, p_tenant_id), u.user_id,
            'Email domain paused: ' || d.domain,
            v_reason || ' Campaign / CRM email is held; invoices and other one-to-one email go out from the platform address until a platform admin resumes the domain.',
            'warning', false,
            case when u.is_platform then '/admin/email-domains' else '/settings/email-domain' end);
  end loop;
  return jsonb_build_object('paused', true, 'reason', v_reason, 'stats', to_jsonb(r));
end $$;
revoke all on function public.evaluate_tenant_email_reputation(uuid) from public, anon, authenticated;
grant execute on function public.evaluate_tenant_email_reputation(uuid) to service_role;

create or replace function public.evaluate_all_tenant_email_reputation()
returns int
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare t uuid; n int := 0; j jsonb;
begin
  for t in select tenant_id from public.tenant_email_domains where removed_at is null and paused_at is null loop
    j := public.evaluate_tenant_email_reputation(t);
    if (j->>'paused')::boolean then n := n + 1; end if;
  end loop;
  return n;
end $$;
revoke all on function public.evaluate_all_tenant_email_reputation() from public, anon, authenticated;
grant execute on function public.evaluate_all_tenant_email_reputation() to service_role;

-- ses-sns-events: record a permanent bounce / complaint, attribute it to the tenant that sent it, and
-- evaluate that tenant. Attribution: the SES MessageId we stored on the 'sent' row; otherwise the
-- tenant_id message tag (set by process-email-queue; SNS signature already verified). Idempotent per
-- (SES message, recipient, kind) so an SNS redelivery does not inflate the rates.
create or replace function public.record_email_feedback(
  p_ses_message_id text, p_kind text, p_recipients text[], p_metadata jsonb default '{}'::jsonb, p_tag_tenant text default null)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_status text; v_email text; v_new int := 0; v_eval jsonb;
begin
  if p_kind not in ('bounce', 'complaint') then raise exception 'record_email_feedback: kind must be bounce or complaint' using errcode = '22023'; end if;
  v_status := case when p_kind = 'bounce' then 'bounced' else 'complained' end;
  if p_ses_message_id is not null then
    select l.tenant_id into v_tenant from public.email_send_log l
     where l.provider_message_id = p_ses_message_id and l.status = 'sent' and l.tenant_id is not null limit 1;
  end if;
  if v_tenant is null and p_tag_tenant ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select id into v_tenant from public.tenants where id = p_tag_tenant::uuid;
  end if;
  foreach v_email in array coalesce(p_recipients, '{}') loop
    v_email := lower(trim(v_email));
    continue when v_email = '';
    if not exists (select 1 from public.email_send_log
                    where status = v_status and recipient_email = v_email
                      and message_id is not distinct from p_ses_message_id) then
      insert into public.email_send_log (message_id, provider_message_id, template_name, recipient_email, status, metadata, tenant_id)
      values (p_ses_message_id, p_ses_message_id, 'ses-feedback', v_email, v_status, coalesce(p_metadata, '{}'::jsonb), v_tenant);
      v_new := v_new + 1;
    end if;
  end loop;
  if v_tenant is not null and v_new > 0 then v_eval := public.evaluate_tenant_email_reputation(v_tenant); end if;
  return jsonb_build_object('tenant_id', v_tenant, 'recorded', v_new, 'evaluation', v_eval);
end $$;
revoke all on function public.record_email_feedback(text, text, text[], jsonb, text) from public, anon, authenticated;
grant execute on function public.record_email_feedback(text, text, text[], jsonb, text) to service_role;

-- ─────────────────────────────── 4. platform admin ───────────────────────────────
create or replace function public.platform_tenant_email_domains()
returns table (domain_id uuid, tenant_id uuid, tenant_name text, domain text, status text, dkim_status text,
               mail_from_status text, last_checked_at timestamptz, paused_at timestamptz, paused_auto boolean,
               paused_reason text, sent_7d bigint, hard_bounces_7d bigint, complaints_7d bigint,
               bounce_rate numeric, complaint_rate numeric, held_count bigint, created_at timestamptz,
               claim_expires_at timestamptz)
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  return query
  select d.id, d.tenant_id, t.name, d.domain, d.status, d.dkim_status, d.mail_from_status, d.last_checked_at,
         d.paused_at, d.paused_auto, d.paused_reason, r.sent, r.hard_bounces, r.complaints, r.bounce_rate, r.complaint_rate,
         (select count(*) from public.email_held_messages h
           where h.tenant_id = d.tenant_id and h.released_at is null and h.discarded_at is null),
         d.created_at, d.claim_expires_at
    from public.tenant_email_domains d
    join public.tenants t on t.id = d.tenant_id
    cross join lateral public._tenant_email_rates(d.tenant_id) r
   where d.removed_at is null
   order by (d.paused_at is null), t.name;
end $$;
revoke all on function public.platform_tenant_email_domains() from public, anon;
grant execute on function public.platform_tenant_email_domains() to authenticated;

create or replace function public.pause_tenant_email_domain(p_domain_id uuid, p_reason text)
returns void
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare n int;
begin
  if not public.has_role(auth.uid(), 'platform_admin') then raise exception 'not_authorised' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_required' using errcode = '22023'; end if;
  update public.tenant_email_domains
     set paused_at = now(), paused_auto = false, paused_reason = trim(p_reason), paused_by = auth.uid(),
         resumed_at = null, resumed_by = null, resume_note = null, updated_at = now()
   where id = p_domain_id and removed_at is null and paused_at is null;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'not_pausable: domain not found, removed or already paused' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.pause_tenant_email_domain(uuid, text) from public, anon;
grant execute on function public.pause_tenant_email_domain(uuid, text) to authenticated;

-- Resume after review. p_release_held: true re-queues the held CRM mail, false discards it.
create or replace function public.resume_tenant_email_domain(p_domain_id uuid, p_note text, p_release_held boolean)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare d public.tenant_email_domains%rowtype; n int;
begin
  if not public.has_role(auth.uid(), 'platform_admin') then raise exception 'not_authorised' using errcode = '42501'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'note_required: record what was reviewed' using errcode = '22023'; end if;
  if p_release_held is null then raise exception 'decision_required: release or discard the held email' using errcode = '22023'; end if;
  select * into d from public.tenant_email_domains where id = p_domain_id and removed_at is null for update;
  if not found or d.paused_at is null then raise exception 'not_paused' using errcode = 'P0002'; end if;
  update public.tenant_email_domains
     set paused_at = null, resumed_at = now(), resumed_by = auth.uid(), resume_note = trim(p_note), updated_at = now()
   where id = d.id;
  n := public._decide_held_email(d.tenant_id, p_release_held, auth.uid(),
         case when p_release_held then 'released after deliverability review' else 'discarded after deliverability review' end);
  return jsonb_build_object('resumed', true, 'held_released', case when p_release_held then n else 0 end,
                            'held_discarded', case when p_release_held then 0 else n end);
end $$;
revoke all on function public.resume_tenant_email_domain(uuid, text, boolean) from public, anon;
grant execute on function public.resume_tenant_email_domain(uuid, text, boolean) to authenticated;

-- Change of ownership: a domain another organisation once verified cannot be claimed (its DNS may
-- still carry that organisation's DKIM records). After confirming the new owner, a platform admin
-- releases the removed history rows for the domain (and its parent / subdomains); nothing is deleted.
create or replace function public.release_email_domain_for_transfer(p_domain text, p_note text)
returns int
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_domain text := lower(trim(coalesce(p_domain, ''))); n int;
begin
  if not public.has_role(auth.uid(), 'platform_admin') then raise exception 'not_authorised' using errcode = '42501'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'note_required: record how the new owner was confirmed' using errcode = '22023'; end if;
  if exists (select 1 from public.tenant_email_domains o
              where o.removed_at is null
                and (o.domain = v_domain or v_domain like '%.' || o.domain or o.domain like '%.' || v_domain)) then
    raise exception 'domain_active: that domain (or a parent / subdomain) is still set up by an organisation — remove it first' using errcode = '23505';
  end if;
  update public.tenant_email_domains o
     set transfer_released_at = now(), transfer_released_by = auth.uid(), transfer_note = trim(p_note), updated_at = now()
   where o.removed_at is not null and o.ever_verified and o.transfer_released_at is null
     and (o.domain = v_domain or v_domain like '%.' || o.domain or o.domain like '%.' || v_domain);
  get diagnostics n = row_count;
  if n = 0 then raise exception 'nothing_to_release: no removed, previously verified record of that domain' using errcode = 'P0002'; end if;
  return n;
end $$;
revoke all on function public.release_email_domain_for_transfer(text, text) from public, anon;
grant execute on function public.release_email_domain_for_transfer(text, text) to authenticated;

-- ─────────────────────────────── 5. claim expiry ───────────────────────────────
-- Company admins of a tenant (the only people told about claim expiry: they are the only ones who can
-- act on it — publish DNS, or re-add the domain).
create or replace function public._notify_tenant_company_admins(p_tenant_id uuid, p_title text, p_message text, p_type text)
returns int
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare u record; n int := 0;
begin
  for u in select distinct ur.user_id
             from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
            where ur.role = 'company_admin' and pr.tenant_id = p_tenant_id
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
    values (p_tenant_id, u.user_id, p_title, p_message, p_type, false, '/settings/email-domain');
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public._notify_tenant_company_admins(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public._notify_tenant_company_admins(uuid, text, text, text) to service_role;

-- Claims due to expire, by the DATABASE clock (the edge function deletes their SES resources, then
-- calls expire_tenant_email_domain, which applies the same rule — so the two never disagree).
create or replace function public.tenant_email_domains_due_for_expiry(p_limit int default 100)
returns table (id uuid, tenant_id uuid, domain text, mail_from_domain text, configuration_set text, status text,
               dkim_tokens text[], claim_expires_at timestamptz)
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select d.id, d.tenant_id, d.domain, d.mail_from_domain, d.configuration_set, d.status, d.dkim_tokens, d.claim_expires_at
    from public.tenant_email_domains d
   where d.removed_at is null and not d.ever_verified and d.claim_expires_at <= now()
   order by d.claim_expires_at
   limit greatest(coalesce(p_limit, 100), 1);
$$;
revoke all on function public.tenant_email_domains_due_for_expiry(int) from public, anon, authenticated;
grant execute on function public.tenant_email_domains_due_for_expiry(int) to service_role;

-- Mark an expired claim removed (history kept, expired_at set). Called by the edge function ONLY after
-- Amazon SES confirmed the identity and configuration set are gone. Raises if the claim is not due
-- (never before claim_expires_at; never for a domain that has verified), so nothing is reported as
-- expired that was not.
create or replace function public.expire_tenant_email_domain(p_domain_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare d public.tenant_email_domains%rowtype; v_discarded int; v_notified int;
begin
  select * into d from public.tenant_email_domains where id = p_domain_id for update;
  if not found or d.removed_at is not null then raise exception 'domain_not_found' using errcode = 'P0002'; end if;
  if d.ever_verified or d.claim_expires_at is null then
    raise exception 'not_expirable: % has verified, so its claim does not expire', d.domain using errcode = '22023';
  end if;
  if d.claim_expires_at > now() then
    raise exception 'not_expired: the claim on % expires at %', d.domain, d.claim_expires_at using errcode = '22023';
  end if;
  update public.tenant_email_domains
     set status = 'removed', removed_at = now(), removed_by = null, expired_at = now(), updated_at = now()
   where id = d.id;
  v_discarded := public._decide_held_email(d.tenant_id, false, null, 'discarded: the unverified email domain claim expired');
  v_notified := public._notify_tenant_company_admins(d.tenant_id,
    'Email domain claim expired: ' || d.domain,
    d.domain || ' was not verified within 7 days of being added, so it has been removed from Amazon SES. Your '
      || 'organisation''s email goes from the platform address. A company admin can add the domain again from '
      || 'Settings → Email domain (it then has another 7 days to verify; the DNS records may change).',
    'warning');
  return jsonb_build_object('expired', true, 'domain', d.domain, 'held_discarded', v_discarded, 'notified', v_notified);
end $$;
revoke all on function public.expire_tenant_email_domain(uuid) from public, anon, authenticated;
grant execute on function public.expire_tenant_email_domain(uuid) to service_role;

-- A day before a claim expires, tell the tenant's company admins (once per claim). Pure SQL: hourly
-- pg_cron job below.
create or replace function public.warn_expiring_tenant_email_domains()
returns int
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare d record; n int := 0;
begin
  for d in select * from public.tenant_email_domains
            where removed_at is null and not ever_verified and expiry_warned_at is null
              and claim_expires_at > now() and claim_expires_at <= now() + interval '24 hours'
            for update skip locked
  loop
    perform public._notify_tenant_company_admins(d.tenant_id,
      'Email domain claim expires soon: ' || d.domain,
      d.domain || ' has not been verified. Unless Amazon SES verifies it by '
        || to_char(d.claim_expires_at at time zone 'Australia/Sydney', 'DD Mon YYYY HH24:MI') || ' (Sydney time), the claim '
        || 'expires and the domain is removed. Publish the DNS records shown in Settings → Email domain, then use Check status.',
      'warning');
    update public.tenant_email_domains set expiry_warned_at = now(), updated_at = now() where id = d.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.warn_expiring_tenant_email_domains() from public, anon, authenticated;
grant execute on function public.warn_expiring_tenant_email_domains() to service_role;

-- ─────────────────────────────── schedules ───────────────────────────────
-- Status refresh for pending domains, and a daily re-check of verified ones so a domain whose DKIM
-- records were removed drops back to the platform sender instead of failing every send (SES lookups happen in the edge function, so the cron calls it
-- with the vault service-role key — the same pattern as drain_email_queue / load-public-holidays;
-- the same call removes expired unverified claims from SES and then marks them expired), an hourly
-- expiry warning, and an hourly reputation sweep (rates also fall when old sends age out of the window).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'refresh-tenant-email-domains') then
      perform cron.unschedule('refresh-tenant-email-domains');
    end if;
    perform cron.schedule('refresh-tenant-email-domains', '*/30 * * * *', $cmd$
      SELECT net.http_post(
        url := COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
          'https://vdvjthiuabourrnhmgjr.supabase.co'
        ) || '/functions/v1/tenant-email-domain',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || COALESCE(
            (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1), '')
        ),
        body := '{"action":"refresh_pending"}'::jsonb,
        timeout_milliseconds := 60000
      )
      WHERE EXISTS (SELECT 1 FROM public.tenant_email_domains
                     WHERE removed_at IS NULL
                       AND (status = 'pending'
                            OR (NOT ever_verified AND claim_expires_at <= now())
                            OR (status = 'verified' AND coalesce(last_checked_at, created_at) < now() - interval '24 hours')));
    $cmd$);
    if exists (select 1 from cron.job where jobname = 'warn-expiring-tenant-email-domains') then
      perform cron.unschedule('warn-expiring-tenant-email-domains');
    end if;
    perform cron.schedule('warn-expiring-tenant-email-domains', '41 * * * *',
                          'select public.warn_expiring_tenant_email_domains();');
    if exists (select 1 from cron.job where jobname = 'evaluate-tenant-email-reputation') then
      perform cron.unschedule('evaluate-tenant-email-reputation');
    end if;
    perform cron.schedule('evaluate-tenant-email-reputation', '23 * * * *',
                          'select public.evaluate_all_tenant_email_reputation();');
  end if;
end $$;

select public._attach_auditor_write_block();
