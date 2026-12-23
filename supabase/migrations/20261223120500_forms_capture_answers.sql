-- Forms that capture answers, and client surveys (board task P01).
--
-- /forms drafts a form with AI and stores its definition in public.surveys (questions = the FormField list that
-- src/lib/form-schema.ts validates). Nothing could fill one in: there was no renderer and no answer store. This adds:
--
--   form_responses  one filled-in form: the organisation, the client it is about, optionally the shift it was
--                   filled on, who filled it (staff, a worker, the participant, or a family contact), a copy of the
--                   form as it was answered (form_snapshot) and the answers.
--   form_requests   a form staff sent to a participant or to one of their family contacts through the phone portal
--                   (a survey). It carries its own copy of the form, so editing or unpublishing the form later
--                   does not change what the recipient answers. Status sent -> answered | cancelled.
--
-- Who reads what (RLS, SELECT only):
--   form_responses  the organisation's staff (is_tenant_staff) and office readers (viewer / auditor:
--                   _worker_scope_office_reader); a worker only the forms filled by staff or workers about a client
--                   they have a care relationship with (is_my_client: assigned, or rostered). Answers a participant
--                   or family gave in the portal are never shown to workers: a survey may be about them.
--   form_requests   staff and office readers of the organisation.
--   Portal logins and anonymous callers read neither table; the portal reads only its own requests through
--   mportal_forms().
--
-- Who writes: nobody directly. Client roles hold SELECT only, and there is no insert/update/delete policy. Every
-- write goes through one of these SECURITY DEFINER functions, which check the caller, the organisation, the client,
-- the shift and every answer against the form:
--   form_submit(survey, client, answers, shift)        staff (any client of the organisation, any of its shifts) or
--                                                      a worker signed in to the web app (only a client they have a
--                                                      care relationship with, only their own shift)
--   form_send_request(survey, client, family, msg, due)  staff: send a form to the participant or a family contact
--   form_cancel_request(request)                       staff: withdraw a form that has not been answered
--   mportal_forms() / mportal_form_answer(request, answers)  the participant or family login it was sent to
--   worker_mobile_get_forms / worker_mobile_submit_form  the worker app (PIN session token): the worker's own shift
-- Office readers (viewer, auditor) and auditors in any role write nothing.
--
-- Answers are checked in the database (_form_answers_check), not only in the browser: every key must be a field of
-- the form, required fields answered (blank means any whitespace, as in the browser), text within its length,
-- numbers and ratings in range, dates real, a yes/no a boolean, choices among the options. The stored answers are the
-- checked, trimmed values. A form can be published only with a definition every answer can be checked against
-- (_form_definition_check, run by trg_surveys_published_definition); the screens apply the same rules
-- (fillableSchema in src/lib/form-schema.ts).
--
-- Also: a worker files forms only on a current shift of their own (not cancelled, from a week before to the day
-- after); a form is not sent to a family contact whose login opens a different record in the portal (the portal
-- shows one record per login); one respondent saves at most 100 responses an hour.

-- ── tables ────────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.form_requests (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id),
  survey_id             uuid not null references public.surveys(id),
  client_id             uuid not null references public.clients(id) on delete cascade,
  recipient_kind        text not null,
  family_portal_user_id uuid references public.family_portal_users(id) on delete cascade,
  form_snapshot         jsonb not null,
  message               text,
  due_on                date,
  status                text not null default 'sent',
  sent_by               uuid not null,
  sent_at               timestamptz not null default now(),
  answered_at           timestamptz,
  response_id           uuid,
  cancelled_at          timestamptz,
  cancelled_by          uuid,
  created_at            timestamptz not null default now(),
  constraint form_requests_recipient_kind_check check (recipient_kind in ('participant', 'family')),
  constraint form_requests_family_named check ((recipient_kind = 'family') = (family_portal_user_id is not null)),
  constraint form_requests_status_check check (status in ('sent', 'answered', 'cancelled')),
  constraint form_requests_message_length check (message is null or length(message) <= 1000),
  constraint form_requests_answered_when check ((status = 'answered') = (answered_at is not null)),
  constraint form_requests_cancelled_when check ((status = 'cancelled') = (cancelled_at is not null))
);

create table if not exists public.form_responses (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id),
  survey_id             uuid not null references public.surveys(id),
  client_id             uuid not null references public.clients(id) on delete cascade,
  shift_id              uuid references public.client_shifts(id) on delete set null,
  request_id            uuid references public.form_requests(id) on delete set null,
  respondent_kind       text not null,
  submitted_by          uuid,
  employee_id           uuid references public.employees(id) on delete set null,
  family_portal_user_id uuid references public.family_portal_users(id) on delete set null,
  form_snapshot         jsonb not null,
  answers               jsonb not null,
  submitted_at          timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  constraint form_responses_respondent_kind_check check (respondent_kind in ('staff', 'worker', 'participant', 'family')),
  constraint form_responses_answers_object check (jsonb_typeof(answers) = 'object'),
  constraint form_responses_snapshot_fields check (jsonb_typeof(form_snapshot -> 'fields') = 'array')
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'form_requests_response_id_fkey'
                  and conrelid = 'public.form_requests'::regclass) then
    alter table public.form_requests add constraint form_requests_response_id_fkey
      foreign key (response_id) references public.form_responses(id) on delete set null;
  end if;
