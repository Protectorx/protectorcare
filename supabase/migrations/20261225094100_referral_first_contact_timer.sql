-- R03: a referral register, and the timer that says a referred person is contacted within 3 business days (or the
-- referral declined within that time), with reminders to the managers and a report.
--
-- The rule (MyCareSpace provider code of conduct; the same expectation runs through NDIS practice): a provider
-- contacts a person referred to it within 3 business days, or declines the referral within that time, and keeps to the
-- person's written contact preferences.
--
-- The register (client_referrals, with client_referral_events as its history):
--   * one row per referral the organisation receives: who referred (self, family or carer, support coordinator, LAC or
--     NDIA, My Aged Care, hospital or health service, GP or allied health, another provider, the organisation's web
--     form), the person and how they want to be contacted, the services and funding asked about;
--   * a participant_referral or ndis_intake form submission makes one by itself (source 'web_form'), received when it
--     was submitted; staff log the others (phone, email, letter) with when they arrived;
--   * received_on is the organisation's local day it arrived and due_on is the third business day after it (Monday to
--     Friday, skipping the organisation's public holidays: its state's, with its own additions and removals, from
--     tenant_holiday_dates). The first business day after arrival is day 1, so a referral that arrives on a Saturday
--     is due on Wednesday, as one that arrives on Friday is;
--   * the referral follows the Submissions Inbox: converting its submission to a client links that client
--     (convert_submission_to_client now records the client on the submission, and converts only the caller's own
--     organisation's submissions); rejecting the submission declines the referral as rejected in the inbox (spam, a
--     duplicate: not an answer, so it stays out of the on-time figures), and reopening the submission reopens it;
--   * status new -> contacted (the first contact: when, how, by whom) -> accepted (it became a client or a waitlist
--     entry); declined (with a reason) or withdrawn from new or contacted; a decided referral can be reopened;
--   * the timer stops at the first contact, or at a decline made before any contact (responded_at, responded_on):
--     on time when responded_on <= due_on; a referral withdrawn after its due day with no contact counts as missed;
--   * the organisation's staff (is_tenant_staff, like the waitlist and the intake pipeline) write it through the
--     functions below; office readers read it; no one else sees it;
--   * a daily job tells the managers once on the day a new referral's first contact falls due and once when it is
--     overdue; referral_first_contact_report() gives the on-time numbers for a period, by source.
--
-- Submissions made before this migration are not copied into the register (they would all arrive overdue).

-- ---- 1. tables ------------------------------------------------------------------------------------------------------
create table if not exists public.client_referrals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source text not null constraint client_referrals_source_ck check (source in (
    'web_form', 'self', 'family_carer', 'support_coordinator', 'lac_ndia', 'my_aged_care', 'hospital_health',
    'gp_allied_health', 'other_provider', 'other')),
  submission_id uuid constraint client_referrals_submission_uk unique,
  received_at timestamptz not null,
  received_on date not null,
  due_on date not null,
  referrer_name text constraint client_referrals_referrer_name_ck check (length(referrer_name) <= 200),
  referrer_org text constraint client_referrals_referrer_org_ck check (length(referrer_org) <= 200),
  referrer_phone text constraint client_referrals_referrer_phone_ck check (length(referrer_phone) <= 40),
  referrer_email text constraint client_referrals_referrer_email_ck check (length(referrer_email) <= 200),
  person_name text not null constraint client_referrals_person_name_ck check (length(btrim(person_name)) between 1 and 200),
  person_phone text constraint client_referrals_person_phone_ck check (length(person_phone) <= 40),
  person_email text constraint client_referrals_person_email_ck check (length(person_email) <= 200),
  contact_preferences text constraint client_referrals_contact_preferences_ck check (length(contact_preferences) <= 1000),
  funding text not null default 'unknown' constraint client_referrals_funding_ck
    check (funding in ('ndis', 'aged_care', 'private', 'other', 'unknown')),
  services text[] not null default '{}' constraint client_referrals_services_ck check (services <@ array[
    'personal_care', 'community_access', 'domestic_assistance', 'transport', 'nursing', 'allied_health',
    'supported_independent_living', 'respite', 'support_coordination', 'other']::text[]),
  suburb text constraint client_referrals_suburb_ck check (length(suburb) <= 100),
  postcode text constraint client_referrals_postcode_ck check (postcode ~ '^[0-9]{4}$'),
  notes text constraint client_referrals_notes_ck check (length(notes) <= 4000),
  status text not null default 'new' constraint client_referrals_status_ck
    check (status in ('new', 'contacted', 'accepted', 'declined', 'withdrawn')),
  first_contact_at timestamptz,
  first_contact_method text constraint client_referrals_first_contact_method_ck
    check (first_contact_method in ('phone', 'sms', 'email', 'in_person', 'video', 'other')),
  first_contact_by uuid,
  first_contact_note text constraint client_referrals_first_contact_note_ck check (length(first_contact_note) <= 2000),
  responded_at timestamptz,
  responded_on date,
  decided_at timestamptz,
  decided_by uuid,
  decline_reason text constraint client_referrals_decline_reason_ck check (decline_reason in (
    'no_capacity', 'outside_service_area', 'service_not_offered', 'not_eligible', 'unable_to_contact',
    'person_declined', 'referred_elsewhere', 'other', 'rejected_in_inbox')),
  decision_note text constraint client_referrals_decision_note_ck check (length(decision_note) <= 2000),
  client_id uuid references public.clients(id) on delete set null,
  waitlist_id uuid references public.client_waitlist(id) on delete set null,
  last_alert text constraint client_referrals_last_alert_ck check (last_alert in ('due', 'overdue')),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_referrals_due_ck check (due_on > received_on),
  constraint client_referrals_contact_ck check ((first_contact_at is null) = (first_contact_method is null)),
  constraint client_referrals_contacted_ck check (status in ('new', 'declined', 'withdrawn') or first_contact_at is not null),
  constraint client_referrals_new_ck check (status <> 'new' or first_contact_at is null),
  constraint client_referrals_responded_ck check ((responded_at is null) = (responded_on is null)),
  constraint client_referrals_decided_ck check ((status in ('accepted', 'declined', 'withdrawn')) = (decided_at is not null)),
  constraint client_referrals_declined_ck check ((status = 'declined') = (decline_reason is not null)),
  constraint client_referrals_web_form_ck check ((source = 'web_form') = (submission_id is not null))
);
create index if not exists client_referrals_open_idx on public.client_referrals (tenant_id, status, due_on);
create index if not exists client_referrals_received_idx on public.client_referrals (tenant_id, received_on);
create index if not exists client_referrals_alert_idx on public.client_referrals (due_on) where status = 'new';

comment on table public.client_referrals is
  'Referrals the organisation received, with the 3-business-day first-contact timer. Written by staff through the referral_* functions; web-form referrals arrive by themselves.';
