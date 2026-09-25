-- WORKER MOBILE APP, part 2 — the rest of the Worker design on the PIN-session app (/m):
-- Messages, the Work board, Leave, extra super, and bank/super details at onboarding.
-- As in 20260926140000, every function is keyed on worker_mobile_validate_session().

-- ── 1. extra (salary-sacrifice) super ───────────────────────────────────────────────────────────
alter table public.employees
  add column if not exists voluntary_super_pct integer not null default 0,
  add column if not exists voluntary_super_changed_at timestamptz;
do $$ begin
  alter table public.employees add constraint employees_voluntary_super_pct_chk check (voluntary_super_pct in (0, 5, 10, 20));
exception when duplicate_object then null; end $$;

-- A salary-sacrifice arrangement only applies to pay not yet earned, so a change takes effect from
-- the next pay run (the payroll engine reads the current value when it runs).
create or replace function public.worker_mobile_set_voluntary_super(_session_token text, _pct integer)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_old integer;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _pct is null or _pct not in (0, 5, 10, 20) then raise exception 'invalid_super_pct'; end if;
  select voluntary_super_pct into v_old from public.employees where id = _session.employee_id for update;
  if v_old is distinct from _pct then
    update public.employees set voluntary_super_pct = _pct, voluntary_super_changed_at = now() where id = _session.employee_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id), 'voluntary_super_changed',
            'employee', _session.employee_id, jsonb_build_object('pct', v_old), jsonb_build_object('pct', _pct, 'via', 'worker_mobile'));
  end if;
  return jsonb_build_object('pct', _pct);
end; $$;
revoke all on function public.worker_mobile_set_voluntary_super(text, integer) from public;
grant execute on function public.worker_mobile_set_voluntary_super(text, integer) to anon, authenticated;