end $$;

create index if not exists form_responses_tenant_client_idx on public.form_responses (tenant_id, client_id, submitted_at desc);
create index if not exists form_responses_survey_idx on public.form_responses (survey_id, submitted_at desc);
create index if not exists form_responses_shift_idx on public.form_responses (shift_id) where shift_id is not null;
create unique index if not exists form_responses_one_per_request on public.form_responses (request_id) where request_id is not null;
create index if not exists form_responses_by_login_idx on public.form_responses (submitted_by, submitted_at) where submitted_by is not null;
create index if not exists form_responses_by_employee_idx on public.form_responses (employee_id, submitted_at) where employee_id is not null;
create index if not exists form_requests_tenant_client_idx on public.form_requests (tenant_id, client_id, sent_at desc);
create index if not exists form_requests_family_open_idx on public.form_requests (family_portal_user_id) where status = 'sent';
-- One open request per form and recipient: sending the same form again while it is unanswered is refused.
create unique index if not exists form_requests_one_open on public.form_requests
  (survey_id, client_id, recipient_kind, coalesce(family_portal_user_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'sent';

comment on table public.form_responses is
  'A filled-in form (public.surveys definition) about one client, optionally on one shift. Written only by form_submit, mportal_form_answer and worker_mobile_submit_form; form_snapshot is the form as it was answered. Read by staff and office readers of the organisation, and by a worker for care-context forms (staff/worker) about a client they have a care relationship with.';
comment on table public.form_requests is
  'A form staff sent to a participant or a family contact through the phone portal. Written only by form_send_request, form_cancel_request and mportal_form_answer. Read by staff and office readers of the organisation; the recipient reads it through mportal_forms().';

-- ── privileges and policies ───────────────────────────────────────────────────────────────────────────────────────
alter table public.form_responses enable row level security;
alter table public.form_requests enable row level security;

revoke all on public.form_responses from public, anon, authenticated;
revoke all on public.form_requests from public, anon, authenticated;
grant select on public.form_responses to authenticated;
grant select on public.form_requests to authenticated;
grant all on public.form_responses to service_role;
grant all on public.form_requests to service_role;

-- An auditor login writes nothing, as on every table (the CI gate _tables_missing_auditor_block). The functions
-- below refuse auditors themselves too.
drop trigger if exists trg_auditor_read_only on public.form_responses;
create trigger trg_auditor_read_only
  before insert or update or delete or truncate on public.form_responses
  for each statement execute function public.tg_block_auditor_writes();
drop trigger if exists trg_auditor_read_only on public.form_requests;
create trigger trg_auditor_read_only
  before insert or update or delete or truncate on public.form_requests
  for each statement execute function public.tg_block_auditor_writes();

drop policy if exists form_responses_read on public.form_responses;
create policy form_responses_read on public.form_responses for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid())
              or public._worker_scope_office_reader()
              or (respondent_kind in ('staff', 'worker') and public.is_my_client(client_id))));

drop policy if exists form_requests_read on public.form_requests;
create policy form_requests_read on public.form_requests for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or public._worker_scope_office_reader()));

-- ── the answer check ──────────────────────────────────────────────────────────────────────────────────────────────
-- Text without the whitespace around it: every kind JavaScript's trim() removes (spaces, tabs, line breaks, no-break
-- and other Unicode spaces), so "blank" means the same here as in the browser.
create or replace function public._form_trim(_s text)
returns text
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select regexp_replace(_s,
    '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
    '', 'g');
$$;
revoke all on function public._form_trim(text) from public, anon, authenticated;