comment on column public.client_referrals.received_on is 'The organisation''s local day the referral arrived.';
comment on column public.client_referrals.due_on is 'The last day for the first contact (or a decline): 3 business days after received_on, in the organisation''s state.';
comment on column public.client_referrals.responded_at is 'What stopped the timer: the first contact, or a decline made before any contact.';
comment on column public.client_referrals.contact_preferences is 'How the person asked to be contacted, in their words (binding).';
comment on column public.client_referrals.submission_id is 'The participant_referral or ndis_intake form submission it came from (a plain id).';
comment on column public.client_referrals.last_alert is 'The reminder run_referral_first_contact_cycle() last sent: due (on the due day) or overdue.';

create table if not exists public.client_referral_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  referral_id uuid not null references public.client_referrals(id) on delete cascade,
  kind text not null constraint client_referral_events_kind_ck
    check (kind in ('received', 'updated', 'first_contact', 'contact', 'linked', 'accepted', 'declined', 'withdrawn', 'reopened')),
  note text constraint client_referral_events_note_ck check (length(note) <= 2000),
  contact_method text constraint client_referral_events_contact_method_ck
    check (contact_method in ('phone', 'sms', 'email', 'in_person', 'video', 'other')),
  contacted_at timestamptz,
  decline_reason text,
  client_id uuid,
  waitlist_id uuid,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists client_referral_events_referral_idx on public.client_referral_events (referral_id, created_at);

comment on table public.client_referral_events is
  'The history of a referral: received, details changed, each contact, the decision and any reopening, by whom and when. Only grows.';

-- ---- 2. guards ------------------------------------------------------------------------------------------------------
-- A referral keeps its organisation, source, form submission and arrival (so the timer cannot be moved); a client or
-- waitlist entry it names is the organisation's.
create or replace function public.tg_client_referral_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.tenant_id, new.source, new.submission_id, new.received_at, new.received_on, new.due_on, new.created_at, new.created_by)
       is distinct from (old.tenant_id, old.source, old.submission_id, old.received_at, old.received_on, old.due_on, old.created_at, old.created_by) then
      raise exception 'a referral keeps its organisation, source and arrival' using errcode = '55000';
    end if;
  end if;
  if new.client_id is not null and (tg_op = 'INSERT' or new.client_id is distinct from old.client_id)
     and not exists (select 1 from public.clients c where c.id = new.client_id and c.tenant_id = new.tenant_id and c.deleted_at is null) then
    raise exception 'the client is not in this organisation' using errcode = '42501';
  end if;
  if new.waitlist_id is not null and (tg_op = 'INSERT' or new.waitlist_id is distinct from old.waitlist_id)
     and not exists (select 1 from public.client_waitlist w where w.id = new.waitlist_id and w.tenant_id = new.tenant_id) then
    raise exception 'the waitlist entry is not in this organisation' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.tg_client_referral_guard() from public, anon, authenticated;

drop trigger if exists trg_client_referrals_guard on public.client_referrals;
create trigger trg_client_referrals_guard before insert or update on public.client_referrals
  for each row execute function public.tg_client_referral_guard();

-- The history only grows: no update, and a delete only with its referral (the cascade, which runs after the referral
-- row is gone).
create or replace function public.tg_client_referral_events_append_only()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception 'client_referral_events is history and is not truncated' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'client_referral_events is history and does not change' using errcode = '55000';
  end if;
  if exists (select 1 from public.client_referrals r where r.id = old.referral_id) then
    raise exception 'client_referral_events is history and goes only with its referral' using errcode = '55000';
  end if;
  return old;
end $$;
revoke all on function public.tg_client_referral_events_append_only() from public, anon, authenticated;

drop trigger if exists trg_client_referral_events_append_only on public.client_referral_events;
create trigger trg_client_referral_events_append_only before update or delete on public.client_referral_events
  for each row execute function public.tg_client_referral_events_append_only();
drop trigger if exists trg_client_referral_events_no_truncate on public.client_referral_events;
create trigger trg_client_referral_events_no_truncate before truncate on public.client_referral_events
  for each statement execute function public.tg_client_referral_events_append_only();

-- ---- 3. who sees what -----------------------------------------------------------------------------------------------
alter table public.client_referrals enable row level security;
alter table public.client_referral_events enable row level security;

do $$
declare t text;
begin
  foreach t in array array['client_referrals', 'client_referral_events'] loop
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

drop policy if exists client_referrals_read on public.client_referrals;
create policy client_referrals_read on public.client_referrals for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public.is_tenant_staff(auth.uid())) or (select public._worker_scope_office_reader())));
comment on policy client_referrals_read on public.client_referrals is
  'The organisation''s staff and office readers read its referrals; no one else does.';

drop policy if exists client_referral_events_read on public.client_referral_events;
create policy client_referral_events_read on public.client_referral_events for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and exists (select 1 from public.client_referrals r where r.id = client_referral_events.referral_id));
comment on policy client_referral_events_read on public.client_referral_events is
  'Readable exactly when its referral is (client_referrals_read).';

-- ---- 4. the clock ---------------------------------------------------------------------------------------------------
-- The organisation's local day of a moment.
create or replace function public._referral_local_day(_tenant uuid, _at timestamptz)
returns date
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select (_at at time zone coalesce(public.tenant_tz(_tenant), 'Australia/Sydney'))::date
$$;
revoke all on function public._referral_local_day(uuid, timestamptz) from public, anon, authenticated;