create or replace function public.worker_mobile_get_pay_settings(_session_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; e record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select voluntary_super_pct, voluntary_super_changed_at, bank_account_number_mask, super_fund_name, hire_date, schads_employment_type
    into e from public.employees where id = _session.employee_id;
  return jsonb_build_object(
    'voluntary_super_pct', e.voluntary_super_pct, 'voluntary_super_changed_at', e.voluntary_super_changed_at,
    'has_bank', e.bank_account_number_mask is not null, 'bank_mask', e.bank_account_number_mask,
    'super_fund_name', e.super_fund_name, 'hire_date', e.hire_date, 'employment_type', e.schads_employment_type,
    'pending_changes', (select coalesce(jsonb_agg(distinct field_section), '[]'::jsonb) from public.profile_change_requests
                          where employee_id = _session.employee_id and status = 'pending'));
end; $$;
revoke all on function public.worker_mobile_get_pay_settings(text) from public;
grant execute on function public.worker_mobile_get_pay_settings(text) to anon, authenticated;

-- ── 2. bank / super details → the same manager-approved change requests as the web portal ────────
create or replace function public.worker_mobile_request_profile_change(_session_token text, _section text, _changes jsonb)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_uid uuid; v_allowed text[]; k text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_allowed := case _section
    when 'bank' then array['bank_bsb', 'bank_account_number', 'bank_account_name']
    when 'super' then array['super_fund_name', 'super_member_number', 'super_usi']
    else null end;
  if v_allowed is null then raise exception 'invalid_section'; end if;
  if _changes is null or jsonb_typeof(_changes) <> 'object' or _changes = '{}'::jsonb then raise exception 'no_changes'; end if;
  for k in select jsonb_object_keys(_changes) loop
    if not (k = any(v_allowed)) then raise exception 'invalid_field:%', k; end if;
  end loop;
  if _section = 'bank' then
    if coalesce(_changes->>'bank_bsb', '') !~ '^\d{3}-?\d{3}$' then raise exception 'invalid_bsb'; end if;
    if coalesce(_changes->>'bank_account_number', '') !~ '^\d{5,10}$' then raise exception 'invalid_account_number'; end if;
  end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;
  if v_uid is null then raise exception 'no_account'; end if;   -- change requests are attributed to a login
  -- pcr_notify_admins tells the managers.
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (_session.tenant_id, _session.employee_id, v_uid, _section, _changes, 'pending')
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.worker_mobile_request_profile_change(text, text, jsonb) from public;
grant execute on function public.worker_mobile_request_profile_change(text, text, jsonb) to anon, authenticated;

-- ── 3. leave ────────────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_leave(_session_token text)
returns table(id uuid, type text, status text, start_date date, end_date date, reason text, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select l.id, l.type::text, l.status::text, l.start_date, l.end_date, l.reason, l.created_at
    from public.leave_requests l
   where l.employee_id = _session.employee_id and l.tenant_id = _session.tenant_id
   order by l.start_date desc limit 200;
end; $$;
revoke all on function public.worker_mobile_get_leave(text) from public;
grant execute on function public.worker_mobile_get_leave(text) to anon, authenticated;

create or replace function public.worker_mobile_request_leave(_session_token text, _type text, _start date, _end date, _reason text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_uid uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _start is null or _end is null or _end < _start then raise exception 'invalid_dates'; end if;
  if _type not in ('annual', 'sick', 'personal', 'unpaid', 'fdv') then raise exception 'invalid_type'; end if;
  if exists (select 1 from public.leave_requests l where l.employee_id = _session.employee_id and l.status in ('pending', 'approved')
              and l.start_date <= _end and l.end_date >= _start) then
    raise exception 'overlapping_leave';
  end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
  values (_session.tenant_id, _session.employee_id, _type::public.leave_type, 'pending', _start, _end, nullif(btrim(_reason), ''))
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, v_uid, 'leave_requested', 'leave_request', v_id,
          jsonb_build_object('type', _type, 'start', _start, 'end', _end, 'via', 'worker_mobile'));
  -- FDV leave is confidential: managers are told a request is waiting, never its type.
  perform public._notify_tenant_managers(_session.tenant_id, 'Leave request',
    (select full_name from public.employees where id = _session.employee_id) || ' requested leave from ' ||
    to_char(_start, 'DD Mon') || case when _end <> _start then ' to ' || to_char(_end, 'DD Mon') else '' end || '.', 'info', '/time-off');
  return v_id;
end; $$;
revoke all on function public.worker_mobile_request_leave(text, text, date, date, text) from public;
grant execute on function public.worker_mobile_request_leave(text, text, date, date, text) to anon, authenticated;

-- ── 4. Work board: offered → accepted → in progress → submitted → paid ──────────────────────────
create or replace function public.worker_mobile_get_board(_session_token text)
returns table(stage text, ref_id uuid, shift_date date, start_time time, end_time time, label text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select 'offered'::text, o.id, s.shift_date, s.start_time, s.end_time, coalesce(s.title, c.city, 'Shift offer')
    from public.shift_offers o join public.client_shifts s on s.id = o.shift_id left join public.clients c on c.id = s.client_id
   where o.offered_to_employee_id = _session.employee_id and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())
  union all
  select case when s.status = 'in_progress' then 'in_progress'
              when s.status = 'completed' and exists (
                select 1 from public.payslips p where p.employee_id = _session.employee_id
                  and s.shift_date between p.period_start and p.period_end
                  and (p.status = 'paid' or p.paid_at is not null)) then 'paid'
              when s.status = 'completed' then 'submitted'
              else 'accepted' end,
         s.id, s.shift_date, s.start_time, s.end_time, coalesce(c.name, s.title, 'Shift')
    from public.client_shifts s left join public.clients c on c.id = s.client_id
   where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id
     and coalesce(s.status, '') not in ('cancelled')
     and s.shift_date between current_date - 28 and current_date + 14
  order by 3, 4
  limit 300;
end; $$;
revoke all on function public.worker_mobile_get_board(text) from public;
grant execute on function public.worker_mobile_get_board(text) to anon, authenticated;

-- ── 5. messages ─────────────────────────────────────────────────────────────────────────────────
-- Message bodies are stored in the same reversible encoding the web app writes (see the note in
-- src/hooks/use-secure-messaging.ts: obfuscation, NOT encryption). These helpers mirror it so a
-- message sent from the phone reads normally on the web and vice versa.
create or replace function public._msg_encode(_text text) returns text
language plpgsql immutable set search_path to 'pg_catalog' as $$
declare b bytea := convert_to(_text, 'UTF8'); k bytea := convert_to('protectorcare-e2e-key-v1', 'UTF8'); i int;
begin
  for i in 0 .. length(b) - 1 loop
    b := set_byte(b, i, get_byte(b, i) # get_byte(k, i % length(k)));
  end loop;
  return replace(encode(b, 'base64'), e'\n', '');
end; $$;

create or replace function public._msg_decode(_enc text) returns text
language plpgsql immutable set search_path to 'pg_catalog' as $$
declare b bytea; k bytea := convert_to('protectorcare-e2e-key-v1', 'UTF8'); i int;
begin
  b := decode(_enc, 'base64');
  for i in 0 .. length(b) - 1 loop
    b := set_byte(b, i, get_byte(b, i) # get_byte(k, i % length(k)));
  end loop;
  return convert_from(b, 'UTF8');
exception when others then return null;
end; $$;
revoke all on function public._msg_encode(text) from public, anon, authenticated;
revoke all on function public._msg_decode(text) from public, anon, authenticated;

-- The worker's login user — messaging threads are keyed on users, not employee records.
create or replace function public._worker_mobile_user(_session_token text, out tenant_id uuid, out employee_id uuid, out user_id uuid)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  tenant_id := _session.tenant_id; employee_id := _session.employee_id;
  select e.user_id into user_id from public.employees e where e.id = _session.employee_id;
  if user_id is null then raise exception 'no_account'; end if;
end; $$;
revoke all on function public._worker_mobile_user(text) from public, anon, authenticated;

create or replace function public.worker_mobile_get_threads(_session_token text)
returns table(id uuid, title text, last_message text, last_at timestamptz, unread integer)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare w record;
begin
  select * into w from public._worker_mobile_user(_session_token);
  return query
  select t.id, coalesce(t.title, 'Conversation'),
         (select public._msg_decode(m.encrypted_content) from public.secure_messages m where m.thread_id = t.id order by m.created_at desc limit 1),
         coalesce((select max(m.created_at) from public.secure_messages m where m.thread_id = t.id), t.created_at),
         (select count(*)::int from public.secure_messages m where m.thread_id = t.id and m.sender_id <> w.user_id
            and m.created_at > coalesce(p.last_read_at, 'epoch'::timestamptz))
    from public.thread_participants p
    join public.message_threads t on t.id = p.thread_id and t.tenant_id = w.tenant_id
   where p.user_id = w.user_id
   order by 4 desc
   limit 50;
end; $$;
revoke all on function public.worker_mobile_get_threads(text) from public;
grant execute on function public.worker_mobile_get_threads(text) to anon, authenticated;

create or replace function public.worker_mobile_get_messages(_session_token text, _thread_id uuid)
returns table(id uuid, mine boolean, sender_name text, body text, created_at timestamptz)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare w record;
begin
  select * into w from public._worker_mobile_user(_session_token);
  if not exists (select 1 from public.thread_participants where thread_id = _thread_id and user_id = w.user_id) then
    raise exception 'not_a_participant';
  end if;
  update public.thread_participants set last_read_at = now() where thread_id = _thread_id and user_id = w.user_id;
  return query
  select m.id, m.sender_id = w.user_id, coalesce(pr.full_name, 'Team'), public._msg_decode(m.encrypted_content), m.created_at
    from public.secure_messages m left join public.profiles pr on pr.id = m.sender_id
   where m.thread_id = _thread_id
   order by m.created_at desc limit 200;
end; $$;
revoke all on function public.worker_mobile_get_messages(text, uuid) from public;
grant execute on function public.worker_mobile_get_messages(text, uuid) to anon, authenticated;

-- Send into a thread the worker belongs to, or (no thread) start one with the organisation's
-- managers — the design's "message your manager".
create or replace function public.worker_mobile_send_message(_session_token text, _thread_id uuid, _body text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare w record; v_thread uuid := _thread_id; v_name text;
begin
  select * into w from public._worker_mobile_user(_session_token);
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select full_name into v_name from public.employees where id = w.employee_id;
  if v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, created_by)
    values (w.tenant_id, 'direct', coalesce(v_name, 'Worker') || ' — managers', w.user_id)
    returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, w.user_id, 'owner');
    insert into public.thread_participants (thread_id, user_id, role)
    select distinct v_thread, ur.user_id, 'member'
      from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
     where pr.tenant_id = w.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role)
       and ur.user_id <> w.user_id;
  elsif not exists (select 1 from public.thread_participants where thread_id = v_thread and user_id = w.user_id) then
    raise exception 'not_a_participant';
  end if;
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type)
  values (w.tenant_id, v_thread, w.user_id, public._msg_encode(btrim(_body)), 'text');
  update public.message_threads set updated_at = now() where id = v_thread;
  update public.thread_participants set last_read_at = now() where thread_id = v_thread and user_id = w.user_id;
  return v_thread;
end; $$;
revoke all on function public.worker_mobile_send_message(text, uuid, text) from public;
grant execute on function public.worker_mobile_send_message(text, uuid, text) to anon, authenticated;