-- A form definition every response can be checked against, with nothing left to repair: a list of 1 to 100 fields,
-- each an object with a unique snake_case key (text), a label and a known type; a choice field with at least two
-- options, each non-blank text without whitespace around it, none repeated; min and max, where given, numbers smaller
-- than 1e12 either way, with max not below min; a rating's scale (1 to 5 unless given) whole numbers, at most 10
-- steps wide. src/lib/form-schema.ts (fillableSchema) applies the same rules, so the
-- screens offer only forms the database accepts. Returns the keys; raises form_definition_invalid otherwise.
create or replace function public._form_definition_check(_fields jsonb)
returns text[]
language plpgsql stable
set search_path to 'public', 'pg_catalog'
as $$
declare f jsonb; k text; t text; v_keys text[] := '{}'; lo numeric; hi numeric;
begin
  if _fields is null or jsonb_typeof(_fields) <> 'array' or jsonb_array_length(_fields) = 0
     or jsonb_array_length(_fields) > 100 then
    raise exception 'form_definition_invalid';
  end if;
  for f in select x from jsonb_array_elements(_fields) x loop
    if jsonb_typeof(f) <> 'object' then raise exception 'form_definition_invalid'; end if;
    k := f ->> 'key';
    t := f ->> 'type';
    if jsonb_typeof(f -> 'key') is distinct from 'string' or jsonb_typeof(f -> 'type') is distinct from 'string'
       or k !~ '^[a-z][a-z0-9_]{0,59}$' or k = any (v_keys)
       or t not in ('short_text', 'long_text', 'number', 'date', 'yes_no', 'single_choice',
                                 'multi_choice', 'rating', 'email', 'phone')
       or jsonb_typeof(f -> 'label') is distinct from 'string' or public._form_trim(f ->> 'label') = ''
       or (f ? 'required' and jsonb_typeof(f -> 'required') not in ('boolean', 'null')) then
      raise exception 'form_definition_invalid';
    end if;
    if t in ('single_choice', 'multi_choice')
       and (jsonb_typeof(f -> 'options') is distinct from 'array' or jsonb_array_length(f -> 'options') < 2
            or exists (select 1 from jsonb_array_elements(f -> 'options') o
                        where jsonb_typeof(o) <> 'string' or public._form_trim(o #>> '{}') = ''
                           or public._form_trim(o #>> '{}') <> (o #>> '{}'))
            or (select count(distinct o #>> '{}') from jsonb_array_elements(f -> 'options') o) <> jsonb_array_length(f -> 'options')) then
      raise exception 'form_definition_invalid';
    end if;
    if (f ? 'min' and jsonb_typeof(f -> 'min') not in ('number', 'null'))
       or (f ? 'max' and jsonb_typeof(f -> 'max') not in ('number', 'null')) then
      raise exception 'form_definition_invalid';
    end if;
    lo := case when jsonb_typeof(f -> 'min') = 'number' then (f ->> 'min')::numeric end;
    hi := case when jsonb_typeof(f -> 'max') = 'number' then (f ->> 'max')::numeric end;
    if abs(coalesce(lo, 0)) >= 1e12 or abs(coalesce(hi, 0)) >= 1e12 then raise exception 'form_definition_invalid'; end if;
    if t = 'number' and lo is not null and hi is not null and hi < lo then raise exception 'form_definition_invalid'; end if;
    if t = 'rating' then
      lo := coalesce(lo, 1); hi := coalesce(hi, 5);
      if lo <> trunc(lo) or hi <> trunc(hi) or hi <= lo or hi - lo > 10 then raise exception 'form_definition_invalid'; end if;
    end if;
    v_keys := v_keys || k;
  end loop;
  return v_keys;
end;
$$;
revoke all on function public._form_definition_check(jsonb) from public, anon, authenticated;

-- The same check as a yes/no, for lists that should offer only forms that can be answered.
create or replace function public._form_definition_ok(_fields jsonb)
returns boolean
language plpgsql stable
set search_path to 'public', 'pg_catalog'
as $$
begin
  perform public._form_definition_check(_fields);
  return true;
exception when raise_exception then
  return false;
end;
$$;
revoke all on function public._form_definition_ok(jsonb) from public, anon, authenticated;

-- The answers checked against the form's fields, returned as stored: only the form's keys, trimmed text, numbers as
-- numbers. Raises with the reason (and the field key in DETAIL) instead of storing anything it cannot vouch for.
create or replace function public._form_answers_check(_fields jsonb, _answers jsonb)
returns jsonb
language plpgsql stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  f jsonb; v jsonb; k text; t text; s text; n numeric; lo numeric; hi numeric; d date; e jsonb;
  v_keys text[]; v_out jsonb := '{}'::jsonb; v_seen text[]; v_max int;
begin
  v_keys := public._form_definition_check(_fields);
  _answers := coalesce(_answers, '{}'::jsonb);
  if jsonb_typeof(_answers) <> 'object' then raise exception 'answers_not_an_object'; end if;
  if octet_length(_answers::text) > 200000 then raise exception 'answers_too_large'; end if;
  if exists (select 1 from jsonb_object_keys(_answers) a where not (a = any (v_keys))) then
    raise exception 'answer_unknown_field'
      using detail = (select min(a) from jsonb_object_keys(_answers) a where not (a = any (v_keys)));
  end if;

  for f in select x from jsonb_array_elements(_fields) x loop
    k := f ->> 'key';
    t := f ->> 'type';
    v := _answers -> k;

    -- Unanswered: absent, null, blank text or an empty list. A false yes/no and a 0 are answers.
    if v is null or jsonb_typeof(v) = 'null'
       or (jsonb_typeof(v) = 'string' and public._form_trim(v #>> '{}') = '')
       or (jsonb_typeof(v) = 'array' and jsonb_array_length(v) = 0) then
      if f -> 'required' = 'true'::jsonb then raise exception 'answer_required' using detail = k; end if;
      continue;
    end if;

    if t in ('short_text', 'long_text', 'email', 'phone') then
      if jsonb_typeof(v) <> 'string' then raise exception 'answer_invalid' using detail = k; end if;
      s := public._form_trim(v #>> '{}');
      v_max := case t when 'long_text' then 10000 when 'short_text' then 1000 when 'email' then 320 else 50 end;
      if length(s) > v_max then raise exception 'answer_too_long' using detail = k; end if;
      if t = 'email' and s !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
        raise exception 'answer_invalid' using detail = k;
      end if;
      if t = 'phone' and s !~ '^[0-9+() .-]+$' then raise exception 'answer_invalid' using detail = k; end if;
      v_out := v_out || jsonb_build_object(k, s);

    elsif t in ('number', 'rating') then
      if jsonb_typeof(v) = 'number' then
        n := (v #>> '{}')::numeric;
      elsif jsonb_typeof(v) = 'string' and public._form_trim(v #>> '{}') ~ '^-?[0-9]{1,12}(\.[0-9]{1,6})?$' then
        n := public._form_trim(v #>> '{}')::numeric;
      else
        raise exception 'answer_invalid' using detail = k;
      end if;
      lo := case when jsonb_typeof(f -> 'min') = 'number' then (f ->> 'min')::numeric end;
      hi := case when jsonb_typeof(f -> 'max') = 'number' then (f ->> 'max')::numeric end;
      if t = 'rating' then
        lo := coalesce(lo, 1); hi := coalesce(hi, 5);
        if n <> trunc(n) then raise exception 'answer_invalid' using detail = k; end if;
      end if;
      if (lo is not null and n < lo) or (hi is not null and n > hi) or abs(n) >= 1e12 then
        raise exception 'answer_out_of_range' using detail = k;
      end if;
      v_out := v_out || jsonb_build_object(k, n);

    elsif t = 'date' then
      if jsonb_typeof(v) <> 'string' or public._form_trim(v #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'answer_invalid' using detail = k;
      end if;
      s := public._form_trim(v #>> '{}');
      begin
        d := s::date;
      exception when others then
        raise exception 'answer_invalid' using detail = k;
      end;
      if to_char(d, 'YYYY-MM-DD') <> s or d < date '1900-01-01' or d > date '2200-12-31' then
        raise exception 'answer_invalid' using detail = k;
      end if;
      v_out := v_out || jsonb_build_object(k, s);

    elsif t = 'yes_no' then
      if jsonb_typeof(v) <> 'boolean' then raise exception 'answer_invalid' using detail = k; end if;
      v_out := v_out || jsonb_build_object(k, v);

    elsif t = 'single_choice' then
      if jsonb_typeof(v) <> 'string' or not (f -> 'options') @> jsonb_build_array(v #>> '{}') then
        raise exception 'answer_not_an_option' using detail = k;
      end if;
      v_out := v_out || jsonb_build_object(k, v);

    else -- multi_choice (the definition check admits no other type)
      if jsonb_typeof(v) <> 'array' then raise exception 'answer_not_an_option' using detail = k; end if;
      v_seen := '{}';
      for e in select x from jsonb_array_elements(v) x loop
        if jsonb_typeof(e) <> 'string' or not (f -> 'options') @> jsonb_build_array(e #>> '{}')
           or (e #>> '{}') = any (v_seen) then
          raise exception 'answer_not_an_option' using detail = k;
        end if;
        v_seen := v_seen || (e #>> '{}');
      end loop;
      v_out := v_out || jsonb_build_object(k, v);
    end if;
  end loop;
  return v_out;
end;
$$;
revoke all on function public._form_answers_check(jsonb, jsonb) from public, anon, authenticated;
comment on function public._form_answers_check(jsonb, jsonb) is
  'The answers checked against a form''s fields (surveys.questions / form_snapshot.fields) and returned as stored. Raises answer_unknown_field, answer_required, answer_invalid, answer_too_long, answer_out_of_range or answer_not_an_option (field key in DETAIL), answers_not_an_object, answers_too_large, or form_definition_invalid.';

-- The copy of a form that a request or a response keeps.
create or replace function public._form_snapshot(_survey_id uuid)
returns jsonb
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select jsonb_build_object('title', s.title, 'description', s.description, 'kind', s.form_kind,
                            'version', s.schema_version, 'fields', coalesce(s.questions, '[]'::jsonb))
    from public.surveys s where s.id = _survey_id;
$$;
revoke all on function public._form_snapshot(uuid) from public, anon, authenticated;

-- A published, live form of the organisation, or none.
create or replace function public._form_fillable(_tenant uuid, _survey_id uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.surveys s
                  where s.id = _survey_id and s.tenant_id = _tenant and s.deleted_at is null and s.is_published);
$$;
revoke all on function public._form_fillable(uuid, uuid) from public, anon, authenticated;

-- A shift a worker may file a form on: not cancelled or called in sick (the statuses the rest of the schema treats as
-- not live), dated from a week ago to tomorrow (the organisation's own date). Staff are not held to this.
create or replace function public._form_worker_shift_current(_tenant uuid, _shift_date date, _status text)
returns boolean
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(_status, '') not in ('cancelled', 'canceled', 'sick')
     and _shift_date between (now() at time zone public.tenant_tz(_tenant))::date - 7
                         and (now() at time zone public.tenant_tz(_tenant))::date + 1;
$$;
revoke all on function public._form_worker_shift_current(uuid, date, text) from public, anon, authenticated;

-- Store one response (after the callers' own checks): the answers are checked against the snapshot, the form's
-- response count goes up, and a flood guard caps one respondent at 100 responses an hour.
create or replace function public._form_response_record(
  _tenant uuid, _survey uuid, _snapshot jsonb, _client uuid, _shift uuid, _answers jsonb,
  _kind text, _user uuid, _employee uuid, _family uuid, _request uuid)
returns uuid
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_clean jsonb; v_id uuid; v_recent int;
begin
  v_clean := public._form_answers_check(_snapshot -> 'fields', _answers);
  select count(*) into v_recent from public.form_responses r
   where r.tenant_id = _tenant and r.submitted_at > now() - interval '1 hour'
     and ((_user is not null and r.submitted_by = _user) or (_employee is not null and r.employee_id = _employee));
  if v_recent >= 100 then raise exception 'rate_limited'; end if;
  insert into public.form_responses
    (tenant_id, survey_id, client_id, shift_id, request_id, respondent_kind, submitted_by, employee_id,
     family_portal_user_id, form_snapshot, answers)
  values (_tenant, _survey, _client, _shift, _request, _kind, _user, _employee, _family, _snapshot, v_clean)
  returning id into v_id;
  update public.surveys set response_count = coalesce(response_count, 0) + 1 where id = _survey;
  return v_id;
end;
$$;
revoke all on function public._form_response_record(uuid, uuid, jsonb, uuid, uuid, jsonb, text, uuid, uuid, uuid, uuid)
  from public, anon, authenticated;

-- ── web: staff and workers fill a form in ─────────────────────────────────────────────────────────────────────────
create or replace function public.form_submit(_survey_id uuid, _client_id uuid, _answers jsonb, _shift_id uuid default null)
returns uuid
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_staff boolean; v_emp uuid;
begin
  if v_uid is null then raise exception 'not_permitted' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or public.current_user_is_auditor() then raise exception 'not_permitted' using errcode = '42501'; end if;
  v_staff := public.is_tenant_staff(v_uid);
  v_emp := public.my_employee_id();
  -- Office readers, portal logins stamped into the organisation and unlinked logins hold neither.
  if not v_staff and v_emp is null then raise exception 'not_permitted' using errcode = '42501'; end if;

  if not public._form_fillable(v_tenant, _survey_id) then raise exception 'form_not_found'; end if;
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant and c.deleted_at is null)
     or (not v_staff and not public.is_my_client(_client_id)) then
    raise exception 'client_not_found';
  end if;
  if _shift_id is not null and not exists (
       select 1 from public.client_shifts cs
        where cs.id = _shift_id and cs.tenant_id = v_tenant and cs.client_id = _client_id
          and (v_staff or (cs.employee_id = v_emp
                           and public._form_worker_shift_current(v_tenant, cs.shift_date, cs.status)))) then
    raise exception 'shift_not_found';
  end if;

  return public._form_response_record(v_tenant, _survey_id, public._form_snapshot(_survey_id), _client_id, _shift_id,
           _answers, case when v_staff then 'staff' else 'worker' end, v_uid, v_emp, null, null);
end;
$$;
revoke all on function public.form_submit(uuid, uuid, jsonb, uuid) from public, anon;
grant execute on function public.form_submit(uuid, uuid, jsonb, uuid) to authenticated;
comment on function public.form_submit(uuid, uuid, jsonb, uuid) is
  'Fill in a published form about a client (optionally on one of the client''s shifts). Staff: any client and shift of their organisation. A worker: a client they have a care relationship with (is_my_client) and only their own shift. Office readers and auditors are refused. Returns the response id.';

-- The record a login opens in the phone portal, chosen exactly as _mportal_viewer chooses it: its own participant
-- record if it has one that is not suspended (the oldest), otherwise its newest valid family contact row. A form sent
-- to someone whose login opens a different record would never be seen there.
create or replace function public._form_portal_record(_login uuid, out vclient uuid, out vfamily uuid)
language plpgsql stable
set search_path to 'public', 'pg_catalog'
as $$
begin
  select cl.id into vclient
    from public.clients cl
   where cl.user_id = _login and cl.deleted_at is null and not public._client_portal_suspended(_login)
   order by cl.created_at limit 1;
  if vclient is not null then return; end if;
  select fu.id, fu.client_id into vfamily, vclient
    from public.family_portal_users fu
   where fu.user_id = _login and coalesce(fu.is_active, true) and fu.revoked_at is null
     and fu.client_id is not null and coalesce(fu.approval_status, 'approved') = 'approved'
     and (fu.expires_at is null or fu.expires_at > now())
   order by fu.created_at desc limit 1;
end;
$$;
revoke all on function public._form_portal_record(uuid) from public, anon, authenticated;

-- ── web: staff send a form to the participant or a family contact ─────────────────────────────────────────────────
create or replace function public.form_send_request(
  _survey_id uuid, _client_id uuid, _family_portal_user_id uuid default null,
  _message text default null, _due_on date default null)
returns uuid
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; c record; v_family uuid; v_family_login uuid; v_snapshot jsonb;
        v_id uuid; v_msg text; v_today date; v_login uuid; v_link text; v_rec record;
begin
  if v_uid is null then raise exception 'not_permitted' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'not_permitted' using errcode = '42501';
  end if;
  if not public._form_fillable(v_tenant, _survey_id) then raise exception 'form_not_found'; end if;
  select cl.id, cl.user_id into c from public.clients cl
   where cl.id = _client_id and cl.tenant_id = v_tenant and cl.deleted_at is null;
  if c.id is null then raise exception 'client_not_found'; end if;

  if _family_portal_user_id is not null then
    select fu.id, fu.user_id into v_family, v_family_login from public.family_portal_users fu
     where fu.id = _family_portal_user_id and fu.tenant_id = v_tenant and fu.client_id = _client_id
       and coalesce(fu.is_active, true) and fu.revoked_at is null and coalesce(fu.approval_status, 'approved') = 'approved'
       and (fu.expires_at is null or fu.expires_at > now());
    if v_family is null then raise exception 'family_contact_not_found'; end if;
  end if;

  -- The portal opens one record per login (_form_portal_record). Refused when the recipient's login opens a different
  -- one now; a login that opens nothing yet (not signed in, or suspended) is sent to, and sees it once it can.
  v_login := case when v_family is null then c.user_id else v_family_login end;
  if v_login is not null then
    select * into v_rec from public._form_portal_record(v_login);
    if v_rec.vclient is not null
       and (v_rec.vclient is distinct from _client_id or v_rec.vfamily is distinct from v_family) then
      raise exception 'recipient_sees_another_record';
    end if;
  end if;

  v_msg := nullif(public._form_trim(coalesce(_message, '')), '');
  if length(v_msg) > 1000 then raise exception 'message_too_long'; end if;
  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;
  if _due_on is not null and (_due_on < v_today or _due_on > v_today + 366) then raise exception 'invalid_due_date'; end if;

  v_snapshot := public._form_snapshot(_survey_id);
  -- A form nobody could answer is refused now, not when the participant opens it.
  perform public._form_definition_check(v_snapshot -> 'fields');

  begin
    insert into public.form_requests
      (tenant_id, survey_id, client_id, recipient_kind, family_portal_user_id, form_snapshot, message, due_on, sent_by)
    values (v_tenant, _survey_id, _client_id, case when v_family is null then 'participant' else 'family' end, v_family,
            v_snapshot, v_msg, _due_on, v_uid)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'already_sent';
  end;

  -- The recipient's portal inbox, when they have a login.
  v_link := case when v_family is null then '/m/p/forms' else '/m/f/forms' end;
  if v_login is not null then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (v_tenant, v_login, 'A form to fill in',
            coalesce(public._mportal_brand(v_tenant) ->> 'provider_name', 'Your provider') || ' asked you to fill in "'
              || left(v_snapshot ->> 'title', 200) || '".', 'info', v_link);
  end if;
  return v_id;
end;
$$;
revoke all on function public.form_send_request(uuid, uuid, uuid, text, date) from public, anon;
grant execute on function public.form_send_request(uuid, uuid, uuid, text, date) to authenticated;
comment on function public.form_send_request(uuid, uuid, uuid, text, date) is
  'Staff send a published form to a client''s participant portal (no family contact given) or to one of the client''s active family contacts. One open request per form and recipient. Notifies the recipient''s portal login. Returns the request id.';

create or replace function public.form_cancel_request(_request_id uuid)
returns void
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_n int;
begin
  if v_uid is null then raise exception 'not_permitted' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'not_permitted' using errcode = '42501';
  end if;
  update public.form_requests
     set status = 'cancelled', cancelled_at = now(), cancelled_by = v_uid
   where id = _request_id and tenant_id = v_tenant and status = 'sent';
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'form_request_not_open'; end if;
end;
$$;
revoke all on function public.form_cancel_request(uuid) from public, anon;
grant execute on function public.form_cancel_request(uuid) to authenticated;
comment on function public.form_cancel_request(uuid) is
  'Staff withdraw a form request of their organisation that has not been answered.';

-- ── portal: the participant or family contact answers ─────────────────────────────────────────────────────────────
create or replace function public.mportal_forms()
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v record;
begin
  select * into v from public._mportal_subject(false)
    as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  return jsonb_build_object(
    'open', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', r.id, 'title', r.form_snapshot ->> 'title', 'description', r.form_snapshot ->> 'description',
               'fields', r.form_snapshot -> 'fields', 'message', r.message, 'due_on', r.due_on, 'sent_at', r.sent_at)
             order by r.sent_at desc)
        from public.form_requests r
       where r.tenant_id = v.vtenant and r.client_id = v.vclient and r.status = 'sent'
         and ((v.vrole = 'participant' and r.recipient_kind = 'participant')
              or (v.vrole = 'family' and r.recipient_kind = 'family' and r.family_portal_user_id = v.vfamily))), '[]'::jsonb),
    'answered', coalesce((
      select jsonb_agg(x order by x ->> 'answered_at' desc) from (
        select jsonb_build_object(
                 'id', r.id, 'title', r.form_snapshot ->> 'title', 'answered_at', r.answered_at,
                 'fields', r.form_snapshot -> 'fields', 'answers', fr.answers) as x
          from public.form_requests r
          join public.form_responses fr on fr.id = r.response_id
         where r.tenant_id = v.vtenant and r.client_id = v.vclient and r.status = 'answered'
           and ((v.vrole = 'participant' and r.recipient_kind = 'participant')
                or (v.vrole = 'family' and r.recipient_kind = 'family' and r.family_portal_user_id = v.vfamily))
         order by r.answered_at desc limit 20) t), '[]'::jsonb));
end;
$$;
revoke all on function public.mportal_forms() from public, anon;
grant execute on function public.mportal_forms() to authenticated;
comment on function public.mportal_forms() is
  'The phone portal: forms sent to the signed-in participant or family contact (open ones with their fields; the last 20 answered, with the answers given). Nothing addressed to anyone else.';

create or replace function public.mportal_form_answer(_request_id uuid, _answers jsonb)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v record; r record; v_resp uuid; v_title text; v_staff_login boolean;
begin
  select * into v from public._mportal_subject(false)
    as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select * into r from public.form_requests fr
   where fr.id = _request_id and fr.tenant_id = v.vtenant and fr.client_id = v.vclient
     and ((v.vrole = 'participant' and fr.recipient_kind = 'participant')
          or (v.vrole = 'family' and fr.recipient_kind = 'family' and fr.family_portal_user_id = v.vfamily))
   for update;
  if r.id is null then raise exception 'form_request_not_found'; end if;
  if r.status = 'answered' then raise exception 'form_already_answered'; end if;
  if r.status <> 'sent' then raise exception 'form_request_cancelled'; end if;

  v_resp := public._form_response_record(r.tenant_id, r.survey_id, r.form_snapshot, r.client_id, null, _answers,
              v.vrole, auth.uid(), null, case when v.vrole = 'family' then v.vfamily end, r.id);
  update public.form_requests set status = 'answered', answered_at = now(), response_id = v_resp where id = r.id;

  v_title := left(r.form_snapshot ->> 'title', 200);
  v_staff_login := public.get_user_tenant_id(r.sent_by) = r.tenant_id and public.is_tenant_staff(r.sent_by);
  if v_staff_login then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (r.tenant_id, r.sent_by, 'Form answered',
            case v.vrole when 'family' then 'A family contact' else 'The participant' end || ' answered "' || v_title || '".',
            'info', '/client-management?tab=forms');
  else
    perform public._mportal_notify_managers(r.tenant_id, 'Form answered',
      case v.vrole when 'family' then 'A family contact' else 'A participant' end || ' answered "' || v_title || '".',
      'info', '/client-management?tab=forms');
  end if;
  return jsonb_build_object('id', v_resp, 'request_id', r.id);
end;
$$;
revoke all on function public.mportal_form_answer(uuid, jsonb) from public, anon;
grant execute on function public.mportal_form_answer(uuid, jsonb) to authenticated;
comment on function public.mportal_form_answer(uuid, jsonb) is
  'The phone portal: the signed-in participant or family contact answers a form sent to them. Checked against the copy of the form that was sent. Once only.';

-- ── worker app (PIN session) ──────────────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_forms(_session_token text, _shift_id uuid)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare _session record; s record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select cs.id, cs.client_id into s from public.client_shifts cs
    join public.clients c on c.id = cs.client_id and c.tenant_id = cs.tenant_id and c.deleted_at is null
   where cs.id = _shift_id and cs.tenant_id = _session.tenant_id and cs.employee_id = _session.employee_id
     and public._form_worker_shift_current(cs.tenant_id, cs.shift_date, cs.status);
  if s.id is null then raise exception 'Shift not found for this worker'; end if;
  return jsonb_build_object(
    'forms', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'title', f.title, 'description', f.description, 'kind', f.form_kind,
                                          'fields', f.questions)
                       order by case f.form_kind when 'checklist' then 0 when 'assessment' then 1 when 'intake' then 2 else 3 end,
                                lower(f.title))
        from public.surveys f
       where f.tenant_id = _session.tenant_id and f.deleted_at is null and f.is_published
         and public._form_definition_ok(f.questions)), '[]'::jsonb),
    'done', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'survey_id', r.survey_id, 'title', r.form_snapshot ->> 'title',
                                          'submitted_at', r.submitted_at) order by r.submitted_at desc)
        from public.form_responses r
       where r.tenant_id = _session.tenant_id and r.shift_id = s.id and r.employee_id = _session.employee_id), '[]'::jsonb));
end;
$$;
revoke all on function public.worker_mobile_get_forms(text, uuid) from public;
grant execute on function public.worker_mobile_get_forms(text, uuid) to anon, authenticated;
comment on function public.worker_mobile_get_forms(text, uuid) is
  'Worker app: the organisation''s published forms a worker can fill in on one of their own shifts, and the ones they already filled on it.';

create or replace function public.worker_mobile_submit_form(_session_token text, _shift_id uuid, _survey_id uuid, _answers jsonb)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
declare _session record; s record; v_user uuid; v_id uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select cs.id, cs.client_id into s from public.client_shifts cs
    join public.clients c on c.id = cs.client_id and c.tenant_id = cs.tenant_id and c.deleted_at is null
   where cs.id = _shift_id and cs.tenant_id = _session.tenant_id and cs.employee_id = _session.employee_id
     and public._form_worker_shift_current(cs.tenant_id, cs.shift_date, cs.status);
  if s.id is null then raise exception 'Shift not found for this worker'; end if;
  if not public._form_fillable(_session.tenant_id, _survey_id) then raise exception 'form_not_found'; end if;
  select e.user_id into v_user from public.employees e where e.id = _session.employee_id;
  v_id := public._form_response_record(_session.tenant_id, _survey_id, public._form_snapshot(_survey_id), s.client_id,
            s.id, _answers, 'worker', v_user, _session.employee_id, null, null);
  return jsonb_build_object('id', v_id);
end;
$$;
revoke all on function public.worker_mobile_submit_form(text, uuid, uuid, jsonb) from public;
grant execute on function public.worker_mobile_submit_form(text, uuid, uuid, jsonb) to anon, authenticated;
comment on function public.worker_mobile_submit_form(text, uuid, uuid, jsonb) is
  'Worker app: fill in a published form on one of the worker''s own shifts; the response is about the shift''s client.';

-- ── surveys: a published form must be answerable ─────────────────────────────────────────────────────────────────
-- Publishing (or editing the questions of a published form) checks the definition the answers will be checked
-- against, so a form nobody could answer is refused when it is published rather than when someone opens it.
-- Drafts are not checked; rows already published are checked only when their questions or publication change.
-- Security definer only so it can call the check, which client roles cannot execute; it reads nothing else.
create or replace function public.tg_surveys_published_definition()
returns trigger
language plpgsql security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if NEW.is_published and NEW.deleted_at is null
     and (TG_OP = 'INSERT' or NEW.questions is distinct from OLD.questions or not OLD.is_published
          or OLD.deleted_at is not null) then
    perform public._form_definition_check(NEW.questions);
  end if;
  return NEW;
end;
$$;
revoke all on function public.tg_surveys_published_definition() from public, anon, authenticated;
drop trigger if exists trg_surveys_published_definition on public.surveys;
create trigger trg_surveys_published_definition
  before insert or update on public.surveys
  for each row execute function public.tg_surveys_published_definition();

-- ── surveys: only staff change form definitions ───────────────────────────────────────────────────────────────────
-- The table's only policy was "Tenant isolation" FOR ALL, so any member of the organisation (a worker, a viewer)
-- could write, publish or unpublish forms. Forms are now answered and sent to participants, so publishing is a
-- staff act, as /forms (company_admin, manager) already assumed.
drop policy if exists surveys_staff_insert on public.surveys;
create policy surveys_staff_insert on public.surveys as restrictive for insert to authenticated
  with check (public.is_tenant_staff(auth.uid()) and not public.current_user_is_auditor());
drop policy if exists surveys_staff_update on public.surveys;
create policy surveys_staff_update on public.surveys as restrictive for update to authenticated
  using (public.is_tenant_staff(auth.uid()) and not public.current_user_is_auditor());
drop policy if exists surveys_staff_delete on public.surveys;
create policy surveys_staff_delete on public.surveys as restrictive for delete to authenticated
  using (public.is_tenant_staff(auth.uid()) and not public.current_user_is_auditor());