-- The last day for the first contact: the third business day after the day it arrived, on the organisation's calendar
-- (its state's public holidays, with its own additions and removals). Plain dates: no time zone is involved.
create or replace function public._referral_due_on(_tenant uuid, _received_on date)
returns date
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_holidays date[] := coalesce(public.tenant_holiday_dates(_tenant, _received_on, _received_on + 60), '{}'::date[]);
        v_d date := _received_on; v_left int := 3;
begin
  if _received_on is null then
    return null;
  end if;
  while v_left > 0 loop
    v_d := v_d + 1;
    if extract(isodow from v_d) < 6 and not (v_d = any (v_holidays)) then
      v_left := v_left - 1;
    end if;
  end loop;
  return v_d;
end $$;
revoke all on function public._referral_due_on(uuid, date) from public, anon, authenticated;

-- Business days after _from up to and including _to (0 when _to is not after _from), given the holidays (looked up
-- once by the caller, tenant_holiday_dates).
create or replace function public._referral_business_days(_holidays date[], _from date, _to date)
returns integer
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select count(*)::int
    from generate_series(1, greatest(_to - _from, 0)) i
   where extract(isodow from _from + i) < 6 and not ((_from + i) = any (coalesce(_holidays, '{}'::date[])))
$$;
revoke all on function public._referral_business_days(date[], date, date) from public, anon, authenticated;

-- the caller's organisation, when the caller is its staff (not an auditor or office reader)
create or replace function public._referral_gate()
returns uuid
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null or not public.is_tenant_staff(auth.uid()) or public.current_user_is_auditor()
     or public._worker_scope_office_reader() then
    raise exception 'only a manager or administrator manages referrals' using errcode = '42501';
  end if;
  return v_tenant;
end $$;
revoke all on function public._referral_gate() from public, anon, authenticated;

-- a referral of the caller's organisation, locked for a change
create or replace function public._referral_load(_tenant uuid, _id uuid)
returns public.client_referrals
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.client_referrals;
begin
  select * into r from public.client_referrals where id = _id and tenant_id = _tenant for update;
  if r.id is null then
    raise exception 'referral not found' using errcode = '42704';
  end if;
  return r;
end $$;
revoke all on function public._referral_load(uuid, uuid) from public, anon, authenticated;

-- ---- 5. web-form referrals arrive by themselves ---------------------------------------------------------------------
-- A participant_referral (a professional or family member refers someone) or ndis_intake (the person or someone for
-- them applies) submission becomes a referral, received when it was submitted. The submission is never refused
-- because of this: what the public typed is trimmed to the register's limits, and a failure is logged, not raised.
create or replace function public.tg_form_submission_referral()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  p jsonb := coalesce(new.payload, '{}'::jsonb);
  r public.client_referrals;
  v_for text;
  -- the text of a payload field, trimmed and cut to a length (null when empty)
  f_name text; f_org text; f_phone text; f_email text; f_person text; f_notes text;
begin
  begin
  if jsonb_typeof(p) <> 'object' then p := '{}'::jsonb; end if;
  r.id := gen_random_uuid();
  r.tenant_id := new.tenant_id;
  r.source := 'web_form';
  r.submission_id := new.id;
  r.received_at := coalesce(new.submitted_at, now());
  r.received_on := public._referral_local_day(new.tenant_id, r.received_at);
  r.due_on := public._referral_due_on(new.tenant_id, r.received_on);
  r.status := 'new';
  r.funding := case lower(coalesce(p->>'segment', '')) when 'ndis' then 'ndis' when 'aged_care' then 'aged_care'
                  else case when new.form_type::text = 'ndis_intake' then 'ndis' else 'unknown' end end;
  r.services := '{}';
  r.created_at := now();
  r.updated_at := now();
  if new.form_type::text = 'participant_referral' then
    r.person_name := left(nullif(btrim(coalesce(p->>'participant_name', p->>'name', '')), ''), 200);
    r.referrer_name := left(nullif(btrim(coalesce(p->>'referrer_name', '')), ''), 200);
    r.referrer_org := left(nullif(btrim(coalesce(p->>'organisation', p->>'referrer_organisation', '')), ''), 200);
    r.referrer_phone := left(nullif(btrim(coalesce(p->>'phone', '')), ''), 40);
    r.referrer_email := left(nullif(lower(btrim(coalesce(p->>'email', ''))), ''), 200);
    r.notes := left(nullif(btrim(concat_ws(E'\n', nullif(btrim(coalesce(p->>'support_needs', '')), ''),
                                           nullif(btrim(coalesce(p->>'note', '')), ''))), ''), 4000);
  else
    r.person_name := left(nullif(btrim(coalesce(nullif(btrim(coalesce(p->>'first_name', '') || ' ' || coalesce(p->>'last_name', '')), ''),
                                                p->>'preferred_name', '')), ''), 200);
    r.person_phone := left(nullif(btrim(coalesce(p->>'phone', '')), ''), 40);
    r.person_email := left(nullif(lower(btrim(coalesce(p->>'email', ''))), ''), 200);
    v_for := nullif(btrim(coalesce(p->>'completing_for', '')), '');
    if v_for is not null and v_for <> 'Participant' then
      r.referrer_name := left(nullif(btrim(coalesce(p->>'contact_person', '')), ''), 200);
    end if;
    -- what the person wrote about being contacted (the form's own default choices are not preferences)
    r.contact_preferences := left(nullif(btrim(concat_ws('; ',
                               case when nullif(btrim(coalesce(p->>'contact_person', '')), '') is not null
                                    then 'Contact person: ' || btrim(p->>'contact_person') end,
                               case when coalesce(p->>'requires_interpreter', '') ilike 'yes' then 'Needs an interpreter' end,
                               case when coalesce(p->>'has_guardian', '') ilike 'yes' then 'Has a guardian' end,
                               nullif(btrim(coalesce(p->>'appointment_info', '')), ''))), ''), 1000);
    r.notes := left(nullif(btrim(concat_ws(E'\n', nullif(btrim(coalesce(p->>'primary_service', '')), ''),
                                           nullif(btrim(coalesce(p->>'conditions', '')), ''),
                                           case when nullif(btrim(coalesce(p->>'consultation_type', '')), '') is not null
                                                then 'Consultation: ' || btrim(p->>'consultation_type') end,
                                           nullif(btrim(coalesce(p->>'reception_notes', '')), ''))), ''), 4000);
  end if;
  r.person_name := coalesce(r.person_name, 'Name not given');
  -- a signed-in client who sent the form is already its client record
  if new.participant_id is not null
     and exists (select 1 from public.clients c where c.id = new.participant_id and c.tenant_id = new.tenant_id and c.deleted_at is null) then
    r.client_id := new.participant_id;
  end if;
    insert into public.client_referrals select r.*;
    insert into public.client_referral_events (tenant_id, referral_id, kind, note)
    values (r.tenant_id, r.id, 'received', 'From the ' || replace(new.form_type::text, '_', ' ') || ' form');
  exception when unique_violation then
    null;  -- this submission already has its referral
  when others then
    raise warning 'R03: the referral for form submission % was not recorded: %', new.id, sqlerrm;
    -- the managers hear of it, so the referral is still followed up (and this can never refuse the submission)
    begin
      perform public._notify_tenant_managers(new.tenant_id, 'A web referral was not added to the register',
                'A ' || replace(new.form_type::text, '_', ' ') || ' submission arrived but could not be added to Referrals. '
                || 'Open it in the Submissions Inbox and log the referral by hand.', 'warning', '/admin/submissions');
    exception when others then
      raise warning 'R03: the managers were not told either: %', sqlerrm;
    end;
  end;
  return null;
end $$;
revoke all on function public.tg_form_submission_referral() from public, anon, authenticated;

drop trigger if exists trg_form_submissions_referral on public.form_submissions;
create trigger trg_form_submissions_referral after insert on public.form_submissions
  for each row when (new.form_type::text in ('participant_referral', 'ndis_intake'))
  execute function public.tg_form_submission_referral();

-- The referral follows the Submissions Inbox: converting the submission to a client (convert_submission_to_client sets
-- participant_id) links that client to a referral still open; rejecting the submission declines it (a decline answers
-- the referral). Accepting stays a staff step, after the first contact. Never refuses the submission's change.
create or replace function public.tg_form_submission_referral_follow()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r public.client_referrals;
begin
  begin
    select * into r from public.client_referrals where submission_id = new.id for update;
    if r.id is null then
      return null;
    end if;
    -- reopened in the inbox: a referral the inbox had rejected waits again (for its first contact, if there was none)
    if old.status = 'rejected' and new.status is distinct from 'rejected'
       and r.status = 'declined' and r.decline_reason = 'rejected_in_inbox' then
      update public.client_referrals
         set status = case when first_contact_at is null then 'new' else 'contacted' end,
             decided_at = null, decided_by = null, decision_note = null, decline_reason = null,
             last_alert = case when first_contact_at is null then null else last_alert end, updated_by = auth.uid()
       where id = r.id
      returning * into r;
      insert into public.client_referral_events (tenant_id, referral_id, kind, note, created_by)
      values (r.tenant_id, r.id, 'reopened', 'Reopened in the Submissions Inbox', auth.uid());
    end if;
    if r.status not in ('new', 'contacted') then
      return null;
    end if;
    if new.participant_id is not null and new.participant_id is distinct from old.participant_id and r.client_id is null
       and exists (select 1 from public.clients c where c.id = new.participant_id and c.tenant_id = r.tenant_id and c.deleted_at is null) then
      update public.client_referrals set client_id = new.participant_id, updated_by = auth.uid() where id = r.id;
      insert into public.client_referral_events (tenant_id, referral_id, kind, note, client_id, created_by)
      values (r.tenant_id, r.id, 'linked', 'Client record created from the submission', new.participant_id, auth.uid());
    end if;
    -- rejected in the inbox (spam, a duplicate, not a referral): decided, but not an answer to the person
    if new.status = 'rejected' and old.status is distinct from 'rejected' then
      update public.client_referrals
         set status = 'declined', decline_reason = 'rejected_in_inbox', decision_note = 'Rejected in the Submissions Inbox',
             decided_at = now(), decided_by = auth.uid(), client_id = null, waitlist_id = null, updated_by = auth.uid()
       where id = r.id;
      insert into public.client_referral_events (tenant_id, referral_id, kind, note, decline_reason, created_by)
      values (r.tenant_id, r.id, 'declined', 'Rejected in the Submissions Inbox', 'rejected_in_inbox', auth.uid());
    end if;
  exception when others then
    raise warning 'R03: the referral did not follow form submission %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.tg_form_submission_referral_follow() from public, anon, authenticated;

-- Converting a submission to a client: as before (the latest text, from 20261028150000_resync_function_text_to_repo),
-- except that it records the client on the submission, and finds only a submission of the caller's organisation (it
-- read any organisation's by its id).
CREATE OR REPLACE FUNCTION public.convert_submission_to_client(_submission_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.get_user_tenant_id(v_uid);
  v_sub      public.form_submissions;
  v_name     text;
  v_segment  text;
  v_client   uuid;
  v_consent  text;
  v_dob      date;
  v_cond     text;
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL OR NOT public.is_tenant_staff(v_uid) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  -- (only the caller's own organisation's submission: another's answers as one that does not exist)
  SELECT * INTO v_sub FROM public.form_submissions WHERE id = _submission_id AND tenant_id = v_tenant FOR UPDATE;
  IF v_sub.id IS NULL THEN RAISE EXCEPTION 'submission not found'; END IF;
  IF v_sub.form_type NOT IN ('ndis_intake','participant_referral') THEN
    RAISE EXCEPTION 'not a participant intake';
  END IF;

  v_name := COALESCE(
    NULLIF(btrim(v_sub.payload->>'name'), ''),
    NULLIF(btrim(concat_ws(' ', v_sub.payload->>'first_name', v_sub.payload->>'last_name')), ''),
    NULLIF(btrim(v_sub.payload->>'participant_name'), ''),
    'Unnamed participant'
  );

  v_segment := lower(btrim(coalesce(v_sub.payload->>'segment', '')));
  IF v_segment NOT IN ('ndis', 'aged_care') THEN
    IF v_sub.form_type = 'ndis_intake' THEN
      v_segment := 'ndis';
    ELSIF lower(concat_ws(' ',
            v_sub.payload->>'plan_type', v_sub.payload->>'primary_service',
            v_sub.payload->>'support_needs', v_sub.payload->>'description', v_sub.payload->>'note'))
          ~ '(aged care|home care package|\mhcp\M|support at home|my aged care|\mchsp\M)' THEN
      v_segment := 'aged_care';
    ELSE
      v_segment := 'ndis';
    END IF;
  END IF;

  -- A malformed date must not fail the whole conversion; the operator can correct it afterwards.
  BEGIN
    v_dob := NULLIF(btrim(v_sub.payload->>'date_of_birth'), '')::date;
  EXCEPTION WHEN OTHERS THEN v_dob := NULL;
  END;

  INSERT INTO public.clients (
    tenant_id, name, email, phone, segment, status,
    date_of_birth, gender, country_of_birth, cultural_considerations,
    atsi_status, requires_interpreter, preferred_name
  )
  VALUES (
    v_tenant, v_name,
    NULLIF(btrim(v_sub.payload->>'email'), ''),
    NULLIF(btrim(v_sub.payload->>'phone'), ''),
    v_segment, 'active',
    v_dob,
    NULLIF(btrim(v_sub.payload->>'gender'), ''),
    NULLIF(btrim(v_sub.payload->>'country_of_birth'), ''),
    NULLIF(btrim(v_sub.payload->>'cultural_considerations'), ''),
    public.map_atsi_status(v_sub.payload->>'atsi_status'),
    lower(btrim(coalesce(v_sub.payload->>'requires_interpreter',''))) IN ('yes','true','on','1'),
    NULLIF(btrim(v_sub.payload->>'preferred_name'), '')
  )
  RETURNING id INTO v_client;

  -- Conditions arrive as one free-text answer. Recorded as a single self-reported condition rather
  -- than split on punctuation — guessing where one condition ends and the next begins would invent
  -- clinical facts. It ranks lowest, so a medical summary or a clinician later supersedes it.
  v_cond := NULLIF(btrim(coalesce(v_sub.payload->>'conditions', '')), '');
  IF v_cond IS NOT NULL THEN
    INSERT INTO public.client_conditions (
      tenant_id, client_id, condition, status, source, source_document_id, recorded_by)
    VALUES (v_tenant, v_client, left(v_cond, 500), 'suspected', 'intake', _submission_id, v_uid)
    ON CONFLICT DO NOTHING;
  END IF;

  v_consent := lower(btrim(coalesce(v_sub.payload->>'consent', '')));
  IF v_consent IN ('true','yes','on','1') THEN
    INSERT INTO public.client_consents (
      tenant_id, client_id, consent_type, scope, share_with_kind, share_with_name,
      purpose, granted_by, granted_at, source, evidence_ref
    ) VALUES (
      v_tenant, v_client, 'share_information',
      ARRAY['personal_details','health_information'],
      'provider', NULLIF(btrim(v_sub.payload->>'referrer_organisation'), ''),
      'Referral intake. The REFERRER attested that they obtained the participant''s consent — this '
      || 'is not consent recorded directly with the participant, and does not satisfy the activation gate.',
      v_uid, coalesce(v_sub.created_at, now()), 'referral_attestation', _submission_id::text
    );
  END IF;

  -- the submission records the client it became (its referral links it: tg_form_submission_referral_follow)
  UPDATE public.form_submissions SET status = 'approved', participant_id = v_client, updated_at = now() WHERE id = _submission_id;

  BEGIN
    INSERT INTO public.submission_events (tenant_id, submission_id, event_type, actor, detail)
    VALUES (v_sub.tenant_id, _submission_id, 'converted_to_client', COALESCE(v_uid::text, 'staff'),
            jsonb_build_object('client_id', v_client, 'segment', v_segment,
                               'referral_consent_attested', v_consent IN ('true','yes','on','1'),
                               'dob_captured', v_dob IS NOT NULL,
                               'condition_captured', v_cond IS NOT NULL));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN v_client;
END;
$function$;
revoke all on function public.convert_submission_to_client(uuid) from public, anon;
grant execute on function public.convert_submission_to_client(uuid) to authenticated, service_role;

drop trigger if exists trg_form_submissions_referral_follow on public.form_submissions;
create trigger trg_form_submissions_referral_follow after update of status, participant_id on public.form_submissions
  for each row when (new.form_type::text in ('participant_referral', 'ndis_intake')
                     and (new.status is distinct from old.status or new.participant_id is distinct from old.participant_id))
  execute function public.tg_form_submission_referral_follow();

-- ---- 6. what staff do -----------------------------------------------------------------------------------------------
-- Log a referral (no _id) or change its details. _fields: source and received_at (when logging only; received_at
-- defaults to now and is at most 90 days back), referrer_name, referrer_org, referrer_phone, referrer_email,
-- person_name, person_phone, person_email, contact_preferences, funding, services (array), suburb, postcode, notes.
-- A missing key keeps the value; a null clears it. Returns the referral's id.
create or replace function public.referral_save(_id uuid, _fields jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid; r public.client_referrals; f jsonb := coalesce(_fields, '{}'::jsonb); k text;
  v_keys text[] := array['source', 'received_at', 'referrer_name', 'referrer_org', 'referrer_phone', 'referrer_email',
                         'person_name', 'person_phone', 'person_email', 'contact_preferences', 'funding', 'services',
                         'suburb', 'postcode', 'notes'];
begin
  v_tenant := public._referral_gate();
  if jsonb_typeof(f) <> 'object' then
    raise exception 'the referral''s details are a JSON object' using errcode = '22023';
  end if;
  for k in select jsonb_object_keys(f) loop
    if not (k = any (v_keys)) then
      raise exception '% is not a referral field', k using errcode = '22023';
    end if;
  end loop;
  if _id is null then
    r.id := gen_random_uuid(); r.tenant_id := v_tenant; r.status := 'new'; r.funding := 'unknown'; r.services := '{}';
    r.created_by := auth.uid(); r.created_at := now(); r.updated_at := now();
    r.source := nullif(f->>'source', '');
    if r.source is null or r.source = 'web_form' then
      raise exception 'say who referred the person (a web-form referral arrives by itself)' using errcode = '22023';
    end if;
    begin
      r.received_at := coalesce(nullif(f->>'received_at', '')::timestamptz, now());
    exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
      raise exception 'when the referral arrived is not a valid time' using errcode = '22023';
    end;
    if r.received_at > now() + interval '5 minutes' or r.received_at < now() - interval '90 days' then
      raise exception 'a referral arrived in the last 90 days, and not in the future' using errcode = '22023';
    end if;
    r.received_on := public._referral_local_day(v_tenant, r.received_at);
    r.due_on := public._referral_due_on(v_tenant, r.received_on);
  else
    r := public._referral_load(v_tenant, _id);
    if f ? 'source' or f ? 'received_at' then
      raise exception 'who referred the person and when it arrived are set when the referral is logged' using errcode = '22023';
    end if;
  end if;
  begin
    if f ? 'referrer_name' then r.referrer_name := nullif(btrim(f->>'referrer_name'), ''); end if;
    if f ? 'referrer_org' then r.referrer_org := nullif(btrim(f->>'referrer_org'), ''); end if;
    if f ? 'referrer_phone' then r.referrer_phone := nullif(btrim(f->>'referrer_phone'), ''); end if;
    if f ? 'referrer_email' then r.referrer_email := nullif(lower(btrim(f->>'referrer_email')), ''); end if;
    if f ? 'person_name' then r.person_name := nullif(btrim(f->>'person_name'), ''); end if;
    if f ? 'person_phone' then r.person_phone := nullif(btrim(f->>'person_phone'), ''); end if;
    if f ? 'person_email' then r.person_email := nullif(lower(btrim(f->>'person_email')), ''); end if;
    if f ? 'contact_preferences' then r.contact_preferences := nullif(btrim(f->>'contact_preferences'), ''); end if;
    if f ? 'funding' then r.funding := coalesce(nullif(f->>'funding', ''), 'unknown'); end if;
    if f ? 'services' then
      if jsonb_typeof(f->'services') <> 'array' then
        raise exception 'services is a list' using errcode = '22023';
      end if;
      r.services := array(select distinct x from jsonb_array_elements_text(f->'services') x order by x);
    end if;
    if f ? 'suburb' then r.suburb := nullif(btrim(f->>'suburb'), ''); end if;
    if f ? 'postcode' then r.postcode := nullif(btrim(f->>'postcode'), ''); end if;
    if f ? 'notes' then r.notes := nullif(btrim(f->>'notes'), ''); end if;
  exception when invalid_text_representation then
    raise exception 'a referral field is not valid' using errcode = '22023';
  end;
  if r.person_name is null then
    raise exception 'the person''s name is needed' using errcode = '22023';
  end if;
  if r.referrer_email is not null and r.referrer_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     or r.person_email is not null and r.person_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'an email address is not valid' using errcode = '22023';
  end if;
  r.updated_by := auth.uid();
  begin
    if _id is null then
      insert into public.client_referrals select r.*;
      insert into public.client_referral_events (tenant_id, referral_id, kind, created_by) values (v_tenant, r.id, 'received', auth.uid());
    else
      update public.client_referrals
         set referrer_name = r.referrer_name, referrer_org = r.referrer_org, referrer_phone = r.referrer_phone,
             referrer_email = r.referrer_email, person_name = r.person_name, person_phone = r.person_phone,
             person_email = r.person_email, contact_preferences = r.contact_preferences, funding = r.funding,
             services = r.services, suburb = r.suburb, postcode = r.postcode, notes = r.notes, updated_by = r.updated_by
       where id = r.id;
      insert into public.client_referral_events (tenant_id, referral_id, kind, created_by) values (v_tenant, r.id, 'updated', auth.uid());
    end if;
  exception when check_violation then
    raise exception 'a referral field is out of range (source, services, funding, postcode or length)' using errcode = '22023';
  end;
  return r.id;
end $$;
revoke all on function public.referral_save(uuid, jsonb) from public, anon;
grant execute on function public.referral_save(uuid, jsonb) to authenticated;
comment on function public.referral_save(uuid, jsonb) is 'Staff: log a referral that arrived by phone, email or letter, or change a referral''s details.';

-- Record a contact with the person: when (default now; not before the referral arrived, not in the future), how, and
-- what happened. The first one stops the timer and moves a new referral to contacted.
create or replace function public.referral_record_contact(_id uuid, _contacted_at timestamptz, _method text, _note text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; r public.client_referrals; v_at timestamptz := coalesce(_contacted_at, now());
begin
  v_tenant := public._referral_gate();
  r := public._referral_load(v_tenant, _id);
  if r.status not in ('new', 'contacted') then
    raise exception 'reopen the referral before recording a contact' using errcode = '55000';
  end if;
  if _method is null or _method not in ('phone', 'sms', 'email', 'in_person', 'video', 'other') then
    raise exception 'say how the person was contacted' using errcode = '22023';
  end if;
  if length(btrim(coalesce(_note, ''))) < 3 or length(_note) > 2000 then
    raise exception 'say what happened (3 to 2000 characters)' using errcode = '22023';
  end if;
  -- (to the minute: a screen gives the time without seconds)
  if v_at > now() + interval '5 minutes' or v_at < date_trunc('minute', r.received_at) then
    raise exception 'a contact is after the referral arrived and not in the future' using errcode = '22023';
  end if;
  -- the first contact, or one recorded later that happened earlier than the first: it is the first contact and the
  -- answer (a new or contacted referral has no decline answering it)
  if r.first_contact_at is null or v_at < r.first_contact_at then
    update public.client_referrals
       set status = 'contacted', first_contact_at = v_at, first_contact_method = _method, first_contact_by = auth.uid(),
           first_contact_note = btrim(_note),
           responded_at = v_at,
           responded_on = public._referral_local_day(v_tenant, v_at),
           updated_by = auth.uid()
     where id = r.id;
  end if;
  insert into public.client_referral_events (tenant_id, referral_id, kind, note, contact_method, contacted_at, created_by)
  values (v_tenant, r.id, case when r.first_contact_at is null or v_at < r.first_contact_at then 'first_contact' else 'contact' end,
          btrim(_note), _method, v_at, auth.uid());
end $$;
revoke all on function public.referral_record_contact(uuid, timestamptz, text, text) from public, anon;
grant execute on function public.referral_record_contact(uuid, timestamptz, text, text) to authenticated;
comment on function public.referral_record_contact(uuid, timestamptz, text, text) is
  'Staff: record a contact with a referred person; the first one stops the first-contact timer.';

-- Decide a referral:
--   accepted  - after the first contact, with the client record or waitlist entry it became;
--   declined  - with a reason (and a note for 'other'); a decline before any contact stops the timer;
--   withdrawn - the person or the referrer withdrew it (a note says how).
create or replace function public.referral_decide(_id uuid, _outcome text, _decline_reason text, _note text, _client_id uuid,
                                                  _waitlist_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; r public.client_referrals; v_note text := nullif(btrim(coalesce(_note, '')), '');
begin
  v_tenant := public._referral_gate();
  r := public._referral_load(v_tenant, _id);
  if length(_note) > 2000 then
    raise exception 'a note is at most 2000 characters' using errcode = '22023';
  end if;
  if r.status not in ('new', 'contacted') then
    raise exception 'the referral is already decided: reopen it first' using errcode = '55000';
  end if;
  if _outcome = 'accepted' then
    if r.status <> 'contacted' then
      raise exception 'record the first contact before accepting the referral' using errcode = '55000';
    end if;
    if _client_id is null and _waitlist_id is null then
      raise exception 'choose the client record or waitlist entry the person became' using errcode = '22023';
    end if;
    if _client_id is not null and not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant
                                                                              and c.deleted_at is null) then
      raise exception 'the client is not in this organisation' using errcode = '22023';
    end if;
    if _waitlist_id is not null and not exists (select 1 from public.client_waitlist w where w.id = _waitlist_id and w.tenant_id = v_tenant) then
      raise exception 'the waitlist entry is not in this organisation' using errcode = '22023';
    end if;
  elsif _outcome = 'declined' then
    if _decline_reason is null or _decline_reason not in ('no_capacity', 'outside_service_area', 'service_not_offered', 'not_eligible',
                                                          'unable_to_contact', 'person_declined', 'referred_elsewhere', 'other') then
      raise exception 'say why the referral is declined' using errcode = '22023';
    end if;
    if _decline_reason = 'other' and length(coalesce(v_note, '')) < 3 then
      raise exception 'say why the referral is declined' using errcode = '22023';
    end if;
  elsif _outcome = 'withdrawn' then
    if length(coalesce(v_note, '')) < 3 then
      raise exception 'say who withdrew the referral and how' using errcode = '22023';
    end if;
  else
    raise exception 'a referral is accepted, declined or withdrawn' using errcode = '22023';
  end if;
  update public.client_referrals
     set status = _outcome, decided_at = now(), decided_by = auth.uid(), decision_note = v_note,
         decline_reason = case when _outcome = 'declined' then _decline_reason end,
         client_id = case when _outcome = 'accepted' then _client_id end,
         waitlist_id = case when _outcome = 'accepted' then _waitlist_id end,
         -- a decline answers the referral: made before any contact, it is what stops the timer
         responded_at = case when _outcome = 'declined' and responded_at is null then now() else responded_at end,
         responded_on = case when _outcome = 'declined' and responded_on is null then public._p10_today(v_tenant) else responded_on end,
         updated_by = auth.uid()
   where id = r.id;
  insert into public.client_referral_events (tenant_id, referral_id, kind, note, decline_reason, client_id, waitlist_id, created_by)
  values (v_tenant, r.id, _outcome, v_note, case when _outcome = 'declined' then _decline_reason end,
          case when _outcome = 'accepted' then _client_id end, case when _outcome = 'accepted' then _waitlist_id end, auth.uid());
end $$;
revoke all on function public.referral_decide(uuid, text, text, text, uuid, uuid) from public, anon;
grant execute on function public.referral_decide(uuid, text, text, text, uuid, uuid) to authenticated;
comment on function public.referral_decide(uuid, text, text, text, uuid, uuid) is
  'Staff: accept (with the client or waitlist entry), decline (with a reason) or record the withdrawal of a referral.';

-- Reopen a decided referral: back to contacted when the person was contacted, else to new (the timer keeps its due
-- day, and a decline that had stopped it no longer does).
create or replace function public.referral_reopen(_id uuid, _note text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; r public.client_referrals;
begin
  v_tenant := public._referral_gate();
  r := public._referral_load(v_tenant, _id);
  if r.status not in ('accepted', 'declined', 'withdrawn') then
    raise exception 'only a decided referral is reopened' using errcode = '55000';
  end if;
  if length(btrim(coalesce(_note, ''))) < 3 or length(_note) > 2000 then
    raise exception 'say why the referral is reopened (3 to 2000 characters)' using errcode = '22023';
  end if;
  update public.client_referrals
     set status = case when first_contact_at is null then 'new' else 'contacted' end,
         decided_at = null, decided_by = null, decision_note = null, decline_reason = null, client_id = null, waitlist_id = null,
         responded_at = first_contact_at,
         responded_on = case when first_contact_at is null then null else public._referral_local_day(v_tenant, first_contact_at) end,
         -- back to waiting for its first contact, the managers are reminded again
         last_alert = case when first_contact_at is null then null else last_alert end,
         updated_by = auth.uid()
   where id = r.id;
  insert into public.client_referral_events (tenant_id, referral_id, kind, note, created_by)
  values (v_tenant, r.id, 'reopened', btrim(_note), auth.uid());
end $$;
revoke all on function public.referral_reopen(uuid, text) from public, anon;
grant execute on function public.referral_reopen(uuid, text) to authenticated;
comment on function public.referral_reopen(uuid, text) is 'Staff: reopen an accepted, declined or withdrawn referral.';

-- ---- 7. reminders ---------------------------------------------------------------------------------------------------
-- Daily: for each referral still waiting for its first contact, the managers hear once on its due day and once when it
-- is overdue (each in the organisation's time zone).
create or replace function public.run_referral_first_contact_cycle()
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare r record; v_today date; v_n int; v_sent int := 0; v_due int := 0; v_overdue int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('public.run_referral_first_contact_cycle')) then
    return jsonb_build_object('skipped', 'another run is in progress', 'run_at', now());
  end if;
  for r in
    select x.* from public.client_referrals x
     where x.status = 'new' and x.due_on <= current_date + 1 and x.last_alert is distinct from 'overdue'
     order by x.tenant_id, x.due_on
  loop
    v_today := public._p10_today(r.tenant_id);
    if r.due_on < v_today then
      -- claimed under its lock, still waiting: a contact recorded meanwhile wins
      update public.client_referrals set last_alert = 'overdue'
       where id = r.id and status = 'new' and last_alert is distinct from 'overdue';
      continue when not found;
      v_n := coalesce(public._notify_tenant_managers(r.tenant_id, 'Referral overdue: no first contact',
               format('%s, referred %s: first contact was due %s and has not been recorded.%s', r.person_name,
                      to_char(r.received_on, 'DD Mon YYYY'), to_char(r.due_on, 'DD Mon YYYY'),
                      case when r.contact_preferences is not null then ' Contact preferences: ' || r.contact_preferences else '' end),
               'warning', '/client-management?tab=referrals&referral=' || r.id), 0);
      v_overdue := v_overdue + 1;
      v_sent := v_sent + v_n;
    elsif r.due_on = v_today and r.last_alert is null then
      update public.client_referrals set last_alert = 'due' where id = r.id and status = 'new' and last_alert is null;
      continue when not found;
      v_n := coalesce(public._notify_tenant_managers(r.tenant_id, 'Referral: first contact due today',
               format('%s, referred %s: contact them (or decline the referral) today.%s', r.person_name,
                      to_char(r.received_on, 'DD Mon YYYY'),
                      case when r.contact_preferences is not null then ' Contact preferences: ' || r.contact_preferences else '' end),
               'info', '/client-management?tab=referrals&referral=' || r.id), 0);
      v_due := v_due + 1;
      v_sent := v_sent + v_n;
    end if;
  end loop;
  return jsonb_build_object('due', v_due, 'overdue', v_overdue, 'notified', v_sent, 'run_at', now());
end $$;
revoke all on function public.run_referral_first_contact_cycle() from public, anon, authenticated;
grant execute on function public.run_referral_first_contact_cycle() to service_role;
comment on function public.run_referral_first_contact_cycle() is
  'Daily: tells the managers once on the day a referral''s first contact falls due, and once when it is overdue.';

select cron.schedule('referral-first-contact', '50 20 * * *', $$select public.run_referral_first_contact_cycle();$$)
 where not exists (select 1 from cron.job where jobname = 'referral-first-contact');

-- ---- 8. the report --------------------------------------------------------------------------------------------------
-- For referrals received from _from to _to (the organisation's local days; at most a year): how many there were, and
-- how they stand against the timer, in total and by source. Staff and office readers.
--   contacted_on_time / contacted_late: the first contact stopped the timer, on or before the due day / after it;
--   declined_on_time / declined_late: a decline made before any contact stopped it;
--   withdrawn_before_contact: withdrawn while still waiting for the first contact, on or before the due day;
--   withdrawn_after_due: withdrawn with no contact after the due day had passed (a miss);
--   rejected_in_inbox: rejected in the Submissions Inbox with no contact (spam, a duplicate; outside the rate);
--   open_in_time / open_overdue: still waiting for the first contact, due today or later / overdue;
--   on_time_rate: the share answered on time of those answered, overdue or withdrawn after the due day (null when
--     there are none);
--   median_business_days: the median of the business days from arrival to the answer, over those answered.
create or replace function public.referral_first_contact_report(_from date, _to date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_today date; v_out jsonb; v_holidays date[];
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null or not (public.is_tenant_staff(auth.uid()) or public._worker_scope_office_reader()) then
    raise exception 'only the organisation''s managers, administrators and office readers see the referral report' using errcode = '42501';
  end if;
  if _from is null or _to is null or _to < _from or _to - _from > 366 then
    raise exception 'choose a period of at most a year' using errcode = '22023';
  end if;
  v_today := public._p10_today(v_tenant);
  -- the organisation's holidays from the period's start to today, looked up once
  v_holidays := public.tenant_holiday_dates(v_tenant, _from, greatest(v_today, _to) + 1);
  with b as (
    select x.source,
           case
             when x.responded_at is not null and x.first_contact_at is not null and x.first_contact_at = x.responded_at
               then case when x.responded_on <= x.due_on then 'contacted_on_time' else 'contacted_late' end
             when x.responded_at is not null
               then case when x.responded_on <= x.due_on then 'declined_on_time' else 'declined_late' end
             when x.status = 'declined' and x.decline_reason = 'rejected_in_inbox' then 'rejected_in_inbox'
             when x.status = 'withdrawn' and public._referral_local_day(v_tenant, x.decided_at) <= x.due_on then 'withdrawn_before_contact'
             when x.status = 'withdrawn' then 'withdrawn_after_due'
             when x.due_on >= v_today then 'open_in_time'
             else 'open_overdue'
           end as bucket,
           case when x.responded_on is not null then public._referral_business_days(v_holidays, x.received_on, x.responded_on) end as bdays
      from public.client_referrals x
     where x.tenant_id = v_tenant and x.received_on between _from and _to
  ), g as (
    select coalesce(source, 'all') as source,
           count(*) as received,
           count(*) filter (where bucket = 'contacted_on_time') as contacted_on_time,
           count(*) filter (where bucket = 'contacted_late') as contacted_late,
           count(*) filter (where bucket = 'declined_on_time') as declined_on_time,
           count(*) filter (where bucket = 'declined_late') as declined_late,
           count(*) filter (where bucket = 'withdrawn_before_contact') as withdrawn_before_contact,
           count(*) filter (where bucket = 'withdrawn_after_due') as withdrawn_after_due,
           count(*) filter (where bucket = 'rejected_in_inbox') as rejected_in_inbox,
           count(*) filter (where bucket = 'open_in_time') as open_in_time,
           count(*) filter (where bucket = 'open_overdue') as open_overdue,
           round((percentile_cont(0.5) within group (order by bdays) filter (where bdays is not null))::numeric, 1) as median_business_days
      from b
     group by grouping sets ((source), ())
  )
  select jsonb_build_object(
           'from', _from, 'to', _to, 'today', v_today,
           'totals', (select to_jsonb(g) - 'source' || jsonb_build_object('on_time_rate',
                        round((g.contacted_on_time + g.declined_on_time)::numeric
                              / nullif(g.contacted_on_time + g.declined_on_time + g.contacted_late + g.declined_late + g.open_overdue + g.withdrawn_after_due, 0), 3))
                        from g where g.source = 'all'),
           'by_source', coalesce((select jsonb_agg(to_jsonb(g) || jsonb_build_object('on_time_rate',
                        round((g.contacted_on_time + g.declined_on_time)::numeric
                              / nullif(g.contacted_on_time + g.declined_on_time + g.contacted_late + g.declined_late + g.open_overdue + g.withdrawn_after_due, 0), 3))
                        order by g.received desc, g.source)
                        from g where g.source <> 'all'), '[]'::jsonb))
    into v_out;
  -- a period with no referrals still has totals
  if v_out->'totals' is null or v_out->'totals' = 'null'::jsonb then
    v_out := jsonb_set(v_out, '{totals}', jsonb_build_object('received', 0, 'contacted_on_time', 0, 'contacted_late', 0,
               'declined_on_time', 0, 'declined_late', 0, 'withdrawn_before_contact', 0, 'withdrawn_after_due', 0, 'rejected_in_inbox', 0, 'open_in_time', 0, 'open_overdue', 0,
               'median_business_days', null, 'on_time_rate', null));
  end if;
  return v_out;
end $$;
revoke all on function public.referral_first_contact_report(date, date) from public, anon;
grant execute on function public.referral_first_contact_report(date, date) to authenticated;
comment on function public.referral_first_contact_report(date, date) is
  'Staff and office readers: for referrals received in a period, how many were contacted or declined within 3 business days, by source.';

-- ---- 9. the row audit and the auditor write block -------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['client_referrals', 'client_referral_events'] loop
    execute format('drop trigger if exists %I on public.%I', 'trg_' || t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.tg_audit_row()',
                   'trg_' || t || '_audit', t);
  end loop;
end $$;
select public._attach_auditor_write_block();

-- ---- 10. the migration checks its own claims ------------------------------------------------------------------------
do $$
declare t text; v_cmd text;
begin
  foreach t in array array['client_referrals', 'client_referral_events'] loop
    if not (select c.relrowsecurity from pg_class c where c.oid = ('public.' || t)::regclass) then
      raise exception 'R03: RLS is off on %', t;
    end if;
    foreach v_cmd in array array['insert', 'update', 'delete', 'truncate'] loop
      if has_table_privilege('authenticated', 'public.' || t, v_cmd) or has_table_privilege('anon', 'public.' || t, v_cmd) then
        raise exception 'R03: a client role may % on % directly', v_cmd, t;
      end if;
    end loop;
    if has_table_privilege('service_role', 'public.' || t, 'truncate') then
      raise exception 'R03: the service role may truncate %', t;
    end if;
    if not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'trg_auditor_read_only')
       or not exists (select 1 from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgfoid = 'public.tg_audit_row()'::regprocedure) then
      raise exception 'R03: % lacks the auditor block or the row audit', t;
    end if;
    if (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = t and p.permissive = 'PERMISSIVE') <> 1 then
      raise exception 'R03: % has a permissive policy besides its read policy', t;
    end if;
  end loop;
  if (select count(*) from pg_trigger g where g.tgrelid = 'public.form_submissions'::regclass
        and g.tgname in ('trg_form_submissions_referral', 'trg_form_submissions_referral_follow')) <> 2 then
    raise exception 'R03: web-form referrals are not recorded or do not follow the Submissions Inbox';
  end if;
  if position('participant_id = v_client' in (select prosrc from pg_proc where oid = 'public.convert_submission_to_client(uuid)'::regprocedure)) = 0
     or position('AND tenant_id = v_tenant' in (select prosrc from pg_proc where oid = 'public.convert_submission_to_client(uuid)'::regprocedure)) = 0 then
    raise exception 'R03: converting a submission does not record its client, or reads another organisation''s';
  end if;
  if (select count(*) from cron.job where jobname = 'referral-first-contact') <> 1 then
    raise exception 'R03: the daily reminder is not scheduled';
  end if;
  -- Monday 5 Jan 2026 to Thursday 8 Jan is 3 business days; Friday 9 Jan to Wednesday 14 Jan is 3 (over a weekend)
  if public._referral_business_days('{}'::date[], date '2026-01-05', date '2026-01-08') <> 3
     or public._referral_business_days('{}'::date[], date '2026-01-09', date '2026-01-14') <> 3 then
    raise exception 'R03: the business-day count is wrong';
  end if;
end $$;
